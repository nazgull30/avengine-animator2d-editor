use avengine_animator_runtime::{Affine2, Sample, SampleError, SampleRequest, sample};
use avengine_animator_schema::{
    AnimDocument, Constraint, ConstraintKind, InfluenceTrack, Interpolation, NodeId,
    SCHEMA_VERSION_V2, ScalarKey, Transform2d, Vec2,
};

const FIXTURE_RON: &str = include_str!("../../schema/tests/fixtures/rig_v1.ron");

fn fixture() -> AnimDocument {
    AnimDocument::from_ron(FIXTURE_RON).expect("fixture parses and validates")
}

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

/// Two-link chain: body origin is the base joint, arm origin is the elbow at
/// local (1, 0), and arm length 1 extends the tip along arm local +X.
fn base_doc() -> AnimDocument {
    let mut doc = fixture();
    doc.constraints.clear();
    // root
    doc.skeleton.nodes[0].parent = None;
    doc.skeleton.nodes[0].local = identity();
    doc.skeleton.nodes[0].length = None;
    // body
    doc.skeleton.nodes[1].parent = Some("root".into());
    doc.skeleton.nodes[1].local = identity();
    doc.skeleton.nodes[1].length = None;
    // arm
    doc.skeleton.nodes[2].parent = Some("body".into());
    doc.skeleton.nodes[2].local = trs(1.0, 0.0, 0.0, 1.0, 1.0);
    doc.skeleton.nodes[2].length = Some(1.0);
    // ik_target
    doc.skeleton.nodes[3].parent = Some("root".into());
    doc.skeleton.nodes[3].local = trs(1.0, 1.0, 0.0, 1.0, 1.0);
    doc.skeleton.nodes[3].length = None;
    doc.validate().expect("base rig validates");
    doc
}

fn req() -> SampleRequest {
    SampleRequest {
        clip: None,
        pose: None,
        skin: "default".into(),
        time_s: 0.0,
    }
}

fn node<'a>(sample: &'a Sample, id: &str) -> &'a avengine_animator_runtime::NodeSample {
    sample
        .nodes
        .iter()
        .find(|node| node.id.as_str() == id)
        .expect("node present")
}

fn ik(
    id: &str,
    chain: &[&str],
    target: &str,
    iterations: u32,
    tolerance: f64,
    pole: Option<Vec2>,
    blend: f64,
    enabled: bool,
) -> Constraint {
    Constraint {
        id: id.into(),
        name: String::new(),
        enabled,
        blend,
        kind: ConstraintKind::Ik {
            chain: chain.iter().map(|id| NodeId::from(*id)).collect(),
            target: target.into(),
            iterations,
            tolerance,
            pole,
        },
    }
}

fn tip_world(sample: &Sample) -> Vec2 {
    node(sample, "arm")
        .world
        .transform_point(Vec2::new(1.0, 0.0))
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
    for item in &sample.slots {
        if let Some(matrix) = item.attachment_world {
            for value in [
                matrix.m11, matrix.m12, matrix.m21, matrix.m22, matrix.tx, matrix.ty,
            ] {
                assert!(value.is_finite(), "non-finite attachment value {value}");
            }
        }
    }
}

#[test]
fn reachable_ik_solves_tip_updates_descendants_and_attachments() {
    let mut doc = base_doc();
    doc.skeleton.nodes[3].local = trs(1.0, 1.0, 0.0, 1.0, 1.0);
    doc.constraints.push(ik(
        "reach",
        &["body", "arm"],
        "ik_target",
        64,
        1e-9,
        None,
        1.0,
        true,
    ));
    doc.validate().unwrap();

    let sampled = sample(&doc, &req()).unwrap();
    let target = node(&sampled, "ik_target").world;
    approx_vec(tip_world(&sampled), Vec2::new(target.tx, target.ty), 1e-8);

    // The chain local pose changed and descendant/attachment worlds follow it.
    let arm = node(&sampled, "arm");
    assert_eq!(
        arm.world,
        node(&sampled, "body")
            .world
            .mul(Affine2::from_transform(arm.local))
    );
    let arm_slot = sampled
        .slots
        .iter()
        .find(|slot| slot.id.as_str() == "arm_slot")
        .unwrap();
    let expected_attachment = arm.world.mul(Affine2::from_pivot(arm_slot.pivot.unwrap()));
    assert_eq!(arm_slot.attachment_world, Some(expected_attachment));
}

#[test]
fn fixture_upper_ik_reaches_tolerance_and_poles_pick_both_bends() {
    let doc = fixture();
    let request = SampleRequest {
        clip: None,
        pose: None,
        skin: "default".into(),
        time_s: 0.0,
    };
    // Fixture keeps its original 8 iterations, 0.001 tolerance and upper pole.
    let solved = sample(&doc, &request).unwrap();
    let target = node(&solved, "ik_target").world;
    let target_point = Vec2::new(target.tx, target.ty);
    let arm_world = node(&solved, "arm").world;
    // Fixture arm length is 1.2 rig units along local +X.
    let tip = arm_world.transform_point(Vec2::new(1.2, 0.0));
    let error = (tip.x - target_point.x).hypot(tip.y - target_point.y);
    assert!(
        error <= 0.001,
        "fixture upper_ik missed target {target_point:?} with tip {tip:?} by {error}"
    );
    let body = node(&solved, "body").world;
    let base = Vec2::new(body.tx, body.ty);
    let elbow = Vec2::new(arm_world.tx, arm_world.ty);
    let upper_cross = (target_point.x - base.x) * (elbow.y - base.y)
        - (target_point.y - base.y) * (elbow.x - base.x);
    assert!(
        upper_cross > 0.0,
        "upper pole must place the elbow on the pole side, cross {upper_cross}"
    );
    assert!(node(&solved, "body").local.rotation_rad.abs() > 1e-6);
    assert!(node(&solved, "arm").local.rotation_rad.abs() > 1e-6);

    let mut opposite = doc.clone();
    if let ConstraintKind::Ik {
        iterations,
        tolerance,
        pole,
        ..
    } = &mut opposite.constraints[0].kind
    {
        assert_eq!(*iterations, 8);
        assert!((*tolerance - 0.001).abs() < 1e-12);
        *pole = Some(Vec2::new(1.0, 0.0));
    }
    opposite.validate().unwrap();
    let solved_opposite = sample(&opposite, &request).unwrap();
    let target_opposite = node(&solved_opposite, "ik_target").world;
    let target_point_opposite = Vec2::new(target_opposite.tx, target_opposite.ty);
    let arm_world_opposite = node(&solved_opposite, "arm").world;
    let tip_opposite = arm_world_opposite.transform_point(Vec2::new(1.2, 0.0));
    let error_opposite =
        (tip_opposite.x - target_point_opposite.x).hypot(tip_opposite.y - target_point_opposite.y);
    assert!(
        error_opposite <= 0.001,
        "opposite-pole upper_ik missed target {target_point_opposite:?} by {error_opposite}"
    );
    let body_opposite = node(&solved_opposite, "body").world;
    let base_opposite = Vec2::new(body_opposite.tx, body_opposite.ty);
    let elbow_opposite = Vec2::new(arm_world_opposite.tx, arm_world_opposite.ty);
    let lower_cross = (target_point_opposite.x - base_opposite.x)
        * (elbow_opposite.y - base_opposite.y)
        - (target_point_opposite.y - base_opposite.y) * (elbow_opposite.x - base_opposite.x);
    assert!(
        lower_cross < 0.0,
        "opposite pole must place the elbow on the other side, cross {lower_cross}"
    );
}

#[test]
fn unreachable_ik_is_deterministic_best_effort_without_nan() {
    let mut doc = base_doc();
    doc.skeleton.nodes[3].local = trs(10.0, 0.0, 0.0, 1.0, 1.0);
    doc.constraints.push(ik(
        "far",
        &["body", "arm"],
        "ik_target",
        64,
        1e-9,
        None,
        1.0,
        true,
    ));
    doc.validate().unwrap();

    let first = sample(&doc, &req()).unwrap();
    let second = sample(&doc, &req()).unwrap();
    assert_eq!(first, second);
    assert_finite_sample(&first);
    let tip = tip_world(&first);
    // Maximum reach is two unit links; best effort extends straight toward the
    // target at (10, 0), ending at (2, 0) without exceeding reach.
    approx_vec(tip, Vec2::new(2.0, 0.0), 1e-9);
    assert!(tip.x.hypot(tip.y) <= 2.0 + 1e-9);
    assert!((tip.x - 10.0).abs() > 1.0);
}

#[test]
fn disabled_and_zero_blend_ik_leave_pose_untouched() {
    let mut disabled = base_doc();
    disabled.constraints.push(ik(
        "off",
        &["body", "arm"],
        "ik_target",
        64,
        1e-9,
        None,
        1.0,
        false,
    ));
    disabled.validate().unwrap();
    let untouched = sample(&disabled, &req()).unwrap();
    approx_vec(tip_world(&untouched), Vec2::new(2.0, 0.0), 1e-12);
    approx(node(&untouched, "body").local.rotation_rad, 0.0, 1e-12);
    approx(node(&untouched, "arm").local.rotation_rad, 0.0, 1e-12);

    let mut zero_blend = base_doc();
    zero_blend.constraints.push(ik(
        "zero",
        &["body", "arm"],
        "ik_target",
        64,
        1e-9,
        None,
        0.0,
        true,
    ));
    zero_blend.validate().unwrap();
    let skipped = sample(&zero_blend, &req()).unwrap();
    assert_eq!(untouched.nodes, skipped.nodes);
}

#[test]
fn degenerate_chains_and_singular_parents_are_safe() {
    // Coincident target and joint with no tip length.
    let mut coincident = base_doc();
    coincident.skeleton.nodes[2].length = None;
    coincident.skeleton.nodes[3].local = trs(1.0, 0.0, 0.0, 1.0, 1.0);
    coincident.constraints.push(ik(
        "degenerate",
        &["body", "arm"],
        "ik_target",
        16,
        1e-9,
        Some(Vec2::new(1.0, 0.0)),
        1.0,
        true,
    ));
    coincident.validate().unwrap();
    let sampled = sample(&coincident, &req()).unwrap();
    assert_finite_sample(&sampled);
    approx(node(&sampled, "body").local.rotation_rad, 0.0, 1e-12);
    assert_eq!(sampled, sample(&coincident, &req()).unwrap());

    // Singular parent transform (zero scale) must not produce NaN/panic.
    let mut singular = base_doc();
    singular.skeleton.nodes[0].local = trs(0.0, 0.0, 0.0, 0.0, 0.0);
    singular.constraints.push(ik(
        "singular",
        &["body", "arm"],
        "ik_target",
        8,
        1e-9,
        None,
        1.0,
        true,
    ));
    singular.validate().unwrap();
    let singular_sample = sample(&singular, &req()).unwrap();
    assert_finite_sample(&singular_sample);
    assert_eq!(singular_sample, sample(&singular, &req()).unwrap());
}

#[test]
fn three_link_chain_keeps_general_ccd_fallback() {
    let mut doc = base_doc();
    doc.skeleton.nodes[2].length = None;
    let mut hand = doc.skeleton.nodes[2].clone();
    hand.id = "hand".into();
    hand.name = "Hand".into();
    hand.parent = Some("arm".into());
    hand.local = trs(1.0, 0.0, 0.0, 1.0, 1.0);
    hand.length = Some(1.0);
    doc.skeleton.nodes.push(hand);
    doc.skeleton.nodes[3].local = trs(1.0, 1.0, 0.0, 1.0, 1.0);
    doc.constraints.push(ik(
        "three",
        &["body", "arm", "hand"],
        "ik_target",
        1024,
        1e-9,
        None,
        1.0,
        true,
    ));
    doc.validate().unwrap();
    let solved = sample(&doc, &req()).unwrap();
    let target = node(&solved, "ik_target").world;
    let target_point = Vec2::new(target.tx, target.ty);
    let tip = node(&solved, "hand")
        .world
        .transform_point(Vec2::new(1.0, 0.0));
    let error = (tip.x - target_point.x).hypot(tip.y - target_point.y);
    assert!(
        error <= 0.001,
        "three-link CCD fallback missed target {target_point:?} by {error}"
    );
    assert_finite_sample(&solved);
    assert_eq!(solved, sample(&doc, &req()).unwrap());
}

#[test]
fn pole_biases_elbow_side_deterministically() {
    let mut above = base_doc();
    above.skeleton.nodes[3].local = trs(1.5, 0.0, 0.0, 1.0, 1.0);
    above.constraints.push(ik(
        "pole_above",
        &["body", "arm"],
        "ik_target",
        128,
        1e-9,
        Some(Vec2::new(0.75, 1.0)),
        1.0,
        true,
    ));
    above.validate().unwrap();
    let solved_above = sample(&above, &req()).unwrap();
    let elbow_above = node(&solved_above, "arm").world;
    approx_vec(tip_world(&solved_above), Vec2::new(1.5, 0.0), 1e-8);
    assert!(
        elbow_above.ty > 0.0,
        "elbow should bend above, got {}",
        elbow_above.ty
    );
    let repeated_above = sample(&above, &req()).unwrap();
    assert_eq!(solved_above, repeated_above);

    let mut below = above.clone();
    below.constraints[0].id = "pole_below".into();
    if let ConstraintKind::Ik { pole, .. } = &mut below.constraints[0].kind {
        *pole = Some(Vec2::new(0.75, -1.0));
    }
    below.validate().unwrap();
    let solved_below = sample(&below, &req()).unwrap();
    let elbow_below = node(&solved_below, "arm").world;
    approx_vec(tip_world(&solved_below), Vec2::new(1.5, 0.0), 1e-8);
    assert!(
        elbow_below.ty < 0.0,
        "elbow should bend below, got {}",
        elbow_below.ty
    );
}

#[test]
fn partial_blend_interpolates_locals_and_updates_worlds() {
    let mut full_doc = base_doc();
    full_doc.skeleton.nodes[3].local = trs(1.0, 1.0, 0.0, 1.0, 1.0);
    full_doc.constraints.push(ik(
        "full",
        &["body", "arm"],
        "ik_target",
        128,
        1e-10,
        None,
        1.0,
        true,
    ));
    full_doc.validate().unwrap();
    let full = sample(&full_doc, &req()).unwrap();

    let pre = sample(&base_doc(), &req()).unwrap();
    let mut half_doc = full_doc.clone();
    half_doc.constraints[0].blend = 0.5;
    half_doc.validate().unwrap();
    let half = sample(&half_doc, &req()).unwrap();

    for id in ["body", "arm"] {
        let before = node(&pre, id).local;
        let solved = node(&full, id).local;
        let blended = node(&half, id).local;
        approx(
            blended.translation.x,
            (before.translation.x + solved.translation.x) * 0.5,
            1e-12,
        );
        approx(
            blended.translation.y,
            (before.translation.y + solved.translation.y) * 0.5,
            1e-12,
        );
        approx(
            blended.rotation_rad,
            (before.rotation_rad + solved.rotation_rad) * 0.5,
            1e-12,
        );
        approx(
            blended.scale.x,
            (before.scale.x + solved.scale.x) * 0.5,
            1e-12,
        );
        approx(
            blended.scale.y,
            (before.scale.y + solved.scale.y) * 0.5,
            1e-12,
        );
    }
    let body = node(&half, "body");
    assert_eq!(
        body.world,
        node(&half, "root")
            .world
            .mul(Affine2::from_transform(body.local))
    );
    let arm = node(&half, "arm");
    assert_eq!(
        arm.world,
        body.world.mul(Affine2::from_transform(arm.local))
    );
    // Attachment resolves against the blended arm world, not the full solved one.
    let arm_slot = half
        .slots
        .iter()
        .find(|slot| slot.id.as_str() == "arm_slot")
        .unwrap();
    assert_eq!(
        arm_slot.attachment_world,
        Some(arm.world.mul(Affine2::from_pivot(arm_slot.pivot.unwrap())))
    );
    assert_ne!(arm.world, node(&full, "arm").world);
}

#[test]
fn ik_respects_parent_world_rotation_translation_and_scale() {
    let mut doc = base_doc();
    doc.skeleton.nodes[0].local = trs(5.0, -2.0, 0.7, 1.0, 1.0);
    doc.skeleton.nodes[3].local = trs(1.0, 1.0, 0.0, 1.0, 1.0);
    doc.constraints.push(ik(
        "parented",
        &["body", "arm"],
        "ik_target",
        128,
        1e-9,
        Some(Vec2::new(5.2, -1.0)),
        1.0,
        true,
    ));
    doc.validate().unwrap();
    let sampled = sample(&doc, &req()).unwrap();
    let target = node(&sampled, "ik_target").world;
    approx_vec(tip_world(&sampled), Vec2::new(target.tx, target.ty), 1e-8);
    assert_finite_sample(&sampled);

    // Target in root local space (1, 1) maps to world (5,-2) + R(0.7)*(1,1).
    let root_local = Affine2::from_transform(doc.skeleton.nodes[0].local);
    let expected = root_local.transform_point(Vec2::new(1.0, 1.0));
    approx_vec(Vec2::new(target.tx, target.ty), expected, 1e-12);
}

#[test]
fn transform_constraint_copies_world_components_offset_blend_and_parents() {
    // Root rotates/translates the whole rig; arm has non-zero world TRS.
    let mut doc = base_doc();
    doc.skeleton.nodes[0].local = trs(3.0, -1.0, 0.4, 1.0, 1.0);
    doc.skeleton.nodes[2].local = trs(1.0, 0.5, 0.25, 2.0, 3.0);
    doc.skeleton.nodes[2].length = None;
    doc.constraints.push(Constraint {
        id: "copy".into(),
        name: String::new(),
        enabled: true,
        blend: 1.0,
        kind: ConstraintKind::Transform {
            node: "ik_target".into(),
            target: "arm".into(),
            translation: true,
            rotation: true,
            scale: true,
            offset: trs(0.25, -0.5, 0.1, 2.0, 1.5),
        },
    });
    doc.validate().unwrap();
    let sampled = sample(&doc, &req()).unwrap();

    // Copied world components plus local offset, expressed as ik_target local
    // under root. Candidate world before offset is arm world; after local
    // component offset the expected local values are derived through root.
    let arm_world = node(&sampled, "arm").world;
    let target_world = node(&sampled, "ik_target").world;
    // Translation: inverse root * copy(arm world translation) + local offset.
    let root_world = node(&sampled, "root").world;
    let root_inverse = {
        let det = root_world.m11 * root_world.m22 - root_world.m12 * root_world.m21;
        let inv = 1.0 / det;
        Affine2 {
            m11: root_world.m22 * inv,
            m12: -root_world.m12 * inv,
            m21: -root_world.m21 * inv,
            m22: root_world.m11 * inv,
            tx: (root_world.m12 * root_world.ty - root_world.m22 * root_world.tx) * inv,
            ty: (root_world.m21 * root_world.tx - root_world.m11 * root_world.ty) * inv,
        }
    };
    let expected_local_t = root_inverse.transform_point(Vec2::new(arm_world.tx, arm_world.ty));
    let target_local = node(&sampled, "ik_target").local;
    approx(target_local.translation.x, expected_local_t.x + 0.25, 1e-9);
    approx(target_local.translation.y, expected_local_t.y - 0.5, 1e-9);
    // Rotation: world rotation copied then local offset.
    let arm_rotation = arm_world.m21.atan2(arm_world.m11);
    let root_rotation = root_world.m21.atan2(root_world.m11);
    approx(
        target_local.rotation_rad,
        arm_rotation - root_rotation + 0.1,
        1e-9,
    );
    // Scale: world scale copied then multiplied by offset scale.
    let arm_scale_x = arm_world.m11.hypot(arm_world.m21);
    let root_scale_x = root_world.m11.hypot(root_world.m21);
    approx(target_local.scale.x, arm_scale_x / root_scale_x * 2.0, 1e-9);
    // Resulting world translation before offset component matches arm, after
    // local offset it equals root * candidate local translation.
    let expected_world = root_world.transform_point(target_local.translation);
    approx_vec(
        Vec2::new(target_world.tx, target_world.ty),
        expected_world,
        1e-12,
    );

    // Partial blend interpolates between pre-constraint and full candidate.
    let pre = sample(&base_doc(), &req()).unwrap();
    let mut half_doc = doc.clone();
    half_doc.constraints[0].blend = 0.5;
    half_doc.validate().unwrap();
    let half = sample(&half_doc, &req()).unwrap();
    let before = node(&pre, "ik_target").local;
    let after = node(&sampled, "ik_target").local;
    let midway = node(&half, "ik_target").local;
    approx(
        midway.translation.x,
        (before.translation.x + after.translation.x) * 0.5,
        1e-12,
    );
    approx(
        midway.translation.y,
        (before.translation.y + after.translation.y) * 0.5,
        1e-12,
    );
    approx(
        midway.rotation_rad,
        (before.rotation_rad + after.rotation_rad) * 0.5,
        1e-12,
    );
    approx(
        midway.scale.x,
        (before.scale.x + after.scale.x) * 0.5,
        1e-12,
    );
    approx(
        midway.scale.y,
        (before.scale.y + after.scale.y) * 0.5,
        1e-12,
    );
}

#[test]
fn constraints_are_evaluated_in_document_order() {
    let transform_first = Constraint {
        id: "shift".into(),
        name: String::new(),
        enabled: true,
        blend: 1.0,
        kind: ConstraintKind::Transform {
            node: "ik_target".into(),
            target: "root".into(),
            translation: false,
            rotation: false,
            scale: false,
            offset: trs(0.5, 0.0, 0.0, 1.0, 1.0),
        },
    };
    let ik_constraint = ik(
        "follow",
        &["body", "arm"],
        "ik_target",
        128,
        1e-9,
        None,
        1.0,
        true,
    );

    let mut shift_then_ik = base_doc();
    shift_then_ik.constraints = vec![transform_first.clone(), ik_constraint.clone()];
    shift_then_ik.validate().unwrap();
    let first = sample(&shift_then_ik, &req()).unwrap();
    // ik_target started at (1,1); shift adds (0.5,0) before IK solves.
    approx_vec(tip_world(&first), Vec2::new(1.5, 1.0), 1e-8);

    let mut ik_then_shift = base_doc();
    ik_then_shift.constraints = vec![ik_constraint, transform_first];
    ik_then_shift.validate().unwrap();
    let second = sample(&ik_then_shift, &req()).unwrap();
    // IK targeted the original (1,1); the later shift moves only the target node.
    approx_vec(tip_world(&second), Vec2::new(1.0, 1.0), 1e-8);
    approx(node(&second, "ik_target").local.translation.x, 1.5, 1e-12);
}

#[test]
fn invalid_ik_chains_are_rejected_without_panicking() {
    let mut reversed = base_doc();
    reversed.constraints.push(ik(
        "reversed",
        &["arm", "body"],
        "ik_target",
        16,
        1e-9,
        None,
        1.0,
        true,
    ));
    reversed.validate().unwrap();
    let error = sample(&reversed, &req()).unwrap_err();
    assert!(matches!(
        error,
        SampleError::InvalidConstraint { ref constraint, .. } if constraint.as_str() == "reversed"
    ));
    assert!(error.to_string().contains("contiguous"));

    let mut non_contiguous = base_doc();
    non_contiguous.constraints.push(ik(
        "gap",
        &["root", "arm"],
        "ik_target",
        16,
        1e-9,
        None,
        1.0,
        true,
    ));
    non_contiguous.validate().unwrap();
    let gap_error = sample(&non_contiguous, &req()).unwrap_err();
    assert!(matches!(
        gap_error,
        SampleError::InvalidConstraint { ref constraint, .. } if constraint.as_str() == "gap"
    ));
    assert!(gap_error.to_string().contains("contiguous"));
}

#[test]
fn two_link_ik_target_sweep_keeps_the_incoming_bend_without_a_pole() {
    for (tip_rotation, expected) in [(0.4, -1.0), (-0.4, 1.0)] {
        let mut doc = base_doc();
        doc.skeleton.nodes[2].local.rotation_rad = tip_rotation;
        doc.constraints.push(ik(
            "reach",
            &["body", "arm"],
            "ik_target",
            64,
            1e-9,
            None,
            1.0,
            true,
        ));
        doc.validate().unwrap();

        for angle in [-0.02_f64, -0.005, 0.005, 0.02] {
            for reach in [1.95, 2.0, 1.95] {
                doc.skeleton.nodes[3].local =
                    trs(reach * angle.cos(), reach * angle.sin(), 0.0, 1.0, 1.0);
                let sampled = sample(&doc, &req()).unwrap();
                let base = node(&sampled, "body").world;
                let elbow = node(&sampled, "arm").world;
                let target = node(&sampled, "ik_target").world;
                let delta = Vec2::new(target.tx - base.tx, target.ty - base.ty);
                let elbow_relative = Vec2::new(elbow.tx - base.tx, elbow.ty - base.ty);
                let side = delta.x * elbow_relative.y - delta.y * elbow_relative.x;
                if reach >= 2.0 {
                    assert!(
                        side.abs() <= 1e-6,
                        "full reach must be straight for tip rotation {tip_rotation}, got {side}"
                    );
                } else {
                    assert_eq!(
                        side.signum(),
                        expected,
                        "target sweep reversed the pole-less bend at angle {angle} reach {reach}"
                    );
                }
                approx_vec(tip_world(&sampled), Vec2::new(target.tx, target.ty), 1e-8);
                assert_eq!(sampled.nodes, sample(&doc, &req()).unwrap().nodes);
            }
        }
    }
}

const FRAME_S: f64 = 1.0 / 60.0;

fn clip_req(time_s: f64) -> SampleRequest {
    SampleRequest {
        clip: Some("idle".into()),
        pose: None,
        skin: "default".into(),
        time_s,
    }
}

/// Sequential playback, direct seeks and repeated evaluation at one `f64`
/// agree for an animated looping clip whose enabled IK solves to a static
/// target with a keyed, time-varying influence and whose discrete attachment
/// track swaps at `0.5 s`. Equality covers the full sample, so slots and
/// drawables cannot drift independently of node transforms.
#[test]
fn sequential_playback_and_direct_seeks_agree_with_an_animated_ik() {
    let mut doc = fixture();
    doc.schema_version = SCHEMA_VERSION_V2;
    // The IK influence is keyed, so the constraint blend and the discrete
    // attachment both change with the sample time.
    doc.clips[0].influence_tracks = vec![InfluenceTrack {
        constraint: "upper_ik".into(),
        keys: vec![
            ScalarKey {
                time_s: 0.0,
                value: 1.0,
                interpolation: Interpolation::Linear,
            },
            ScalarKey {
                time_s: 0.5,
                value: 0.2,
                interpolation: Interpolation::Linear,
            },
            ScalarKey {
                time_s: 1.0,
                value: 1.0,
                interpolation: Interpolation::Linear,
            },
        ],
    }];
    doc.validate().expect("keyed IK influence validates");
    let before = doc.clone();

    let playback: Vec<Sample> = (0..=120)
        .map(|frame| sample(&doc, &clip_req(frame as f64 * FRAME_S)).unwrap())
        .collect();

    // The enabled IK really solves and the pose and attachment both move, so
    // this is not a degenerate all-equal comparison.
    let solved_tip = node(&playback[0], "arm")
        .world
        .transform_point(Vec2::new(1.2, 0.0));
    let target = node(&playback[0], "ik_target").world;
    approx_vec(
        Vec2::new(solved_tip.x, solved_tip.y),
        Vec2::new(target.tx, target.ty),
        0.01,
    );
    assert_ne!(playback[0].nodes, playback[45].nodes);
    let attachment = |sample: &Sample| {
        sample
            .slots
            .iter()
            .find(|slot| slot.id.as_str() == "arm_slot")
            .and_then(|slot| slot.attachment_id.as_ref())
            .map(|id| id.as_str().to_owned())
    };
    assert_eq!(attachment(&playback[0]), Some("arm_rect".to_owned()));
    assert_eq!(attachment(&playback[30]), Some("hand_circle".to_owned()));

    // Direct seeks at the same frame times, in a repeated nonmonotone order.
    let script = [
        0usize, 17, 17, 60, 1, 119, 59, 120, 2, 45, 45, 90, 0, 30, 15, 90,
    ];
    for &frame in &script {
        let direct = sample(&doc, &clip_req(frame as f64 * FRAME_S)).unwrap();
        assert_eq!(
            direct, playback[frame],
            "direct seek differs from sequential playback at frame {frame}"
        );
    }
    for frame in (0..=120).rev() {
        let direct = sample(&doc, &clip_req(frame as f64 * FRAME_S)).unwrap();
        assert_eq!(direct, playback[frame], "reverse frame {frame}");
    }

    // The exact loop duration wraps to the start frame, and sampling mutates
    // nothing.
    assert_eq!(sample(&doc, &clip_req(1.0)).unwrap(), playback[0]);
    assert_eq!(doc, before);
}
