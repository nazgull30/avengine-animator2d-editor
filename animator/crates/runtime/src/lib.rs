//! Deterministic clip sampler and forward kinematics for animator schema v1.
//!
//! Sampling is a pure function of a validated [`AnimDocument`], an optional
//! clip, an optional named pose, an active skin and a time in seconds. It never
//! mutates the document. Constraints are evaluated in document order after
//! the sampled locals, each weighted by its effective influence (constant
//! `blend` or a keyed per-clip influence curve): IK solves eligible two-link
//! chains analytically and falls back to deterministic CCD for general chains,
//! transform constraints copy selected world-space components, and the schema
//! v2 `look_at`, `rotation_limit` and `copy_transform` modifiers run through the
//! ordered modifier solvers. The separate playback
//! event API ([`start_events`], [`advance_events`]) emits ordered clip events
//! on the absolute clock without making sampling impure. Layered mixing
//! ([`mix`], [`crossfade`]) reuses the same sampling, constraint, kinematic and
//! slot paths over ordered clip layers before computing final drawables.
//! Procedural authoring ([`generate_breathing_clip`],
//! [`generate_walk_cycle_clip`], [`generate_periodic_motion_clip`],
//! [`generate_noise_motion_clip`]) produces
//! editable looping schema clips from explicit joint bindings and finite
//! parameters without mutating documents.
//! Alpha contour extraction ([`trace_alpha_contours`]) turns a raw coverage
//! mask into deterministic closed polygons with clockwise outer and
//! counter-clockwise hole winding, independent of the document format.
//! Contour triangulation ([`triangulate_alpha_contours`]) validates their
//! rectilinear topology and produces a deterministic positively wound mesh
//! covering the same solid area. Triangle defect diagnostics
//! ([`diagnose_mesh_triangles`]) sample a clip's evaluated mesh draws and report
//! bounded, deterministic collapsed and inverted triangles while distinguishing
//! intentional global mirroring from local foldovers. Aggregated motion reports
//! ([`aggregate_motion_report`]) normalize those checks with contact support,
//! loop seams, joint limits, smoothness, posed collisions, balance and path
//! turns into one ordered finding list with units, frames, uncertainty and
//! declared intentional exceptions. Arc-length path sampling
//! ([`PathGeometry`]) resolves open and closed line/Bezier paths into positions
//! and unit tangents by distance, and the `bone_path` constraint places a
//! contiguous bone chain along such a path.
//!
//! See `README.md` in this crate for the matrix layout, interpolation rules,
//! constraint conventions, slot resolution and playback event contract.

use std::collections::HashMap;
use std::fmt;

use avengine_animator_schema::{
    AnimDocument, AttachmentId, AttachmentKind, BlendMode, Clip, ClipId, ClipMaskId, Constraint,
    ConstraintId, ConstraintKind, InfluenceTrack, Interpolation, LayerId, Mask, MaskClipKey, Node,
    NodeId,
    PathTrack, Pivot, PoseId,
    ScalarKey, SkinId, SlotColor, SlotColorKey, SlotId, SlotRange, SlotRangeMask, SlotTintLayer,
    Transform2d, Vec2, Vec2Key,
};
use serde::{Deserialize, Serialize};
use clip_time::source_time;

mod alpha_contours;
mod alpha_triangulation;
mod atlas_regions;
mod angle;
mod balance;
mod chain_phase;
mod clip_time;
mod loop_seam;
mod contact;
mod mass;
mod mesh;
mod mesh_diagnostics;
mod mesh_self_intersections;
mod mix;
mod contact_drift;
mod modifier;
mod motion;
mod motion_filter;
mod motion_report;
mod motion_simplify;
mod motion_variants;
mod noise_motion;
mod parameter;
mod path;
mod path_deform;
mod periodic_motion;
mod path_smoothing;
mod playback;
mod pose_diagnostics;
mod procedural;
mod procedural_bake;
mod retarget;
mod rotation_limit;
mod secondary_motion;
mod weight_shift;

pub use alpha_contours::{
    AlphaContour, AlphaContourError, AlphaContourSet, AlphaMask, ContourOptions, ContourVertex,
    DEFAULT_ALPHA_CONTOUR_THRESHOLD, MAX_ALPHA_MASK_DIMENSION, MAX_ALPHA_MASK_PIXELS, Winding,
    trace_alpha_contours,
};
pub use alpha_triangulation::{
    AlphaTriangulation, AlphaTriangulationError, AlphaTriangulationOptions,
    MAX_ALPHA_TRIANGULATION_INPUT_VERTICES, MAX_ALPHA_TRIANGULATION_TRIANGLES,
    MAX_ALPHA_TRIANGULATION_VERTICES, triangulate_alpha_contours,
    triangulate_alpha_contours_with_options,
};
pub use atlas_regions::{
    AtlasRegionAttachmentRow, AtlasRegionPreview, AtlasRegionQuery, AtlasRegionRow,
    AtlasRegionViolation, MAX_ATLAS_REGION_ATTACHMENTS, MAX_ATLAS_REGION_ROWS,
    preview_atlas_regions, validate_atlas_regions,
};
pub use angle::{
    ANGLE_MODIFIER_MAX_FADE_FRACTION, ANGLE_MODIFIER_MAX_LIMIT_DEGREES, ANGLE_MODIFIER_MAX_WEIGHT,
    ANGLE_MODIFIER_VERSION, AngleJoint, AngleModifierError, AngleModifierPreset, SampleAngleError,
    angle_fade_factor, resolve_angle_offsets, resolve_angle_offsets_at_time, sample_angle_modifier,
};
pub use balance::{
    BALANCE_BOUNDARY_EPSILON, BalanceError, BalanceRelation, BalanceReport, evaluate_balance,
    evaluate_balance_at,
};
pub use chain_phase::{
    ChainPhaseError, ChainPhaseRequest, generate_chain_phase_clip,
};
pub use clip_time::{map_playback_to_source, map_source_to_playback};
pub use contact::{
    ContactPointError, ContactPointWorld, contact_point_world, contact_points_at, contact_points_in,
};
pub use loop_seam::{
    LOOP_SEAM_TOLERANCE, MIN_LOOP_SEAM_KEYS, RepairedLoopSeam, repair_clip_loop_seam,
};
pub use mass::{CenterOfMass, CenterOfMassError, SegmentCenterOfMass, evaluate_center_of_mass};
pub use mesh::{
    MeshBindingError, MeshDeformOverride, MeshDeformSample, MeshDraw, clip_mesh_deform_offsets,
    corrective_shape_weight_deg, mesh_drawables, mesh_drawables_with_deform,
    sample_mesh_deform_offsets, skin_mesh_slot, skin_mesh_slot_with_deform,
};
pub use mesh_diagnostics::{
    DEFAULT_MESH_MIN_AREA_RATIO, MAX_MESH_DIAGNOSTIC_ISSUES, MAX_MESH_DIAGNOSTIC_SAMPLES,
    MAX_MESH_DIAGNOSTIC_TRIANGLE_EVALUATIONS, MIN_MESH_DIAGNOSTIC_SAMPLES,
    MeshSlotTriangleDiagnostic, MeshTriangleDiagnosticsError, MeshTriangleDiagnosticsReport,
    MeshTriangleDiagnosticsRequest, MeshTriangleGeometry, MeshTriangleIssue, MeshTriangleIssueKind,
    MeshTriangleThresholds, diagnose_mesh_triangles, evaluate_mesh_triangles, triangle_signed_area,
};
pub use mesh_self_intersections::{
    MESH_INTERSECTION_EPSILON, MeshIntersectingTriangle, MeshSelfIntersection,
    MeshSelfIntersectionOptions, mesh_self_intersections,
};
pub use pose_diagnostics::{
    DEFAULT_POSE_MAX_DETACHMENT_GROWTH_UNITS, DEFAULT_POSE_MAX_GAP_UNITS,
    DEFAULT_POSE_MAX_STRETCH_RATIO, DEFAULT_POSE_MAX_WEIGHT_GRADIENT,
    DEFAULT_POSE_MIN_OVERLAP_AREA_UNITS2, MAX_POSE_DIAGNOSTIC_FINDINGS,
    MAX_POSE_DIAGNOSTIC_SAMPLES, MIN_POSE_DIAGNOSTIC_SAMPLES, POSE_SEAM_EPSILON,
    PoseDefect, PoseDefectCounts, PoseDefectKind, PoseDiagnosticError, PoseDiagnosticOptions,
    PoseDiagnosticReport, PoseDiagnosticRequest, PoseDiagnosticThresholds, PoseSampleDiagnostics,
    diagnose_pose_defects, evaluate_pose_defects_at,
};
pub use mix::{
    CrossfadeRequest, DiscreteTrackPolicy, MixError, MixLayer, MixLayerMode, MixRequest, crossfade,
    crossfade_with_mesh_deform, mix, mix_with_mesh_deform,
};
pub use contact_drift::{
    ContactDriftCorrection, ContactDriftError, ContactDriftRequest, correct_contact_drift,
};
pub use motion::{
    ContactSlidingDiagnostic, ContactWindow, DiagnosticIssue, IssueSeverity, JointAngleLimit,
    JointLimitDiagnostic, JointLimitViolation, LoopPoseGap, MAX_MOTION_ISSUES,
    MAX_MOTION_SAMPLES, MIN_MOTION_SAMPLES,
    MotionDiagnosticsError, MotionDiagnosticsReport, MotionDiagnosticsRequest, MotionIssueKind,
    MotionIssueThresholds, NodeMotionDiagnostic, PathTurnDiagnostic, SegmentStretchDiagnostic,
    SegmentStretchTolerance, Vec2Bounds, diagnose_motion,
};
pub use motion_report::{
    MAX_MOTION_REPORT_FINDINGS, MotionBalanceReport, MotionBalanceSample, MotionCheckAvailability,
    MotionCheckReport, MotionCollisionReport, MotionCollisionSample, MotionReport,
    MotionReportCheck, MotionReportError, MotionReportException, MotionReportExceptionMatch,
    MotionReportFinding, MotionReportRequest, MotionReportUnits, aggregate_motion_report,
};
pub use motion_filter::{
    DEFAULT_MOTION_FILTER_PASSES, DEFAULT_MOTION_FILTER_STRENGTH, DEFAULT_MOTION_FILTER_TOLERANCE,
    FilteredMotion, MIN_MOTION_FILTER_SEGMENT_KEYS, MotionFilterError, MotionFilterOptions,
    filter_clip_motion,
};
pub use motion_simplify::{
    DEFAULT_MOTION_SIMPLIFY_SAMPLES_PER_SPAN, DEFAULT_MOTION_SIMPLIFY_TOLERANCE,
    MAX_MOTION_SIMPLIFY_SAMPLES_PER_SPAN, MotionSimplifyError, MotionSimplifyOptions,
    SimplifiedMotion, simplify_clip_motion,
};
pub use motion_variants::{
    BakedMotionVariant, MAX_MOTION_VARIANTS, MAX_VARIANT_BAKE_FPS, MAX_VARIANT_BAKE_KEYS,
    MAX_VARIANT_SAMPLES, MIN_VARIANT_SAMPLES, MotionVariant, MotionVariantError,
    MotionVariantsRequest, SupportDrift, SupportPoint, VariantChannelOffsets,
    bake_motion_variant_interval, generate_motion_variants,
};
pub use path_deform::{PathDeformSample, clip_path_deform_offsets, sample_path_deform_offsets};
pub use path::{
    PATH_DEGENERATE_TANGENT, PATH_LENGTH_TOLERANCE, PATH_MAX_KNOTS_PER_SEGMENT, PATH_MAX_SEGMENTS,
    PATH_MAX_SUBDIVISION_DEPTH, PATH_MIN_TANGENT_SPEED, PATH_PARAMETER_BISECTION_STEPS,
    PATH_ZERO_LENGTH_EPSILON, PathError, PathGeometry, PathSample, PathSegment, PathSpec,
};
pub use noise_motion::{
    MAX_NOISE_CHANNELS, MAX_NOISE_KEYS_PER_CHANNEL, MIN_NOISE_INTERVAL_S, NoiseChannel,
    NoiseMotionRequest, generate_noise_motion_clip,
};
pub use path_smoothing::{
    DEFAULT_PATH_SMOOTHING_PASSES, DEFAULT_PATH_SMOOTHING_STRENGTH,
    DEFAULT_PATH_SMOOTHING_TOLERANCE, PathSmoothingError, PathSmoothingOptions, SmoothedPath,
    smooth_path,
};
pub use periodic_motion::{
    MAX_PERIODIC_CHANNELS, MAX_PERIODIC_CYCLES, MIN_PERIOD_S, PeriodicChannel,
    PeriodicMotionError, PeriodicMotionRequest, generate_periodic_motion_clip,
};
pub use playback::{
    EventBatch, MAX_PLAYBACK_EVENTS, PlaybackError, PlaybackEvent, advance_events, start_events,
};
pub use procedural::{
    AnticipationRequest, BindingRole, BreathingRequest, CubicEasing,
    DEFAULT_ARM_PHASE_OFFSET_CYCLES, DEFAULT_LEG_PHASE_OFFSET_CYCLES,
    DEFAULT_TORSO_PHASE_OFFSET_CYCLES, FollowThroughRequest, MAX_DURATION_S,
    MAX_FOLLOW_THROUGH_CYCLES, MAX_ROTATION_AMPLITUDE_RAD, MAX_SQUASH_STRETCH_AMPLITUDE,
    MAX_TRANSLATION_AMPLITUDE_UNITS, MIN_DURATION_S, MIN_FOLLOW_THROUGH_CYCLES,
    MIN_MOTION_ARC_WAYPOINTS, MotionArcRequest, MotionArcWaypoint, ProceduralError,
    SquashStretchRequest, WalkCycleBindings, WalkCyclePhases, WalkCycleRequest,
    generate_anticipation_clip, generate_breathing_clip, generate_follow_through_clip,
    generate_motion_arc_clip, generate_squash_stretch_clip, generate_walk_cycle_clip,
};
pub use procedural_bake::{
    BakedProceduralMotion, DEFAULT_PROCEDURAL_BAKE_SAMPLES_PER_SPAN,
    DEFAULT_PROCEDURAL_BAKE_TOLERANCE, MAX_PROCEDURAL_BAKE_KEYS,
    MAX_PROCEDURAL_BAKE_SAMPLES_PER_SPAN, ProceduralBakeError, ProceduralBakeOptions,
    bake_procedural_motion,
};
pub use retarget::{
    MAX_AMPLITUDE, MAX_SPEED, MIN_AMPLITUDE, MIN_SPEED, RetargetError, RetargetRequest,
    TargetStack, required_schema_version, retarget_clip,
};
pub use rotation_limit::{
    EffectiveRotationLimit, effective_rotation_limits, effective_rotation_limits_at,
    rotation_limit_accepts,
};
pub use secondary_motion::{
    MAX_AMPLITUDE_GAIN, SecondaryChannel, SecondaryMotionError, SecondaryMotionRequest,
    generate_secondary_motion_clip,
};
pub use weight_shift::{WeightShiftError, WeightShiftRequest, generate_weight_shift_clip};

/// Deterministic bisection tolerance on the Bezier parameter `s`.
pub const BEZIER_BISECTION_TOLERANCE: f64 = 1e-12;

/// Affine 2D matrix in a fixed row-vector-free layout.
///
/// The six fields represent the homogeneous matrix
///
/// ```text
/// [ m11 m12 tx ]
/// [ m21 m22 ty ]
/// [  0   0   1 ]
/// ```
///
/// so a point `(x, y)` maps to
/// `(m11*x + m12*y + tx, m21*x + m22*y + ty)`.
/// Composition `a.mul(b)` is `a * b` (apply `b` first, then `a`). This matches
/// standard column-vector matrix multiplication and is identical in Rust and
/// WASM/JS implementations.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Affine2 {
    pub m11: f64,
    pub m12: f64,
    pub m21: f64,
    pub m22: f64,
    pub tx: f64,
    pub ty: f64,
}

impl Affine2 {
    pub const IDENTITY: Self = Self {
        m11: 1.0,
        m12: 0.0,
        m21: 0.0,
        m22: 1.0,
        tx: 0.0,
        ty: 0.0,
    };

    /// Build a matrix from a `T * R * Sh * S` local transform. Rotation is
    /// counter-clockwise around +Z in radians; scale is applied first, then
    /// the dimensionless shear `[[1, shear.x], [shear.y, 1]]`, then rotation,
    /// and translation last.
    #[must_use]
    pub fn from_transform(transform: Transform2d) -> Self {
        let (sin, cos) = transform.rotation_rad.sin_cos();
        let scale_x = transform.scale.x;
        let scale_y = transform.scale.y;
        let shear_x = transform.shear.x;
        let shear_y = transform.shear.y;
        Self {
            m11: (cos - sin * shear_y) * scale_x,
            m12: (cos * shear_x - sin) * scale_y,
            m21: (sin + cos * shear_y) * scale_x,
            m22: (sin * shear_x + cos) * scale_y,
            tx: transform.translation.x,
            ty: transform.translation.y,
        }
    }

    /// Build `T(offset) * R(rotation_rad)` for an attachment pivot.
    #[must_use]
    pub fn from_pivot(pivot: Pivot) -> Self {
        Self::from_transform(Transform2d {
            translation: pivot.offset,
            rotation_rad: pivot.rotation_rad,
            scale: Vec2::ONE,
            shear: Vec2::ZERO,
        })
    }

    /// Multiply `self * rhs`: apply `rhs` first, then `self`.
    #[must_use]
    pub fn mul(self, rhs: Self) -> Self {
        Self {
            m11: self.m11 * rhs.m11 + self.m12 * rhs.m21,
            m12: self.m11 * rhs.m12 + self.m12 * rhs.m22,
            m21: self.m21 * rhs.m11 + self.m22 * rhs.m21,
            m22: self.m21 * rhs.m12 + self.m22 * rhs.m22,
            tx: self.m11 * rhs.tx + self.m12 * rhs.ty + self.tx,
            ty: self.m21 * rhs.tx + self.m22 * rhs.ty + self.ty,
        }
    }

    /// Transform a point by this affine matrix.
    #[must_use]
    pub fn transform_point(self, point: Vec2) -> Vec2 {
        Vec2::new(
            self.m11 * point.x + self.m12 * point.y + self.tx,
            self.m21 * point.x + self.m22 * point.y + self.ty,
        )
    }

    /// Whether every matrix entry is finite.
    #[must_use]
    pub fn is_finite(self) -> bool {
        self.m11.is_finite()
            && self.m12.is_finite()
            && self.m21.is_finite()
            && self.m22.is_finite()
            && self.tx.is_finite()
            && self.ty.is_finite()
    }

    /// Return `inverse(self)` when the matrix is finite and non-singular.
    ///
    /// A non-finite determinant, a zero determinant or a non-finite inverse
    /// returns `None` so singular binds cannot propagate infinities or NaNs.
    #[must_use]
    pub fn try_inverse(self) -> Option<Self> {
        let determinant = self.m11 * self.m22 - self.m12 * self.m21;
        if !determinant.is_finite() || determinant == 0.0 {
            return None;
        }
        let scale = 1.0 / determinant;
        let inverse = Self {
            m11: self.m22 * scale,
            m12: -self.m12 * scale,
            m21: -self.m21 * scale,
            m22: self.m11 * scale,
            tx: (self.m12 * self.ty - self.m22 * self.tx) * scale,
            ty: (self.m21 * self.tx - self.m11 * self.ty) * scale,
        };
        (inverse.m11.is_finite()
            && inverse.m12.is_finite()
            && inverse.m21.is_finite()
            && inverse.m22.is_finite()
            && inverse.tx.is_finite()
            && inverse.ty.is_finite())
        .then_some(inverse)
    }
}

impl Default for Affine2 {
    fn default() -> Self {
        Self::IDENTITY
    }
}

/// Sampling failure. All variants are serializable for WASM/MCP callers.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SampleError {
    /// `time_s` was NaN or infinite.
    NonFiniteTime,
    /// The requested clip id does not exist in the document.
    UnknownClip { clip: ClipId },
    /// The requested active skin id does not exist in the document.
    UnknownSkin { skin: SkinId },
    /// The requested pose id does not exist in the document.
    UnknownPose { pose: PoseId },
    /// An enabled constraint with non-zero blend has an invalid chain or
    /// malformed reference that cannot be solved safely.
    InvalidConstraint {
        constraint: ConstraintId,
        reason: String,
    },
    /// An enabled constraint stopped with non-zero influence at a kind that
    /// cannot be solved safely. Every schema v2 kind has had a solver since the
    /// `spring_bone` slice landed, so ordinary sampling no longer emits this;
    /// the variant stays for callers that match it explicitly.
    UnsupportedConstraint { constraint: ConstraintId },
}

impl fmt::Display for SampleError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NonFiniteTime => write!(f, "sample time must be finite"),
            Self::UnknownClip { clip } => write!(f, "unknown clip {clip:?}"),
            Self::UnknownSkin { skin } => write!(f, "unknown skin {skin:?}"),
            Self::UnknownPose { pose } => write!(f, "unknown pose {pose:?}"),
            Self::InvalidConstraint { constraint, reason } => {
                write!(f, "invalid constraint {constraint:?}: {reason}")
            }
            Self::UnsupportedConstraint { constraint } => write!(
                f,
                "active constraint {constraint:?} is unsupported in this sampling slice"
            ),
        }
    }
}

impl std::error::Error for SampleError {}

/// Inputs of one pure sampling call.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SampleRequest {
    /// Clip to apply. `None` samples only the base pose without clip tracks.
    pub clip: Option<ClipId>,
    /// Optional named pose replacing listed node locals before clip overlay.
    pub pose: Option<PoseId>,
    /// Active skin used to resolve slot attachments.
    pub skin: SkinId,
    /// Sample time in seconds. Finite; normalized per clip looping rules.
    pub time_s: f64,
}

impl SampleRequest {
    /// Convenience constructor for a clip sample with no named pose.
    #[must_use]
    pub fn clip(clip: impl Into<ClipId>, skin: impl Into<SkinId>, time_s: f64) -> Self {
        Self {
            clip: Some(clip.into()),
            pose: None,
            skin: skin.into(),
            time_s,
        }
    }
}

/// Sampled node with local transform and world affine matrix.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NodeSample {
    pub id: NodeId,
    pub parent: Option<NodeId>,
    pub local: Transform2d,
    pub world: Affine2,
}

/// Resolved slot state at the normalized sample time.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SlotSample {
    pub id: SlotId,
    pub bone: NodeId,
    pub layer: LayerId,
    pub draw_order: i32,
    /// Effective per-slot compositing mode; omitted when `normal` source-over.
    #[serde(default, skip_serializing_if = "BlendMode::is_normal")]
    pub blend_mode: BlendMode,
    /// Effective straight RGBA multiplier for this slot, combining the slot's
    /// static tint with any keyed clip color. Omitted when it is the identity
    /// white, so legacy samples keep their exact JSON bytes.
    #[serde(default, skip_serializing_if = "SlotColor::is_white")]
    pub tint: SlotColor,
    /// Effective dark end of a two-color tint, combining the slot's static dark
    /// tint with any keyed dark clip color. Omitted when the slot has no dark
    /// end, so a slot without one keeps its exact legacy sample bytes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dark_tint: Option<SlotColor>,
    /// Resolved attachment id in the active skin, `None` when hidden.
    pub attachment_id: Option<AttachmentId>,
    pub pivot: Option<Pivot>,
    pub kind: Option<AttachmentKind>,
    /// `bone_world * T(pivot.offset) * R(pivot.rotation_rad)` when attached.
    pub attachment_world: Option<Affine2>,
    /// Whether layer visibility, layer mask and attachment resolution all allow
    /// this slot to be drawn.
    pub visible: bool,
    /// Slot range clipping mask applied to this slot, when its slot order falls
    /// inside a schema v4 [`avengine_animator_schema::SlotRangeMask`] range.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub clip_mask: Option<ClipMaskId>,
}

/// Visible drawable in final draw order.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Drawable {
    pub slot: SlotId,
    pub attachment_id: AttachmentId,
    pub layer: LayerId,
    pub draw_order: i32,
    /// Effective per-slot compositing mode; omitted when `normal` source-over.
    #[serde(default, skip_serializing_if = "BlendMode::is_normal")]
    pub blend_mode: BlendMode,
    /// Effective straight RGBA multiplier; omitted when it is the identity.
    #[serde(default, skip_serializing_if = "SlotColor::is_white")]
    pub tint: SlotColor,
    /// Effective dark end of a two-color tint; omitted when the slot has none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dark_tint: Option<SlotColor>,
    pub pivot: Pivot,
    pub kind: AttachmentKind,
    pub attachment_world: Affine2,
    /// Slot range clipping mask the renderer must apply to this drawable, when
    /// the slot falls inside a schema v4 range. Clipping does not hide the
    /// drawable; it only restricts the covered area to the mask polygon.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub clip_mask: Option<ClipMaskId>,
}

/// One resolved slot range clipping mask.
///
/// `polygon` is the mask outline already transformed into document space by the
/// mask bone's sampled world matrix, so previews and exports can build the same
/// clip path without repeating the transform. Draw order is unaffected: only
/// drawables whose `SlotSample::clip_mask` / `Drawable::clip_mask` names this id
/// are clipped.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SlotClip {
    pub id: ClipMaskId,
    pub bone: NodeId,
    pub range: SlotRange,
    pub invert: bool,
    /// Non-empty mask outline in document space.
    pub polygon: Vec<Vec2>,
}

/// Complete immutable sample result.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Sample {
    /// Normalized sample time: clamped for non-looping clips, wrapped into
    /// `[0, duration_s)` for looping clips, or unchanged without a clip.
    pub time_s: f64,
    pub clip: Option<ClipId>,
    pub pose: Option<PoseId>,
    pub skin: SkinId,
    /// Per-node locals and world matrices in document skeleton array order.
    pub nodes: Vec<NodeSample>,
    /// Per-slot effective state in document slot array order.
    pub slots: Vec<SlotSample>,
    /// Visible drawables sorted by `(layer index, draw_order, slot index)`.
    pub drawables: Vec<Drawable>,
    /// Resolved slot range clipping masks in document order. Empty unless the
    /// document declares a schema v4 slot range mask.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub slot_clips: Vec<SlotClip>,
}

/// Evaluate a validated document and request into a deterministic sample.
pub fn sample(document: &AnimDocument, request: &SampleRequest) -> Result<Sample, SampleError> {
    <Sample as Sampler>::evaluate(document, request)
}

/// Sample the skeleton's animated locals and worlds at one clip time.
///
/// This is the same base-pose and clip-track overlay as [`sample`], followed by
/// forward kinematics, but it stops before the constraint pass and before slot
/// or skin resolution. It therefore never needs an active skin and never
/// reports [`SampleError::InvalidConstraint`]. Clips keep their looping rules:
/// the returned locals correspond to [`normalize_time`]'s wrapped or clamped
/// `time_s`, exactly like a full sample.
///
/// Callers that must compare poses across a hierarchy edit use this to read the
/// authored animation instead of a modified result.
pub fn sample_skeleton(
    document: &AnimDocument,
    clip: Option<&ClipId>,
    time_s: f64,
) -> Result<Vec<NodeSample>, SampleError> {
    if !time_s.is_finite() {
        return Err(SampleError::NonFiniteTime);
    }
    let clip = match clip {
        Some(id) => Some(
            document
                .clips
                .iter()
                .find(|clip| &clip.id == id)
                .ok_or_else(|| SampleError::UnknownClip { clip: id.clone() })?,
        ),
        None => None,
    };
    let time_s = source_time(clip, time_s);
    let mut locals: Vec<Transform2d> = document
        .skeleton
        .nodes
        .iter()
        .map(|node| node.local)
        .collect();
    let clip_mask = clip.and_then(|clip| {
        clip.mask
            .as_ref()
            .and_then(|id| document.masks.iter().find(|mask| &mask.id == id))
    });
    if let Some(clip) = clip {
        apply_transform_tracks(clip, clip_mask, document, time_s, &mut locals);
    }
    Ok(forward_kinematics(document, &locals))
}

/// Resolve every node's bind/rest pose through the shared inheritance-aware
/// composition used by sampling and mesh binding.
#[must_use]
pub fn rest_skeleton(document: &AnimDocument) -> Vec<NodeSample> {
    let locals: Vec<Transform2d> = document
        .skeleton
        .nodes
        .iter()
        .map(|node| node.rest)
        .collect();
    forward_kinematics(document, &locals)
}

/// Extension trait offering the same evaluation as [`sample`] as a method.
pub trait Sampler {
    fn evaluate(document: &AnimDocument, request: &SampleRequest) -> Result<Self, SampleError>
    where
        Self: Sized;
}

impl Sample {
    /// Evaluate one sample request, optionally adding per-node radian angle
    /// offsets (indexed by document skeleton node order) to the fresh animated
    /// locals after the pose/clip overlay and before the constraint pass.
    pub(crate) fn evaluate_with_angle_offsets(
        document: &AnimDocument,
        request: &SampleRequest,
        angle_offsets: Option<&[f64]>,
    ) -> Result<Self, SampleError> {
        if !request.time_s.is_finite() {
            return Err(SampleError::NonFiniteTime);
        }

        let clip = match &request.clip {
            Some(id) => Some(
                document
                    .clips
                    .iter()
                    .find(|clip| &clip.id == id)
                    .ok_or_else(|| SampleError::UnknownClip { clip: id.clone() })?,
            ),
            None => None,
        };
        let skin = document
            .skins
            .iter()
            .find(|skin| skin.id == request.skin)
            .ok_or_else(|| SampleError::UnknownSkin {
                skin: request.skin.clone(),
            })?;
        let pose = match &request.pose {
            Some(id) => Some(
                document
                    .poses
                    .iter()
                    .find(|pose| &pose.id == id)
                    .ok_or_else(|| SampleError::UnknownPose { pose: id.clone() })?,
            ),
            None => None,
        };

        let normalized_time = normalize_time(clip, request.time_s);
        let time_s = source_time(clip, normalized_time);

        // Base local pose: node defaults, then named pose replacements.
        let mut locals: Vec<Transform2d> = document
            .skeleton
            .nodes
            .iter()
            .map(|node| node.local)
            .collect();
        if let Some(pose) = pose {
            let node_index: HashMap<&str, usize> = document
                .skeleton
                .nodes
                .iter()
                .enumerate()
                .map(|(i, node)| (node.id.as_str(), i))
                .collect();
            for entry in &pose.nodes {
                if let Some(&i) = node_index.get(entry.node.as_str()) {
                    locals[i] = entry.transform;
                }
            }
        }

        // Clip track overlay, restricted by the clip mask.
        let clip_mask = clip.and_then(|clip| {
            clip.mask
                .as_ref()
                .and_then(|id| document.masks.iter().find(|mask| &mask.id == id))
        });
        if let Some(clip) = clip {
            apply_transform_tracks(clip, clip_mask, document, time_s, &mut locals);
        }

        // Additive angle-modifier offsets touch only fresh animated locals and
        // are never written back, so they cannot accumulate across calls.
        if let Some(offsets) = angle_offsets {
            for (local, offset) in locals.iter_mut().zip(offsets) {
                if *offset != 0.0 {
                    local.rotation_rad += *offset;
                }
            }
        }

        // Constraints run in document order against the current world pose,
        // once, after the pose, the clip overlay and the angle offsets.
        // `spring_bone` replays a bounded window of the unconstrained animated
        // pose, so the pre-constraint locals are kept when such an entry is
        // enabled; no other kind reads them and no document takes the copy
        // otherwise.
        let unconstrained = spring_drive_enabled(document).then(|| locals.clone());
        let influence = InfluenceContext {
            clip,
            time_s,
            base: unconstrained.as_deref(),
            resolved: None,
        };
        apply_constraints(document, &mut locals, Some(influence))?;

        let nodes = forward_kinematics(document, &locals);
        let discrete = clip_discrete_tracks(document, clip, clip_mask, time_s);
        let (slots, drawables, slot_clips) = resolve_slots(document, skin, &nodes, &discrete);
        Ok(Sample {
            time_s: normalized_time,
            clip: request.clip.clone(),
            pose: request.pose.clone(),
            skin: request.skin.clone(),
            nodes,
            slots,
            drawables,
            slot_clips,
        })
    }
}

impl Sampler for Sample {
    fn evaluate(document: &AnimDocument, request: &SampleRequest) -> Result<Self, SampleError> {
        Self::evaluate_with_angle_offsets(document, request, None)
    }
}

/// Clip-local time and clip used to resolve per-constraint influence tracks,
/// plus the composite-mix influence table.
///
/// Ordinary sampling always supplies the sampled clip (or `None` without a
/// clip) and leaves `resolved` empty, so every entry uses
/// `enabled ? track(t) ?? blend : 0`.
///
/// Layered mixing has no single clip time. It supplies an explicit influence
/// table shaped like `document.constraints` — the composite value already
/// resolved from the normalized layer times, weights and modes — and only the
/// highest-order active layer's clip and time as the clip-local temporal
/// driver for `foot_lock` windows and the `spring_bone` replay. Entries in the
/// table are final: they are never re-multiplied by a layer weight.
#[derive(Clone, Copy)]
struct InfluenceContext<'a> {
    clip: Option<&'a Clip>,
    time_s: f64,
    /// Unconstrained animated locals of this sample (before any constraint),
    /// present only when the document enables a `spring_bone` entry. The spring
    /// replay drives from this signal, never from a partially solved stack.
    base: Option<&'a [Transform2d]>,
    /// Pre-resolved influence per constraint in document order, used only by
    /// the composite mixing path.
    resolved: Option<&'a [f64]>,
}

/// Whether any enabled `spring_bone` entry needs the pre-constraint pose as its
/// replay drive.
fn spring_drive_enabled(document: &AnimDocument) -> bool {
    document.constraints.iter().any(|constraint| {
        constraint.enabled && matches!(constraint.kind, ConstraintKind::SpringBone { .. })
    })
}

/// Effective influence of one constraint: `enabled ? track(t) ?? blend : 0`.
///
/// A keyed influence track replaces — never multiplies — the constant `blend`,
/// so a legacy constraint whose `blend` is `0.0` still applies wherever its keys
/// are non-zero. Values are clamped to `0..=1` because cubic Bezier easing may
/// overshoot the key values it interpolates. A disabled constraint is `0.0`
/// regardless of its keys.
///
/// A composite `mix` supplies the index-aligned `resolved` table instead; those
/// values are already the final composite influence and are used as-is.
fn constraint_influence(
    index: usize,
    constraint: &Constraint,
    context: Option<InfluenceContext<'_>>,
) -> f64 {
    if !constraint.enabled {
        return 0.0;
    }
    if let Some(value) = context
        .and_then(|context| context.resolved)
        .and_then(|resolved| resolved.get(index))
    {
        return if value.is_finite() {
            value.clamp(0.0, 1.0)
        } else {
            0.0
        };
    }
    let keyed = keyed_influence_track(
        context.and_then(|context| context.clip),
        &constraint.id,
    )
    .map(|track| sample_scalar_channel(&track.keys, context.map_or(0.0, |context| context.time_s)));
    let influence = keyed.unwrap_or(constraint.blend);
    if influence.is_finite() {
        influence.clamp(0.0, 1.0)
    } else {
        0.0
    }
}

/// The keyed influence curve that overrides `constraint`'s constant `blend`.
///
/// An empty track is ignored: the sampler falls back to `Constraint::blend`,
/// so a reader must not report such an entry as keyed.
fn keyed_influence_track<'a>(
    clip: Option<&'a Clip>,
    constraint: &ConstraintId,
) -> Option<&'a InfluenceTrack> {
    clip.and_then(|clip| {
        clip.influence_tracks
            .iter()
            .find(|track| &track.constraint == constraint)
    })
    .filter(|track| !track.keys.is_empty())
}

/// The keyed path placement track for `constraint`, if the clip owns one.
///
/// A track whose channels are both empty is ignored, so a reader never
/// reports such an entry as keyed. At most one track exists per constraint,
/// which validation guarantees.
fn keyed_path_track<'a>(
    clip: Option<&'a Clip>,
    constraint: &ConstraintId,
) -> Option<&'a PathTrack> {
    clip.and_then(|clip| {
        clip.path_tracks
            .iter()
            .find(|track| &track.constraint == constraint)
    })
    .filter(|track| !track.is_empty())
}

/// Interpolated live-point deformation of one path constraint at the sampled
/// time.
///
/// A clip without a deformation block, or one whose block is empty, yields an
/// empty vector, so a deformation-free document takes no extra work. `time_s` in
/// the influence context is already the source key time, so the block is never
/// retimed twice.
fn path_deformation(
    influence: Option<InfluenceContext<'_>>,
    constraint: &ConstraintId,
) -> Vec<Vec2> {
    influence
        .and_then(|context| {
            context.clip.and_then(|clip| {
                path_deform::clip_path_deform_offsets_at_source_time(
                    clip,
                    constraint,
                    0,
                    context.time_s,
                )
            })
        })
        .unwrap_or_default()
}

/// Effective `spacing` and `start` of one path constraint at the clip-local
/// sample time.
///
/// Each channel is resolved independently: a keyed channel replaces the
/// constraint's authored constant and an unkeyed one keeps it, so a clip can
/// key only the position or only the spacing. Channel values are interpolated
/// before the path is solved. A keyed `spacing` never overshoots between two
/// neighbouring keys, so a cubic ease cannot drive the joint distance to zero
/// or through it; `start` interpolates like any other scalar channel and is
/// then clamped by an open path or wrapped by a closed one when the distance
/// is sampled.
fn path_placement(
    context: Option<InfluenceContext<'_>>,
    constraint: &ConstraintId,
    spacing: f64,
    start: f64,
) -> (f64, f64) {
    let Some(track) = context
        .and_then(|context| context.clip)
        .and_then(|clip| keyed_path_track(Some(clip), constraint))
    else {
        return (spacing, start);
    };
    let time_s = context.map_or(0.0, |context| context.time_s);
    let spacing = if track.spacing.is_empty() {
        spacing
    } else {
        sample_bounded_scalar_channel(&track.spacing, time_s)
    };
    let start = if track.start.is_empty() {
        start
    } else {
        sample_scalar_channel(&track.start, time_s)
    };
    (spacing, start)
}

/// Effective influence of one modifier-stack entry at a clip-local `time_s`.
///
/// This is the same resolution the sampler applies: `enabled ?
/// influence_track(t) ?? blend : 0`, with a keyed track replacing the constant
/// `blend` and the sampled value clamped to `0..=1`. The `clip` is optional
/// because a sample without a clip never resolves a keyed curve. Returns
/// `None` when `constraint` is not in the document's stack.
///
/// `time_s` is the clip-local sample time. It must already be normalized the
/// way [`SampleRequest`] normalizes it (clamped for a non-looping clip, wrapped
/// into `0..duration_s` for a looping one); this helper does not normalize.
#[must_use]
pub fn constraint_influence_at(
    document: &AnimDocument,
    clip: Option<&ClipId>,
    time_s: f64,
    constraint: &ConstraintId,
) -> Option<f64> {
    let index = document
        .constraints
        .iter()
        .position(|entry| &entry.id == constraint)?;
    let clip = clip.and_then(|id| document.clips.iter().find(|entry| &entry.id == id));
    Some(constraint_influence(
        index,
        &document.constraints[index],
        Some(InfluenceContext {
            clip,
            time_s,
            base: None,
            resolved: None,
        }),
    ))
}

/// Whether `constraint` resolves its influence from a keyed curve in `clip`.
///
/// True only when the clip owns a non-empty `influence_tracks` entry for the
/// constraint, because that is when the sampler reads a key at `time_s`
/// instead of `Constraint::blend`. A missing clip, another clip or an empty
/// track reports `false`, matching the sampler's own fallback.
#[must_use]
pub fn constraint_influence_is_keyed(
    document: &AnimDocument,
    clip: Option<&ClipId>,
    constraint: &ConstraintId,
) -> bool {
    let clip = clip.and_then(|id| document.clips.iter().find(|entry| &entry.id == id));
    keyed_influence_track(clip, constraint).is_some()
}

/// One entry of the sampler's effective constraint evaluation order.
///
/// The order is read-only metadata about how [`sample`] runs the stack, not a
/// change to it: it is a pure function of the document.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct EvaluationStep {
    /// Constraint id, matching `document.constraints[index].id`.
    pub id: ConstraintId,
    /// Position of the entry in `document.constraints`.
    pub document_index: usize,
    /// Number of `parameter_driver` links between this entry and a source that
    /// reads no driven parameter, so a source has depth `0`. Absent for a
    /// stack entry, which always runs after the whole pre-pass.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub driver_depth: Option<usize>,
}

/// The effective constraint evaluation order of one document.
///
/// [`sample`] runs two phases and this mirrors both exactly:
///
/// 1. `driver_prepass` writes every enabled `parameter_driver` target before
///    any other entry. It is built by the same dependency resolution the
///    sampler uses, so a writer appears before the entries that read its
///    target and independent entries keep document order. Array order never
///    decides this phase.
/// 2. `constraint_stack` then runs every remaining entry in document order,
///    recomputing forward kinematics before each one, so a later entry reads
///    the pose an earlier one produced.
///
/// Both lists are static: an entry that is disabled or whose influence is
/// zero at the sampled time stays listed, because the resolved influence is a
/// function of the clip and time, not of the document.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ConstraintEvaluationOrder {
    /// `parameter_driver` entries in the order the pre-pass writes them.
    pub driver_prepass: Vec<EvaluationStep>,
    /// Every non-driver entry in document order.
    pub constraint_stack: Vec<EvaluationStep>,
}

/// Effective constraint evaluation order of `document`.
///
/// This reuses the sampler's own dependency resolution, so the reported order
/// cannot drift from the order [`sample`] applies, and the same document that
/// makes the sampler reject a duplicate writer or a driver cycle fails here
/// with the same [`SampleError`]. Read-only: it never mutates the document.
///
pub fn evaluation_order(
    document: &AnimDocument,
) -> Result<ConstraintEvaluationOrder, SampleError> {
    let plan = parameter::ParameterPlan::build(document)?;
    let driver_prepass = plan
        .order()
        .iter()
        .map(|&index| EvaluationStep {
            id: document.constraints[index].id.clone(),
            document_index: index,
            driver_depth: Some(plan.depth(index)),
        })
        .collect();
    let constraint_stack = document
        .constraints
        .iter()
        .enumerate()
        .filter(|(_, constraint)| {
            !matches!(constraint.kind, ConstraintKind::ParameterDriver { .. })
        })
        .map(|(index, constraint)| EvaluationStep {
            id: constraint.id.clone(),
            document_index: index,
            driver_depth: None,
        })
        .collect();
    Ok(ConstraintEvaluationOrder {
        driver_prepass,
        constraint_stack,
    })
}

/// Structural `spring_bone` chain of one constraint pass.
///
/// A spring can only add translation to its own node's local transform, so a
/// solved earlier spring that sits on an ancestor of a later spring's node is a
/// genuine parent→child link: the child's drive has to include the parent's lag
/// or the chain reads as independent per-joint springs.
///
/// The link is structural and order-based, so the semantics stay a pure
/// function of the document and the sampled time: the *nearest* ancestor
/// `spring_bone` node is the only candidate, a spring never observes a later
/// entry (document order decides), and a link whose solved track is empty (the
/// entry was disabled, had no influence at this time or kept an invalid
/// parameter set) leaves the child standalone instead of reaching past it.
struct SpringChain {
    parents: Vec<Option<usize>>,
    /// Node indices that own a `spring_bone` entry.
    spring_nodes: Vec<bool>,
    /// Node indices worth retaining a solved track for, because a later spring
    /// entry names them as its nearest ancestor spring.
    retained: Vec<bool>,
}

impl SpringChain {
    fn build(document: &AnimDocument, node_index: &HashMap<&str, usize>) -> Option<Self> {
        if !document
            .constraints
            .iter()
            .any(|constraint| matches!(constraint.kind, ConstraintKind::SpringBone { .. }))
        {
            return None;
        }
        let nodes = &document.skeleton.nodes;
        let parents: Vec<Option<usize>> = nodes
            .iter()
            .map(|node| {
                node.parent
                    .as_ref()
                    .and_then(|parent| node_index.get(parent.as_str()).copied())
            })
            .collect();
        let mut spring_nodes = vec![false; nodes.len()];
        for constraint in &document.constraints {
            if let ConstraintKind::SpringBone { node, .. } = &constraint.kind {
                if let Some(&index) = node_index.get(node.as_str()) {
                    spring_nodes[index] = true;
                }
            }
        }
        let mut chain = Self {
            parents,
            spring_nodes,
            retained: vec![false; nodes.len()],
        };
        // Retain a track only for a node some later entry actually links to.
        for constraint in &document.constraints {
            if let ConstraintKind::SpringBone { node, .. } = &constraint.kind {
                if let Some(&index) = node_index.get(node.as_str()) {
                    if let Some(source) = chain.source(index) {
                        chain.retained[source] = true;
                    }
                }
            }
        }
        Some(chain)
    }

    /// Nearest strict ancestor that owns a `spring_bone` entry.
    fn source(&self, index: usize) -> Option<usize> {
        let mut cursor = self.parents.get(index).copied().flatten();
        let mut walk = 0;
        while let Some(current) = cursor {
            if walk >= modifier::SPRING_CHAIN_MAX_WALK {
                return None;
            }
            if self.spring_nodes[current] {
                return Some(current);
            }
            cursor = self.parents[current];
            walk += 1;
        }
        None
    }

    /// `source` plus every node that inherits its transform.
    fn descendants(&self, source: usize) -> Vec<usize> {
        let mut affected = Vec::new();
        for index in 0..self.parents.len() {
            let mut cursor = Some(index);
            let mut walk = 0;
            while let Some(current) = cursor {
                if current == source {
                    affected.push(index);
                    break;
                }
                if walk >= modifier::SPRING_CHAIN_MAX_WALK {
                    break;
                }
                cursor = self.parents[current];
                walk += 1;
            }
        }
        affected
    }
}

fn apply_constraints(
    document: &AnimDocument,
    locals: &mut [Transform2d],
    influence: Option<InfluenceContext<'_>>,
) -> Result<(), SampleError> {
    let nodes = &document.skeleton.nodes;
    let node_index: HashMap<&str, usize> = nodes
        .iter()
        .enumerate()
        .map(|(i, node)| (node.id.as_str(), i))
        .collect();
    let solve_context = modifier::SolveContext::new(document, &node_index);
    // Overlapping secondary motion along a parent→child chain: an earlier entry's
    // solved displacement record, kept only for nodes a later spring links to.
    let chain = SpringChain::build(document, &node_index);
    let mut tracks: Vec<Option<modifier::SpringTrack>> = match &chain {
        Some(chain) => vec![None; chain.parents.len()],
        None => Vec::new(),
    };
    let mut retained_points = 0usize;
    let mut retained_tracks = 0usize;

    // `parameter_driver` entries write their targets before the document-ordered
    // stack and in dependency order rather than array order, so a multi-hop
    // chain resolves in one pass and later constraints read the driven values.
    // The plan is empty for every document that has no driver, which is the
    // legacy path unchanged.
    let parameter_plan = parameter::ParameterPlan::build(document)?;
    if !parameter_plan.is_empty() {
        let weights: Vec<f64> = document
            .constraints
            .iter()
            .enumerate()
            .map(|(index, constraint)| constraint_influence(index, constraint, influence))
            .collect();
        parameter_plan.apply(document, locals, &weights)?;
    }

    for (constraint_index, constraint) in document.constraints.iter().enumerate() {
        let weight = constraint_influence(constraint_index, constraint, influence);
        if weight == 0.0 {
            continue;
        }
        let pre = locals.to_vec();
        // Forward kinematics is recomputed per entry, so every constraint reads
        // the pose produced by all earlier constraints in document order.
        let worlds = forward_worlds(document, locals);
        match &constraint.kind {
            ConstraintKind::Ik {
                chain,
                target,
                iterations,
                tolerance,
                pole,
            } => {
                let chain_indices = resolve_ik_chain(&constraint.id, nodes, &node_index, chain)?;
                let target_index = *node_index.get(target.as_str()).ok_or_else(|| {
                    SampleError::InvalidConstraint {
                        constraint: constraint.id.clone(),
                        reason: format!("unknown IK target {target:?}"),
                    }
                })?;
                let target_point = world_origin(worlds[target_index]);
                solve_ik(
                    document,
                    locals,
                    &chain_indices,
                    target_point,
                    *iterations,
                    *tolerance,
                    *pole,
                );
                for &index in &chain_indices {
                    locals[index] = blend_transform(pre[index], locals[index], weight);
                }
            }
            ConstraintKind::Transform {
                node,
                target,
                translation,
                rotation,
                scale,
                offset,
            } => {
                let node_index_value = *node_index.get(node.as_str()).ok_or_else(|| {
                    SampleError::InvalidConstraint {
                        constraint: constraint.id.clone(),
                        reason: format!("unknown transform node {node:?}"),
                    }
                })?;
                let target_index = *node_index.get(target.as_str()).ok_or_else(|| {
                    SampleError::InvalidConstraint {
                        constraint: constraint.id.clone(),
                        reason: format!("unknown transform target {target:?}"),
                    }
                })?;
                if node_index_value == target_index {
                    return Err(SampleError::InvalidConstraint {
                        constraint: constraint.id.clone(),
                        reason: "transform node and target must differ".to_owned(),
                    });
                }
                let node = &nodes[node_index_value];
                // Parent space follows the node's inheritance flags, so the
                // solved local rotation and scale cancel only the component the
                // node actually inherited.
                let parent_world = match &node.parent {
                    Some(parent) => inherited_parent_frame(
                        worlds[*node_index
                            .get(parent.as_str())
                            .expect("validated document parent must exist")],
                        node,
                    ),
                    None => Affine2::IDENTITY,
                };
                let mut candidate = pre[node_index_value];
                let target_trs = decompose_world(worlds[target_index]);
                let parent_trs = decompose_world(parent_world);
                if *translation {
                    if let Some(inverse_parent) = affine_inverse(parent_world) {
                        candidate.translation =
                            inverse_parent.transform_point(world_origin(worlds[target_index]));
                    }
                }
                if *rotation {
                    candidate.rotation_rad = target_trs.rotation_rad - parent_trs.rotation_rad;
                }
                if *scale {
                    candidate.scale.x = copy_ratio(target_trs.scale.x, parent_trs.scale.x);
                    candidate.scale.y = copy_ratio(target_trs.scale.y, parent_trs.scale.y);
                }
                candidate.translation.x += offset.translation.x;
                candidate.translation.y += offset.translation.y;
                candidate.rotation_rad += offset.rotation_rad;
                candidate.scale.x *= offset.scale.x;
                candidate.scale.y *= offset.scale.y;
                locals[node_index_value] =
                    blend_transform(pre[node_index_value], candidate, weight);
            }
            ConstraintKind::LookAt {
                node,
                target,
                offset_rad,
                max_angle_rad,
            } => {
                let (index, candidate) = modifier::solve_look_at(
                    &solve_context,
                    &constraint.id,
                    locals,
                    &worlds,
                    node,
                    *target,
                    *offset_rad,
                    *max_angle_rad,
                )?;
                locals[index] = blend_transform(pre[index], candidate, weight);
            }
            ConstraintKind::RotationLimit {
                node,
                min_rad,
                max_rad,
            } => {
                let (index, candidate) = modifier::solve_rotation_limit(
                    &solve_context,
                    &constraint.id,
                    locals,
                    node,
                    *min_rad,
                    *max_rad,
                )?;
                locals[index] = blend_transform(pre[index], candidate, weight);
            }
            ConstraintKind::CopyTransform {
                source,
                target,
                coefficients,
            } => {
                let (index, candidate) = modifier::solve_copy_transform(
                    &solve_context,
                    &constraint.id,
                    locals,
                    &worlds,
                    source,
                    target,
                    coefficients,
                )?;
                locals[index] = blend_transform(pre[index], candidate, weight);
            }
            ConstraintKind::BonePath {
                chain,
                path,
                spacing,
                start,
                mode,
            } => {
                // Keyed placement and the keyed curve deformation are resolved
                // first, then the evaluated path is solved with the sampled
                // distance and spacing, so an open path still clamps and a
                // closed path still wraps.
                let (spacing, start) =
                    path_placement(influence, &constraint.id, *spacing, *start);
                let path =
                    path_deform::offset_path_spec(path, &path_deformation(influence, &constraint.id));
                let solved = modifier::solve_bone_path(
                    &solve_context,
                    &constraint.id,
                    locals,
                    &worlds,
                    chain,
                    &path,
                    spacing,
                    start,
                    *mode,
                )?;
                for (index, candidate) in solved {
                    locals[index] = blend_transform(pre[index], candidate, weight);
                }
            }
            ConstraintKind::WeightedPath {
                chain,
                path,
                spacing,
                start,
                mode,
            } => {
                // The live curve and its deformation are resolved before this
                // entry solves it; the keyed placement is interpolated on the
                // same pre-solve step.
                let (spacing, start) =
                    path_placement(influence, &constraint.id, *spacing, *start);
                let deformation = path_deformation(influence, &constraint.id);
                let solved = modifier::solve_weighted_path(
                    &solve_context,
                    &constraint.id,
                    locals,
                    &worlds,
                    chain,
                    path,
                    &deformation,
                    spacing,
                    start,
                    *mode,
                )?;
                for (index, candidate) in solved {
                    locals[index] = blend_transform(pre[index], candidate, weight);
                }
            }
            ConstraintKind::TwoBoneIk {
                root,
                mid,
                tip,
                target,
                pole,
                stretch_limit,
                squash_limit,
            } => {
                let solved = modifier::solve_two_bone_ik(
                    &solve_context,
                    &constraint.id,
                    locals,
                    &worlds,
                    root,
                    mid,
                    tip,
                    target,
                    *pole,
                    *stretch_limit,
                    *squash_limit,
                )?;
                for (index, candidate) in solved {
                    locals[index] = blend_transform(pre[index], candidate, weight);
                }
            }
            ConstraintKind::FootLock {
                node,
                anchor,
                windows,
            } => {
                // Windows are clip-local, so a sample without a clip cannot
                // resolve them; the entry is inert rather than an error.
                if let Some(context) = influence.filter(|context| context.clip.is_some()) {
                    let solved = modifier::solve_foot_lock(
                        &solve_context,
                        &constraint.id,
                        locals,
                        &worlds,
                        node,
                        *anchor,
                        windows,
                        context.time_s,
                    )?;
                    for (index, candidate) in solved {
                        locals[index] = blend_transform(pre[index], candidate, weight);
                    }
                }
            }
            ConstraintKind::SpringBone {
                node,
                stiffness,
                damping,
                mass,
                gravity,
                max_offset,
                history,
            } => {
                // The drive is the unconstrained animated pose: the sampler's
                // pre-constraint locals when it supplied them, otherwise the
                // pose this entry already sees (the layered `mix` path, which
                // has no single clip time and therefore no moving drive).
                let base: &[Transform2d] =
                    influence.and_then(|context| context.base).unwrap_or(&pre);
                let clip = influence.and_then(|context| context.clip);
                let clip_mask = clip.and_then(|clip| {
                    clip.mask
                        .as_ref()
                        .and_then(|id| document.masks.iter().find(|mask| &mask.id == id))
                });
                let index = solve_context.index(&constraint.id, "spring_bone", node)?;
                // An earlier spring on the nearest ancestor drives this entry, so
                // the chain's lag overlaps instead of resolving per joint.
                let source = chain
                    .as_ref()
                    .and_then(|chain| chain.source(index))
                    .filter(|source| tracks.get(*source).is_some_and(|track| track.is_some()));
                let affected = match (chain.as_ref(), source) {
                    (Some(chain), Some(source)) => chain.descendants(source),
                    _ => Vec::new(),
                };
                let solved = {
                    let feed = source.and_then(|source| {
                        tracks
                            .get(source)
                            .and_then(|track| track.as_ref())
                            .map(|track| modifier::SpringFeed::new(track, &affected))
                    });
                    let drive =
                        modifier::SpringDrive::new(document, clip, clip_mask, base).with_feed(feed);
                    modifier::solve_spring_bone(
                        &solve_context,
                        &constraint.id,
                        locals,
                        &worlds,
                        node,
                        *stiffness,
                        *damping,
                        *mass,
                        *gravity,
                        *max_offset,
                        history,
                        influence.map_or(0.0, |context| context.time_s),
                        &drive,
                    )?
                };
                let solved_index = solved.index;
                locals[solved_index] = blend_transform(pre[solved_index], solved.transform, weight);
                // Record what the stack actually applied, then keep the record
                // only when a later entry links to this node and the pass budget
                // allows it. The budget keeps a pathological document bounded
                // without changing the result of any chain inside the limits.
                let retain = chain.as_ref().is_some_and(|chain| {
                    chain.retained.get(solved_index).copied().unwrap_or(false)
                        && retained_tracks < modifier::SPRING_CHAIN_MAX_TRACKS
                        && retained_points + solved.track.point_count()
                            <= modifier::SPRING_CHAIN_MAX_POINTS
                });
                if retain {
                    let applied = Vec2::new(
                        locals[solved_index].translation.x - pre[solved_index].translation.x,
                        locals[solved_index].translation.y - pre[solved_index].translation.y,
                    );
                    let parent_world = solve_context.parent_world(&worlds, solved_index);
                    let track = solved
                        .track
                        .applied(weight, modifier::transform_direction(parent_world, applied));
                    if track.point_count() > 0 {
                        retained_points += track.point_count();
                        retained_tracks += 1;
                        tracks[solved_index] = Some(track);
                    }
                }
            }
            // Parameter drivers were already applied to `locals` in dependency
            // order before this loop, so nothing is left to do per entry. The
            // loop still visits the entry because its index participates in the
            // shared influence weighting and in the spring chain's ordering.
            ConstraintKind::ParameterDriver { .. } => {}
        }
    }
    Ok(())
}

fn resolve_ik_chain(
    constraint: &ConstraintId,
    nodes: &[avengine_animator_schema::Node],
    node_index: &HashMap<&str, usize>,
    chain: &[NodeId],
) -> Result<Vec<usize>, SampleError> {
    if chain.is_empty() {
        return Err(SampleError::InvalidConstraint {
            constraint: constraint.clone(),
            reason: "IK chain is empty".to_owned(),
        });
    }
    let mut indices = Vec::with_capacity(chain.len());
    for (position, id) in chain.iter().enumerate() {
        let index = *node_index
            .get(id.as_str())
            .ok_or_else(|| SampleError::InvalidConstraint {
                constraint: constraint.clone(),
                reason: format!("unknown IK chain node {id:?}"),
            })?;
        if indices.contains(&index) {
            return Err(SampleError::InvalidConstraint {
                constraint: constraint.clone(),
                reason: format!("duplicate IK chain node {id:?}"),
            });
        }
        if position > 0 {
            let previous = &nodes[indices[position - 1]];
            let is_child = nodes[index]
                .parent
                .as_ref()
                .is_some_and(|parent| parent == &previous.id);
            if !is_child {
                return Err(SampleError::InvalidConstraint {
                    constraint: constraint.clone(),
                    reason: format!(
                        "IK chain must be contiguous parent-to-child root-to-tip; {id:?} is not a child of {:?}",
                        previous.id
                    ),
                });
            }
        }
        indices.push(index);
    }
    Ok(indices)
}

fn solve_ik(
    document: &AnimDocument,
    locals: &mut [Transform2d],
    chain: &[usize],
    target_point: Vec2,
    iterations: u32,
    tolerance: f64,
    pole: Option<Vec2>,
) {
    let nodes = &document.skeleton.nodes;
    let tip_index = *chain.last().expect("validated IK chain is non-empty");

    if iterations > 0 {
        let initial_worlds = forward_worlds(document, locals);
        if try_solve_two_link_ik(
            document,
            locals,
            chain,
            &initial_worlds,
            target_point,
            tolerance,
            pole,
        ) {
            return;
        }
    }

    // Pole bias: steer each parent joint's next child origin toward the
    // document-space pole before CCD iterations. CCD then converges from the
    // pole-biased starting pose; the pole is a deterministic bias, not a hard
    // spatial clamp.
    if let Some(pole) = pole {
        if chain.len() >= 2 {
            for pair in chain.windows(2) {
                let worlds = forward_worlds(document, locals);
                let child_origin = world_origin(worlds[pair[1]]);
                rotate_joint_toward(document, locals, &worlds, pair[0], child_origin, pole);
            }
        }
    }

    for _ in 0..iterations {
        let worlds = forward_worlds(document, locals);
        let end = chain_end(&worlds, nodes, tip_index);
        if point_distance(end, target_point) <= tolerance {
            break;
        }
        // CCD pass tip-to-root. Worlds are refreshed before each joint so
        // every rotation is applied against the exact current pose, including
        // non-uniform scales and arbitrary parent rotations.
        for &joint in chain.iter().rev() {
            let worlds = forward_worlds(document, locals);
            let end = chain_end(&worlds, nodes, tip_index);
            rotate_joint_toward(document, locals, &worlds, joint, end, target_point);
        }
    }
}

/// Analytic solve for a two-node chain with a rigid link between the joint
/// origins. The first local translation is converted to an offset direction
/// (first link angle = base rotation + offset angle), and the tip extends along
/// the second node's local `+X` axis. Returns `None` for ineligible or singular
/// chains so the caller keeps the general CCD path.
fn try_solve_two_link_ik(
    document: &AnimDocument,
    locals: &mut [Transform2d],
    chain: &[usize],
    worlds: &[Affine2],
    target_point: Vec2,
    tolerance: f64,
    pole: Option<Vec2>,
) -> bool {
    if chain.len() != 2 {
        return false;
    }
    let nodes = &document.skeleton.nodes;
    let base_index = chain[0];
    let tip_index = chain[1];
    let base_node = &nodes[base_index];
    let tip_node = &nodes[tip_index];

    let parent_world = match &base_node.parent {
        Some(parent) => match nodes.iter().position(|node| &node.id == parent) {
            Some(index) => inherited_parent_frame(worlds[index], base_node),
            None => return false,
        },
        None => Affine2::IDENTITY,
    };
    let Some(inverse_parent) = affine_inverse(parent_world) else {
        return false;
    };

    let base = locals[base_index];
    let tip = locals[tip_index];
    let base_scale = base.scale;
    if !base_scale.x.is_finite()
        || !base_scale.y.is_finite()
        || base_scale.x <= 0.0
        || base_scale.y <= 0.0
        || (base_scale.x - base_scale.y).abs()
            > 1e-12 * base_scale.x.abs().max(base_scale.y.abs()).max(1.0)
    {
        return false;
    }
    if !tip.scale.x.is_finite() || tip.scale.x <= 0.0 {
        return false;
    }
    let tip_length = tip_node.length.unwrap_or(0.0);
    if !tip_length.is_finite() || tip_length <= 0.0 {
        return false;
    }
    let offset = tip.translation;
    if !offset.x.is_finite() || !offset.y.is_finite() {
        return false;
    }
    let base_rotation = base.rotation_rad;
    let tip_rotation = tip.rotation_rad;
    if !base_rotation.is_finite() || !tip_rotation.is_finite() {
        return false;
    }

    let first_length = base_scale.x * offset.x.hypot(offset.y);
    let second_length = base_scale.x * tip.scale.x * tip_length;
    if !first_length.is_finite()
        || !second_length.is_finite()
        || first_length <= 0.0
        || second_length <= 0.0
    {
        return false;
    }
    let offset_angle = offset.y.atan2(offset.x);
    if !offset_angle.is_finite() {
        return false;
    }

    let target_local = inverse_parent.transform_point(target_point);
    if !target_local.x.is_finite() || !target_local.y.is_finite() {
        return false;
    }
    let origin = base.translation;
    let delta = Vec2::new(target_local.x - origin.x, target_local.y - origin.y);
    let distance = delta.x.hypot(delta.y);
    if !distance.is_finite() {
        return false;
    }

    let current_end = chain_end(worlds, nodes, tip_index);
    if point_distance(current_end, target_point) <= tolerance {
        return true;
    }
    if distance <= 1e-12 * first_length.max(second_length).max(1.0) {
        return false;
    }

    let target_angle = delta.y.atan2(delta.x);
    let min_reach = (first_length - second_length).abs();
    let max_reach = first_length + second_length;
    let (first_angle, second_angle) = if distance >= max_reach {
        // Best effort: fully extended toward the target.
        (target_angle, target_angle)
    } else if distance <= min_reach {
        // Best effort: folded as tightly as the two links allow.
        if first_length >= second_length {
            (target_angle, target_angle + std::f64::consts::PI)
        } else {
            (target_angle + std::f64::consts::PI, target_angle)
        }
    } else {
        let cosine = ((first_length * first_length + distance * distance
            - second_length * second_length)
            / (2.0 * first_length * distance))
            .clamp(-1.0, 1.0);
        let gamma = cosine.acos();
        let side = choose_two_link_bend_side(
            delta,
            origin,
            offset_angle,
            tip_rotation,
            inverse_parent,
            pole,
        );
        let first_angle = target_angle + side * gamma;
        let elbow = Vec2::new(
            origin.x + first_length * first_angle.cos(),
            origin.y + first_length * first_angle.sin(),
        );
        let second_vector = Vec2::new(target_local.x - elbow.x, target_local.y - elbow.y);
        let second_angle = second_vector.y.atan2(second_vector.x);
        (first_angle, second_angle)
    };
    if !first_angle.is_finite() || !second_angle.is_finite() {
        return false;
    }

    // The first link direction is base rotation + offset angle; the second link
    // direction is base rotation + tip rotation. Keep solved rotations on the
    // nearest 2*pi-equivalent branch to the incoming locals so raw-radian
    // blending stays continuous.
    let desired_base_rotation = first_angle - offset_angle;
    let new_base_rotation = base_rotation + wrap_angle(desired_base_rotation - base_rotation);
    let desired_tip_rotation = second_angle - new_base_rotation;
    let new_tip_rotation = tip_rotation + wrap_angle(desired_tip_rotation - tip_rotation);
    if !new_base_rotation.is_finite() || !new_tip_rotation.is_finite() {
        return false;
    }
    locals[base_index].rotation_rad = new_base_rotation;
    locals[tip_index].rotation_rad = new_tip_rotation;
    true
}

/// Sine-based on-line tolerance shared by both two-link solvers: a reference
/// point whose perpendicular distance from the base-target line is at most this
/// fraction of `|delta| * |relative|` counts as sitting on that line. Exact
/// zero comparisons would let rounding noise at that scale pick a branch, and a
/// branch flip moves the elbow by the full `2 * gamma` sweep of the solve.
pub(crate) const BEND_SIDE_EPSILON: f64 = 1e-9;

/// Side of the base-target line that a reference `relative` point sits on, in
/// the space of `delta`: `Some(+1)` for the mathematically positive side,
/// `Some(-1)` for the negative side, and `None` when the point lies on the line
/// within [`BEND_SIDE_EPSILON`] of it, or when either vector is non-finite or
/// degenerate.
pub(crate) fn off_line_side(delta: Vec2, relative: Vec2) -> Option<f64> {
    let cross = delta.x * relative.y - delta.y * relative.x;
    let magnitude = delta.x.hypot(delta.y) * relative.x.hypot(relative.y);
    if !cross.is_finite() || !magnitude.is_finite() || magnitude <= 0.0 {
        return None;
    }
    if cross.abs() <= BEND_SIDE_EPSILON * magnitude {
        return None;
    }
    Some(if cross > 0.0 { 1.0 } else { -1.0 })
}

fn choose_two_link_bend_side(
    delta: Vec2,
    origin: Vec2,
    offset_angle: f64,
    tip_rotation: f64,
    inverse_parent: Affine2,
    pole: Option<Vec2>,
) -> f64 {
    if let Some(pole_point) = pole {
        let pole_local = inverse_parent.transform_point(pole_point);
        if pole_local.x.is_finite() && pole_local.y.is_finite() {
            let pole_relative = Vec2::new(pole_local.x - origin.x, pole_local.y - origin.y);
            if let Some(side) = off_line_side(delta, pole_relative) {
                return side;
            }
        }
    }
    // Without a pole off the base-target line, preserve the incoming bend
    // direction (the second link's turn relative to the first) rather than the
    // incoming elbow side of a target line that sweeps past it; a straight
    // incoming chain takes the deterministic positive side.
    let first_link = Vec2::new(offset_angle.cos(), offset_angle.sin());
    let second_link = Vec2::new(tip_rotation.cos(), tip_rotation.sin());
    off_line_side(second_link, first_link).unwrap_or(1.0)
}

fn forward_worlds(document: &AnimDocument, locals: &[Transform2d]) -> Vec<Affine2> {
    forward_kinematics(document, locals)
        .into_iter()
        .map(|node| node.world)
        .collect()
}

fn chain_end(worlds: &[Affine2], nodes: &[avengine_animator_schema::Node], tip: usize) -> Vec2 {
    let length = nodes[tip].length.unwrap_or(0.0);
    worlds[tip].transform_point(Vec2::new(length, 0.0))
}

fn world_origin(world: Affine2) -> Vec2 {
    Vec2::new(world.tx, world.ty)
}

fn rotate_joint_toward(
    document: &AnimDocument,
    locals: &mut [Transform2d],
    worlds: &[Affine2],
    joint: usize,
    current_point_world: Vec2,
    target_point_world: Vec2,
) {
    let nodes = &document.skeleton.nodes;
    let node = &nodes[joint];
    let node_index: HashMap<&str, usize> = nodes
        .iter()
        .enumerate()
        .map(|(i, item)| (item.id.as_str(), i))
        .collect();
    let parent_world = match &node.parent {
        Some(parent) => inherited_parent_frame(
            worlds[*node_index
                .get(parent.as_str())
                .expect("validated document parent must exist")],
            node,
        ),
        None => Affine2::IDENTITY,
    };
    let Some(inverse_parent) = affine_inverse(parent_world) else {
        return;
    };
    let origin = locals[joint].translation;
    let current = inverse_parent.transform_point(current_point_world);
    let target = inverse_parent.transform_point(target_point_world);
    let current_vector = Vec2::new(current.x - origin.x, current.y - origin.y);
    let target_vector = Vec2::new(target.x - origin.x, target.y - origin.y);
    let current_length_squared =
        current_vector.x * current_vector.x + current_vector.y * current_vector.y;
    let target_length_squared =
        target_vector.x * target_vector.x + target_vector.y * target_vector.y;
    if current_length_squared == 0.0 || target_length_squared == 0.0 {
        return;
    }
    let current_angle = current_vector.y.atan2(current_vector.x);
    let target_angle = target_vector.y.atan2(target_vector.x);
    if !current_angle.is_finite() || !target_angle.is_finite() {
        return;
    }
    let delta = wrap_angle(target_angle - current_angle);
    if delta.is_finite() && delta != 0.0 {
        locals[joint].rotation_rad += delta;
    }
}

fn wrap_angle(angle: f64) -> f64 {
    let full_turn = std::f64::consts::TAU;
    let mut wrapped = angle.rem_euclid(full_turn);
    if wrapped > std::f64::consts::PI {
        wrapped -= full_turn;
    }
    wrapped
}

fn affine_inverse(matrix: Affine2) -> Option<Affine2> {
    let determinant = matrix.m11 * matrix.m22 - matrix.m12 * matrix.m21;
    if !determinant.is_finite() || determinant == 0.0 {
        return None;
    }
    let inverse_determinant = 1.0 / determinant;
    let inverse = Affine2 {
        m11: matrix.m22 * inverse_determinant,
        m12: -matrix.m12 * inverse_determinant,
        m21: -matrix.m21 * inverse_determinant,
        m22: matrix.m11 * inverse_determinant,
        tx: (matrix.m12 * matrix.ty - matrix.m22 * matrix.tx) * inverse_determinant,
        ty: (matrix.m21 * matrix.tx - matrix.m11 * matrix.ty) * inverse_determinant,
    };
    let finite = [
        inverse.m11,
        inverse.m12,
        inverse.m21,
        inverse.m22,
        inverse.tx,
        inverse.ty,
    ]
    .iter()
    .all(|value| value.is_finite());
    finite.then_some(inverse)
}

struct WorldTrs {
    rotation_rad: f64,
    scale: Vec2,
}

fn decompose_world(matrix: Affine2) -> WorldTrs {
    let scale_x = matrix.m11.hypot(matrix.m21);
    let determinant = matrix.m11 * matrix.m22 - matrix.m12 * matrix.m21;
    let rotation_rad = if scale_x > 0.0 {
        matrix.m21.atan2(matrix.m11)
    } else {
        0.0
    };
    let scale_y = if scale_x > 0.0 {
        determinant / scale_x
    } else {
        matrix.m12.hypot(matrix.m22)
    };
    WorldTrs {
        rotation_rad,
        scale: Vec2::new(scale_x, scale_y),
    }
}

/// Resolve the parent frame a child node actually inherits.
///
/// This is the shared transform semantic behind [`compose_world`]: with both
/// inheritance flags set (the default, and every legacy document) it returns the
/// parent world unchanged, so `frame.mul(local)` stays the exact legacy product.
/// Otherwise the parent's linear part is decomposed into a rotation and a signed
/// scale (`x` is the non-negative column norm, `y` the signed determinant ratio),
/// the disabled component is replaced by identity, and the rebuilt frame keeps
/// the parent's world translation. Shear has no inheritance flag of its own: it
/// is part of the parent's full linear part, so a rebuilt frame carries none and
/// a child with either flag off does not inherit a sheared parent.
///
/// Constraint solvers, bind and rest hierarchies that need "parent space" must
/// use this frame instead of the raw parent world, otherwise an independent flag
/// is silently ignored once a constraint or a rest transform enters the chain.
#[must_use]
pub fn inherited_parent_frame(parent_world: Affine2, node: &Node) -> Affine2 {
    if node.inherit_rotation && node.inherit_scale {
        return parent_world;
    }
    let trs = decompose_world(parent_world);
    Affine2::from_transform(Transform2d {
        translation: Vec2::new(parent_world.tx, parent_world.ty),
        rotation_rad: if node.inherit_rotation {
            trs.rotation_rad
        } else {
            0.0
        },
        scale: if node.inherit_scale {
            trs.scale
        } else {
            Vec2::ONE
        },
        // Inherited shear is part of the parent's shared linear part; a
        // rebuilt frame without the full parent matrix carries none.
        shear: Vec2::ZERO,
    })
}

/// Compose one node's world matrix from its parent world and sampled local.
///
/// Both inheritance flags set (the default, and every legacy document) return
/// the exact `parent_world * local` product, so authored matrices keep their
/// existing bit-identical result and sheared parents stay exact. Otherwise the
/// parent is filtered through [`inherited_parent_frame`] and multiplied by the
/// local. The node origin always follows the parent's world translation, so the
/// flags only filter the orientation/scale contribution.
///
/// Reflection is part of the scale: dropping the parent scale also drops its
/// mirroring, while keeping scale and dropping rotation keeps the reflected
/// determinant on document axes. A zero-scale or singular parent decomposes
/// finitely, and the result falls back to full inheritance only when the
/// composed matrix itself would be non-finite.
#[must_use]
pub fn compose_world(parent_world: Option<Affine2>, node: &Node, local: Transform2d) -> Affine2 {
    let local_matrix = Affine2::from_transform(local);
    let Some(parent) = parent_world else {
        return local_matrix;
    };
    if node.inherit_rotation && node.inherit_scale {
        return parent.mul(local_matrix);
    }
    let composed = inherited_parent_frame(parent, node).mul(local_matrix);
    if composed.is_finite() {
        composed
    } else {
        parent.mul(local_matrix)
    }
}

/// Tolerance, in matrix units scaled by the largest compared entry, accepted
/// when an affine matrix is decomposed back into a `T * R * S` local.
///
/// A matrix that needs shear is not represented by this decomposition: the
/// result stays the historical `T * R * S` local, so a reparent that would need
/// shear is still rejected rather than approximated.
pub const AFFINE_TRS_TOLERANCE: f64 = 1e-9;

/// Decompose a finite affine matrix into the `T * R * S` transform that
/// reproduces it exactly within [`AFFINE_TRS_TOLERANCE`]. The returned local
/// never carries shear, even though [`Transform2d`] can represent it.
///
/// Returns `None` for a non-finite matrix, a matrix containing shear, or one
/// whose columns cannot be represented by [`Affine2::from_transform`]. The
/// zero-`x`-scale case is read from the second column, so degenerate but
/// representable matrices still round-trip.
#[must_use]
pub fn affine_to_transform(matrix: Affine2) -> Option<Transform2d> {
    if !matrix.is_finite() {
        return None;
    }
    let scale_x = matrix.m11.hypot(matrix.m21);
    let transform = if scale_x > 0.0 {
        let determinant = matrix.m11 * matrix.m22 - matrix.m12 * matrix.m21;
        Transform2d {
            translation: Vec2::new(matrix.tx, matrix.ty),
            rotation_rad: matrix.m21.atan2(matrix.m11),
            scale: Vec2::new(scale_x, determinant / scale_x),
            shear: Vec2::ZERO,
        }
    } else {
        let scale_y = matrix.m12.hypot(matrix.m22);
        Transform2d {
            translation: Vec2::new(matrix.tx, matrix.ty),
            rotation_rad: if scale_y > 0.0 {
                (-matrix.m12).atan2(matrix.m22)
            } else {
                0.0
            },
            scale: Vec2::new(0.0, scale_y),
            shear: Vec2::ZERO,
        }
    };
    if !transform.translation.is_finite()
        || !transform.rotation_rad.is_finite()
        || !transform.scale.is_finite()
    {
        return None;
    }
    let rebuilt = Affine2::from_transform(transform);
    let close = |actual: f64, expected: f64| {
        (actual - expected).abs() <= AFFINE_TRS_TOLERANCE * (1.0 + actual.abs().max(expected.abs()))
    };
    let exact = close(rebuilt.m11, matrix.m11)
        && close(rebuilt.m12, matrix.m12)
        && close(rebuilt.m21, matrix.m21)
        && close(rebuilt.m22, matrix.m22)
        && close(rebuilt.tx, matrix.tx)
        && close(rebuilt.ty, matrix.ty);
    exact.then_some(transform)
}

/// Local transform that keeps `world` unchanged when `node` is composed under
/// `new_parent_world` with its current inheritance flags.
///
/// `None` means the requested parent frame is singular or the required local
/// would contain shear, so no [`Transform2d`] can represent the world exactly.
/// Callers should reject the edit instead of writing an approximation.
#[must_use]
pub fn reparent_local(
    world: Affine2,
    new_parent_world: Option<Affine2>,
    node: &Node,
) -> Option<Transform2d> {
    let Some(parent) = new_parent_world else {
        return affine_to_transform(world);
    };
    let frame = inherited_parent_frame(parent, node);
    let inverse = frame.try_inverse()?;
    affine_to_transform(inverse.mul(world))
}

fn copy_ratio(target: f64, parent: f64) -> f64 {
    if parent == 0.0 {
        target
    } else {
        target / parent
    }
}

pub(crate) fn blend_transform(pre: Transform2d, solved: Transform2d, blend: f64) -> Transform2d {
    if blend >= 1.0 {
        return solved;
    }
    if blend <= 0.0 {
        return pre;
    }
    let mix = |before: f64, after: f64| before + (after - before) * blend;
    Transform2d {
        translation: Vec2::new(
            mix(pre.translation.x, solved.translation.x),
            mix(pre.translation.y, solved.translation.y),
        ),
        rotation_rad: mix(pre.rotation_rad, solved.rotation_rad),
        scale: Vec2::new(
            mix(pre.scale.x, solved.scale.x),
            mix(pre.scale.y, solved.scale.y),
        ),
        shear: Vec2::new(
            mix(pre.shear.x, solved.shear.x),
            mix(pre.shear.y, solved.shear.y),
        ),
    }
}

fn point_distance(left: Vec2, right: Vec2) -> f64 {
    (right.x - left.x).hypot(right.y - left.y)
}

pub(crate) fn normalize_time(clip: Option<&Clip>, time_s: f64) -> f64 {
    match clip {
        Some(clip) if clip.looping => time_s.rem_euclid(clip.duration_s),
        Some(clip) => time_s.clamp(0.0, clip.duration_s),
        None => time_s,
    }
}

fn mask_allows_node(mask: Option<&Mask>, node: &NodeId) -> bool {
    match mask {
        None => true,
        Some(mask) => {
            let member = mask.nodes.iter().any(|id| id == node);
            member != mask.invert
        }
    }
}

/// Whether a clip's mask lets one node's transform keys apply during sampling.
///
/// A clip without a mask allows every node. This is the same rule the sampler
/// uses for its transform overlay, exposed so authoring code can check a key
/// it is about to write instead of discovering the mask later.
#[must_use]
pub fn clip_mask_allows_node(document: &AnimDocument, clip: &Clip, node: &NodeId) -> bool {
    let mask = clip
        .mask
        .as_ref()
        .and_then(|id| document.masks.iter().find(|mask| &mask.id == id));
    mask_allows_node(mask, node)
}

fn mask_allows_slot(mask: Option<&Mask>, slot: &SlotId) -> bool {
    match mask {
        None => true,
        Some(mask) => {
            let member = mask.slots.iter().any(|id| id == slot);
            member != mask.invert
        }
    }
}

/// Node transform channels touched by a clip track (used by layered mixing).
#[derive(Clone, Copy, Debug, Default)]
struct ChannelTouch {
    translation: bool,
    rotation: bool,
    scale: bool,
    shear: bool,
}

fn apply_transform_tracks(
    clip: &Clip,
    clip_mask: Option<&Mask>,
    document: &AnimDocument,
    time_s: f64,
    locals: &mut [Transform2d],
) {
    apply_transform_tracks_masked(clip, clip_mask, None, document, time_s, locals, None);
}

fn apply_transform_tracks_masked(
    clip: &Clip,
    clip_mask: Option<&Mask>,
    layer_mask: Option<&Mask>,
    document: &AnimDocument,
    time_s: f64,
    locals: &mut [Transform2d],
    mut touched: Option<&mut [ChannelTouch]>,
) {
    let node_index: HashMap<&str, usize> = document
        .skeleton
        .nodes
        .iter()
        .enumerate()
        .map(|(i, node)| (node.id.as_str(), i))
        .collect();

    for track in &clip.transform_tracks {
        if !mask_allows_node(clip_mask, &track.node) || !mask_allows_node(layer_mask, &track.node) {
            continue;
        }
        let Some(&i) = node_index.get(track.node.as_str()) else {
            continue;
        };
        if !track.translation.is_empty() {
            locals[i].translation = sample_vec2_channel(&track.translation, time_s);
            if let Some(touched) = touched.as_deref_mut() {
                touched[i].translation = true;
            }
        }
        if !track.rotation.is_empty() {
            locals[i].rotation_rad = sample_scalar_channel(&track.rotation, time_s);
            if let Some(touched) = touched.as_deref_mut() {
                touched[i].rotation = true;
            }
        }
        if !track.scale.is_empty() {
            locals[i].scale = sample_vec2_channel(&track.scale, time_s);
            if let Some(touched) = touched.as_deref_mut() {
                touched[i].scale = true;
            }
        }
        if !track.shear.is_empty() {
            locals[i].shear = sample_vec2_channel(&track.shear, time_s);
            if let Some(touched) = touched.as_deref_mut() {
                touched[i].shear = true;
            }
        }
    }
}

fn forward_kinematics(document: &AnimDocument, locals: &[Transform2d]) -> Vec<NodeSample> {
    let nodes = &document.skeleton.nodes;
    let node_index: HashMap<&str, usize> = nodes
        .iter()
        .enumerate()
        .map(|(i, node)| (node.id.as_str(), i))
        .collect();
    let mut worlds: Vec<Option<Affine2>> = vec![None; nodes.len()];

    for start in 0..nodes.len() {
        if worlds[start].is_some() {
            continue;
        }
        let mut chain = Vec::new();
        let mut cursor = start;
        while worlds[cursor].is_none() {
            chain.push(cursor);
            match &nodes[cursor].parent {
                Some(parent) => {
                    cursor = node_index
                        .get(parent.as_str())
                        .copied()
                        .expect("validated document parent must exist");
                }
                None => break,
            }
        }
        while let Some(i) = chain.pop() {
            let parent_world = nodes[i].parent.as_ref().map(|parent| {
                let parent_index = node_index
                    .get(parent.as_str())
                    .copied()
                    .expect("validated document parent must exist");
                worlds[parent_index].expect("parent resolved before child")
            });
            worlds[i] = Some(compose_world(parent_world, &nodes[i], locals[i]));
        }
    }

    nodes
        .iter()
        .enumerate()
        .map(|(i, node)| NodeSample {
            id: node.id.clone(),
            parent: node.parent.clone(),
            local: locals[i],
            world: worlds[i].expect("all nodes resolved"),
        })
        .collect()
}

/// Discrete attachment/draw-order selections plus continuous slot tints
/// resolved from one or more layers.
#[derive(Clone, Debug, Default)]
struct DiscreteTracks {
    attachments: HashMap<SlotId, Option<AttachmentId>>,
    draw_orders: HashMap<SlotId, i32>,
    colors: HashMap<SlotId, SlotColor>,
    masks: HashMap<ClipMaskId, ResolvedMask>,
    dark_colors: HashMap<SlotId, SlotColor>,
}

/// One slot range mask resolved at a sample time.
///
/// `polygon` is still in the mask bone's local space; [`resolve_slots`]
/// transforms it into document space. An inactive mask contributes no clip
/// association and no [`SlotClip`] for this sample.
#[derive(Clone, Debug, PartialEq)]
struct ResolvedMask {
    active: bool,
    polygon: Vec<Vec2>,
}

/// Smallest accepted absolute area of an animated mask outline.
///
/// An outline at or below this area cannot bound a surface, so sampling falls
/// back to the mask's static polygon instead of emitting a clip the renderer
/// would reject.
const MIN_MASK_POLYGON_AREA: f64 = 1e-12;

fn clip_discrete_tracks(
    document: &AnimDocument,
    clip: Option<&Clip>,
    clip_mask: Option<&Mask>,
    time_s: f64,
) -> DiscreteTracks {
    let mut tracks = DiscreteTracks::default();
    let Some(clip) = clip else {
        // The rest pose runs no clip, so a mask that only its clip tracks
        // activate has nothing driving it: it must not clip the bind pose.
        // A mask without clip tracks is authored static and stays in place,
        // exactly as it does for a clip that does not key it.
        for mask in &document.slot_range_masks {
            if !mask.clip_tracks.is_empty() {
                tracks.masks.insert(
                    mask.id.clone(),
                    ResolvedMask {
                        active: false,
                        polygon: mask.polygon.clone(),
                    },
                );
            }
        }
        return tracks;
    };
    for track in &clip.attachment_tracks {
        if !mask_allows_slot(clip_mask, &track.slot) {
            continue;
        }
        if let Some(key) = last_key_at_or_before(&track.keys, time_s, |key| key.time_s) {
            tracks
                .attachments
                .insert(track.slot.clone(), key.attachment.clone());
        }
    }
    for track in &clip.draw_order_tracks {
        if !mask_allows_slot(clip_mask, &track.slot) {
            continue;
        }
        if let Some(key) = last_key_at_or_before(&track.keys, time_s, |key| key.time_s) {
            tracks
                .draw_orders
                .insert(track.slot.clone(), key.draw_order);
        }
    }
    for track in &clip.color_tracks {
        if !mask_allows_slot(clip_mask, &track.slot) || track.keys.is_empty() {
            continue;
        }
        let sampled = sample_slot_color_channel(&track.keys, time_s);
        match track.layer {
            SlotTintLayer::Light => tracks.colors.insert(track.slot.clone(), sampled),
            SlotTintLayer::Dark => tracks.dark_colors.insert(track.slot.clone(), sampled),
        };
    }
    for mask in &document.slot_range_masks {
        let Some(track) = mask.clip_tracks.iter().find(|track| track.clip == clip.id) else {
            continue;
        };
        tracks
            .masks
            .insert(mask.id.clone(), sample_mask_track(mask, &track.keys, time_s));
    }
    tracks
}

/// Resolve one clip's mask keys into a stepped activation flag and an
/// interpolated local-space polygon.
///
/// The last key at or before `time_s` supplies the activation flag, so a key
/// flips it for every following sample until the next key. Vertex offsets are
/// added to the static polygon and interpolated linearly; an empty offset list
/// on a key means zero offsets. An outline that becomes empty, non-finite or
/// area-less falls back to the static polygon, so seeking across a degenerate
/// pose yields a usable clip instead of a renderer error.
fn sample_mask_track(mask: &SlotRangeMask, keys: &[MaskClipKey], time_s: f64) -> ResolvedMask {
    debug_assert!(!keys.is_empty(), "validated mask tracks have keys");
    let first = &keys[0];
    let last = &keys[keys.len() - 1];
    let (left, right, u) = if time_s <= first.time_s {
        (first, first, 0.0)
    } else if time_s >= last.time_s {
        (last, last, 0.0)
    } else {
        let index = keys
            .iter()
            .position(|key| key.time_s > time_s)
            .expect("time inside mask key range");
        let left = &keys[index - 1];
        let right = &keys[index];
        let u = (time_s - left.time_s) / (right.time_s - left.time_s);
        (left, right, u)
    };
    let polygon = if left.offsets.is_empty() && right.offsets.is_empty() {
        mask.polygon.clone()
    } else {
        mask.polygon
            .iter()
            .enumerate()
            .map(|(i, point)| {
                let from = left.offsets.get(i).copied().unwrap_or(Vec2::ZERO);
                let to = right.offsets.get(i).copied().unwrap_or(Vec2::ZERO);
                Vec2::new(
                    point.x + from.x + (to.x - from.x) * u,
                    point.y + from.y + (to.y - from.y) * u,
                )
            })
            .collect()
    };
    let polygon = if mask_polygon_is_usable(&polygon) {
        polygon
    } else {
        mask.polygon.clone()
    };
    ResolvedMask {
        active: left.active,
        polygon,
    }
}

fn mask_polygon_is_usable(polygon: &[Vec2]) -> bool {
    if polygon.len() < 3 || polygon.iter().any(|point| !point.is_finite()) {
        return false;
    }
    let mut area = 0.0;
    for (i, point) in polygon.iter().enumerate() {
        let next = &polygon[(i + 1) % polygon.len()];
        area += point.x * next.y - next.x * point.y;
    }
    (area * 0.5).abs() > MIN_MASK_POLYGON_AREA
}

fn resolve_slots(
    document: &AnimDocument,
    skin: &avengine_animator_schema::Skin,
    nodes: &[NodeSample],
    discrete: &DiscreteTracks,
) -> (Vec<SlotSample>, Vec<Drawable>, Vec<SlotClip>) {
    let node_index: HashMap<&str, usize> = nodes
        .iter()
        .enumerate()
        .map(|(i, node)| (node.id.as_str(), i))
        .collect();
    let layer_index: HashMap<&str, usize> = document
        .layers
        .iter()
        .enumerate()
        .map(|(i, layer)| (layer.id.as_str(), i))
        .collect();
    let mask_by_id: HashMap<&str, &Mask> = document
        .masks
        .iter()
        .map(|mask| (mask.id.as_str(), mask))
        .collect();
    let slot_skin_by_slot: HashMap<&str, &avengine_animator_schema::SlotSkin> = skin
        .slots
        .iter()
        .map(|slot_skin| (slot_skin.slot.as_str(), slot_skin))
        .collect();
    // Attachment ids are unique document-wide but each skin owns its own ids
    // for the same artwork, so a slot selection that names an id from another
    // skin would vanish. The attachment name is the identity that stays stable
    // across outfits, so resolution falls back to it inside the active skin.
    let attachment_names: HashMap<&str, &str> = document
        .skins
        .iter()
        .flat_map(|skin| skin.slots.iter())
        .flat_map(|slot_skin| slot_skin.attachments.iter())
        .map(|attachment| (attachment.id.as_str(), attachment.name.as_str()))
        .collect();

    // Resolve slot range clipping masks first: their transformed outlines are
    // returned alongside the per-slot association below.
    let mut slot_clips = Vec::with_capacity(document.slot_range_masks.len());
    let mut clip_by_position: HashMap<usize, ClipMaskId> = HashMap::new();
    for mask in &document.slot_range_masks {
        let resolved = discrete.masks.get(&mask.id);
        if resolved.is_some_and(|resolved| !resolved.active) {
            continue;
        }
        let polygon = resolved.map_or(mask.polygon.as_slice(), |resolved| {
            resolved.polygon.as_slice()
        });
        let bone_world = nodes[*node_index
            .get(mask.bone.as_str())
            .expect("validated slot range mask bone must exist")]
        .world;
        let first = document
            .slots
            .iter()
            .position(|slot| slot.id == mask.range.first)
            .expect("validated range first slot exists");
        let last = document
            .slots
            .iter()
            .position(|slot| slot.id == mask.range.last)
            .expect("validated range last slot exists");
        for position in first..=last {
            clip_by_position.insert(position, mask.id.clone());
        }
        slot_clips.push(SlotClip {
            id: mask.id.clone(),
            bone: mask.bone.clone(),
            range: mask.range.clone(),
            invert: mask.invert,
            polygon: polygon
                .iter()
                .map(|point| bone_world.transform_point(*point))
                .collect(),
        });
    }
    let mut slots = Vec::with_capacity(document.slots.len());
    let mut drawables = Vec::new();

    for (slot_position, slot) in document.slots.iter().enumerate() {
        let clip_mask = clip_by_position.get(&slot_position).cloned();
        let layer_position = *layer_index
            .get(slot.layer.as_str())
            .expect("validated slot layer must exist");
        let layer = &document.layers[layer_position];

        let effective_attachment = discrete
            .attachments
            .get(&slot.id)
            .cloned()
            .unwrap_or_else(|| slot.default_attachment.clone());
        let draw_order = discrete
            .draw_orders
            .get(&slot.id)
            .copied()
            .unwrap_or(slot.draw_order);

        let resolved = effective_attachment.and_then(|id| {
            let slot_skin = slot_skin_by_slot.get(slot.id.as_str())?;
            // The exact id wins, so a track keyed to the active skin keeps its
            // attachment; otherwise the same artwork is found by name in this
            // skin, which is how selecting another outfit repaints the slot.
            let attachment = slot_skin
                .attachments
                .iter()
                .find(|attachment| attachment.id == id)
                .or_else(|| {
                    let name = *attachment_names.get(id.as_str())?;
                    if name.is_empty() {
                        return None;
                    }
                    slot_skin
                        .attachments
                        .iter()
                        .find(|attachment| attachment.name == name)
                })?;
            Some((attachment.id.clone(), attachment))
        });

        let layer_visible = layer.visible;
        let layer_mask = layer
            .mask
            .as_ref()
            .and_then(|id| mask_by_id.get(id.as_str()))
            .copied();
        let layer_allows = mask_allows_slot(layer_mask, &slot.id);
        let visible = layer_visible && layer_allows && resolved.is_some();

        let bone_world = nodes[*node_index
            .get(slot.bone.as_str())
            .expect("validated slot bone must exist")]
        .world;

        let (attachment_id, pivot, kind, attachment_world) = match resolved {
            Some((id, attachment)) => {
                let world = bone_world.mul(Affine2::from_pivot(attachment.pivot));
                (
                    Some(id),
                    Some(attachment.pivot),
                    Some(attachment.kind.clone()),
                    Some(world),
                )
            }
            None => (None, None, None, None),
        };

        let tint = discrete.colors.get(&slot.id).copied().unwrap_or(slot.tint);
        let dark_tint = discrete
            .dark_colors
            .get(&slot.id)
            .copied()
            .or(slot.dark_tint);
        if visible {
            drawables.push((
                layer_position,
                Drawable {
                    slot: slot.id.clone(),
                    attachment_id: attachment_id
                        .clone()
                        .expect("visible slot has resolved attachment"),
                    layer: slot.layer.clone(),
                    draw_order,
                    blend_mode: slot.blend_mode,
                    tint,
                    dark_tint,
                    pivot: pivot.expect("visible slot has pivot"),
                    kind: kind.clone().expect("visible slot has kind"),
                    attachment_world: attachment_world.expect("visible slot has matrix"),
                    clip_mask: clip_mask.clone(),
                },
            ));
        }

        slots.push(SlotSample {
            id: slot.id.clone(),
            bone: slot.bone.clone(),
            layer: slot.layer.clone(),
            draw_order,
            blend_mode: slot.blend_mode,
            tint,
            dark_tint,
            attachment_id,
            pivot,
            kind,
            attachment_world,
            visible,
            clip_mask,
        });
    }

    drawables.sort_by_key(|(layer_position, drawable)| {
        let slot_position = document
            .slots
            .iter()
            .position(|slot| slot.id == drawable.slot)
            .expect("drawable slot exists");
        (*layer_position, drawable.draw_order, slot_position)
    });
    let drawables = drawables.into_iter().map(|(_, item)| item).collect();
    (slots, drawables, slot_clips)
}

fn last_key_at_or_before<'a, K>(
    keys: &'a [K],
    time_s: f64,
    key_time: impl Fn(&K) -> f64,
) -> Option<&'a K> {
    let mut result = None;
    for key in keys {
        if key_time(key) <= time_s {
            result = Some(key);
        } else {
            break;
        }
    }
    result
}

pub(crate) fn sample_scalar_channel(keys: &[ScalarKey], time_s: f64) -> f64 {
    if time_s < keys[0].time_s {
        return keys[0].value;
    }
    let last = &keys[keys.len() - 1];
    if time_s >= last.time_s {
        return last.value;
    }
    let index = keys
        .iter()
        .position(|key| key.time_s > time_s)
        .expect("time inside key range");
    let left = &keys[index - 1];
    let right = &keys[index];
    let dt = right.time_s - left.time_s;
    let u = (time_s - left.time_s) / dt;
    let eased = eased_parameter(left.interpolation, u);
    left.value + (right.value - left.value) * eased
}

/// Sample a scalar channel that must stay between its neighbouring keys.
///
/// The sampled value uses the same segment interpolation as
/// [`sample_scalar_channel`] and is then clamped to the closed interval spanned
/// by the two keys around the sample time. A cubic ease can overshoot the
/// values it interpolates, so a positive-only channel such as path spacing
/// reads the overshoot as the nearer key value instead of crossing zero.
pub(crate) fn sample_bounded_scalar_channel(keys: &[ScalarKey], time_s: f64) -> f64 {
    if keys.len() == 1 || time_s <= keys[0].time_s {
        return keys[0].value;
    }
    let last = &keys[keys.len() - 1];
    if time_s >= last.time_s {
        return last.value;
    }
    let index = keys
        .iter()
        .position(|key| key.time_s > time_s)
        .expect("time inside key range");
    let left = &keys[index - 1];
    let right = &keys[index];
    let sampled = sample_scalar_channel(keys, time_s);
    let low = left.value.min(right.value);
    let high = left.value.max(right.value);
    sampled.clamp(low, high)
}

pub(crate) fn sample_vec2_channel(keys: &[Vec2Key], time_s: f64) -> Vec2 {
    if time_s < keys[0].time_s {
        return keys[0].value;
    }
    let last = &keys[keys.len() - 1];
    if time_s >= last.time_s {
        return last.value;
    }
    let index = keys
        .iter()
        .position(|key| key.time_s > time_s)
        .expect("time inside key range");
    let left = &keys[index - 1];
    let right = &keys[index];
    let dt = right.time_s - left.time_s;
    let u = (time_s - left.time_s) / dt;
    let eased = eased_parameter(left.interpolation, u);
    Vec2::new(
        left.value.x + (right.value.x - left.value.x) * eased,
        left.value.y + (right.value.y - left.value.y) * eased,
    )
}

/// Sample one continuous slot tint track at `time_s`.
///
/// Before the first key the first color holds and after the last key the
/// last color holds, exactly like scalar and vector channels. Between two
/// keys the color is interpolated channel-wise in straight RGBA with the
/// left key's segment interpolation, so `stepped` holds the left color and a
/// cubic segment eases all four channels by the same parameter.
pub(crate) fn sample_slot_color_channel(keys: &[SlotColorKey], time_s: f64) -> SlotColor {
    if time_s < keys[0].time_s {
        return keys[0].color;
    }
    let last = &keys[keys.len() - 1];
    if time_s >= last.time_s {
        return last.color;
    }
    let index = keys
        .iter()
        .position(|key| key.time_s > time_s)
        .expect("time inside key range");
    let left = &keys[index - 1];
    let right = &keys[index];
    let dt = right.time_s - left.time_s;
    let u = (time_s - left.time_s) / dt;
    let eased = eased_parameter(left.interpolation, u);
    left.color.lerp(right.color, eased)
}

/// Map normalized segment time `u` in `[0, 1]` to the eased interpolation
/// parameter. Rotation channels interpolate raw radians with no wrap.
pub(crate) fn eased_parameter(interpolation: Interpolation, u: f64) -> f64 {
    match interpolation {
        Interpolation::Stepped => 0.0,
        Interpolation::Linear => u,
        Interpolation::CubicBezier { control1, control2 } => {
            let s = solve_bezier_x(u, control1.x, control2.x);
            bezier_component(s, control1.y, control2.y)
        }
    }
}

fn bezier_component(s: f64, c1: f64, c2: f64) -> f64 {
    let inv = 1.0 - s;
    3.0 * inv * inv * s * c1 + 3.0 * inv * s * s * c2 + s * s * s
}

/// Solve `bezier_x(s) = u` for `s` in `[0, 1]` by monotone bisection. Control
/// x coordinates are validated to lie in `0..=1`, so `bezier_x` is
/// nondecreasing and the result is deterministic and platform independent.
fn solve_bezier_x(u: f64, c1_x: f64, c2_x: f64) -> f64 {
    let mut low = 0.0;
    let mut high = 1.0;
    for _ in 0..128 {
        let mid = (low + high) * 0.5;
        if (high - low) <= BEZIER_BISECTION_TOLERANCE {
            return mid;
        }
        let x = bezier_component(mid, c1_x, c2_x);
        if x < u {
            low = mid;
        } else {
            high = mid;
        }
    }
    (low + high) * 0.5
}
