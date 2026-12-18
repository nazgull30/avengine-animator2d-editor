//! Focused tests for ordered constraint influence and the schema v2
//! `look_at`, `rotation_limit` and `copy_transform` modifier solvers.
//!
//! Every case builds on the committed schema fixtures so the same validated
//! documents exercise the v1 `ik`/`transform` paths and the v2 modifier paths.

use avengine_animator_runtime::{
    AngleJoint, AngleModifierPreset, DiscreteTrackPolicy, MixLayer, MixLayerMode, MixRequest,
    NodeSample, Sample, SampleError, SampleRequest, mix, sample, sample_angle_modifier,
};
use avengine_animator_schema::{
    AnimDocument, Clip, Constraint, ConstraintKind, CopyCoefficients, InfluenceTrack,
    Interpolation, NodeId, ScalarKey, Transform2d, Vec2,
};

const FIXTURE_V1: &str = include_str!("../../schema/tests/fixtures/rig_v1.ron");
const FIXTURE_V2: &str = include_str!("../../schema/tests/fixtures/rig_v2.ron");

const TAU: f64 = std::f64::consts::TAU;

fn trs(tx: f64, ty: f64, rotation: f64, sx: f64, sy: f64) -> Transform2d {
    Transform2d {
        translation: Vec2::new(tx, ty),
        rotation_rad: rotation,
        scale: Vec2::new(sx, sy),
        shear: Vec2::ZERO,
    }
}

fn identity() -> Transform2d {
    trs(0.0, 0.0, 0.0, 1.0, 1.0)
}

fn v1_document() -> AnimDocument {
    AnimDocument::from_ron(FIXTURE_V1).expect("rig_v1 parses and validates")
}

/// `rig_v2` with no constraints and no influence tracks: a validated v2
/// skeleton, slot set and clip that individual cases add to.
fn v2_base() -> AnimDocument {
    let mut doc = AnimDocument::from_ron(FIXTURE_V2).expect("rig_v2 parses and validates");
    doc.constraints.clear();
    for clip in &mut doc.clips {
        clip.influence_tracks.clear();
    }
    doc.validate().expect("cleared v2 document validates");
    doc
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

fn rotation(sample: &Sample, id: &str) -> f64 {
    node(sample, id).local.rotation_rad
}

fn clip_mut<'a>(doc: &'a mut AnimDocument, id: &str) -> &'a mut Clip {
    doc.clips
        .iter_mut()
        .find(|clip| clip.id.as_str() == id)
        .expect("clip present")
}

fn scalar_key(time_s: f64, value: f64, interpolation: Interpolation) -> ScalarKey {
    ScalarKey {
        time_s,
        value,
        interpolation,
    }
}

fn linear_key(time_s: f64, value: f64) -> ScalarKey {
    scalar_key(time_s, value, Interpolation::Linear)
}

fn influence_track(constraint: &str, keys: Vec<ScalarKey>) -> InfluenceTrack {
    InfluenceTrack {
        constraint: constraint.into(),
        keys,
    }
}

fn look_at(
    id: &str,
    node: &str,
    target: Vec2,
    offset_rad: f64,
    max_angle_rad: Option<f64>,
    blend: f64,
    enabled: bool,
) -> Constraint {
    Constraint {
        id: id.into(),
        name: String::new(),
        enabled,
        blend,
        kind: ConstraintKind::LookAt {
            node: NodeId::from(node),
            target,
            offset_rad,
            max_angle_rad,
        },
    }
}

fn rotation_limit(
    id: &str,
    node: &str,
    min_rad: f64,
    max_rad: f64,
    blend: f64,
    enabled: bool,
) -> Constraint {
    Constraint {
        id: id.into(),
        name: String::new(),
        enabled,
        blend,
        kind: ConstraintKind::RotationLimit {
            node: NodeId::from(node),
            min_rad,
            max_rad,
        },
    }
}

fn copy_transform(
    id: &str,
    source: &str,
    target: &str,
    coefficients: CopyCoefficients,
    blend: f64,
    enabled: bool,
) -> Constraint {
    Constraint {
        id: id.into(),
        name: String::new(),
        enabled,
        blend,
        kind: ConstraintKind::CopyTransform {
            source: NodeId::from(source),
            target: NodeId::from(target),
            coefficients,
        },
    }
}

fn full_coefficients() -> CopyCoefficients {
    CopyCoefficients::default()
}

fn approx(left: f64, right: f64, epsilon: f64) {
    assert!(
        (left - right).abs() <= epsilon,
        "expected {right} but got {left} (eps {epsilon})"
    );
}

fn approx_vec(left: Vec2, right: Vec2, epsilon: f64) {
    approx(left.x, right.x, epsilon);
    approx(left.y, right.y, epsilon);
}

fn assert_finite_sample(sample: &Sample) {
    for item in &sample.nodes {
        for value in [
            item.local.translation.x,
            item.local.translation.y,
            item.local.rotation_rad,
            item.local.scale.x,
            item.local.scale.y,
            item.world.m11,
            item.world.m12,
            item.world.m21,
            item.world.m22,
            item.world.tx,
            item.world.ty,
        ] {
            assert!(value.is_finite(), "non-finite node value {value}");
        }
    }
}

fn world_origin(sample: &Sample, id: &str) -> Vec2 {
    let world = node(sample, id).world;
    Vec2::new(world.tx, world.ty)
}

fn sub(left: Vec2, right: Vec2) -> Vec2 {
    Vec2::new(left.x - right.x, left.y - right.y)
}

fn cross(left: Vec2, right: Vec2) -> f64 {
    left.x * right.y - left.y * right.x
}

fn dot(left: Vec2, right: Vec2) -> f64 {
    left.x * right.x + left.y * right.y
}

/// Assert that the node's local `+X` world axis points at `target`.
fn assert_aims_at(sample: &Sample, id: &str, target: Vec2) {
    let world = node(sample, id).world;
    let origin = Vec2::new(world.tx, world.ty);
    let axis = sub(world.transform_point(Vec2::new(1.0, 0.0)), origin);
    let to_target = sub(target, origin);
    assert!(
        dot(axis, to_target) > 0.0,
        "aim axis {axis:?} points away from target {target:?}"
    );
    let alignment =
        cross(axis, to_target).abs() / (axis.x.hypot(axis.y) * to_target.x.hypot(to_target.y));
    assert!(
        alignment <= 1e-9,
        "aim axis misalignment {alignment} for node {id}"
    );
}

// ---------------------------------------------------------------------------
// look_at
// ---------------------------------------------------------------------------

#[test]
fn look_at_full_influence_aims_the_local_axis_at_the_target() {
    let mut doc = v2_base();
    let target = Vec2::new(1.5, 0.5);
    doc.constraints
        .push(look_at("aim", "arm", target, 0.0, None, 1.0, true));
    doc.validate().unwrap();

    let sampled = sample(&doc, &request(None, 0.0)).unwrap();
    assert_finite_sample(&sampled);
    assert_aims_at(&sampled, "arm", target);

    // arm origin is (0.75, 0.25) in body space and the target is (1.5, 0.5) in
    // root space; body is a pure translation of (0, 1.5), so the local aim
    // direction is (0.75, -1.25).
    approx(rotation(&sampled, "arm"), (-1.25f64).atan2(0.75), 1e-12);
}

#[test]
fn look_at_partial_and_zero_influence_blend_the_local_rotation() {
    let target = Vec2::new(1.5, 0.5);
    let solved = (-1.25f64).atan2(0.75);

    let mut partial = v2_base();
    partial
        .constraints
        .push(look_at("aim", "arm", target, 0.0, None, 0.5, true));
    partial.validate().unwrap();
    let sampled = sample(&partial, &request(None, 0.0)).unwrap();
    approx(rotation(&sampled, "arm"), solved * 0.5, 1e-12);

    let mut zero = v2_base();
    zero.constraints
        .push(look_at("aim", "arm", target, 0.0, None, 0.0, true));
    zero.validate().unwrap();
    let zero_sample = sample(&zero, &request(None, 0.0)).unwrap();

    let mut disabled = v2_base();
    disabled
        .constraints
        .push(look_at("aim", "arm", target, 0.0, None, 1.0, false));
    disabled.validate().unwrap();
    let disabled_sample = sample(&disabled, &request(None, 0.0)).unwrap();

    let bare = v2_base();
    bare.validate().unwrap();
    let bare_sample = sample(&bare, &request(None, 0.0)).unwrap();

    assert_eq!(zero_sample.nodes, bare_sample.nodes);
    assert_eq!(disabled_sample.nodes, bare_sample.nodes);
    approx(rotation(&zero_sample, "arm"), 0.0, 0.0);
}

#[test]
fn look_at_offset_and_max_angle_clamp_the_rotation_magnitude() {
    let mut doc = v2_base();
    doc.constraints.push(look_at(
        "aim",
        "arm",
        Vec2::new(1.5, 0.5),
        0.2,
        Some(0.5),
        // A keyed-free constant influence that is not 1 must not skip the clamp.
        1.0,
        true,
    ));
    doc.validate().unwrap();

    let sampled = sample(&doc, &request(None, 0.0)).unwrap();
    let solved = (-1.25f64).atan2(0.75) + 0.2;
    assert!(solved.abs() > 0.5, "test geometry must exceed the clamp");
    approx(rotation(&sampled, "arm"), -0.5, 1e-12);
    approx(rotation(&sampled, "arm").abs(), 0.5, 1e-12);
}

#[test]
fn look_at_solves_in_parent_space_for_a_transformed_parent() {
    let mut doc = v2_base();
    doc.skeleton.nodes[1].local = trs(0.3, 1.2, 0.7, 1.5, 0.5);
    let target = Vec2::new(1.5, 0.5);
    doc.constraints
        .push(look_at("aim", "arm", target, 0.0, None, 1.0, true));
    doc.validate().unwrap();

    let sampled = sample(&doc, &request(None, 0.0)).unwrap();
    assert_finite_sample(&sampled);
    assert_aims_at(&sampled, "arm", target);

    // Expected value: the target in body space minus the arm origin in body
    // space, with the arm origin at local (0.75, 0.25) of the body.
    let body = node(&sampled, "body").world;
    let inverse = inverse_of(body);
    let target_in_body = inverse.transform_point(target);
    let direction = sub(target_in_body, Vec2::new(0.75, 0.25));
    approx(
        rotation(&sampled, "arm"),
        direction.y.atan2(direction.x),
        1e-9,
    );
}

fn inverse_of(matrix: avengine_animator_runtime::Affine2) -> avengine_animator_runtime::Affine2 {
    let determinant = matrix.m11 * matrix.m22 - matrix.m12 * matrix.m21;
    let inverse_determinant = 1.0 / determinant;
    avengine_animator_runtime::Affine2 {
        m11: matrix.m22 * inverse_determinant,
        m12: -matrix.m12 * inverse_determinant,
        m21: -matrix.m21 * inverse_determinant,
        m22: matrix.m11 * inverse_determinant,
        tx: (matrix.m12 * matrix.ty - matrix.m22 * matrix.tx) * inverse_determinant,
        ty: (matrix.m21 * matrix.tx - matrix.m11 * matrix.ty) * inverse_determinant,
    }
}

#[test]
fn look_at_degenerate_direction_leaves_the_node_unchanged() {
    let mut doc = v2_base();
    // The arm world origin is (0.75, 1.75); aiming at exactly that point has no
    // direction and must be a finite no-op.
    let origin = Vec2::new(0.75, 1.75);
    doc.constraints
        .push(look_at("aim", "arm", origin, 0.0, None, 1.0, true));
    doc.validate().unwrap();

    let sampled = sample(&doc, &request(None, 0.0)).unwrap();
    assert_finite_sample(&sampled);
    approx(rotation(&sampled, "arm"), 0.0, 0.0);

    // A singular parent world is the second degenerate case.
    let mut singular = v2_base();
    singular.skeleton.nodes[1].local = trs(0.0, 1.5, 0.0, 0.0, 1.0);
    singular.constraints.push(look_at(
        "aim",
        "arm",
        Vec2::new(1.5, 0.5),
        0.0,
        None,
        1.0,
        true,
    ));
    singular.validate().unwrap();
    let sampled = sample(&singular, &request(None, 0.0)).unwrap();
    assert_finite_sample(&sampled);
    approx(rotation(&sampled, "arm"), 0.0, 0.0);
}

// ---------------------------------------------------------------------------
// rotation_limit
// ---------------------------------------------------------------------------

#[test]
fn rotation_limit_clamps_outside_values_into_the_range() {
    for (pre, min, max, expected) in [
        (0.0, 0.5, 1.0, 0.5),
        (2.0, 0.5, 1.0, 1.0),
        (0.0, -0.1, 0.1, 0.0),
        (3.0, -0.1, 0.1, 0.1),
        (-3.0, -0.1, 0.1, -0.1),
        // Already inside an allowed equivalent: keep the exact raw value so
        // partial influence never flips by a full turn.
        (6.2, -0.1, 0.1, 6.2),
        // A rotation below the range clamps up to the near endpoint.
        (0.9, 1.5, 2.0, 1.5),
    ] {
        let mut doc = v2_base();
        doc.skeleton.nodes[2].local = trs(0.75, 0.25, pre, 1.0, 1.0);
        doc.constraints
            .push(rotation_limit("limit", "arm", min, max, 1.0, true));
        doc.validate().unwrap();
        let sampled = sample(&doc, &request(None, 0.0)).unwrap();
        approx(rotation(&sampled, "arm"), expected, 1e-12);
        let wrapped = {
            let mut value = rotation(&sampled, "arm").rem_euclid(TAU);
            if value > std::f64::consts::PI {
                value -= TAU;
            }
            value
        };
        let span = max - min;
        assert!(
            (wrapped - min).rem_euclid(TAU) <= span + 1e-12,
            "rotation {wrapped} outside limit {min}..={max}"
        );
    }
}

#[test]
fn rotation_limit_blends_and_skips_at_zero_influence() {
    let mut doc = v2_base();
    doc.skeleton.nodes[2].local = trs(0.75, 0.25, 1.0, 1.0, 1.0);
    doc.constraints
        .push(rotation_limit("limit", "arm", -0.5, 0.5, 0.25, true));
    doc.validate().unwrap();
    let sampled = sample(&doc, &request(None, 0.0)).unwrap();
    approx(rotation(&sampled, "arm"), 1.0 + (0.5 - 1.0) * 0.25, 1e-12);

    let mut zero = v2_base();
    zero.skeleton.nodes[2].local = trs(0.75, 0.25, 1.0, 1.0, 1.0);
    zero.constraints
        .push(rotation_limit("limit", "arm", -0.5, 0.5, 0.0, true));
    zero.validate().unwrap();
    let sampled = sample(&zero, &request(None, 0.0)).unwrap();
    approx(rotation(&sampled, "arm"), 1.0, 0.0);
}

// ---------------------------------------------------------------------------
// copy_transform
// ---------------------------------------------------------------------------

#[test]
fn copy_transform_copies_world_channels_through_a_transformed_parent() {
    let mut doc = v2_base();
    doc.skeleton.nodes[1].local = trs(0.3, 1.2, 0.7, 1.5, 0.5);
    doc.constraints.push(copy_transform(
        "copy",
        "body",
        "ik_target",
        full_coefficients(),
        1.0,
        true,
    ));
    doc.validate().unwrap();

    let sampled = sample(&doc, &request(None, 0.0)).unwrap();
    assert_finite_sample(&sampled);
    let body = node(&sampled, "body").world;
    let target = node(&sampled, "ik_target").world;
    approx_vec(
        Vec2::new(target.tx, target.ty),
        Vec2::new(body.tx, body.ty),
        1e-9,
    );
    approx(target.m11, body.m11, 1e-9);
    approx(target.m12, body.m12, 1e-9);
    approx(target.m21, body.m21, 1e-9);
    approx(target.m22, body.m22, 1e-9);
}

#[test]
fn copy_transform_weights_each_channel_independently() {
    let mut doc = v2_base();
    doc.skeleton.nodes[1].local = trs(0.3, 1.2, 0.7, 1.5, 0.5);
    doc.constraints.push(copy_transform(
        "copy",
        "body",
        "ik_target",
        CopyCoefficients {
            translation_x: 0.0,
            translation_y: 1.0,
            rotation: 0.5,
            scale_x: 0.0,
            scale_y: 1.0,
        },
        1.0,
        true,
    ));
    doc.validate().unwrap();

    let sampled = sample(&doc, &request(None, 0.0)).unwrap();
    let target = node(&sampled, "ik_target").local;
    // Incoming ik_target local is (1.5, 0.5, 0.0, 1.0, 1.0); the copied body
    // world channels through the identity root parent are (0.3, 1.2, 0.7, 1.5,
    // 0.5).
    approx(target.translation.x, 1.5, 1e-12);
    approx(target.translation.y, 1.2, 1e-12);
    approx(target.rotation_rad, 0.35, 1e-12);
    approx(target.scale.x, 1.0, 1e-12);
    approx(target.scale.y, 0.5, 1e-12);
}

#[test]
fn copy_transform_zero_coefficients_are_an_exact_no_op() {
    let mut doc = v2_base();
    doc.skeleton.nodes[1].local = trs(0.3, 1.2, 0.7, 1.5, 0.5);
    doc.constraints.push(copy_transform(
        "copy",
        "body",
        "ik_target",
        CopyCoefficients {
            translation_x: 0.0,
            translation_y: 0.0,
            rotation: 0.0,
            scale_x: 0.0,
            scale_y: 0.0,
        },
        1.0,
        true,
    ));
    doc.validate().unwrap();

    let mut bare = v2_base();
    bare.skeleton.nodes[1].local = trs(0.3, 1.2, 0.7, 1.5, 0.5);
    bare.validate().unwrap();

    let sampled = sample(&doc, &request(None, 0.0)).unwrap();
    let bare_sample = sample(&bare, &request(None, 0.0)).unwrap();
    assert_eq!(sampled.nodes, bare_sample.nodes);
}

#[test]
fn copy_transform_rejects_a_self_reference_without_panicking() {
    let mut doc = v2_base();
    // Bypass validation to prove the runtime guard: the sampler must still
    // report an explicit error rather than produce NaN.
    doc.skeleton.nodes[1].local = identity();
    doc.constraints.push(copy_transform(
        "copy",
        "body",
        "body",
        full_coefficients(),
        1.0,
        true,
    ));
    let error = sample(&doc, &request(None, 0.0)).unwrap_err();
    match error {
        SampleError::InvalidConstraint { constraint, reason } => {
            assert_eq!(constraint.as_str(), "copy");
            assert!(reason.contains("must differ"), "unexpected reason {reason}");
        }
        other => panic!("unexpected error {other:?}"),
    }
}

// ---------------------------------------------------------------------------
// Ordered stack, sequential FK and influence curves
// ---------------------------------------------------------------------------

#[test]
fn constraint_order_is_document_order_with_fresh_forward_kinematics() {
    let target = Vec2::new(1.5, 0.5);
    let mut forward = v2_base();
    forward
        .constraints
        .push(look_at("aim", "body", target, 0.0, None, 1.0, true));
    forward.constraints.push(copy_transform(
        "follow",
        "arm",
        "ik_target",
        CopyCoefficients {
            translation_x: 1.0,
            translation_y: 1.0,
            rotation: 0.0,
            scale_x: 0.0,
            scale_y: 0.0,
        },
        1.0,
        true,
    ));
    forward.validate().unwrap();

    let mut reversed = v2_base();
    reversed.constraints.push(copy_transform(
        "follow",
        "arm",
        "ik_target",
        CopyCoefficients {
            translation_x: 1.0,
            translation_y: 1.0,
            rotation: 0.0,
            scale_x: 0.0,
            scale_y: 0.0,
        },
        1.0,
        true,
    ));
    reversed
        .constraints
        .push(look_at("aim", "body", target, 0.0, None, 1.0, true));
    reversed.validate().unwrap();

    let forward_sample = sample(&forward, &request(None, 0.0)).unwrap();
    let reversed_sample = sample(&reversed, &request(None, 0.0)).unwrap();

    // Forward order: the copy reads the arm origin after `look_at` rotated the
    // body, so the target lands exactly on the final arm origin.
    approx_vec(
        world_origin(&forward_sample, "ik_target"),
        world_origin(&forward_sample, "arm"),
        1e-9,
    );
    // Reversed order: the copy reads the unrotated arm origin (body local
    // translation plus the arm local translation).
    approx_vec(
        world_origin(&reversed_sample, "ik_target"),
        Vec2::new(0.75, 1.75),
        1e-12,
    );
    assert!(
        (world_origin(&forward_sample, "ik_target").x
            - world_origin(&reversed_sample, "ik_target").x)
            .abs()
            > 1e-3,
        "document order must change the result"
    );
}

#[test]
fn influence_curve_overrides_blend_with_clamped_interpolated_values() {
    let mut doc = v2_base();
    doc.constraints
        .push(rotation_limit("arm_limit", "arm", 0.2, 0.4, 1.0, true));
    clip_mut(&mut doc, "aim_cycle").influence_tracks = vec![influence_track(
        "arm_limit",
        vec![
            linear_key(0.0, 0.0),
            linear_key(0.5, 1.0),
            linear_key(1.0, 0.25),
        ],
    )];
    doc.validate().unwrap();

    // Clip-local arm rotation is `0.0 -> 0.5` linear over one second.
    let bake = |time_s: f64| {
        sample(&doc, &request(Some("aim_cycle"), time_s))
            .unwrap()
            .nodes
            .iter()
            .find(|node| node.id.as_str() == "arm")
            .unwrap()
            .local
            .rotation_rad
    };

    // Zero influence: exact no-op.
    approx(bake(0.0), 0.0, 1e-12);
    // Half influence (keys 0.0 -> 1.0 at 0.25 s): clamp 0.125 -> 0.2 and blend.
    approx(bake(0.25), 0.125 + (0.2 - 0.125) * 0.5, 1e-12);
    // Full influence but already inside the range: unchanged clip value.
    approx(bake(0.5), 0.25, 1e-12);
    // Partial influence 0.4 at 0.9 s: clamp 0.45 -> 0.4 and blend.
    approx(bake(0.9), 0.45 + (0.4 - 0.45) * 0.4, 1e-12);
}

#[test]
fn keyed_influence_zero_half_one_drives_the_visible_pose() {
    let mut doc = v2_base();
    // The keyed curve replaces this zero legacy blend entirely.
    doc.constraints
        .push(rotation_limit("arm_limit", "arm", 0.15, 0.2, 0.0, true));
    clip_mut(&mut doc, "aim_cycle").influence_tracks = vec![influence_track(
        "arm_limit",
        vec![
            linear_key(0.0, 0.0),
            linear_key(0.5, 0.5),
            linear_key(1.0, 1.0),
        ],
    )];
    // A non-looping clip reaches the key at exactly 1.0 s; a looping clip wraps
    // that sample time to 0.0 before any influence curve is evaluated.
    clip_mut(&mut doc, "aim_cycle").looping = false;
    doc.validate().unwrap();

    // The clip rotates the arm 0.0 -> 0.5 over one second. At these key times
    // and between them, the curve must equal a legacy constraint whose constant
    // `blend` is that sampled value, including the resolved slots and drawables.
    for (time_s, influence) in [
        (0.0, 0.0),
        (0.25, 0.25),
        (0.5, 0.5),
        (0.75, 0.75),
        (1.0, 1.0),
    ] {
        let sampled = sample(&doc, &request(Some("aim_cycle"), time_s)).unwrap();
        let mut legacy = doc.clone();
        for clip in &mut legacy.clips {
            clip.influence_tracks.clear();
        }
        legacy.constraints[0].blend = influence;
        legacy.validate().unwrap();
        let legacy_sample = sample(&legacy, &request(Some("aim_cycle"), time_s)).unwrap();

        assert_eq!(sampled.nodes, legacy_sample.nodes, "influence at {time_s}");
        assert_eq!(sampled.slots, legacy_sample.slots, "slots at {time_s}");
        assert_eq!(
            sampled.drawables, legacy_sample.drawables,
            "drawables at {time_s}"
        );
    }

    let zero = sample(&doc, &request(Some("aim_cycle"), 0.0)).unwrap();
    let half = sample(&doc, &request(Some("aim_cycle"), 0.5)).unwrap();
    let full = sample(&doc, &request(Some("aim_cycle"), 1.0)).unwrap();
    let bare = sample(&v2_base(), &request(Some("aim_cycle"), 0.0)).unwrap();

    // Zero influence is an exact no-op in the nodes and the visible pose.
    assert_eq!(zero.nodes, bare.nodes);
    assert_eq!(zero.slots, bare.slots);
    assert_eq!(zero.drawables, bare.drawables);
    // Half a key blends the clamped candidate into the clip rotation: the clip's
    // 0.25 rad at 0.5 s clamps to 0.2 rad at influence 0.5.
    approx(rotation(&half, "arm"), 0.25 + (0.2 - 0.25) * 0.5, 1e-12);
    // Full influence applies the clamp: the clip's 0.5 rad becomes 0.2 rad.
    approx(rotation(&full, "arm"), 0.2, 1e-12);
    // The resolved visible pose follows the same influence: zero, half and full
    // cannot share the arm slot or its drawable transform.
    assert_ne!(zero.slots, half.slots);
    assert_ne!(half.slots, full.slots);
    assert_ne!(zero.drawables, full.drawables);
}

#[test]
fn stepped_influence_holds_the_left_key_between_keys() {
    let mut doc = v2_base();
    doc.constraints
        .push(rotation_limit("arm_limit", "arm", 0.15, 0.2, 0.0, true));
    let stepped = |time_s: f64, value: f64| scalar_key(time_s, value, Interpolation::Stepped);
    clip_mut(&mut doc, "aim_cycle").influence_tracks = vec![influence_track(
        "arm_limit",
        vec![stepped(0.0, 0.0), stepped(0.5, 0.5), stepped(1.0, 1.0)],
    )];
    // Non-looping so the 1.0 s key is reachable instead of wrapping to 0.0 s.
    clip_mut(&mut doc, "aim_cycle").looping = false;
    doc.validate().unwrap();

    // Between keys a stepped curve keeps its left key: 0.0 at 0.25 s and 0.5
    // at 0.75 s, which must match the equivalent constant legacy blend.
    for (time_s, influence) in [(0.25, 0.0), (0.5, 0.5), (0.75, 0.5), (1.0, 1.0)] {
        let sampled = sample(&doc, &request(Some("aim_cycle"), time_s)).unwrap();
        let mut legacy = doc.clone();
        for clip in &mut legacy.clips {
            clip.influence_tracks.clear();
        }
        legacy.constraints[0].blend = influence;
        legacy.validate().unwrap();
        let legacy_sample = sample(&legacy, &request(Some("aim_cycle"), time_s)).unwrap();
        assert_eq!(
            sampled.nodes, legacy_sample.nodes,
            "stepped influence at {time_s}"
        );
        assert_eq!(
            sampled.slots, legacy_sample.slots,
            "stepped slots at {time_s}"
        );
        assert_eq!(
            sampled.drawables, legacy_sample.drawables,
            "stepped drawables at {time_s}"
        );
    }
}

#[test]
fn influence_curve_is_sampled_at_the_normalized_looping_time() {
    let mut doc = v2_base();
    doc.constraints
        .push(rotation_limit("arm_limit", "arm", 0.2, 0.4, 1.0, true));
    clip_mut(&mut doc, "aim_cycle").influence_tracks = vec![influence_track(
        "arm_limit",
        vec![
            linear_key(0.0, 0.0),
            linear_key(0.5, 1.0),
            linear_key(1.0, 0.25),
        ],
    )];
    doc.validate().unwrap();

    let inside = sample(&doc, &request(Some("aim_cycle"), 0.25)).unwrap();
    let wrapped = sample(&doc, &request(Some("aim_cycle"), 1.25)).unwrap();
    approx(wrapped.time_s, 0.25, 1e-12);
    assert_eq!(wrapped.nodes, inside.nodes);
}

#[test]
fn influence_bezier_overshoot_is_clamped_to_one() {
    let mut doc = v2_base();
    doc.constraints
        .push(rotation_limit("arm_limit", "arm", 0.1, 0.2, 0.5, true));
    let clip = clip_mut(&mut doc, "aim_cycle");
    clip.looping = false;
    clip.transform_tracks[0].rotation = vec![linear_key(0.0, 0.0), linear_key(1.0, 0.5)];
    clip.influence_tracks = vec![influence_track(
        "arm_limit",
        vec![
            scalar_key(
                0.0,
                0.0,
                Interpolation::CubicBezier {
                    control1: Vec2::new(0.2, 3.0),
                    control2: Vec2::new(0.8, 3.0),
                },
            ),
            linear_key(1.0, 1.0),
        ],
    )];
    doc.validate().unwrap();

    // At 0.5 s the Bezier interpolates ~2.375, which must clamp to 1.0 and
    // therefore apply the clamp fully (and replace, not scale, `blend == 0.5`).
    let at_mid = sample(&doc, &request(Some("aim_cycle"), 0.5)).unwrap();
    approx(rotation(&at_mid, "arm"), 0.2, 1e-9);

    let near_start = sample(&doc, &request(Some("aim_cycle"), 0.001)).unwrap();
    let pre = 0.5 * 0.001;
    let influence = cubic_influence(0.001);
    approx(
        rotation(&near_start, "arm"),
        pre + (0.1 - pre) * influence,
        1e-6,
    );
}

/// Independent reference evaluation of the Bezier influence track used above.
fn cubic_influence(time_s: f64) -> f64 {
    let control1 = (0.2f64, 3.0f64);
    let control2 = (0.8f64, 3.0f64);
    let mut low = 0.0f64;
    let mut high = 1.0f64;
    for _ in 0..200 {
        let mid = (low + high) * 0.5;
        let x = 3.0 * (1.0 - mid).powi(2) * mid * control1.0
            + 3.0 * (1.0 - mid) * mid.powi(2) * control2.0
            + mid.powi(3);
        if x < time_s {
            low = mid;
        } else {
            high = mid;
        }
    }
    let s = (low + high) * 0.5;
    let y = 3.0 * (1.0 - s).powi(2) * s * control1.1
        + 3.0 * (1.0 - s) * s.powi(2) * control2.1
        + s.powi(3);
    y.clamp(0.0, 1.0)
}

#[test]
fn influence_keys_apply_to_legacy_kinds_with_zero_default_blend() {
    let ik = Constraint {
        id: "upper_ik".into(),
        name: String::new(),
        enabled: true,
        blend: 0.0,
        kind: ConstraintKind::Ik {
            chain: vec!["body".into(), "arm".into()],
            target: "ik_target".into(),
            iterations: 32,
            tolerance: 1e-9,
            pole: Some(Vec2::new(0.5, 2.0)),
        },
    };

    // Non-zero key: the legacy constraint applies even though `blend` is 0.
    let mut keyed = v2_base();
    keyed.constraints.push(ik.clone());
    clip_mut(&mut keyed, "aim_cycle").influence_tracks =
        vec![influence_track("upper_ik", vec![linear_key(0.0, 1.0)])];
    keyed.validate().unwrap();

    // Zero key: same document, constraint does not contribute.
    let mut zero_key = v2_base();
    zero_key.constraints.push(ik.clone());
    clip_mut(&mut zero_key, "aim_cycle").influence_tracks =
        vec![influence_track("upper_ik", vec![linear_key(0.0, 0.0)])];
    zero_key.validate().unwrap();

    // Disabled: keys never revive a disabled constraint.
    let mut disabled = v2_base();
    let mut disabled_ik = ik.clone();
    disabled_ik.enabled = false;
    disabled.constraints.push(disabled_ik);
    clip_mut(&mut disabled, "aim_cycle").influence_tracks =
        vec![influence_track("upper_ik", vec![linear_key(0.0, 1.0)])];
    disabled.validate().unwrap();

    let bare = v2_base();
    bare.validate().unwrap();

    let keyed_sample = sample(&keyed, &request(Some("aim_cycle"), 0.5)).unwrap();
    let zero_sample = sample(&zero_key, &request(Some("aim_cycle"), 0.5)).unwrap();
    let disabled_sample = sample(&disabled, &request(Some("aim_cycle"), 0.5)).unwrap();
    let bare_sample = sample(&bare, &request(Some("aim_cycle"), 0.5)).unwrap();

    approx(rotation(&bare_sample, "arm"), 0.25, 1e-12);
    assert!(
        (rotation(&keyed_sample, "arm") - rotation(&bare_sample, "arm")).abs() > 1e-3,
        "non-zero influence key must enable the legacy constraint"
    );
    assert_eq!(zero_sample.nodes, bare_sample.nodes);
    assert_eq!(disabled_sample.nodes, bare_sample.nodes);
}

// ---------------------------------------------------------------------------
// Mixing, angle offsets and explicit unsupported kinds
// ---------------------------------------------------------------------------

#[test]
fn mix_resolves_keyed_influence_from_the_layer_time() {
    let mut doc = v2_base();
    doc.constraints
        .push(rotation_limit("arm_limit", "arm", 0.2, 0.4, 1.0, true));
    clip_mut(&mut doc, "aim_cycle").influence_tracks = vec![influence_track(
        "arm_limit",
        vec![linear_key(0.0, 0.0), linear_key(1.0, 0.0)],
    )];
    doc.validate().unwrap();

    let mixed = mix(
        &doc,
        &MixRequest {
            pose: None,
            skin: "default".into(),
            layers: vec![MixLayer {
                clip: "aim_cycle".into(),
                time_s: 0.0,
                weight: 1.0,
                mode: MixLayerMode::Override,
                enabled: true,
                mask: None,
            }],
            discrete_policy: DiscreteTrackPolicy::TopmostActiveLayer,
        },
    )
    .unwrap();
    // The composite pose has no single clip time, but the keyed layer curve
    // resolves at that layer's normalized time: a zero key suppresses the entry
    // instead of falling back to the constant blend.
    approx(rotation(&mixed, "arm"), 0.0, 1e-12);
    assert_eq!(mixed.clip, None);
    approx(mixed.time_s, 0.0, 0.0);

    // The single full-weight layer agrees with the ordinary sample of the clip.
    let sampled = sample(&doc, &request(Some("aim_cycle"), 0.0)).unwrap();
    approx(rotation(&sampled, "arm"), 0.0, 1e-12);
    assert_eq!(mixed.nodes, sampled.nodes);

    // A partial keyed influence still runs the entry once, on the mixed pose.
    let mut partial = doc.clone();
    clip_mut(&mut partial, "aim_cycle").influence_tracks = vec![influence_track(
        "arm_limit",
        vec![linear_key(0.0, 0.5), linear_key(1.0, 0.5)],
    )];
    partial.validate().unwrap();
    let partial_mix = mix(
        &partial,
        &MixRequest {
            pose: None,
            skin: "default".into(),
            layers: vec![MixLayer {
                clip: "aim_cycle".into(),
                time_s: 0.0,
                weight: 1.0,
                mode: MixLayerMode::Override,
                enabled: true,
                mask: None,
            }],
            discrete_policy: DiscreteTrackPolicy::TopmostActiveLayer,
        },
    )
    .unwrap();
    assert_eq!(
        partial_mix.nodes,
        sample(&partial, &request(Some("aim_cycle"), 0.0))
            .unwrap()
            .nodes
    );
}

#[test]
fn mix_keeps_the_constant_blend_without_a_keyed_curve() {
    // A legacy entry without an influence curve keeps its constant blend even
    // though a composite mix has no single clip time, and a disabled entry stays
    // inert however its clip is keyed.
    let mut doc = v1_document();
    doc.constraints.clear();
    doc.constraints
        .push(rotation_limit("limit", "arm", 0.2, 0.4, 0.5, true));
    doc.schema_version = avengine_animator_schema::SCHEMA_VERSION_V2;
    doc.validate().unwrap();
    let mixed = mix(
        &doc,
        &MixRequest {
            pose: None,
            skin: "default".into(),
            layers: vec![MixLayer {
                clip: "idle".into(),
                time_s: 0.5,
                weight: 1.0,
                mode: MixLayerMode::Override,
                enabled: true,
                mask: None,
            }],
            discrete_policy: DiscreteTrackPolicy::TopmostActiveLayer,
        },
    )
    .unwrap();

    let mut unconstrained = doc.clone();
    unconstrained.constraints.clear();
    unconstrained.validate().unwrap();
    let bare = sample(&unconstrained, &request(Some("idle"), 0.5)).unwrap();
    // Rotation limit 0.2..=0.4 at blend 0.5 moves the sampled arm only halfway.
    approx(
        rotation(&mixed, "arm"),
        rotation(&bare, "arm") + (0.2 - rotation(&bare, "arm")) * 0.5,
        1e-12,
    );

    let mut disabled = doc.clone();
    disabled.constraints[0].enabled = false;
    disabled.validate().unwrap();
    let disabled_mix = mix(
        &disabled,
        &MixRequest {
            pose: None,
            skin: "default".into(),
            layers: vec![MixLayer {
                clip: "idle".into(),
                time_s: 0.5,
                weight: 1.0,
                mode: MixLayerMode::Override,
                enabled: true,
                mask: None,
            }],
            discrete_policy: DiscreteTrackPolicy::TopmostActiveLayer,
        },
    )
    .unwrap();
    assert_eq!(disabled_mix.nodes, bare.nodes);
}

#[test]
fn additive_angle_offsets_are_applied_before_the_constraint_pass() {
    let mut doc = v2_base();
    doc.constraints
        .push(rotation_limit("arm_limit", "arm", 0.1, 0.2, 1.0, true));
    doc.validate().unwrap();

    let preset = AngleModifierPreset {
        version: 1,
        clip: "aim_cycle".into(),
        fade_fraction: None,
        joints: vec![AngleJoint {
            node: "arm".into(),
            weight: 1.0,
            min_deg: 0.0,
            max_deg: 90.0,
        }],
    };
    let sampled =
        sample_angle_modifier(&doc, &request(Some("aim_cycle"), 0.5), &preset, 90.0).unwrap();
    // Clip rotation 0.25 plus a 90 degree offset is clamped back into the
    // limit range, proving the offset ran before the constraint pass.
    approx(rotation(&sampled, "arm"), 0.2, 1e-9);
    assert_finite_sample(&sampled);
}

#[test]
fn fixture_spring_bone_samples_without_an_unsupported_error() {
    let id = "arm_spring";
    let mut doc = v2_base();
    let mut constraint = AnimDocument::from_ron(FIXTURE_V2)
        .unwrap()
        .constraints
        .into_iter()
        .find(|constraint| constraint.id.as_str() == id)
        .expect("fixture constraint present");
    constraint.enabled = true;
    doc.constraints.push(constraint);
    doc.validate().unwrap();
    let sampled = sample(&doc, &request(None, 0.0)).expect("spring_bone now has a solver");
    assert_finite_sample(&sampled);

    // The same kind disabled is still inert: no contribution at all.
    let mut disabled = v2_base();
    let mut constraint = doc.constraints[0].clone();
    constraint.enabled = false;
    disabled.constraints.push(constraint);
    disabled.validate().unwrap();
    let inert = sample(&disabled, &request(None, 0.0)).expect("disabled v2 kind is inert");
    let without = v2_base();
    without.validate().unwrap();
    let plain = sample(&without, &request(None, 0.0)).unwrap();
    assert_eq!(inert.nodes, plain.nodes);
}

#[test]
fn zero_influence_skips_the_spring_entry() {
    let mut doc = v2_base();
    let mut constraint = AnimDocument::from_ron(FIXTURE_V2)
        .unwrap()
        .constraints
        .into_iter()
        .find(|constraint| constraint.id.as_str() == "arm_spring")
        .expect("fixture spring present");
    constraint.enabled = true;
    constraint.blend = 1.0;
    doc.constraints.push(constraint);
    clip_mut(&mut doc, "aim_cycle").influence_tracks =
        vec![influence_track("arm_spring", vec![linear_key(0.0, 0.0)])];
    doc.validate().unwrap();
    // Zero sampled influence skips the entry before its kind is dispatched.
    let skipped = sample(&doc, &request(Some("aim_cycle"), 0.0)).expect("zero influence skips");

    doc.clips[0].influence_tracks = vec![influence_track("arm_spring", vec![linear_key(0.0, 1.0)])];
    doc.validate().unwrap();
    let applied = sample(&doc, &request(Some("aim_cycle"), 0.0)).expect("full influence solves");
    // The fixture's two authored samples lag the arm, so the entry moves the
    // node once it is not skipped.
    assert_ne!(skipped.nodes, applied.nodes);
}

// ---------------------------------------------------------------------------
// v1 regressions
// ---------------------------------------------------------------------------

#[test]
fn v1_documents_sample_identically_with_and_without_inert_constraints() {
    let fixture = v1_document();
    let sampled = sample(&fixture, &request(Some("idle"), 0.35)).unwrap();
    assert_finite_sample(&sampled);

    let mut without = fixture.clone();
    without.constraints.clear();
    without.validate().unwrap();
    let without_sample = sample(&without, &request(Some("idle"), 0.35)).unwrap();
    // The fixture's enabled IK changes the pose; its disabled transform does not.
    assert_ne!(sampled.nodes, without_sample.nodes);

    let mut zero_blend = fixture.clone();
    for constraint in &mut zero_blend.constraints {
        constraint.enabled = true;
        constraint.blend = 0.0;
    }
    zero_blend.validate().unwrap();
    let zero_sample = sample(&zero_blend, &request(Some("idle"), 0.35)).unwrap();
    assert_eq!(zero_sample.nodes, without_sample.nodes);
}

#[test]
fn v1_documents_without_influence_tracks_use_the_constant_blend() {
    let mut doc = v1_document();
    doc.constraints.clear();
    doc.constraints
        .push(rotation_limit("limit", "arm", 0.2, 0.4, 0.5, true));
    // rotation_limit needs schema v2, so this document is promoted and keeps no
    // influence tracks: the constant blend must be used unchanged.
    doc.schema_version = avengine_animator_schema::SCHEMA_VERSION_V2;
    doc.validate().unwrap();
    let sampled = sample(&doc, &request(None, 0.0)).unwrap();
    // Fixture arm local rotation is 0.0 with limit 0.2..=0.4 at blend 0.5.
    approx(rotation(&sampled, "arm"), 0.0 + (0.2 - 0.0) * 0.5, 1e-12);
}
