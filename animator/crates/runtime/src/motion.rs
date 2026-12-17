//! Read-only motion diagnostics for validated animator clips.
//!
//! The API samples a clip through the shared [`sample`] function on a uniform
//! time grid and reports compact, serializable per-node world velocity,
//! acceleration and jerk peaks and component bounds, discrete path-turn
//! metrics, loop pose gaps, explicit contact sliding and optional local joint
//! angle limit deviations. Diagnostics never mutate the input document. Contact
//! windows and joint limits are supplied explicitly by the caller; no contact is
//! inferred from node or slot names.
//!
//! On top of the metric rows the same request may carry optional issue
//! thresholds (`thresholds`). Configured limits turn the metrics into a
//! bounded, deterministic list of actionable [`DiagnosticIssue`] findings; a
//! default request configures no limit and therefore reports no finding.
//!
//! See `README.md` in this crate for the full diagnostic contract.

use std::collections::HashSet;
use std::fmt;

use avengine_animator_schema::{
    AnimDocument, ClipId, ConstraintId, ConstraintKind, NodeId, PoseId, SkinId, Vec2,
};
use serde::{Deserialize, Serialize};

use crate::{
    Affine2, NodeSample, SampleError, SampleRequest, compose_world, effective_rotation_limits_at,
    sample,
};

/// Minimum uniform sample count: two intervals are needed for acceleration.
pub const MIN_MOTION_SAMPLES: u32 = 3;
/// Maximum total sampler evaluations one diagnostics request may perform.
/// Each uniform grid sample costs one evaluation; each contact window costs two
/// additional evaluations for its exact start and end boundaries.
pub const MAX_MOTION_SAMPLES: u32 = 4096;

/// Maximum number of [`DiagnosticIssue`] entries one report carries.
///
/// Findings are ordered deterministically before the cap is applied; a report
/// that dropped further findings sets `truncated` to `true`.
pub const MAX_MOTION_ISSUES: usize = 64;

/// Diagnostic request for one clip.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MotionDiagnosticsRequest {
    /// Clip whose authored timeline `[0, duration_s]` is diagnosed.
    pub clip: ClipId,
    /// Optional named pose applied before the clip overlay.
    pub pose: Option<PoseId>,
    /// Active skin used for sampling (motion itself only uses node transforms).
    pub skin: SkinId,
    /// Number of uniform grid samples across `[0, duration_s]`, inclusive.
    /// Must be in `MIN_MOTION_SAMPLES..=MAX_MOTION_SAMPLES`.
    pub sample_count: u32,
    /// Explicit world-space contact windows. Contacts are never inferred.
    #[serde(default)]
    pub contact_windows: Vec<ContactWindow>,
    /// Optional local joint rotation limits, at most one per node.
    #[serde(default)]
    pub joint_limits: Vec<JointAngleLimit>,
    /// Optional per-segment stretch tolerances, at most one per child node.
    #[serde(default)]
    pub stretch_tolerances: Vec<SegmentStretchTolerance>,
    /// Optional issue thresholds. Every limit is opt-in, so a request that
    /// omits this field keeps the metric-only behaviour and reports no issue.
    #[serde(default)]
    pub thresholds: MotionIssueThresholds,
}

/// Optional issue thresholds that turn metric rows into actionable findings.
///
/// Each `Option` limit is opt-in and must be finite when present; every limit
/// except the signed `ground_y_units` floor must also be non-negative. An
/// absent limit never produces an issue. Contacts for `foot_slide`
/// come only from explicit [`ContactWindow::max_slide_units`] tolerances and
/// floor tests only run for explicitly listed `ground_nodes`, so a missing
/// authoring assumption can never fabricate a finding.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MotionIssueThresholds {
    /// Maximum rest-relative segment length error per child node, rig units.
    #[serde(default)]
    pub joint_break_units: Option<f64>,
    /// Maximum world pose gap at the loop seam, rig units.
    #[serde(default)]
    pub loop_gap_units: Option<f64>,
    /// Maximum world velocity mismatch between the authored end and the start
    /// of a looping clip, rig units per second.
    #[serde(default)]
    pub loop_velocity_units_per_s: Option<f64>,
    /// Maximum world-origin speed, rig units per second.
    #[serde(default)]
    pub speed_units_per_s: Option<f64>,
    /// Maximum world angular velocity magnitude, radians per second.
    #[serde(default)]
    pub rotation_rad_per_s: Option<f64>,
    /// Maximum world-origin jerk magnitude, rig units per second cubed.
    #[serde(default)]
    pub jerk_units_per_s3: Option<f64>,
    /// Explicit world Y floor in rig units. Any finite signed value is valid:
    /// Y is up, so a floor below the origin is negative. Presenting adapters
    /// flip Y at presentation, so the runtime compares raw world Y against
    /// this value.
    #[serde(default)]
    pub ground_y_units: Option<f64>,
    /// Explicit skeleton nodes tested against `ground_y_units`. Empty disables
    /// floor tests; duplicates are reported once, in request order.
    #[serde(default)]
    pub ground_nodes: Vec<NodeId>,
}

/// Actionable finding kind. JSON strings are the snake_case names below.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MotionIssueKind {
    /// Explicit planted contact drifted beyond its tolerance, rig units.
    FootSlide,
    /// A child node segment length departed from its rest length, rig units.
    JointBreak,
    /// A child node segment stretched past its configured fractional tolerance.
    SegmentStretch,
    /// World pose gap between the authored end and time `0`, rig units.
    LoopGap,
    /// World velocity mismatch at the loop seam, rig units per second.
    LoopVelocity,
    /// World-origin speed above the configured limit, rig units per second.
    SpeedSpike,
    /// World angular velocity above the configured limit, radians per second.
    RotationSpike,
    /// A listed node reached or crossed the explicit floor at lower world Y.
    GroundPenetration,
    /// World-origin jerk above the configured limit, rig units per second cubed.
    JerkSpike,
}

/// Finding severity.
///
/// `error` marks a broken explicit authored constraint: a planted contact that
/// drifted past its own tolerance (`foot_slide`) or a node that reached an
/// explicit floor (`ground_penetration`). `warning` marks a configured metric
/// limit that was exceeded: detached segments, loop seam gaps and velocity
/// mismatches, speed and rotation spikes.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IssueSeverity {
    Warning,
    Error,
}

/// One actionable diagnostics finding.
///
/// `value` and `threshold` are both finite and share the finding's unit: rig
/// units for `foot_slide`, `joint_break`, `loop_gap` and `ground_penetration`,
/// dimensionless fractional extension for `segment_stretch`, rig units per
/// second for `speed_spike` and `loop_velocity`, radians per second for
/// `rotation_spike`, and rig units per second cubed for `jerk_spike`. Every kind except `ground_penetration` reports
/// the value above its threshold; `ground_penetration` reports the lowest world
/// Y reached, which is below the floor threshold. `time_s` is the earliest
/// sample time attaining `value`, except the loop kinds, which report the seam
/// at `time_s = 0.0`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DiagnosticIssue {
    pub kind: MotionIssueKind,
    pub severity: IssueSeverity,
    pub node: NodeId,
    pub time_s: f64,
    pub value: f64,
    pub threshold: f64,
}

/// Explicit planted contact interval for one node.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ContactWindow {
    /// Node expected to stay planted during `[start_s, end_s]`.
    pub node: NodeId,
    /// Inclusive window start in clip seconds, within `[0, duration_s]`.
    pub start_s: f64,
    /// Inclusive window end in clip seconds, greater than `start_s`.
    pub end_s: f64,
    /// Optional maximum allowed world-origin slide in rig units. When `target`
    /// is present this limits slide relative to that moving target.
    pub max_slide_units: Option<f64>,
    /// Optional moving target node. When present, contact motion is measured in
    /// the target node's world frame at each sample relative to its pose at
    /// `start_s`, so a node moving with the target does not report slide.
    #[serde(default)]
    pub target: Option<NodeId>,
}

struct AuthoredJointLimit {
    constraint: ConstraintId,
    node: NodeId,
    min_rad: f64,
    max_rad: f64,
}

/// Optional local joint rotation limit for one node.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct JointAngleLimit {
    pub node: NodeId,
    /// Inclusive lower bound on sampled local `rotation_rad`, radians.
    pub min_rad: f64,
    /// Inclusive upper bound on sampled local `rotation_rad`, radians.
    pub max_rad: f64,
}

/// Optional maximum fractional stretch for one child node's parent segment.
///
/// The segment is the world-origin distance between `node` and its parent.
/// Its rest length is the same distance in the bind/rest pose. The tolerance is
/// dimensionless: `0.25` accepts a segment up to `1.25` times its rest length.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SegmentStretchTolerance {
    /// Child node owning the segment to its parent. Root nodes have no segment.
    pub node: NodeId,
    /// Maximum allowed fractional extension above the rest length, finite and
    /// non-negative. The boundary is inclusive.
    pub tolerance: f64,
}

/// Component bounds for a 2D vector quantity.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Vec2Bounds {
    pub min_x: f64,
    pub max_x: f64,
    pub min_y: f64,
    pub max_y: f64,
}

/// Per-node loop pose gap between the authored end at `duration_s` and `0`.
///
/// Rotational gaps are shortest-arc magnitudes in radians; translational gaps
/// are rig-unit distances; scale gaps are Euclidean differences of the sampled
/// scale pairs (dimensionless).
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LoopPoseGap {
    pub local_translation_units: f64,
    pub local_rotation_rad: f64,
    pub local_scale: f64,
    pub world_translation_units: f64,
    pub world_rotation_rad: f64,
    pub world_scale: f64,
}

/// Discrete path-turn metrics for one node's sampled world origin.
///
/// Directions come from consecutive nonzero sampled-origin displacements. A
/// zero-length step (a stationary sample or a repeated position) is skipped
/// rather than interpreted as a direction. Turns are shortest-arc angles in
/// `[0, pi]`, so a straight path reports zero and a full reversal reports pi.
/// `corner_ratio` is `max_turn_rad / total_turn_rad`, `0` when the path never
/// turns. It concentrates turning into one sample: a corner reports `1` while
/// a uniformly sampled smooth arc reports roughly `1 / (sample_count - 2)`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PathTurnDiagnostic {
    /// Largest single-vertex direction change, radians.
    pub max_turn_rad: f64,
    /// Earliest sampled vertex time attaining the maximum turn, seconds.
    pub max_turn_time_s: f64,
    /// Sum of all single-vertex direction changes, radians. Not wrapped, so a
    /// densely sampled closed traversal reports about `2 * pi`.
    pub total_turn_rad: f64,
    /// `max_turn_rad / total_turn_rad`, dimensionless in `[0, 1]`.
    pub corner_ratio: f64,
}

/// Per-node motion peaks, bounds and optional loop gap.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NodeMotionDiagnostic {
    pub node: NodeId,
    /// Largest world-origin speed in rig units per second.
    pub velocity_peak_units_per_s: f64,
    /// Earliest sample time attaining the velocity peak.
    pub velocity_peak_time_s: f64,
    pub velocity_bounds_units_per_s: Vec2Bounds,
    /// Largest world-origin acceleration magnitude in rig units per second^2.
    pub acceleration_peak_units_per_s2: f64,
    /// Earliest interior sample time attaining the acceleration peak.
    pub acceleration_peak_time_s: f64,
    pub acceleration_bounds_units_per_s2: Vec2Bounds,
    /// Largest world-origin jerk magnitude in rig units per second cubed. Zero
    /// when fewer than five grid samples leave no interior jerk sample.
    #[serde(default)]
    pub jerk_peak_units_per_s3: f64,
    /// Earliest interior sample time attaining the jerk peak, `0.0` when the
    /// grid is too short to measure jerk.
    #[serde(default)]
    pub jerk_peak_time_s: f64,
    /// Present for looping clips only.
    pub loop_gap: Option<LoopPoseGap>,
    /// Discrete world-origin path turns from the same sampled series.
    #[serde(default)]
    pub path_turn: PathTurnDiagnostic,
}

/// Sliding diagnostic for one explicit contact window.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ContactSlidingDiagnostic {
    pub node: NodeId,
    pub window_index: u32,
    pub start_s: f64,
    pub end_s: f64,
    /// World origin at `start_s`, used as the planted anchor.
    pub anchor_units: Vec2,
    /// Maximum distance from the anchor in the measured frame: world space for
    /// a world-anchored window, or the target-relative frame when `target` is
    /// present. Rig units.
    pub max_slide_units: f64,
    /// Earliest time attaining the maximum slide.
    pub max_slide_time_s: f64,
    /// Distance between the exact `start_s` and `end_s` samples in the measured
    /// frame. Unlike `max_slide_units`, a path that returns to its anchor by
    /// the end of the interval reports zero displacement.
    #[serde(default)]
    pub displacement_units: f64,
    /// Moving target node used as the contact frame, when configured.
    #[serde(default)]
    pub target: Option<NodeId>,
    /// Maximum outward radial displacement from the relative anchor along the
    /// initial target-to-node normal, in rig units. Zero for world-anchored
    /// windows, which have no target normal.
    #[serde(default)]
    pub max_separation_units: f64,
    /// Earliest time attaining the maximum separation.
    #[serde(default)]
    pub max_separation_time_s: f64,
    /// Maximum displacement perpendicular to the initial target-to-node normal,
    /// in rig units. Zero for world-anchored windows.
    #[serde(default)]
    pub max_tangential_slide_units: f64,
    /// Earliest time attaining the maximum tangential slide.
    #[serde(default)]
    pub max_tangential_slide_time_s: f64,
    pub tolerance_units: Option<f64>,
    /// `Some(true)` when `max_slide_units` exceeds the supplied tolerance.
    pub exceeds_tolerance: Option<bool>,
}

/// One sampled frame outside a local joint angle limit.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct JointLimitViolation {
    /// Sample time on the uniform motion grid, seconds.
    pub time_s: f64,
    /// Raw local angle at `time_s`, radians.
    pub angle_rad: f64,
    /// Distance outside the inclusive limit at `time_s`, radians.
    pub deviation_rad: f64,
}

/// Worst deviation for one configured local joint angle limit.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct JointLimitDiagnostic {
    pub node: NodeId,
    /// Source authored constraint id, absent for explicit request limits.
    #[serde(default)]
    pub constraint: Option<ConstraintId>,
    pub limit_min_rad: f64,
    pub limit_max_rad: f64,
    /// Maximum distance outside the inclusive limit, radians (0 when inside).
    pub max_deviation_rad: f64,
    /// Earliest sample time attaining the maximum deviation.
    pub worst_time_s: f64,
    pub worst_angle_rad: f64,
    pub violated: bool,
    /// Every sampled violation in ascending sample-time order, including the
    /// worst sample. Empty when the motion stays inside the limit.
    #[serde(default)]
    pub violations: Vec<JointLimitViolation>,
}

/// Maximum fractional stretch of one explicitly configured parent-child segment.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SegmentStretchDiagnostic {
    /// Child node owning the diagnosed segment.
    pub node: NodeId,
    /// Parent-child world-origin distance in the bind/rest pose, rig units.
    pub rest_length_units: f64,
    /// Maximum sampled parent-child world-origin distance, rig units.
    pub max_length_units: f64,
    /// Earliest sample time attaining `max_length_units`.
    pub max_length_time_s: f64,
    /// Peak fractional extension `length / rest_length - 1`, dimensionless.
    /// `None` when the rest reference length is degenerate (zero), because the
    /// ratio is undefined; such a segment never reports `exceeds_tolerance`.
    pub max_stretch: Option<f64>,
    /// Earliest sample time attaining `max_stretch`.
    pub max_stretch_time_s: f64,
    /// Configured inclusive fractional extension tolerance.
    pub tolerance: f64,
    /// `true` only when `max_stretch` is present and strictly above tolerance.
    pub exceeds_tolerance: bool,
}

/// Complete serializable motion diagnostics report.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MotionDiagnosticsReport {
    pub clip: ClipId,
    pub looping: bool,
    pub duration_s: f64,
    pub sample_count: u32,
    pub sample_dt_s: f64,
    pub samples_evaluated: u32,
    pub nodes: Vec<NodeMotionDiagnostic>,
    pub contacts: Vec<ContactSlidingDiagnostic>,
    pub joint_limits: Vec<JointLimitDiagnostic>,
    /// One row per explicitly configured segment stretch tolerance, in request
    /// order. Defaults to empty for legacy reports.
    #[serde(default)]
    pub segment_stretches: Vec<SegmentStretchDiagnostic>,
    /// Bounded, deterministically ordered actionable findings.
    #[serde(default)]
    pub issues: Vec<DiagnosticIssue>,
    /// `true` when more findings were detected than `MAX_MOTION_ISSUES`.
    #[serde(default)]
    pub truncated: bool,
}

/// Explicit motion diagnostics request failure.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum MotionDiagnosticsError {
    UnknownClip {
        clip: ClipId,
    },
    UnknownSkin {
        skin: SkinId,
    },
    UnknownPose {
        pose: PoseId,
    },
    InvalidSampleCount {
        sample_count: u32,
        min_samples: u32,
        max_samples: u32,
    },
    InvalidDuration {
        clip: ClipId,
        duration_s: f64,
    },
    SampleBudgetExceeded {
        required_samples: u32,
        max_samples: u32,
    },
    UnknownContactNode {
        window_index: u32,
        node: NodeId,
    },
    UnknownContactTarget {
        window_index: u32,
        node: NodeId,
    },
    InvalidContactWindow {
        window_index: u32,
        reason: String,
    },
    UnknownJointLimitNode {
        limit_index: u32,
        node: NodeId,
    },
    InvalidJointLimit {
        limit_index: u32,
        node: NodeId,
        reason: String,
    },
    DuplicateJointLimit {
        node: NodeId,
    },
    UnknownStretchNode {
        tolerance_index: u32,
        node: NodeId,
    },
    InvalidStretchTolerance {
        tolerance_index: u32,
        node: NodeId,
        reason: String,
    },
    DuplicateStretchTolerance {
        node: NodeId,
    },
    /// An issue threshold field was negative or non-finite, or a floor level
    /// was missing while `ground_nodes` requested a floor test. Only the
    /// signed `ground_y_units` floor may be negative; a non-finite floor is
    /// rejected like any other non-finite limit.
    InvalidIssueThreshold {
        field: String,
        reason: String,
    },
    UnknownGroundNode {
        node: NodeId,
    },
    Sampling {
        error: SampleError,
    },
}

impl fmt::Display for MotionDiagnosticsError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnknownClip { clip } => write!(f, "unknown clip {clip:?}"),
            Self::UnknownSkin { skin } => write!(f, "unknown skin {skin:?}"),
            Self::UnknownPose { pose } => write!(f, "unknown pose {pose:?}"),
            Self::InvalidSampleCount {
                sample_count,
                min_samples,
                max_samples,
            } => write!(
                f,
                "sample_count {sample_count} outside {min_samples}..={max_samples}"
            ),
            Self::InvalidDuration { clip, duration_s } => {
                write!(f, "clip {clip:?} has invalid duration {duration_s}")
            }
            Self::SampleBudgetExceeded {
                required_samples,
                max_samples,
            } => write!(
                f,
                "request needs {required_samples} samples, budget is {max_samples}"
            ),
            Self::UnknownContactNode { window_index, node } => write!(
                f,
                "contact window {window_index} references unknown node {node:?}"
            ),
            Self::UnknownContactTarget { window_index, node } => write!(
                f,
                "contact window {window_index} references unknown target node {node:?}"
            ),
            Self::InvalidContactWindow {
                window_index,
                reason,
            } => write!(f, "contact window {window_index} is invalid: {reason}"),
            Self::UnknownJointLimitNode { limit_index, node } => {
                write!(
                    f,
                    "joint limit {limit_index} references unknown node {node:?}"
                )
            }
            Self::InvalidJointLimit {
                limit_index,
                node,
                reason,
            } => write!(
                f,
                "joint limit {limit_index} for node {node:?} is invalid: {reason}"
            ),
            Self::DuplicateJointLimit { node } => {
                write!(f, "duplicate joint limit for node {node:?}")
            }
            Self::UnknownStretchNode {
                tolerance_index,
                node,
            } => write!(
                f,
                "stretch tolerance {tolerance_index} references unknown node {node:?}"
            ),
            Self::InvalidStretchTolerance {
                tolerance_index,
                node,
                reason,
            } => write!(
                f,
                "stretch tolerance {tolerance_index} for node {node:?} is invalid: {reason}"
            ),
            Self::DuplicateStretchTolerance { node } => {
                write!(f, "duplicate stretch tolerance for node {node:?}")
            }
            Self::InvalidIssueThreshold { field, reason } => {
                write!(f, "issue threshold {field} is invalid: {reason}")
            }
            Self::UnknownGroundNode { node } => {
                write!(f, "floor test references unknown node {node:?}")
            }
            Self::Sampling { error } => write!(f, "sampling failed: {error}"),
        }
    }
}

impl std::error::Error for MotionDiagnosticsError {}

fn map_sample_error(error: SampleError) -> MotionDiagnosticsError {
    match error {
        SampleError::UnknownClip { clip } => MotionDiagnosticsError::UnknownClip { clip },
        SampleError::UnknownSkin { skin } => MotionDiagnosticsError::UnknownSkin { skin },
        SampleError::UnknownPose { pose } => MotionDiagnosticsError::UnknownPose { pose },
        other => MotionDiagnosticsError::Sampling { error: other },
    }
}

/// Compute read-only motion diagnostics for one clip.
///
/// For looping clips the authored end at `duration_s` is sampled without
/// wrapping (using a private clone with that clip's `looping` disabled) so the
/// loop gap compares the actual authored end pose with time `0`. Velocity uses
/// one-sided differences at the first and last grid samples and central
/// differences in the interior; acceleration uses central second differences
/// at interior samples, and jerk reuses those acceleration samples with a
/// central difference so the document is never sampled twice. The input
/// document is never mutated.
pub fn diagnose_motion(
    document: &AnimDocument,
    request: &MotionDiagnosticsRequest,
) -> Result<MotionDiagnosticsReport, MotionDiagnosticsError> {
    let clip = document
        .clips
        .iter()
        .find(|clip| clip.id == request.clip)
        .ok_or_else(|| MotionDiagnosticsError::UnknownClip {
            clip: request.clip.clone(),
        })?;
    let looping = clip.looping;
    let duration_s = clip.duration_s;
    if !duration_s.is_finite() || duration_s <= 0.0 {
        return Err(MotionDiagnosticsError::InvalidDuration {
            clip: request.clip.clone(),
            duration_s,
        });
    }
    if !(MIN_MOTION_SAMPLES..=MAX_MOTION_SAMPLES).contains(&request.sample_count) {
        return Err(MotionDiagnosticsError::InvalidSampleCount {
            sample_count: request.sample_count,
            min_samples: MIN_MOTION_SAMPLES,
            max_samples: MAX_MOTION_SAMPLES,
        });
    }
    if !document.skins.iter().any(|skin| skin.id == request.skin) {
        return Err(MotionDiagnosticsError::UnknownSkin {
            skin: request.skin.clone(),
        });
    }
    if let Some(pose) = &request.pose {
        if !document.poses.iter().any(|item| &item.id == pose) {
            return Err(MotionDiagnosticsError::UnknownPose { pose: pose.clone() });
        }
    }

    for (index, window) in request.contact_windows.iter().enumerate() {
        let window_index = index as u32;
        if !window.start_s.is_finite() || !window.end_s.is_finite() {
            return Err(MotionDiagnosticsError::InvalidContactWindow {
                window_index,
                reason: "window bounds must be finite".to_owned(),
            });
        }
        if window.start_s < 0.0 || window.end_s > duration_s || window.start_s >= window.end_s {
            return Err(MotionDiagnosticsError::InvalidContactWindow {
                window_index,
                reason: "window must satisfy 0 <= start_s < end_s <= duration_s".to_owned(),
            });
        }
        if let Some(tolerance) = window.max_slide_units {
            if !tolerance.is_finite() || tolerance < 0.0 {
                return Err(MotionDiagnosticsError::InvalidContactWindow {
                    window_index,
                    reason: "max_slide_units must be finite and non-negative".to_owned(),
                });
            }
        }
        if !document
            .skeleton
            .nodes
            .iter()
            .any(|node| node.id == window.node)
        {
            return Err(MotionDiagnosticsError::UnknownContactNode {
                window_index,
                node: window.node.clone(),
            });
        }
        if let Some(target) = &window.target {
            if !document
                .skeleton
                .nodes
                .iter()
                .any(|node| &node.id == target)
            {
                return Err(MotionDiagnosticsError::UnknownContactTarget {
                    window_index,
                    node: target.clone(),
                });
            }
        }
    }

    let mut limited_nodes = HashSet::new();
    for (index, limit) in request.joint_limits.iter().enumerate() {
        let limit_index = index as u32;
        if !document
            .skeleton
            .nodes
            .iter()
            .any(|node| node.id == limit.node)
        {
            return Err(MotionDiagnosticsError::UnknownJointLimitNode {
                limit_index,
                node: limit.node.clone(),
            });
        }
        if !limit.min_rad.is_finite() || !limit.max_rad.is_finite() || limit.min_rad > limit.max_rad
        {
            return Err(MotionDiagnosticsError::InvalidJointLimit {
                limit_index,
                node: limit.node.clone(),
                reason: "requires finite min_rad <= max_rad".to_owned(),
            });
        }
        if !limited_nodes.insert(limit.node.clone()) {
            return Err(MotionDiagnosticsError::DuplicateJointLimit {
                node: limit.node.clone(),
            });
        }
    }

    let mut stretched_nodes = HashSet::new();
    for (index, tolerance) in request.stretch_tolerances.iter().enumerate() {
        let tolerance_index = index as u32;
        let Some(node) = document
            .skeleton
            .nodes
            .iter()
            .find(|item| item.id == tolerance.node)
        else {
            return Err(MotionDiagnosticsError::UnknownStretchNode {
                tolerance_index,
                node: tolerance.node.clone(),
            });
        };
        if node.parent.is_none() {
            return Err(MotionDiagnosticsError::InvalidStretchTolerance {
                tolerance_index,
                node: tolerance.node.clone(),
                reason: "node has no parent segment".to_owned(),
            });
        }
        if !tolerance.tolerance.is_finite() || tolerance.tolerance < 0.0 {
            return Err(MotionDiagnosticsError::InvalidStretchTolerance {
                tolerance_index,
                node: tolerance.node.clone(),
                reason: "tolerance must be finite and non-negative".to_owned(),
            });
        }
        if !stretched_nodes.insert(tolerance.node.clone()) {
            return Err(MotionDiagnosticsError::DuplicateStretchTolerance {
                node: tolerance.node.clone(),
            });
        }
    }

    validate_issue_thresholds(document, request)?;
    let ground_nodes = unique_ground_nodes(request);
    let ground_y_units = match (request.thresholds.ground_y_units, ground_nodes.is_empty()) {
        (Some(floor), false) => Some(floor),
        _ => None,
    };

    let required_samples =
        u64::from(request.sample_count) + 2u64 * request.contact_windows.len() as u64;
    if required_samples > u64::from(MAX_MOTION_SAMPLES) {
        return Err(MotionDiagnosticsError::SampleBudgetExceeded {
            required_samples: u32::try_from(required_samples).unwrap_or(u32::MAX),
            max_samples: MAX_MOTION_SAMPLES,
        });
    }

    let sample_count = request.sample_count as usize;
    let dt = duration_s / (sample_count as f64 - 1.0);
    if !dt.is_finite() || dt <= 0.0 {
        return Err(MotionDiagnosticsError::InvalidDuration {
            clip: request.clip.clone(),
            duration_s,
        });
    }

    // Looping clips wrap at duration_s in the shared sampler. To compare the
    // actual authored end before wrapping, evaluate a private clone with the
    // selected clip's looping disabled; [0, duration_s) samples are identical.
    let adjusted_document = if looping {
        let mut clone = document.clone();
        if let Some(clip) = clone.clips.iter_mut().find(|clip| clip.id == request.clip) {
            clip.looping = false;
        }
        Some(clone)
    } else {
        None
    };
    let sampling_document = adjusted_document.as_ref().unwrap_or(document);
    let node_count = document.skeleton.nodes.len();

    // Authored `rotation_limit` entries are diagnosed against the raw local
    // rotation entering the constraint stack, so an enforced clamp cannot hide
    // an animation authored outside its own effective limits. Sample a clone
    // with only rotation-limit constraints disabled; every other constraint
    // still contributes the incoming local rotation.
    let mut authored_limits: Vec<AuthoredJointLimit> = Vec::new();
    let mut authored_by_node: Vec<Vec<usize>> = vec![Vec::new(); node_count];
    let mut seen_authored = HashSet::new();
    for constraint in &document.constraints {
        let ConstraintKind::RotationLimit {
            node,
            min_rad,
            max_rad,
        } = &constraint.kind
        else {
            continue;
        };
        if !seen_authored.insert(constraint.id.clone()) {
            continue;
        }
        let Some(node_index) = document
            .skeleton
            .nodes
            .iter()
            .position(|item| &item.id == node)
        else {
            continue;
        };
        let limit_index = authored_limits.len();
        authored_limits.push(AuthoredJointLimit {
            constraint: constraint.id.clone(),
            node: node.clone(),
            min_rad: *min_rad,
            max_rad: *max_rad,
        });
        authored_by_node[node_index].push(limit_index);
    }
    let raw_document = if authored_limits.is_empty() {
        None
    } else {
        let mut clone = sampling_document.clone();
        for constraint in &mut clone.constraints {
            if matches!(constraint.kind, ConstraintKind::RotationLimit { .. }) {
                constraint.enabled = false;
            }
        }
        Some(clone)
    };
    let mut raw_rotations_by_node = if raw_document.is_some() {
        vec![vec![0.0; sample_count]; node_count]
    } else {
        Vec::new()
    };

    let grid_times: Vec<f64> = (0..sample_count)
        .map(|index| {
            if index + 1 == sample_count {
                duration_s
            } else {
                index as f64 * dt
            }
        })
        .collect();

    let mut origins_by_node = vec![vec![Vec2::ZERO; sample_count]; node_count];
    let mut world_transforms_by_node =
        vec![vec![Affine2::IDENTITY; sample_count]; node_count];
    let mut local_rotations_by_node = vec![vec![0.0; sample_count]; node_count];
    let mut world_rotations_by_node = vec![vec![0.0; sample_count]; node_count];
    let mut first_sample_nodes: Vec<NodeSample> = Vec::with_capacity(node_count);
    let mut last_sample_nodes: Vec<NodeSample> = Vec::with_capacity(node_count);

    for (time_index, &time_s) in grid_times.iter().enumerate() {
        let sample = sample(
            sampling_document,
            &SampleRequest {
                clip: Some(request.clip.clone()),
                pose: request.pose.clone(),
                skin: request.skin.clone(),
                time_s,
            },
        )
        .map_err(map_sample_error)?;
        if sample.nodes.len() != node_count {
            return Err(MotionDiagnosticsError::Sampling {
                error: SampleError::InvalidConstraint {
                    constraint: "motion_diagnostics".into(),
                    reason: "sampled node count does not match skeleton".to_owned(),
                },
            });
        }
        for (node_index, node_sample) in sample.nodes.iter().enumerate() {
            origins_by_node[node_index][time_index] =
                Vec2::new(node_sample.world.tx, node_sample.world.ty);
            world_transforms_by_node[node_index][time_index] = node_sample.world;
            local_rotations_by_node[node_index][time_index] = node_sample.local.rotation_rad;
            world_rotations_by_node[node_index][time_index] = world_rotation(node_sample.world);
            if time_index == 0 {
                first_sample_nodes.push(node_sample.clone());
            }
            if time_index + 1 == sample_count {
                last_sample_nodes.push(node_sample.clone());
            }
        }
        if let Some(raw_document) = &raw_document {
            let raw_sample = crate::sample(
                raw_document,
                &SampleRequest {
                    clip: Some(request.clip.clone()),
                    pose: request.pose.clone(),
                    skin: request.skin.clone(),
                    time_s,
                },
            )
            .map_err(map_sample_error)?;
            for (node_index, node_sample) in raw_sample.nodes.iter().enumerate() {
                raw_rotations_by_node[node_index][time_index] =
                    node_sample.local.rotation_rad;
            }
        }
    }

    let mut nodes = Vec::with_capacity(node_count);
    for node_index in 0..node_count {
        let id = document.skeleton.nodes[node_index].id.clone();
        let origins = &origins_by_node[node_index];
        let mut velocity_bounds = Vec2Bounds {
            min_x: f64::INFINITY,
            max_x: f64::NEG_INFINITY,
            min_y: f64::INFINITY,
            max_y: f64::NEG_INFINITY,
        };
        let mut velocity_peak = 0.0;
        let mut velocity_peak_time = grid_times[0];
        for time_index in 0..sample_count {
            let velocity = if time_index == 0 {
                let delta = origin_delta(origins[1], origins[0]);
                Vec2::new(delta.x / dt, delta.y / dt)
            } else if time_index + 1 == sample_count {
                let delta = origin_delta(origins[sample_count - 1], origins[sample_count - 2]);
                Vec2::new(delta.x / dt, delta.y / dt)
            } else {
                let delta = origin_delta(origins[time_index + 1], origins[time_index - 1]);
                Vec2::new(delta.x / (2.0 * dt), delta.y / (2.0 * dt))
            };
            update_bounds(&mut velocity_bounds, velocity);
            let speed = velocity.x.hypot(velocity.y);
            if speed > velocity_peak {
                velocity_peak = speed;
                velocity_peak_time = grid_times[time_index];
            }
        }

        let mut acceleration_bounds = Vec2Bounds {
            min_x: f64::INFINITY,
            max_x: f64::NEG_INFINITY,
            min_y: f64::INFINITY,
            max_y: f64::NEG_INFINITY,
        };
        let mut acceleration_peak = 0.0;
        let mut acceleration_peak_time = grid_times[1];
        // Central second differences exist only for interior samples; the
        // jerk pass below differences this same series instead of sampling
        // the document again.
        let mut accelerations: Vec<Option<Vec2>> = vec![None; sample_count];
        for time_index in 1..sample_count - 1 {
            let acceleration = Vec2::new(
                (origins[time_index + 1].x - 2.0 * origins[time_index].x
                    + origins[time_index - 1].x)
                    / (dt * dt),
                (origins[time_index + 1].y - 2.0 * origins[time_index].y
                    + origins[time_index - 1].y)
                    / (dt * dt),
            );
            accelerations[time_index] = Some(acceleration);
            update_bounds(&mut acceleration_bounds, acceleration);
            let magnitude = acceleration.x.hypot(acceleration.y);
            if magnitude > acceleration_peak {
                acceleration_peak = magnitude;
                acceleration_peak_time = grid_times[time_index];
            }
        }

        // Jerk is the third time derivative of the world origin: the central
        // difference of the acceleration series. It therefore needs an
        // acceleration sample on both sides, so a three-sample minimum can
        // report acceleration but never jerk.
        let mut jerk_peak = 0.0;
        let mut jerk_peak_time = grid_times[0];
        if sample_count >= 5 {
            for time_index in 2..=sample_count - 3 {
                let before = accelerations[time_index - 1]
                    .expect("interior acceleration exists below the jerk sample");
                let after = accelerations[time_index + 1]
                    .expect("interior acceleration exists above the jerk sample");
                let jerk = Vec2::new(
                    (after.x - before.x) / (2.0 * dt),
                    (after.y - before.y) / (2.0 * dt),
                );
                let magnitude = jerk.x.hypot(jerk.y);
                if magnitude > jerk_peak {
                    jerk_peak = magnitude;
                    jerk_peak_time = grid_times[time_index];
                }
            }
        }

        let path_turn = path_turn_diagnostic(origins, &grid_times);

        let loop_gap = if looping {
            Some(loop_pose_gap(
                &first_sample_nodes[node_index],
                &last_sample_nodes[node_index],
            ))
        } else {
            None
        };

        nodes.push(NodeMotionDiagnostic {
            node: id,
            velocity_peak_units_per_s: velocity_peak,
            velocity_peak_time_s: velocity_peak_time,
            velocity_bounds_units_per_s: velocity_bounds,
            acceleration_peak_units_per_s2: acceleration_peak,
            acceleration_peak_time_s: acceleration_peak_time,
            acceleration_bounds_units_per_s2: acceleration_bounds,
            jerk_peak_units_per_s3: jerk_peak,
            jerk_peak_time_s: jerk_peak_time,
            loop_gap,
            path_turn,
        });
    }

    let mut contacts = Vec::with_capacity(request.contact_windows.len());
    for (index, window) in request.contact_windows.iter().enumerate() {
        let node_index = document
            .skeleton
            .nodes
            .iter()
            .position(|node| node.id == window.node)
            .expect("validated contact node exists");
        let target_index = window.target.as_ref().map(|target| {
            document
                .skeleton
                .nodes
                .iter()
                .position(|node| &node.id == target)
                .expect("validated contact target exists")
        });
        let start_sample = sample(
            sampling_document,
            &SampleRequest {
                clip: Some(request.clip.clone()),
                pose: request.pose.clone(),
                skin: request.skin.clone(),
                time_s: window.start_s,
            },
        )
        .map_err(map_sample_error)?;
        let anchor = node_world_origin(&start_sample, &window.node, node_index);
        let relative_anchor = target_index.map(|target_index| {
            let target_world = node_world_transform(
                &start_sample,
                window.target.as_ref().expect("target node exists"),
                target_index,
            );
            relative_origin(target_world, anchor)
        });
        let normal = relative_anchor.map(relative_normal).unwrap_or(Vec2::new(1.0, 0.0));
        let mut max_slide = 0.0;
        let mut max_slide_time = window.start_s;
        let mut max_separation = 0.0;
        let mut max_separation_time = window.start_s;
        let mut max_tangential = 0.0;
        let mut max_tangential_time = window.start_s;
        for (time_index, &time_s) in grid_times.iter().enumerate() {
            if time_s >= window.start_s && time_s <= window.end_s {
                let position = match (target_index, relative_anchor) {
                    (Some(target_index), Some(_)) => relative_origin(
                        world_transforms_by_node[target_index][time_index],
                        origins_by_node[node_index][time_index],
                    ),
                    _ => origins_by_node[node_index][time_index],
                };
                let reference = relative_anchor.unwrap_or(anchor);
                let slide = origin_distance(position, reference);
                if slide > max_slide {
                    max_slide = slide;
                    max_slide_time = time_s;
                }
                if target_index.is_some() {
                    let (separation, tangential) =
                        relative_components(position, reference, normal);
                    if separation > max_separation {
                        max_separation = separation;
                        max_separation_time = time_s;
                    }
                    if tangential > max_tangential {
                        max_tangential = tangential;
                        max_tangential_time = time_s;
                    }
                }
            }
        }
        let end_sample = sample(
            sampling_document,
            &SampleRequest {
                clip: Some(request.clip.clone()),
                pose: request.pose.clone(),
                skin: request.skin.clone(),
                time_s: window.end_s,
            },
        )
        .map_err(map_sample_error)?;
        let end_origin = node_world_origin(&end_sample, &window.node, node_index);
        let end_position = match (target_index, relative_anchor) {
            (Some(target_index), Some(relative_anchor)) => {
                let target_world = node_world_transform(
                    &end_sample,
                    window.target.as_ref().expect("target node exists"),
                    target_index,
                );
                let position = relative_origin(target_world, end_origin);
                let (separation, tangential) =
                    relative_components(position, relative_anchor, normal);
                if separation > max_separation {
                    max_separation = separation;
                    max_separation_time = window.end_s;
                }
                if tangential > max_tangential {
                    max_tangential = tangential;
                    max_tangential_time = window.end_s;
                }
                position
            }
            _ => end_origin,
        };
        let reference = relative_anchor.unwrap_or(anchor);
        let displacement = origin_distance(end_position, reference);
        let end_slide = displacement;
        if end_slide > max_slide {
            max_slide = end_slide;
            max_slide_time = window.end_s;
        }
        contacts.push(ContactSlidingDiagnostic {
            node: window.node.clone(),
            window_index: index as u32,
            start_s: window.start_s,
            end_s: window.end_s,
            anchor_units: anchor,
            max_slide_units: max_slide,
            max_slide_time_s: max_slide_time,
            displacement_units: displacement,
            target: window.target.clone(),
            max_separation_units: max_separation,
            max_separation_time_s: max_separation_time,
            max_tangential_slide_units: max_tangential,
            max_tangential_slide_time_s: max_tangential_time,
            tolerance_units: window.max_slide_units,
            exceeds_tolerance: window.max_slide_units.map(|limit| max_slide > limit),
        });
    }

    let mut joint_limits = Vec::with_capacity(request.joint_limits.len() + authored_limits.len());
    for limit in &request.joint_limits {
        let node_index = document
            .skeleton
            .nodes
            .iter()
            .position(|node| node.id == limit.node)
            .expect("validated joint limit node exists");
        let mut max_deviation = 0.0;
        let mut worst_time = grid_times[0];
        let mut worst_angle = local_rotations_by_node[node_index][0];
        let mut violations = Vec::new();
        for (time_index, &time_s) in grid_times.iter().enumerate() {
            let angle = local_rotations_by_node[node_index][time_index];
            let deviation = if angle < limit.min_rad {
                limit.min_rad - angle
            } else if angle > limit.max_rad {
                angle - limit.max_rad
            } else {
                0.0
            };
            if deviation > 0.0 {
                violations.push(JointLimitViolation {
                    time_s,
                    angle_rad: angle,
                    deviation_rad: deviation,
                });
            }
            if deviation > max_deviation {
                max_deviation = deviation;
                worst_time = time_s;
                worst_angle = angle;
            }
        }
        joint_limits.push(JointLimitDiagnostic {
            node: limit.node.clone(),
            constraint: None,
            limit_min_rad: limit.min_rad,
            limit_max_rad: limit.max_rad,
            max_deviation_rad: max_deviation,
            worst_time_s: worst_time,
            worst_angle_rad: worst_angle,
            violated: max_deviation > 0.0,
            violations,
        });
    }

    if !authored_limits.is_empty() {
        let mut accents = authored_limits
            .iter()
            .map(|limit| {
                let node_index = document
                    .skeleton
                    .nodes
                    .iter()
                    .position(|node| node.id == limit.node)
                    .expect("authored limit node exists");
                (
                    0.0,
                    grid_times[0],
                    raw_rotations_by_node[node_index][0],
                    Vec::new(),
                )
            })
            .collect::<Vec<_>>();
        for (time_index, &time_s) in grid_times.iter().enumerate() {
            for (node_index, limit_indices) in authored_by_node.iter().enumerate() {
                if limit_indices.is_empty() {
                    continue;
                }
                let node = &document.skeleton.nodes[node_index].id;
                let effective = effective_rotation_limits_at(
                    sampling_document,
                    node,
                    Some(&request.clip),
                    time_s,
                );
                for (entry, &limit_index) in effective.iter().zip(limit_indices) {
                    if !entry.enabled || entry.influence <= 0.0 || !entry.span_inside_one_turn {
                        continue;
                    }
                    let angle = raw_rotations_by_node[node_index][time_index];
                    let deviation = if angle < entry.min_rad {
                        entry.min_rad - angle
                    } else if angle > entry.max_rad {
                        angle - entry.max_rad
                    } else {
                        0.0
                    };
                    let (max_deviation, worst_time, worst_angle, violations) =
                        &mut accents[limit_index];
                    if deviation > 0.0 {
                        violations.push(JointLimitViolation {
                            time_s,
                            angle_rad: angle,
                            deviation_rad: deviation,
                        });
                    }
                    if deviation > *max_deviation {
                        *max_deviation = deviation;
                        *worst_time = time_s;
                        *worst_angle = angle;
                    }
                }
            }
        }
        for (limit, (max_deviation, worst_time, worst_angle, violations)) in
            authored_limits.into_iter().zip(accents)
        {
            joint_limits.push(JointLimitDiagnostic {
                node: limit.node,
                constraint: Some(limit.constraint),
                limit_min_rad: limit.min_rad,
                limit_max_rad: limit.max_rad,
                max_deviation_rad: max_deviation,
                worst_time_s: worst_time,
                worst_angle_rad: worst_angle,
                violated: max_deviation > 0.0,
                violations,
            });
        }
    }

    let mut candidates: Vec<DiagnosticIssue> = Vec::new();
    let mut segment_stretches = Vec::with_capacity(request.stretch_tolerances.len());
    if !request.stretch_tolerances.is_empty() {
        let rest_origins = rest_world_origins(document);
        for tolerance in &request.stretch_tolerances {
            let node_index = document
                .skeleton
                .nodes
                .iter()
                .position(|item| item.id == tolerance.node)
                .expect("validated stretch node exists");
            let parent = document.skeleton.nodes[node_index]
                .parent
                .as_ref()
                .expect("validated stretch node has a parent");
            let parent_index = document
                .skeleton
                .nodes
                .iter()
                .position(|item| &item.id == parent)
                .expect("validated parent exists");
            let rest_length = origin_distance(rest_origins[node_index], rest_origins[parent_index]);
            let mut max_length = f64::NEG_INFINITY;
            let mut max_length_time = grid_times[0];
            let mut max_stretch: Option<f64> = None;
            let mut max_stretch_time = grid_times[0];
            for (time_index, &time_s) in grid_times.iter().enumerate() {
                let length = origin_distance(
                    origins_by_node[node_index][time_index],
                    origins_by_node[parent_index][time_index],
                );
                if length > max_length {
                    max_length = length;
                    max_length_time = time_s;
                }
                if rest_length > 0.0 && rest_length.is_finite() {
                    let stretch = length / rest_length - 1.0;
                    if max_stretch.map_or(true, |current| stretch > current) {
                        max_stretch = Some(stretch);
                        max_stretch_time = time_s;
                    }
                }
            }
            let exceeds_tolerance = max_stretch
                .is_some_and(|stretch| stretch > tolerance.tolerance);
            if exceeds_tolerance {
                push_issue(
                    &mut candidates,
                    MotionIssueKind::SegmentStretch,
                    &tolerance.node,
                    max_stretch_time,
                    max_stretch.expect("exceeds_tolerance requires a stretch"),
                    tolerance.tolerance,
                );
            }
            segment_stretches.push(SegmentStretchDiagnostic {
                node: tolerance.node.clone(),
                rest_length_units: rest_length,
                max_length_units: max_length,
                max_length_time_s: max_length_time,
                max_stretch,
                max_stretch_time_s: max_stretch_time,
                tolerance: tolerance.tolerance,
                exceeds_tolerance,
            });
        }
    }

    let node_position = |node: &NodeId| -> usize {
        document
            .skeleton
            .nodes
            .iter()
            .position(|item| &item.id == node)
            .expect("validated node exists")
    };

    // Planted drift: only explicit contact tolerances can report foot slide.
    for contact in &contacts {
        if let (Some(tolerance), Some(true)) = (contact.tolerance_units, contact.exceeds_tolerance)
        {
            push_issue(
                &mut candidates,
                MotionIssueKind::FootSlide,
                &contact.node,
                contact.max_slide_time_s,
                contact.max_slide_units,
                tolerance,
            );
        }
    }

    // Detached joints: rest-relative segment length error per child node.
    if let Some(limit) = request.thresholds.joint_break_units {
        let rest_origins = rest_world_origins(document);
        for (node_index, node) in document.skeleton.nodes.iter().enumerate() {
            let Some(parent) = node.parent.as_ref() else {
                continue;
            };
            let parent_index = node_position(parent);
            let rest_length = origin_distance(rest_origins[node_index], rest_origins[parent_index]);
            let mut worst = 0.0;
            let mut worst_time = grid_times[0];
            for (time_index, &time_s) in grid_times.iter().enumerate() {
                let length = origin_distance(
                    origins_by_node[node_index][time_index],
                    origins_by_node[parent_index][time_index],
                );
                let error = (length - rest_length).abs();
                if error > worst {
                    worst = error;
                    worst_time = time_s;
                }
            }
            push_issue(
                &mut candidates,
                MotionIssueKind::JointBreak,
                &node.id,
                worst_time,
                worst,
                limit,
            );
        }
    }

    // Loop seam: the authored end at duration_s against time 0, never the
    // wrapped endpoint. Both loop kinds report the seam at time 0.
    if looping {
        let last = sample_count - 1;
        for (node_index, node) in document.skeleton.nodes.iter().enumerate() {
            let origins = &origins_by_node[node_index];
            if let Some(limit) = request.thresholds.loop_gap_units {
                push_issue(
                    &mut candidates,
                    MotionIssueKind::LoopGap,
                    &node.id,
                    0.0,
                    origin_distance(origins[last], origins[0]),
                    limit,
                );
            }
            if let Some(limit) = request.thresholds.loop_velocity_units_per_s {
                let start_velocity = origin_delta(origins[1], origins[0]);
                let end_velocity = origin_delta(origins[last], origins[last - 1]);
                push_issue(
                    &mut candidates,
                    MotionIssueKind::LoopVelocity,
                    &node.id,
                    0.0,
                    origin_distance(end_velocity, start_velocity) / dt,
                    limit,
                );
            }
        }
    }

    // Speed, angular velocity and jerk spikes reuse the sampled series; the
    // loop seam is not folded into the interior angles, so it cannot fake a
    // spike.
    for (node_index, node) in document.skeleton.nodes.iter().enumerate() {
        if let Some(limit) = request.thresholds.speed_units_per_s {
            push_issue(
                &mut candidates,
                MotionIssueKind::SpeedSpike,
                &node.id,
                nodes[node_index].velocity_peak_time_s,
                nodes[node_index].velocity_peak_units_per_s,
                limit,
            );
        }
        if let Some(limit) = request.thresholds.jerk_units_per_s3 {
            push_issue(
                &mut candidates,
                MotionIssueKind::JerkSpike,
                &node.id,
                nodes[node_index].jerk_peak_time_s,
                nodes[node_index].jerk_peak_units_per_s3,
                limit,
            );
        }
        if let Some(limit) = request.thresholds.rotation_rad_per_s {
            let rotations = &world_rotations_by_node[node_index];
            let mut peak = 0.0;
            let mut peak_time = grid_times[0];
            for time_index in 0..sample_count {
                let rate = if time_index == 0 {
                    shortest_angle_delta(rotations[1], rotations[0]).abs() / dt
                } else if time_index + 1 == sample_count {
                    shortest_angle_delta(rotations[sample_count - 1], rotations[sample_count - 2])
                        .abs()
                        / dt
                } else {
                    shortest_angle_delta(rotations[time_index + 1], rotations[time_index - 1]).abs()
                        / (2.0 * dt)
                };
                if rate > peak {
                    peak = rate;
                    peak_time = grid_times[time_index];
                }
            }
            push_issue(
                &mut candidates,
                MotionIssueKind::RotationSpike,
                &node.id,
                peak_time,
                peak,
                limit,
            );
        }
    }

    // Floor test: only explicitly listed nodes against an explicit floor.
    if let Some(floor) = ground_y_units {
        for node in &ground_nodes {
            let node_index = node_position(node);
            let mut lowest = f64::INFINITY;
            let mut lowest_time = grid_times[0];
            for (time_index, &time_s) in grid_times.iter().enumerate() {
                let y = origins_by_node[node_index][time_index].y;
                if y < lowest {
                    lowest = y;
                    lowest_time = time_s;
                }
            }
            if lowest.is_finite() && lowest < floor {
                candidates.push(DiagnosticIssue {
                    kind: MotionIssueKind::GroundPenetration,
                    severity: issue_severity(MotionIssueKind::GroundPenetration),
                    node: node.clone(),
                    time_s: lowest_time,
                    value: lowest,
                    threshold: floor,
                });
            }
        }
    }

    sort_issues(&mut candidates);
    let truncated = candidates.len() > MAX_MOTION_ISSUES;
    candidates.truncate(MAX_MOTION_ISSUES);

    Ok(MotionDiagnosticsReport {
        clip: request.clip.clone(),
        looping,
        duration_s,
        sample_count: request.sample_count,
        sample_dt_s: dt,
        samples_evaluated: required_samples as u32,
        nodes,
        contacts,
        joint_limits,
        segment_stretches,
        issues: candidates,
        truncated,
    })
}

fn validate_issue_thresholds(
    document: &AnimDocument,
    request: &MotionDiagnosticsRequest,
) -> Result<(), MotionDiagnosticsError> {
    let thresholds = &request.thresholds;
    for (field, value) in [
        ("joint_break_units", thresholds.joint_break_units),
        ("loop_gap_units", thresholds.loop_gap_units),
        (
            "loop_velocity_units_per_s",
            thresholds.loop_velocity_units_per_s,
        ),
        ("speed_units_per_s", thresholds.speed_units_per_s),
        ("rotation_rad_per_s", thresholds.rotation_rad_per_s),
        ("jerk_units_per_s3", thresholds.jerk_units_per_s3),
    ] {
        if let Some(value) = value {
            if !value.is_finite() || value < 0.0 {
                return Err(MotionDiagnosticsError::InvalidIssueThreshold {
                    field: field.to_owned(),
                    reason: "must be finite and non-negative".to_owned(),
                });
            }
        }
    }
    // The floor is a world Y coordinate, not a magnitude: Y is up, so a floor
    // below the origin is negative. It only has to be finite.
    if let Some(floor) = thresholds.ground_y_units {
        if !floor.is_finite() {
            return Err(MotionDiagnosticsError::InvalidIssueThreshold {
                field: "ground_y_units".to_owned(),
                reason: "must be finite".to_owned(),
            });
        }
    }
    for node in &thresholds.ground_nodes {
        if !document.skeleton.nodes.iter().any(|item| &item.id == node) {
            return Err(MotionDiagnosticsError::UnknownGroundNode { node: node.clone() });
        }
    }
    if !thresholds.ground_nodes.is_empty() && thresholds.ground_y_units.is_none() {
        return Err(MotionDiagnosticsError::InvalidIssueThreshold {
            field: "ground_y_units".to_owned(),
            reason: "required when ground_nodes requests a floor test".to_owned(),
        });
    }
    Ok(())
}

fn unique_ground_nodes(request: &MotionDiagnosticsRequest) -> Vec<NodeId> {
    let mut unique: Vec<NodeId> = Vec::new();
    for node in &request.thresholds.ground_nodes {
        if !unique.contains(node) {
            unique.push(node.clone());
        }
    }
    unique
}

fn push_issue(
    issues: &mut Vec<DiagnosticIssue>,
    kind: MotionIssueKind,
    node: &NodeId,
    time_s: f64,
    value: f64,
    threshold: f64,
) {
    if !value.is_finite() || !threshold.is_finite() || value <= threshold {
        return;
    }
    issues.push(DiagnosticIssue {
        kind,
        severity: issue_severity(kind),
        node: node.clone(),
        time_s,
        value,
        threshold,
    });
}

/// `error` for a broken explicit authored constraint, `warning` otherwise.
fn issue_severity(kind: MotionIssueKind) -> IssueSeverity {
    match kind {
        MotionIssueKind::FootSlide | MotionIssueKind::GroundPenetration => IssueSeverity::Error,
        MotionIssueKind::JointBreak
        | MotionIssueKind::SegmentStretch
        | MotionIssueKind::LoopGap
        | MotionIssueKind::LoopVelocity
        | MotionIssueKind::SpeedSpike
        | MotionIssueKind::RotationSpike
        | MotionIssueKind::JerkSpike => IssueSeverity::Warning,
    }
}

/// Deterministic ordering: kind, time, node, then the larger value first.
fn sort_issues(issues: &mut [DiagnosticIssue]) {
    issues.sort_by(|left, right| {
        left.kind
            .cmp(&right.kind)
            .then_with(|| left.time_s.total_cmp(&right.time_s))
            .then_with(|| left.node.as_str().cmp(right.node.as_str()))
            .then_with(|| right.value.total_cmp(&left.value))
            .then_with(|| left.threshold.total_cmp(&right.threshold))
    });
}

/// Bind-pose world origins, used as the rest-relative segment reference.
fn rest_world_origins(document: &AnimDocument) -> Vec<Vec2> {
    let mut cache: Vec<Option<Affine2>> = vec![None; document.skeleton.nodes.len()];
    let mut origins = Vec::with_capacity(document.skeleton.nodes.len());
    for index in 0..document.skeleton.nodes.len() {
        let world = rest_world(document, index, &mut cache);
        origins.push(Vec2::new(world.tx, world.ty));
    }
    origins
}

fn rest_world(document: &AnimDocument, index: usize, cache: &mut [Option<Affine2>]) -> Affine2 {
    if let Some(world) = cache[index] {
        return world;
    }
    let node = &document.skeleton.nodes[index];
    let world = match node.parent.as_ref() {
        Some(parent) => {
            let parent_index = document
                .skeleton
                .nodes
                .iter()
                .position(|item| &item.id == parent)
                .expect("validated parent exists");
            compose_world(
                Some(rest_world(document, parent_index, cache)),
                node,
                node.rest,
            )
        }
        None => Affine2::from_transform(node.rest),
    };
    cache[index] = Some(world);
    world
}

fn node_world_origin(sample: &crate::Sample, node: &NodeId, index: usize) -> Vec2 {
    let node_sample = sample
        .nodes
        .iter()
        .find(|item| &item.id == node)
        .unwrap_or(&sample.nodes[index]);
    Vec2::new(node_sample.world.tx, node_sample.world.ty)
}

fn node_world_transform(sample: &crate::Sample, node: &NodeId, index: usize) -> Affine2 {
    sample
        .nodes
        .iter()
        .find(|item| &item.id == node)
        .unwrap_or(&sample.nodes[index])
        .world
}

/// Express a world point in a target node's frame. A singular target transform
/// falls back to a translation-only frame so diagnostics stay finite.
fn relative_origin(target_world: Affine2, world_origin: Vec2) -> Vec2 {
    match target_world.try_inverse() {
        Some(inverse) => inverse.transform_point(world_origin),
        None => origin_delta(
            world_origin,
            Vec2::new(target_world.tx, target_world.ty),
        ),
    }
}

fn relative_normal(anchor: Vec2) -> Vec2 {
    let length = anchor.x.hypot(anchor.y);
    if length > 0.0 && length.is_finite() {
        Vec2::new(anchor.x / length, anchor.y / length)
    } else {
        Vec2::new(1.0, 0.0)
    }
}

/// Split relative displacement from the anchor into outward radial separation
/// and tangential slide using the initial target-to-node normal.
fn relative_components(position: Vec2, anchor: Vec2, normal: Vec2) -> (f64, f64) {
    let delta = origin_delta(position, anchor);
    let radial = delta.x * normal.x + delta.y * normal.y;
    let tangent = Vec2::new(delta.x - radial * normal.x, delta.y - radial * normal.y);
    (radial, tangent.x.hypot(tangent.y))
}

fn origin_delta(left: Vec2, right: Vec2) -> Vec2 {
    Vec2::new(left.x - right.x, left.y - right.y)
}

/// Discrete world-origin path turns over the sampled series.
///
/// Only nonzero displacements define a direction, so stationary samples and
/// repeated positions cannot fabricate a turn or a `NaN`. The turn time is the
/// earliest sampled vertex shared by the two displacements, which keeps the
/// reported time stable when zero-length steps sit at the corner.
fn path_turn_diagnostic(origins: &[Vec2], times: &[f64]) -> PathTurnDiagnostic {
    let mut previous_direction: Option<f64> = None;
    let mut previous_vertex_time = times[0];
    let mut max_turn_rad = 0.0;
    let mut max_turn_time_s = times[0];
    let mut total_turn_rad = 0.0;
    for index in 0..origins.len().saturating_sub(1) {
        let delta = origin_delta(origins[index + 1], origins[index]);
        if delta.x == 0.0 && delta.y == 0.0 {
            continue;
        }
        let direction = delta.y.atan2(delta.x);
        if let Some(previous) = previous_direction {
            let turn = shortest_angle_delta(direction, previous).abs();
            total_turn_rad += turn;
            if turn > max_turn_rad {
                max_turn_rad = turn;
                max_turn_time_s = previous_vertex_time;
            }
        }
        previous_direction = Some(direction);
        previous_vertex_time = times[index + 1];
    }
    let corner_ratio = if total_turn_rad > 0.0 {
        (max_turn_rad / total_turn_rad).clamp(0.0, 1.0)
    } else {
        0.0
    };
    PathTurnDiagnostic {
        max_turn_rad,
        max_turn_time_s,
        total_turn_rad,
        corner_ratio,
    }
}

fn origin_distance(left: Vec2, right: Vec2) -> f64 {
    (left.x - right.x).hypot(left.y - right.y)
}

fn update_bounds(bounds: &mut Vec2Bounds, value: Vec2) {
    bounds.min_x = bounds.min_x.min(value.x);
    bounds.max_x = bounds.max_x.max(value.x);
    bounds.min_y = bounds.min_y.min(value.y);
    bounds.max_y = bounds.max_y.max(value.y);
}

fn loop_pose_gap(start: &NodeSample, end: &NodeSample) -> LoopPoseGap {
    let local_translation = origin_delta(end.local.translation, start.local.translation);
    let local_scale = origin_delta(end.local.scale, start.local.scale);
    let world_translation = origin_delta(
        Vec2::new(end.world.tx, end.world.ty),
        Vec2::new(start.world.tx, start.world.ty),
    );
    let world_scale = origin_delta(world_scale(end.world), world_scale(start.world));
    LoopPoseGap {
        local_translation_units: local_translation.x.hypot(local_translation.y),
        local_rotation_rad: shortest_angle_delta(end.local.rotation_rad, start.local.rotation_rad)
            .abs(),
        local_scale: local_scale.x.hypot(local_scale.y),
        world_translation_units: world_translation.x.hypot(world_translation.y),
        world_rotation_rad: shortest_angle_delta(
            world_rotation(end.world),
            world_rotation(start.world),
        )
        .abs(),
        world_scale: world_scale.x.hypot(world_scale.y),
    }
}

fn world_rotation(world: Affine2) -> f64 {
    if world.m11 == 0.0 && world.m21 == 0.0 {
        0.0
    } else {
        world.m21.atan2(world.m11)
    }
}

fn world_scale(world: Affine2) -> Vec2 {
    let scale_x = world.m11.hypot(world.m21);
    let determinant = world.m11 * world.m22 - world.m12 * world.m21;
    let scale_y = if scale_x > 0.0 {
        determinant / scale_x
    } else {
        world.m12.hypot(world.m22)
    };
    Vec2::new(scale_x, scale_y)
}

fn shortest_angle_delta(to: f64, from: f64) -> f64 {
    let full_turn = std::f64::consts::TAU;
    let mut wrapped = (to - from).rem_euclid(full_turn);
    if wrapped > std::f64::consts::PI {
        wrapped -= full_turn;
    }
    wrapped
}
