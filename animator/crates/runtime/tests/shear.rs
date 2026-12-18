//! Setup and keyed X and Y shear in sampled bone transforms.
//!
//! A local transform now composes as `T * R * Sh * S`, so a point is scaled,
//! then slanted by `[[1, shear.x], [shear.y, 1]]`, then rotated and translated.
//! Both shear components are zero by default, which reduces to the historical
//! `T * R * S` matrix for every legacy document.

use avengine_animator_runtime::{
    AFFINE_TRS_TOLERANCE, Affine2, NodeSample, Sample, SampleRequest, affine_to_transform,
    compose_world, inherited_parent_frame, sample,
};
use avengine_animator_schema::{
    AnimDocument, Constraint, ConstraintKind, Interpolation, PathMode, PathSegment, PathSpec,
    SCHEMA_VERSION_V2, Transform2d, Vec2, Vec2Key,
};

const FIXTURE_RON: &str = include_str!("../../schema/tests/fixtures/rig_v1.ron");

const EPSILON: f64 = 1e-12;

fn fixture() -> AnimDocument {
    let mut document = AnimDocument::from_ron(FIXTURE_RON).expect("fixture parses and validates");
    document.constraints.clear();
    document
}

fn transform(
    tx: f64,
    ty: f64,
    rotation_rad: f64,
    scale_x: f64,
    scale_y: f64,
    shear_x: f64,
    shear_y: f64,
) -> Transform2d {
    Transform2d {
        translation: Vec2::new(tx, ty),
        rotation_rad,
        scale: Vec2::new(scale_x, scale_y),
        shear: Vec2::new(shear_x, shear_y),
    }
}

fn trs(tx: f64, ty: f64, rotation_rad: f64, scale_x: f64, scale_y: f64) -> Transform2d {
    transform(tx, ty, rotation_rad, scale_x, scale_y, 0.0, 0.0)
}

fn sheared(local: Transform2d, shear_x: f64, shear_y: f64) -> Transform2d {
    Transform2d {
        shear: Vec2::new(shear_x, shear_y),
        ..local
    }
}

fn shear_matrix(shear_x: f64, shear_y: f64) -> Affine2 {
    Affine2 {
        m11: 1.0,
        m12: shear_x,
        m21: shear_y,
        m22: 1.0,
        tx: 0.0,
        ty: 0.0,
    }
}

fn frame_transform(
    node: &avengine_animator_schema::Node,
    parent_local: Transform2d,
) -> Transform2d {
    let parent = Affine2::from_transform(parent_local);
    let scale_x = parent.m11.hypot(parent.m21);
    let determinant = parent.m11 * parent.m22 - parent.m12 * parent.m21;
    Transform2d {
        translation: Vec2::new(parent.tx, parent.ty),
        rotation_rad: if node.inherit_rotation {
            parent.m21.atan2(parent.m11)
        } else {
            0.0
        },
        scale: if node.inherit_scale {
            Vec2::new(scale_x, determinant / scale_x)
        } else {
            Vec2::ONE
        },
        shear: Vec2::ZERO,
    }
}

fn request(clip: Option<&str>, time_s: f64) -> SampleRequest {
    SampleRequest {
        clip: clip.map(Into::into),
        pose: None,
        skin: "default".into(),
        time_s,
    }
}

fn node<'a>(sample: &'a Sample, id: &str) -> &'a NodeSample {
    sample
        .nodes
        .iter()
        .find(|node| node.id.as_str() == id)
        .expect("node present")
}

fn approx(actual: f64, expected: f64, context: &str) {
    assert!(
        (actual - expected).abs() <= EPSILON,
        "{context}: expected {expected} but got {actual}"
    );
}

fn approx_matrix(actual: Affine2, expected: Affine2, context: &str) {
    approx(actual.m11, expected.m11, &format!("{context} m11"));
    approx(actual.m12, expected.m12, &format!("{context} m12"));
    approx(actual.m21, expected.m21, &format!("{context} m21"));
    approx(actual.m22, expected.m22, &format!("{context} m22"));
    approx(actual.tx, expected.tx, &format!("{context} tx"));
    approx(actual.ty, expected.ty, &format!("{context} ty"));
}

/// `T * R * Sh * S` built from the documented order with plain matrices.
fn expected_local(local: Transform2d) -> Affine2 {
    Affine2::from_transform(trs(
        local.translation.x,
        local.translation.y,
        local.rotation_rad,
        local.scale.x,
        local.scale.y,
    ))
    .mul(shear_matrix(local.shear.x, local.shear.y))
}

#[test]
fn shear_composes_after_scale_and_before_rotation() {
    let local = transform(10.0, -4.0, 0.7, 2.0, 3.0, 0.5, -0.25);
    let expected = Affine2::from_transform(trs(10.0, -4.0, 0.0, 1.0, 1.0))
        .mul(Affine2::from_transform(trs(0.0, 0.0, 0.7, 1.0, 1.0)))
        .mul(shear_matrix(0.5, -0.25))
        .mul(Affine2::from_transform(trs(0.0, 0.0, 0.0, 2.0, 3.0)));
    approx_matrix(Affine2::from_transform(local), expected, "T*R*Sh*S");

    // Scale applies before shear: a point on scaled local +Y slants by
    // `shear.x * scaled_y`, then rotation and translation follow.
    let point = local_point(local, Vec2::new(0.0, 1.0));
    let (sin, cos) = local.rotation_rad.sin_cos();
    let scaled = Vec2::new(0.0, 3.0);
    let slanted = Vec2::new(scaled.x + 0.5 * scaled.y, -0.25 * scaled.x + scaled.y);
    let rotated = Vec2::new(
        cos * slanted.x - sin * slanted.y,
        sin * slanted.x + cos * slanted.y,
    );
    approx(point.x, rotated.x + 10.0, "point x");
    approx(point.y, rotated.y - 4.0, "point y");

    // Zero shear is bit-identical to the historical T * R * S matrix.
    let legacy = trs(10.0, -4.0, 0.7, 2.0, 3.0);
    let (sin, cos) = legacy.rotation_rad.sin_cos();
    approx_matrix(
        Affine2::from_transform(legacy),
        Affine2 {
            m11: cos * legacy.scale.x,
            m12: -sin * legacy.scale.y,
            m21: sin * legacy.scale.x,
            m22: cos * legacy.scale.y,
            tx: legacy.translation.x,
            ty: legacy.translation.y,
        },
        "legacy formula",
    );

    let _ = expected_local(local);
}

fn local_point(local: Transform2d, point: Vec2) -> Vec2 {
    Affine2::from_transform(local).transform_point(point)
}

#[test]
fn reflected_and_nonuniform_parents_keep_their_exact_shear_product() {
    let parent_local = transform(-3.0, 2.0, -0.4, -1.0, 2.5, 0.3, 0.6);
    let child_local = transform(1.5, -0.5, 1.1, 0.5, 2.0, -0.2, 0.4);

    let mut document = fixture();
    document.skeleton.nodes[0].local = parent_local;
    document.skeleton.nodes[1].local = child_local;
    document.validate().expect("sheared chain validates");

    let base = sample(&document, &request(None, 0.0)).expect("base pose samples");
    approx_matrix(
        node(&base, "root").world,
        Affine2::from_transform(parent_local),
        "root world",
    );
    approx_matrix(
        node(&base, "body").world,
        Affine2::from_transform(parent_local).mul(Affine2::from_transform(child_local)),
        "body world",
    );

    let arm_local = document.skeleton.nodes[2].local;
    approx_matrix(
        node(&base, "arm").world,
        Affine2::from_transform(parent_local)
            .mul(Affine2::from_transform(child_local))
            .mul(Affine2::from_transform(arm_local)),
        "arm world",
    );

    // The reflected parent's Y axis is flipped, so a local +Y point slants the
    // other way in document space while the shear still acts before rotation.
    let point = node(&base, "body")
        .world
        .transform_point(Vec2::new(0.0, 1.0));
    let expected = Affine2::from_transform(parent_local)
        .mul(Affine2::from_transform(child_local))
        .transform_point(Vec2::new(0.0, 1.0));
    approx(point.x, expected.x, "reflected point x");
    approx(point.y, expected.y, "reflected point y");

    // compose_world agrees with the raw parent product for full inheritance.
    let body_node = &document.skeleton.nodes[1];
    approx_matrix(
        compose_world(Some(Affine2::from_transform(parent_local)), body_node, child_local),
        Affine2::from_transform(parent_local).mul(Affine2::from_transform(child_local)),
        "compose_world",
    );
}

fn body_shear_keys() -> Vec<Vec2Key> {
    vec![
        Vec2Key {
            time_s: 0.0,
            value: Vec2::new(0.0, 0.0),
            interpolation: Interpolation::Linear,
        },
        Vec2Key {
            time_s: 0.4,
            value: Vec2::new(0.8, -0.4),
            interpolation: Interpolation::CubicBezier {
                control1: Vec2::new(0.25, 0.0),
                control2: Vec2::new(0.75, 1.0),
            },
        },
        Vec2Key {
            time_s: 0.8,
            value: Vec2::new(-0.2, 0.6),
            interpolation: Interpolation::Stepped,
        },
        Vec2Key {
            time_s: 1.0,
            value: Vec2::new(0.5, 0.5),
            interpolation: Interpolation::Linear,
        },
    ]
}

fn keyed_document() -> AnimDocument {
    let mut document = fixture();
    document.skeleton.nodes[1].local = sheared(document.skeleton.nodes[1].local, 0.15, -0.05);
    let track = document
        .clips
        .iter_mut()
        .find(|clip| clip.id.as_str() == "idle")
        .and_then(|clip| {
            clip.transform_tracks
                .iter_mut()
                .find(|track| track.node.as_str() == "body")
        })
        .expect("fixture body track");
    track.shear = body_shear_keys();
    document.validate().expect("keyed shear validates");
    document
}

fn sample_body_shear(document: &AnimDocument, time_s: f64) -> Vec2 {
    let sample = sample(document, &request(Some("idle"), time_s)).expect("clip samples");
    node(&sample, "body").local.shear
}

#[test]
fn keyed_shear_interpolates_eases_and_seeks_deterministically() {
    let document = keyed_document();

    assert_eq!(sample_body_shear(&document, 0.0), Vec2::new(0.0, 0.0));
    let quarter = sample_body_shear(&document, 0.2);
    approx(quarter.x, 0.4, "linear segment x");
    approx(quarter.y, -0.2, "linear segment y");

    // The cubic segment has symmetric control points, so its midpoint is the
    // exact component midpoint between the keys at 0.4 and 0.8.
    let middle = sample_body_shear(&document, 0.6);
    approx(middle.x, 0.3, "cubic midpoint x");
    approx(middle.y, 0.1, "cubic midpoint y");

    let middle_before = sample_body_shear(&document, 0.55);
    assert!(middle_before.x > middle.x && middle_before.y < middle.y);
    let middle_after = sample_body_shear(&document, 0.65);
    assert!(middle_after.x < middle.x && middle_after.y > middle.y);

    // The stepped key at 0.8 holds its value until the key at 1.0.
    let held = sample_body_shear(&document, 0.9);
    approx(held.x, -0.2, "stepped hold x");
    approx(held.y, 0.6, "stepped hold y");

    // Seeking backwards and forwards repeats the same values.
    assert_eq!(sample_body_shear(&document, 0.9), held);
    assert_eq!(sample_body_shear(&document, 0.2), quarter);
    assert_eq!(sample_body_shear(&document, 0.0), Vec2::new(0.0, 0.0));
}

#[test]
fn keyed_shear_reaches_the_world_matrix_of_every_child() {
    let document = keyed_document();
    let sampled = sample(&document, &request(Some("idle"), 0.6)).expect("clip samples");
    let body = node(&sampled, "body");
    approx(body.local.shear.x, 0.3, "sampled shear x");
    approx(body.local.shear.y, 0.1, "sampled shear y");

    let root_local = node(&sampled, "root").local;
    approx_matrix(
        body.world,
        Affine2::from_transform(root_local).mul(Affine2::from_transform(body.local)),
        "body world",
    );
    let arm = node(&sampled, "arm");
    approx_matrix(
        arm.world,
        body.world.mul(Affine2::from_transform(arm.local)),
        "arm world",
    );
}

#[test]
fn a_track_without_shear_keys_keeps_the_base_pose_shear() {
    let mut document = keyed_document();
    let track = document
        .clips
        .iter_mut()
        .find(|clip| clip.id.as_str() == "idle")
        .and_then(|clip| {
            clip.transform_tracks
                .iter_mut()
                .find(|track| track.node.as_str() == "body")
        })
        .expect("fixture body track");
    track.shear.clear();

    let sampled = sample(&document, &request(Some("idle"), 0.6)).expect("clip samples");
    assert_eq!(node(&sampled, "body").local.shear, Vec2::new(0.15, -0.05));
    assert!(!node(&sampled, "body").local.translation.is_zero());
}

#[test]
fn partial_inheritance_drops_parent_shear_and_keeps_the_local_one() {
    let mut document = fixture();
    let parent_local = transform(2.0, 1.0, 0.3, 1.5, 0.5, 0.4, -0.2);
    document.skeleton.nodes[0].local = parent_local;
    let child_local = sheared(document.skeleton.nodes[1].local, 0.25, 0.1);
    document.skeleton.nodes[1].local = child_local;

    let full = {
        document.skeleton.nodes[1].inherit_rotation = true;
        document.skeleton.nodes[1].inherit_scale = true;
        document.validate().expect("full inheritance validates");
        let sampled = sample(&document, &request(None, 0.0)).expect("base pose samples");
        node(&sampled, "body").world
    };
    approx_matrix(
        full,
        Affine2::from_transform(parent_local).mul(Affine2::from_transform(child_local)),
        "full inheritance keeps parent shear",
    );

    for (inherit_rotation, inherit_scale) in [(false, true), (true, false)] {
        document.skeleton.nodes[1].inherit_rotation = inherit_rotation;
        document.skeleton.nodes[1].inherit_scale = inherit_scale;
        document.validate().expect("partial inheritance validates");
        let sampled = sample(&document, &request(None, 0.0)).expect("base pose samples");
        let body = node(&sampled, "body");
        assert_eq!(body.local.shear, Vec2::new(0.25, 0.1));
        let frame = inherited_parent_frame(Affine2::from_transform(parent_local), &document.skeleton.nodes[1]);
        approx_matrix(
            body.world,
            frame.mul(Affine2::from_transform(child_local)),
            "partial inheritance rebuilds a shearless frame",
        );
        assert_eq!(
            frame,
            Affine2::from_transform(Transform2d {
                shear: Vec2::ZERO,
                ..frame_transform(&document.skeleton.nodes[1], parent_local)
            }),
            "the rebuilt frame carries no shear"
        );
    }
}

#[test]
fn legacy_documents_keep_zero_shear_and_legacy_worlds() {
    let document = fixture();
    let sampled = sample(&document, &request(None, 0.0)).expect("base pose samples");
    for sampled_node in &sampled.nodes {
        assert_eq!(sampled_node.local.shear, Vec2::ZERO);
    }
    let root_local = node(&sampled, "root").local;
    let body_local = node(&sampled, "body").local;
    approx_matrix(
        node(&sampled, "body").world,
        Affine2::from_transform(root_local).mul(Affine2::from_transform(body_local)),
        "legacy body world",
    );
}

#[test]
fn constraints_keep_the_sampled_shear() {
    let mut document = keyed_document();
    document.schema_version = SCHEMA_VERSION_V2;
    document.skeleton.nodes[2].local = sheared(document.skeleton.nodes[2].local, 0.35, -0.15);

    document.constraints.push(Constraint {
        id: "arm_limit".into(),
        name: String::new(),
        enabled: true,
        blend: 1.0,
        kind: ConstraintKind::RotationLimit {
            node: "arm".into(),
            min_rad: 0.2,
            max_rad: 0.3,
        },
    });
    document.validate().expect("limited sheared rig validates");

    let sampled = sample(&document, &request(Some("idle"), 0.5)).expect("limited rig samples");
    let arm = node(&sampled, "arm");
    approx(arm.local.rotation_rad, 0.2, "rotation clamped upward");
    approx(arm.local.shear.x, 0.35, "shear x preserved");
    approx(arm.local.shear.y, -0.15, "shear y preserved");
    approx_matrix(
        arm.world,
        node(&sampled, "body").world.mul(Affine2::from_transform(arm.local)),
        "arm world after the limit",
    );
}

/// Straight path along `+X`, long enough for the two-joint chain below.
fn chain_path() -> PathSpec {
    PathSpec::new(
        Vec2::ZERO,
        vec![PathSegment::Line {
            to: Vec2::new(4.0, 0.0),
        }],
        false,
    )
}

fn push_chain_path(document: &mut AnimDocument, mode: PathMode, blend: f64) {
    document.constraints.push(Constraint {
        id: "chain_on_path".into(),
        name: String::new(),
        enabled: true,
        blend,
        kind: ConstraintKind::BonePath {
            chain: vec!["body".into(), "arm".into()],
            path: chain_path(),
            spacing: 1.0,
            start: 0.5,
            mode,
        },
    });
    document.validate().expect("bone_path rig validates");
}

fn world_origin(sample: &Sample, id: &str) -> Vec2 {
    let world = node(sample, id).world;
    Vec2::new(world.tx, world.ty)
}

#[test]
fn bone_path_keeps_keyed_shear_and_the_tangent() {
    let mut document = keyed_document();
    document.schema_version = SCHEMA_VERSION_V2;
    push_chain_path(&mut document, PathMode::Tangent, 1.0);

    let sampled = sample(&document, &request(Some("idle"), 0.6)).expect("path samples");
    let body = node(&sampled, "body");
    approx(body.local.shear.x, 0.3, "keyed shear x survives placement");
    approx(body.local.shear.y, 0.1, "keyed shear y survives placement");
    let origin = world_origin(&sampled, "body");
    approx(origin.x, 0.5, "body x at the first sample");
    approx(origin.y, 0.0, "body y at the first sample");
    approx(body.world.m21.atan2(body.world.m11), 0.0, "x axis follows the tangent");
    let arm_origin = world_origin(&sampled, "arm");
    approx(arm_origin.x, 1.5, "arm x at the next sample");
    approx(arm_origin.y, 0.0, "arm y at the next sample");

    let mut half = document.clone();
    half.constraints[0].blend = 0.5;
    let half_sampled = sample(&half, &request(Some("idle"), 0.6)).expect("half blend samples");
    let half_body = node(&half_sampled, "body");
    approx(half_body.local.shear.x, 0.3, "half blend keeps shear x");
    approx(half_body.local.shear.y, 0.1, "half blend keeps shear y");
}

#[test]
fn bone_path_chain_scale_spans_with_shear() {
    let mut document = keyed_document();
    document.schema_version = SCHEMA_VERSION_V2;
    push_chain_path(&mut document, PathMode::ChainScale, 1.0);

    let sampled = sample(&document, &request(Some("idle"), 0.6)).expect("spanning path samples");
    let body = node(&sampled, "body");
    approx(body.local.shear.x, 0.3, "spanning keeps shear x");
    approx(body.local.shear.y, 0.1, "spanning keeps shear y");
    let origin = world_origin(&sampled, "body");
    approx(origin.x, 0.5, "spanning body x at the first sample");
    approx(origin.y, 0.0, "spanning body y at the first sample");
    let arm_origin = world_origin(&sampled, "arm");
    approx(arm_origin.x, 1.5, "spanning arm x at the next sample");
    approx(arm_origin.y, 0.0, "spanning arm y at the next sample");
}

#[test]
fn bone_path_chain_scale_keeps_a_mirrored_scale_with_shear() {
    let mut document = fixture();
    document.schema_version = SCHEMA_VERSION_V2;
    document.skeleton.nodes[1].local = sheared(trs(0.0, 1.5, 0.0, -1.0, 1.0), 0.3, 0.1);
    push_chain_path(&mut document, PathMode::ChainScale, 1.0);

    let sampled = sample(&document, &request(None, 0.0)).expect("mirrored spanning samples");
    let body = node(&sampled, "body");
    approx(body.local.shear.x, 0.3, "mirrored joint keeps shear x");
    approx(body.local.shear.y, 0.1, "mirrored joint keeps shear y");
    assert!(body.local.scale.x < 0.0, "mirrored x scale keeps its sign");
    let arm_origin = world_origin(&sampled, "arm");
    approx(arm_origin.x, 1.5, "mirrored chain reaches the next sample x");
    approx(arm_origin.y, 0.0, "mirrored chain reaches the next sample y");
}

#[test]
fn affine_decomposition_still_rejects_shear() {
    let sheared = transform(1.0, 2.0, 0.3, 1.0, 2.0, 0.4, -0.1);
    let matrix = Affine2::from_transform(sheared);
    assert!(affine_to_transform(matrix).is_none());

    let shearless = trs(1.0, 2.0, 0.3, 1.0, 2.0);
    let recovered = affine_to_transform(Affine2::from_transform(shearless)).expect("TRS decomposes");
    assert_eq!(recovered.shear, Vec2::ZERO);
    approx(recovered.translation.x, shearless.translation.x, "recovered tx");
    approx(recovered.translation.y, shearless.translation.y, "recovered ty");
    approx(recovered.rotation_rad, shearless.rotation_rad, "recovered rotation");
    approx(recovered.scale.x, shearless.scale.x, "recovered scale x");
    approx(recovered.scale.y, shearless.scale.y, "recovered scale y");
    assert!(AFFINE_TRS_TOLERANCE > 0.0);
}
