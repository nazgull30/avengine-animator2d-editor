//! Focused tests for the ordered `two_bone_ik`, `foot_lock` and `spring_bone`
//! solvers.
//!
//! The cases build on the committed `rig_v2` fixture: `body -> arm -> forearm`
//! is the two-bone chain, `ik_target` the aim point and the fixture `foot_pin`
//! constraint the windowed world pin.

use avengine_animator_runtime::{
    Affine2, DiscreteTrackPolicy, MixLayer, MixLayerMode, MixRequest, NodeSample, Sample,
    SampleRequest, mix, sample,
};
use avengine_animator_schema::{
    AnimDocument, Constraint, ConstraintKind, FootLockWindow, InfluenceTrack, Interpolation,
    NodeId, ScalarKey, Vec2,
};

const FIXTURE_V2: &str = include_str!("../../schema/tests/fixtures/rig_v2.ron");

/// Fixture link lengths: `body -> arm` and `arm -> forearm` local offsets.
const BODY_TO_ARM: f64 = 0.790_569_415_042_094_8;
const ARM_TO_FOREARM: f64 = 1.2;
/// `forearm` bone length from the fixture node.
const FOREARM_LENGTH: f64 = 0.9;
/// Fixture rest reach from the root origin to the tip bone end: both links.
const REST_REACH: f64 = BODY_TO_ARM + ARM_TO_FOREARM + FOREARM_LENGTH;
/// Fixture closest folded reach from the root origin to the tip bone end.
const REST_MIN_REACH: f64 = (ARM_TO_FOREARM + FOREARM_LENGTH) - BODY_TO_ARM;
/// `body` world origin in the fixture rest pose.
const BODY_ORIGIN: Vec2 = Vec2 { x: 0.0, y: 1.5 };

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

fn node_length(doc: &AnimDocument, id: &str) -> f64 {
    doc.skeleton
        .nodes
        .iter()
        .find(|node| node.id.as_str() == id)
        .expect("node present")
        .length
        .unwrap_or(0.0)
}

fn world_origin(sample: &Sample, id: &str) -> Vec2 {
    let world = node(sample, id).world;
    Vec2::new(world.tx, world.ty)
}

fn set_target_local(doc: &mut AnimDocument, translation: Vec2) {
    let target = doc
        .skeleton
        .nodes
        .iter_mut()
        .find(|node| node.id.as_str() == "ik_target")
        .expect("target node present");
    target.local.translation = translation;
}

fn body_scale(sample: &Sample) -> Vec2 {
    node(sample, "body").local.scale
}

fn tip_end(sample: &Sample, doc: &AnimDocument, id: &str) -> Vec2 {
    node(sample, id)
        .world
        .transform_point(Vec2::new(node_length(doc, id), 0.0))
}

fn distance(left: Vec2, right: Vec2) -> f64 {
    (right.x - left.x).hypot(right.y - left.y)
}

fn cross(from: Vec2, delta: Vec2, point: Vec2) -> f64 {
    delta.x * (point.y - from.y) - delta.y * (point.x - from.x)
}

fn approx(left: f64, right: f64, epsilon: f64) {
    assert!(
        (left - right).abs() <= epsilon,
        "expected {right} but got {left} (eps {epsilon})"
    );
}

fn approx_point(actual: Vec2, expected: Vec2, epsilon: f64) {
    approx(actual.x, expected.x, epsilon);
    approx(actual.y, expected.y, epsilon);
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

/// Assert the rest link lengths survive a solve exactly.
fn assert_lengths(sample: &Sample, doc: &AnimDocument, scale: f64) {
    approx(
        distance(world_origin(sample, "body"), world_origin(sample, "arm")),
        BODY_TO_ARM * scale,
        1e-9,
    );
    approx(
        distance(world_origin(sample, "arm"), world_origin(sample, "forearm")),
        ARM_TO_FOREARM * scale,
        1e-9,
    );
    approx(
        distance(
            world_origin(sample, "forearm"),
            tip_end(sample, doc, "forearm"),
        ),
        FOREARM_LENGTH * scale,
        1e-9,
    );
}

fn two_bone_ik(id: &str, pole: Option<Vec2>, blend: f64, enabled: bool) -> Constraint {
    two_bone_ik_limited(id, pole, blend, enabled, None, None)
}

fn two_bone_ik_limited(
    id: &str,
    pole: Option<Vec2>,
    blend: f64,
    enabled: bool,
    stretch_limit: Option<f64>,
    squash_limit: Option<f64>,
) -> Constraint {
    Constraint {
        id: id.into(),
        name: String::new(),
        enabled,
        blend,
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

fn foot_lock(
    id: &str,
    node: &str,
    anchor: Vec2,
    windows: Vec<FootLockWindow>,
    blend: f64,
    enabled: bool,
) -> Constraint {
    Constraint {
        id: id.into(),
        name: String::new(),
        enabled,
        blend,
        kind: ConstraintKind::FootLock {
            node: NodeId::from(node),
            anchor,
            windows,
        },
    }
}

fn fixture_windows() -> Vec<FootLockWindow> {
    vec![
        FootLockWindow {
            start_s: 0.0,
            end_s: 0.3,
        },
        FootLockWindow {
            start_s: 0.6,
            end_s: 0.9,
        },
    ]
}

fn linear_key(time_s: f64, value: f64) -> ScalarKey {
    ScalarKey {
        time_s,
        value,
        interpolation: Interpolation::Linear,
    }
}

fn with_influence(mut doc: AnimDocument, constraint: &str, keys: Vec<ScalarKey>) -> AnimDocument {
    doc.clips[0].influence_tracks = vec![InfluenceTrack {
        constraint: constraint.into(),
        keys,
    }];
    doc.validate().expect("influence track validates");
    doc
}

// ---------------------------------------------------------------------------
// two_bone_ik
// ---------------------------------------------------------------------------

#[test]
fn two_bone_ik_reaches_the_target_and_preserves_link_lengths() {
    let mut doc = v2_base();
    doc.constraints
        .push(two_bone_ik("reach", Some(Vec2::new(0.5, 2.0)), 1.0, true));
    doc.validate().unwrap();

    let sampled = sample(&doc, &request(None, 0.0)).unwrap();
    assert_finite_sample(&sampled);
    assert_lengths(&sampled, &doc, 1.0);
    approx_point(
        tip_end(&sampled, &doc, "forearm"),
        world_origin(&sampled, "ik_target"),
        1e-9,
    );
}

#[test]
fn two_bone_ik_reaches_from_a_rotated_scaled_parent() {
    let mut doc = v2_base();
    let root = doc
        .skeleton
        .nodes
        .iter_mut()
        .find(|node| node.id.as_str() == "root")
        .expect("root node present");
    root.local.translation = Vec2::new(3.0, -1.0);
    root.local.rotation_rad = 0.7;
    root.local.scale = Vec2::new(2.0, 2.0);
    doc.constraints
        .push(two_bone_ik("reach", Some(Vec2::new(0.5, 2.0)), 1.0, true));
    doc.validate().unwrap();

    let sampled = sample(&doc, &request(None, 0.0)).unwrap();
    assert_finite_sample(&sampled);
    // The root scale multiplies every link and the body-target distance alike.
    assert_lengths(&sampled, &doc, 2.0);
    approx_point(
        tip_end(&sampled, &doc, "forearm"),
        world_origin(&sampled, "ik_target"),
        1e-9,
    );
}

#[test]
fn two_bone_ik_reaches_through_a_rotated_nonuniform_parent() {
    // An invertible non-uniform parent world is supported: the solve happens in
    // parent space, so the parent-space reach stays exact even though the
    // world-space link lengths depend on direction.
    let mut doc = v2_base();
    let root = doc
        .skeleton
        .nodes
        .iter_mut()
        .find(|node| node.id.as_str() == "root")
        .expect("root node present");
    root.local.translation = Vec2::new(3.0, -1.0);
    root.local.rotation_rad = 0.6;
    root.local.scale = Vec2::new(2.0, 1.0);
    doc.constraints
        .push(two_bone_ik("reach", Some(Vec2::new(0.5, 2.0)), 1.0, true));
    doc.validate().unwrap();

    let sampled = sample(&doc, &request(None, 0.0)).unwrap();
    assert_finite_sample(&sampled);
    approx_point(
        tip_end(&sampled, &doc, "forearm"),
        world_origin(&sampled, "ik_target"),
        1e-9,
    );
    // The non-uniform parent distorts link lengths by direction, so the world
    // first link is not the uniformly scaled rest length.
    assert!(
        (distance(world_origin(&sampled, "body"), world_origin(&sampled, "arm"))
            - BODY_TO_ARM * 2.0)
            .abs()
            > 1e-3
    );
}

#[test]
fn two_bone_ik_skips_a_nonuniform_local_chain_scale() {
    // Only the parent world's linear part may be non-uniform; a non-uniform
    // local scale on the chain root or mid leaves the chain unchanged.
    let mut doc = v2_base();
    let body = doc
        .skeleton
        .nodes
        .iter_mut()
        .find(|node| node.id.as_str() == "body")
        .expect("body node present");
    body.local.scale = Vec2::new(2.0, 1.0);
    doc.constraints.push(two_bone_ik("reach", None, 1.0, true));
    doc.validate().unwrap();

    let sampled = sample(&doc, &request(None, 0.0)).unwrap();
    assert_finite_sample(&sampled);
    let mut inert = doc.clone();
    inert.constraints[0].enabled = false;
    inert.validate().unwrap();
    assert_eq!(
        sampled.nodes,
        sample(&inert, &request(None, 0.0)).unwrap().nodes
    );
}

#[test]
fn two_bone_ik_elbow_follows_the_document_space_pole_side() {
    let mut below_doc = v2_base();
    below_doc
        .constraints
        .push(two_bone_ik("pole", Some(Vec2::new(0.5, 2.0)), 1.0, true));
    below_doc.validate().unwrap();
    let below = sample(&below_doc, &request(None, 0.0)).unwrap();

    let mut above_doc = v2_base();
    above_doc
        .constraints
        .push(two_bone_ik("pole", Some(Vec2::new(-0.5, -1.0)), 1.0, true));
    above_doc.validate().unwrap();
    let above = sample(&above_doc, &request(None, 0.0)).unwrap();

    let target = world_origin(&below, "ik_target");
    let delta = Vec2::new(target.x - BODY_ORIGIN.x, target.y - BODY_ORIGIN.y);
    let below_cross = cross(BODY_ORIGIN, delta, world_origin(&below, "arm"));
    let above_cross = cross(BODY_ORIGIN, delta, world_origin(&above, "arm"));
    assert!(
        below_cross * above_cross < 0.0,
        "opposite poles must select opposite elbow branches: {below_cross} vs {above_cross}"
    );
    assert_lengths(&below, &below_doc, 1.0);
    assert_lengths(&above, &above_doc, 1.0);
    approx_point(tip_end(&below, &below_doc, "forearm"), target, 1e-9);
    approx_point(tip_end(&above, &above_doc, "forearm"), target, 1e-9);
}

#[test]
fn two_bone_ik_preserves_the_incoming_bend_side_without_a_pole() {
    let mut doc = v2_base();
    doc.constraints.push(two_bone_ik("reach", None, 1.0, true));
    doc.validate().unwrap();
    let sampled = sample(&doc, &request(None, 0.0)).unwrap();

    let target = world_origin(&sampled, "ik_target");
    let delta = Vec2::new(target.x - BODY_ORIGIN.x, target.y - BODY_ORIGIN.y);
    // The fixture's rest elbow lies on the positive side of the body-target
    // line, so the pole-less solve keeps it there.
    let solved = cross(BODY_ORIGIN, delta, world_origin(&sampled, "arm"));
    assert!(
        solved > 0.0,
        "incoming elbow side must be preserved: {solved}"
    );
    assert_lengths(&sampled, &doc, 1.0);
}

#[test]
fn two_bone_ik_extends_without_stretching_when_the_target_is_out_of_reach() {
    let mut doc = v2_base();
    let target = doc
        .skeleton
        .nodes
        .iter_mut()
        .find(|node| node.id.as_str() == "ik_target")
        .expect("target node present");
    target.local.translation = Vec2::new(50.0, 50.0);
    doc.constraints.push(two_bone_ik("reach", None, 1.0, true));
    doc.validate().unwrap();

    let sampled = sample(&doc, &request(None, 0.0)).unwrap();
    assert_finite_sample(&sampled);
    assert_lengths(&sampled, &doc, 1.0);

    let foot = world_origin(&sampled, "forearm");
    let reach = BODY_TO_ARM + ARM_TO_FOREARM;
    approx(distance(BODY_ORIGIN, foot), reach, 1e-9);
    let target = world_origin(&sampled, "ik_target");
    let delta = Vec2::new(target.x - BODY_ORIGIN.x, target.y - BODY_ORIGIN.y);
    approx(cross(BODY_ORIGIN, delta, foot), 0.0, 1e-9);
    assert!((foot.x - BODY_ORIGIN.x) * delta.x + (foot.y - BODY_ORIGIN.y) * delta.y > 0.0);
}

#[test]
fn two_bone_ik_folds_without_stretching_when_the_target_is_too_close() {
    let mut doc = v2_base();
    let target = doc
        .skeleton
        .nodes
        .iter_mut()
        .find(|node| node.id.as_str() == "ik_target")
        .expect("target node present");
    target.local.translation = BODY_ORIGIN;
    doc.constraints.push(two_bone_ik("reach", None, 1.0, true));
    doc.validate().unwrap();

    let sampled = sample(&doc, &request(None, 0.0)).unwrap();
    assert_finite_sample(&sampled);
    assert_lengths(&sampled, &doc, 1.0);
    let foot = world_origin(&sampled, "forearm");
    approx(
        distance(BODY_ORIGIN, foot),
        (BODY_TO_ARM - ARM_TO_FOREARM).abs(),
        1e-9,
    );
}

#[test]
fn two_bone_ik_stretches_within_the_limit_to_a_distant_target() {
    let mut doc = v2_base();
    let distance = REST_REACH + 0.6;
    set_target_local(&mut doc, Vec2::new(distance, BODY_ORIGIN.y));
    doc.constraints.push(two_bone_ik_limited(
        "reach",
        None,
        1.0,
        true,
        Some(0.5),
        None,
    ));
    doc.validate().unwrap();

    let sampled = sample(&doc, &request(None, 0.0)).unwrap();
    assert_finite_sample(&sampled);
    let scale = distance / REST_REACH;
    assert_lengths(&sampled, &doc, scale);
    approx_point(
        tip_end(&sampled, &doc, "forearm"),
        world_origin(&sampled, "ik_target"),
        1e-9,
    );
    approx(body_scale(&sampled).x, scale, 1e-12);
    approx(body_scale(&sampled).y, scale, 1e-12);
}

#[test]
fn two_bone_ik_stretch_stops_at_the_configured_limit() {
    let mut doc = v2_base();
    set_target_local(&mut doc, Vec2::new(10.0, BODY_ORIGIN.y));
    doc.constraints.push(two_bone_ik_limited(
        "reach",
        None,
        1.0,
        true,
        Some(0.25),
        None,
    ));
    doc.validate().unwrap();

    let sampled = sample(&doc, &request(None, 0.0)).unwrap();
    assert_finite_sample(&sampled);
    assert_lengths(&sampled, &doc, 1.25);
    approx(body_scale(&sampled).x, 1.25, 1e-12);
    // The tip end sits on the body-target ray at the bounded reach, short of
    // the unreachable target.
    let tip = tip_end(&sampled, &doc, "forearm");
    approx(distance(BODY_ORIGIN, tip), REST_REACH * 1.25, 1e-9);
    approx(tip.y, BODY_ORIGIN.y, 1e-9);
    assert!(tip.x < world_origin(&sampled, "ik_target").x);
}

#[test]
fn two_bone_ik_squashes_within_the_limit_to_a_near_target() {
    let mut doc = v2_base();
    let distance = 1.0;
    set_target_local(&mut doc, Vec2::new(distance, BODY_ORIGIN.y));
    doc.constraints.push(two_bone_ik_limited(
        "reach",
        None,
        1.0,
        true,
        None,
        Some(0.5),
    ));
    doc.validate().unwrap();

    let sampled = sample(&doc, &request(None, 0.0)).unwrap();
    assert_finite_sample(&sampled);
    let scale = distance / REST_MIN_REACH;
    assert!(scale >= 0.5 && scale < 1.0);
    assert_lengths(&sampled, &doc, scale);
    approx_point(
        tip_end(&sampled, &doc, "forearm"),
        world_origin(&sampled, "ik_target"),
        1e-9,
    );
    approx(body_scale(&sampled).x, scale, 1e-12);
}

#[test]
fn two_bone_ik_squash_stops_at_the_configured_limit() {
    let mut doc = v2_base();
    // Coincident target: the most compression the solve can ask for.
    set_target_local(&mut doc, BODY_ORIGIN);
    doc.constraints.push(two_bone_ik_limited(
        "reach",
        None,
        1.0,
        true,
        None,
        Some(0.25),
    ));
    doc.validate().unwrap();

    let sampled = sample(&doc, &request(None, 0.0)).unwrap();
    assert_finite_sample(&sampled);
    assert_lengths(&sampled, &doc, 0.75);
    approx(body_scale(&sampled).x, 0.75, 1e-12);
    let tip = tip_end(&sampled, &doc, "forearm");
    approx(distance(BODY_ORIGIN, tip), REST_MIN_REACH * 0.75, 1e-9);
    // A zero-length target direction folds along the deterministic +x side.
    approx(tip.y, BODY_ORIGIN.y, 1e-9);

    let again = sample(&doc, &request(None, 0.0)).unwrap();
    for (left, right) in sampled.nodes.iter().zip(&again.nodes) {
        assert_eq!(left.local, right.local, "solve must be deterministic");
    }
}

#[test]
fn two_bone_ik_limits_leave_a_reachable_target_unscaled() {
    let mut doc = v2_base();
    doc.constraints.push(two_bone_ik_limited(
        "reach",
        Some(Vec2::new(0.5, 2.0)),
        1.0,
        true,
        Some(0.5),
        Some(0.5),
    ));
    doc.validate().unwrap();

    let sampled = sample(&doc, &request(None, 0.0)).unwrap();
    assert_finite_sample(&sampled);
    assert_lengths(&sampled, &doc, 1.0);
    approx(body_scale(&sampled).x, 1.0, 1e-12);
    approx_point(
        tip_end(&sampled, &doc, "forearm"),
        world_origin(&sampled, "ik_target"),
        1e-9,
    );
}

#[test]
fn two_bone_ik_stretches_from_a_rotated_scaled_parent() {
    let mut doc = v2_base();
    let root = doc
        .skeleton
        .nodes
        .iter_mut()
        .find(|node| node.id.as_str() == "root")
        .expect("root node present");
    root.local.translation = Vec2::new(3.0, -1.0);
    root.local.rotation_rad = 0.7;
    root.local.scale = Vec2::new(2.0, 2.0);
    let distance = REST_REACH + 0.6;
    set_target_local(&mut doc, Vec2::new(distance, BODY_ORIGIN.y));
    doc.constraints.push(two_bone_ik_limited(
        "reach",
        None,
        1.0,
        true,
        Some(0.5),
        None,
    ));
    doc.validate().unwrap();

    let sampled = sample(&doc, &request(None, 0.0)).unwrap();
    assert_finite_sample(&sampled);
    let scale = distance / REST_REACH;
    // The root parent doubles every world length before the bounded stretch.
    assert_lengths(&sampled, &doc, 2.0 * scale);
    approx_point(
        tip_end(&sampled, &doc, "forearm"),
        world_origin(&sampled, "ik_target"),
        1e-9,
    );
    // Only the chain root's own scale is bounded; the transformed parent still
    // multiplies the world lengths.
    approx(body_scale(&sampled).x, scale, 1e-12);
    approx(node(&sampled, "root").local.scale.x, 2.0, 1e-12);
}

#[test]
fn two_bone_ik_blends_from_the_incoming_locals() {
    let mut full = v2_base();
    full.constraints
        .push(two_bone_ik("reach", Some(Vec2::new(0.5, 2.0)), 1.0, true));
    full.validate().unwrap();
    let full = sample(&full, &request(None, 0.0)).unwrap();

    let mut half_doc = v2_base();
    half_doc
        .constraints
        .push(two_bone_ik("reach", Some(Vec2::new(0.5, 2.0)), 0.5, true));
    half_doc.validate().unwrap();
    let half = sample(&half_doc, &request(None, 0.0)).unwrap();

    // The incoming arm rotation is 0, so half influence is half the solve.
    approx(
        node(&half, "arm").local.rotation_rad,
        node(&full, "arm").local.rotation_rad * 0.5,
        1e-12,
    );
    assert_ne!(
        tip_end(&half, &half_doc, "forearm"),
        world_origin(&half, "ik_target")
    );
    assert_finite_sample(&half);
    assert_lengths(&half, &half_doc, 1.0);
}

#[test]
fn two_bone_ik_disabled_or_zero_influence_is_an_exact_no_op() {
    let base = v2_base();
    let without = sample(&base, &request(None, 0.0)).unwrap();

    let mut disabled = v2_base();
    disabled
        .constraints
        .push(two_bone_ik("reach", None, 1.0, false));
    disabled.validate().unwrap();
    assert_eq!(
        sample(&disabled, &request(None, 0.0)).unwrap().nodes,
        without.nodes
    );

    let mut keyed = v2_base();
    keyed
        .constraints
        .push(two_bone_ik("reach", None, 1.0, true));
    let keyed = with_influence(keyed, "reach", vec![linear_key(0.0, 0.0)]);
    assert_eq!(
        sample(&keyed, &request(Some("aim_cycle"), 0.0))
            .unwrap()
            .nodes,
        sample(&base, &request(Some("aim_cycle"), 0.0))
            .unwrap()
            .nodes
    );
}

#[test]
fn two_bone_ik_degenerate_geometry_is_a_finite_no_op() {
    // Zero second link: coincident tip origin and zero tip length.
    let mut zero_link = v2_base();
    let tip = zero_link
        .skeleton
        .nodes
        .iter_mut()
        .find(|node| node.id.as_str() == "forearm")
        .expect("tip node present");
    tip.local.translation = Vec2::new(0.0, 0.0);
    tip.length = None;
    zero_link
        .constraints
        .push(two_bone_ik("reach", None, 1.0, true));
    zero_link.validate().unwrap();
    let degenerate = sample(&zero_link, &request(None, 0.0)).unwrap();
    assert_finite_sample(&degenerate);
    let mut zero_inert = zero_link.clone();
    zero_inert.constraints[0].enabled = false;
    zero_inert.validate().unwrap();
    assert_eq!(
        degenerate.nodes,
        sample(&zero_inert, &request(None, 0.0)).unwrap().nodes
    );

    // Singular root parent world: the chain base has no inverse.
    let mut singular = v2_base();
    let root = singular
        .skeleton
        .nodes
        .iter_mut()
        .find(|node| node.id.as_str() == "root")
        .expect("root node present");
    root.local.scale = Vec2::new(0.0, 0.0);
    singular
        .constraints
        .push(two_bone_ik("reach", None, 1.0, true));
    singular.validate().unwrap();
    let singular_sample = sample(&singular, &request(None, 0.0)).unwrap();
    assert_finite_sample(&singular_sample);
    let mut inert = singular.clone();
    inert.constraints[0].enabled = false;
    inert.validate().unwrap();
    assert_eq!(
        singular_sample.nodes,
        sample(&inert, &request(None, 0.0)).unwrap().nodes
    );
}

// ---------------------------------------------------------------------------
// foot_lock
// ---------------------------------------------------------------------------

#[test]
fn foot_lock_pins_the_node_origin_to_the_anchor() {
    let mut doc = v2_base();
    doc.constraints.push(foot_lock(
        "pin",
        "forearm",
        Vec2::new(1.2, 0.0),
        fixture_windows(),
        1.0,
        true,
    ));
    doc.validate().unwrap();

    let sampled = sample(&doc, &request(Some("aim_cycle"), 0.1)).unwrap();
    assert_finite_sample(&sampled);
    approx_point(world_origin(&sampled, "forearm"), Vec2::new(1.2, 0.0), 1e-9);
    // Rotating the ancestors keeps every fixed link length.
    approx(
        distance(
            world_origin(&sampled, "body"),
            world_origin(&sampled, "arm"),
        ),
        BODY_TO_ARM,
        1e-9,
    );
    approx(
        distance(
            world_origin(&sampled, "arm"),
            world_origin(&sampled, "forearm"),
        ),
        ARM_TO_FOREARM,
        1e-9,
    );
}

#[test]
fn foot_lock_is_inactive_outside_every_window() {
    let base = v2_base();
    let mut doc = base.clone();
    doc.constraints.push(foot_lock(
        "pin",
        "forearm",
        Vec2::new(1.2, 0.0),
        fixture_windows(),
        1.0,
        true,
    ));
    doc.validate().unwrap();

    for time_s in [0.4, 0.95] {
        let pinned = sample(&doc, &request(Some("aim_cycle"), time_s)).unwrap();
        let untouched = sample(&base, &request(Some("aim_cycle"), time_s)).unwrap();
        assert_eq!(pinned.nodes, untouched.nodes, "outside window at {time_s}");
    }
}

#[test]
fn foot_lock_windows_are_half_open_on_start_and_end() {
    let base = v2_base();
    let mut doc = base.clone();
    doc.constraints.push(foot_lock(
        "pin",
        "forearm",
        Vec2::new(1.2, 0.0),
        fixture_windows(),
        1.0,
        true,
    ));
    doc.validate().unwrap();

    for start in [0.0, 0.6] {
        let pinned = sample(&doc, &request(Some("aim_cycle"), start)).unwrap();
        approx_point(world_origin(&pinned, "forearm"), Vec2::new(1.2, 0.0), 1e-9);
    }
    for end in [0.3, 0.9] {
        let pinned = sample(&doc, &request(Some("aim_cycle"), end)).unwrap();
        let untouched = sample(&base, &request(Some("aim_cycle"), end)).unwrap();
        assert_eq!(pinned.nodes, untouched.nodes, "end boundary at {end}");
    }
}

#[test]
fn foot_lock_windows_follow_the_looping_clip_time() {
    let mut doc = v2_base();
    doc.constraints.push(foot_lock(
        "pin",
        "forearm",
        Vec2::new(1.2, 0.0),
        fixture_windows(),
        1.0,
        true,
    ));
    doc.validate().unwrap();

    let direct = sample(&doc, &request(Some("aim_cycle"), 0.1)).unwrap();
    let wrapped = sample(&doc, &request(Some("aim_cycle"), 1.1)).unwrap();
    // `rem_euclid` wrap can differ in the last bit, so compare the solved pose
    // with a numeric tolerance instead of bit equality.
    approx(
        node(&direct, "body").local.rotation_rad,
        node(&wrapped, "body").local.rotation_rad,
        1e-12,
    );
    approx(
        node(&direct, "arm").local.rotation_rad,
        node(&wrapped, "arm").local.rotation_rad,
        1e-12,
    );
    // 2.7 s wraps to 0.7 s, inside the second window.
    let second_cycle = sample(&doc, &request(Some("aim_cycle"), 2.7)).unwrap();
    approx_point(
        world_origin(&second_cycle, "forearm"),
        Vec2::new(1.2, 0.0),
        1e-9,
    );
}

#[test]
fn foot_lock_is_inactive_without_a_clip_and_follows_the_mix_driver() {
    let base = v2_base();
    let mut doc = base.clone();
    doc.constraints.push(foot_lock(
        "pin",
        "forearm",
        Vec2::new(1.2, 0.0),
        fixture_windows(),
        1.0,
        true,
    ));
    doc.validate().unwrap();

    let no_clip = sample(&doc, &request(None, 0.0)).unwrap();
    let untouched = sample(&base, &request(None, 0.0)).unwrap();
    assert_eq!(no_clip.nodes, untouched.nodes);

    // A composite mix has no single clip time, so the highest-order active
    // layer drives the clip-local windows. A single full-weight layer therefore
    // resolves exactly like the ordinary sample of that clip and time.
    let mixed = mix(
        &doc,
        &MixRequest {
            pose: None,
            skin: "default".into(),
            layers: vec![MixLayer {
                clip: "aim_cycle".into(),
                time_s: 0.1,
                weight: 1.0,
                mode: MixLayerMode::Override,
                enabled: true,
                mask: None,
            }],
            discrete_policy: DiscreteTrackPolicy::TopmostActiveLayer,
        },
    )
    .expect("layered mixing resolves the foot window from the driver layer");
    assert_finite_sample(&mixed);
    let sampled = sample(&doc, &request(Some("aim_cycle"), 0.1)).unwrap();
    assert_eq!(mixed.nodes, sampled.nodes);
    // The window is open at 0.1, so the pinned foot differs from the bare pose.
    assert_ne!(
        mixed.nodes,
        sample(&base, &request(Some("aim_cycle"), 0.1))
            .unwrap()
            .nodes
    );
}

#[test]
fn foot_lock_extends_deterministically_when_the_anchor_is_unreachable() {
    let mut doc = v2_base();
    doc.constraints.push(foot_lock(
        "pin",
        "forearm",
        Vec2::new(50.0, 50.0),
        fixture_windows(),
        1.0,
        true,
    ));
    doc.validate().unwrap();

    let sampled = sample(&doc, &request(Some("aim_cycle"), 0.1)).unwrap();
    assert_finite_sample(&sampled);
    let foot = world_origin(&sampled, "forearm");
    approx(
        distance(BODY_ORIGIN, foot),
        BODY_TO_ARM + ARM_TO_FOREARM,
        1e-9,
    );
    let anchor = Vec2::new(50.0, 50.0);
    let delta = Vec2::new(anchor.x - BODY_ORIGIN.x, anchor.y - BODY_ORIGIN.y);
    approx(cross(BODY_ORIGIN, delta, foot), 0.0, 1e-9);
    assert!(
        (foot.x - BODY_ORIGIN.x) * delta.x + (foot.y - BODY_ORIGIN.y) * delta.y > 0.0,
        "the extended chain must point toward the anchor"
    );
}

#[test]
fn foot_lock_repins_a_short_chain_with_one_articulated_link() {
    // `body`'s only ancestor is the root, so only `root` can rotate.
    let mut doc = v2_base();
    doc.constraints.push(foot_lock(
        "pin",
        "body",
        Vec2::new(3.0, 0.0),
        fixture_windows(),
        1.0,
        true,
    ));
    doc.validate().unwrap();

    let sampled = sample(&doc, &request(Some("aim_cycle"), 0.1)).unwrap();
    assert_finite_sample(&sampled);
    let body = world_origin(&sampled, "body");
    approx(distance(Vec2::new(0.0, 0.0), body), 1.5, 1e-9);
    approx(body.y, 0.0, 1e-9);
    approx(body.x, 1.5, 1e-9);
}

#[test]
fn foot_lock_solves_through_a_rotated_scaled_parent() {
    // Move and rotate the whole rig, then pin to the world point the same pose
    // already produces, so the solve must succeed through the transformed base.
    let mut doc = v2_base();
    let root = doc
        .skeleton
        .nodes
        .iter_mut()
        .find(|node| node.id.as_str() == "root")
        .expect("root node present");
    root.local.translation = Vec2::new(2.0, -1.0);
    root.local.rotation_rad = 0.4;
    root.local.scale = Vec2::new(2.0, 2.0);
    doc.validate().unwrap();

    let unpinned = sample(&doc, &request(Some("aim_cycle"), 0.1)).unwrap();
    let anchor = world_origin(&unpinned, "forearm");

    doc.constraints.push(foot_lock(
        "pin",
        "forearm",
        anchor,
        fixture_windows(),
        1.0,
        true,
    ));
    doc.validate().unwrap();
    let pinned = sample(&doc, &request(Some("aim_cycle"), 0.1)).unwrap();
    assert_finite_sample(&pinned);
    approx_point(world_origin(&pinned, "forearm"), anchor, 1e-9);
    approx(
        distance(world_origin(&pinned, "body"), anchor),
        distance(world_origin(&unpinned, "body"), anchor),
        1e-9,
    );
}

#[test]
fn foot_lock_degenerate_roots_are_inert() {
    let base = v2_base();
    let mut doc = base.clone();
    // A root foot has no articulated ancestor.
    doc.constraints.push(foot_lock(
        "pin",
        "root",
        Vec2::new(1.2, 0.0),
        fixture_windows(),
        1.0,
        true,
    ));
    doc.validate().unwrap();
    assert_eq!(
        sample(&doc, &request(Some("aim_cycle"), 0.1))
            .unwrap()
            .nodes,
        sample(&base, &request(Some("aim_cycle"), 0.1))
            .unwrap()
            .nodes
    );

    // A zero-length parent-to-foot link cannot be solved.
    let mut zero = base.clone();
    let parent = zero
        .skeleton
        .nodes
        .iter_mut()
        .find(|node| node.id.as_str() == "arm")
        .expect("parent node present");
    parent.local.translation = Vec2::new(0.0, 0.0);
    zero.constraints.push(foot_lock(
        "pin",
        "forearm",
        Vec2::new(1.2, 0.0),
        fixture_windows(),
        1.0,
        true,
    ));
    zero.validate().unwrap();
    let mut zero_inert = zero.clone();
    zero_inert.constraints[0].enabled = false;
    zero_inert.validate().unwrap();
    assert_eq!(
        sample(&zero, &request(Some("aim_cycle"), 0.1))
            .unwrap()
            .nodes,
        sample(&zero_inert, &request(Some("aim_cycle"), 0.1))
            .unwrap()
            .nodes
    );
}

#[test]
fn foot_lock_blends_from_the_incoming_locals() {
    let mut doc = v2_base();
    doc.constraints.push(foot_lock(
        "pin",
        "forearm",
        Vec2::new(1.2, 0.0),
        fixture_windows(),
        0.5,
        true,
    ));
    doc.validate().unwrap();

    let sampled = sample(&doc, &request(Some("aim_cycle"), 0.1)).unwrap();
    let unpinned = sample(&v2_base(), &request(Some("aim_cycle"), 0.1)).unwrap();
    assert_finite_sample(&sampled);
    // Half influence lands strictly between the incoming and the pinned pose.
    let pinned = world_origin(&sampled, "forearm");
    let incoming = world_origin(&unpinned, "forearm");
    let anchor = Vec2::new(1.2, 0.0);
    assert_ne!(pinned, incoming);
    assert_ne!(pinned, anchor);
    approx(
        distance(world_origin(&sampled, "arm"), pinned),
        ARM_TO_FOREARM,
        1e-9,
    );
}

#[test]
fn foot_lock_disabled_or_zero_influence_is_an_exact_no_op() {
    let base = v2_base();
    let untouched = sample(&base, &request(Some("aim_cycle"), 0.1)).unwrap();

    let mut disabled = v2_base();
    disabled.constraints.push(foot_lock(
        "pin",
        "forearm",
        Vec2::new(1.2, 0.0),
        fixture_windows(),
        1.0,
        false,
    ));
    disabled.validate().unwrap();
    assert_eq!(
        sample(&disabled, &request(Some("aim_cycle"), 0.1))
            .unwrap()
            .nodes,
        untouched.nodes
    );

    let mut keyed = v2_base();
    keyed.constraints.push(foot_lock(
        "pin",
        "forearm",
        Vec2::new(1.2, 0.0),
        fixture_windows(),
        1.0,
        true,
    ));
    let keyed = with_influence(keyed, "pin", vec![linear_key(0.0, 0.0)]);
    assert_eq!(
        sample(&keyed, &request(Some("aim_cycle"), 0.1))
            .unwrap()
            .nodes,
        untouched.nodes
    );
}

#[test]
fn foot_lock_runs_in_document_order_against_the_current_pose() {
    use avengine_animator_schema::ConstraintKind as Kind;

    let anchor = Vec2::new(1.2, 0.0);
    let limit = Constraint {
        id: "arm_limit".into(),
        name: String::new(),
        enabled: true,
        blend: 1.0,
        kind: Kind::RotationLimit {
            node: "arm".into(),
            min_rad: 0.0,
            max_rad: 0.0,
        },
    };
    let pin = foot_lock("pin", "forearm", anchor, fixture_windows(), 1.0, true);

    let mut pin_then_limit = v2_base();
    pin_then_limit.constraints.push(pin.clone());
    pin_then_limit.constraints.push(limit.clone());
    pin_then_limit.validate().unwrap();
    let pin_then_limit = sample(&pin_then_limit, &request(Some("aim_cycle"), 0.1)).unwrap();

    let mut limit_then_pin = v2_base();
    limit_then_pin.constraints.push(limit);
    limit_then_pin.constraints.push(pin);
    limit_then_pin.validate().unwrap();
    let limit_then_pin = sample(&limit_then_pin, &request(Some("aim_cycle"), 0.1)).unwrap();

    // The later limit erases the solved arm rotation, so the pin cannot hold.
    approx(node(&pin_then_limit, "arm").local.rotation_rad, 0.0, 1e-12);
    assert_ne!(world_origin(&pin_then_limit, "forearm"), anchor);
    // With the limit first, the pin solves against the clamped arm and holds.
    approx_point(world_origin(&limit_then_pin, "forearm"), anchor, 1e-9);
    assert_ne!(node(&limit_then_pin, "arm").local.rotation_rad, 0.0);
    assert_ne!(pin_then_limit.nodes, limit_then_pin.nodes);
}

#[test]
fn spring_bone_has_a_solver() {
    let mut doc = v2_base();
    let spring = AnimDocument::from_ron(FIXTURE_V2)
        .unwrap()
        .constraints
        .into_iter()
        .find(|constraint| constraint.id.as_str() == "arm_spring")
        .expect("fixture spring present");
    doc.constraints.push(spring);
    doc.validate().unwrap();
    let sampled = sample(&doc, &request(None, 0.0)).expect("spring_bone solves");
    for item in &sampled.nodes {
        assert!(item.local.translation.x.is_finite());
        assert!(item.local.translation.y.is_finite());
    }
}

#[test]
fn two_bone_ik_keeps_affine_worlds_finite() {
    let mut doc = v2_base();
    doc.constraints
        .push(two_bone_ik("reach", Some(Vec2::new(0.5, 2.0)), 1.0, true));
    doc.validate().unwrap();
    let sampled = sample(&doc, &request(None, 0.0)).unwrap();
    for item in &sampled.nodes {
        let world: Affine2 = item.world;
        let determinant = world.m11 * world.m22 - world.m12 * world.m21;
        assert!(determinant.is_finite() && determinant != 0.0);
    }
}

#[test]
fn mix_single_full_weight_layer_matches_the_spring_and_foot_samples() {
    // The temporal driver of a composite mix is the highest-order active layer,
    // and the spring replay drives from the pre-constraint combined pose. With
    // one full-weight layer that is exactly the ordinary sample of the clip, so
    // the timed spring and foot-lock results must agree bit-for-bit.
    let mut doc = v2_base();
    let fixture = AnimDocument::from_ron(FIXTURE_V2).expect("rig_v2 parses");
    for id in ["arm_spring", "foot_pin"] {
        let constraint = fixture
            .constraints
            .iter()
            .find(|constraint| constraint.id.as_str() == id)
            .expect("fixture constraint present");
        doc.constraints.push(constraint.clone());
    }
    doc.validate().unwrap();

    for time_s in [0.05, 0.1, 0.45, 0.7] {
        let sampled = sample(&doc, &request(Some("aim_cycle"), time_s)).unwrap();
        let mixed = mix(
            &doc,
            &MixRequest {
                pose: None,
                skin: "default".into(),
                layers: vec![MixLayer {
                    clip: "aim_cycle".into(),
                    time_s,
                    weight: 1.0,
                    mode: MixLayerMode::Override,
                    enabled: true,
                    mask: None,
                }],
                discrete_policy: DiscreteTrackPolicy::TopmostActiveLayer,
            },
        )
        .unwrap();
        assert_eq!(mixed.nodes, sampled.nodes, "time {time_s}");
    }

    // A later zero-weight layer must not steal the temporal driver.
    let sampled = sample(&doc, &request(Some("aim_cycle"), 0.1)).unwrap();
    let mixed = mix(
        &doc,
        &MixRequest {
            pose: None,
            skin: "default".into(),
            layers: vec![
                MixLayer {
                    clip: "aim_cycle".into(),
                    time_s: 0.1,
                    weight: 1.0,
                    mode: MixLayerMode::Override,
                    enabled: true,
                    mask: None,
                },
                MixLayer {
                    clip: "aim_cycle".into(),
                    time_s: 0.8,
                    weight: 0.0,
                    mode: MixLayerMode::Override,
                    enabled: true,
                    mask: None,
                },
            ],
            discrete_policy: DiscreteTrackPolicy::TopmostActiveLayer,
        },
    )
    .unwrap();
    assert_eq!(mixed.nodes, sampled.nodes);
}
