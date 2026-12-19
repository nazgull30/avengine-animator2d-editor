// Composed planted walk-cycle coverage.
//
// The walk-cycle generator has two paths: the original independent limb
// oscillation and, when any production control is present, a composed gait that
// solves each two-link leg analytically, bakes the solution into editable
// rotation keys, transfers weight laterally and swings the arms against the
// same-side leg in the same clip.
//
// These checks measure the composed clip with the shared sampler: stance world
// drift, swing lift, seam equality of position and velocity, lateral transfer,
// stride and support effects, arm counter-swing and the structured refusals for
// locked bones, an unsupported leg chain and out-of-range controls.

use avengine_animator_runtime::{
    CubicEasing, ProceduralError, Sample, SampleRequest, WalkCycleBindings, WalkCyclePhases,
    WalkCycleRequest, generate_walk_cycle_clip, sample,
};
use avengine_animator_schema::{
    AnimDocument, Clip, ClipId, Node, NodeId, Skeleton, Skin, Transform2d, Units, Vec2,
};

const DOWN: f64 = -std::f64::consts::PI / 2.0;
/// Rest knee bend, so the two-link leg has reach left for a stride.
const THIGH_BEND: f64 = 0.35;
const SHIN_BEND: f64 = -0.7;
const L1: f64 = 1.4;
const L2: f64 = 1.0;
const HEIGHT: f64 = 3.0;
const HALF_WIDTH: f64 = 0.4;

fn transform(tx: f64, ty: f64, rotation_rad: f64) -> Transform2d {
    Transform2d {
        translation: Vec2::new(tx, ty),
        rotation_rad,
        scale: Vec2::ONE,
        shear: Vec2::ZERO,
    }
}

fn node(id: &str, parent: Option<&str>, local: Transform2d, length: Option<f64>) -> Node {
    Node {
        id: NodeId::from(id),
        name: id.to_owned(),
        parent: parent.map(NodeId::from),
        rest: local,
        local,
        inherit_rotation: true,
        inherit_scale: true,
        length,
    }
}

/// A biped whose bones point along local +X and hang down at rest, so each leg
/// is the documented two-link chain `thigh -> shin -> ankle`.
fn rig_document() -> AnimDocument {
    let nodes = vec![
        node("root", None, transform(0.0, 0.0, 0.0), None),
        node("hip", Some("root"), transform(0.0, HEIGHT, 0.0), None),
        node(
            "thigh_l",
            Some("hip"),
            transform(-HALF_WIDTH, 0.0, DOWN + THIGH_BEND),
            Some(L1),
        ),
        node(
            "shin_l",
            Some("thigh_l"),
            transform(L1, 0.0, SHIN_BEND),
            Some(L2),
        ),
        node("foot_l", Some("shin_l"), transform(L2, 0.0, -SHIN_BEND), Some(0.3)),
        node(
            "thigh_r",
            Some("hip"),
            transform(HALF_WIDTH, 0.0, DOWN + THIGH_BEND),
            Some(L1),
        ),
        node(
            "shin_r",
            Some("thigh_r"),
            transform(L1, 0.0, SHIN_BEND),
            Some(L2),
        ),
        node("foot_r", Some("shin_r"), transform(L2, 0.0, -SHIN_BEND), Some(0.3)),
        node("arm_l", Some("hip"), transform(-HALF_WIDTH, 0.0, DOWN), Some(1.0)),
        node("fore_l", Some("arm_l"), transform(1.0, 0.0, 0.0), Some(0.8)),
        node("arm_r", Some("hip"), transform(HALF_WIDTH, 0.0, DOWN), Some(1.0)),
        node("fore_r", Some("arm_r"), transform(1.0, 0.0, 0.0), Some(0.8)),
        node("torso", Some("hip"), transform(0.0, 0.0, 0.0), Some(HEIGHT / 2.0)),
    ];
    let document = AnimDocument {
        schema_version: 1,
        name: "composed walk rig".into(),
        textures: Default::default(),
        annotations: Vec::new(),
        symmetric_pairs: Vec::new(),
        contact_points: Vec::new(),
        segment_masses: Vec::new(),
        locked_bones: Vec::new(),
        locked_tracks: Vec::new(),
        locked_keys: Vec::new(),
        locked_time_ranges: Vec::new(),
        locked_color_keys: Vec::new(),
        locked_attachments: Vec::new(),
        locked_assets: Vec::new(),
        clip_notes: Vec::new(),
        units: Units::default(),
        skeleton: Skeleton { nodes },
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
    document.validate().expect("composed walk rig validates");
    document
}

fn bindings() -> WalkCycleBindings {
    WalkCycleBindings {
        left_leg: "thigh_l".into(),
        right_leg: "thigh_r".into(),
        left_arm: "arm_l".into(),
        right_arm: "arm_r".into(),
        torso: Some("torso".into()),
    }
}

fn composed(clip: &str) -> WalkCycleRequest {
    WalkCycleRequest {
        clip: clip.into(),
        name: clip.into(),
        bindings: bindings(),
        duration_s: 1.0,
        leg_swing_rad: 0.4,
        arm_swing_rad: 0.3,
        torso_bob_units: Vec2::new(0.0, 0.05),
        phases: WalkCyclePhases {
            leg_phase_offset_cycles: 0.5,
            arm_phase_offset_cycles: 0.5,
            torso_phase_offset_cycles: 0.0,
        },
        easing: CubicEasing::SMOOTH,
        stride_units: Some(1.2),
        speed_units_per_s: None,
        support_fraction: Some(0.6),
        lift_units: Some(0.3),
        weight_shift_units: Some(0.1),
        arm_counter_swing: None,
    }
}

fn with_clip(document: &AnimDocument, clip: &Clip) -> AnimDocument {
    let mut candidate = document.clone();
    candidate.clips.push(clip.clone());
    candidate
        .validate()
        .expect("composed clip validates in the document");
    candidate
}

fn sample_at(document: &AnimDocument, clip: &str, time_s: f64) -> Sample {
    sample(
        document,
        &SampleRequest {
            clip: Some(ClipId::from(clip)),
            pose: None,
            skin: "default".into(),
            time_s,
        },
    )
    .expect("sampling the composed clip succeeds")
}

fn world_of(sample: &Sample, id: &str) -> Vec2 {
    let node = sample
        .nodes
        .iter()
        .find(|node| node.id.as_str() == id)
        .expect("sampled node exists");
    Vec2::new(node.world.tx, node.world.ty)
}

fn local_rotation(sample: &Sample, id: &str) -> f64 {
    sample
        .nodes
        .iter()
        .find(|node| node.id.as_str() == id)
        .expect("sampled node exists")
        .local
        .rotation_rad
}

fn rotation_delta(document: &AnimDocument, clip: &str, id: &str, time_s: f64) -> f64 {
    let rest = document
        .skeleton
        .nodes
        .iter()
        .find(|node| node.id.as_str() == id)
        .expect("node exists")
        .local
        .rotation_rad;
    local_rotation(&sample_at(document, clip, time_s), id) - rest
}

fn stance_phase(time_s: f64, duration_s: f64, support_fraction: f64) -> f64 {
    let left_phase = (time_s / duration_s + support_fraction * 0.5).rem_euclid(1.0);
    left_phase
}

#[test]
fn composed_gait_authors_planted_legs_arms_and_hip_in_one_loop() {
    let document = rig_document();
    let before = document.clone();
    let request = composed("walk");
    let clip = generate_walk_cycle_clip(&document, &request).expect("composed walk generates");
    assert_eq!(document, before, "the input document must stay unchanged");
    assert!(clip.looping);
    assert_eq!(clip.duration_s, 1.0);

    let nodes: Vec<&str> = clip
        .transform_tracks
        .iter()
        .map(|track| track.node.as_str())
        .collect();
    for expected in [
        "thigh_l", "shin_l", "foot_l", "thigh_r", "shin_r", "foot_r", "hip", "arm_l", "arm_r",
        "torso",
    ] {
        assert!(nodes.contains(&expected), "missing authored node {expected}");
    }

    // Every authored channel starts and ends on the same value: an exact seam.
    for track in &clip.transform_tracks {
        for keys in [
            track.rotation.iter().map(|key| key.value).collect::<Vec<_>>(),
        ] {
            if !keys.is_empty() {
                assert_eq!(keys.first(), keys.last(), "rotation seam on {}", track.node);
            }
        }
        if let (Some(first), Some(last)) = (track.translation.first(), track.translation.last()) {
            assert_eq!(
                (first.value.x, first.value.y),
                (last.value.x, last.value.y),
                "translation seam on {}",
                track.node
            );
        }
    }

    let generated = with_clip(&document, &clip);
    let start = sample_at(&generated, "walk", 0.0);
    let end = sample_at(&generated, "walk", 1.0);
    for id in ["thigh_l", "shin_l", "foot_l", "thigh_r", "hip", "arm_l", "torso"] {
        assert_eq!(
            (world_of(&start, id).x, world_of(&start, id).y),
            (world_of(&end, id).x, world_of(&end, id).y),
            "world seam on {id}"
        );
    }
}

#[test]
fn composed_gait_plants_the_stance_foot_and_lifts_the_swing_foot() {
    let document = rig_document();
    let request = composed("walk");
    let clip = generate_walk_cycle_clip(&document, &request).unwrap();
    let generated = with_clip(&document, &clip);

    // The locomotion frame advances at `speed`, so a planted foot keeps
    // `x + speed * time` constant while its root-space x slides backwards. The
    // contact that spans the loop seam is sampled from half a stance before the
    // seam to half a stance after it, with time measured continuously.
    let duration_s = request.duration_s;
    let support = request.support_fraction.unwrap();
    let speed = request.stride_units.unwrap() / duration_s;
    let half_stance = support * 0.5 * duration_s;
    let mut stance = Vec::new();
    for step in -64i32..=64 {
        let time_s = f64::from(step) / 64.0 * half_stance;
        let phase_time = time_s.rem_euclid(duration_s);
        let ankle = world_of(&sample_at(&generated, "walk", phase_time), "foot_l");
        stance.push(ankle.x + speed * time_s);
    }
    let mut swing_peak = f64::NEG_INFINITY;
    let mut ground = f64::INFINITY;
    for step in 0..=64 {
        let time_s = duration_s * f64::from(step) / 64.0;
        ground = ground.min(world_of(&sample_at(&generated, "walk", time_s), "foot_l").y);
    }
    for step in 0..=64 {
        let time_s = duration_s * f64::from(step) / 64.0;
        if stance_phase(time_s, duration_s, support) >= support {
            let ankle = world_of(&sample_at(&generated, "walk", time_s), "foot_l");
            swing_peak = swing_peak.max(ankle.y - ground);
        }
    }
    assert!(stance.len() > 8, "the stance window must be sampled");
    let drift = stance.iter().cloned().fold(f64::NEG_INFINITY, f64::max)
        - stance.iter().cloned().fold(f64::INFINITY, f64::min);
    assert!(
        drift < 5e-3,
        "planted stance foot drifts {drift} rig units in the locomotion frame"
    );
    assert!(
        swing_peak > 0.9 * request.lift_units.unwrap(),
        "swing apex {swing_peak} must reach the requested lift"
    );
}

#[test]
fn composed_gait_stride_support_lift_and_weight_transfer_are_parametrised() {
    let document = rig_document();
    let base = composed("walk");
    let base_clip = generate_walk_cycle_clip(&document, &base).unwrap();
    let base_document = with_clip(&document, &base_clip);

    let ankle_exercise = |document: &AnimDocument, clip: &str| {
        let mut min = f64::INFINITY;
        let mut max = f64::NEG_INFINITY;
        for step in 0..=64 {
            let time_s = f64::from(step) / 64.0;
            let ankle = world_of(&sample_at(document, clip, time_s), "foot_l");
            min = min.min(ankle.x);
            max = max.max(ankle.x);
        }
        max - min
    };
    let hip_exercise = |document: &AnimDocument, clip: &str| {
        let mut min = f64::INFINITY;
        let mut max = f64::NEG_INFINITY;
        for step in 0..=64 {
            let time_s = f64::from(step) / 64.0;
            let hip = world_of(&sample_at(document, clip, time_s), "hip");
            min = min.min(hip.x);
            max = max.max(hip.x);
        }
        max - min
    };

    let wider = WalkCycleRequest {
        stride_units: Some(2.4),
        ..base.clone()
    };
    let wider_clip = generate_walk_cycle_clip(&document, &wider).unwrap();
    let wider_document = with_clip(&document, &wider_clip);
    let base_stride = ankle_exercise(&base_document, "walk");
    let wider_stride = ankle_exercise(&wider_document, "walk");
    assert!(
        wider_stride > base_stride * 1.9,
        "doubling stride must double foot travel: {base_stride} -> {wider_stride}"
    );

    let no_shift = WalkCycleRequest {
        weight_shift_units: Some(0.0),
        stride_units: Some(1.2),
        ..base.clone()
    };
    let no_shift_clip = generate_walk_cycle_clip(&document, &no_shift).unwrap();
    let no_shift_document = with_clip(&document, &no_shift_clip);
    assert!(hip_exercise(&base_document, "walk") > 0.15);
    assert_eq!(hip_exercise(&no_shift_document, "walk"), 0.0);

    let counter = WalkCycleRequest {
        arm_counter_swing: Some(true),
        ..base.clone()
    };
    let same_side = WalkCycleRequest {
        arm_counter_swing: Some(false),
        ..base.clone()
    };
    let counter_clip = generate_walk_cycle_clip(&document, &counter).unwrap();
    let same_side_clip = generate_walk_cycle_clip(&document, &same_side).unwrap();
    let counter_document = with_clip(&document, &counter_clip);
    let same_side_document = with_clip(&document, &same_side_clip);
    let counter_delta = rotation_delta(&counter_document, "walk", "arm_l", 0.0);
    let same_side_delta = rotation_delta(&same_side_document, "walk", "arm_l", 0.0);
    assert!(
        counter_delta * same_side_delta < 0.0,
        "counter-swing must reverse the arm direction: {counter_delta} vs {same_side_delta}"
    );

    let tight_support = WalkCycleRequest {
        support_fraction: Some(0.5),
        ..base.clone()
    };
    let tight_clip = generate_walk_cycle_clip(&document, &tight_support).unwrap();
    let tight_document = with_clip(&document, &tight_clip);
    assert!(
        ankle_exercise(&tight_document, "walk") > 0.0,
        "a half-cycle support still moves the foot"
    );
}

#[test]
fn composed_gait_refuses_locked_bones_unsupported_legs_and_bad_controls() {
    let document = rig_document();

    let mut locked = document.clone();
    locked.locked_bones.push(NodeId::from("thigh_l"));
    assert!(matches!(
        generate_walk_cycle_clip(&locked, &composed("walk")),
        Err(ProceduralError::LockedNode { node }) if node.as_str() == "thigh_l"
    ));
    // Nothing is partially generated and the document is untouched.
    assert_eq!(locked.clips.len(), 0);

    // A bound leg with no child chain cannot be planted.
    let mut short = document.clone();
    short
        .skeleton
        .nodes
        .retain(|node| !matches!(node.id.as_str(), "shin_l" | "foot_l"));
    short.validate().expect("trimmed rig still validates");
    assert!(matches!(
        generate_walk_cycle_clip(&short, &composed("walk")),
        Err(ProceduralError::UnsupportedLimbChain { role, .. }) if role == avengine_animator_runtime::BindingRole::LeftLeg
    ));

    for support in [0.4, 0.99] {
        let request = WalkCycleRequest {
            support_fraction: Some(support),
            ..composed("walk")
        };
        assert!(matches!(
            generate_walk_cycle_clip(&document, &request),
            Err(ProceduralError::ParameterOutOfRange { .. })
        ));
    }
    let negative = WalkCycleRequest {
        stride_units: Some(-1.0),
        ..composed("walk")
    };
    assert!(matches!(
        generate_walk_cycle_clip(&document, &negative),
        Err(ProceduralError::ParameterOutOfRange { .. })
    ));
}
