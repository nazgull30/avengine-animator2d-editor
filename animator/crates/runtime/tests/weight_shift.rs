//! Isolated weight-shift generator checks.
//!
//! The fixture keeps the moved body, its child mass, an outside counterweight
//! and the two fixed supports on separate nodes, so every case exercises the
//! shared world evaluation instead of a rigid-body shortcut.

use avengine_animator_runtime::{
    BalanceRelation, WeightShiftError, WeightShiftRequest, evaluate_balance, evaluate_balance_at,
    generate_weight_shift_clip, sample_skeleton,
};
use avengine_animator_schema::{
    AnimDocument, Clip, ClipId, ContactPoint, ContactPointId, ContactPointKind, Node, NodeId,
    SegmentMass, Skeleton, Skin, Transform2d, Units, Vec2,
};

fn transform(tx: f64, ty: f64) -> Transform2d {
    Transform2d {
        translation: Vec2::new(tx, ty),
        rotation_rad: 0.0,
        scale: Vec2::ONE,
        shear: Vec2::ZERO,
    }
}

fn node(id: &str, parent: Option<&str>, local: Transform2d) -> Node {
    Node {
        id: NodeId::from(id),
        name: id.to_owned(),
        parent: parent.map(NodeId::from),
        rest: local,
        local,
        inherit_rotation: true,
        inherit_scale: true,
        length: None,
    }
}

fn support(id: &str, node: &str, x: f64, y: f64) -> ContactPoint {
    ContactPoint::new(id, node, ContactPointKind::Support, Vec2::new(x, y))
}

fn fixture() -> AnimDocument {
    let document = AnimDocument {
        schema_version: 1,
        name: "weight_shift_test_rig".into(),
        textures: Default::default(),
        annotations: Vec::new(),
        symmetric_pairs: Vec::new(),
        contact_points: vec![
            support("left_foot", "left_foot", 0.0, 0.0),
            support("right_foot", "right_foot", 0.0, 0.0),
        ],
        segment_masses: vec![
            SegmentMass::new(NodeId::from("torso"), 2.0),
            SegmentMass::new(NodeId::from("arm"), 2.0),
            SegmentMass::new(NodeId::from("counter"), 2.0),
        ],
        locked_bones: Vec::new(),
        locked_tracks: Vec::new(),
        locked_keys: Vec::new(),
        locked_time_ranges: Vec::new(),
        locked_color_keys: Vec::new(),
        locked_attachments: Vec::new(),
        locked_assets: Vec::new(),
        clip_notes: Vec::new(),
        units: Units::default(),
        skeleton: Skeleton {
            nodes: vec![
                node("root", None, transform(0.0, 0.0)),
                node("torso", Some("root"), transform(0.0, 2.0)),
                node("arm", Some("torso"), transform(1.0, 0.0)),
                node("counter", Some("root"), transform(-2.0, 1.0)),
                node("left_foot", Some("root"), transform(-1.0, 0.0)),
                node("right_foot", Some("root"), transform(1.0, 0.0)),
                node("empty", Some("root"), transform(3.0, 1.0)),
            ],
        },
        slots: Vec::new(),
        skins: vec![Skin {
            id: "default".into(),
            name: "Default".into(),
            slots: Vec::new(),
        }],
        default_skin: "default".into(),
        constraints: Vec::new(),
        layers: Vec::new(),
        masks: Vec::new(),
        slot_range_masks: Vec::new(),
        clips: Vec::new(),
        poses: Vec::new(),
    };
    document
        .validate()
        .expect("weight-shift test rig validates");
    document
}

fn request() -> WeightShiftRequest {
    WeightShiftRequest {
        clip: ClipId::from("shift"),
        name: "Shift".into(),
        body: NodeId::from("torso"),
        from_support: ContactPointId::from("left_foot"),
        to_support: ContactPointId::from("right_foot"),
        duration_s: 1.0,
    }
}

fn generate(document: &AnimDocument, request: &WeightShiftRequest) -> Clip {
    generate_weight_shift_clip(document, request).expect("weight shift generates")
}

fn with_clip(document: &AnimDocument, clip: &Clip) -> AnimDocument {
    let mut document = document.clone();
    document.clips.push(clip.clone());
    document
        .validate()
        .expect("document with the generated clip validates");
    document
}

fn approx(actual: f64, expected: f64) {
    assert!(
        (actual - expected).abs() <= 1e-9,
        "expected {expected}, got {actual}"
    );
}

fn support_x(document: &AnimDocument, time_s: f64, id: &str) -> f64 {
    let clip = ClipId::from("shift");
    let report = evaluate_balance_at(document, Some(&clip), time_s).expect("balance evaluates");
    report
        .support_points
        .iter()
        .find(|point| point.id.as_str() == id)
        .expect("support point is resolved")
        .world
        .x
}

#[test]
fn endpoints_midpoint_and_fixed_supports_match_actual_world_poses() {
    let document = fixture();
    let clip = generate(&document, &request());
    let posed = with_clip(&document, &clip);

    let start = evaluate_balance_at(&posed, Some(&clip.id), 0.0).expect("start evaluates");
    approx(start.center_of_mass.center.x, -1.0);
    assert_eq!(start.relation, BalanceRelation::Boundary);
    approx(start.signed_distance, 0.0);

    let middle = evaluate_balance_at(&posed, Some(&clip.id), 0.5).expect("middle evaluates");
    approx(middle.center_of_mass.center.x, 0.0);
    assert_eq!(middle.relation, BalanceRelation::Inside);
    approx(middle.signed_distance, 1.0);

    let end = evaluate_balance_at(&posed, Some(&clip.id), 1.0).expect("end evaluates");
    approx(end.center_of_mass.center.x, 1.0);
    assert_eq!(end.relation, BalanceRelation::Boundary);

    for time_s in [0.0, 0.25, 0.5, 0.75, 1.0] {
        approx(support_x(&posed, time_s, "left_foot"), -1.0);
        approx(support_x(&posed, time_s, "right_foot"), 1.0);
    }
}

#[test]
fn only_the_body_translation_channel_is_authored() {
    let mut document = fixture();
    let torso = document
        .skeleton
        .nodes
        .iter_mut()
        .find(|node| node.id.as_str() == "torso")
        .expect("torso exists");
    torso.local.rotation_rad = 0.3;
    torso.local.scale = Vec2::new(2.0, 3.0);
    document.validate().expect("posed fixture validates");

    let before = document.clone();
    let clip = generate(&document, &request());
    assert_eq!(document, before, "generation never mutates the document");
    assert_eq!(clip.transform_tracks.len(), 1);
    let track = &clip.transform_tracks[0];
    assert_eq!(track.node, NodeId::from("torso"));
    assert!(track.rotation.is_empty());
    assert!(track.scale.is_empty());
    assert!(clip.attachment_tracks.is_empty());
    assert!(clip.events.is_empty());

    let posed = with_clip(&document, &clip);
    let sample = sample_skeleton(&posed, Some(&clip.id), 0.5).expect("midpoint samples");
    let torso = sample
        .iter()
        .find(|node| node.id.as_str() == "torso")
        .expect("torso samples");
    approx(torso.local.rotation_rad, 0.3);
    approx(torso.local.scale.x, 2.0);
    approx(torso.local.scale.y, 3.0);
    let counter = sample
        .iter()
        .find(|node| node.id.as_str() == "counter")
        .expect("unbound node samples");
    approx(counter.local.translation.x, -2.0);
}

#[test]
fn rotated_and_scaled_parent_maps_the_world_target_through_its_affine() {
    let mut document = fixture();
    let root = document
        .skeleton
        .nodes
        .iter_mut()
        .find(|node| node.id.as_str() == "root")
        .expect("root exists");
    root.local.rotation_rad = 0.5;
    root.local.scale = Vec2::new(2.0, 3.0);
    document.validate().expect("transformed fixture validates");

    let clip = generate(&document, &request());
    let posed = with_clip(&document, &clip);
    for (time_s, target_x) in [
        (0.0, support_x(&posed, 0.0, "left_foot")),
        (1.0, support_x(&posed, 1.0, "right_foot")),
    ] {
        let report =
            evaluate_balance_at(&posed, Some(&clip.id), time_s).expect("endpoint evaluates");
        approx(report.center_of_mass.center.x, target_x);
    }
}

#[test]
fn subtree_mass_fraction_reaches_supports_with_mass_outside_the_body() {
    let document = fixture();
    let nodes = sample_skeleton(&document, None, 0.0).expect("baseline samples");
    let baseline = evaluate_balance(&document, &nodes).expect("baseline balance");
    // Torso and arm carry 4 of 6 mass units, so their COM fraction is 2/3.
    approx(baseline.center_of_mass.center.x, -1.0 / 3.0);

    let clip = generate(&document, &request());
    let posed = with_clip(&document, &clip);
    let end = evaluate_balance_at(&posed, Some(&clip.id), 1.0).expect("end evaluates");
    approx(end.center_of_mass.center.x, 1.0);
    // The outside counterweight would leave the center short without the
    // subtree mass fraction correction.
    assert!(end.center_of_mass.center.x > 0.0);
}

#[test]
fn identical_supports_are_rejected() {
    let document = fixture();
    let mut request = request();
    request.to_support = request.from_support.clone();
    assert_eq!(
        generate_weight_shift_clip(&document, &request),
        Err(WeightShiftError::SameSupport {
            point: ContactPointId::from("left_foot")
        })
    );
}

#[test]
fn unknown_and_non_support_inputs_are_rejected() {
    let mut document = fixture();
    let mut missing_body = request();
    missing_body.body = NodeId::from("ghost");
    assert_eq!(
        generate_weight_shift_clip(&document, &missing_body),
        Err(WeightShiftError::UnknownBody {
            body: NodeId::from("ghost")
        })
    );

    let mut missing_support = request();
    missing_support.to_support = ContactPointId::from("missing");
    assert_eq!(
        generate_weight_shift_clip(&document, &missing_support),
        Err(WeightShiftError::UnknownSupport {
            point: ContactPointId::from("missing")
        })
    );

    document.contact_points.push(ContactPoint::new(
        "touch",
        "left_foot",
        ContactPointKind::Contact,
        Vec2::new(0.0, 0.0),
    ));
    document.validate().expect("contact fixture validates");
    let mut contact_target = request();
    contact_target.from_support = ContactPointId::from("touch");
    assert_eq!(
        generate_weight_shift_clip(&document, &contact_target),
        Err(WeightShiftError::NotSupportPoint {
            point: ContactPointId::from("touch")
        })
    );
}

#[test]
fn body_without_mass_or_with_moving_support_is_rejected() {
    let document = fixture();
    let mut empty_body = request();
    empty_body.body = NodeId::from("empty");
    assert_eq!(
        generate_weight_shift_clip(&document, &empty_body),
        Err(WeightShiftError::NoAffectedMass {
            body: NodeId::from("empty")
        })
    );

    let mut moving_support = request();
    moving_support.body = NodeId::from("left_foot");
    assert_eq!(
        generate_weight_shift_clip(&document, &moving_support),
        Err(WeightShiftError::SupportMovesWithBody {
            point: ContactPointId::from("left_foot"),
            body: NodeId::from("left_foot")
        })
    );
}

#[test]
fn invalid_ids_durations_and_duplicate_clips_are_rejected() {
    let document = fixture();
    let mut bad_id = request();
    bad_id.clip = ClipId::from("bad id");
    assert_eq!(
        generate_weight_shift_clip(&document, &bad_id),
        Err(WeightShiftError::InvalidClipId {
            clip: ClipId::from("bad id")
        })
    );

    let mut short = request();
    short.duration_s = 0.0;
    assert_eq!(
        generate_weight_shift_clip(&document, &short),
        Err(WeightShiftError::InvalidDuration { duration_s: 0.0 })
    );

    let mut non_finite = request();
    non_finite.duration_s = f64::NAN;
    assert!(matches!(
        generate_weight_shift_clip(&document, &non_finite),
        Err(WeightShiftError::NonFiniteParameter { .. })
    ));

    let clip = generate(&document, &request());
    let posed = with_clip(&document, &clip);
    assert_eq!(
        generate_weight_shift_clip(&posed, &request()),
        Err(WeightShiftError::DuplicateClip {
            clip: ClipId::from("shift")
        })
    );
}
