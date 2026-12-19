//! Aggregated motion-quality report built from the existing diagnostics.
//!
//! Each check already has its own read-only API: [`crate::diagnose_motion`]
//! reports support contacts, loop seams, joint limits, smoothness spikes and
//! ground penetration; [`crate::diagnose_mesh_triangles`] reports mesh
//! distortion; [`crate::evaluate_balance_at`] reports support balance; and
//! [`crate::mesh_self_intersections`] reports posed collisions. This module
//! does not resample or recompute them. It normalizes their findings into one
//! deterministic list with a check category, severity, unit, affected frame,
//! timing uncertainty and an optional intentional exception.
//!
//! A check that was not run is never silently treated as clean. Every category
//! appears in [`MotionReport::checks`] with a
//! [`MotionCheckAvailability`] that says whether it was measured, not
//! configured, not applicable or unavailable, and why. The aggregated report
//! keeps measured findings that a caller accepts as intentional instead of
//! deleting them: the evidence and the artistic decision stay in the same
//! report.
//!
//! See `README.md` in this crate for the aggregation contract.

use std::collections::BTreeSet;
use std::fmt;

use avengine_animator_schema::{AttachmentId, ClipId, NodeId, SlotId};
use serde::{Deserialize, Serialize};

use crate::{
    BalanceRelation, IssueSeverity, MeshSelfIntersection, MeshTriangleDiagnosticsReport,
    MeshTriangleIssueKind, MotionDiagnosticsReport, MotionIssueKind, MotionIssueThresholds,
};

/// Maximum number of findings one aggregated report carries.
///
/// Findings are ordered deterministically before the cap is applied. The
/// per-check counts in [`MotionCheckReport`] stay complete, and
/// [`MotionReport::truncated`] is `true` when the list dropped findings.
pub const MAX_MOTION_REPORT_FINDINGS: usize = 256;

/// One aggregated motion-quality check.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MotionReportCheck {
    /// Explicit contact windows and their sliding tolerance.
    Support,
    /// Loop pose and velocity continuity at the seam.
    Loop,
    /// Authored and configured local joint limits, including detached or
    /// stretched parent-child segments.
    JointLimits,
    /// World speed, rotation and jerk limits.
    Smoothness,
    /// Positive-area posed mesh self-intersections.
    Collisions,
    /// Collapsed or inverted evaluated mesh triangles.
    MeshDistortion,
    /// Projected center of mass outside the support region.
    Balance,
    /// World path corners distinguished from smooth arcs.
    Arcs,
    /// Listed nodes at or below an explicit floor.
    GroundPenetration,
}

impl MotionReportCheck {
    /// Stable machine name, matching the serialized JSON string.
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Support => "support",
            Self::Loop => "loop",
            Self::JointLimits => "joint_limits",
            Self::Smoothness => "smoothness",
            Self::Collisions => "collisions",
            Self::MeshDistortion => "mesh_distortion",
            Self::Balance => "balance",
            Self::Arcs => "arcs",
            Self::GroundPenetration => "ground_penetration",
        }
    }

    const fn order(self) -> u8 {
        match self {
            Self::Support => 0,
            Self::Loop => 1,
            Self::JointLimits => 2,
            Self::Smoothness => 3,
            Self::Collisions => 4,
            Self::MeshDistortion => 5,
            Self::Balance => 6,
            Self::Arcs => 7,
            Self::GroundPenetration => 8,
        }
    }
}

/// Unit of an aggregated finding value.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MotionReportUnits {
    /// Rig (document) units.
    RigUnits,
    /// Rig units per second.
    RigUnitsPerSecond,
    /// Rig units per second cubed.
    RigUnitsPerSecondCubed,
    /// Radians.
    Radians,
    /// Radians per second.
    RadiansPerSecond,
    /// Square rig units.
    SquareRigUnits,
    /// Dimensionless ratio.
    Dimensionless,
}

impl MotionReportUnits {
    /// Stable machine name, matching the serialized JSON string. The enum's
    /// `snake_case` serde encoding is the single spelling: it is what every
    /// report field carries, so this accessor agrees with the wire value
    /// instead of inventing a second abbreviation.
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::RigUnits => "rig_units",
            Self::RigUnitsPerSecond => "rig_units_per_second",
            Self::RigUnitsPerSecondCubed => "rig_units_per_second_cubed",
            Self::Radians => "radians",
            Self::RadiansPerSecond => "radians_per_second",
            Self::SquareRigUnits => "square_rig_units",
            Self::Dimensionless => "dimensionless",
        }
    }
}

/// Whether a check produced a measured result and why not when it did not.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum MotionCheckAvailability {
    /// The check ran and its findings are complete up to the configured caps.
    Measured,
    /// The check needs explicit authoring input the request did not supply,
    /// for example a floor, a contact window or an arc threshold.
    NotConfigured {
        /// Why the check had nothing to measure.
        reason: String,
    },
    /// The check cannot apply to this clip, for example a loop seam on a
    /// non-looping clip.
    NotApplicable {
        /// Why the check cannot apply.
        reason: String,
    },
    /// The check was requested but its input could not be produced, so a clean
    /// result must not be inferred.
    Unavailable {
        /// What was missing and how the caller can supply it.
        reason: String,
    },
}

/// Per-category coverage and finding counts for one aggregated report.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MotionCheckReport {
    pub check: MotionReportCheck,
    pub availability: MotionCheckAvailability,
    /// Findings in this category before the report-wide cap was applied.
    pub finding_count: usize,
}

/// Caller-supplied collisions for one sampled clip time.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MotionCollisionSample {
    /// Clip time the colliding pose was evaluated at, seconds.
    pub time_s: f64,
    /// Positive-area overlaps at this pose, in
    /// [`crate::mesh_self_intersections`] order.
    pub intersections: Vec<MeshSelfIntersection>,
}

/// Collision results the caller already measured from posed mesh geometry.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MotionCollisionReport {
    /// Spacing of the sampled collision poses, seconds; drives timing
    /// uncertainty.
    pub sample_dt_s: f64,
    /// Samples in ascending time order.
    pub samples: Vec<MotionCollisionSample>,
}

/// Balance relation measured at one clip time.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MotionBalanceSample {
    /// Clip time the relation was evaluated at, seconds.
    pub time_s: f64,
    /// Relation of the projected center of mass to the support region.
    pub relation: BalanceRelation,
    /// Signed distance with the same convention as
    /// [`crate::BalanceReport::signed_distance`].
    pub signed_distance: f64,
}

/// Balance results the caller already measured from evaluated poses.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MotionBalanceReport {
    /// Spacing of the sampled poses, seconds; drives timing uncertainty.
    pub sample_dt_s: f64,
    /// Samples in ascending time order.
    pub samples: Vec<MotionBalanceSample>,
}

/// A declared intentional deviation from a check.
///
/// Exceptions never remove evidence. A matching finding keeps its severity and
/// measured value and carries [`MotionReportExceptionMatch`], so a reviewer can
/// tell a stylized accent from an unaccepted defect.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MotionReportException {
    /// Check the exception applies to.
    pub check: MotionReportCheck,
    /// Optional source finding kind, for example `speed_spike`. `None` accepts
    /// every kind in `check`.
    #[serde(default)]
    pub kind: Option<String>,
    /// Optional node the exception applies to. `None` accepts every node.
    #[serde(default)]
    pub node: Option<NodeId>,
    /// Inclusive start of the accepted interval, clip seconds.
    pub from_s: f64,
    /// Inclusive end of the accepted interval, clip seconds.
    pub to_s: f64,
    /// Why the deviation is intentional.
    pub reason: String,
    /// `true` when the exception records deliberate stylization rather than an
    /// accepted technical compromise.
    #[serde(default)]
    pub stylization: bool,
}

/// The exception that accepted one finding.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MotionReportExceptionMatch {
    pub reason: String,
    pub stylization: bool,
}

/// One normalized finding across all checks.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MotionReportFinding {
    pub check: MotionReportCheck,
    /// Source finding kind, stable across releases.
    pub kind: String,
    pub severity: IssueSeverity,
    /// Skeleton node, present for motion, joint-limit, balance and arc checks.
    #[serde(default)]
    pub node: Option<NodeId>,
    /// Mesh slot, present for mesh distortion and collision findings.
    #[serde(default)]
    pub slot: Option<SlotId>,
    /// Canonical mesh attachment, present for mesh findings.
    #[serde(default)]
    pub attachment: Option<AttachmentId>,
    /// Triangle index in the evaluated drawable, present for mesh findings.
    #[serde(default)]
    pub triangle: Option<u32>,
    /// Earliest clip time attaining the reported value, seconds.
    pub time_s: f64,
    /// Nearest frame at the requested frame rate; `None` without a frame rate.
    #[serde(default)]
    pub frame: Option<u32>,
    /// Measured value in [`Self::units`].
    pub value: f64,
    /// Configured limit or authored boundary, when the check has one.
    #[serde(default)]
    pub threshold: Option<f64>,
    pub units: MotionReportUnits,
    /// Half-open timing window implied by the sampling grid, seconds. Zero for
    /// exact seam and authored-limit checks.
    pub uncertainty_s: f64,
    /// Set only when a declared exception accepts this finding.
    #[serde(default)]
    pub intentional: Option<MotionReportExceptionMatch>,
}

/// Everything the aggregation needs. Reports are supplied by the caller so the
/// module never resamples the document.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MotionReportRequest {
    /// Motion diagnostics for one clip.
    pub motion: MotionDiagnosticsReport,
    /// Thresholds that produced [`Self::motion`]. They do not change measured
    /// findings; they tell the aggregation which motion checks were configured,
    /// so an opt-in check that did not run is reported as not configured rather
    /// than clean. Pass the same thresholds as the motion request.
    #[serde(default)]
    pub thresholds: MotionIssueThresholds,
    /// Optional frame rate used to report nearest affected frames.
    #[serde(default)]
    pub frame_rate: Option<f64>,
    /// Optional mesh triangle report from [`crate::diagnose_mesh_triangles`].
    #[serde(default)]
    pub mesh: Option<MeshTriangleDiagnosticsReport>,
    /// Optional posed mesh collision samples from
    /// [`crate::mesh_self_intersections`].
    #[serde(default)]
    pub collisions: Option<MotionCollisionReport>,
    /// Optional per-sample balance relations from
    /// [`crate::evaluate_balance_at`].
    #[serde(default)]
    pub balance: Option<MotionBalanceReport>,
    /// Optional inclusive corner-ratio ceiling for the arcs check. A path turn
    /// ratio above it becomes an `arc_corner` finding; absent disables the
    /// check and leaves the measured turn metrics in the motion report.
    #[serde(default)]
    pub arc_corner_ratio: Option<f64>,
    /// Declared intentional deviations, matched in request order.
    #[serde(default)]
    pub exceptions: Vec<MotionReportException>,
}

/// Complete deterministic aggregated motion-quality report.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MotionReport {
    pub clip: ClipId,
    pub duration_s: f64,
    pub looping: bool,
    pub sample_count: u32,
    pub sample_dt_s: f64,
    #[serde(default)]
    pub frame_rate: Option<f64>,
    /// One entry per check, in [`MotionReportCheck`] order.
    pub checks: Vec<MotionCheckReport>,
    /// Ordered by time, then check, kind and node.
    pub findings: Vec<MotionReportFinding>,
    /// Nearest frames with at least one surviving finding, ascending.
    pub affected_frames: Vec<u32>,
    /// Findings accepted by a declared exception, within the capped list.
    pub intentional_finding_count: usize,
    /// `true` when the aggregated list dropped findings at
    /// [`MAX_MOTION_REPORT_FINDINGS`].
    pub truncated: bool,
    /// `true` when a supplied source report was itself truncated.
    pub source_truncated: bool,
}

/// Why an aggregated report could not be built.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum MotionReportError {
    /// The optional frame rate must be finite and greater than zero.
    InvalidFrameRate { frame_rate: f64 },
    /// The optional arc ceiling must be finite and within `[0, 1]`.
    InvalidArcCornerRatio { ratio: f64 },
    /// An exception has non-finite bounds, an inverted interval or no reason.
    InvalidException { index: usize, reason: String },
    /// A collision or balance sample time or spacing is not finite, or the
    /// sample times are not strictly ascending.
    InvalidSampleSeries { source: String, reason: String },
}

impl fmt::Display for MotionReportError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidFrameRate { frame_rate } => {
                write!(
                    f,
                    "frame rate {frame_rate} must be finite and greater than zero"
                )
            }
            Self::InvalidArcCornerRatio { ratio } => {
                write!(
                    f,
                    "arc corner ratio {ratio} must be finite and within [0, 1]"
                )
            }
            Self::InvalidException { index, reason } => {
                write!(f, "exception {index} is invalid: {reason}")
            }
            Self::InvalidSampleSeries { source, reason } => {
                write!(f, "{source} sample series is invalid: {reason}")
            }
        }
    }
}

impl std::error::Error for MotionReportError {}

struct DraftFinding {
    finding: MotionReportFinding,
}

impl DraftFinding {
    fn new(
        check: MotionReportCheck,
        kind: impl Into<String>,
        severity: IssueSeverity,
        time_s: f64,
        value: f64,
        units: MotionReportUnits,
        uncertainty_s: f64,
    ) -> Self {
        Self {
            finding: MotionReportFinding {
                check,
                kind: kind.into(),
                severity,
                node: None,
                slot: None,
                attachment: None,
                triangle: None,
                time_s,
                frame: None,
                value,
                threshold: None,
                units,
                uncertainty_s,
                intentional: None,
            },
        }
    }

    fn node(mut self, node: NodeId) -> Self {
        self.finding.node = Some(node);
        self
    }

    fn threshold(mut self, threshold: f64) -> Self {
        self.finding.threshold = Some(threshold);
        self
    }
}

fn motion_issue_target(
    kind: MotionIssueKind,
) -> (MotionReportCheck, &'static str, MotionReportUnits) {
    match kind {
        MotionIssueKind::FootSlide => (
            MotionReportCheck::Support,
            "foot_slide",
            MotionReportUnits::RigUnits,
        ),
        MotionIssueKind::LoopGap => (
            MotionReportCheck::Loop,
            "loop_gap",
            MotionReportUnits::RigUnits,
        ),
        MotionIssueKind::LoopVelocity => (
            MotionReportCheck::Loop,
            "loop_velocity",
            MotionReportUnits::RigUnitsPerSecond,
        ),
        MotionIssueKind::JointBreak => (
            MotionReportCheck::JointLimits,
            "joint_break",
            MotionReportUnits::RigUnits,
        ),
        MotionIssueKind::SegmentStretch => (
            MotionReportCheck::JointLimits,
            "segment_stretch",
            MotionReportUnits::Dimensionless,
        ),
        MotionIssueKind::SpeedSpike => (
            MotionReportCheck::Smoothness,
            "speed_spike",
            MotionReportUnits::RigUnitsPerSecond,
        ),
        MotionIssueKind::RotationSpike => (
            MotionReportCheck::Smoothness,
            "rotation_spike",
            MotionReportUnits::RadiansPerSecond,
        ),
        MotionIssueKind::JerkSpike => (
            MotionReportCheck::Smoothness,
            "jerk_spike",
            MotionReportUnits::RigUnitsPerSecondCubed,
        ),
        MotionIssueKind::GroundPenetration => (
            MotionReportCheck::GroundPenetration,
            "ground_penetration",
            MotionReportUnits::RigUnits,
        ),
    }
}

fn validate_series(
    source: &str,
    sample_dt_s: f64,
    times: impl Iterator<Item = f64>,
) -> Result<(), MotionReportError> {
    if !sample_dt_s.is_finite() || sample_dt_s < 0.0 {
        return Err(MotionReportError::InvalidSampleSeries {
            source: source.to_owned(),
            reason: "sample spacing must be finite and non-negative".to_owned(),
        });
    }
    let mut previous = None;
    for time_s in times {
        if !time_s.is_finite() || time_s < 0.0 {
            return Err(MotionReportError::InvalidSampleSeries {
                source: source.to_owned(),
                reason: "sample time must be finite and non-negative".to_owned(),
            });
        }
        if previous.is_some_and(|value| time_s <= value) {
            return Err(MotionReportError::InvalidSampleSeries {
                source: source.to_owned(),
                reason: "sample times must be strictly ascending".to_owned(),
            });
        }
        previous = Some(time_s);
    }
    Ok(())
}

/// Aggregate already-measured diagnostics into one deterministic report.
///
/// The function is pure: it never samples a document and never recomputes a
/// check. It validates the optional frame rate, arc ceiling, sample series and
/// exception intervals, normalizes every supplied finding, annotates accepted
/// exceptions and applies [`MAX_MOTION_REPORT_FINDINGS`].
///
/// # Errors
///
/// Returns [`MotionReportError`] when a request value would make the report
/// ambiguous: a non-positive frame rate, an arc ceiling outside `[0, 1]`, an
/// invalid exception or a malformed collision/balance series.
pub fn aggregate_motion_report(
    request: &MotionReportRequest,
) -> Result<MotionReport, MotionReportError> {
    if let Some(frame_rate) = request.frame_rate
        && (!frame_rate.is_finite() || frame_rate <= 0.0)
    {
        return Err(MotionReportError::InvalidFrameRate { frame_rate });
    }
    if let Some(ratio) = request.arc_corner_ratio
        && (!ratio.is_finite() || !(0.0..=1.0).contains(&ratio))
    {
        return Err(MotionReportError::InvalidArcCornerRatio { ratio });
    }
    for (index, exception) in request.exceptions.iter().enumerate() {
        if !exception.from_s.is_finite() || !exception.to_s.is_finite() {
            return Err(MotionReportError::InvalidException {
                index,
                reason: "bounds must be finite".to_owned(),
            });
        }
        if exception.from_s > exception.to_s {
            return Err(MotionReportError::InvalidException {
                index,
                reason: "from_s must not be greater than to_s".to_owned(),
            });
        }
        if exception.reason.trim().is_empty() {
            return Err(MotionReportError::InvalidException {
                index,
                reason: "reason must not be empty".to_owned(),
            });
        }
    }

    let motion = &request.motion;
    let mut drafts: Vec<DraftFinding> = Vec::new();

    for issue in &motion.issues {
        let (check, kind, units) = motion_issue_target(issue.kind);
        let uncertainty_s = if matches!(
            issue.kind,
            MotionIssueKind::LoopGap | MotionIssueKind::LoopVelocity
        ) {
            0.0
        } else {
            motion.sample_dt_s
        };
        let mut draft = DraftFinding::new(
            check,
            kind,
            issue.severity,
            issue.time_s,
            issue.value,
            units,
            uncertainty_s,
        )
        .node(issue.node.clone());
        draft = draft.threshold(issue.threshold);
        drafts.push(draft);
    }

    for limit in &motion.joint_limits {
        for violation in &limit.violations {
            let draft = DraftFinding::new(
                MotionReportCheck::JointLimits,
                "joint_limit",
                IssueSeverity::Error,
                violation.time_s,
                violation.deviation_rad,
                MotionReportUnits::Radians,
                motion.sample_dt_s,
            )
            .node(limit.node.clone())
            .threshold(0.0);
            drafts.push(draft);
        }
    }

    if let Some(ceiling) = request.arc_corner_ratio {
        for node in &motion.nodes {
            let turn = node.path_turn;
            if turn.corner_ratio > ceiling {
                drafts.push(
                    DraftFinding::new(
                        MotionReportCheck::Arcs,
                        "arc_corner",
                        IssueSeverity::Warning,
                        turn.max_turn_time_s,
                        turn.corner_ratio,
                        MotionReportUnits::Dimensionless,
                        motion.sample_dt_s,
                    )
                    .node(node.node.clone())
                    .threshold(ceiling),
                );
            }
        }
    }

    if let Some(mesh) = &request.mesh {
        for issue in &mesh.issues {
            let kind = match issue.kind {
                MeshTriangleIssueKind::Collapsed => "mesh_collapsed",
                MeshTriangleIssueKind::Inverted => "mesh_inverted",
            };
            let mut draft = DraftFinding::new(
                MotionReportCheck::MeshDistortion,
                kind,
                IssueSeverity::Warning,
                issue.time_s,
                issue.area_ratio.unwrap_or(issue.signed_area_units2.abs()),
                if issue.area_ratio.is_some() {
                    MotionReportUnits::Dimensionless
                } else {
                    MotionReportUnits::SquareRigUnits
                },
                mesh.sample_dt_s,
            );
            draft.finding.slot = Some(issue.slot.clone());
            draft.finding.attachment = Some(issue.attachment.clone());
            draft.finding.triangle = Some(issue.triangle);
            drafts.push(draft);
        }
    }

    if let Some(collisions) = &request.collisions {
        validate_series(
            "collision",
            collisions.sample_dt_s,
            collisions.samples.iter().map(|sample| sample.time_s),
        )?;
        for sample in &collisions.samples {
            for intersection in &sample.intersections {
                let mut draft = DraftFinding::new(
                    MotionReportCheck::Collisions,
                    "mesh_self_intersection",
                    IssueSeverity::Warning,
                    sample.time_s,
                    intersection.overlap_area_units2,
                    MotionReportUnits::SquareRigUnits,
                    collisions.sample_dt_s,
                );
                draft.finding.slot = Some(intersection.first.slot.clone());
                draft.finding.attachment = Some(intersection.first.attachment.clone());
                draft.finding.triangle = Some(intersection.first.triangle);
                drafts.push(draft);
            }
        }
    }

    if let Some(balance) = &request.balance {
        validate_series(
            "balance",
            balance.sample_dt_s,
            balance.samples.iter().map(|sample| sample.time_s),
        )?;
        for sample in &balance.samples {
            if sample.relation == BalanceRelation::Outside {
                drafts.push(
                    DraftFinding::new(
                        MotionReportCheck::Balance,
                        "balance_outside",
                        IssueSeverity::Error,
                        sample.time_s,
                        sample.signed_distance,
                        MotionReportUnits::RigUnits,
                        balance.sample_dt_s,
                    )
                    .threshold(0.0),
                );
            }
        }
    }

    for draft in &mut drafts {
        draft.finding.frame = request
            .frame_rate
            .map(|rate| (draft.finding.time_s * rate).round() as u32);
        let matched = request.exceptions.iter().find(|exception| {
            exception.check == draft.finding.check
                && exception
                    .kind
                    .as_ref()
                    .is_none_or(|kind| kind == &draft.finding.kind)
                && exception
                    .node
                    .as_ref()
                    .is_none_or(|node| Some(node) == draft.finding.node.as_ref())
                && draft.finding.time_s >= exception.from_s
                && draft.finding.time_s <= exception.to_s
        });
        if let Some(exception) = matched {
            draft.finding.intentional = Some(MotionReportExceptionMatch {
                reason: exception.reason.clone(),
                stylization: exception.stylization,
            });
        }
    }

    let mut check_counts = [0usize; 9];
    for draft in &drafts {
        check_counts[draft.finding.check.order() as usize] += 1;
    }

    drafts.sort_by(|a, b| {
        a.finding
            .time_s
            .total_cmp(&b.finding.time_s)
            .then(a.finding.check.order().cmp(&b.finding.check.order()))
            .then_with(|| a.finding.kind.cmp(&b.finding.kind))
            .then_with(|| a.finding.node.cmp(&b.finding.node))
    });

    let truncated = drafts.len() > MAX_MOTION_REPORT_FINDINGS;
    drafts.truncate(MAX_MOTION_REPORT_FINDINGS);
    let intentional_finding_count = drafts
        .iter()
        .filter(|draft| draft.finding.intentional.is_some())
        .count();
    let affected_frames: Vec<u32> = drafts
        .iter()
        .filter_map(|draft| draft.finding.frame)
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();
    let findings: Vec<MotionReportFinding> =
        drafts.into_iter().map(|draft| draft.finding).collect();

    let thresholds = &request.thresholds;
    let support_configured = !motion.contacts.is_empty();
    let joint_limits_configured = !motion.joint_limits.is_empty()
        || thresholds.joint_break_units.is_some()
        || !motion.segment_stretches.is_empty();
    let smoothness_configured = thresholds.speed_units_per_s.is_some()
        || thresholds.rotation_rad_per_s.is_some()
        || thresholds.jerk_units_per_s3.is_some();
    let floor_configured =
        thresholds.ground_y_units.is_some() && !thresholds.ground_nodes.is_empty();

    let mut checks = Vec::with_capacity(9);
    let mut push = |check: MotionReportCheck, availability: MotionCheckAvailability| {
        checks.push(MotionCheckReport {
            check,
            availability,
            finding_count: check_counts[check.order() as usize],
        });
    };
    push(
        MotionReportCheck::Support,
        if support_configured {
            MotionCheckAvailability::Measured
        } else {
            MotionCheckAvailability::NotConfigured {
                reason: "no explicit contact windows were supplied".to_owned(),
            }
        },
    );
    push(
        MotionReportCheck::Loop,
        if motion.looping {
            MotionCheckAvailability::Measured
        } else {
            MotionCheckAvailability::NotApplicable {
                reason: "the clip does not loop".to_owned(),
            }
        },
    );
    push(
        MotionReportCheck::JointLimits,
        if joint_limits_configured {
            MotionCheckAvailability::Measured
        } else {
            MotionCheckAvailability::NotConfigured {
                reason: "no joint limits or segment tolerances were supplied".to_owned(),
            }
        },
    );
    push(
        MotionReportCheck::Smoothness,
        if smoothness_configured {
            MotionCheckAvailability::Measured
        } else {
            MotionCheckAvailability::NotConfigured {
                reason: "no speed, rotation or jerk threshold was supplied".to_owned(),
            }
        },
    );
    push(
        MotionReportCheck::Collisions,
        match &request.collisions {
            Some(report) if report.samples.is_empty() => MotionCheckAvailability::Unavailable {
                reason: "the collision report contains no evaluated poses".to_owned(),
            },
            Some(_) => MotionCheckAvailability::Measured,
            None => MotionCheckAvailability::NotConfigured {
                reason: "no posed collision samples were supplied".to_owned(),
            },
        },
    );
    push(
        MotionReportCheck::MeshDistortion,
        match &request.mesh {
            Some(report) if report.sample_count == 0 => MotionCheckAvailability::Unavailable {
                reason: "the mesh triangle report evaluated no samples".to_owned(),
            },
            Some(_) => MotionCheckAvailability::Measured,
            None => MotionCheckAvailability::NotConfigured {
                reason: "no mesh triangle report was supplied".to_owned(),
            },
        },
    );
    push(
        MotionReportCheck::Balance,
        match &request.balance {
            Some(report) if report.samples.is_empty() => MotionCheckAvailability::Unavailable {
                reason: "the balance report contains no evaluated poses".to_owned(),
            },
            Some(_) => MotionCheckAvailability::Measured,
            None => MotionCheckAvailability::NotConfigured {
                reason: "no balance samples were supplied".to_owned(),
            },
        },
    );
    push(
        MotionReportCheck::Arcs,
        if request.arc_corner_ratio.is_some() {
            MotionCheckAvailability::Measured
        } else {
            MotionCheckAvailability::NotConfigured {
                reason: "no arc corner-ratio ceiling was supplied".to_owned(),
            }
        },
    );
    push(
        MotionReportCheck::GroundPenetration,
        if floor_configured {
            MotionCheckAvailability::Measured
        } else {
            MotionCheckAvailability::NotConfigured {
                reason: "no explicit floor and ground nodes were supplied".to_owned(),
            }
        },
    );

    let source_truncated =
        motion.truncated || request.mesh.as_ref().is_some_and(|mesh| mesh.truncated);

    Ok(MotionReport {
        clip: motion.clip.clone(),
        duration_s: motion.duration_s,
        looping: motion.looping,
        sample_count: motion.sample_count,
        sample_dt_s: motion.sample_dt_s,
        frame_rate: request.frame_rate,
        checks,
        findings,
        affected_frames,
        intentional_finding_count,
        truncated,
        source_truncated,
    })
}
