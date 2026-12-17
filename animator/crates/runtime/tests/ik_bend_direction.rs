//! Focused tests for the `two_bone_ik` elbow-bend direction.
//!
//! Both selectable directions are exercised through a target that approaches,
//! reaches and retracts from full extension, with a rigid chain, a bounded
//! stretch and a rotated or non-uniform parent. The fixture is the committed
//! `rig_v2`: `body -> arm -> forearm` with `ik_target` as the aim point, so the
//! rest reach is `0.7905694150420948 + 1.2 + 0.9`.
//!
//! The solve keeps no live state: each sample derives the elbow branch from the
//! document-space `pole` side of the base-target line, else from the incoming
//! pose's bend direction (second link turn relative to the first), else from a
//! deterministic positive tie. A pole on that line, or within rounding noise of
//! it, therefore falls back to the incoming bend direction exactly like a
//! missing pole.

use avengine_animator_runtime::{NodeSample, Sample, SampleRequest, sample};
use avengine_animator_schema::{AnimDocument, Constraint, ConstraintKind, Vec2};

const FIXTURE_V2: &str = include_str!("../../schema/tests/fixtures/rig_v2.ron");
/// `body -> arm` local offset length.
const BODY_TO_ARM: f64 = 0.790_569_415_042_094_8;
const ARM_TO_FOREARM: f64 = 1.2;
const FOREARM_LENGTH: f64 = 0.9;
/// Root-origin to tip-bone-end reach of the fixture chain.
const REST_REACH: f64 = BODY_TO_ARM + ARM_TO_FOREARM + FOREARM_LENGTH;
/// Closest the fixture chain folds to its own root origin.
const REST_MIN_REACH: f64 = (ARM_TO_FOREARM + FOREARM_LENGTH) - BODY_TO_ARM;
/// `body` world origin in the fixture rest pose.
const BODY_ORIGIN: Vec2 = Vec2 { x: 0.0, y: 1.5 };
/// Angle of the probe target ray about the fixture root origin.
const TARGET_ANGLE: f64 = 0.3;
/// A pole far above and far below the probe ray.
const POLE_UP: Vec2 = Vec2 { x: 0.0, y: 5.0 };
const POLE_DOWN: Vec2 = Vec2 { x: 0.0, y: -5.0 };

fn v2_base() -> AnimDocument {
    let mut doc = AnimDocument::from_ron(FIXTURE_V2).expect("rig_v2 parses and validates");
    doc.constraints.clear();
    for clip in &mut doc.clips {
        clip.influence_tracks.clear();
    }
    doc.validate().expect("cleared v2 document validates");
    doc
}

fn node<'a>(sample: &'a Sample, id: &str) -> &'a NodeSample {
    sample
        .nodes
        .iter()
        .find(|node| node.id.as_str() == id)
        .expect("node present")
}

fn world_origin(sample: &Sample, id: &str) -> Vec2 {
    let world = node(sample, id).world;
    Vec2::new(world.tx, world.ty)
}

fn node_length(doc: &AnimDocument, id: &str) -> f64 {
    doc.skeleton
        .nodes
        .iter()
        .find(|node| node.id.as_str() == id)
        .expect("node present")
        .length
        .unwrap_or(0.0)
}

fn tip_end(sample: &Sample, doc: &AnimDocument) -> Vec2 {
    node(sample, "forearm")
        .world
        .transform_point(Vec2::new(node_length(doc, "forearm"), 0.0))
}

fn set_target_local(doc: &mut AnimDocument, translation: Vec2) {
    doc.skeleton
        .nodes
        .iter_mut()
        .find(|node| node.id.as_str() == "ik_target")
        .expect("target node present")
        .local
        .translation = translation;
}

/// Place the target on the probe ray at `reach` from the fixture root origin.
fn set_target_at(doc: &mut AnimDocument, reach: f64) {
    set_target_local(
        doc,
        Vec2::new(
            BODY_ORIGIN.x + reach * TARGET_ANGLE.cos(),
            BODY_ORIGIN.y + reach * TARGET_ANGLE.sin(),
        ),
    );
}

/// The probe ray point at `reach`.
fn ray_point(reach: f64) -> Vec2 {
    Vec2::new(
        BODY_ORIGIN.x + reach * TARGET_ANGLE.cos(),
        BODY_ORIGIN.y + reach * TARGET_ANGLE.sin(),
    )
}

fn ik(pole: Option<Vec2>, stretch_limit: Option<f64>, squash_limit: Option<f64>) -> Constraint {
    Constraint {
        id: "reach".into(),
        name: String::new(),
        enabled: true,
        blend: 1.0,
        kind: ConstraintKind::TwoBoneIk {
            root: "body".into(),
            mid: "arm".into(),
            tip: "forearm".into(),
            target: "ik_target".into(),
            pole,
            stretch_limit,
            squash_limit,
        },
    }
}

fn sample_document(doc: &AnimDocument) -> Sample {
    sample(
        doc,
        &SampleRequest {
            clip: None,
            pose: None,
            skin: "default".into(),
            time_s: 0.0,
        },
    )
    .expect("fixture samples")
}

fn cross(left: Vec2, right: Vec2) -> f64 {
    left.x * right.y - left.y * right.x
}

fn relative(from: Vec2, to: Vec2) -> Vec2 {
    Vec2::new(to.x - from.x, to.y - from.y)
}

fn gap(left: Vec2, right: Vec2) -> f64 {
    (right.x - left.x).hypot(right.y - left.y)
}

fn approx(actual: f64, expected: f64, epsilon: f64) {
    assert!(
        (actual - expected).abs() <= epsilon,
        "expected {expected} but got {actual} (eps {epsilon})"
    );
}

fn sign(value: f64) -> f64 {
    if value > 0.0 {
        1.0
    } else if value < 0.0 {
        -1.0
    } else {
        0.0
    }
}

/// Signed elbow side of the document-space base-target line: positive when the
/// elbow is counter-clockwise from the target direction.
fn elbow_side(sample: &Sample, doc: &AnimDocument) -> f64 {
    let origin = world_origin(sample, "body");
    let delta = relative(origin, tip_end(sample, doc));
    let elbow = relative(origin, world_origin(sample, "arm"));
    cross(delta, elbow)
}

/// Signed side of the same line for a document-space point.
fn point_side(point: Vec2, sample: &Sample, doc: &AnimDocument) -> f64 {
    let origin = world_origin(sample, "body");
    let delta = relative(origin, tip_end(sample, doc));
    cross(delta, relative(origin, point))
}

/// The tip must sit exactly on the target origin inside the reach annulus.
fn assert_tip_on_target(sample: &Sample, doc: &AnimDocument) {
    approx(
        gap(tip_end(sample, doc), world_origin(sample, "ik_target")),
        0.0,
        1e-9,
    );
}

/// A straight (fully extended or fully folded) chain keeps its elbow on the
/// base-target line.
fn assert_straight(sample: &Sample, doc: &AnimDocument, context: &str) {
    let side = elbow_side(sample, doc);
    assert!(
        side.abs() <= 1e-6,
        "{context}: a straight chain has no elbow side, got {side}"
    );
}

#[test]
fn both_poles_hold_their_side_approaching_reaching_and_retracting_from_full_extension() {
    for (pole, expected) in [(POLE_UP, 1.0), (POLE_DOWN, -1.0)] {
        let mut doc = v2_base();
        doc.constraints.push(ik(Some(pole), None, None));
        doc.validate().unwrap();

        // Approach from inside the annulus to just short of full reach.
        for reach in [1.6, 2.0, 2.4, 2.7, REST_REACH - 0.1, REST_REACH - 1e-6] {
            set_target_at(&mut doc, reach);
            let sampled = sample_document(&doc);
            approx(sign(elbow_side(&sampled, &doc)), expected, 0.0);
            approx(sign(point_side(pole, &sampled, &doc)), expected, 0.0);
            assert_tip_on_target(&sampled, &doc);
        }

        // At full extension both elbow branches coincide on the line, so the
        // tip still reaches the target exactly.
        set_target_at(&mut doc, REST_REACH);
        let extended = sample_document(&doc);
        assert_straight(&extended, &doc, "rigid full extension");
        assert_tip_on_target(&extended, &doc);

        // Retracting restores the branch the approach held.
        for reach in [
            REST_REACH - 1e-6,
            REST_REACH - 0.01,
            REST_REACH - 0.1,
            2.0,
            1.6,
        ] {
            set_target_at(&mut doc, reach);
            let sampled = sample_document(&doc);
            approx(sign(elbow_side(&sampled, &doc)), expected, 0.0);
            approx(sign(point_side(pole, &sampled, &doc)), expected, 0.0);
            assert_tip_on_target(&sampled, &doc);
        }
    }
}

#[test]
fn opposite_poles_select_opposite_branches_and_override_the_incoming_elbow() {
    let mut doc = v2_base();
    doc.constraints.push(ik(None, None, None));
    doc.validate().unwrap();
    set_target_at(&mut doc, 2.0);
    let incoming = sign(elbow_side(&sample_document(&doc), &doc));
    assert!(
        incoming != 0.0,
        "the fixture rest elbow is not collinear with the probe target"
    );

    doc.constraints[0].kind = ik(Some(POLE_UP), None, None).kind;
    doc.validate().unwrap();
    let up = sign(elbow_side(&sample_document(&doc), &doc));
    doc.constraints[0].kind = ik(Some(POLE_DOWN), None, None).kind;
    doc.validate().unwrap();
    let down = sign(elbow_side(&sample_document(&doc), &doc));

    approx(up, 1.0, 0.0);
    approx(down, -1.0, 0.0);
    assert!(
        up != incoming || down != incoming,
        "a pole must be able to select the branch the incoming pose did not hold"
    );
}

#[test]
fn a_pole_on_the_base_target_line_falls_back_to_the_incoming_elbow_side() {
    // A pole exactly on the ray has no side. Its floating-point cross product is
    // noise around zero, so every distance must still match the no-pole solve
    // instead of picking a branch from that noise.
    let mut reference = v2_base();
    reference.constraints.push(ik(None, None, None));
    reference.validate().unwrap();
    let mut doc = v2_base();
    doc.constraints.push(ik(Some(ray_point(3.0)), None, None));
    doc.validate().unwrap();

    for reach in [1.5, 2.0, 2.4, 2.8] {
        set_target_at(&mut reference, reach);
        let expected = sample_document(&reference);
        set_target_at(&mut doc, reach);
        let sampled = sample_document(&doc);

        // The pole really is on the line: the document-space cross product is
        // at rounding-noise scale relative to the two vectors.
        let origin = world_origin(&sampled, "body");
        let delta = relative(origin, tip_end(&sampled, &doc));
        let pole = relative(origin, ray_point(3.0));
        let magnitude = delta.x.hypot(delta.y) * pole.x.hypot(pole.y);
        assert!(
            cross(delta, pole).abs() <= 1e-12 * magnitude,
            "pole is off the base-target line at reach {reach}"
        );

        for (left, right) in sampled.nodes.iter().zip(&expected.nodes) {
            assert_eq!(
                left.local, right.local,
                "a pole on the line must behave like no pole at reach {reach}"
            );
        }
    }
}

#[test]
fn a_chain_pinned_at_full_extension_re_solves_without_moving_its_joints() {
    // Full extension is the singular triangle of the analytic solve: `acos` of a
    // cosine that rounding leaves one ulp below 1 would turn a few-ulp target
    // difference into an elbow sweep of `2.6e-8` rig units. The extension
    // comparison tolerates that rounding instead, so re-solving a chain pinned
    // onto its own tip end keeps both joints where they were.
    let mut doc = v2_base();
    doc.constraints.push(ik(Some(POLE_UP), None, None));
    doc.validate().unwrap();
    set_target_at(&mut doc, REST_REACH);
    let extended = sample_document(&doc);
    assert_straight(&extended, &doc, "reached full extension");
    assert_tip_on_target(&extended, &doc);

    // Pin the target exactly on the sampled tip end. The world round trip can
    // leave that point a few ulps off the solved end, which is the numerical
    // edge: re-solving must not move the elbow or the tip.
    let pinned = tip_end(&extended, &doc);
    set_target_local(&mut doc, pinned);
    let again = sample_document(&doc);
    approx(gap(world_origin(&again, "arm"), world_origin(&extended, "arm")), 0.0, 1e-12);
    approx(gap(tip_end(&again, &doc), pinned), 0.0, 1e-12);
    assert_straight(&again, &doc, "re-solved full extension");

    // The same holds at a bounded stretch limit, where the reach is the rest
    // reach times the baked scale.
    doc.constraints[0].kind = ik(Some(POLE_UP), Some(0.25), None).kind;
    doc.validate().unwrap();
    set_target_at(&mut doc, REST_REACH * 1.25);
    let stretched = sample_document(&doc);
    approx(node(&stretched, "body").local.scale.x, 1.25, 1e-12);
    assert_tip_on_target(&stretched, &doc);
    let scaled_tip = tip_end(&stretched, &doc);
    set_target_local(&mut doc, scaled_tip);
    let stretched_again = sample_document(&doc);
    approx(node(&stretched_again, "body").local.scale.x, 1.25, 1e-12);
    approx(gap(tip_end(&stretched_again, &doc), scaled_tip), 0.0, 1e-12);
    assert_straight(&stretched_again, &doc, "re-solved bounded stretch");

    // The rounding allowance on the extension comparison must not straighten a
    // target that is genuinely just inside the reach.
    doc.constraints[0].kind = ik(None, None, None).kind;
    doc.validate().unwrap();
    set_target_at(&mut doc, REST_REACH - 1e-9);
    let near = sample_document(&doc);
    assert!(
        elbow_side(&near, &doc) != 0.0,
        "a target just inside the reach must still bend the elbow"
    );
    assert_tip_on_target(&near, &doc);
}

#[test]
fn a_pole_within_noise_of_the_line_does_not_flip_the_bend() {
    // A perpendicular offset of 1e-12 below the ray is far below any authored
    // intent, yet it gives the cross product a stable negative sign. That sign
    // must not choose the branch, because the geometric side is undefined at
    // this scale: the solve has to fall back to the incoming bend direction like
    // the on-line pole. The incoming fixture elbow sits on the positive side of
    // this sweep, so the offset pole's own sign would pick the opposite one.
    let offset_pole = Vec2::new(ray_point(3.0).x, ray_point(3.0).y - 1e-12);
    let mut reference = v2_base();
    reference.constraints.push(ik(None, None, None));
    reference.validate().unwrap();
    let mut doc = v2_base();
    doc.constraints.push(ik(Some(offset_pole), None, None));
    doc.validate().unwrap();

    for reach in [1.5, 2.0, 2.4, 2.8] {
        set_target_at(&mut reference, reach);
        let expected = sample_document(&reference);
        set_target_at(&mut doc, reach);
        let sampled = sample_document(&doc);
        assert!(
            elbow_side(&expected, &reference) > 0.0,
            "the incoming bend must hold the side the offset pole points away from at reach {reach}"
        );
        for (left, right) in sampled.nodes.iter().zip(&expected.nodes) {
            assert_eq!(
                left.local, right.local,
                "a sub-noise pole offset must not pick a side at reach {reach}"
            );
        }
    }
}

#[test]
fn bounded_stretch_keeps_the_side_and_extends_only_to_its_limit() {
    for (pole, expected) in [(POLE_UP, 1.0), (POLE_DOWN, -1.0)] {
        let mut doc = v2_base();
        doc.constraints.push(ik(Some(pole), Some(0.25), None));
        doc.validate().unwrap();

        // Beyond rigid reach but inside the stretch limit: the chain reaches
        // the target exactly by scaling uniformly, so the elbow stays straight.
        for reach in [REST_REACH + 0.01, REST_REACH + 0.1, REST_REACH + 0.5] {
            set_target_at(&mut doc, reach);
            let sampled = sample_document(&doc);
            approx(
                node(&sampled, "body").local.scale.x,
                reach / REST_REACH,
                1e-12,
            );
            assert_tip_on_target(&sampled, &doc);
            assert_straight(&sampled, &doc, "stretched chain");
        }

        // Past the stretch limit the chain stops at 1.25 rest reach on the
        // target ray and leaves a measurable shortfall.
        set_target_at(&mut doc, REST_REACH + 2.0);
        let sampled = sample_document(&doc);
        approx(node(&sampled, "body").local.scale.x, 1.25, 1e-12);
        let tip = tip_end(&sampled, &doc);
        let target = world_origin(&sampled, "ik_target");
        approx(gap(tip, target), REST_REACH + 2.0 - REST_REACH * 1.25, 1e-9);
        approx(gap(BODY_ORIGIN, tip), REST_REACH * 1.25, 1e-9);
        let origin = world_origin(&sampled, "body");
        let delta = relative(origin, target);
        let ray = relative(origin, tip);
        assert!(
            cross(delta, ray).abs() <= 1e-9 * delta.x.hypot(delta.y) * ray.x.hypot(ray.y),
            "a clamped stretch stays on the target ray"
        );

        // Retracting back inside the rigid annulus selects the pole side again.
        for reach in [REST_REACH - 0.5, REST_REACH - 0.1, 2.0, 1.6] {
            set_target_at(&mut doc, reach);
            let sampled = sample_document(&doc);
            approx(node(&sampled, "body").local.scale.x, 1.0, 1e-12);
            approx(sign(elbow_side(&sampled, &doc)), expected, 0.0);
            assert_tip_on_target(&sampled, &doc);
        }
    }
}

#[test]
fn rotated_and_nonuniform_parents_keep_the_document_space_pole_side() {
    for (label, rotation, scale) in [
        ("rotated uniform", 0.7, Vec2::new(2.0, 2.0)),
        ("rotated sheared", 0.6, Vec2::new(2.0, 1.0)),
    ] {
        for (pole, expected) in [(POLE_UP, 1.0), (POLE_DOWN, -1.0)] {
            let mut doc = v2_base();
            let root = doc
                .skeleton
                .nodes
                .iter_mut()
                .find(|node| node.id.as_str() == "root")
                .expect("root node present");
            root.local.translation = Vec2::new(3.0, -1.0);
            root.local.rotation_rad = rotation;
            root.local.scale = scale;
            doc.constraints.push(ik(Some(pole), None, None));
            doc.validate().unwrap();

            for reach in [1.6, 2.2, REST_REACH - 0.05] {
                set_target_at(&mut doc, reach);
                let sampled = sample_document(&doc);
                approx(sign(elbow_side(&sampled, &doc)), expected, 0.0);
                approx(sign(point_side(pole, &sampled, &doc)), expected, 0.0);
                assert_tip_on_target(&sampled, &doc);
            }

            // The rigid parent does not move the tip off the target at full
            // extension either, and the elbow collapses onto the line.
            set_target_at(&mut doc, REST_REACH);
            let sampled = sample_document(&doc);
            assert_tip_on_target(&sampled, &doc);
            assert_straight(&sampled, &doc, label);
        }
    }
}

#[test]
fn squash_rescales_the_chain_and_the_fold_ignores_the_pole() {
    let mut doc = v2_base();
    doc.constraints.push(ik(Some(POLE_UP), None, Some(0.5)));
    doc.validate().unwrap();

    // Inside the rigid minimum reach the chain squashes to reach the target.
    set_target_at(&mut doc, 1.0);
    let sampled = sample_document(&doc);
    approx(
        node(&sampled, "body").local.scale.x,
        1.0 / REST_MIN_REACH,
        1e-12,
    );
    assert_tip_on_target(&sampled, &doc);

    // The fold puts the elbow on the base-target line, so the pole is not
    // consulted; both poles produce the same pose.
    let folded = sampled.nodes.clone();
    doc.constraints[0].kind = ik(Some(POLE_DOWN), None, Some(0.5)).kind;
    doc.validate().unwrap();
    let mirrored = sample_document(&doc);
    for (left, right) in folded.iter().zip(&mirrored.nodes) {
        assert_eq!(
            left.local, right.local,
            "a collinear fold is independent of the pole side"
        );
    }

    // A coincident target folds along the deterministic +x direction.
    set_target_local(&mut doc, BODY_ORIGIN);
    let sampled = sample_document(&doc);
    approx(node(&sampled, "body").local.scale.x, 0.5, 1e-12);
    let tip = tip_end(&sampled, &doc);
    approx(tip.y, BODY_ORIGIN.y, 1e-9);
    assert!(tip.x > BODY_ORIGIN.x);
}

fn set_target_at_angle(doc: &mut AnimDocument, reach: f64, angle: f64) {
    set_target_local(
        doc,
        Vec2::new(
            BODY_ORIGIN.x + reach * angle.cos(),
            BODY_ORIGIN.y + reach * angle.sin(),
        ),
    );
}

fn set_arm_rotation(doc: &mut AnimDocument, rotation_rad: f64) {
    doc.skeleton
        .nodes
        .iter_mut()
        .find(|node| node.id.as_str() == "arm")
        .expect("arm node present")
        .local
        .rotation_rad = rotation_rad;
    doc.validate().expect("rotated fixture validates");
}

// The incoming fixture elbow points along `atan2(0.25, 0.75)`, so a target that
// sweeps across that direction near maximum reach used to flip the pole-less
// branch even though the incoming bend never changed.
#[test]
fn target_sweeps_near_full_extension_keep_the_incoming_bend_without_a_pole() {
    let first_offset_angle = 0.25_f64.atan2(0.75);
    let angles = [0.28, 0.30, first_offset_angle, 0.34, 0.38];
    let reaches = [
        REST_REACH - 0.1,
        REST_REACH - 0.01,
        REST_REACH - 1e-6,
        REST_REACH,
        REST_REACH - 1e-6,
        REST_REACH - 0.01,
        REST_REACH - 0.1,
    ];
    for (arm_rotation, expected) in [(0.0, 1.0), (0.7, -1.0)] {
        let mut doc = v2_base();
        set_arm_rotation(&mut doc, arm_rotation);
        doc.constraints.push(ik(None, None, None));
        doc.validate().unwrap();

        for angle in angles {
            for reach in reaches {
                set_target_at_angle(&mut doc, reach, angle);
                let sampled = sample_document(&doc);
                if reach >= REST_REACH {
                    assert_straight(&sampled, &doc, "full extension sweep");
                } else {
                    approx(sign(elbow_side(&sampled, &doc)), expected, 0.0);
                }
                assert_tip_on_target(&sampled, &doc);
                assert_eq!(
                    sampled.nodes,
                    sample_document(&doc).nodes,
                    "target sweep sampling must be deterministic at angle {angle} reach {reach}"
                );
            }
        }
    }
}

#[test]
fn explicit_bend_and_pole_changes_still_flip_the_branch_near_maximum_reach() {
    let mut doc = v2_base();
    doc.constraints.push(ik(None, None, None));
    doc.validate().unwrap();
    set_target_at_angle(&mut doc, REST_REACH - 0.05, 0.35);

    for (arm_rotation, expected) in [(0.0, 1.0), (0.7, -1.0), (0.0, 1.0)] {
        set_arm_rotation(&mut doc, arm_rotation);
        let sampled = sample_document(&doc);
        approx(sign(elbow_side(&sampled, &doc)), expected, 0.0);
        assert_tip_on_target(&sampled, &doc);
    }

    for (pole, expected) in [(POLE_UP, 1.0), (POLE_DOWN, -1.0), (POLE_UP, 1.0)] {
        doc.constraints[0].kind = ik(Some(pole), None, None).kind;
        doc.validate().unwrap();
        let sampled = sample_document(&doc);
        approx(sign(elbow_side(&sampled, &doc)), expected, 0.0);
        assert_tip_on_target(&sampled, &doc);
    }
}

#[test]
fn straight_incoming_chain_keeps_the_positive_tie_across_a_target_sweep() {
    let first_offset_angle = 0.25_f64.atan2(0.75);
    let mut doc = v2_base();
    set_arm_rotation(&mut doc, first_offset_angle);
    doc.constraints.push(ik(None, None, None));
    doc.validate().unwrap();

    for angle in [0.28, 0.30, first_offset_angle, 0.34, 0.38] {
        for reach in [REST_REACH - 0.05, REST_REACH - 1e-6, REST_REACH] {
            set_target_at_angle(&mut doc, reach, angle);
            let sampled = sample_document(&doc);
            if reach >= REST_REACH {
                assert_straight(&sampled, &doc, "straight incoming full extension");
            } else {
                approx(sign(elbow_side(&sampled, &doc)), 1.0, 0.0);
            }
            assert_tip_on_target(&sampled, &doc);
            assert_eq!(sampled.nodes, sample_document(&doc).nodes);
        }
    }
}

#[test]
fn on_line_pole_falls_back_to_the_incoming_bend_in_both_directions() {
    for (arm_rotation, expected) in [(0.0, 1.0), (0.7, -1.0)] {
        let mut reference = v2_base();
        set_arm_rotation(&mut reference, arm_rotation);
        reference.constraints.push(ik(None, None, None));
        reference.validate().unwrap();
        let mut doc = v2_base();
        set_arm_rotation(&mut doc, arm_rotation);
        doc.constraints.push(ik(Some(POLE_UP), None, None));
        doc.validate().unwrap();

        for angle in [0.30, 0.35, 0.40] {
            for reach in [2.0, REST_REACH - 0.05] {
                set_target_at_angle(&mut reference, reach, angle);
                let expected_sample = sample_document(&reference);
                approx(
                    sign(elbow_side(&expected_sample, &reference)),
                    expected,
                    0.0,
                );
                let on_line_pole = Vec2::new(
                    BODY_ORIGIN.x + reach * angle.cos(),
                    BODY_ORIGIN.y + reach * angle.sin(),
                );
                doc.constraints[0].kind = ik(Some(on_line_pole), None, None).kind;
                doc.validate().unwrap();
                set_target_at_angle(&mut doc, reach, angle);
                let sampled = sample_document(&doc);
                assert_eq!(
                    sampled.nodes, expected_sample.nodes,
                    "an on-line pole must match no pole at angle {angle} reach {reach}"
                );
            }
        }
    }
}
