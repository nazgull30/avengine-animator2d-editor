//! Focused tests for deterministic loop-seam repair: pose gaps and boundary
//! velocity jumps shrink, interior keys and sampled interior motion stay exact,
//! rotation wrapping preserves winding, smooth loops stay bit-exact, short
//! clips are safe no-ops, and repeated calls are byte-identical.

use avengine_animator_runtime::{
    LOOP_SEAM_TOLERANCE, MIN_LOOP_SEAM_KEYS, MotionDiagnosticsReport, MotionDiagnosticsRequest,
    MotionIssueKind, MotionIssueThresholds, SampleRequest, diagnose_motion, repair_clip_loop_seam,
    sample,
};
use avengine_animator_schema::{
    AnimDocument, Interpolation, NodeTransformTrack, ScalarKey, Vec2, Vec2Key,
};

const FIXTURE_RON: &str = include_str!("../../schema/tests/fixtures/rig_v1.ron");
const TAU: f64 = std::f64::consts::TAU;

fn base_document() -> AnimDocument {
    let mut doc = AnimDocument::from_ron(FIXTURE_RON).expect("fixture parses and validates");
    for constraint in &mut doc.constraints {
        constraint.enabled = false;
    }
    let clip = &mut doc.clips[0];
    clip.mask = None;
    clip.attachment_tracks.clear();
    clip.draw_order_tracks.clear();
    clip.events.clear();
    clip.transform_tracks.clear();
    doc.validate().expect("base document validates");
    doc
}

fn doc_with_tracks(looping: bool, tracks: Vec<NodeTransformTrack>) -> AnimDocument {
    let mut doc = base_document();
    doc.clips[0].looping = looping;
    doc.clips[0].duration_s = 1.0;
    doc.clips[0].transform_tracks = tracks;
    doc.validate().expect("modified document validates");
    doc
}

fn linear_vec2_key(time_s: f64, x: f64, y: f64) -> Vec2Key {
    Vec2Key {
        time_s,
        value: Vec2::new(x, y),
        interpolation: Interpolation::Linear,
    }
}

fn linear_scalar_key(time_s: f64, value: f64) -> ScalarKey {
    ScalarKey {
        time_s,
        value,
        interpolation: Interpolation::Linear,
    }
}

fn smooth_vec2_key(time_s: f64, x: f64, y: f64) -> Vec2Key {
    Vec2Key {
        time_s,
        value: Vec2::new(x, y),
        interpolation: Interpolation::CubicBezier {
            control1: Vec2::new(0.37, 0.0),
            control2: Vec2::new(0.63, 1.0),
        },
    }
}

fn translation_track(node: &str, keys: Vec<Vec2Key>) -> NodeTransformTrack {
    NodeTransformTrack {
        node: node.into(),
        translation: keys,
        rotation: vec![],
        scale: vec![],
        shear: Vec::new(),
    }
}

fn request(sample_count: u32) -> MotionDiagnosticsRequest {
    MotionDiagnosticsRequest {
        clip: "idle".into(),
        pose: None,
        skin: "default".into(),
        sample_count,
        contact_windows: vec![],
        joint_limits: vec![],
        stretch_tolerances: vec![],
        thresholds: MotionIssueThresholds {
            loop_gap_units: Some(LOOP_SEAM_TOLERANCE),
            loop_velocity_units_per_s: Some(LOOP_SEAM_TOLERANCE),
            ..MotionIssueThresholds::default()
        },
    }
}

fn body_local_translation(doc: &AnimDocument, time_s: f64) -> Vec2 {
    let sampled = sample(
        doc,
        &SampleRequest {
            clip: Some("idle".into()),
            pose: None,
            skin: "default".into(),
            time_s,
        },
    )
    .expect("sample succeeds");
    sampled
        .nodes
        .iter()
        .find(|node| node.id.as_str() == "body")
        .expect("body exists")
        .local
        .translation
}

fn node_diagnostic<'a>(
    report: &'a MotionDiagnosticsReport,
    node: &str,
) -> &'a avengine_animator_runtime::NodeMotionDiagnostic {
    report
        .nodes
        .iter()
        .find(|item| item.node.as_str() == node)
        .expect("node diagnostic exists")
}

fn issue_value(report: &MotionDiagnosticsReport, kind: MotionIssueKind, node: &str) -> Option<f64> {
    report
        .issues
        .iter()
        .find(|issue| issue.kind == kind && issue.node.as_str() == node)
        .map(|issue| issue.value)
}

fn vec2_bits(key: &Vec2Key) -> (u64, u64, u64) {
    (
        key.time_s.to_bits(),
        key.value.x.to_bits(),
        key.value.y.to_bits(),
    )
}

#[test]
fn repair_closes_translation_seam_pose_and_velocity_without_moving_middle_keys() {
    let times = [0.0, 0.25, 0.5, 0.75, 1.0];
    let xs = [0.0, 1.0, 0.0, -1.0, 1.0];
    let keys: Vec<Vec2Key> = times
        .iter()
        .zip(xs)
        .map(|(&time_s, x)| linear_vec2_key(time_s, x, 0.0))
        .collect();
    let before = doc_with_tracks(true, vec![translation_track("body", keys.clone())]);

    let before_report = diagnose_motion(&before, &request(5)).expect("before diagnoses");
    let before_gap = node_diagnostic(&before_report, "body")
        .loop_gap
        .expect("looping gap");
    assert!((before_gap.world_translation_units - 1.0).abs() <= 1e-12);
    let before_velocity = issue_value(&before_report, MotionIssueKind::LoopVelocity, "body")
        .expect("broken seam reports loop velocity");
    assert!((before_velocity - 4.0).abs() <= 1e-12);
    assert!(issue_value(&before_report, MotionIssueKind::LoopGap, "body").is_some());

    let repaired = repair_clip_loop_seam(&before.clips[0]);
    assert_eq!(repaired.repaired_keys, 1);
    let after_keys = &repaired.clip.transform_tracks[0].translation;
    for index in 1..after_keys.len() - 1 {
        assert_eq!(
            vec2_bits(&after_keys[index]),
            vec2_bits(&keys[index]),
            "middle key {index} must stay bit-exact"
        );
    }
    assert_eq!(after_keys[0].time_s.to_bits(), keys[0].time_s.to_bits());
    assert_eq!(after_keys[4].time_s.to_bits(), keys[4].time_s.to_bits());
    assert_eq!(after_keys[0].value, Vec2::new(0.0, 0.0));
    assert_eq!(after_keys[4].value, Vec2::new(0.0, 0.0));

    let mut after = before.clone();
    after.clips[0] = repaired.clip.clone();
    after.validate().expect("repaired document validates");
    let after_report = diagnose_motion(&after, &request(5)).expect("after diagnoses");
    assert!(
        node_diagnostic(&after_report, "body")
            .loop_gap
            .expect("looping gap")
            .world_translation_units
            <= 1e-12
    );
    assert!(issue_value(&after_report, MotionIssueKind::LoopVelocity, "body").is_none());
    assert!(issue_value(&after_report, MotionIssueKind::LoopGap, "body").is_none());

    // Keys and midpoints inside the two middle segments preserve their exact
    // sampled local translation.
    for time_s in [0.25, 0.375, 0.5, 0.625, 0.75] {
        assert_eq!(
            body_local_translation(&after, time_s),
            body_local_translation(&before, time_s),
            "middle sample at {time_s} must stay unchanged"
        );
    }

    // Repeating the repair is bit-identical and reports no further keys.
    let repeated = repair_clip_loop_seam(&repaired.clip);
    assert_eq!(repeated.repaired_keys, 0);
    assert_eq!(repeated.clip, repaired.clip);
}

#[test]
fn rotation_wrapping_preserves_full_turn_and_repairs_branch_crossing() {
    let times = [0.0, 0.25, 0.5, 0.75, 1.0];

    // A seamless full turn already has zero pose gap and constant angular
    // velocity; its raw endpoint difference must keep the full-turn winding.
    let full_turn_keys: Vec<ScalarKey> = times
        .iter()
        .enumerate()
        .map(|(index, &time_s)| linear_scalar_key(time_s, TAU * index as f64 / 4.0))
        .collect();
    let full_turn_doc = doc_with_tracks(
        true,
        vec![NodeTransformTrack {
            node: "body".into(),
            translation: vec![],
            rotation: full_turn_keys.clone(),
            scale: vec![],
            shear: Vec::new(),
        }],
    );
    let full_turn = repair_clip_loop_seam(&full_turn_doc.clips[0]);
    assert_eq!(full_turn.repaired_keys, 0);
    assert_eq!(full_turn.clip, full_turn_doc.clips[0]);
    let report = diagnose_motion(&full_turn_doc, &request(33)).expect("full turn diagnoses");
    assert!(
        node_diagnostic(&report, "body")
            .loop_gap
            .expect("looping gap")
            .local_rotation_rad
            <= 1e-12
    );

    // Crossing the +pi/-pi branch with mismatched endpoint slopes keeps its
    // clockwise winding while closing both the angular pose and velocity seam.
    let values = [3.0, 1.0, -1.0, -2.5, -3.0];
    let branch_keys: Vec<ScalarKey> = times
        .iter()
        .zip(values)
        .map(|(&time_s, value)| linear_scalar_key(time_s, value))
        .collect();
    let before = doc_with_tracks(
        true,
        vec![NodeTransformTrack {
            node: "body".into(),
            translation: vec![],
            rotation: branch_keys.clone(),
            scale: vec![],
            shear: Vec::new(),
        }],
    );
    let before_report = diagnose_motion(&before, &request(33)).expect("branch seam diagnoses");
    let before_body_gap = node_diagnostic(&before_report, "body")
        .loop_gap
        .expect("looping gap");
    assert!(before_body_gap.local_rotation_rad > 0.28);
    let before_velocity = issue_value(&before_report, MotionIssueKind::LoopVelocity, "arm")
        .expect("child world origin inherits the seam velocity mismatch");

    let repaired = repair_clip_loop_seam(&before.clips[0]);
    assert_eq!(repaired.repaired_keys, 2);
    let after_keys = &repaired.clip.transform_tracks[0].rotation;
    for index in 1..after_keys.len() - 1 {
        assert_eq!(
            after_keys[index].value.to_bits(),
            branch_keys[index].value.to_bits(),
            "middle rotation key {index} must stay bit-exact"
        );
    }
    let start_slope = (after_keys[1].value - after_keys[0].value) / 0.25;
    let end_slope = (after_keys[4].value - after_keys[3].value) / 0.25;
    assert!((start_slope - end_slope).abs() <= 1e-12);
    assert!(
        ((after_keys[4].value - after_keys[0].value) + TAU).abs() <= 1e-12,
        "winding must stay one clockwise turn"
    );

    let mut after = before.clone();
    after.clips[0] = repaired.clip.clone();
    after.validate().expect("repaired rotation validates");
    let after_report = diagnose_motion(&after, &request(33)).expect("repaired diagnoses");
    assert!(
        node_diagnostic(&after_report, "body")
            .loop_gap
            .expect("looping gap")
            .local_rotation_rad
            <= 1e-12
    );
    assert!(
        node_diagnostic(&after_report, "arm")
            .loop_gap
            .expect("looping gap")
            .world_translation_units
            <= 1e-12
    );
    assert!(issue_value(&after_report, MotionIssueKind::LoopGap, "body").is_none());
    let after_velocity =
        issue_value(&after_report, MotionIssueKind::LoopVelocity, "arm").unwrap_or(0.0);
    assert!(
        after_velocity < before_velocity * 0.5,
        "seam velocity mismatch must shrink: {before_velocity} -> {after_velocity}"
    );
    assert_eq!(repair_clip_loop_seam(&repaired.clip).repaired_keys, 0);
}

#[test]
fn smooth_loops_are_unchanged_when_closed_and_pose_gap_is_centered() {
    let times = [0.0, 0.25, 0.5, 0.75, 1.0];

    let closed_keys: Vec<Vec2Key> = times
        .iter()
        .zip([0.0, 1.0, 0.0, -1.0, 0.0])
        .map(|(&time_s, x)| smooth_vec2_key(time_s, x, 0.0))
        .collect();
    let closed = doc_with_tracks(true, vec![translation_track("body", closed_keys)]);
    let unchanged = repair_clip_loop_seam(&closed.clips[0]);
    assert_eq!(unchanged.repaired_keys, 0);
    assert_eq!(unchanged.clip, closed.clips[0]);
    let before_report = diagnose_motion(&closed, &request(9)).expect("smooth diagnoses");
    let after = doc_with_tracks(true, unchanged.clip.transform_tracks.clone());
    let after_report = diagnose_motion(&after, &request(9)).expect("smooth repeat diagnoses");
    assert_eq!(before_report, after_report);

    // With zero endpoint slopes and a pose gap, both endpoints move halfway so
    // the seam stays smooth and the middle keys keep their exact bits.
    let broken_keys: Vec<Vec2Key> = times
        .iter()
        .zip([0.0, 1.0, 0.0, -1.0, 0.4])
        .map(|(&time_s, x)| smooth_vec2_key(time_s, x, 0.0))
        .collect();
    let broken = doc_with_tracks(true, vec![translation_track("body", broken_keys.clone())]);
    let before_broken = diagnose_motion(&broken, &request(9)).expect("broken smooth diagnoses");
    assert!(
        node_diagnostic(&before_broken, "body")
            .loop_gap
            .expect("looping gap")
            .world_translation_units
            > 0.39
    );
    let repaired = repair_clip_loop_seam(&broken.clips[0]);
    assert_eq!(repaired.repaired_keys, 2);
    let after_keys = &repaired.clip.transform_tracks[0].translation;
    assert!((after_keys[0].value.x - 0.2).abs() <= 1e-12);
    assert!((after_keys[4].value.x - 0.2).abs() <= 1e-12);
    for index in 1..after_keys.len() - 1 {
        assert_eq!(
            vec2_bits(&after_keys[index]),
            vec2_bits(&broken_keys[index])
        );
    }
    let mut after_broken = broken.clone();
    after_broken.clips[0] = repaired.clip.clone();
    after_broken.validate().expect("smooth repair validates");
    let after_broken_report =
        diagnose_motion(&after_broken, &request(9)).expect("repaired smooth diagnoses");
    assert!(
        node_diagnostic(&after_broken_report, "body")
            .loop_gap
            .expect("looping gap")
            .world_translation_units
            <= 1e-12
    );
    assert_eq!(repair_clip_loop_seam(&repaired.clip).repaired_keys, 0);
}

#[test]
fn repairs_both_vec2_components_and_scale_channels() {
    let times = [0.0, 0.25, 0.5, 0.75, 1.0];
    let keys: Vec<Vec2Key> = times
        .iter()
        .zip([0.5, 1.0, 0.0, -1.0, 1.0])
        .zip([0.25, 0.5, 0.0, -0.5, 2.0])
        .map(|((&time_s, x), y)| linear_vec2_key(time_s, x, y))
        .collect();
    let scale_keys: Vec<Vec2Key> = times
        .iter()
        .zip([1.0, 2.0, 1.5, 0.5, 2.0])
        .zip([1.5, 2.5, 1.0, 0.5, 3.0])
        .map(|((&time_s, x), y)| linear_vec2_key(time_s, x, y))
        .collect();
    let clip = doc_with_tracks(
        true,
        vec![NodeTransformTrack {
            node: "body".into(),
            translation: keys.clone(),
            rotation: vec![],
            scale: scale_keys.clone(),
            shear: Vec::new(),
        }],
    );
    let repaired = repair_clip_loop_seam(&clip.clips[0]);
    assert_eq!(repaired.repaired_keys, 4);
    let track = &repaired.clip.transform_tracks[0];
    assert_eq!(track.translation[0].value, Vec2::new(0.0, 0.0));
    assert_eq!(track.translation[4].value, Vec2::new(0.0, 0.0));
    assert_eq!(track.scale[0].value, Vec2::new(1.25, 1.5));
    assert_eq!(track.scale[4].value, Vec2::new(1.25, 1.5));
    for index in 1..keys.len() - 1 {
        assert_eq!(
            vec2_bits(&track.translation[index]),
            vec2_bits(&keys[index])
        );
        assert_eq!(
            vec2_bits(&track.scale[index]),
            vec2_bits(&scale_keys[index])
        );
    }
    let mut after = clip.clone();
    after.clips[0] = repaired.clip;
    after.validate().expect("component repairs validate");
    let report = diagnose_motion(&after, &request(5)).expect("component repairs diagnose");
    let gap = node_diagnostic(&report, "body")
        .loop_gap
        .expect("looping gap");
    assert!(gap.world_translation_units <= 1e-12);
    assert!(gap.local_scale <= 1e-12);
    assert!(issue_value(&report, MotionIssueKind::LoopVelocity, "body").is_none());
}

#[test]
fn short_clips_and_non_looping_clips_are_bit_exact_no_ops() {
    assert_eq!(MIN_LOOP_SEAM_KEYS, 5);
    for length in 1..MIN_LOOP_SEAM_KEYS {
        let keys: Vec<Vec2Key> = (0..length)
            .map(|index| {
                let time_s = f64::from(index as u32) / f64::from((length.max(2) - 1) as u32);
                linear_vec2_key(time_s, f64::from(index as u32), 0.0)
            })
            .collect();
        let clip = doc_with_tracks(true, vec![translation_track("body", keys)]);
        let repaired = repair_clip_loop_seam(&clip.clips[0]);
        assert_eq!(repaired.repaired_keys, 0, "length {length}");
        assert_eq!(repaired.clip, clip.clips[0], "length {length}");
    }

    let long_keys: Vec<Vec2Key> = [0.0, 0.25, 0.5, 0.75, 1.0]
        .iter()
        .zip([0.0, 1.0, 0.0, -1.0, 1.0])
        .map(|(&time_s, x)| linear_vec2_key(time_s, x, 0.0))
        .collect();
    let non_looping = doc_with_tracks(false, vec![translation_track("body", long_keys)]);
    let repaired = repair_clip_loop_seam(&non_looping.clips[0]);
    assert_eq!(repaired.repaired_keys, 0);
    assert_eq!(repaired.clip, non_looping.clips[0]);
}
