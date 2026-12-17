//! Focused tests for the two-bone IK/FK switch commands.
//!
//! The fixture provides the v2 `body -> arm -> forearm` chain with
//! `ik_target` as an outside aim point. Each test switches at one exact frame
//! and measures the chain's world root, mid and tip origins plus the tip bone
//! end before and after the edit.

use avengine_animator_document::{Command, CommandError, DocumentStore, ErrorCode};
use avengine_animator_runtime::{constraint_influence_at, sample, Affine2, Sample, SampleRequest};
use avengine_animator_schema::{
    AnimDocument, ClipId, ConstraintId, ConstraintKind, Interpolation, Node, NodeId,
    ParameterChannel, Vec2,
};

const FIXTURE_V2: &str = include_str!("../../schema/tests/fixtures/rig_v2.ron");
const CLIP: &str = "aim_cycle";
const CONSTRAINT: &str = "switch";

/// Tight measurement bound: an exact bake or an analytic two-link solve
/// reproduces the FK pose far below the documented command tolerance.
const MEASURED_TOLERANCE: f64 = 1e-12;

fn base_document() -> AnimDocument {
    let mut document = AnimDocument::from_ron(FIXTURE_V2).expect("rig_v2 parses and validates");
    document.constraints.clear();
    for clip in &mut document.clips {
        clip.influence_tracks.clear();
    }
    document.validate().expect("cleared fixture validates");
    document
}

fn node_mut<'a>(document: &'a mut AnimDocument, id: &str) -> &'a mut Node {
    document
        .skeleton
        .nodes
        .iter_mut()
        .find(|node| node.id.as_str() == id)
        .expect("fixture node exists")
}

/// Place the aim node with an identity parent, so its local translation is
/// also its world origin.
fn place_target(document: &mut AnimDocument, point: Vec2) {
    let target = node_mut(document, "ik_target");
    target.local.translation = point;
    target.rest.translation = point;
}

fn two_bone_constraint(enabled: bool, blend: f64) -> Command {
    Command::AddConstraint {
        id: ConstraintId::from(CONSTRAINT),
        name: CONSTRAINT.to_owned(),
        enabled,
        blend,
        kind: ConstraintKind::TwoBoneIk {
            root: NodeId::from("body"),
            mid: NodeId::from("arm"),
            tip: NodeId::from("forearm"),
            target: NodeId::from("ik_target"),
            pole: None,
            stretch_limit: None,
            squash_limit: None,
        },
    }
}

fn set_influence(time_s: f64, value: f64, interpolation: Interpolation) -> Command {
    Command::SetInfluenceKey {
        clip: ClipId::from(CLIP),
        constraint: ConstraintId::from(CONSTRAINT),
        time_s,
        value,
        interpolation,
    }
}

fn ik_to_fk(time_s: f64) -> Command {
    Command::SwitchTwoBoneIkToFk {
        clip: ClipId::from(CLIP),
        constraint: ConstraintId::from(CONSTRAINT),
        time_s,
    }
}

fn fk_to_ik(time_s: f64) -> Command {
    Command::SwitchTwoBoneFkToIk {
        clip: ClipId::from(CLIP),
        constraint: ConstraintId::from(CONSTRAINT),
        time_s,
    }
}

fn sample_at(document: &AnimDocument, time_s: f64) -> Sample {
    sample(
        document,
        &SampleRequest {
            clip: Some(ClipId::from(CLIP)),
            pose: None,
            skin: document.default_skin.clone(),
            time_s,
        },
    )
    .unwrap_or_else(|error| panic!("sample at {time_s} failed: {error}"))
}

fn node_sample<'a>(sample: &'a Sample, id: &str) -> &'a avengine_animator_runtime::NodeSample {
    sample
        .nodes
        .iter()
        .find(|node| node.id.as_str() == id)
        .expect("sampled node exists")
}

fn origin(world: Affine2) -> Vec2 {
    Vec2::new(world.tx, world.ty)
}

/// World root origin, mid origin, tip origin and tip bone end.
fn chain_points(document: &AnimDocument, sample: &Sample) -> [Vec2; 4] {
    let tip_length = document
        .skeleton
        .nodes
        .iter()
        .find(|node| node.id.as_str() == "forearm")
        .and_then(|node| node.length)
        .unwrap_or(0.0);
    let tip = node_sample(sample, "forearm").world;
    [
        origin(node_sample(sample, "body").world),
        origin(node_sample(sample, "arm").world),
        origin(tip),
        tip.transform_point(Vec2::new(tip_length, 0.0)),
    ]
}

/// Largest world movement of the four measured chain points.
fn max_joint_delta(before: &[Vec2; 4], after: &[Vec2; 4]) -> f64 {
    before
        .iter()
        .zip(after.iter())
        .map(|(left, right)| (right.x - left.x).hypot(right.y - left.y))
        .fold(0.0f64, f64::max)
}

/// Frames strictly before the switch frame: they must keep their sample.
const BEFORE_SWITCH_S: [f64; 4] = [0.1, 0.2, 0.3, 0.35];
/// Bound where a one-ulp difference is amplified. Pinning the target at the
/// switch frame re-keys that node's sampled value from its document local to the
/// key (`~1 ulp` of the world point), and both the pre-switch samples of an
/// IK-active clip and the near-singular return switch respond to it. The
/// command's own joint tolerance is the honest bound there; exact full
/// extension measures `0`.
const NEAR_SINGULAR_TOLERANCE: f64 = 1e-9;

fn before_switch_points(document: &AnimDocument) -> Vec<[Vec2; 4]> {
    BEFORE_SWITCH_S
        .iter()
        .map(|time_s| chain_points(document, &sample_at(document, *time_s)))
        .collect()
}

fn assert_before_switch_unchanged(
    before: &AnimDocument,
    after: &AnimDocument,
    context: &str,
    tolerance: f64,
) {
    for (time_s, points) in BEFORE_SWITCH_S.iter().zip(before_switch_points(before)) {
        let moved = max_joint_delta(&points, &chain_points(after, &sample_at(after, *time_s)));
        eprintln!("{context}: the frame at {time_s} s moved {moved:e} rig units");
        assert!(
            moved <= tolerance,
            "{context}: the frame at {time_s} s moved by {moved} rig units, above {tolerance}"
        );
    }
}

/// Signed elbow side of the root-origin-to-tip-end line.
fn elbow_side(points: &[Vec2; 4]) -> f64 {
    let root = points[0];
    let delta = Vec2::new(points[3].x - root.x, points[3].y - root.y);
    let elbow = Vec2::new(points[1].x - root.x, points[1].y - root.y);
    delta.x * elbow.y - delta.y * elbow.x
}

#[test]
fn ik_to_fk_bakes_bent_and_straight_poses_without_moving_world_joints() {
    // Straight: the rest chain is collinear with the target at frame 0.
    let mut straight = base_document();
    place_target(&mut straight, Vec2::new(2.85, 1.75));
    let mut store = DocumentStore::new(straight).expect("valid store");
    store
        .apply(0, two_bone_constraint(true, 1.0))
        .expect("constraint accepted");
    let before = store.document().clone();
    let before_points = chain_points(&before, &sample_at(&before, 0.0));

    assert_eq!(store.apply(1, ik_to_fk(0.0)).unwrap(), 2);
    let after = store.document().clone();
    let after_points = chain_points(&after, &sample_at(&after, 0.0));
    let measured = max_joint_delta(&before_points, &after_points);
    eprintln!("ik_to_fk straight: measured world joint error {measured:e} rig units");
    assert!(
        measured <= MEASURED_TOLERANCE,
        "straight moved by {measured}"
    );
    assert_eq!(
        constraint_influence_at(
            &after,
            Some(&ClipId::from(CLIP)),
            0.0,
            &ConstraintId::from(CONSTRAINT)
        ),
        Some(0.0),
        "the entry is inert at the switch frame"
    );

    // Bent: the target sits off the base-target line and the arm clip already
    // rotates the mid joint, so the solve is non-collinear.
    let mut bent = base_document();
    place_target(&mut bent, Vec2::new(1.6, 0.7));
    // Transformed parent above the chain root: rotation, translation and scale.
    let root = node_mut(&mut bent, "root");
    root.local.rotation_rad = 0.35;
    root.local.scale = Vec2::new(1.3, 1.3);
    root.local.translation = Vec2::new(0.2, -0.1);
    let mut store = DocumentStore::new(bent).expect("valid store");
    store
        .apply(0, two_bone_constraint(true, 1.0))
        .expect("constraint accepted");
    let before = store.document().clone();
    let before_points = chain_points(&before, &sample_at(&before, 0.4));
    // A frame before the switch keeps its IK pose exactly.
    let earlier = chain_points(&before, &sample_at(&before, 0.2));

    assert_eq!(store.apply(1, ik_to_fk(0.4)).unwrap(), 2);
    let after = store.document().clone();
    let after_points = chain_points(&after, &sample_at(&after, 0.4));
    let measured = max_joint_delta(&before_points, &after_points);
    eprintln!(
        "ik_to_fk bent with transformed parent: measured world joint error {measured:e} rig units"
    );
    assert!(measured <= MEASURED_TOLERANCE, "bent moved by {measured}");
    // Frames before the switch are untouched: the influence is still 1 there.
    let earlier_after = chain_points(&after, &sample_at(&after, 0.2));
    let earlier_delta = max_joint_delta(&earlier, &earlier_after);
    assert!(
        earlier_delta <= MEASURED_TOLERANCE,
        "an earlier frame moved by {earlier_delta}"
    );

    // The solve is baked into ordinary root/mid keys at exactly the frame.
    let clip = after
        .clips
        .iter()
        .find(|clip| clip.id.as_str() == CLIP)
        .expect("clip exists");
    for node in ["body", "arm"] {
        let track = clip
            .transform_tracks
            .iter()
            .find(|track| track.node.as_str() == node)
            .unwrap_or_else(|| panic!("{node} track exists"));
        assert!(
            track.translation.iter().any(|key| key.time_s == 0.4),
            "{node} translation keyed at the switch"
        );
        assert!(
            track.rotation.iter().any(|key| key.time_s == 0.4),
            "{node} rotation keyed at the switch"
        );
        assert!(
            track.scale.iter().any(|key| key.time_s == 0.4),
            "{node} scale keyed at the switch"
        );
    }
    // The influence curve holds its old value before the switch and steps off.
    let influence = clip
        .influence_tracks
        .iter()
        .find(|track| track.constraint.as_str() == CONSTRAINT)
        .expect("influence track exists");
    assert_eq!(
        influence.keys,
        vec![
            avengine_animator_schema::ScalarKey {
                time_s: 0.0,
                value: 1.0,
                interpolation: Interpolation::Stepped,
            },
            avengine_animator_schema::ScalarKey {
                time_s: 0.4,
                value: 0.0,
                interpolation: Interpolation::Stepped,
            },
        ]
    );
}

#[test]
fn ik_to_fk_captures_unreachable_and_degenerate_solves_exactly() {
    // Unreachable: the chain extends as far as its fixed links allow, and that
    // best-effort pose is what the bake must preserve.
    let mut unreachable = base_document();
    place_target(&mut unreachable, Vec2::new(100.0, 100.0));
    let mut store = DocumentStore::new(unreachable).expect("valid store");
    store
        .apply(0, two_bone_constraint(true, 1.0))
        .expect("constraint accepted");
    let before = store.document().clone();
    let before_points = chain_points(&before, &sample_at(&before, 0.4));
    // The solve really is outside the annulus: the tip bone end misses the
    // target by a wide margin.
    let target = origin(node_sample(&sample_at(&before, 0.4), "ik_target").world);
    assert!((before_points[3].x - target.x).hypot(before_points[3].y - target.y) > 1.0);

    assert_eq!(store.apply(1, ik_to_fk(0.4)).unwrap(), 2);
    let after = store.document().clone();
    let after_points = chain_points(&after, &sample_at(&after, 0.4));
    let measured = max_joint_delta(&before_points, &after_points);
    eprintln!("ik_to_fk unreachable: measured world joint error {measured:e} rig units");
    assert!(
        measured <= MEASURED_TOLERANCE,
        "unreachable moved by {measured}"
    );

    // Degenerate: a non-uniform root scale makes the analytic two-link solve
    // ineligible, so the solver leaves the chain unchanged and the bake still
    // preserves the frame exactly with finite values.
    let mut degenerate = base_document();
    place_target(&mut degenerate, Vec2::new(2.2, 0.9));
    node_mut(&mut degenerate, "body").local.scale = Vec2::new(1.0, 2.0);
    let mut store = DocumentStore::new(degenerate).expect("valid store");
    store
        .apply(0, two_bone_constraint(true, 1.0))
        .expect("constraint accepted");
    let before = store.document().clone();
    let before_points = chain_points(&before, &sample_at(&before, 0.4));

    assert_eq!(store.apply(1, ik_to_fk(0.4)).unwrap(), 2);
    let after = store.document().clone();
    let after_points = chain_points(&after, &sample_at(&after, 0.4));
    let measured = max_joint_delta(&before_points, &after_points);
    eprintln!("ik_to_fk degenerate: measured world joint error {measured:e} rig units");
    assert!(
        measured <= MEASURED_TOLERANCE,
        "degenerate moved by {measured}"
    );
    for node in &sample_at(&after, 0.4).nodes {
        for value in [
            node.local.translation.x,
            node.local.translation.y,
            node.local.rotation_rad,
            node.world.m11,
            node.world.m12,
            node.world.m21,
            node.world.m22,
            node.world.tx,
            node.world.ty,
        ] {
            assert!(value.is_finite(), "non-finite value {value}");
        }
    }
}

#[test]
fn ik_to_fk_rejects_bad_input_without_touching_the_document() {
    let mut store = DocumentStore::new(base_document()).expect("valid store");
    store
        .apply(0, two_bone_constraint(true, 1.0))
        .expect("constraint accepted");
    let original = store.document().to_json().expect("serializes");
    let revision = store.revision();

    // Unknown constraint.
    let error = store
        .apply(
            revision,
            Command::SwitchTwoBoneIkToFk {
                clip: ClipId::from(CLIP),
                constraint: ConstraintId::from("missing"),
                time_s: 0.4,
            },
        )
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::UnknownId);
    assert_eq!(store.revision(), revision);
    assert_eq!(store.document().to_json().unwrap(), original);

    // A different v2 kind is rejected instead of being misread.
    let mut look_at = base_document();
    look_at.constraints.clear();
    let mut store = DocumentStore::new(look_at).expect("valid store");
    store
        .apply(
            0,
            Command::AddConstraint {
                id: ConstraintId::from(CONSTRAINT),
                name: String::new(),
                enabled: true,
                blend: 1.0,
                kind: ConstraintKind::LookAt {
                    node: NodeId::from("body"),
                    target: Vec2::new(1.0, 1.0),
                    offset_rad: 0.0,
                    max_angle_rad: None,
                },
            },
        )
        .expect("look_at accepted");
    let error = store.apply(1, ik_to_fk(0.4)).unwrap_err();
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(error.message.contains("two_bone_ik"));

    // The switch time must sample itself; a looping clip excludes its end.
    let mut store = DocumentStore::new(base_document()).expect("valid store");
    store.apply(0, two_bone_constraint(true, 1.0)).unwrap();
    for time_s in [-0.1, 1.0, 1.5, f64::NAN] {
        let error = store.apply(1, ik_to_fk(time_s)).unwrap_err();
        assert_eq!(error.code, ErrorCode::InvalidArgument, "time {time_s}");
        assert_eq!(store.revision(), 1);
    }

    // A disabled entry has no pose to bake.
    let mut store = DocumentStore::new(base_document()).expect("valid store");
    store.apply(0, two_bone_constraint(false, 1.0)).unwrap();
    let error = store.apply(1, ik_to_fk(0.4)).unwrap_err();
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(error.message.contains("disabled"));
    assert_eq!(store.revision(), 1);

    // An entry keyed to zero at the frame has no pose to bake either.
    let mut store = DocumentStore::new(base_document()).expect("valid store");
    store.apply(0, two_bone_constraint(true, 1.0)).unwrap();
    store
        .apply(1, set_influence(0.0, 0.0, Interpolation::Stepped))
        .unwrap();
    let error = store.apply(2, ik_to_fk(0.4)).unwrap_err();
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(error.message.contains("no influence"));
    assert_eq!(store.revision(), 2);

    // An influence curve still easing into the frame cannot switch without
    // changing earlier samples, so it is rejected rather than rewritten.
    let mut store = DocumentStore::new(base_document()).expect("valid store");
    store.apply(0, two_bone_constraint(true, 1.0)).unwrap();
    store
        .apply(1, set_influence(0.0, 1.0, Interpolation::Linear))
        .unwrap();
    store
        .apply(2, set_influence(1.0, 0.0, Interpolation::Linear))
        .unwrap();
    let before = store.document().to_json().unwrap();
    let error = store.apply(3, ik_to_fk(0.4)).unwrap_err();
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(error.message.contains("easing"), "{}", error.message);
    assert_eq!(store.revision(), 3);
    assert_eq!(store.document().to_json().unwrap(), before);
}

#[test]
fn fk_to_ik_matches_the_fk_pose_under_a_transformed_parent() {
    for (time_s, target, label) in [
        (0.0, Vec2::new(2.85, 1.75), "straight"),
        (0.4, Vec2::new(1.6, 0.7), "bent"),
    ] {
        let mut document = base_document();
        place_target(&mut document, target);
        // The switch keys the target node in this clip, so the clip must not
        // mask it out of its own transform overlay.
        document.clips[0].mask = None;
        let root = node_mut(&mut document, "root");
        root.local.rotation_rad = 0.4;
        root.local.scale = Vec2::new(1.2, 1.2);
        root.local.translation = Vec2::new(-0.3, 0.15);

        let mut store = DocumentStore::new(document).expect("valid store");
        store
            .apply(0, two_bone_constraint(true, 1.0))
            .expect("constraint accepted");
        store
            .apply(1, set_influence(0.0, 0.0, Interpolation::Stepped))
            .expect("inert influence accepted");
        let before = store.document().clone();
        let before_points = chain_points(&before, &sample_at(&before, time_s));
        // Confirm the entry really is inert there: switching is meaningful.
        assert_eq!(
            constraint_influence_at(
                &before,
                Some(&ClipId::from(CLIP)),
                time_s,
                &ConstraintId::from(CONSTRAINT)
            ),
            Some(0.0)
        );

        assert_eq!(store.apply(2, fk_to_ik(time_s)).unwrap(), 3);
        let after = store.document().clone();
        let after_points = chain_points(&after, &sample_at(&after, time_s));
        let measured = max_joint_delta(&before_points, &after_points);
        eprintln!("fk_to_ik {label} with transformed parent: measured world joint error {measured:e} rig units");
        assert!(
            measured <= MEASURED_TOLERANCE,
            "{label} moved by {measured}"
        );
        assert_eq!(
            constraint_influence_at(
                &after,
                Some(&ClipId::from(CLIP)),
                time_s,
                &ConstraintId::from(CONSTRAINT)
            ),
            Some(1.0),
            "{label}: IK is enabled at the switch frame"
        );

        // The target node now owns a translation key at the switch frame that
        // reproduces the FK tip bone end.
        let clip = after
            .clips
            .iter()
            .find(|clip| clip.id.as_str() == CLIP)
            .expect("clip exists");
        let track = clip
            .transform_tracks
            .iter()
            .find(|track| track.node.as_str() == "ik_target")
            .expect("target track exists");
        assert!(track.translation.iter().any(|key| key.time_s == time_s));
        let target_world = origin(node_sample(&sample_at(&after, time_s), "ik_target").world);
        assert!(
            (target_world.x - before_points[3].x).hypot(target_world.y - before_points[3].y)
                <= MEASURED_TOLERANCE,
            "{label}: target world origin sits on the FK tip bone end"
        );
        // Frames before the switch are untouched (the entry stays inert).
        if time_s > 0.0 {
            let earlier = chain_points(&before, &sample_at(&before, time_s / 2.0));
            let earlier_after = chain_points(&after, &sample_at(&after, time_s / 2.0));
            assert!(max_joint_delta(&earlier, &earlier_after) <= MEASURED_TOLERANCE);
        }
    }
}

#[test]
fn fk_to_ik_rejects_active_or_conflicting_state() {
    // The clip mask must let the target key apply.
    let mut store = DocumentStore::new(base_document()).expect("valid store");
    store.apply(0, two_bone_constraint(true, 1.0)).unwrap();
    store
        .apply(1, set_influence(0.0, 0.0, Interpolation::Stepped))
        .unwrap();
    let error = store.apply(2, fk_to_ik(0.4)).unwrap_err();
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(error.message.contains("mask"), "{}", error.message);
    assert_eq!(store.revision(), 2);

    // Already IK-driven at the frame: there is no FK state to switch from.
    let mut active = base_document();
    active.clips[0].mask = None;
    let mut store = DocumentStore::new(active).expect("valid store");
    store.apply(0, two_bone_constraint(true, 1.0)).unwrap();
    let error = store.apply(1, fk_to_ik(0.4)).unwrap_err();
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(error.message.contains("already has influence"));
    assert_eq!(store.revision(), 1);

    // A zero blend could not hold the FK pose after the switch.
    let mut zero_blend = base_document();
    zero_blend.clips[0].mask = None;
    let mut store = DocumentStore::new(zero_blend).expect("valid store");
    store.apply(0, two_bone_constraint(true, 0.0)).unwrap();
    let error = store.apply(1, fk_to_ik(0.4)).unwrap_err();
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(error.message.contains("blend"));
    assert_eq!(store.revision(), 1);

    // Authored target animation exactly at the switch frame is never
    // overwritten when it maps somewhere else.
    let mut conflicting = base_document();
    conflicting.clips[0].mask = None;
    let mut store = DocumentStore::new(conflicting).expect("valid store");
    store.apply(0, two_bone_constraint(true, 1.0)).unwrap();
    store
        .apply(1, set_influence(0.0, 0.0, Interpolation::Stepped))
        .unwrap();
    store
        .apply(
            2,
            Command::SetKeyframe {
                clip: ClipId::from(CLIP),
                node: NodeId::from("ik_target"),
                channel: avengine_animator_document::TransformChannel::Translation,
                time_s: 0.4,
                value: avengine_animator_document::KeyValue::Vec2(Vec2::new(9.0, 9.0)),
                interpolation: Interpolation::Linear,
            },
        )
        .expect("target key accepted");
    let before = store.document().to_json().unwrap();
    let error = store.apply(3, fk_to_ik(0.4)).unwrap_err();
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(error.message.contains("overwrite"));
    assert_eq!(store.revision(), 3);
    assert_eq!(store.document().to_json().unwrap(), before);
}

#[test]
fn switches_are_deterministic_single_revisions_and_undoable() {
    let build = || {
        let mut document = base_document();
        place_target(&mut document, Vec2::new(1.6, 0.7));
        document.clips[0].mask = None;
        let mut store = DocumentStore::new(document).expect("valid store");
        store.apply(0, two_bone_constraint(true, 1.0)).unwrap();
        store
    };
    let mut first = build();
    let mut second = build();
    assert_eq!(first.apply(1, ik_to_fk(0.4)).unwrap(), 2);
    assert_eq!(second.apply(1, ik_to_fk(0.4)).unwrap(), 2);
    assert_eq!(
        first.document().to_json().unwrap(),
        second.document().to_json().unwrap(),
        "the same switch is deterministic"
    );

    // One undoable revision restores the pre-switch document byte for byte.
    let before_switch = build().document().to_json().unwrap();
    first.undo(2).expect("undo accepted");
    assert_eq!(first.document().to_json().unwrap(), before_switch);

    // Round trip: FK animation survives an IK->FK switch followed by an FK->IK
    // switch at the same frame.
    let mut store = build();
    store.apply(1, ik_to_fk(0.4)).unwrap();
    let baked = store.document().clone();
    let baked_points = chain_points(&baked, &sample_at(&baked, 0.4));
    store.apply(2, fk_to_ik(0.4)).unwrap();
    let round_trip = store.document().clone();
    let round_trip_points = chain_points(&round_trip, &sample_at(&round_trip, 0.4));
    let measured = max_joint_delta(&baked_points, &round_trip_points);
    eprintln!("round trip: measured world joint error {measured:e} rig units");
    assert!(
        measured <= MEASURED_TOLERANCE,
        "round trip moved by {measured}"
    );

    // Wire shape is stable and required fields have no defaults.
    let payload: Command = serde_json::from_value(serde_json::json!({
        "type": "switch_two_bone_ik_to_fk",
        "clip": CLIP,
        "constraint": CONSTRAINT,
        "time_s": 0.4,
    }))
    .expect("wire example deserializes");
    assert_eq!(payload, ik_to_fk(0.4));
    assert_eq!(
        serde_json::to_value(&payload).unwrap(),
        serde_json::json!({
            "type": "switch_two_bone_ik_to_fk",
            "clip": CLIP,
            "constraint": CONSTRAINT,
            "time_s": 0.4,
        })
    );
}

fn bounded_constraint(
    enabled: bool,
    blend: f64,
    stretch_limit: Option<f64>,
    squash_limit: Option<f64>,
) -> Command {
    Command::AddConstraint {
        id: ConstraintId::from(CONSTRAINT),
        name: CONSTRAINT.to_owned(),
        enabled,
        blend,
        kind: ConstraintKind::TwoBoneIk {
            root: NodeId::from("body"),
            mid: NodeId::from("arm"),
            tip: NodeId::from("forearm"),
            target: NodeId::from("ik_target"),
            pole: None,
            stretch_limit,
            squash_limit,
        },
    }
}

/// A target on the sampled chain direction at `factor` times the rest reach,
/// so the bounded solve asks for exactly that uniform chain scale.
fn scaled_target(document: &AnimDocument, time_s: f64, factor: f64) -> Vec2 {
    let sample = sample_at(document, time_s);
    let points = chain_points(document, &sample);
    let root = points[0];
    let tip_end = points[3];
    let reach = (tip_end.x - root.x).hypot(tip_end.y - root.y);
    Vec2::new(
        root.x + (tip_end.x - root.x) / reach * reach * factor,
        root.y + (tip_end.y - root.y) / reach * reach * factor,
    )
}

#[test]
fn ik_to_fk_bakes_bounded_stretch_and_leaves_neighbouring_frames_alone() {
    let mut document = base_document();
    // Ask for 20% more than the rest reach; the 0.5 stretch limit allows it, so
    // the solve is exact at chain scale 1.2.
    let target = scaled_target(&document, 0.4, 1.2);
    place_target(&mut document, target);
    let mut store = DocumentStore::new(document).expect("valid store");
    store
        .apply(0, bounded_constraint(true, 1.0, Some(0.5), Some(0.0)))
        .expect("bounded constraint accepted");

    let before = store.document().clone();
    let before_sample = sample_at(&before, 0.4);
    let before_points = chain_points(&before, &before_sample);
    let target_point = origin(node_sample(&before_sample, "ik_target").world);
    let stretch = (before_points[3].x - target_point.x).hypot(before_points[3].y - target_point.y);
    assert!(
        stretch <= MEASURED_TOLERANCE,
        "the bounded solve reaches the stretched target, missing by {stretch:e}"
    );
    let baked_scale = node_sample(&before_sample, "body").local.scale;
    eprintln!("sampled body scale at the stretch frame {baked_scale:?}");
    assert!(
        baked_scale.x > 1.0 && baked_scale.x <= 1.5 + 1e-9,
        "the stretch limit bounds the baked chain scale, got {baked_scale:?}"
    );
    assert!((baked_scale.x - baked_scale.y).abs() <= 1e-12, "stretch is uniform");
    // Neighbouring frames before the switch, measured for comparison.
    let earlier = chain_points(&before, &sample_at(&before, 0.2));
    let later_ik = chain_points(&before, &sample_at(&before, 0.6));

    assert_eq!(store.apply(1, ik_to_fk(0.4)).unwrap(), 2);
    let after = store.document().clone();
    let after_sample = sample_at(&after, 0.4);
    let measured = max_joint_delta(&before_points, &chain_points(&after, &after_sample));
    eprintln!("bounded stretch bake: measured world joint error {measured:e} rig units");
    assert!(measured <= MEASURED_TOLERANCE, "stretch bake moved by {measured}");
    // The sampled scale at the switch frame is baked, not dropped.
    let after_scale = node_sample(&after_sample, "body").local.scale;
    assert!(
        (after_scale.x - baked_scale.x).abs() <= 1e-12
            && (after_scale.y - baked_scale.y).abs() <= 1e-12,
        "the sampled stretch is baked at the switch frame"
    );

    // Frames strictly before the switch keep their samples exactly.
    let earlier_after = chain_points(&after, &sample_at(&after, 0.2));
    let earlier_delta = max_joint_delta(&earlier, &earlier_after);
    assert!(
        earlier_delta <= MEASURED_TOLERANCE,
        "an earlier frame moved by {earlier_delta}"
    );
    // Only the switch frame gained keys; no neighbouring frame was authored.
    let clip = after.clips.iter().find(|clip| clip.id.as_str() == CLIP).unwrap();
    for node in ["body", "arm"] {
        let track = clip
            .transform_tracks
            .iter()
            .find(|track| track.node.as_str() == node)
            .unwrap();
        assert!(track.translation.iter().any(|key| key.time_s == 0.4));
        assert!(track.rotation.iter().any(|key| key.time_s == 0.4));
        assert!(track.scale.iter().any(|key| key.time_s == 0.4));
    }
    assert!(later_ik[0].x.is_finite());
}

#[test]
fn bounded_squash_round_trips_and_preserves_sampled_scale() {
    let mut document = base_document();
    // Well inside the minimum reach, so the bounded solve squashes the chain
    // rather than folding it at the rest links.
    let target = scaled_target(&document, 0.4, 0.3);
    place_target(&mut document, target);
    // The FK-to-IK leg keys the target, so clear the fixture clip mask.
    document.clips[0].mask = None;
    let mut store = DocumentStore::new(document).expect("valid store");
    store
        .apply(0, bounded_constraint(true, 1.0, Some(0.0), Some(0.9)))
        .expect("bounded constraint accepted");
    let before = store.document().clone();
    let before_sample = sample_at(&before, 0.4);
    let before_points = chain_points(&before, &before_sample);
    let squashed = node_sample(&before_sample, "body").local.scale;
    eprintln!("sampled body scale at the squash frame {squashed:?}");
    assert!(
        squashed.x >= 0.1 - 1e-9 && squashed.x < 1.0,
        "the squash limit bounds the baked chain scale, got {squashed:?}"
    );

    assert_eq!(store.apply(1, ik_to_fk(0.4)).unwrap(), 2);
    let baked = store.document().clone();
    let baked_points = chain_points(&baked, &sample_at(&baked, 0.4));
    let measured = max_joint_delta(&before_points, &baked_points);
    eprintln!("bounded squash bake: measured world joint error {measured:e} rig units");
    assert!(measured <= MEASURED_TOLERANCE, "squash bake moved by {measured}");

    // An FK state with a bounded entry can be switched back to IK and keeps the
    // squashed sampled scale at the switch frame.
    assert_eq!(store.apply(2, fk_to_ik(0.4)).unwrap(), 3);
    let round_trip = store.document().clone();
    let round_trip_sample = sample_at(&round_trip, 0.4);
    let round_trip_points = chain_points(&round_trip, &round_trip_sample);
    let round_trip_delta = max_joint_delta(&baked_points, &round_trip_points);
    assert!(
        round_trip_delta <= MEASURED_TOLERANCE,
        "bounded round trip moved by {round_trip_delta}"
    );
    let restored = node_sample(&round_trip_sample, "body").local.scale;
    assert!(
        (restored.x - squashed.x).abs() <= 2e-9 && (restored.y - squashed.y).abs() <= 2e-9,
        "the squashed sampled scale survives the round trip, got {restored:?} from {squashed:?}"
    );
}

/// Distance between two chain points.
fn point_delta(left: Vec2, right: Vec2) -> f64 {
    (right.x - left.x).hypot(right.y - left.y)
}

#[test]
fn neighbouring_frames_keep_their_own_mode_beyond_the_authored_keys() {
    // The clip keys `arm` rotation only at 0.0 and 1.0, so 0.1..0.9 are frames
    // the switch never authors. Each direction is measured on both sides of the
    // switch frame, at key locations and between them.
    const SWITCH_S: f64 = 0.4;
    let between = [0.1, 0.2, 0.3, 0.35];

    // IK -> FK: frames before the switch keep the IK solve, frames after it
    // follow the baked pose interpolated toward the next authored key.
    let mut document = base_document();
    place_target(&mut document, Vec2::new(1.6, 0.7));
    let mut store = DocumentStore::new(document).expect("valid store");
    store
        .apply(0, two_bone_constraint(true, 1.0))
        .expect("constraint accepted");
    let before = store.document().clone();
    let earlier_before: Vec<f64> = between
        .iter()
        .map(|time_s| point_delta(
            chain_points(&before, &sample_at(&before, *time_s))[3],
            chain_points(&before, &sample_at(&before, SWITCH_S))[3],
        ))
        .collect();
    let later_ik: Vec<[Vec2; 4]> = [0.6, 0.9]
        .iter()
        .map(|time_s| chain_points(&before, &sample_at(&before, *time_s)))
        .collect();
    let switch_before = chain_points(&before, &sample_at(&before, SWITCH_S));

    assert_eq!(store.apply(1, ik_to_fk(SWITCH_S)).unwrap(), 2);
    let after = store.document().clone();

    // Every sample strictly before the switch is bit-identical.
    for (time_s, reached) in between.iter().zip(earlier_before.iter()) {
        let after_points = chain_points(&after, &sample_at(&after, *time_s));
        let before_points = chain_points(&before, &sample_at(&before, *time_s));
        let moved = max_joint_delta(&before_points, &after_points);
        assert!(
            moved <= MEASURED_TOLERANCE,
            "IK -> FK changed the sample at {time_s} ({reached} rig units before the switch frame) by {moved}"
        );
    }
    // The switched frame is preserved and the pose is continuous across it.
    let switch_after = chain_points(&after, &sample_at(&after, SWITCH_S));
    assert!(max_joint_delta(&switch_before, &switch_after) <= MEASURED_TOLERANCE);
    let just_after = chain_points(&after, &sample_at(&after, SWITCH_S + 1e-6));
    let continuity = max_joint_delta(&switch_after, &just_after);
    eprintln!("ik_to_fk continuity 1e-6 s past the switch frame: {continuity:e} rig units");
    assert!(
        continuity <= 1e-5,
        "IK -> FK jumps by {continuity} rig units immediately after the switch"
    );
    // Frames after the switch do follow FK, so they leave the IK solve and are
    // bounded by the next authored key rather than by the target.
    let mut expected_divergence: Vec<f64> = Vec::new();
    for (time_s, ik_points) in [0.6, 0.9].iter().zip(later_ik.iter()) {
        let fk_points = chain_points(&after, &sample_at(&after, *time_s));
        let moved = max_joint_delta(ik_points, &fk_points);
        eprintln!("ik_to_fk at {time_s}: FK differs from IK by {moved:e} rig units");
        assert!(
            moved > 1e-6 && moved.is_finite(),
            "IK -> FK left the frame at {time_s} on the IK solve ({moved})"
        );
        expected_divergence.push(moved);
    }
    assert!(
        expected_divergence[1] > expected_divergence[0],
        "the FK/IK gap grows toward the next authored key: {expected_divergence:?}"
    );

    // FK -> IK: frames before the switch stay on the FK pose, frames after it
    // are pulled onto the pinned target while the clip keeps rotating the arm.
    let mut document = base_document();
    place_target(&mut document, Vec2::new(1.6, 0.7));
    document.clips[0].mask = None;
    let mut store = DocumentStore::new(document).expect("valid store");
    store
        .apply(0, two_bone_constraint(true, 1.0))
        .expect("constraint accepted");
    store
        .apply(1, set_influence(0.0, 0.0, Interpolation::Stepped))
        .expect("inert influence accepted");
    let before = store.document().clone();
    let switch_before = chain_points(&before, &sample_at(&before, SWITCH_S));
    let later_fk: Vec<[Vec2; 4]> = [0.6, 0.9]
        .iter()
        .map(|time_s| chain_points(&before, &sample_at(&before, *time_s)))
        .collect();
    // The switch keys the target node origin onto the FK tip bone end, so that
    // point is what the IK solve holds from the switch frame onwards.
    let target_point = switch_before[3];

    assert_eq!(store.apply(2, fk_to_ik(SWITCH_S)).unwrap(), 3);
    let after = store.document().clone();

    for time_s in between {
        let moved = max_joint_delta(
            &chain_points(&before, &sample_at(&before, time_s)),
            &chain_points(&after, &sample_at(&after, time_s)),
        );
        assert!(
            moved <= MEASURED_TOLERANCE,
            "FK -> IK changed the sample at {time_s} by {moved}"
        );
    }
    let switch_after = chain_points(&after, &sample_at(&after, SWITCH_S));
    assert!(max_joint_delta(&switch_before, &switch_after) <= MEASURED_TOLERANCE);
    let mut pinned = 0.0f64;
    for time_s in [0.6, 0.9] {
        let points = chain_points(&after, &sample_at(&after, time_s));
        let reach = point_delta(points[3], target_point);
        eprintln!("fk_to_ik at {time_s}: tip end is {reach:e} rig units from the pinned target");
        assert!(
            reach <= 1e-9,
            "the switched chain drifts {reach} rig units off the pinned target at {time_s}"
        );
        pinned = pinned.max(reach);
    }
    // The pinned pose is where the FK clip would not have gone: the authored
    // rotation keeps advancing, so the two modes genuinely diverge afterwards.
    for (time_s, fk_points) in [0.6, 0.9].iter().zip(later_fk.iter()) {
        let moved = max_joint_delta(fk_points, &chain_points(&after, &sample_at(&after, *time_s)));
        eprintln!("fk_to_ik at {time_s}: IK differs from FK by {moved:e} rig units");
        assert!(
            moved > 1e-6 && moved.is_finite(),
            "FK -> IK left the frame at {time_s} on the FK pose ({moved}); pinned at {pinned}"
        );
    }
}

/// Build one store for the switch-through-bend case with a chosen target and
/// pole, with the constraint already added and the clip mask open.
fn switch_store(target: Vec2, pole: Option<Vec2>) -> DocumentStore {
    let mut document = base_document();
    place_target(&mut document, target);
    // The FK -> IK direction keys the target node in this clip.
    document.clips[0].mask = None;
    let mut store = DocumentStore::new(document).expect("valid store");
    store
        .apply(
            0,
            Command::AddConstraint {
                id: ConstraintId::from(CONSTRAINT),
                name: CONSTRAINT.to_owned(),
                enabled: true,
                blend: 1.0,
                kind: ConstraintKind::TwoBoneIk {
                    root: NodeId::from("body"),
                    mid: NodeId::from("arm"),
                    tip: NodeId::from("forearm"),
                    target: NodeId::from("ik_target"),
                    pole,
                    stretch_limit: None,
                    squash_limit: None,
                },
            },
        )
        .expect("constraint accepted");
    store
}

/// Build one store for the switch-through-bend case with a chosen target and
/// pole, then run IK -> FK at 0.4 and report the FK -> IK result.
fn switch_round_trip(
    target: Vec2,
    pole: Option<Vec2>,
) -> (Result<u64, CommandError>, Result<u64, CommandError>, [Vec2; 4]) {
    let mut store = switch_store(target, pole);
    let solved = store.document().clone();
    let before = chain_points(&solved, &sample_at(&solved, 0.4));
    let bake = store.apply(1, ik_to_fk(0.4));
    let restore = store.apply(2, fk_to_ik(0.4));
    (bake, restore, before)
}

#[test]
fn a_pole_on_the_other_side_of_a_bent_fk_pose_is_still_refused() {
    // The extension stabilisation must not turn into a blanket acceptance. A
    // bent FK pose whose pole asks for the other elbow branch cannot keep its
    // joints, so FK -> IK still reports the measured move instead of quietly
    // swapping sides or keeping the FK bend under a contradicting pole.
    let mut document = base_document();
    place_target(&mut document, Vec2::new(1.6, 0.7));
    document.clips[0].mask = None;
    let mut store = DocumentStore::new(document).expect("valid store");
    let fk = store.document().clone();
    let points = chain_points(&fk, &sample_at(&fk, 0.4));
    let side = elbow_side(&points);
    assert!(side != 0.0, "the fixture FK elbow is not on the root-tip line");
    // A pole far off the line, on the side the FK elbow does not hold.
    let delta = Vec2::new(points[3].x - points[0].x, points[3].y - points[0].y);
    let normal = Vec2::new(-delta.y, delta.x);
    let pole_side = if side > 0.0 { -10.0 } else { 10.0 };
    let pole = Vec2::new(
        points[3].x + normal.x * pole_side,
        points[3].y + normal.y * pole_side,
    );
    store
        .apply(
            0,
            Command::AddConstraint {
                id: ConstraintId::from(CONSTRAINT),
                name: CONSTRAINT.to_owned(),
                enabled: true,
                blend: 1.0,
                kind: ConstraintKind::TwoBoneIk {
                    root: NodeId::from("body"),
                    mid: NodeId::from("arm"),
                    tip: NodeId::from("forearm"),
                    target: NodeId::from("ik_target"),
                    pole: Some(pole),
                    stretch_limit: None,
                    squash_limit: None,
                },
            },
        )
        .expect("constraint accepted");
    store
        .apply(1, set_influence(0.0, 0.0, Interpolation::Stepped))
        .expect("inert influence accepted");
    let revision = store.revision();
    let error = store.apply(2, fk_to_ik(0.4)).expect_err("the switch is refused");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(
        error.message.contains("mid origin") && error.message.contains("tolerance"),
        "the refusal names the moved joint and the tolerance, got {}",
        error.message
    );
    assert_eq!(store.revision(), revision, "a refusal spends no revision");
}

#[test]
fn on_line_pole_round_trips_through_both_switches() {
    // The fixture chain reaches 2.890569... rig units from the body origin.
    let reach = Vec2::new(0.75, 0.25).x.hypot(0.25) + 1.2 + 0.9;
    // A pole exactly on the root-to-target line is the degenerate case the
    // tolerant bend selection handles: the solve keeps the side it already had
    // instead of flipping, so a switch has a stable pose to bake and restore.
    let (bake, restore, before) = switch_round_trip(
        Vec2::new(0.99 * reach, 1.5),
        Some(Vec2::new(0.495 * reach, 1.5)),
    );
    assert_eq!(bake.expect("the on-line folded bake is accepted"), 2);
    assert_eq!(restore.expect("the on-line folded restore is accepted"), 3);
    eprintln!("on-line pole round trip through both switches: accepted");
    assert_eq!(before[0].y, 1.5);
}

#[test]
fn full_extension_round_trips_through_both_switches() {
    // An out-of-reach target bakes the chain into its fully extended straight
    // pose; the return switch then pins the target exactly onto that tip end.
    // That pose is the singular triangle of the analytic solve, where rounding
    // in the reach comparison used to hand `acos` a clamped cosine and sweep
    // the elbow by 2.6e-8 rig units. The reach comparison now absorbs that
    // rounding as extension, so both directions are accepted and the switch
    // frame keeps its exact joints.
    let reach = Vec2::new(0.75, 0.25).x.hypot(0.25) + 1.2 + 0.9;
    for (label, pole) in [
        ("on-line pole", Some(Vec2::new(0.5 * reach, 1.5))),
        ("off-line pole", Some(Vec2::new(0.4 * reach, 3.0))),
        ("no pole", None),
    ] {
        let mut store = switch_store(Vec2::new(reach + 0.05, 1.5), pole);
        let before = store.document().clone();
        let switch_before = chain_points(&before, &sample_at(&before, 0.4));
        // The pose is exactly extended: the elbow sits on the root-tip line.
        assert!(
            elbow_side(&switch_before).abs() <= MEASURED_TOLERANCE,
            "{label}: the baked pose is not straight"
        );

        assert_eq!(
            store.apply(1, ik_to_fk(0.4)).expect("the bake is accepted"),
            2,
            "{label}"
        );
        let baked = store.document().clone();
        let baked_points = chain_points(&baked, &sample_at(&baked, 0.4));
        let baked_delta = max_joint_delta(&switch_before, &baked_points);
        assert!(
            baked_delta <= MEASURED_TOLERANCE,
            "{label}: the bake moved the switch frame by {baked_delta} rig units"
        );
        assert_before_switch_unchanged(&before, &baked, label, MEASURED_TOLERANCE);

        assert_eq!(
            store
                .apply(2, fk_to_ik(0.4))
                .expect("the exact-extension return switch is accepted"),
            3,
            "{label}"
        );
        let restored = store.document().clone();
        let restored_points = chain_points(&restored, &sample_at(&restored, 0.4));
        let round_trip_delta = max_joint_delta(&baked_points, &restored_points);
        eprintln!("{label}: exact-extension round trip error {round_trip_delta:e} rig units");
        assert!(
            round_trip_delta <= MEASURED_TOLERANCE,
            "{label}: the return switch moved the switch frame by {round_trip_delta} rig units"
        );
        assert_before_switch_unchanged(&before, &restored, label, MEASURED_TOLERANCE);
    }
}

#[test]
fn near_extension_round_trips_without_nudging_the_elbow() {
    // Just inside the reach the analytic triangle is nearly singular: `gamma`
    // is tiny but nonzero, so the elbow sits off the root-to-target line and
    // the return switch has a real bent pose to reproduce. It must not be
    // straightened or refused, and it stays inside the command's joint
    // tolerance even where the solve amplifies a one-ulp target difference.
    let reach = Vec2::new(0.75, 0.25).x.hypot(0.25) + 1.2 + 0.9;
    for (label, offset) in [
        ("1e-6 inside the reach", -1e-6),
        ("1e-9 inside the reach", -1e-9),
        ("1e-6 outside the reach", 1e-6),
    ] {
        let mut store = switch_store(Vec2::new(reach + offset, 1.5), None);
        let before = store.document().clone();
        let switch_before = chain_points(&before, &sample_at(&before, 0.4));
        if offset < 0.0 {
            assert!(
                elbow_side(&switch_before) != 0.0,
                "{label}: the near-extension pose must be bent, not exactly straight"
            );
        }

        assert_eq!(
            store.apply(1, ik_to_fk(0.4)).expect("the bake is accepted"),
            2,
            "{label}"
        );
        let baked = store.document().clone();
        let baked_points = chain_points(&baked, &sample_at(&baked, 0.4));
        assert!(
            max_joint_delta(&switch_before, &baked_points) <= MEASURED_TOLERANCE,
            "{label}: the bake moved the switch frame"
        );
        assert_before_switch_unchanged(&before, &baked, label, NEAR_SINGULAR_TOLERANCE);

        assert_eq!(
            store
                .apply(2, fk_to_ik(0.4))
                .expect("the near-extension return switch is accepted"),
            3,
            "{label}"
        );
        let restored = store.document().clone();
        let restored_points = chain_points(&restored, &sample_at(&restored, 0.4));
        let round_trip_delta = max_joint_delta(&baked_points, &restored_points);
        eprintln!("{label}: near-extension round trip error {round_trip_delta:e} rig units");
        assert!(
            round_trip_delta <= NEAR_SINGULAR_TOLERANCE,
            "{label}: the return switch moved the switch frame by {round_trip_delta} rig units"
        );
        // The tip end the FK -> IK target was pinned onto is still met exactly.
        let restored_sample = sample_at(&restored, 0.4);
        let target_origin = origin(node_sample(&restored_sample, "ik_target").world);
        let tip_gap = point_delta(restored_points[3], target_origin);
        assert!(
            tip_gap <= NEAR_SINGULAR_TOLERANCE,
            "{label}: the restored tip end is {tip_gap} rig units off the pinned target"
        );
        assert_before_switch_unchanged(&before, &restored, label, NEAR_SINGULAR_TOLERANCE);
    }
}

#[test]
fn switched_chain_keeps_filtered_inheritance_and_a_driven_transform() {
    // The merged branches must compose: the body drops rotation and scale
    // inheritance from a transformed root, and a schema v3 driver rewrites the
    // forearm's local translation from the arm rotation. Both affect the pose
    // the switch bakes, so a switch that sampled the unfiltered frame or the
    // undriven local would fail its own joint verification.
    let mut document = base_document();
    place_target(&mut document, Vec2::new(1.6, 0.7));
    {
        let root = node_mut(&mut document, "root");
        root.local.translation = Vec2::new(0.2, -0.1);
        root.local.rotation_rad = 0.35;
        root.local.scale = Vec2::new(1.3, 1.3);
    }
    {
        let body = node_mut(&mut document, "body");
        body.inherit_rotation = false;
        body.inherit_scale = false;
    }
    document.clips[0].mask = None;
    let mut store = DocumentStore::new(document).expect("valid store");
    store
        .apply(
            0,
            Command::AddConstraint {
                id: ConstraintId::from("arm_drive"),
                name: "Arm Drive".to_owned(),
                enabled: true,
                blend: 1.0,
                kind: ConstraintKind::ParameterDriver {
                    driver: NodeId::from("root"),
                    driver_channel: ParameterChannel::Rotation,
                    driver_from: 0.0,
                    driver_to: 1.0,
                    target: NodeId::from("forearm"),
                    target_channel: ParameterChannel::TranslationY,
                    target_from: 0.1,
                    target_to: 0.3,
                },
            },
        )
        .expect("driver accepted");
    store
        .apply(1, two_bone_constraint(true, 1.0))
        .expect("two-bone constraint accepted");

    let solved = store.document().clone();
    let solved_sample = sample_at(&solved, 0.4);
    // Translation is always inherited, so the filtered body origin ignores the
    // root rotation and scale while keeping its translation.
    let body_origin = origin(node_sample(&solved_sample, "body").world);
    let filtered_gap = point_delta(body_origin, Vec2::new(0.2, 1.4));
    assert!(
        filtered_gap <= MEASURED_TOLERANCE,
        "filtered body origin moved by {filtered_gap} rig units"
    );
    // The root rotation is 0.35 rad and is not baked by the switch, so the
    // driver maps it to y = 0.17 independently of the IK solve.
    let driven_y = local_translation_y(&solved_sample, "forearm");
    assert!(
        (driven_y - 0.17).abs() <= MEASURED_TOLERANCE,
        "the driver wrote y = {driven_y} instead of 0.17"
    );
    let before = chain_points(&solved, &solved_sample);
    let earlier = chain_points(&solved, &sample_at(&solved, 0.2));

    assert_eq!(store.apply(2, ik_to_fk(0.4)).expect("bake accepted"), 3);
    let baked = store.document().clone();
    let baked_sample = sample_at(&baked, 0.4);
    let baked_points = chain_points(&baked, &baked_sample);
    assert!(
        max_joint_delta(&before, &baked_points) <= NEAR_SINGULAR_TOLERANCE,
        "the bake moved the filtered and driven chain"
    );
    let baked_driven_y = local_translation_y(&baked_sample, "forearm");
    assert!(
        (baked_driven_y - driven_y).abs() <= MEASURED_TOLERANCE,
        "the bake lost the driven channel: {baked_driven_y} versus {driven_y}"
    );
    let earlier_after = chain_points(&baked, &sample_at(&baked, 0.2));
    assert!(
        max_joint_delta(&earlier, &earlier_after) <= NEAR_SINGULAR_TOLERANCE,
        "a frame before the switch moved"
    );

    assert_eq!(
        store.apply(3, fk_to_ik(0.4)).expect("return switch accepted"),
        4
    );
    let restored = store.document().clone();
    let restored_points = chain_points(&restored, &sample_at(&restored, 0.4));
    assert!(
        max_joint_delta(&baked_points, &restored_points) <= NEAR_SINGULAR_TOLERANCE,
        "the return switch moved the filtered and driven chain"
    );
}

#[test]
fn a_driver_that_rewrites_the_switch_target_is_refused_atomically() {
    // FK -> IK pins the target onto the FK tip end. When a driver owns the very
    // channel that pin writes, sampling rewrites the target and the analytic
    // solve can no longer reproduce the FK pose. That impossible match must be
    // reported and rolled back rather than committed with moved joints.
    let mut document = base_document();
    document.clips[0].mask = None;
    let mut store = DocumentStore::new(document).expect("valid store");
    store
        .apply(0, two_bone_constraint(true, 1.0))
        .expect("two-bone constraint accepted");
    store
        .apply(1, set_influence(0.4, 0.0, Interpolation::Stepped))
        .expect("inert influence accepted");
    store
        .apply(
            2,
            Command::AddConstraint {
                id: ConstraintId::from("target_drive"),
                name: "Target Drive".to_owned(),
                enabled: true,
                blend: 1.0,
                kind: ConstraintKind::ParameterDriver {
                    driver: NodeId::from("body"),
                    driver_channel: ParameterChannel::Rotation,
                    driver_from: 0.0,
                    driver_to: 1.0,
                    target: NodeId::from("ik_target"),
                    target_channel: ParameterChannel::TranslationY,
                    target_from: 0.5,
                    target_to: 0.5,
                },
            },
        )
        .expect("driver accepted");

    let revision = store.revision();
    let error = store
        .apply(3, fk_to_ik(0.4))
        .expect_err("the driven target cannot hold the pin");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(
        error.message.contains("tolerance"),
        "the refusal names the tolerance, got {}",
        error.message
    );
    assert_eq!(store.revision(), revision, "a refusal spends no revision");
    let clip = &store.document().clips[0];
    assert!(
        !clip
            .transform_tracks
            .iter()
            .find(|track| track.node.as_str() == "ik_target")
            .is_some_and(|track| track.translation.iter().any(|key| key.time_s == 0.4)),
        "the refused switch left a target key behind"
    );
}

fn local_translation_y(sample: &Sample, node: &str) -> f64 {
    node_sample(sample, node).local.translation.y
}

#[test]
fn a_driver_sourced_by_the_baked_chain_refuses_ik_to_fk_atomically() {
    // Baking the arm rotation feeds the driver, so the tip end would move. That
    // pose cannot be both an FK bake and a driven target; the switch reports the
    // measured move and rolls back every key and influence edit.
    let mut document = base_document();
    place_target(&mut document, Vec2::new(1.6, 0.7));
    document.clips[0].mask = None;
    let mut store = DocumentStore::new(document).expect("valid store");
    store
        .apply(0, two_bone_constraint(true, 1.0))
        .expect("two-bone constraint accepted");
    store
        .apply(
            1,
            Command::AddConstraint {
                id: ConstraintId::from("arm_drive"),
                name: "Arm Drive".to_owned(),
                enabled: true,
                blend: 1.0,
                kind: ConstraintKind::ParameterDriver {
                    driver: NodeId::from("arm"),
                    driver_channel: ParameterChannel::Rotation,
                    driver_from: 0.0,
                    driver_to: 1.0,
                    target: NodeId::from("forearm"),
                    target_channel: ParameterChannel::TranslationY,
                    target_from: 0.1,
                    target_to: 0.3,
                },
            },
        )
        .expect("driver accepted");

    let revision = store.revision();
    let error = store
        .apply(2, ik_to_fk(0.4))
        .expect_err("the driven chain cannot be baked without moving the tip");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(
        error.message.contains("tip origin") && error.message.contains("tolerance"),
        "the refusal names the moved joint and tolerance, got {}",
        error.message
    );
    assert_eq!(store.revision(), revision, "a refusal spends no revision");
    let clip = &store.document().clips[0];
    assert!(
        !clip
            .transform_tracks
            .iter()
            .any(|track| ["body", "arm"].contains(&track.node.as_str())
                && track.rotation.iter().any(|key| key.time_s == 0.4)),
        "the refused bake left a chain key behind"
    );
}
