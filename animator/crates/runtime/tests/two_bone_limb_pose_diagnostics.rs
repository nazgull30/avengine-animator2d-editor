//! End-to-end pose diagnostics over a real two-bone limb.
//!
//! The fixture below is a self-contained schema v2 document: a torso and head,
//! one arm assembled from `upper -> forearm -> hand` with authored link
//! lengths, a mesh skinned across the elbow and the wrist, an `ik_target` node
//! that a clip keys across the plane, and a `probe_mesh` that a separate clip
//! deliberately tears so the report has a positive defect control.
//!
//! The chain hangs off `torso` at `(0.4, 1.6)` with links `1.2 + 1.0 + 0.4`, so
//! its rest reach is `2.6` units. `reach_normal` keys a target inside that
//! reach and `reach_overreach` keys one far outside it, which the rigid
//! `two_bone_ik` constraint clamps by pointing the chain at the target at those
//! rest lengths. Nothing in the fixture assumes an unreachable target tears the
//! surface: the overreach case only reaches the end of the arm.

const LIMB: &str = r#"(
    schema_version: 2,
    name: "two_bone_limb",
    units: (pixels_per_unit: 1.0),
    skeleton: (
        nodes: [
            (
                id: "torso",
                name: "Torso",
                parent: None,
                rest: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                local: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                length: Some(2.4),
            ),
            (
                id: "head",
                name: "Head",
                parent: Some("torso"),
                rest: (translation: (x: 0.0, y: 2.2), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                local: (translation: (x: 0.0, y: 2.2), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                length: Some(0.6),
            ),
            (
                id: "upper",
                name: "Upper Arm",
                parent: Some("torso"),
                rest: (translation: (x: 0.4, y: 1.6), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                local: (translation: (x: 0.4, y: 1.6), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                length: Some(1.2),
            ),
            (
                id: "forearm",
                name: "Forearm",
                parent: Some("upper"),
                rest: (translation: (x: 1.2, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                local: (translation: (x: 1.2, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                length: Some(1.0),
            ),
            (
                id: "hand",
                name: "Hand",
                parent: Some("forearm"),
                rest: (translation: (x: 1.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                local: (translation: (x: 1.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                length: Some(0.4),
            ),
            (
                id: "ik_target",
                name: "IK Target",
                parent: Some("torso"),
                rest: (translation: (x: 1.6, y: 1.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                local: (translation: (x: 1.6, y: 1.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                length: None,
            ),
            (
                id: "probe_bone",
                name: "Probe Bone",
                parent: Some("torso"),
                rest: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                local: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                length: None,
            ),
        ],
    ),
    slots: [
        (
            id: "torso_slot",
            name: "Torso",
            bone: "torso",
            layer: "base",
            default_attachment: Some("torso_mesh"),
            draw_order: 0,
        ),
        (
            id: "head_slot",
            name: "Head",
            bone: "head",
            layer: "base",
            default_attachment: Some("head_mesh"),
            draw_order: 1,
        ),
        (
            id: "limb_slot",
            name: "Limb",
            bone: "upper",
            layer: "base",
            default_attachment: Some("limb_mesh"),
            draw_order: 2,
        ),
        (
            id: "probe_slot",
            name: "Probe",
            bone: "torso",
            layer: "base",
            default_attachment: Some("probe_mesh"),
            draw_order: 3,
        ),
    ],
    skins: [
        (
            id: "default",
            name: "Default",
            slots: [
                (
                    slot: "torso_slot",
                    attachments: [
                        (
                            id: "torso_mesh",
                            name: "Torso Mesh",
                            pivot: (offset: (x: 0.0, y: 0.0), rotation_rad: 0.0),
                            kind: (
                                kind: "mesh",
                                asset: "limb_atlas",
                                region: None,
                                vertices: [
                                    (x: -0.8, y: 0.0),
                                    (x: -0.1, y: 0.0),
                                    (x: -0.8, y: 2.3),
                                    (x: -0.1, y: 2.3)
                                ],
                                uvs: [
                                    (x: 0.0, y: 0.0),
                                    (x: 1.0, y: 0.0),
                                    (x: 0.0, y: 1.0),
                                    (x: 1.0, y: 1.0)
                                ],
                                triangles: [[0, 1, 3], [0, 3, 2]],
                                bone_influences: [
                                    (bone: "torso", weights: [1.0, 1.0, 1.0, 1.0]),
                                ],
                            ),
                        ),
                    ],
                ),
                (
                    slot: "head_slot",
                    attachments: [
                        (
                            id: "head_mesh",
                            name: "Head Mesh",
                            pivot: (offset: (x: 0.0, y: 0.0), rotation_rad: 0.0),
                            kind: (
                                kind: "mesh",
                                asset: "limb_atlas",
                                region: None,
                                vertices: [
                                    (x: -0.5, y: 0.2),
                                    (x: 0.2, y: 0.2),
                                    (x: -0.5, y: 0.8),
                                    (x: 0.2, y: 0.8)
                                ],
                                uvs: [
                                    (x: 0.0, y: 0.0),
                                    (x: 1.0, y: 0.0),
                                    (x: 0.0, y: 1.0),
                                    (x: 1.0, y: 1.0)
                                ],
                                triangles: [[0, 1, 3], [0, 3, 2]],
                                bone_influences: [
                                    (bone: "head", weights: [1.0, 1.0, 1.0, 1.0]),
                                ],
                            ),
                        ),
                    ],
                ),
                (
                    slot: "limb_slot",
                    attachments: [
                        (
                            id: "limb_mesh",
                            name: "Limb Mesh",
                            pivot: (offset: (x: 0.0, y: 0.0), rotation_rad: 0.0),
                            kind: (
                                kind: "mesh",
                                asset: "limb_atlas",
                                region: None,
                                vertices: [
                                    (x: 0.0, y: -0.15),
                                    (x: 0.0, y: 0.15),
                                    (x: 0.6, y: -0.15),
                                    (x: 0.6, y: 0.15),
                                    (x: 1.2, y: -0.15),
                                    (x: 1.2, y: 0.15),
                                    (x: 1.6, y: -0.15),
                                    (x: 1.6, y: 0.15),
                                    (x: 2.2, y: -0.15),
                                    (x: 2.2, y: 0.15),
                                    (x: 2.6, y: -0.15),
                                    (x: 2.6, y: 0.15)
                                ],
                                uvs: [
                                    (x: 0.0, y: 0.0),
                                    (x: 0.0, y: 1.0),
                                    (x: 0.2, y: 0.0),
                                    (x: 0.2, y: 1.0),
                                    (x: 0.4, y: 0.0),
                                    (x: 0.4, y: 1.0),
                                    (x: 0.6, y: 0.0),
                                    (x: 0.6, y: 1.0),
                                    (x: 0.8, y: 0.0),
                                    (x: 0.8, y: 1.0),
                                    (x: 1.0, y: 0.0),
                                    (x: 1.0, y: 1.0)
                                ],
                                triangles: [
                                    [0, 2, 3], [0, 3, 1],
                                    [2, 4, 5], [2, 5, 3],
                                    [4, 6, 7], [4, 7, 5],
                                    [6, 8, 9], [6, 9, 7],
                                    [8, 10, 11], [8, 11, 9]
                                ],
                                bone_influences: [
                                    (bone: "upper", weights: [1.0, 1.0, 1.0, 1.0, 0.7, 0.7, 0.2, 0.2, 0.0, 0.0, 0.0, 0.0]),
                                    (bone: "forearm", weights: [0.0, 0.0, 0.0, 0.0, 0.3, 0.3, 0.8, 0.8, 0.6, 0.6, 0.2, 0.2]),
                                    (bone: "hand", weights: [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.4, 0.4, 0.8, 0.8]),
                                ],
                            ),
                        ),
                    ],
                ),
                (
                    slot: "probe_slot",
                    attachments: [
                        (
                            id: "probe_mesh",
                            name: "Probe Mesh",
                            pivot: (offset: (x: 0.0, y: 0.0), rotation_rad: 0.0),
                            kind: (
                                kind: "mesh",
                                asset: "limb_atlas",
                                region: None,
                                vertices: [
                                    (x: 5.0, y: -3.0),
                                    (x: 5.0, y: -1.5),
                                    (x: 6.0, y: -3.0),
                                    (x: 6.0, y: -1.5),
                                    (x: 6.0, y: -3.0),
                                    (x: 6.0, y: -1.5),
                                    (x: 7.0, y: -3.0),
                                    (x: 7.0, y: -1.5)
                                ],
                                uvs: [
                                    (x: 0.0, y: 0.0),
                                    (x: 0.0, y: 1.0),
                                    (x: 0.5, y: 0.0),
                                    (x: 0.5, y: 1.0),
                                    (x: 0.5, y: 0.0),
                                    (x: 0.5, y: 1.0),
                                    (x: 1.0, y: 0.0),
                                    (x: 1.0, y: 1.0)
                                ],
                                triangles: [[0, 2, 3], [0, 3, 1], [4, 6, 7], [4, 7, 5]],
                                bone_influences: [
                                    (bone: "torso", weights: [1.0, 1.0, 1.0, 1.0, 0.0, 0.0, 0.0, 0.0]),
                                    (bone: "probe_bone", weights: [0.0, 0.0, 0.0, 0.0, 1.0, 1.0, 1.0, 1.0]),
                                ],
                            ),
                        ),
                    ],
                ),
            ],
        ),
    ],
    default_skin: "default",
    constraints: [
        (
            id: "arm_ik",
            name: "Arm IK",
            enabled: true,
            blend: 1.0,
            kind: (
                kind: "two_bone_ik",
                root: "upper",
                mid: "forearm",
                tip: "hand",
                target: "ik_target",
                pole: Some((x: 1.0, y: 3.0)),
            ),
        ),
    ],
    layers: [(id: "base", name: "Base", visible: true, locked: false, mask: None)],
    clips: [
        (
            id: "reach_normal",
            name: "Reach Normal",
            duration_s: 1.0,
            looping: false,
            transform_tracks: [
                (
                    node: "ik_target",
                    translation: [
                        (time_s: 0.0, value: (x: 1.6, y: 1.0)),
                        (time_s: 1.0, value: (x: 2.2, y: 2.0)),
                    ],
                ),
            ],
        ),
        (
            id: "reach_overreach",
            name: "Reach Overreach",
            duration_s: 1.0,
            looping: false,
            transform_tracks: [
                (
                    node: "ik_target",
                    translation: [
                        (time_s: 0.0, value: (x: 4.6, y: 1.6)),
                        (time_s: 1.0, value: (x: 5.2, y: 2.6)),
                    ],
                ),
            ],
        ),
        (
            id: "probe_tear",
            name: "Probe Tear",
            duration_s: 1.0,
            looping: false,
            transform_tracks: [
                (
                    node: "probe_bone",
                    rotation: [(time_s: 0.0, value: 0.0), (time_s: 1.0, value: 1.2)],
                ),
            ],
        ),
    ],
)"#;

use avengine_animator_runtime::{
    diagnose_pose_defects, sample, Affine2, NodeSample, PoseDefectKind, PoseDiagnosticReport,
    PoseDiagnosticRequest, Sample, SampleRequest,
};
use avengine_animator_schema::{AnimDocument, Vec2};

/// Link lengths authored in the fixture.
const UPPER_LENGTH: f64 = 1.2;
const FOREARM_LENGTH: f64 = 1.0;
const HAND_LENGTH: f64 = 0.4;
/// Rest reach of the whole chain from the `upper` origin to the hand tip.
const REST_REACH: f64 = UPPER_LENGTH + FOREARM_LENGTH + HAND_LENGTH;
/// Rest document position of the `upper` bone origin.
const UPPER_ORIGIN: Vec2 = Vec2 { x: 0.4, y: 1.6 };

fn document() -> AnimDocument {
    AnimDocument::from_ron(LIMB).expect("the two-bone limb fixture parses and validates")
}

fn request(clip: &str, sample_count: u32) -> PoseDiagnosticRequest {
    PoseDiagnosticRequest {
        clip: clip.into(),
        pose: None,
        skin: "default".into(),
        sample_count,
        thresholds: Default::default(),
        intersections: Default::default(),
        clipping: true,
    }
}

fn run_report(clip: &str, sample_count: u32) -> PoseDiagnosticReport {
    diagnose_pose_defects(&document(), &request(clip, sample_count))
        .expect("pose diagnostics run on the limb fixture")
}

fn at(document: &AnimDocument, clip: &str, time_s: f64) -> Sample {
    sample(
        document,
        &SampleRequest {
            clip: Some(clip.into()),
            pose: None,
            skin: "default".into(),
            time_s,
        },
    )
    .expect("the limb clip samples")
}

fn node<'a>(sample: &'a Sample, id: &str) -> &'a NodeSample {
    sample
        .nodes
        .iter()
        .find(|node| node.id.as_str() == id)
        .expect("node present in the sample")
}

fn origin(sample: &Sample, id: &str) -> Vec2 {
    let world = node(sample, id).world;
    Vec2::new(world.tx, world.ty)
}

fn tip_end(sample: &Sample, id: &str, length: f64) -> Vec2 {
    node(sample, id)
        .world
        .transform_point(Vec2::new(length, 0.0))
}

fn distance(left: Vec2, right: Vec2) -> f64 {
    (right.x - left.x).hypot(right.y - left.y)
}

fn approx(actual: f64, expected: f64, epsilon: f64) {
    assert!(
        (actual - expected).abs() <= epsilon,
        "expected {expected} but got {actual} (eps {epsilon})"
    );
}

fn approx_matrix(actual: Affine2, expected: Affine2) {
    const EPS: f64 = 1e-9;
    approx(actual.m11, expected.m11, EPS);
    approx(actual.m12, expected.m12, EPS);
    approx(actual.m21, expected.m21, EPS);
    approx(actual.m22, expected.m22, EPS);
    approx(actual.tx, expected.tx, EPS);
    approx(actual.ty, expected.ty, EPS);
}

/// The rigid links never change length and each joint stays on its parent tip.
fn assert_chain_connected(sample: &Sample) {
    approx(
        distance(origin(sample, "upper"), origin(sample, "forearm")),
        UPPER_LENGTH,
        1e-9,
    );
    approx(
        distance(origin(sample, "forearm"), origin(sample, "hand")),
        FOREARM_LENGTH,
        1e-9,
    );
    approx(
        distance(origin(sample, "hand"), tip_end(sample, "hand", HAND_LENGTH)),
        HAND_LENGTH,
        1e-9,
    );
    // The hand keeps the forearm's orientation for its zero local rotation, so
    // the wrist joint is continuous instead of only being nearby in space.
    let forearm = node(sample, "forearm").world;
    let hand = node(sample, "hand").world;
    approx(hand.m11, forearm.m11, 1e-9);
    approx(hand.m12, forearm.m12, 1e-9);
    approx(hand.m21, forearm.m21, 1e-9);
    approx(hand.m22, forearm.m22, 1e-9);
}

#[test]
fn fixture_authors_the_chain_and_rest_reach() {
    let document = document();
    let authored = |id: &str| -> f64 {
        document
            .skeleton
            .nodes
            .iter()
            .find(|entry| entry.id.as_str() == id)
            .and_then(|entry| entry.length)
            .expect("chain node has an authored length")
    };
    approx(authored("upper"), UPPER_LENGTH, 1e-12);
    approx(authored("forearm"), FOREARM_LENGTH, 1e-12);
    approx(authored("hand"), HAND_LENGTH, 1e-12);
    approx(
        UPPER_LENGTH + FOREARM_LENGTH + HAND_LENGTH,
        REST_REACH,
        1e-12,
    );
    let upper = document
        .skeleton
        .nodes
        .iter()
        .find(|entry| entry.id.as_str() == "upper")
        .expect("upper node");
    approx(upper.rest.translation.x, UPPER_ORIGIN.x, 1e-12);
    approx(upper.rest.translation.y, UPPER_ORIGIN.y, 1e-12);
    // The IK constraint poses the chain from the very first sample, so the
    // sampled pose is where the rigid links are checked for continuity.
    let sampled = at(&document, "reach_normal", 0.0);
    assert_chain_connected(&sampled);
}

#[test]
fn reachable_motion_keeps_head_and_torso_stable() {
    let document = document();
    let rest = at(&document, "reach_normal", 0.0);
    let torso = node(&rest, "torso").world;
    let head = node(&rest, "head").world;
    for index in 0..9 {
        let time_s = f64::from(index) / 8.0;
        let sampled = at(&document, "reach_normal", time_s);
        approx_matrix(node(&sampled, "torso").world, torso);
        approx_matrix(node(&sampled, "head").world, head);
    }
}

#[test]
fn reachable_motion_keeps_the_limb_connected() {
    let document = document();
    for index in 0..9 {
        let time_s = f64::from(index) / 8.0;
        let sampled = at(&document, "reach_normal", time_s);
        assert_chain_connected(&sampled);
        // Clamping only happens beyond the reach; here the target is inside it.
        assert!(
            distance(UPPER_ORIGIN, origin(&sampled, "ik_target")) < REST_REACH,
            "the reachable clip must key a target inside the rest reach"
        );
    }
}

#[test]
fn reachable_motion_is_healthy() {
    let report = run_report("reach_normal", 7);
    assert!(report.healthy, "normal motion reports {report:?}");
    assert_eq!(report.counts.total(), 0);
    assert!(report.findings.is_empty());
    assert!(!report.truncated);
    assert_eq!(report.samples_evaluated, 7);
    approx(report.sample_dt_s, 1.0 / 6.0, 1e-12);
    assert!(report.clipping);
}

#[test]
fn overreach_clamps_at_rest_lengths_without_tearing() {
    let document = document();
    let mut reached = 0.0_f64;
    for index in 0..9 {
        let time_s = f64::from(index) / 8.0;
        let sampled = at(&document, "reach_overreach", time_s);
        assert_chain_connected(&sampled);
        assert!(
            distance(UPPER_ORIGIN, origin(&sampled, "ik_target")) > REST_REACH,
            "the overreach clip must key a target outside the rest reach"
        );
        // Safe reach clamping: the chain stops at its rest lengths instead of
        // stretching, so the hand tip sits exactly on the reach boundary.
        let reach = distance(UPPER_ORIGIN, tip_end(&sampled, "hand", HAND_LENGTH));
        approx(reach, REST_REACH, 1e-6);
        reached += reach;
    }
    let mean = reached / 9.0;
    approx(mean, REST_REACH, 1e-6);

    // An unreachable target is not assumed to tear: the clamped pose is clean.
    let report = run_report("reach_overreach", 7);
    assert!(
        report.healthy,
        "clamped reach keeps the limb clean, got {report:?}"
    );
    assert_eq!(report.counts.gap, 0);
    assert_eq!(report.counts.unstable_weights, 0);
    assert_eq!(report.counts.inverted_triangle, 0);
}

#[test]
fn positive_defect_control_reports_a_torn_limb() {
    let healthy = run_report("reach_normal", 3);
    assert!(healthy.healthy);

    let report = run_report("probe_tear", 3);
    assert!(
        !report.healthy,
        "the torn probe must not report a healthy pose"
    );
    assert!(report.counts.gap > 0);
    let mut gaps: Vec<&str> = report
        .findings
        .iter()
        .filter(|finding| finding.kind() == PoseDefectKind::Gap)
        .map(|finding| finding.id())
        .collect();
    gaps.sort_unstable();
    gaps.dedup();
    assert_eq!(
        gaps,
        vec![
            "gap:probe_slot:probe_mesh:2-4",
            "gap:probe_slot:probe_mesh:3-5"
        ]
    );
    // The seam is closed at time zero and opens as the probe bone rotates away.
    let first_time = report
        .findings
        .iter()
        .find(|finding| finding.kind() == PoseDefectKind::Gap)
        .map(|finding| finding.time_s())
        .expect("a gap finding");
    assert!(
        (first_time - 0.5).abs() < 1e-12,
        "the first torn sample is the midpoint, got {first_time}"
    );
}

#[test]
fn serialized_request_drives_the_same_report() {
    // The bindings hand the shared layer one serialized request, so the same
    // JSON shape must deserialize, diagnose and serialize back unchanged.
    let request: PoseDiagnosticRequest =
        serde_json::from_str(r#"{"clip": "reach_normal", "skin": "default", "sample_count": 5}"#)
            .expect("the serialized request parses");
    assert!(request.pose.is_none());
    assert!(request.clipping);
    assert_eq!(
        request.thresholds.max_gap_units,
        avengine_animator_runtime::DEFAULT_POSE_MAX_GAP_UNITS
    );
    let document = document();
    let report = diagnose_pose_defects(&document, &request).expect("the request diagnoses");
    assert!(report.healthy);
    let json = serde_json::to_string(&report).expect("the report serializes");
    let restored: PoseDiagnosticReport =
        serde_json::from_str(&json).expect("the serialized report parses back");
    assert_eq!(restored, report);
}
