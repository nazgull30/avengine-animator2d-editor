//! Regression checks for the shared pose diagnostics against the independent
//! mesh defect fixture.
//!
//! The fixture in `animator/mcp/tests/fixtures/mesh-defects` is authored for
//! the standalone checks, so these assertions pin the same document ids and
//! measured baselines from the Rust layer instead of re-deriving expectations
//! from the layer's own output. Each defect case is driven by its own bone, so
//! the healthy controls are the same pose with nothing crossing a threshold.

use avengine_animator_runtime::{
    MAX_POSE_DIAGNOSTIC_FINDINGS, PoseDefect, PoseDefectKind, PoseDiagnosticError,
    PoseDiagnosticOptions, PoseDiagnosticRequest, PoseDiagnosticThresholds, PoseSampleDiagnostics,
    SampleRequest, diagnose_pose_defects, evaluate_pose_defects_at, sample,
};
use avengine_animator_schema::AnimDocument;

const FIXTURE: &str = include_str!("../../../mcp/tests/fixtures/mesh-defects/defect_mesh.ron");

fn document() -> AnimDocument {
    AnimDocument::from_ron(FIXTURE).expect("mesh defect fixture parses and validates")
}

fn request(clip: &str, sample_count: u32) -> PoseDiagnosticRequest {
    PoseDiagnosticRequest {
        clip: clip.into(),
        pose: None,
        skin: "default".into(),
        sample_count,
        thresholds: PoseDiagnosticThresholds::default(),
        intersections: Default::default(),
        clipping: true,
    }
}

fn run_report(clip: &str, sample_count: u32) -> avengine_animator_runtime::PoseDiagnosticReport {
    diagnose_pose_defects(&document(), &request(clip, sample_count))
        .expect("pose diagnostics run on the fixture")
}

fn at(clip: &str, time_s: f64) -> PoseSampleDiagnostics {
    let document = document();
    let sampled = sample(
        &document,
        &SampleRequest {
            clip: Some(clip.into()),
            pose: None,
            skin: "default".into(),
            time_s,
        },
    )
    .expect("fixture clip samples");
    evaluate_pose_defects_at(&document, &sampled, None, &PoseDiagnosticOptions::default())
        .expect("pose diagnostics run")
}

fn findings<'a>(
    report: &'a avengine_animator_runtime::PoseDiagnosticReport,
    kind: PoseDefectKind,
) -> Vec<&'a PoseDefect> {
    report
        .findings
        .iter()
        .filter(|finding| finding.kind() == kind)
        .collect()
}

fn ids<'a>(findings: &'a [&'a PoseDefect]) -> Vec<&'a str> {
    findings.iter().map(|finding| finding.id()).collect()
}

fn distinct_ids<'a>(findings: &'a [&'a PoseDefect]) -> Vec<&'a str> {
    let mut ids = ids(findings);
    ids.sort_unstable();
    ids.dedup();
    ids
}

#[test]
fn rest_control_is_healthy() {
    let report = run_report("rest_control", 5);
    assert!(report.healthy, "rest pose must have no defects");
    assert_eq!(report.counts.total(), 0);
    assert!(report.findings.is_empty());
    assert!(!report.truncated);
    assert_eq!(report.samples_evaluated, 5);
    assert_eq!(report.sample_dt_s, 0.25);
}

#[test]
fn gap_reports_seam_and_controls() {
    let report = run_report("gap_open", 3);
    assert!(!report.healthy);
    let gaps = findings(&report, PoseDefectKind::Gap);
    assert_eq!(
        distinct_ids(&gaps),
        vec!["gap:gap:gap_mesh:1-4", "gap:gap:gap_mesh:2-7"]
    );
    // The seam defect stays the same stable id on every sample where it opens.
    let first = gaps[0];
    let PoseDefect::Gap {
        rest_distance_units,
        posed_distance_units,
        threshold_units,
        time_s,
        ..
    } = first
    else {
        unreachable!("kind filtered")
    };
    // The seam is closed at time zero and opens at the midpoint.
    assert_eq!(*time_s, 0.5);
    assert_eq!(*rest_distance_units, 0.0);
    assert!(
        (*posed_distance_units - 0.7885).abs() < 0.01,
        "measured seam {posed_distance_units} does not match the fixture baseline"
    );
    assert_eq!(*threshold_units, 0.5);
    assert!(
        !report
            .findings
            .iter()
            .any(|finding| finding.kind() == PoseDefectKind::Gap && finding.time_s() == 0.0)
    );

    let opened = at("gap_open", 1.0);
    assert_eq!(opened.counts.gap, 2);

    // The same seam on static bones stays sealed in every sample.
    assert!(
        !report.findings.iter().any(
            |finding| matches!(finding, PoseDefect::Gap { slot, .. } if slot.as_str() == "seal")
        )
    );
    assert!(
        !at("gap_open", 1.0).findings.iter().any(
            |finding| matches!(finding, PoseDefect::Gap { slot, .. } if slot.as_str() == "seal")
        )
    );
    // Rest control keeps every seam closed.
    assert_eq!(run_report("rest_control", 3).counts.gap, 0);
}

#[test]
fn detached_part_reports_growth_and_controls() {
    let report = run_report("detach_open", 3);
    let detached = findings(&report, PoseDefectKind::DetachedPart);
    assert_eq!(
        distinct_ids(&detached),
        vec!["detached:detach:detach_mesh:0-1"]
    );
    let last = detached.last().expect("detached finding");
    let PoseDefect::DetachedPart {
        rest_separation_units,
        posed_separation_units,
        growth_units,
        time_s,
        ..
    } = last
    else {
        unreachable!("kind filtered")
    };
    assert_eq!(*time_s, 1.0);
    assert!((*rest_separation_units - 2.0).abs() < 1e-9);
    assert!(
        (*posed_separation_units - 5.0259).abs() < 0.01,
        "posed separation {} does not match the fixture baseline",
        posed_separation_units
    );
    assert!(*growth_units > 3.0);
    // The sealed control (same island layout on static bones) never reports.
    assert!(
        !report
            .findings
            .iter()
            .any(|finding| matches!(finding, PoseDefect::DetachedPart { slot, .. } if slot.as_str() == "seal"))
    );
    assert_eq!(run_report("rest_control", 3).counts.detached_part, 0);
}

#[test]
fn clipping_reports_only_positive_overlap_above_the_limit() {
    let report = run_report("clip_overlap", 3);
    let clipping = findings(&report, PoseDefectKind::Clipping);
    assert!(!clipping.is_empty());
    let mut largest = 0.0f64;
    for finding in &clipping {
        let PoseDefect::Clipping {
            overlap_area_units2,
            threshold_units2,
            ..
        } = finding
        else {
            unreachable!("kind filtered")
        };
        assert!(overlap_area_units2 >= threshold_units2);
        largest = largest.max(*overlap_area_units2);
    }
    assert!(
        (largest - 0.2362).abs() < 0.01,
        "largest overlap {largest} does not match the fixture baseline"
    );
    // Adjacent body triangles of the finished pose stay separated.
    assert_eq!(run_report("rest_control", 3).counts.clipping, 0);
    assert_eq!(run_report("bend_moderate", 3).counts.clipping, 0);
    assert_eq!(run_report("twist_roll", 3).counts.clipping, 0);
}

#[test]
fn inverted_triangles_come_from_the_expected_cases() {
    let folded = run_report("fold_inverted", 3);
    let inverted = findings(&folded, PoseDefectKind::InvertedTriangle);
    assert_eq!(ids(&inverted), vec!["inverted:fold:fold_quad:0"]);
    let PoseDefect::InvertedTriangle {
        signed_area_units2,
        time_s,
        ..
    } = inverted[0]
    else {
        unreachable!("kind filtered")
    };
    assert_eq!(*time_s, 1.0);
    assert!(*signed_area_units2 < 0.0);

    let extreme = run_report("extreme_pose", 3);
    let extreme_inverted = findings(&extreme, PoseDefectKind::InvertedTriangle);
    assert!(
        extreme_inverted
            .iter()
            .any(|finding| matches!(finding, PoseDefect::InvertedTriangle { slot, .. } if slot.as_str() == "body")),
        "the extreme pose folds body triangles"
    );
    // The collapsed tip triangle is a collapse, not an inversion.
    assert!(
        !extreme_inverted
            .iter()
            .any(|finding| matches!(finding, PoseDefect::InvertedTriangle { slot, .. } if slot.as_str() == "tip"))
    );
}

#[test]
fn unstable_weights_need_a_hard_split_that_tears() {
    let report = run_report("unstable_weights", 3);
    let unstable = findings(&report, PoseDefectKind::UnstableWeights);
    // The whole hard weight boundary tears, so several edges share the case.
    assert!(ids(&unstable).contains(&"weights:hard:hard_mesh:1-2"));
    let last = unstable
        .iter()
        .rev()
        .find(|finding| finding.id() == "weights:hard:hard_mesh:1-2")
        .expect("edge 1-2 is reported at the end of the clip");
    let PoseDefect::UnstableWeights {
        weight_gradient,
        stretch_ratio,
        max_weight_gradient,
        max_stretch_ratio,
        time_s,
        ..
    } = last
    else {
        unreachable!("kind filtered")
    };
    assert_eq!(*time_s, 1.0);
    assert!((*weight_gradient - 2.0).abs() < 1e-9);
    assert!(
        (*stretch_ratio - 3.9588).abs() < 0.001,
        "stretch {stretch_ratio} does not match the fixture baseline"
    );
    assert_eq!(*max_weight_gradient, 1.5);
    assert_eq!(*max_stretch_ratio, 2.0);
    // The smooth body mesh under the same pose and the rest pose stay quiet.
    assert!(
        !report
            .findings
            .iter()
            .any(|finding| matches!(finding, PoseDefect::UnstableWeights { slot, .. } if slot.as_str() == "body"))
    );
    assert_eq!(run_report("rest_control", 3).counts.unstable_weights, 0);
    assert_eq!(run_report("bend_moderate", 3).counts.unstable_weights, 0);
}

#[test]
fn explicit_thresholds_relax_a_detector() {
    let document = document();
    let mut relaxed = request("gap_open", 3);
    relaxed.thresholds.max_gap_units = 2.0;
    let report = diagnose_pose_defects(&document, &relaxed).expect("relaxed gap run");
    assert_eq!(report.counts.gap, 0, "no seam reaches 2 units in this clip");

    let mut strict = request("gap_open", 3);
    strict.thresholds.max_gap_units = 0.1;
    let strict_report = diagnose_pose_defects(&document, &strict).expect("strict gap run");
    assert!(strict_report.counts.gap >= report.counts.gap);
    assert!(
        strict_report.counts.gap > 2,
        "a strict threshold catches the seam earlier"
    );
}

#[test]
fn reports_stay_bounded_and_counts_stay_complete() {
    let mut request = request("clip_overlap", 64);
    request.thresholds.min_overlap_area_units2 = 0.0;
    let report = diagnose_pose_defects(&document(), &request).expect("dense clipping run");
    assert!(report.findings.len() <= MAX_POSE_DIAGNOSTIC_FINDINGS);
    assert!(report.counts.clipping > report.findings.len() as u64);
    assert!(report.truncated);
    assert!(report.counts.clipping > MAX_POSE_DIAGNOSTIC_FINDINGS as u64);
    assert!(
        report
            .findings
            .iter()
            .all(|finding| finding.kind() == PoseDefectKind::Clipping)
    );
    // Distinct ids repeat across samples: the id names the defect location and
    // `time_s` names the sample, so a bounded list never invents a new defect.
    let mut distinct: Vec<&str> = report.findings.iter().map(PoseDefect::id).collect();
    distinct.sort_unstable();
    distinct.dedup();
    assert!(distinct.len() < report.findings.len());
}

#[test]
fn grid_report_matches_the_single_pose_evaluation() {
    let document = document();
    let report = run_report("gap_open", 3);
    let posed = sample(
        &document,
        &SampleRequest {
            clip: Some("gap_open".into()),
            pose: None,
            skin: "default".into(),
            time_s: 1.0,
        },
    )
    .expect("samples");
    let single =
        evaluate_pose_defects_at(&document, &posed, None, &PoseDiagnosticOptions::default())
            .expect("single pose diagnostics");
    let expected = report
        .findings
        .iter()
        .filter(|finding| finding.time_s() == 1.0)
        .cloned()
        .collect::<Vec<_>>();
    assert_eq!(single.findings, expected);
    assert!(single.healthy() == false);
}

#[test]
fn invalid_requests_are_explicit() {
    let document = document();
    let mut unknown_clip = request("rest_control", 3);
    unknown_clip.clip = "missing".into();
    assert!(matches!(
        diagnose_pose_defects(&document, &unknown_clip),
        Err(PoseDiagnosticError::UnknownClip { .. })
    ));

    let mut unknown_skin = request("rest_control", 3);
    unknown_skin.skin = "missing".into();
    assert!(matches!(
        diagnose_pose_defects(&document, &unknown_skin),
        Err(PoseDiagnosticError::UnknownSkin { .. })
    ));

    let zero_samples = request("rest_control", 0);
    assert!(matches!(
        diagnose_pose_defects(&document, &zero_samples),
        Err(PoseDiagnosticError::InvalidSampleCount { .. })
    ));

    let mut negative = request("rest_control", 3);
    negative.thresholds.max_gap_units = -1.0;
    assert!(matches!(
        diagnose_pose_defects(&document, &negative),
        Err(PoseDiagnosticError::InvalidThreshold { .. })
    ));

    let mut not_finite = request("rest_control", 3);
    not_finite.thresholds.max_stretch_ratio = f64::NAN;
    assert!(matches!(
        diagnose_pose_defects(&document, &not_finite),
        Err(PoseDiagnosticError::InvalidThreshold { .. })
    ));
}

#[test]
fn healthy_controls_share_the_defect_pose() {
    // Every case clip reports only the slot that owns the defect; healthy
    // sibling meshes in the same pose stay clean.
    let cases = [
        ("bend_moderate", "body"),
        ("twist_roll", "sleeve"),
        ("gap_open", "seal"),
        ("detach_open", "seal"),
        ("unstable_weights", "body"),
    ];
    for (clip, control_slot) in cases {
        let report = run_report(clip, 5);
        for finding in &report.findings {
            match finding {
                PoseDefect::Gap { slot, .. }
                | PoseDefect::DetachedPart { slot, .. }
                | PoseDefect::InvertedTriangle { slot, .. }
                | PoseDefect::UnstableWeights { slot, .. } => assert_ne!(
                    slot.as_str(),
                    control_slot,
                    "healthy control {control_slot} reported a defect in {clip}"
                ),
                PoseDefect::Clipping { first, second, .. } => {
                    assert_ne!(first.slot.as_str(), control_slot);
                    assert_ne!(second.slot.as_str(), control_slot);
                }
            }
        }
    }
}
