use avengine_animator_runtime::{
    IssueSeverity, MotionDiagnosticsError, MotionDiagnosticsRequest, MotionIssueKind,
    MotionIssueThresholds, SegmentStretchTolerance, diagnose_motion,
};
use avengine_animator_schema::{
    AnimDocument, Interpolation, NodeTransformTrack, ScalarKey, Vec2, Vec2Key,
};

const FIXTURE_RON: &str = include_str!("../../schema/tests/fixtures/rig_v1.ron");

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
    clip.looping = false;
    clip.duration_s = 1.0;
    doc.validate().expect("base document validates");
    doc
}

fn base_request() -> MotionDiagnosticsRequest {
    MotionDiagnosticsRequest {
        clip: "idle".into(),
        pose: None,
        skin: "default".into(),
        sample_count: 11,
        contact_windows: vec![],
        joint_limits: vec![],
        stretch_tolerances: vec![],
        thresholds: MotionIssueThresholds::default(),
    }
}

fn approx(left: f64, right: f64, tolerance: f64) {
    assert!(
        (left - right).abs() <= tolerance,
        "{left} != {right} within {tolerance}"
    );
}

fn set_rest_and_local(doc: &mut AnimDocument, node: &str, translation: Vec2) {
    let node = doc
        .skeleton
        .nodes
        .iter_mut()
        .find(|item| item.id.as_str() == node)
        .expect("node exists");
    node.rest.translation = translation;
    node.local.translation = translation;
}

fn linear_track(
    node: &str,
    translation: Vec<(f64, Vec2)>,
    rotation: Vec<(f64, f64)>,
    scale: Vec<(f64, Vec2)>,
) -> NodeTransformTrack {
    NodeTransformTrack {
        node: node.into(),
        translation: translation
            .into_iter()
            .map(|(time_s, value)| Vec2Key {
                time_s,
                value,
                interpolation: Interpolation::Linear,
            })
            .collect(),
        rotation: rotation
            .into_iter()
            .map(|(time_s, value)| ScalarKey {
                time_s,
                value,
                interpolation: Interpolation::Linear,
            })
            .collect(),
        scale: scale
            .into_iter()
            .map(|(time_s, value)| Vec2Key {
                time_s,
                value,
                interpolation: Interpolation::Linear,
            })
            .collect(),
        shear: Vec::new(),
    }
}

fn stretch_issues<'a>(
    report: &'a avengine_animator_runtime::MotionDiagnosticsReport,
    node: &str,
) -> Vec<&'a avengine_animator_runtime::DiagnosticIssue> {
    report
        .issues
        .iter()
        .filter(|issue| {
            issue.kind == MotionIssueKind::SegmentStretch && issue.node.as_str() == node
        })
        .collect()
}

#[test]
fn distinct_segment_tolerances_respect_the_exact_boundary() {
    let mut doc = base_document();
    set_rest_and_local(&mut doc, "body", Vec2::new(0.0, 1.0));
    set_rest_and_local(&mut doc, "ik_target", Vec2::new(2.0, 0.0));
    doc.clips[0].transform_tracks = vec![
        linear_track(
            "body",
            vec![
                (0.0, Vec2::new(0.0, 1.0)),
                (1.0, Vec2::new(0.0, 1.5)),
            ],
            vec![],
            vec![],
        ),
        linear_track(
            "ik_target",
            vec![
                (0.0, Vec2::new(2.0, 0.0)),
                (1.0, Vec2::new(3.0, 0.0)),
            ],
            vec![],
            vec![],
        ),
    ];
    doc.validate().expect("equal-stretch document validates");

    let mut request = base_request();
    request.stretch_tolerances = vec![
        SegmentStretchTolerance {
            node: "body".into(),
            tolerance: 0.5,
        },
        SegmentStretchTolerance {
            node: "ik_target".into(),
            tolerance: 0.4,
        },
    ];
    let report = diagnose_motion(&doc, &request).expect("stretch diagnoses");
    assert_eq!(report.segment_stretches.len(), 2);

    // Both segments stretch by exactly 0.5; only the tighter threshold reports.
    let body = &report.segment_stretches[0];
    assert_eq!(body.node, "body".into());
    approx(body.rest_length_units, 1.0, 1e-12);
    approx(body.max_length_units, 1.5, 1e-12);
    approx(body.max_length_time_s, 1.0, 1e-12);
    approx(body.max_stretch.expect("non-degenerate stretch"), 0.5, 1e-12);
    approx(body.max_stretch_time_s, 1.0, 1e-12);
    approx(body.tolerance, 0.5, 1e-12);
    assert!(!body.exceeds_tolerance);
    assert!(stretch_issues(&report, "body").is_empty());

    let target = &report.segment_stretches[1];
    assert_eq!(target.node, "ik_target".into());
    approx(target.rest_length_units, 2.0, 1e-12);
    approx(target.max_length_units, 3.0, 1e-12);
    approx(target.max_length_time_s, 1.0, 1e-12);
    approx(target.max_stretch.expect("non-degenerate stretch"), 0.5, 1e-12);
    approx(target.max_stretch_time_s, 1.0, 1e-12);
    approx(target.tolerance, 0.4, 1e-12);
    assert!(target.exceeds_tolerance);
    let issues = stretch_issues(&report, "ik_target");
    assert_eq!(issues.len(), 1);
    approx(issues[0].value, 0.5, 1e-12);
    approx(issues[0].threshold, 0.4, 1e-12);
    approx(issues[0].time_s, 1.0, 1e-12);
    assert_eq!(issues[0].severity, IssueSeverity::Warning);

    // Moving the tight threshold to the exact stretch clears the finding, while
    // relaxing the other one keeps both segments quiet.
    request.stretch_tolerances[1].tolerance = 0.5;
    let both_boundary = diagnose_motion(&doc, &request).expect("boundary diagnoses");
    assert!(both_boundary.issues.is_empty());
    assert!(both_boundary
        .segment_stretches
        .iter()
        .all(|row| !row.exceeds_tolerance));

    // Any amount over the boundary reports, still using that segment's own
    // threshold and preserving deterministic byte-equal repeats.
    request.stretch_tolerances[0].tolerance = 0.5 - 1e-9;
    let slightly_tight = diagnose_motion(&doc, &request).expect("tight threshold diagnoses");
    let body_issues = stretch_issues(&slightly_tight, "body");
    assert_eq!(body_issues.len(), 1);
    approx(body_issues[0].threshold, 0.5 - 1e-9, 1e-15);
    assert!(stretch_issues(&slightly_tight, "ik_target").is_empty());
    assert_eq!(
        slightly_tight,
        diagnose_motion(&doc, &request).expect("deterministic repeat")
    );
}

#[test]
fn animated_parent_rotation_and_scale_change_segment_length() {
    let mut doc = base_document();
    // Keep the body at its rest location and make the arm a unit-length child.
    set_rest_and_local(&mut doc, "arm", Vec2::new(1.0, 0.0));
    doc.clips[0].transform_tracks = vec![linear_track(
        "body",
        vec![],
        vec![(0.0, 0.0), (1.0, std::f64::consts::FRAC_PI_2)],
        vec![
            (0.0, Vec2::new(1.0, 1.0)),
            (1.0, Vec2::new(1.5, 1.5)),
        ],
    )];
    doc.validate().expect("animated parent validates");

    let mut request = base_request();
    request.stretch_tolerances = vec![
        SegmentStretchTolerance {
            node: "arm".into(),
            tolerance: 0.5,
        },
        // The rotating body itself keeps a constant rest segment length.
        SegmentStretchTolerance {
            node: "body".into(),
            tolerance: 0.0,
        },
    ];
    let report = diagnose_motion(&doc, &request).expect("parent scale diagnoses");
    let arm = &report.segment_stretches[0];
    approx(arm.rest_length_units, 1.0, 1e-12);
    approx(arm.max_length_units, 1.5, 1e-12);
    approx(arm.max_stretch.expect("arm stretch"), 0.5, 1e-12);
    approx(arm.max_stretch_time_s, 1.0, 1e-12);
    assert!(!arm.exceeds_tolerance);
    assert!(stretch_issues(&report, "arm").is_empty());

    let body = &report.segment_stretches[1];
    approx(body.rest_length_units, 1.5, 1e-12);
    approx(body.max_length_units, 1.5, 1e-12);
    approx(body.max_stretch.expect("body stretch"), 0.0, 1e-12);
    assert!(!body.exceeds_tolerance);

    // Tightening the arm tolerance just below the exact 0.5 stretch flags the
    // child segment through its animated parent transform.
    request.stretch_tolerances[0].tolerance = 0.49;
    let report = diagnose_motion(&doc, &request).expect("tight arm diagnoses");
    let issues = stretch_issues(&report, "arm");
    assert_eq!(issues.len(), 1);
    approx(issues[0].value, 0.5, 1e-12);
    approx(issues[0].threshold, 0.49, 1e-12);
    approx(issues[0].time_s, 1.0, 1e-12);
}

#[test]
fn degenerate_reference_length_stays_finite_and_unflagged() {
    let mut doc = base_document();
    // The body starts coincident with its root parent, so its rest reference
    // segment length is zero while the animation moves it away.
    set_rest_and_local(&mut doc, "body", Vec2::new(0.0, 0.0));
    doc.clips[0].transform_tracks = vec![linear_track(
        "body",
        vec![
            (0.0, Vec2::new(0.0, 0.0)),
            (1.0, Vec2::new(1.0, 0.0)),
        ],
        vec![],
        vec![],
    )];
    doc.validate().expect("degenerate rest segment validates");

    let mut request = base_request();
    request.stretch_tolerances = vec![SegmentStretchTolerance {
        node: "body".into(),
        tolerance: 0.0,
    }];
    let report = diagnose_motion(&doc, &request).expect("degenerate reference diagnoses");
    let row = &report.segment_stretches[0];
    approx(row.rest_length_units, 0.0, 0.0);
    approx(row.max_length_units, 1.0, 1e-12);
    assert_eq!(row.max_stretch, None);
    assert!(!row.exceeds_tolerance);
    assert!(report.issues.is_empty());

    let json = serde_json::to_value(&report).expect("degenerate report serializes");
    assert_eq!(json["segment_stretches"][0]["max_stretch"], serde_json::Value::Null);
    let roundtrip: avengine_animator_runtime::MotionDiagnosticsReport =
        serde_json::from_value(json).expect("degenerate report roundtrips");
    assert_eq!(roundtrip, report);
    assert_eq!(
        report,
        diagnose_motion(&doc, &request).expect("deterministic repeat")
    );
}

#[test]
fn stretch_requests_validate_nodes_and_tolerances_and_keep_legacy_json() {
    let doc = base_document();
    let mut request = base_request();

    request.stretch_tolerances = vec![SegmentStretchTolerance {
        node: "missing".into(),
        tolerance: 0.1,
    }];
    assert_eq!(
        diagnose_motion(&doc, &request).unwrap_err(),
        MotionDiagnosticsError::UnknownStretchNode {
            tolerance_index: 0,
            node: "missing".into(),
        }
    );

    for (node, tolerance) in [
        ("root", 0.1),
        ("body", -0.1),
        ("body", f64::NAN),
        ("body", f64::INFINITY),
    ] {
        request.stretch_tolerances = vec![SegmentStretchTolerance {
            node: node.into(),
            tolerance,
        }];
        match diagnose_motion(&doc, &request).unwrap_err() {
            MotionDiagnosticsError::InvalidStretchTolerance {
                tolerance_index,
                node: reported,
                ..
            } => {
                assert_eq!(tolerance_index, 0);
                assert_eq!(reported, node.into());
            }
            other => panic!("unexpected error for {node} {tolerance}: {other:?}"),
        }
    }

    request.stretch_tolerances = vec![
        SegmentStretchTolerance {
            node: "body".into(),
            tolerance: 0.1,
        },
        SegmentStretchTolerance {
            node: "body".into(),
            tolerance: 0.2,
        },
    ];
    assert_eq!(
        diagnose_motion(&doc, &request).unwrap_err(),
        MotionDiagnosticsError::DuplicateStretchTolerance {
            node: "body".into(),
        }
    );

    let legacy_request = r#"{"clip":"idle","pose":null,"skin":"default","sample_count":11,"contact_windows":[],"joint_limits":[]}"#;
    let parsed: MotionDiagnosticsRequest =
        serde_json::from_str(legacy_request).expect("legacy request parses");
    assert!(parsed.stretch_tolerances.is_empty());
    let report = diagnose_motion(&doc, &parsed).expect("legacy request diagnoses");
    assert!(report.segment_stretches.is_empty());
}
