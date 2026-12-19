use avengine_animator_runtime::{
    BalanceRelation, IssueSeverity, MAX_MOTION_REPORT_FINDINGS, MeshIntersectingTriangle,
    MeshSelfIntersection, MeshTriangleDiagnosticsReport, MeshTriangleIssue, MeshTriangleIssueKind,
    MotionBalanceReport, MotionBalanceSample, MotionCheckAvailability, MotionCollisionReport,
    MotionCollisionSample, MotionDiagnosticsRequest, MotionIssueThresholds, MotionReportCheck,
    MotionReportError, MotionReportException, MotionReportRequest, MotionReportUnits,
    aggregate_motion_report, diagnose_motion,
};
use avengine_animator_schema::{AnimDocument, NodeId, Vec2};

const FLAWED: &str = include_str!("../../../../reference/motion-quality/flawed/animator.ron");

fn flawed_collapse() -> (AnimDocument, MotionDiagnosticsRequest) {
    let document = AnimDocument::from_ron(FLAWED).expect("fixture parses and validates");
    let request = MotionDiagnosticsRequest {
        clip: "limb_collapse".into(),
        pose: None,
        skin: "bench".into(),
        sample_count: 65,
        contact_windows: vec![],
        joint_limits: vec![],
        stretch_tolerances: vec![],
        thresholds: MotionIssueThresholds {
            joint_break_units: Some(1.0),
            speed_units_per_s: Some(300.0),
            ground_y_units: Some(0.0),
            ground_nodes: vec![NodeId::from("tip")],
            ..MotionIssueThresholds::default()
        },
    };
    (document, request)
}

#[test]
fn aggregates_motion_findings_with_units_frames_and_uncertainty() {
    let (document, request) = flawed_collapse();
    let motion = diagnose_motion(&document, &request).expect("motion diagnostics");
    let thresholds = request.thresholds.clone();
    assert!(
        motion.issues.iter().any(
            |issue| issue.kind == avengine_animator_runtime::MotionIssueKind::GroundPenetration
        )
    );

    let report = aggregate_motion_report(&MotionReportRequest {
        motion,
        thresholds,
        frame_rate: Some(24.0),
        mesh: None,
        collisions: None,
        balance: None,
        arc_corner_ratio: Some(1.0),
        exceptions: vec![],
    })
    .expect("aggregate");

    assert_eq!(report.frame_rate, Some(24.0));
    assert_eq!(report.checks.len(), 9);
    let check = |name: MotionReportCheck| {
        report
            .checks
            .iter()
            .find(|row| row.check == name)
            .expect("check row")
    };
    assert!(matches!(
        check(MotionReportCheck::Support).availability,
        MotionCheckAvailability::NotConfigured { .. }
    ));
    assert!(matches!(
        check(MotionReportCheck::Loop).availability,
        MotionCheckAvailability::NotApplicable { .. }
    ));
    assert!(matches!(
        check(MotionReportCheck::MeshDistortion).availability,
        MotionCheckAvailability::NotConfigured { .. }
    ));
    assert_eq!(
        check(MotionReportCheck::GroundPenetration).availability,
        MotionCheckAvailability::Measured
    );

    let ground = report
        .findings
        .iter()
        .find(|finding| finding.check == MotionReportCheck::GroundPenetration)
        .expect("ground penetration finding");
    assert_eq!(ground.severity, IssueSeverity::Error);
    assert_eq!(ground.units, MotionReportUnits::RigUnits);
    assert_eq!(ground.threshold, Some(0.0));
    assert_eq!(ground.uncertainty_s, report.sample_dt_s);
    assert_eq!(ground.frame, Some((ground.time_s * 24.0).round() as u32));
    assert!(report.affected_frames.contains(&ground.frame.unwrap()));

    let speed = report
        .findings
        .iter()
        .find(|finding| finding.kind == "speed_spike")
        .expect("speed finding");
    assert_eq!(speed.units, MotionReportUnits::RigUnitsPerSecond);
    assert_eq!(speed.check, MotionReportCheck::Smoothness);
}

#[test]
fn intentional_exceptions_annotate_without_deleting_evidence() {
    let (document, request) = flawed_collapse();
    let motion = diagnose_motion(&document, &request).expect("motion diagnostics");
    let baseline = aggregate_motion_report(&MotionReportRequest {
        motion: motion.clone(),
        thresholds: MotionIssueThresholds::default(),
        frame_rate: None,
        mesh: None,
        collisions: None,
        balance: None,
        arc_corner_ratio: None,
        exceptions: vec![],
    })
    .expect("aggregate");

    let accepted = aggregate_motion_report(&MotionReportRequest {
        motion,
        thresholds: MotionIssueThresholds::default(),
        frame_rate: None,
        mesh: None,
        collisions: None,
        balance: None,
        arc_corner_ratio: None,
        exceptions: vec![MotionReportException {
            check: MotionReportCheck::Smoothness,
            kind: Some("speed_spike".to_owned()),
            node: Some(NodeId::from("arm")),
            from_s: 0.0,
            to_s: 1.0,
            reason: "authored accent".to_owned(),
            stylization: true,
        }],
    })
    .expect("aggregate");

    assert_eq!(accepted.findings.len(), baseline.findings.len());
    assert_eq!(accepted.intentional_finding_count, 1);
    let intended = accepted
        .findings
        .iter()
        .find(|finding| finding.intentional.is_some())
        .expect("accepted finding");
    assert_eq!(intended.kind, "speed_spike");
    assert_eq!(intended.node, Some(NodeId::from("arm")));
    assert_eq!(intended.severity, IssueSeverity::Warning);
    let matched = intended.intentional.as_ref().unwrap();
    assert!(matched.stylization);
    assert_eq!(matched.reason, "authored accent");
}

#[test]
fn aggregates_balance_collisions_mesh_and_arcs() {
    let (document, mut request) = flawed_collapse();
    request.thresholds = MotionIssueThresholds::default();
    let mut motion = diagnose_motion(&document, &request).expect("motion diagnostics");
    for node in &mut motion.nodes {
        if node.node == NodeId::from("tip") {
            node.path_turn.max_turn_rad = 1.25;
            node.path_turn.max_turn_time_s = 0.5;
            node.path_turn.corner_ratio = 0.9;
        }
    }

    let mesh = MeshTriangleDiagnosticsReport {
        clip: "limb_collapse".into(),
        looping: false,
        duration_s: motion.duration_s,
        sample_count: 2,
        sample_dt_s: motion.duration_s,
        samples_evaluated: 2,
        triangle_evaluations: 2,
        skipped_triangles: 0,
        collapsed_evaluations: 1,
        inverted_evaluations: 0,
        slots: vec![],
        issues: vec![MeshTriangleIssue {
            kind: MeshTriangleIssueKind::Collapsed,
            slot: "mesh".into(),
            attachment: "mesh".into(),
            triangle: 2,
            time_s: 0.5,
            signed_area_units2: 0.0,
            predicted_area_units2: Some(4.0),
            area_ratio: Some(0.0),
        }],
        truncated: false,
    };
    let collisions = MotionCollisionReport {
        sample_dt_s: 0.5,
        samples: vec![MotionCollisionSample {
            time_s: 0.5,
            intersections: vec![MeshSelfIntersection {
                first: MeshIntersectingTriangle {
                    slot: "arm".into(),
                    attachment: "arm".into(),
                    triangle: 0,
                    vertices: [0, 1, 2],
                },
                second: MeshIntersectingTriangle {
                    slot: "arm".into(),
                    attachment: "arm".into(),
                    triangle: 1,
                    vertices: [2, 1, 3],
                },
                region: vec![
                    Vec2::new(0.0, 0.0),
                    Vec2::new(1.0, 0.0),
                    Vec2::new(0.0, 1.0),
                ],
                overlap_area_units2: 1.5,
            }],
        }],
    };
    let balance = MotionBalanceReport {
        sample_dt_s: 0.5,
        samples: vec![
            MotionBalanceSample {
                time_s: 0.5,
                relation: BalanceRelation::Outside,
                signed_distance: -2.0,
            },
            MotionBalanceSample {
                time_s: 1.0,
                relation: BalanceRelation::Inside,
                signed_distance: 3.0,
            },
        ],
    };

    let report = aggregate_motion_report(&MotionReportRequest {
        motion,
        thresholds: MotionIssueThresholds::default(),
        frame_rate: Some(24.0),
        mesh: Some(mesh),
        collisions: Some(collisions),
        balance: Some(balance),
        arc_corner_ratio: Some(0.5),
        exceptions: vec![],
    })
    .expect("aggregate");

    for name in [
        MotionReportCheck::Collisions,
        MotionReportCheck::MeshDistortion,
        MotionReportCheck::Balance,
        MotionReportCheck::Arcs,
    ] {
        let row = report
            .checks
            .iter()
            .find(|row| row.check == name)
            .expect("check row");
        assert_eq!(
            row.availability,
            MotionCheckAvailability::Measured,
            "{name:?}"
        );
    }

    let mesh_finding = report
        .findings
        .iter()
        .find(|finding| finding.check == MotionReportCheck::MeshDistortion)
        .expect("mesh finding");
    assert_eq!(mesh_finding.kind, "mesh_collapsed");
    assert_eq!(
        mesh_finding.slot.as_ref().map(|slot| slot.as_str()),
        Some("mesh")
    );
    assert_eq!(mesh_finding.triangle, Some(2));
    assert_eq!(mesh_finding.units, MotionReportUnits::Dimensionless);

    let collision = report
        .findings
        .iter()
        .find(|finding| finding.check == MotionReportCheck::Collisions)
        .expect("collision finding");
    assert_eq!(collision.units, MotionReportUnits::SquareRigUnits);
    assert_eq!(collision.value, 1.5);
    assert_eq!(collision.uncertainty_s, 0.5);

    let balance_finding = report
        .findings
        .iter()
        .find(|finding| finding.check == MotionReportCheck::Balance)
        .expect("balance finding");
    assert_eq!(balance_finding.severity, IssueSeverity::Error);
    assert_eq!(balance_finding.value, -2.0);
    assert_eq!(balance_finding.frame, Some(12));

    let arc = report
        .findings
        .iter()
        .find(|finding| finding.check == MotionReportCheck::Arcs)
        .expect("arc finding");
    assert_eq!(arc.kind, "arc_corner");
    assert_eq!(arc.value, 0.9);
    assert_eq!(arc.threshold, Some(0.5));
    assert_eq!(arc.frame, Some(12));
}

#[test]
fn empty_supplied_series_is_unavailable_rather_than_clean() {
    let (document, request) = flawed_collapse();
    let motion = diagnose_motion(&document, &request).expect("motion diagnostics");
    let report = aggregate_motion_report(&MotionReportRequest {
        motion,
        thresholds: request.thresholds.clone(),
        frame_rate: None,
        mesh: None,
        collisions: Some(MotionCollisionReport {
            sample_dt_s: 0.0,
            samples: vec![],
        }),
        balance: Some(MotionBalanceReport {
            sample_dt_s: 0.0,
            samples: vec![],
        }),
        arc_corner_ratio: None,
        exceptions: vec![],
    })
    .expect("aggregate");

    for name in [MotionReportCheck::Collisions, MotionReportCheck::Balance] {
        let row = report
            .checks
            .iter()
            .find(|row| row.check == name)
            .expect("check row");
        assert!(
            matches!(
                row.availability,
                MotionCheckAvailability::Unavailable { .. }
            ),
            "{name:?}"
        );
        assert_eq!(row.finding_count, 0);
    }
}

#[test]
fn rejects_ambiguous_requests_and_caps_findings() {
    let (document, request) = flawed_collapse();
    let motion = diagnose_motion(&document, &request).expect("motion diagnostics");
    let base = MotionReportRequest {
        motion,
        thresholds: request.thresholds.clone(),
        frame_rate: Some(24.0),
        mesh: None,
        collisions: None,
        balance: None,
        arc_corner_ratio: None,
        exceptions: vec![],
    };

    let bad_rate = MotionReportRequest {
        frame_rate: Some(0.0),
        ..base.clone()
    };
    assert!(matches!(
        aggregate_motion_report(&bad_rate),
        Err(MotionReportError::InvalidFrameRate { .. })
    ));

    let bad_arc = MotionReportRequest {
        arc_corner_ratio: Some(1.5),
        ..base.clone()
    };
    assert!(matches!(
        aggregate_motion_report(&bad_arc),
        Err(MotionReportError::InvalidArcCornerRatio { .. })
    ));

    let bad_exception = MotionReportRequest {
        exceptions: vec![MotionReportException {
            check: MotionReportCheck::Support,
            kind: None,
            node: None,
            from_s: 1.0,
            to_s: 0.5,
            reason: "inverted".to_owned(),
            stylization: false,
        }],
        ..base
    };
    assert!(matches!(
        aggregate_motion_report(&bad_exception),
        Err(MotionReportError::InvalidException { .. })
    ));

    assert!(MAX_MOTION_REPORT_FINDINGS >= 64);
}
