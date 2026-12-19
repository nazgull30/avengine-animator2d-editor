//! WASM/JS JSON adapter over the animator document store and runtime sampler.
//!
//! Every mutation goes through the one Rust [`DocumentStore`]; this crate only
//! translates JS strings into the existing JSON envelopes and serializes
//! runtime samples. Failures are structured envelopes whose `revision` is the
//! unchanged authoritative store revision. See `README.md` in this crate for
//! the JS API and browser build command.

use avengine_animator_document::{
    Command, CommandError, DocumentStore, ErrorCode, FailureResponse, SuccessResponse,
};
use std::collections::{BTreeMap, BTreeSet};

use avengine_animator_runtime::{
    AngleModifierPreset, AnticipationRequest, BalanceError, BreathingRequest, ConstraintEvaluationOrder,
    ContactPointError, ContactWindow, CrossfadeRequest, CubicEasing, DiscreteTrackPolicy,
    EventBatch, FollowThroughRequest, JointAngleLimit, MAX_MOTION_SAMPLES, MIN_MOTION_SAMPLES, MeshDeformOverride,
    MeshSelfIntersectionOptions, MeshTriangleDiagnosticsError, MeshTriangleDiagnosticsReport,
    MeshTriangleDiagnosticsRequest as RuntimeMeshTriangleRequest, MeshTriangleThresholds, MixError,
    MixLayer, MixRequest as RuntimeMixRequest, MotionBalanceReport, MotionBalanceSample,
    MotionCollisionReport, MotionCollisionSample, MotionDiagnosticsError, MotionDiagnosticsReport,
    MotionDiagnosticsRequest as RuntimeMotionRequest, MotionIssueThresholds, MotionReport,
    MotionReportError, MotionReportException, MotionReportRequest, MotionVariantError,
    MotionVariantsRequest, NoiseChannel, PlaybackError, PoseDiagnosticError, PoseDiagnosticReport,
    PoseDiagnosticRequest as RuntimePoseRequest, ProceduralError, RetargetError,
    RetargetRequest, Sample, SampleAngleError, SampleRequest, SegmentStretchTolerance,
    SupportDrift, SupportPoint, TargetStack, VariantChannelOffsets, WalkCycleBindings,
    WalkCyclePhases, WalkCycleRequest, advance_events, aggregate_motion_report, contact_points_at,
    contact_points_in, crossfade, crossfade_with_mesh_deform, diagnose_mesh_triangles,
    diagnose_motion, diagnose_pose_defects, effective_rotation_limits, effective_rotation_limits_at, evaluate_balance,
    evaluation_order, generate_anticipation_clip, generate_breathing_clip,
    generate_follow_through_clip, generate_motion_variants, generate_walk_cycle_clip,
    mesh_drawables_with_deform, mesh_self_intersections, mix, mix_with_mesh_deform,
    required_schema_version, retarget_clip, rotation_limit_accepts, sample, sample_angle_modifier,
    sample_skeleton, start_events,
};
use avengine_animator_schema::{
    AnimDocument, AssetId, AttachmentId, AttachmentKind, Clip, ClipId, ConstraintId,
    ConstraintKind, ContactPointId, ContactPointKind, ContractError, CounterpartResolution,
    KinematicChain, LayerId, MaskId, NodeId, ObjectRef, PoseId, SkinId, SlotId, SymmetricPair,
    SymmetryIndex, Transform2d, ValidationError, Vec2, infer_name_suffix_candidates,
};
use serde::{Deserialize, Serialize};
use wasm_bindgen::prelude::*;

pub mod rig_landmark_adapter;
pub mod rig_landmarks;
pub mod rig_from_landmarks;
mod rig_roles;
pub mod webp_decode;

/// Maximum integer exactly representable by a JS `number`.
const MAX_JS_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;

/// Default and maximum explicit pairs returned by `symmetry_json`.
const DEFAULT_SYMMETRY_LIMIT: u32 = 64;
const MAX_SYMMETRY_LIMIT: u32 = 256;
/// Maximum inferred candidate references and suffix pairs accepted per request.
const MAX_SYMMETRY_CANDIDATES: usize = 256;
const MAX_SYMMETRY_SUFFIX_PAIRS: usize = 32;
/// Default uniform sample count for one contact-window inference request.
const DEFAULT_CONTACT_WINDOW_SAMPLES: u32 = 64;

/// Bounds of one read-only motion-variant preview.
const MAX_VARIANT_PREVIEW_TIMES: usize = 16;
const MAX_VARIANT_PREVIEW_NODES: usize = 32;

#[derive(Serialize)]
struct LoadSuccess {
    ok: bool,
    revision: u64,
}

#[derive(Serialize)]
struct ErrorBody {
    code: &'static str,
    message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    variant: Option<&'static str>,
}

#[derive(Serialize)]
struct FailureBody {
    ok: bool,
    revision: u64,
    error: ErrorBody,
}

#[derive(Serialize)]
struct ExportSuccess {
    ok: bool,
    revision: u64,
    format: &'static str,
    document: String,
}

#[derive(Serialize)]
struct SampleSuccess<'a> {
    ok: bool,
    revision: u64,
    sample: &'a Sample,
}

#[derive(Serialize)]
struct EvaluationOrderSuccess<'a> {
    ok: bool,
    revision: u64,
    order: &'a ConstraintEvaluationOrder,
}

/// One `rotation_limits_json` request.
///
/// `clip` and `time_s` are optional and must be supplied together: with both,
/// the reader resolves a keyed influence at that clip-local time; with neither,
/// it reports the static influence a sample without a clip resolves. `rotation_rad`
/// is the optional raw authored local angle to test against every reported
/// interval; the answer comes from the sampler's own predicate.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RotationLimitsJsonRequest {
    node: NodeId,
    #[serde(default)]
    clip: Option<ClipId>,
    #[serde(default)]
    time_s: Option<f64>,
    #[serde(default)]
    rotation_rad: Option<f64>,
}

/// One `contact_points_json` request. `clip` and `time_s` must be supplied
/// together; omitting both resolves the authored base pose.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ContactPointsJsonRequest {
    #[serde(default)]
    clip: Option<ClipId>,
    #[serde(default)]
    time_s: Option<f64>,
}

#[derive(Serialize)]
struct ContactPointsSuccess<'a> {
    ok: bool,
    revision: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    clip: Option<&'a ClipId>,
    #[serde(skip_serializing_if = "Option::is_none")]
    time_s: Option<f64>,
    points: Vec<avengine_animator_runtime::ContactPointWorld>,
}

/// One `balance_json` request. It samples the selected pose with the same
/// request shape as `sample_json`; omitting `clip` and `time_s` resolves the
/// authored base pose, and `skin` defaults to the document's default skin.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BalanceJsonRequest {
    #[serde(default)]
    clip: Option<ClipId>,
    #[serde(default)]
    pose: Option<PoseId>,
    #[serde(default)]
    skin: Option<SkinId>,
    #[serde(default)]
    time_s: Option<f64>,
}

#[derive(Serialize)]
struct BalanceSuccess<'a> {
    ok: bool,
    revision: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    clip: Option<&'a ClipId>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pose: Option<&'a PoseId>,
    skin: &'a SkinId,
    time_s: f64,
    report: avengine_animator_runtime::BalanceReport,
}

#[derive(Serialize)]
struct RotationLimitsSuccess<'a> {
    ok: bool,
    revision: u64,
    node: &'a NodeId,
    #[serde(skip_serializing_if = "Option::is_none")]
    clip: Option<&'a ClipId>,
    #[serde(skip_serializing_if = "Option::is_none")]
    time_s: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    rotation_rad: Option<f64>,
    limits: Vec<serde_json::Value>,
}

/// One `symmetry_json` request.
///
/// `target` optionally names an object to resolve; `candidates` and
/// caller-supplied `suffixes` extend one inferred candidate pool, while
/// `limit` bounds how many explicit pairs are returned.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SymmetryJsonRequest {
    #[serde(default)]
    target: Option<ObjectRef>,
    #[serde(default)]
    suffixes: Vec<SymmetrySuffixJson>,
    #[serde(default)]
    candidates: Vec<ObjectRef>,
    #[serde(default)]
    limit: Option<u32>,
}

/// One caller-supplied suffix swap for `symmetry_json`.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SymmetrySuffixJson {
    from: String,
    to: String,
}

/// One resolved counterpart in the `symmetry_json` envelope.
#[derive(Serialize)]
struct SymmetryResolutionWire {
    status: &'static str,
    source: Option<&'static str>,
    counterpart: Option<ObjectRef>,
    candidates: Vec<ObjectRef>,
}

/// One `rig_summary_json` request. Only `limit` bounds each returned list.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RigSummaryJsonRequest {
    #[serde(default)]
    limit: Option<u32>,
}

/// One role assignment in the rig summary wire contract.
#[derive(Serialize)]
struct RigRoleWire<'a> {
    role: &'a str,
    target: ObjectRef,
}

/// One unambiguous role hint for a skeleton node without an annotation role.
#[derive(Serialize)]
struct RigRoleHintWire {
    node: ObjectRef,
    role: &'static str,
    side: Option<&'static str>,
    rank: u8,
    basis: &'static str,
    confidence: f64,
}

/// One node whose id and name name two different roles at equal strength.
#[derive(Serialize)]
struct RigAmbiguousRoleHintWire {
    node: ObjectRef,
    candidates: Vec<&'static str>,
    basis: &'static str,
}

/// One authored contact or support point and the structural root-to-node chain
/// that carries it.
#[derive(Serialize)]
struct RigContactChainWire<'a> {
    point: ObjectRef,
    node: ObjectRef,
    kind: &'static str,
    chain: Vec<&'a str>,
    depth: usize,
}

#[derive(Serialize)]
struct RigSummarySuccess<'a> {
    ok: bool,
    revision: u64,
    roles: Vec<RigRoleWire<'a>>,
    total_roles: usize,
    symmetric_pairs: &'a [SymmetricPair],
    total_symmetric_pairs: usize,
    chains: Vec<KinematicChain>,
    total_chains: usize,
    secondary_chains: Vec<KinematicChain>,
    total_secondary_chains: usize,
    contact_chains: Vec<RigContactChainWire<'a>>,
    total_contact_chains: usize,
    role_hints: Vec<RigRoleHintWire>,
    total_role_hints: usize,
    ambiguous_role_hints: Vec<RigAmbiguousRoleHintWire>,
    total_ambiguous_role_hints: usize,
    unknown: Vec<ObjectRef>,
    total_unknown: usize,
    truncated: bool,
}

/// One `rig_landmark_proposals_json` request. Every field is optional, so an
/// empty object is the pure opt-in default: name and role evidence only.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LandmarkProposalsJsonRequest {
    #[serde(default)]
    hints: Vec<LandmarkHintWire>,
    #[serde(default)]
    max_distance: Option<f64>,
    #[serde(default)]
    tie_epsilon: Option<f64>,
    #[serde(default)]
    limit: Option<u32>,
}

/// One explicit layer-to-landmark assignment in the request.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LandmarkHintWire {
    layer: SlotId,
    landmark: NodeId,
}

/// One layer's role evidence in the proposal wire contract.
#[derive(Serialize)]
struct LandmarkRoleWire {
    role: &'static str,
    side: Option<&'static str>,
    rank: u8,
    basis: &'static str,
    confidence: f64,
}

/// One layer and the landmark it may be bound to.
#[derive(Serialize)]
struct LandmarkProposalWire {
    layer: SlotId,
    slot: SlotId,
    attachment: Option<AttachmentId>,
    name: String,
    role: Option<LandmarkRoleWire>,
    landmark: Option<NodeId>,
    basis: Option<&'static str>,
    confidence: f64,
    candidates: Vec<NodeId>,
    hint_source: Option<&'static str>,
    layer_locked: bool,
    landmark_locked: bool,
}

/// One layer whose equal-strength landmarks were reported instead of settled.
#[derive(Serialize)]
struct LandmarkAmbiguousWire {
    layer: SlotId,
    slot: SlotId,
    candidates: Vec<NodeId>,
}

/// One layer that stayed unassigned.
#[derive(Serialize)]
struct LandmarkMissingWire {
    layer: SlotId,
    slot: SlotId,
    reason: &'static str,
    layer_locked: bool,
}

/// One explicit assignment that was refused.
#[derive(Serialize)]
struct LandmarkRejectedWire {
    layer: SlotId,
    landmark: NodeId,
    reason: &'static str,
}

#[derive(Serialize)]
struct LandmarkProposalSuccess {
    ok: bool,
    revision: u64,
    proposals: Vec<LandmarkProposalWire>,
    total_proposals: usize,
    ambiguous: Vec<LandmarkAmbiguousWire>,
    total_ambiguous: usize,
    missing: Vec<LandmarkMissingWire>,
    total_missing: usize,
    rejected_hints: Vec<LandmarkRejectedWire>,
    total_rejected_hints: usize,
    truncated: bool,
}

/// Read-only landmark auto-rig plan returned by preview and echoed by apply.
#[derive(Serialize)]
struct RigFromLandmarksPlanSuccess {
    ok: bool,
    revision: u64,
    plan: avengine_animator_document::rig_from_landmarks::RigPlan,
}

/// One `contact_windows_json` request. `clip` is required; `sample_count`
/// tunes the inference and `limit` bounds each returned list.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ContactWindowsJsonRequest {
    clip: ClipId,
    #[serde(default)]
    sample_count: Option<u32>,
    #[serde(default)]
    max_slide_units: Option<f64>,
    #[serde(default)]
    limit: Option<u32>,
}

/// One temporal contact window in clip seconds.
#[derive(Serialize)]
struct ContactWindowWire<'a> {
    source: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    constraint: Option<&'a ConstraintId>,
    #[serde(skip_serializing_if = "Option::is_none")]
    point: Option<&'a ContactPointId>,
    node: &'a NodeId,
    #[serde(skip_serializing_if = "Option::is_none")]
    kind: Option<&'static str>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    points: Vec<&'a ContactPointId>,
    #[serde(skip_serializing_if = "Option::is_none")]
    enabled: Option<bool>,
    start_s: f64,
    end_s: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    samples: Option<usize>,
}

/// One authored window or contact point without usable temporal evidence.
#[derive(Serialize)]
struct ContactWindowGapWire<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    constraint: Option<&'a ConstraintId>,
    #[serde(skip_serializing_if = "Option::is_none")]
    point: Option<&'a ContactPointId>,
    node: &'a NodeId,
    reason: &'static str,
}

#[derive(Serialize)]
struct ContactWindowsSuccess<'a> {
    ok: bool,
    revision: u64,
    clip: &'a ClipId,
    duration_s: f64,
    sample_count: u32,
    max_slide_units: f64,
    windows: Vec<ContactWindowWire<'a>>,
    total_windows: usize,
    unsupported: Vec<ContactWindowGapWire<'a>>,
    total_unsupported: usize,
    truncated: bool,
}

#[derive(Serialize)]
struct SymmetrySuccess<'a> {
    ok: bool,
    revision: u64,
    pairs: &'a [SymmetricPair],
    total_pairs: usize,
    truncated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    target: Option<ObjectRef>,
    #[serde(skip_serializing_if = "Option::is_none")]
    resolution: Option<SymmetryResolutionWire>,
}

/// One sampled mesh in the wire contract. `positions` are document-space rig
/// units, Y-up and already skinned, so a renderer must not re-apply the slot's
/// attachment world. `uvs` are region-relative `0..=1` coordinates, Y down from
/// the region's top-left, and are parallel to `positions`.
#[derive(Serialize)]
struct MeshWire<'a> {
    slot: &'a SlotId,
    attachment: &'a AttachmentId,
    source_attachment: &'a AttachmentId,
    layer: &'a LayerId,
    draw_order: i32,
    asset: &'a AssetId,
    region: Option<[u16; 4]>,
    position_space: &'static str,
    uv_space: &'static str,
    positions: &'a [Vec2],
    uvs: &'a [Vec2],
    indices: &'a [u32],
}

#[derive(Serialize)]
struct MeshSuccess<'a> {
    ok: bool,
    revision: u64,
    meshes: Vec<MeshWire<'a>>,
}

#[derive(Serialize)]
struct DetailedFailure {
    ok: bool,
    revision: u64,
    error: serde_json::Value,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SampleAngleJsonRequest {
    sample: SampleRequest,
    preset: AngleModifierPreset,
    angle_deg: f64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct StartEventsRequest {
    clip: ClipId,
    #[serde(default)]
    base_revision: Option<f64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AdvanceEventsRequest {
    clip: ClipId,
    from_s: f64,
    to_s: f64,
    #[serde(default)]
    base_revision: Option<f64>,
}

#[derive(Serialize)]
struct PlaybackSuccess<'a> {
    ok: bool,
    revision: u64,
    batch: &'a EventBatch,
}

/// Optional runtime motion issue thresholds. The members are exactly the
/// runtime [`MotionIssueThresholds`] names; every limit is opt-in and an
/// absent `thresholds` object keeps the pre-existing measurement-only report.
/// Every limit except `ground_y_units` must be non-negative; `ground_y_units`
/// is a signed world Y floor in rig units, verified by the runtime.
/// Unknown members are rejected so a misspelled limit cannot be silently
/// ignored.
#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
struct MotionThresholdArgs {
    #[serde(default)]
    joint_break_units: Option<f64>,
    #[serde(default)]
    loop_gap_units: Option<f64>,
    #[serde(default)]
    loop_velocity_units_per_s: Option<f64>,
    #[serde(default)]
    speed_units_per_s: Option<f64>,
    #[serde(default)]
    rotation_rad_per_s: Option<f64>,
    #[serde(default)]
    jerk_units_per_s3: Option<f64>,
    #[serde(default)]
    ground_y_units: Option<f64>,
    #[serde(default)]
    ground_nodes: Vec<NodeId>,
}

impl From<MotionThresholdArgs> for MotionIssueThresholds {
    fn from(args: MotionThresholdArgs) -> Self {
        Self {
            joint_break_units: args.joint_break_units,
            loop_gap_units: args.loop_gap_units,
            loop_velocity_units_per_s: args.loop_velocity_units_per_s,
            speed_units_per_s: args.speed_units_per_s,
            rotation_rad_per_s: args.rotation_rad_per_s,
            jerk_units_per_s3: args.jerk_units_per_s3,
            ground_y_units: args.ground_y_units,
            ground_nodes: args.ground_nodes,
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DiagnoseMotionRequest {
    clip: ClipId,
    #[serde(default)]
    pose: Option<PoseId>,
    skin: SkinId,
    sample_count: u32,
    #[serde(default)]
    contact_windows: Vec<ContactWindow>,
    #[serde(default)]
    joint_limits: Vec<JointAngleLimit>,
    #[serde(default)]
    stretch_tolerances: Vec<SegmentStretchTolerance>,
    #[serde(default)]
    thresholds: MotionThresholdArgs,
    #[serde(default)]
    base_revision: Option<f64>,
}

#[derive(Serialize)]
struct MotionDiagnosticsSuccess<'a> {
    ok: bool,
    revision: u64,
    report: &'a MotionDiagnosticsReport,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DiagnoseMeshTrianglesRequest {
    clip: ClipId,
    #[serde(default)]
    pose: Option<PoseId>,
    skin: SkinId,
    sample_count: u32,
    #[serde(default)]
    thresholds: MeshTriangleThresholds,
    #[serde(default)]
    base_revision: Option<f64>,
}

#[derive(Serialize)]
struct MeshTriangleDiagnosticsSuccess<'a> {
    ok: bool,
    revision: u64,
    report: &'a MeshTriangleDiagnosticsReport,
}

#[derive(Serialize)]
struct PoseDiagnosticsSuccess<'a> {
    ok: bool,
    revision: u64,
    report: &'a PoseDiagnosticReport,
}

/// One `motion_report_json` request. The sampling members are exactly the
/// `diagnose_motion_json` ones, so the same grid, contact windows, joint limits
/// and thresholds drive the aggregated report. The remaining members are
/// opt-in: `mesh`, `collisions` and `balance` ask the wrapper to measure those
/// checks from the loaded document, while `frame_rate`, `arc_corner_ratio` and
/// `exceptions` are forwarded to the pure aggregation unchanged. A check the
/// request does not opt into keeps the aggregation's own `not_configured`
/// reason and is never reported as clean.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MotionReportJsonRequest {
    clip: ClipId,
    #[serde(default)]
    pose: Option<PoseId>,
    skin: SkinId,
    sample_count: u32,
    #[serde(default)]
    contact_windows: Vec<ContactWindow>,
    #[serde(default)]
    joint_limits: Vec<JointAngleLimit>,
    #[serde(default)]
    stretch_tolerances: Vec<SegmentStretchTolerance>,
    #[serde(default)]
    thresholds: MotionThresholdArgs,
    #[serde(default)]
    frame_rate: Option<f64>,
    #[serde(default)]
    arc_corner_ratio: Option<f64>,
    #[serde(default)]
    mesh: bool,
    #[serde(default)]
    collisions: bool,
    #[serde(default)]
    balance: bool,
    #[serde(default)]
    exceptions: Vec<MotionReportException>,
    #[serde(default)]
    base_revision: Option<f64>,
}

#[derive(Serialize)]
struct MotionReportSuccess<'a> {
    ok: bool,
    revision: u64,
    report: &'a MotionReport,
}

/// Uniform inclusive `[0, duration_s]` grid, the same one motion diagnostics
/// samples.
fn motion_grid(duration_s: f64, sample_count: u32) -> Vec<f64> {
    let count = sample_count as usize;
    let dt = duration_s / (count as f64 - 1.0);
    (0..count)
        .map(|index| {
            if index + 1 == count {
                duration_s
            } else {
                index as f64 * dt
            }
        })
        .collect()
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MixJsonRequest {
    #[serde(default)]
    pose: Option<PoseId>,
    skin: SkinId,
    layers: Vec<MixLayer>,
    discrete_policy: DiscreteTrackPolicy,
    #[serde(default)]
    base_revision: Option<f64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CrossfadeJsonRequest {
    from_clip: ClipId,
    from_time_s: f64,
    to_clip: ClipId,
    to_time_s: f64,
    blend: f64,
    #[serde(default)]
    mask: Option<MaskId>,
    #[serde(default)]
    pose: Option<PoseId>,
    skin: SkinId,
    discrete_policy: DiscreteTrackPolicy,
    #[serde(default)]
    base_revision: Option<f64>,
}

#[derive(Serialize)]
struct MixSuccess<'a> {
    ok: bool,
    revision: u64,
    sample: &'a Sample,
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum RetargetSourceFormat {
    Json,
    Ron,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RetargetJsonRequest {
    source: String,
    source_format: RetargetSourceFormat,
    source_clip: ClipId,
    target_clip: ClipId,
    node_map: BTreeMap<NodeId, NodeId>,
    translation_scale: Vec2,
    #[serde(default)]
    slot_map: BTreeMap<SlotId, SlotId>,
    #[serde(default)]
    attachment_map: BTreeMap<AttachmentId, AttachmentId>,
    #[serde(default)]
    mask_map: BTreeMap<MaskId, MaskId>,
    #[serde(default = "default_speed")]
    speed: f64,
    #[serde(default = "default_amplitude")]
    amplitude: f64,
    #[serde(default)]
    mirror: bool,
    #[serde(default)]
    included_nodes: Option<Vec<NodeId>>,
    #[serde(default)]
    target_stack: Option<TargetStack>,
    #[serde(default)]
    base_revision: Option<f64>,
}

fn default_speed() -> f64 {
    1.0
}

fn default_amplitude() -> f64 {
    1.0
}

#[derive(Serialize)]
struct RetargetSuccess<'a> {
    ok: bool,
    revision: u64,
    clip: &'a Clip,
    /// Minimum document `schema_version` the target must declare after
    /// inserting `clip`. It is the target's own version unless the clip carries
    /// influence tracks (v2) or a preserved clip time map (v5). A scratch
    /// document staged for preview must use this value.
    schema_version: u32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BreathingJsonRequest {
    clip: ClipId,
    #[serde(default)]
    name: String,
    torso: NodeId,
    duration_s: f64,
    torso_translation_units: Vec2,
    torso_rotation_rad: f64,
    easing: CubicEasing,
    #[serde(default)]
    base_revision: Option<f64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WalkCycleJsonRequest {
    clip: ClipId,
    #[serde(default)]
    name: String,
    bindings: WalkCycleBindings,
    duration_s: f64,
    leg_swing_rad: f64,
    arm_swing_rad: f64,
    torso_bob_units: Vec2,
    #[serde(default)]
    phases: WalkCyclePhases,
    easing: CubicEasing,
    #[serde(default)]
    stride_units: Option<f64>,
    #[serde(default)]
    speed_units_per_s: Option<f64>,
    #[serde(default)]
    support_fraction: Option<f64>,
    #[serde(default)]
    lift_units: Option<f64>,
    #[serde(default)]
    weight_shift_units: Option<f64>,
    #[serde(default)]
    arm_counter_swing: Option<bool>,
    #[serde(default)]
    base_revision: Option<f64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AnticipationJsonRequest {
    clip: ClipId,
    #[serde(default)]
    name: String,
    node: NodeId,
    duration_s: f64,
    translation_units: Vec2,
    rotation_rad: f64,
    easing: CubicEasing,
    #[serde(default)]
    base_revision: Option<f64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FollowThroughJsonRequest {
    clip: ClipId,
    #[serde(default)]
    name: String,
    node: NodeId,
    duration_s: f64,
    lead_stop_s: f64,
    translation_units: Vec2,
    rotation_rad: f64,
    oscillations: u32,
    damping: f64,
    easing: CubicEasing,
    #[serde(default)]
    base_revision: Option<f64>,
}

#[derive(Serialize)]
struct ProceduralSuccess<'a> {
    ok: bool,
    revision: u64,
    clip: &'a Clip,
}

/// Closed input of one read-only motion-variant preview.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PreviewMotionVariantsInput {
    request: MotionVariantsRequest,
    #[serde(default)]
    times_s: Vec<f64>,
    #[serde(default)]
    nodes: Vec<NodeId>,
}

#[derive(Serialize)]
struct MotionVariantsSuccess {
    ok: bool,
    revision: u64,
    variants: Vec<MotionVariantPreview>,
}

#[derive(Serialize)]
struct MotionVariantPreview {
    index: usize,
    seed: u64,
    clip: ClipId,
    #[serde(skip_serializing_if = "Option::is_none")]
    pose: Option<PoseId>,
    skin: SkinId,
    support: SupportPoint,
    duration_s: f64,
    key_times: Vec<f64>,
    channels: Vec<NoiseChannel>,
    offsets: Vec<VariantChannelOffsets>,
    support_drift: SupportDrift,
    samples: Vec<MotionVariantTimeSample>,
}

#[derive(Serialize)]
struct MotionVariantTimeSample {
    time_s: f64,
    nodes: Vec<MotionVariantNodeSample>,
}

#[derive(Serialize)]
struct MotionVariantNodeSample {
    id: NodeId,
    local: Transform2d,
}

fn runtime_mix_request(request: MixJsonRequest) -> RuntimeMixRequest {
    RuntimeMixRequest {
        pose: request.pose,
        skin: request.skin,
        layers: request.layers,
        discrete_policy: request.discrete_policy,
    }
}

fn runtime_crossfade_request(request: CrossfadeJsonRequest) -> CrossfadeRequest {
    CrossfadeRequest {
        from_clip: request.from_clip,
        from_time_s: request.from_time_s,
        to_clip: request.to_clip,
        to_time_s: request.to_time_s,
        blend: request.blend,
        mask: request.mask,
        pose: request.pose,
        skin: request.skin,
        discrete_policy: request.discrete_policy,
    }
}

/// Serialize the production [`mesh_drawables`] result for one already
/// evaluated sample as the `{ ok, revision, meshes }` envelope.
///
/// Every mesh endpoint shares this: geometry always comes from the runtime
/// helper applied to the sample that endpoint actually evaluated, never from a
/// second pose evaluation in JavaScript or from the ordinary sampler.
fn mesh_wire_json(
    document: &AnimDocument,
    revision: u64,
    sample: &Sample,
    deform: Option<&[MeshDeformOverride]>,
) -> String {
    match mesh_drawables_with_deform(document, sample, deform) {
        Ok(meshes) => {
            let meshes = meshes
                .iter()
                .map(|mesh| MeshWire {
                    slot: &mesh.slot,
                    attachment: &mesh.attachment,
                    source_attachment: &mesh.source_attachment,
                    layer: &mesh.layer,
                    draw_order: mesh.draw_order,
                    asset: &mesh.asset,
                    region: mesh.region,
                    position_space: "document",
                    uv_space: "region",
                    positions: &mesh.positions,
                    uvs: &mesh.uvs,
                    indices: &mesh.indices,
                })
                .collect();
            serde_json::to_string(&MeshSuccess {
                ok: true,
                revision,
                meshes,
            })
            .expect("mesh envelope serializes")
        }
        Err(error) => serde_json::to_string(&DetailedFailure {
            ok: false,
            revision,
            error: serde_json::json!({
                "code": "mesh_error",
                "message": error.to_string(),
            }),
        })
        .expect("mesh failure envelope serializes"),
    }
}

/// JS-facing handle around at most one Rust [`DocumentStore`].
///
/// Construct with `new Animator()`, then load a validated document with
/// `loadJson` or `loadRon`. Every method returns a JSON string envelope.
#[wasm_bindgen(js_name = Animator)]
pub struct AnimatorWasm {
    store: Option<DocumentStore>,
}

impl Default for AnimatorWasm {
    fn default() -> Self {
        Self::new()
    }
}

#[wasm_bindgen(js_class = Animator)]
impl AnimatorWasm {
    /// Create an unloaded handle. Load a document before sampling or editing.
    #[wasm_bindgen(constructor)]
    #[must_use]
    pub fn new() -> Self {
        Self { store: None }
    }

    /// Whether a validated document is currently loaded.
    #[must_use]
    pub fn is_loaded(&self) -> bool {
        self.store.is_some()
    }

    /// Current authoritative revision, or `0` while unloaded.
    #[must_use]
    pub fn revision(&self) -> f64 {
        self.store
            .as_ref()
            .map_or(0.0, |store| store.revision() as f64)
    }

    /// Parse and validate a JSON document, replacing the loaded store on
    /// success. A failed load leaves the existing store and revision untouched.
    pub fn load_json(&mut self, input: &str) -> String {
        self.load(AnimDocument::from_json(input))
    }

    /// Parse and validate a RON document, replacing the loaded store on
    /// success. A failed load leaves the existing store and revision untouched.
    pub fn load_ron(&mut self, input: &str) -> String {
        self.load(AnimDocument::from_ron(input))
    }

    /// Return `{ ok, revision, document }` for the current validated document.
    pub fn snapshot_json(&self) -> String {
        let Some(store) = &self.store else {
            return not_loaded_json();
        };
        store.snapshot_json()
    }

    /// Return the effective constraint evaluation order without sampling or
    /// mutating anything.
    ///
    /// Success returns `{ ok, revision, order }` where `order` carries the
    /// `parameter_driver` pre-pass in dependency order followed by the
    /// document-ordered stack. The order is the sampler's own resolution, so a
    /// document the sampler would reject for a duplicate writer or a driver
    /// cycle returns `code: "sample_error"` with the unchanged revision.
    pub fn evaluation_order_json(&self) -> String {
        let Some(store) = &self.store else {
            return not_loaded_json();
        };
        let revision = store.revision();
        match evaluation_order(store.document()) {
            Ok(order) => serde_json::to_string(&EvaluationOrderSuccess {
                ok: true,
                revision,
                order: &order,
            })
            .expect("evaluation order envelope serializes"),
            Err(error) => {
                let mut body = serde_json::to_value(&error).expect("sample error serializes");
                if let Some(object) = body.as_object_mut() {
                    object.insert("code".into(), "sample_error".into());
                    object.insert("message".into(), error.to_string().into());
                }
                serde_json::to_string(&DetailedFailure {
                    ok: false,
                    revision,
                    error: body,
                })
                .expect("evaluation order failure envelope serializes")
            }
        }
    }

    /// Return a node's effective `rotation_limit` entries without sampling or
    /// mutating anything.
    ///
    /// The request is `{ node, clip?, time_s?, rotation_rad? }`. `clip` and
    /// `time_s` must appear together and select the clip-local time whose keyed
    /// influence applies; omitting both reports the static influence a sample
    /// without a clip resolves. `rotation_rad` is an optional raw authored local
    /// angle: when present every entry reports `accepts`, the sampler's own
    /// full-turn-aware verdict for that angle, so a caller never reimplements
    /// the predicate.
    ///
    /// Success returns `{ ok, revision, node, clip?, time_s?, rotation_rad?,
    /// limits }` where each entry carries the authored `min_rad..=max_rad` in
    /// radians, `document_index`, `enabled`, the resolved `influence`, `keyed`,
    /// `span_inside_one_turn` and `enforced`. Read-only: the store, revision and
    /// history are unchanged. An unknown node yields an empty `limits` list,
    /// and a request that names only one of `clip`/`time_s` fails with
    /// `invalid_argument` at the unchanged revision.
    pub fn rotation_limits_json(&self, request_json: &str) -> String {
        let Some(store) = &self.store else {
            return not_loaded_json();
        };
        let revision = store.revision();
        let request: RotationLimitsJsonRequest = match serde_json::from_str(request_json) {
            Ok(request) => request,
            Err(error) => {
                return failure_json(
                    revision,
                    ErrorCode::ParseError,
                    format!("parse request: {error}"),
                    None,
                );
            }
        };
        let document = store.document();
        let effective = match (request.clip.as_ref(), request.time_s) {
            (Some(clip), Some(time_s)) => {
                effective_rotation_limits_at(document, &request.node, Some(clip), time_s)
            }
            (None, None) => effective_rotation_limits(document, &request.node),
            (Some(_), None) => {
                return failure_json(
                    revision,
                    ErrorCode::InvalidArgument,
                    "clip and time_s must be provided together".to_owned(),
                    None,
                );
            }
            (None, Some(_)) => {
                return failure_json(
                    revision,
                    ErrorCode::InvalidArgument,
                    "clip and time_s must be provided together".to_owned(),
                    None,
                );
            }
        };
        let limits = effective
            .iter()
            .map(|entry| {
                let mut value =
                    serde_json::to_value(entry).expect("effective rotation limit serializes");
                if let Some(rotation_rad) = request.rotation_rad {
                    if let Some(object) = value.as_object_mut() {
                        object.insert(
                            "accepts".into(),
                            rotation_limit_accepts(entry.min_rad, entry.max_rad, rotation_rad)
                                .into(),
                        );
                    }
                }
                value
            })
            .collect();
        serde_json::to_string(&RotationLimitsSuccess {
            ok: true,
            revision,
            node: &request.node,
            clip: request.clip.as_ref(),
            time_s: request.time_s,
            rotation_rad: request.rotation_rad,
            limits,
        })
        .expect("rotation limits envelope serializes")
    }

    /// Inspect explicit symmetric pairs and resolve one optional target without
    /// mutation.
    ///
    /// The request is `{ target?, suffixes?, candidates?, limit? }` with closed
    /// members. `limit` bounds the explicit pair list to 1..=256 entries
    /// (default 64) and reports `total_pairs` plus `truncated`. Each suffix is
    /// `{ from, to }`; at most 32 suffix pairs and 256 explicit candidate
    /// references are accepted. When `target` is present its identity must
    /// resolve in the document, and `resolution` reports `status`, `source`,
    /// `counterpart` and `candidates`. An explicit pair always wins; otherwise
    /// `candidates` and suffix-inferred references form one pool filtered to
    /// existing objects, sorted and deduplicated by `ObjectRef` order, so one
    /// survivor is `inferred`, two or more are `ambiguous` in deterministic
    /// order and none is `unpaired`. Read-only: the store, revision and history
    /// never change.
    pub fn symmetry_json(&self, request_json: &str) -> String {
        let Some(store) = &self.store else {
            return not_loaded_json();
        };
        let revision = store.revision();
        let request: SymmetryJsonRequest = match serde_json::from_str(request_json) {
            Ok(request) => request,
            Err(error) => {
                return failure_json(
                    revision,
                    ErrorCode::ParseError,
                    format!("parse request: {error}"),
                    None,
                );
            }
        };
        let limit = request.limit.unwrap_or(DEFAULT_SYMMETRY_LIMIT);
        if limit == 0 || limit > MAX_SYMMETRY_LIMIT {
            return failure_json(
                revision,
                ErrorCode::InvalidArgument,
                format!("limit must be between 1 and {MAX_SYMMETRY_LIMIT}"),
                None,
            );
        }
        if request.candidates.len() > MAX_SYMMETRY_CANDIDATES {
            return failure_json(
                revision,
                ErrorCode::InvalidArgument,
                format!("candidates is limited to {MAX_SYMMETRY_CANDIDATES} references"),
                None,
            );
        }
        if request.suffixes.len() > MAX_SYMMETRY_SUFFIX_PAIRS {
            return failure_json(
                revision,
                ErrorCode::InvalidArgument,
                format!("suffixes is limited to {MAX_SYMMETRY_SUFFIX_PAIRS} pairs"),
                None,
            );
        }
        let document = store.document();
        let resolution = if let Some(target) = &request.target {
            if !target.resolves_in(document) {
                return failure_json(
                    revision,
                    ErrorCode::UnknownId,
                    format!("unknown {} {}", target.kind().as_str(), target.id()),
                    None,
                );
            }
            let mut inferred = request.candidates.clone();
            if !request.suffixes.is_empty() {
                let suffixes: Vec<(&str, &str)> = request
                    .suffixes
                    .iter()
                    .map(|pair| (pair.from.as_str(), pair.to.as_str()))
                    .collect();
                inferred.extend(infer_name_suffix_candidates(document, target, &suffixes));
            }
            let index = SymmetryIndex::new(document);
            Some(symmetry_resolution_wire(index.resolve(target, &inferred)))
        } else {
            None
        };
        let total_pairs = document.symmetric_pairs.len();
        let returned = total_pairs.min(limit as usize);
        let pairs = &document.symmetric_pairs[..returned];
        serde_json::to_string(&SymmetrySuccess {
            ok: true,
            revision,
            pairs,
            total_pairs,
            truncated: returned < total_pairs,
            target: request.target,
            resolution,
        })
        .expect("symmetry envelope serializes")
    }

    /// Return a compact, bounded, deterministic rig summary without mutation.
    ///
    /// The request is `{ limit? }` with closed members; `limit` bounds each
    /// returned list to 1..=256 entries (default 64). `roles` lists every
    /// annotation role assignment sorted by role label then `ObjectRef`;
    /// `symmetric_pairs` lists explicit pairs in document order; `chains` lists
    /// maximal root-to-leaf kinematic chains in depth-first sibling order;
    /// `secondary_chains` lists the chains that carry no authored contact or
    /// support point, so follow-through appendages separate from load-bearing
    /// limbs; `contact_chains` lists each authored point with the structural
    /// root-to-node chain it terminates, which is rig structure and never a
    /// clip time interval; `role_hints` suggests a role, side,
    /// rank, basis and fixed confidence for skeleton nodes that carry no
    /// annotation role, and `ambiguous_role_hints` reports nodes whose id or
    /// name fits two different roles instead of choosing one; `unknown` lists
    /// skeleton nodes with no annotation role in skeleton array order, so a
    /// node there that appears in neither hint list is unsupported. Each list
    /// reports its complete total and one shared `truncated` flag says whether
    /// any list was cut. Authored annotations always win over a hint. Read-only:
    /// revision and history never change.
    pub fn rig_summary_json(&self, request_json: &str) -> String {
        let Some(store) = &self.store else {
            return not_loaded_json();
        };
        let revision = store.revision();
        let request: RigSummaryJsonRequest = match serde_json::from_str(request_json) {
            Ok(request) => request,
            Err(error) => {
                return failure_json(
                    revision,
                    ErrorCode::ParseError,
                    format!("parse request: {error}"),
                    None,
                );
            }
        };
        let limit = request.limit.unwrap_or(DEFAULT_SYMMETRY_LIMIT);
        if limit == 0 || limit > MAX_SYMMETRY_LIMIT {
            return failure_json(
                revision,
                ErrorCode::InvalidArgument,
                format!("limit must be between 1 and {MAX_SYMMETRY_LIMIT}"),
                None,
            );
        }
        let limit = limit as usize;
        let document = store.document();
        let chains = match document.kinematic_chains() {
            Ok(chains) => chains,
            Err(error) => {
                return failure_json(
                    revision,
                    ErrorCode::InvalidDocument,
                    error.to_string(),
                    None,
                );
            }
        };

        let mut role_groups: BTreeMap<&str, Vec<ObjectRef>> = BTreeMap::new();
        let mut role_nodes: BTreeSet<&str> = BTreeSet::new();
        for annotation in &document.annotations {
            for role in &annotation.roles {
                role_groups
                    .entry(role.as_str())
                    .or_default()
                    .push(annotation.target.clone());
            }
            if !annotation.roles.is_empty() {
                if let ObjectRef::Node { node } = &annotation.target {
                    role_nodes.insert(node.as_str());
                }
            }
        }
        let mut all_roles = Vec::new();
        for (role, mut targets) in role_groups {
            targets.sort();
            targets.dedup();
            for target in targets {
                all_roles.push(RigRoleWire { role, target });
            }
        }
        let total_roles = all_roles.len();
        all_roles.truncate(limit);

        let total_symmetric_pairs = document.symmetric_pairs.len();
        let returned_pairs = total_symmetric_pairs.min(limit);
        let symmetric_pairs = &document.symmetric_pairs[..returned_pairs];

        // A chain is load-bearing when one of its nodes carries an authored
        // contact or support point; every other chain is secondary motion. This
        // reads the complete enumeration, before any list is cut by `limit`.
        let contact_nodes: BTreeSet<&str> = document
            .contact_points
            .iter()
            .map(|point| point.node.as_str())
            .collect();
        let mut secondary_chains: Vec<KinematicChain> = chains
            .iter()
            .filter(|chain| {
                !chain
                    .nodes()
                    .iter()
                    .any(|node| contact_nodes.contains(node.as_str()))
            })
            .cloned()
            .collect();
        let total_secondary_chains = secondary_chains.len();
        secondary_chains.truncate(limit);

        let total_chains = chains.len();
        let mut chains = chains;
        chains.truncate(limit);

        let all_unknown: Vec<ObjectRef> = document
            .skeleton
            .nodes
            .iter()
            .filter(|node| !role_nodes.contains(node.id.as_str()))
            .map(|node| ObjectRef::Node {
                node: node.id.clone(),
            })
            .collect();
        let total_unknown = all_unknown.len();
        let mut unknown = all_unknown;
        unknown.truncate(limit);

        // User annotations stay authoritative: only nodes that carry no
        // annotation role receive a derived hint, and an ambiguous id or name
        // is reported instead of being settled by table order.
        let mut role_hints = Vec::new();
        let mut ambiguous_role_hints = Vec::new();
        for node in &document.skeleton.nodes {
            if role_nodes.contains(node.id.as_str()) {
                continue;
            }
            match rig_roles::resolve_role(node.id.as_str(), &node.name) {
                rig_roles::RoleResolution::Hint(hint) => role_hints.push(RigRoleHintWire {
                    node: ObjectRef::Node {
                        node: node.id.clone(),
                    },
                    role: hint.role,
                    side: hint.side,
                    rank: hint.rank,
                    basis: hint.basis.as_str(),
                    confidence: hint.confidence,
                }),
                rig_roles::RoleResolution::Ambiguous { candidates, basis } => {
                    ambiguous_role_hints.push(RigAmbiguousRoleHintWire {
                        node: ObjectRef::Node {
                            node: node.id.clone(),
                        },
                        candidates,
                        basis: basis.as_str(),
                    });
                }
                rig_roles::RoleResolution::Unsupported => {}
            }
        }
        let total_role_hints = role_hints.len();
        role_hints.truncate(limit);
        let total_ambiguous_role_hints = ambiguous_role_hints.len();
        ambiguous_role_hints.truncate(limit);

        // The chain interval of one point is its unique root-to-node path, so a
        // point on a shared ancestor of several chains reports the same
        // interval for each of them once.
        let parents: BTreeMap<&str, Option<&str>> = document
            .skeleton
            .nodes
            .iter()
            .map(|node| (node.id.as_str(), node.parent.as_ref().map(NodeId::as_str)))
            .collect();
        let mut contact_chains = Vec::new();
        for point in &document.contact_points {
            let mut chain = vec![point.node.as_str()];
            let mut cursor = parents.get(point.node.as_str()).copied().flatten();
            while let Some(parent) = cursor {
                chain.push(parent);
                cursor = parents.get(parent).copied().flatten();
            }
            chain.reverse();
            contact_chains.push(RigContactChainWire {
                point: ObjectRef::Point {
                    point: point.id.clone(),
                },
                node: ObjectRef::Node {
                    node: point.node.clone(),
                },
                kind: point.kind.as_str(),
                depth: chain.len() - 1,
                chain,
            });
        }
        let total_contact_chains = contact_chains.len();
        contact_chains.truncate(limit);

        let truncated = total_roles > limit
            || total_symmetric_pairs > limit
            || total_chains > limit
            || total_secondary_chains > limit
            || total_contact_chains > limit
            || total_role_hints > limit
            || total_ambiguous_role_hints > limit
            || total_unknown > limit;
        serde_json::to_string(&RigSummarySuccess {
            ok: true,
            revision,
            roles: all_roles,
            total_roles,
            symmetric_pairs,
            total_symmetric_pairs,
            chains,
            total_chains,
            secondary_chains,
            total_secondary_chains,
            contact_chains,
            total_contact_chains,
            role_hints,
            total_role_hints,
            ambiguous_role_hints,
            total_ambiguous_role_hints,
            unknown,
            total_unknown,
            truncated,
        })
        .expect("rig summary envelope serializes")
    }

    /// Propose one landmark per assembled layer, read-only and opt-in.
    ///
    /// The request is `{ hints?, max_distance?, tie_epsilon?, limit? }`. Layers
    /// are the document's slots in document order: a layer is the slot id, its
    /// name is the slot name or its default attachment's name, and its placement
    /// is the reference-pose anchor of that attachment's pivot. Landmarks are the
    /// skeleton nodes as the authored rest pose places them, so no clip, sample
    /// time or packed cell is read. `max_distance` is the finite non-negative
    /// radius geometry may propose inside and defaults to `0.0`, which disables
    /// the geometry tier until the caller opts in. `limit` bounds each returned
    /// list to `1..=256` (default 64) while totals stay complete.
    ///
    /// `hints` are explicit layer-to-landmark assignments; a persisted slot
    /// annotation role `landmark:<node id>` supplies the same evidence, and a
    /// request hint wins over an annotation. A hint naming an unknown layer or
    /// landmark, repeating a layer, or touching a locked attachment or a locked
    /// bone is refused in `rejected_hints` instead of being silently applied.
    /// Ties are reported in `ambiguous` with stable node ids and never settled by
    /// table or input order. Read-only: revision and history never change.
    pub fn rig_landmark_proposals_json(&self, request_json: &str) -> String {
        let Some(store) = &self.store else {
            return not_loaded_json();
        };
        let revision = store.revision();
        let request: LandmarkProposalsJsonRequest = match serde_json::from_str(request_json) {
            Ok(request) => request,
            Err(error) => {
                return failure_json(
                    revision,
                    ErrorCode::ParseError,
                    format!("parse request: {error}"),
                    None,
                );
            }
        };
        let limit = request.limit.unwrap_or(DEFAULT_SYMMETRY_LIMIT);
        if limit == 0 || limit > MAX_SYMMETRY_LIMIT {
            return failure_json(
                revision,
                ErrorCode::InvalidArgument,
                format!("limit must be between 1 and {MAX_SYMMETRY_LIMIT}"),
                None,
            );
        }
        let limit = limit as usize;
        let max_distance = request.max_distance.unwrap_or(0.0);
        if !max_distance.is_finite() || max_distance < 0.0 {
            return failure_json(
                revision,
                ErrorCode::InvalidArgument,
                "max_distance must be finite and non-negative".to_owned(),
                None,
            );
        }
        let tie_epsilon = request.tie_epsilon.unwrap_or(1e-9);
        if !tie_epsilon.is_finite() || tie_epsilon < 0.0 {
            return failure_json(
                revision,
                ErrorCode::InvalidArgument,
                "tie_epsilon must be finite and non-negative".to_owned(),
                None,
            );
        }

        let hints: Vec<rig_landmark_adapter::HintRef<'_>> = request
            .hints
            .iter()
            .map(|hint| rig_landmark_adapter::HintRef {
                layer: hint.layer.as_str(),
                landmark: hint.landmark.as_str(),
            })
            .collect();
        let document = store.document();
        let report = rig_landmark_adapter::propose_document(
            document,
            &rig_landmark_adapter::DocumentProposalOptions {
                hints: &hints,
                max_distance,
                tie_epsilon,
            },
        );

        let mut proposals: Vec<LandmarkProposalWire> = report
            .proposals
            .iter()
            .map(|proposal| LandmarkProposalWire {
                layer: SlotId::from(proposal.layer.as_str()),
                slot: proposal.slot.clone(),
                attachment: proposal.attachment.clone(),
                name: proposal.name.clone(),
                role: proposal.role.map(|role| LandmarkRoleWire {
                    role: role.role,
                    side: role.side,
                    rank: role.rank,
                    basis: role.basis,
                    confidence: role.confidence,
                }),
                landmark: proposal.landmark.clone(),
                basis: proposal.basis.map(rig_landmarks::ProposalBasis::as_str),
                confidence: proposal.confidence,
                candidates: proposal.candidates.clone(),
                hint_source: proposal.hint_source.map(|source| source.as_str()),
                layer_locked: proposal.layer_locked,
                landmark_locked: proposal.landmark_locked,
            })
            .collect();
        let total_proposals = proposals.len();
        proposals.truncate(limit);

        let mut ambiguous: Vec<LandmarkAmbiguousWire> = report
            .ambiguous
            .iter()
            .map(|entry| LandmarkAmbiguousWire {
                layer: SlotId::from(entry.layer.as_str()),
                slot: entry.slot.clone(),
                candidates: entry.candidates.clone(),
            })
            .collect();
        let total_ambiguous = ambiguous.len();
        ambiguous.truncate(limit);

        let mut missing: Vec<LandmarkMissingWire> = report
            .missing
            .iter()
            .map(|entry| LandmarkMissingWire {
                layer: SlotId::from(entry.layer.as_str()),
                slot: entry.slot.clone(),
                reason: entry.reason.as_str(),
                layer_locked: entry.layer_locked,
            })
            .collect();
        let total_missing = missing.len();
        missing.truncate(limit);

        let mut rejected_hints: Vec<LandmarkRejectedWire> = report
            .rejected_hints
            .iter()
            .map(|entry| LandmarkRejectedWire {
                layer: SlotId::from(entry.layer.as_str()),
                landmark: NodeId::from(entry.landmark.as_str()),
                reason: entry.reason,
            })
            .collect();
        let total_rejected_hints = rejected_hints.len();
        rejected_hints.truncate(limit);

        let truncated = total_proposals > limit
            || total_ambiguous > limit
            || total_missing > limit
            || total_rejected_hints > limit;
        serde_json::to_string(&LandmarkProposalSuccess {
            ok: true,
            revision,
            proposals,
            total_proposals,
            ambiguous,
            total_ambiguous,
            missing,
            total_missing,
            rejected_hints,
            total_rejected_hints,
            truncated,
        })
        .expect("landmark proposal envelope serializes")
    }

    /// Preview one opt-in auto-rig from confirmed or inferred landmarks.
    ///
    /// The request is `{ anchors, links?, slots?, constraints?, locked?,
    /// selection? }`. `anchors` are `{ id, x, y, rotation_rad?, scale? }` in
    /// document space; with no `links`, parent links are inferred from the
    /// shared joint-role vocabulary and the document's single root. The reply
    /// is `{ ok, revision, plan }` where `plan` carries parent-first nodes with
    /// their pivots, rest transforms, lengths, create/update/preserve action and
    /// selection, plus slot bindings, constraints and omissions. Read-only: the
    /// document, revision and both history stacks never change.
    pub fn rig_from_landmarks_preview_json(&self, request_json: &str) -> String {
        let Some(store) = &self.store else {
            return not_loaded_json();
        };
        let revision = store.revision();
        let request: rig_from_landmarks::RigFromLandmarksWire =
            match serde_json::from_str(request_json) {
                Ok(request) => request,
                Err(error) => {
                    return failure_json(
                        revision,
                        ErrorCode::ParseError,
                        format!("parse request: {error}"),
                        None,
                    );
                }
            };
        match rig_from_landmarks::plan_request(store.document(), request) {
            Ok(plan) => serde_json::to_string(&RigFromLandmarksPlanSuccess {
                ok: true,
                revision,
                plan,
            })
            .expect("landmark rig preview envelope serializes"),
            Err(error) => failure_json(revision, error.code, error.message, None),
        }
    }

    /// Apply one landmark rig as one atomic, revision-checked, undoable batch.
    ///
    /// The request is the preview request plus a required `base_revision`.
    /// Only nodes inside `selection` (every node when it is empty), their slot
    /// bindings and constraints that name only selected nodes are written,
    /// through the existing `AddNode`, `SetNodePose`, `SetSlotBone` and
    /// `AddConstraint`/`UpdateConstraint` commands joined into one batch. A
    /// `stale_revision` refusal leaves the document, revision and history
    /// untouched; locked nodes are preserved and reported in the echoed plan.
    pub fn rig_from_landmarks_apply_json(&mut self, request_json: &str) -> String {
        let Some(store) = &mut self.store else {
            return not_loaded_json();
        };
        let revision = store.revision();
        let request: rig_from_landmarks::RigFromLandmarksWire =
            match serde_json::from_str(request_json) {
                Ok(request) => request,
                Err(error) => {
                    return failure_json(
                        revision,
                        ErrorCode::ParseError,
                        format!("parse request: {error}"),
                        None,
                    );
                }
            };
        let Some(base_revision) = request.base_revision else {
            return failure_json(
                revision,
                ErrorCode::InvalidArgument,
                "base_revision is required for an apply".to_owned(),
                None,
            );
        };
        let plan = match rig_from_landmarks::plan_request(store.document(), request) {
            Ok(plan) => plan,
            Err(error) => return failure_json(revision, error.code, error.message, None),
        };
        let commands = plan.commands();
        match store.apply(base_revision, Command::Batch { commands }) {
            Ok(revision) => serde_json::to_string(&RigFromLandmarksPlanSuccess {
                ok: true,
                revision,
                plan,
            })
            .expect("landmark rig apply envelope serializes"),
            Err(error) => failure_json(revision, error.code, error.message, None),
        }
    }

    /// Report bounded temporal contact windows in clip seconds.
    ///
    /// The request is `{ clip, sample_count?, max_slide_units?, limit? }`.
    /// `sample_count` is the uniform grid used for inference (default 64, valid
    /// `3..=4096`), `max_slide_units` is the finite non-negative radius a point
    /// may drift while staying in one window (default `0.0`, exact stationarity)
    /// and `limit` bounds each returned list to `1..=256` (default 64).
    ///
    /// Windows come from two existing sources and are never invented: an
    /// `explicit` window is one authored `foot_lock` interval that lies inside
    /// the requested clip, and an `inferred` window is a maximal run of at least
    /// two uniform samples in which one authored contact or support point stays
    /// within `max_slide_units` of its run anchor, resolved through the shared
    /// `sample_skeleton` and `contact_points_in` path. A node carrying an
    /// authored `foot_lock` keeps only its explicit windows, so a contact point
    /// never double-reports; its ids appear in that window's `points`. Entries
    /// that cannot produce a window land in `unsupported` with reason
    /// `out_of_clip_range` or `no_evidence` instead of a guessed interval.
    /// Read-only: revision and history never change.
    pub fn contact_windows_json(&self, request_json: &str) -> String {
        let Some(store) = &self.store else {
            return not_loaded_json();
        };
        let revision = store.revision();
        let request: ContactWindowsJsonRequest = match serde_json::from_str(request_json) {
            Ok(request) => request,
            Err(error) => {
                return failure_json(
                    revision,
                    ErrorCode::ParseError,
                    format!("parse request: {error}"),
                    None,
                );
            }
        };
        let limit = request.limit.unwrap_or(DEFAULT_SYMMETRY_LIMIT);
        if limit == 0 || limit > MAX_SYMMETRY_LIMIT {
            return failure_json(
                revision,
                ErrorCode::InvalidArgument,
                format!("limit must be between 1 and {MAX_SYMMETRY_LIMIT}"),
                None,
            );
        }
        let limit = limit as usize;
        let sample_count = request
            .sample_count
            .unwrap_or(DEFAULT_CONTACT_WINDOW_SAMPLES);
        if !(MIN_MOTION_SAMPLES..=MAX_MOTION_SAMPLES).contains(&sample_count) {
            return failure_json(
                revision,
                ErrorCode::InvalidArgument,
                format!(
                    "sample_count must be between {MIN_MOTION_SAMPLES} and {MAX_MOTION_SAMPLES}"
                ),
                None,
            );
        }
        let max_slide_units = request.max_slide_units.unwrap_or(0.0);
        if !max_slide_units.is_finite() || max_slide_units < 0.0 {
            return failure_json(
                revision,
                ErrorCode::InvalidArgument,
                "max_slide_units must be finite and non-negative".to_owned(),
                None,
            );
        }
        let document = store.document();
        let Some(clip) = document.clips.iter().find(|clip| clip.id == request.clip) else {
            return failure_json(
                revision,
                ErrorCode::UnknownId,
                format!("unknown clip {:?}", request.clip),
                None,
            );
        };
        let duration_s = clip.duration_s;
        let sample_count_usize = sample_count as usize;
        let step = duration_s / (sample_count_usize as f64 - 1.0);
        let times: Vec<f64> = (0..sample_count_usize)
            .map(|index| {
                if index + 1 == sample_count_usize {
                    duration_s
                } else {
                    step * index as f64
                }
            })
            .collect();
        let mut sampled_points: Vec<Vec<Vec2>> =
            vec![Vec::with_capacity(sample_count_usize); document.contact_points.len()];
        for &time_s in &times {
            let nodes = match sample_skeleton(document, Some(&request.clip), time_s) {
                Ok(nodes) => nodes,
                Err(error) => {
                    return failure_json(
                        revision,
                        ErrorCode::InvalidDocument,
                        error.to_string(),
                        None,
                    );
                }
            };
            let points = match contact_points_in(document, &nodes) {
                Ok(points) => points,
                Err(error) => {
                    return failure_json(revision, ErrorCode::UnknownId, error.to_string(), None);
                }
            };
            for (index, point) in points.iter().enumerate() {
                sampled_points[index].push(point.world);
            }
        }
        let mut points_by_node: BTreeMap<&str, Vec<&ContactPointId>> = BTreeMap::new();
        for point in &document.contact_points {
            points_by_node
                .entry(point.node.as_str())
                .or_default()
                .push(&point.id);
        }
        let mut windows: Vec<ContactWindowWire> = Vec::new();
        let mut unsupported: Vec<ContactWindowGapWire> = Vec::new();
        let mut covered_nodes: BTreeSet<&str> = BTreeSet::new();
        for constraint in &document.constraints {
            let ConstraintKind::FootLock {
                node,
                windows: lock_windows,
                ..
            } = &constraint.kind
            else {
                continue;
            };
            covered_nodes.insert(node.as_str());
            let points = points_by_node
                .get(node.as_str())
                .cloned()
                .unwrap_or_default();
            for window in lock_windows {
                if window.start_s > duration_s || window.end_s > duration_s {
                    unsupported.push(ContactWindowGapWire {
                        constraint: Some(&constraint.id),
                        point: None,
                        node,
                        reason: "out_of_clip_range",
                    });
                    continue;
                }
                windows.push(ContactWindowWire {
                    source: "explicit",
                    constraint: Some(&constraint.id),
                    point: None,
                    node,
                    kind: None,
                    points: points.clone(),
                    enabled: Some(constraint.enabled),
                    start_s: window.start_s,
                    end_s: window.end_s,
                    samples: None,
                });
            }
        }
        for (index, point) in document.contact_points.iter().enumerate() {
            if covered_nodes.contains(point.node.as_str()) {
                continue;
            }
            let worlds = &sampled_points[index];
            let mut start = 0usize;
            let mut anchor = worlds[0];
            let mut found = false;
            for next in 1..worlds.len() {
                let dx = worlds[next].x - anchor.x;
                let dy = worlds[next].y - anchor.y;
                if (dx * dx + dy * dy).sqrt() <= max_slide_units {
                    continue;
                }
                if next - start >= 2 && times[next - 1] > times[start] {
                    windows.push(ContactWindowWire {
                        source: "inferred",
                        constraint: None,
                        point: Some(&point.id),
                        node: &point.node,
                        kind: Some(point.kind.as_str()),
                        points: Vec::new(),
                        enabled: None,
                        start_s: times[start],
                        end_s: times[next - 1],
                        samples: Some(next - start),
                    });
                    found = true;
                }
                start = next;
                anchor = worlds[next];
            }
            if worlds.len() - start >= 2 && times[worlds.len() - 1] > times[start] {
                windows.push(ContactWindowWire {
                    source: "inferred",
                    constraint: None,
                    point: Some(&point.id),
                    node: &point.node,
                    kind: Some(point.kind.as_str()),
                    points: Vec::new(),
                    enabled: None,
                    start_s: times[start],
                    end_s: times[worlds.len() - 1],
                    samples: Some(worlds.len() - start),
                });
                found = true;
            }
            if !found {
                unsupported.push(ContactWindowGapWire {
                    constraint: None,
                    point: Some(&point.id),
                    node: &point.node,
                    reason: "no_evidence",
                });
            }
        }
        let total_windows = windows.len();
        windows.truncate(limit);
        let total_unsupported = unsupported.len();
        unsupported.truncate(limit);
        serde_json::to_string(&ContactWindowsSuccess {
            ok: true,
            revision,
            clip: &request.clip,
            duration_s,
            sample_count,
            max_slide_units,
            windows,
            total_windows,
            unsupported,
            total_unsupported,
            truncated: total_windows > limit || total_unsupported > limit,
        })
        .expect("contact windows envelope serializes")
    }

    /// Resolve every user-defined contact and support point to document space.
    ///
    /// The request is `{ clip?, time_s? }`; the pair is optional but must be
    /// supplied together. With both, points are resolved at that clip-local
    /// time through the authored animation path (`sample_skeleton`, so before
    /// the modifier stack and without an active skin); with neither, at the
    /// authored base pose. Success returns `{ ok, revision, clip?, time_s?,
    /// points }` with each point carrying `id`, `node`, `kind`, authored
    /// `local` and evaluated `world` in rig units. Read-only: revision and
    /// history are unchanged.
    pub fn contact_points_json(&self, request_json: &str) -> String {
        let Some(store) = &self.store else {
            return not_loaded_json();
        };
        let revision = store.revision();
        let request: ContactPointsJsonRequest = match serde_json::from_str(request_json) {
            Ok(request) => request,
            Err(error) => {
                return failure_json(
                    revision,
                    ErrorCode::ParseError,
                    format!("parse request: {error}"),
                    None,
                );
            }
        };
        if request.clip.is_some() != request.time_s.is_some() {
            return failure_json(
                revision,
                ErrorCode::InvalidArgument,
                "clip and time_s must be provided together".to_owned(),
                None,
            );
        }
        match contact_points_at(
            store.document(),
            request.clip.as_ref(),
            request.time_s.unwrap_or(0.0),
        ) {
            Ok(points) => serde_json::to_string(&ContactPointsSuccess {
                ok: true,
                revision,
                clip: request.clip.as_ref(),
                time_s: request.time_s,
                points,
            })
            .expect("contact points envelope serializes"),
            Err(ContactPointError::Sample(error)) => {
                let mut body = serde_json::to_value(&error).expect("sample error serializes");
                if let Some(object) = body.as_object_mut() {
                    object.insert("code".into(), "sample_error".into());
                    object.insert("message".into(), error.to_string().into());
                }
                serde_json::to_string(&DetailedFailure {
                    ok: false,
                    revision,
                    error: body,
                })
                .expect("contact points failure envelope serializes")
            }
            Err(error @ ContactPointError::UnknownNode { .. }) => {
                failure_json(revision, ErrorCode::UnknownId, error.to_string(), None)
            }
        }
    }

    /// Evaluate the shared runtime balance report for a sampled pose.
    ///
    /// The request is `{ clip?, pose?, skin?, time_s? }`. `clip` and
    /// `time_s` are optional but must be supplied together. The runtime
    /// sampler evaluates the full pose, including the modifier stack, and
    /// `evaluate_balance` compares its center of mass with the authored
    /// support region. Success returns `{ ok, revision, clip?, pose?, skin,
    /// time_s, report }`; failures use a structured `balance_error` envelope
    /// carrying the runtime error `kind` and message. Read-only: revision and
    /// history are unchanged.
    pub fn balance_json(&self, request_json: &str) -> String {
        let Some(store) = &self.store else {
            return not_loaded_json();
        };
        let revision = store.revision();
        let request: BalanceJsonRequest = match serde_json::from_str(request_json) {
            Ok(request) => request,
            Err(error) => {
                return failure_json(
                    revision,
                    ErrorCode::ParseError,
                    format!("parse request: {error}"),
                    None,
                );
            }
        };
        if request.clip.is_some() != request.time_s.is_some() {
            return failure_json(
                revision,
                ErrorCode::InvalidArgument,
                "clip and time_s must be provided together".to_owned(),
                None,
            );
        }
        let document = store.document();
        let skin = match &request.skin {
            Some(skin) => skin,
            None => &document.default_skin,
        };
        let time_s = request.time_s.unwrap_or(0.0);
        let sample = match sample(
            document,
            &SampleRequest {
                clip: request.clip.clone(),
                pose: request.pose.clone(),
                skin: skin.clone(),
                time_s,
            },
        ) {
            Ok(sample) => sample,
            Err(error) => return balance_failure_json(revision, &BalanceError::Sample(error)),
        };
        match evaluate_balance(document, &sample.nodes) {
            Ok(report) => serde_json::to_string(&BalanceSuccess {
                ok: true,
                revision,
                clip: request.clip.as_ref(),
                pose: request.pose.as_ref(),
                skin,
                time_s,
                report,
            })
            .expect("balance envelope serializes"),
            Err(error) => balance_failure_json(revision, &error),
        }
    }

    /// Apply `{ base_revision, command }` JSON through the shared store.
    pub fn apply_command_json(&mut self, request_json: &str) -> String {
        let Some(store) = &mut self.store else {
            return not_loaded_json();
        };
        store.apply_json(request_json)
    }

    /// Undo the last accepted mutation if `base_revision` matches.
    pub fn undo(&mut self, base_revision: f64) -> String {
        self.history_op(base_revision, |store, revision| store.undo(revision))
    }

    /// Redo the last undone mutation if `base_revision` matches.
    pub fn redo(&mut self, base_revision: f64) -> String {
        self.history_op(base_revision, |store, revision| store.redo(revision))
    }

    /// Sample the current document with a `SampleRequest` JSON object.
    ///
    /// Success returns `{ ok, revision, sample }`; failures carry the unchanged
    /// store revision and a `sample_error` code with the runtime error `kind`.
    pub fn sample_json(&self, request_json: &str) -> String {
        let Some(store) = &self.store else {
            return not_loaded_json();
        };
        let revision = store.revision();
        let request: SampleRequest = match serde_json::from_str(request_json) {
            Ok(request) => request,
            Err(error) => {
                return failure_json(
                    revision,
                    ErrorCode::ParseError,
                    format!("parse request: {error}"),
                    None,
                );
            }
        };
        match sample(store.document(), &request) {
            Ok(result) => serde_json::to_string(&SampleSuccess {
                ok: true,
                revision,
                sample: &result,
            })
            .expect("sample envelope serializes"),
            Err(error) => {
                let mut body = serde_json::to_value(&error).expect("sample error serializes");
                if let Some(object) = body.as_object_mut() {
                    object.insert("code".into(), "sample_error".into());
                    object.insert("message".into(), error.to_string().into());
                }
                serde_json::to_string(&DetailedFailure {
                    ok: false,
                    revision,
                    error: body,
                })
                .expect("sample failure envelope serializes")
            }
        }
    }

    /// Sample the current document and apply one standalone additive pose-angle
    /// modifier preset with a `{ sample, preset, angle_deg }` JSON request.
    ///
    /// `sample` is an ordinary [`SampleRequest`], `preset` is a standalone
    /// `{ version: 1, clip, joints: [{ node, weight, min_deg, max_deg }] }`
    /// object and `angle_deg` is the one caller angle driving every listed
    /// joint. Read-only: the store, revision and history are unchanged.
    ///
    /// Success returns the `sample_json` envelope `{ ok, revision, sample }`;
    /// failures carry the unchanged revision and a `sample_angle_error` code
    /// with the modifier or sampler error `kind` and fields.
    pub fn sample_angle_json(&self, request_json: &str) -> String {
        let Some(store) = &self.store else {
            return not_loaded_json();
        };
        let revision = store.revision();
        let request: SampleAngleJsonRequest = match serde_json::from_str(request_json) {
            Ok(request) => request,
            Err(error) => {
                return failure_json(
                    revision,
                    ErrorCode::ParseError,
                    format!("parse request: {error}"),
                    None,
                );
            }
        };
        match sample_angle_modifier(
            store.document(),
            &request.sample,
            &request.preset,
            request.angle_deg,
        ) {
            Ok(sample) => serde_json::to_string(&SampleSuccess {
                ok: true,
                revision,
                sample: &sample,
            })
            .expect("sample_angle envelope serializes"),
            Err(error) => sample_angle_failure_json(revision, &error),
        }
    }

    /// Sample the current document into render-ready mesh drawables.
    ///
    /// The request is an ordinary [`SampleRequest`]. Success returns
    /// `{ ok, revision, meshes }` with one entry per visible mesh drawable in
    /// the sample's back-to-front order, failures carry the unchanged revision.
    ///
    /// Each entry carries `slot`, `attachment`, `layer`, `draw_order`, `asset`,
    /// `region`, `positions`, `uvs`, `indices` and the explicit
    /// `position_space: "document"` and `uv_space: "region"` labels.
    /// `positions` are document-space rig units, Y-up, already resolved by the
    /// runtime `skin_mesh_slot` helper for rigid and weighted meshes, so a
    /// renderer must not apply `attachment_world` again. `uvs` are
    /// region-relative `0..=1` coordinates, Y down from the region's top-left,
    /// and `indices` are flattened counter-clockwise triangle triples. Non-mesh
    /// drawables are omitted; their existing wire format is unchanged.
    ///
    /// Read-only: the store, revision and history are unchanged. A sampling or
    /// binding failure returns a `sample_error` or `mesh_error` envelope.
    pub fn mesh_json(&self, request_json: &str) -> String {
        let Some(store) = &self.store else {
            return not_loaded_json();
        };
        let revision = store.revision();
        let request: SampleRequest = match serde_json::from_str(request_json) {
            Ok(request) => request,
            Err(error) => {
                return failure_json(
                    revision,
                    ErrorCode::ParseError,
                    format!("parse request: {error}"),
                    None,
                );
            }
        };
        let sampled = match sample(store.document(), &request) {
            Ok(sample) => sample,
            Err(error) => {
                let mut body = serde_json::to_value(&error).expect("sample error serializes");
                if let Some(object) = body.as_object_mut() {
                    object.insert("code".into(), "sample_error".into());
                    object.insert("message".into(), error.to_string().into());
                }
                return serde_json::to_string(&DetailedFailure {
                    ok: false,
                    revision,
                    error: body,
                })
                .expect("mesh sample failure envelope serializes");
            }
        };
        mesh_wire_json(store.document(), revision, &sampled, None)
    }

    /// Sample render-ready mesh drawables for an angle-modifier pose.
    ///
    /// The request is exactly `sample_angle_json`'s `{ sample, preset,
    /// angle_deg }` object, so one pose drives both envelopes. The pose is
    /// evaluated by the runtime angle modifier and its drawables come from the
    /// production [`mesh_drawables`] helper on that evaluated sample, never
    /// from a rest- or clip-only evaluation. Positions therefore already carry
    /// the modifier's offsets, skinning and the attachment transform.
    ///
    /// Success returns `{ ok, revision, meshes }`; modifier or sampler failures
    /// carry the unchanged revision and the same `sample_angle_error` envelope
    /// as `sample_angle_json`, and unresolvable meshes return `mesh_error`.
    /// Read-only: the store, revision and history are unchanged.
    pub fn mesh_angle_json(&self, request_json: &str) -> String {
        let Some(store) = &self.store else {
            return not_loaded_json();
        };
        let revision = store.revision();
        let request: SampleAngleJsonRequest = match serde_json::from_str(request_json) {
            Ok(request) => request,
            Err(error) => {
                return failure_json(
                    revision,
                    ErrorCode::ParseError,
                    format!("parse request: {error}"),
                    None,
                );
            }
        };
        match sample_angle_modifier(
            store.document(),
            &request.sample,
            &request.preset,
            request.angle_deg,
        ) {
            Ok(sample) => mesh_wire_json(store.document(), revision, &sample, None),
            Err(error) => sample_angle_failure_json(revision, &error),
        }
    }

    /// Sample render-ready mesh drawables for a composed mix pose.
    ///
    /// The request is exactly `mix_json`'s `{ pose?, skin, layers,
    /// discrete_policy, base_revision? }` object, so the mixed pose and its mesh
    /// geometry come from one evaluation. Positions use the production runtime
    /// [`mesh_drawables`] helper on the mix result, so blended locals reach the
    /// geometry without a second sampler call.
    ///
    /// Success returns `{ ok, revision, meshes }`; mix failures keep the
    /// `mix_error` envelope and staged revisions, and unresolvable meshes return
    /// `mesh_error`. Read-only: the store, revision and history are unchanged.
    pub fn mesh_mix_json(&self, request_json: &str) -> String {
        let Some(store) = &self.store else {
            return not_loaded_json();
        };
        let revision = store.revision();
        let request: MixJsonRequest = match serde_json::from_str(request_json) {
            Ok(request) => request,
            Err(error) => {
                return failure_json(
                    revision,
                    ErrorCode::ParseError,
                    format!("parse request: {error}"),
                    None,
                );
            }
        };
        if let Some(base_revision) = request.base_revision {
            if let Err(response) = check_read_revision(revision, base_revision) {
                return response;
            }
        }
        match mix_with_mesh_deform(store.document(), &runtime_mix_request(request)) {
            Ok((sample, deform)) => {
                mesh_wire_json(store.document(), revision, &sample, Some(&deform))
            }
            Err(error) => mix_failure_json(revision, &error),
        }
    }

    /// Sample render-ready mesh drawables for a crossfaded pose.
    ///
    /// The request is exactly `crossfade_json`'s `{ from_clip, from_time_s,
    /// to_clip, to_time_s, blend, mask?, pose?, skin, discrete_policy,
    /// base_revision? }` object. Geometry comes from the production runtime
    /// [`mesh_drawables`] helper on the evaluated crossfade sample, so blended
    /// world transforms reach the mesh without duplicating skinning in JS.
    ///
    /// Success returns `{ ok, revision, meshes }`; crossfade failures keep the
    /// `mix_error` envelope and staged revisions, and unresolvable meshes return
    /// `mesh_error`. Read-only: the store, revision and history are unchanged.
    pub fn mesh_crossfade_json(&self, request_json: &str) -> String {
        let Some(store) = &self.store else {
            return not_loaded_json();
        };
        let revision = store.revision();
        let request: CrossfadeJsonRequest = match serde_json::from_str(request_json) {
            Ok(request) => request,
            Err(error) => {
                return failure_json(
                    revision,
                    ErrorCode::ParseError,
                    format!("parse request: {error}"),
                    None,
                );
            }
        };
        if let Some(base_revision) = request.base_revision {
            if let Err(response) = check_read_revision(revision, base_revision) {
                return response;
            }
        }
        match crossfade_with_mesh_deform(store.document(), &runtime_crossfade_request(request)) {
            Ok((sample, deform)) => {
                mesh_wire_json(store.document(), revision, &sample, Some(&deform))
            }
            Err(error) => mix_failure_json(revision, &error),
        }
    }

    /// Emit playback start events for a `{ clip, base_revision? }` JSON
    /// request. Read-only: the store, revision and history are unchanged.
    /// Success returns `{ ok, revision, batch }`; runtime failures return a
    /// `playback_error` envelope with the runtime error `kind`.
    pub fn start_events_json(&self, request_json: &str) -> String {
        let Some(store) = &self.store else {
            return not_loaded_json();
        };
        let revision = store.revision();
        let request: StartEventsRequest = match serde_json::from_str(request_json) {
            Ok(request) => request,
            Err(error) => {
                return failure_json(
                    revision,
                    ErrorCode::ParseError,
                    format!("parse request: {error}"),
                    None,
                );
            }
        };
        if let Some(base_revision) = request.base_revision {
            if let Err(response) = check_read_revision(revision, base_revision) {
                return response;
            }
        }
        match start_events(store.document(), &request.clip) {
            Ok(batch) => serde_json::to_string(&PlaybackSuccess {
                ok: true,
                revision,
                batch: &batch,
            })
            .expect("playback start envelope serializes"),
            Err(error) => playback_failure_json(revision, &error),
        }
    }

    /// Emit playback events over `(from_s, to_s]` for a `{ clip, from_s, to_s,
    /// base_revision? }` JSON request. Read-only: the store, revision and
    /// history are unchanged. Success returns `{ ok, revision, batch }`;
    /// runtime failures return a `playback_error` envelope with the runtime
    /// error `kind`.
    pub fn advance_events_json(&self, request_json: &str) -> String {
        let Some(store) = &self.store else {
            return not_loaded_json();
        };
        let revision = store.revision();
        let request: AdvanceEventsRequest = match serde_json::from_str(request_json) {
            Ok(request) => request,
            Err(error) => {
                return failure_json(
                    revision,
                    ErrorCode::ParseError,
                    format!("parse request: {error}"),
                    None,
                );
            }
        };
        if let Some(base_revision) = request.base_revision {
            if let Err(response) = check_read_revision(revision, base_revision) {
                return response;
            }
        }
        match advance_events(
            store.document(),
            &request.clip,
            request.from_s,
            request.to_s,
        ) {
            Ok(batch) => serde_json::to_string(&PlaybackSuccess {
                ok: true,
                revision,
                batch: &batch,
            })
            .expect("playback advance envelope serializes"),
            Err(error) => playback_failure_json(revision, &error),
        }
    }

    /// Diagnose motion for one clip with a `{ clip, pose?, skin, sample_count,
    /// contact_windows?, joint_limits?, thresholds?, base_revision? }` JSON
    /// request. Read-only: the store, revision and history are unchanged.
    /// Success returns `{ ok, revision, report }`; the report always carries a
    /// bounded `issues` list and a `truncated` flag, both empty/false unless a
    /// threshold or an explicit contact tolerance applies. Runtime failures
    /// return a `motion_error` envelope with the runtime error `kind` and
    /// fields.
    pub fn diagnose_motion_json(&self, request_json: &str) -> String {
        let Some(store) = &self.store else {
            return not_loaded_json();
        };
        let revision = store.revision();
        let request: DiagnoseMotionRequest = match serde_json::from_str(request_json) {
            Ok(request) => request,
            Err(error) => {
                return failure_json(
                    revision,
                    ErrorCode::ParseError,
                    format!("parse request: {error}"),
                    None,
                );
            }
        };
        if let Some(base_revision) = request.base_revision {
            if let Err(response) = check_read_revision(revision, base_revision) {
                return response;
            }
        }
        let runtime_request = RuntimeMotionRequest {
            clip: request.clip,
            pose: request.pose,
            skin: request.skin,
            sample_count: request.sample_count,
            contact_windows: request.contact_windows,
            joint_limits: request.joint_limits,
            stretch_tolerances: request.stretch_tolerances,
            thresholds: request.thresholds.into(),
        };
        match diagnose_motion(store.document(), &runtime_request) {
            Ok(report) => serde_json::to_string(&MotionDiagnosticsSuccess {
                ok: true,
                revision,
                report: &report,
            })
            .expect("motion diagnostics envelope serializes"),
            Err(error) => motion_failure_json(revision, &error),
        }
    }

    /// Diagnose evaluated mesh triangles for one clip with a `{ clip, pose?,
    /// skin, sample_count, thresholds?, base_revision? }` JSON request.
    /// Read-only: the store, revision and history are unchanged. Success
    /// returns `{ ok, revision, report }`; the report carries bounded
    /// `issues` with triangle indices and sample times plus complete counts and
    /// a `truncated` flag. Runtime failures return a `mesh_error` envelope with
    /// the runtime error `kind` and fields.
    pub fn diagnose_mesh_triangles_json(&self, request_json: &str) -> String {
        let Some(store) = &self.store else {
            return not_loaded_json();
        };
        let revision = store.revision();
        let request: DiagnoseMeshTrianglesRequest = match serde_json::from_str(request_json) {
            Ok(request) => request,
            Err(error) => {
                return failure_json(
                    revision,
                    ErrorCode::ParseError,
                    format!("parse request: {error}"),
                    None,
                );
            }
        };
        if let Some(base_revision) = request.base_revision {
            if let Err(response) = check_read_revision(revision, base_revision) {
                return response;
            }
        }
        let runtime_request = RuntimeMeshTriangleRequest {
            clip: request.clip,
            pose: request.pose,
            skin: request.skin,
            sample_count: request.sample_count,
            thresholds: request.thresholds,
        };
        match diagnose_mesh_triangles(store.document(), &runtime_request) {
            Ok(report) => serde_json::to_string(&MeshTriangleDiagnosticsSuccess {
                ok: true,
                revision,
                report: &report,
            })
            .expect("mesh triangle diagnostics envelope serializes"),
            Err(error) => mesh_triangle_failure_json(revision, &error),
        }
    }

    /// Diagnose pose defects for one clip with a serialized runtime
    /// [`avengine_animator_runtime::PoseDiagnosticRequest`]: `{ clip, pose,
    /// skin, sample_count, thresholds?, intersections?, clipping? }`. The
    /// shared runtime decides what a defect is, so this adapter adds no
    /// geometry. Read-only: the store, revision and history are unchanged.
    /// Success returns `{ ok, revision, report }` carrying the shared
    /// `PoseDiagnosticReport` with complete counts, stable ids and at most
    /// [`avengine_animator_runtime::MAX_POSE_DIAGNOSTIC_FINDINGS`] findings plus
    /// its `truncated` flag. Malformed requests return `parse_error`; runtime
    /// failures return a `pose_error` envelope with the runtime error `kind`
    /// and fields.
    pub fn pose_diagnostics_json(&self, request_json: &str) -> String {
        let Some(store) = &self.store else {
            return not_loaded_json();
        };
        let revision = store.revision();
        let request: RuntimePoseRequest = match serde_json::from_str(request_json) {
            Ok(request) => request,
            Err(error) => {
                return failure_json(
                    revision,
                    ErrorCode::ParseError,
                    format!("parse request: {error}"),
                    None,
                );
            }
        };
        match diagnose_pose_defects(store.document(), &request) {
            Ok(report) => serde_json::to_string(&PoseDiagnosticsSuccess {
                ok: true,
                revision,
                report: &report,
            })
            .expect("pose diagnostics envelope serializes"),
            Err(error) => pose_failure_json(revision, &error),
        }
    }

    /// Build the aggregated motion-quality report for one clip with a
    /// `{ clip, pose?, skin, sample_count, contact_windows?, joint_limits?,
    /// stretch_tolerances?, thresholds?, frame_rate?, arc_corner_ratio?,
    /// mesh?, collisions?, balance?, exceptions?, base_revision? }` JSON
    /// request. Read-only: the store, revision and history are unchanged.
    ///
    /// The wrapper never invents evidence. It reuses `diagnose_motion` for the
    /// motion categories and, only when the request opts in, measures mesh
    /// distortion with `diagnose_mesh_triangles`, posed collisions with
    /// `mesh_self_intersections` and per-sample balance with
    /// `evaluate_balance` on the same uniform grid. A document without mesh
    /// attachments or support points supplies an empty series, so the
    /// aggregation reports that check as `unavailable` instead of clean. Every
    /// check states whether it was measured, not configured, not applicable or
    /// unavailable.
    ///
    /// Success returns `{ ok, revision, report }`, where `report` carries one
    /// row per check, findings ordered by time and bounded by
    /// [`avengine_animator_runtime::MAX_MOTION_REPORT_FINDINGS`], the affected
    /// frames and the truncation flags. Runtime motion and mesh failures keep
    /// their `motion_error` and `mesh_error` envelopes; an invalid aggregation
    /// member returns a `report_error` envelope with the runtime error `kind`.
    pub fn motion_report_json(&self, request_json: &str) -> String {
        let Some(store) = &self.store else {
            return not_loaded_json();
        };
        let revision = store.revision();
        let request: MotionReportJsonRequest = match serde_json::from_str(request_json) {
            Ok(request) => request,
            Err(error) => {
                return failure_json(
                    revision,
                    ErrorCode::ParseError,
                    format!("parse request: {error}"),
                    None,
                );
            }
        };
        if let Some(base_revision) = request.base_revision {
            if let Err(response) = check_read_revision(revision, base_revision) {
                return response;
            }
        }
        let document = store.document();
        let thresholds: MotionIssueThresholds = request.thresholds.into();
        let motion = match diagnose_motion(
            document,
            &RuntimeMotionRequest {
                clip: request.clip.clone(),
                pose: request.pose.clone(),
                skin: request.skin.clone(),
                sample_count: request.sample_count,
                contact_windows: request.contact_windows.clone(),
                joint_limits: request.joint_limits.clone(),
                stretch_tolerances: request.stretch_tolerances.clone(),
                thresholds: thresholds.clone(),
            },
        ) {
            Ok(report) => report,
            Err(error) => return motion_failure_json(revision, &error),
        };

        let mesh = if request.mesh {
            match diagnose_mesh_triangles(
                document,
                &RuntimeMeshTriangleRequest {
                    clip: request.clip.clone(),
                    pose: request.pose.clone(),
                    skin: request.skin.clone(),
                    sample_count: request.sample_count,
                    thresholds: MeshTriangleThresholds::default(),
                },
            ) {
                Ok(report) => Some(report),
                Err(error) => return mesh_triangle_failure_json(revision, &error),
            }
        } else {
            None
        };

        let grid = motion_grid(motion.duration_s, motion.sample_count);
        let pose_request = |time_s: f64| SampleRequest {
            clip: Some(request.clip.clone()),
            pose: request.pose.clone(),
            skin: request.skin.clone(),
            time_s,
        };

        let collisions = if request.collisions {
            // Without any posed mesh there is nothing to intersect, so an empty
            // series makes the aggregation report the check as unavailable
            // instead of a measured clean result.
            let has_mesh = document.skins.iter().any(|skin| {
                skin.slots.iter().any(|slot| {
                    slot.attachments
                        .iter()
                        .any(|attachment| matches!(attachment.kind, AttachmentKind::Mesh { .. }))
                })
            });
            if !has_mesh {
                Some(MotionCollisionReport {
                    sample_dt_s: motion.sample_dt_s,
                    samples: Vec::new(),
                })
            } else {
                let options = MeshSelfIntersectionOptions::default();
                let mut samples = Vec::with_capacity(grid.len());
                for &time_s in &grid {
                    let sample = match sample(document, &pose_request(time_s)) {
                        Ok(sample) => sample,
                        Err(error) => {
                            return failure_json(
                                revision,
                                ErrorCode::InvalidDocument,
                                error.to_string(),
                                None,
                            );
                        }
                    };
                    match mesh_self_intersections(document, &sample, None, &options) {
                        Ok(intersections) => {
                            samples.push(MotionCollisionSample {
                                time_s,
                                intersections,
                            });
                        }
                        Err(error) => {
                            return failure_json(
                                revision,
                                ErrorCode::InvalidDocument,
                                error.to_string(),
                                None,
                            );
                        }
                    }
                }
                Some(MotionCollisionReport {
                    sample_dt_s: motion.sample_dt_s,
                    samples,
                })
            }
        } else {
            None
        };

        let balance = if request.balance {
            // The authored support points are the real balance input. Without
            // one no pose can be classified, and an empty series keeps that
            // absence explicit. With support points, a runtime failure fails
            // the request instead of dropping evidence silently.
            let has_support = document
                .contact_points
                .iter()
                .any(|point| point.kind == ContactPointKind::Support);
            if !has_support {
                Some(MotionBalanceReport {
                    sample_dt_s: motion.sample_dt_s,
                    samples: Vec::new(),
                })
            } else {
                let mut samples = Vec::with_capacity(grid.len());
                for &time_s in &grid {
                    let sample = match sample(document, &pose_request(time_s)) {
                        Ok(sample) => sample,
                        Err(error) => {
                            return balance_failure_json(revision, &BalanceError::Sample(error));
                        }
                    };
                    match evaluate_balance(document, &sample.nodes) {
                        Ok(report) => samples.push(MotionBalanceSample {
                            time_s,
                            relation: report.relation,
                            signed_distance: report.signed_distance,
                        }),
                        Err(error) => return balance_failure_json(revision, &error),
                    }
                }
                Some(MotionBalanceReport {
                    sample_dt_s: motion.sample_dt_s,
                    samples,
                })
            }
        } else {
            None
        };

        let report = match aggregate_motion_report(&MotionReportRequest {
            motion,
            thresholds,
            frame_rate: request.frame_rate,
            mesh,
            collisions,
            balance,
            arc_corner_ratio: request.arc_corner_ratio,
            exceptions: request.exceptions.clone(),
        }) {
            Ok(report) => report,
            Err(error) => return report_failure_json(revision, &error),
        };
        serde_json::to_string(&MotionReportSuccess {
            ok: true,
            revision,
            report: &report,
        })
        .expect("motion report envelope serializes")
    }

    /// Compose ordered clip layers with a `{ pose?, skin, layers,
    /// discrete_policy, base_revision? }` JSON request. Each layer is `{ clip,
    /// time_s, weight, mode, enabled?, mask? }`, where `enabled` defaults to
    /// `true` and a disabled layer contributes nothing. Read-only: the store,
    /// revision and history are unchanged. Success returns
    /// `{ ok, revision, sample }`; runtime failures return a `mix_error`
    /// envelope with the runtime error `kind` and fields.
    pub fn mix_json(&self, request_json: &str) -> String {
        let Some(store) = &self.store else {
            return not_loaded_json();
        };
        let revision = store.revision();
        let request: MixJsonRequest = match serde_json::from_str(request_json) {
            Ok(request) => request,
            Err(error) => {
                return failure_json(
                    revision,
                    ErrorCode::ParseError,
                    format!("parse request: {error}"),
                    None,
                );
            }
        };
        if let Some(base_revision) = request.base_revision {
            if let Err(response) = check_read_revision(revision, base_revision) {
                return response;
            }
        }
        let runtime_request = runtime_mix_request(request);
        match mix(store.document(), &runtime_request) {
            Ok(sample) => serde_json::to_string(&MixSuccess {
                ok: true,
                revision,
                sample: &sample,
            })
            .expect("mix envelope serializes"),
            Err(error) => mix_failure_json(revision, &error),
        }
    }

    /// Crossfade two clips with a `{ from_clip, from_time_s, to_clip,
    /// to_time_s, blend, mask?, pose?, skin, discrete_policy, base_revision? }`
    /// JSON request. Read-only: the store, revision and history are unchanged.
    /// Success returns `{ ok, revision, sample }`; runtime failures return a
    /// `mix_error` envelope with the runtime error `kind` and fields.
    pub fn crossfade_json(&self, request_json: &str) -> String {
        let Some(store) = &self.store else {
            return not_loaded_json();
        };
        let revision = store.revision();
        let request: CrossfadeJsonRequest = match serde_json::from_str(request_json) {
            Ok(request) => request,
            Err(error) => {
                return failure_json(
                    revision,
                    ErrorCode::ParseError,
                    format!("parse request: {error}"),
                    None,
                );
            }
        };
        if let Some(base_revision) = request.base_revision {
            if let Err(response) = check_read_revision(revision, base_revision) {
                return response;
            }
        }
        let runtime_request = runtime_crossfade_request(request);
        match crossfade(store.document(), &runtime_request) {
            Ok(sample) => serde_json::to_string(&MixSuccess {
                ok: true,
                revision,
                sample: &sample,
            })
            .expect("crossfade envelope serializes"),
            Err(error) => mix_failure_json(revision, &error),
        }
    }

    /// Retarget one clip from external RON/JSON source content onto the
    /// current session document. Read-only preview: the store, revision and
    /// history are unchanged; the returned clip is an editable typed value.
    /// Success returns `{ ok, revision, clip }`; runtime failures return a
    /// `retarget_error` envelope with the runtime error `kind` and fields.
    pub fn retarget_json(&self, request_json: &str) -> String {
        let Some(store) = &self.store else {
            return not_loaded_json();
        };
        let revision = store.revision();
        let request: RetargetJsonRequest = match serde_json::from_str(request_json) {
            Ok(request) => request,
            Err(error) => {
                return failure_json(
                    revision,
                    ErrorCode::ParseError,
                    format!("parse request: {error}"),
                    None,
                );
            }
        };
        if let Some(base_revision) = request.base_revision {
            if let Err(response) = check_read_revision(revision, base_revision) {
                return response;
            }
        }
        let source = match request.source_format {
            RetargetSourceFormat::Json => AnimDocument::from_json(&request.source),
            RetargetSourceFormat::Ron => AnimDocument::from_ron(&request.source),
        };
        let source = match source {
            Ok(source) => source,
            Err(error) => {
                return retarget_failure_json(
                    revision,
                    &RetargetError::InvalidSourceDocument {
                        message: error.to_string(),
                    },
                );
            }
        };
        let runtime_request = RetargetRequest {
            source_clip: request.source_clip,
            target_clip: request.target_clip,
            node_map: request.node_map,
            translation_scale: request.translation_scale,
            slot_map: request.slot_map,
            attachment_map: request.attachment_map,
            mask_map: request.mask_map,
            speed: request.speed,
            amplitude: request.amplitude,
            mirror: request.mirror,
            included_nodes: request.included_nodes,
            target_stack: request.target_stack,
        };
        match retarget_clip(&source, store.document(), &runtime_request) {
            Ok(clip) => serde_json::to_string(&RetargetSuccess {
                ok: true,
                revision,
                schema_version: required_schema_version(store.document(), &clip),
                clip: &clip,
            })
            .expect("retarget envelope serializes"),
            Err(error) => retarget_failure_json(revision, &error),
        }
    }

    /// Generate an editable breathing clip for the current session document
    /// from `{ clip, name?, torso, duration_s, torso_translation_units,
    /// torso_rotation_rad, easing, base_revision? }`. Read-only preview: the
    /// store, revision and history are unchanged; the returned clip is an
    /// editable typed value. Success returns `{ ok, revision, clip }`; runtime
    /// failures return a `procedural_error` envelope with the runtime error
    /// `kind` and fields.
    pub fn generate_breathing_json(&self, request_json: &str) -> String {
        let Some(store) = &self.store else {
            return not_loaded_json();
        };
        let revision = store.revision();
        let request: BreathingJsonRequest = match serde_json::from_str(request_json) {
            Ok(request) => request,
            Err(error) => {
                return failure_json(
                    revision,
                    ErrorCode::ParseError,
                    format!("parse request: {error}"),
                    None,
                );
            }
        };
        if let Some(base_revision) = request.base_revision {
            if let Err(response) = check_read_revision(revision, base_revision) {
                return response;
            }
        }
        let runtime_request = BreathingRequest {
            clip: request.clip,
            name: request.name,
            torso: request.torso,
            duration_s: request.duration_s,
            torso_translation_units: request.torso_translation_units,
            torso_rotation_rad: request.torso_rotation_rad,
            easing: request.easing,
        };
        match generate_breathing_clip(store.document(), &runtime_request) {
            Ok(clip) => serde_json::to_string(&ProceduralSuccess {
                ok: true,
                revision,
                clip: &clip,
            })
            .expect("breathing generation envelope serializes"),
            Err(error) => procedural_failure_json(revision, &error),
        }
    }

    /// Generate an editable walk-cycle clip for the current session document
    /// from `{ clip, name?, bindings, duration_s, leg_swing_rad,
    /// arm_swing_rad, torso_bob_units, phases, easing, base_revision? }`.
    /// Read-only preview: the store, revision and history are unchanged; the
    /// returned clip is an editable typed value. Success returns
    /// `{ ok, revision, clip }`; runtime failures return a `procedural_error`
    /// envelope with the runtime error `kind` and fields.
    pub fn generate_walk_cycle_json(&self, request_json: &str) -> String {
        let Some(store) = &self.store else {
            return not_loaded_json();
        };
        let revision = store.revision();
        let request: WalkCycleJsonRequest = match serde_json::from_str(request_json) {
            Ok(request) => request,
            Err(error) => {
                return failure_json(
                    revision,
                    ErrorCode::ParseError,
                    format!("parse request: {error}"),
                    None,
                );
            }
        };
        if let Some(base_revision) = request.base_revision {
            if let Err(response) = check_read_revision(revision, base_revision) {
                return response;
            }
        }
        let runtime_request = WalkCycleRequest {
            clip: request.clip,
            name: request.name,
            bindings: request.bindings,
            duration_s: request.duration_s,
            leg_swing_rad: request.leg_swing_rad,
            arm_swing_rad: request.arm_swing_rad,
            torso_bob_units: request.torso_bob_units,
            phases: request.phases,
            easing: request.easing,
            stride_units: request.stride_units,
            speed_units_per_s: request.speed_units_per_s,
            support_fraction: request.support_fraction,
            lift_units: request.lift_units,
            weight_shift_units: request.weight_shift_units,
            arm_counter_swing: request.arm_counter_swing,
        };
        match generate_walk_cycle_clip(store.document(), &runtime_request) {
            Ok(clip) => serde_json::to_string(&ProceduralSuccess {
                ok: true,
                revision,
                clip: &clip,
            })
            .expect("walk cycle generation envelope serializes"),
            Err(error) => procedural_failure_json(revision, &error),
        }
    }

    /// Generate an editable one-shot anticipation (preparatory motion) clip
    /// for the current session document from `{ clip, name?, node,
    /// duration_s, translation_units, rotation_rad, easing, base_revision? }`.
    /// Read-only preview: the store, revision and history are unchanged; the
    /// returned clip is an editable typed value. Success returns
    /// `{ ok, revision, clip }`; runtime failures return a `procedural_error`
    /// envelope with the runtime error `kind` and fields.
    pub fn generate_anticipation_json(&self, request_json: &str) -> String {
        let Some(store) = &self.store else {
            return not_loaded_json();
        };
        let revision = store.revision();
        let request: AnticipationJsonRequest = match serde_json::from_str(request_json) {
            Ok(request) => request,
            Err(error) => {
                return failure_json(
                    revision,
                    ErrorCode::ParseError,
                    format!("parse request: {error}"),
                    None,
                );
            }
        };
        if let Some(base_revision) = request.base_revision {
            if let Err(response) = check_read_revision(revision, base_revision) {
                return response;
            }
        }
        let runtime_request = AnticipationRequest {
            clip: request.clip,
            name: request.name,
            node: request.node,
            duration_s: request.duration_s,
            translation_units: request.translation_units,
            rotation_rad: request.rotation_rad,
            easing: request.easing,
        };
        match generate_anticipation_clip(store.document(), &runtime_request) {
            Ok(clip) => serde_json::to_string(&ProceduralSuccess {
                ok: true,
                revision,
                clip: &clip,
            })
            .expect("anticipation generation envelope serializes"),
            Err(error) => procedural_failure_json(revision, &error),
        }
    }

    /// Generate an editable one-shot follow-through (damped trailing motion)
    /// clip for the current session document from `{ clip, name?, node,
    /// duration_s, lead_stop_s, translation_units, rotation_rad, oscillations,
    /// damping, easing, base_revision? }`. Read-only preview: the store,
    /// revision and history are unchanged; the returned clip is an editable
    /// typed value. Success returns `{ ok, revision, clip }`; runtime failures
    /// return a `procedural_error` envelope with the runtime error `kind` and
    /// fields.
    pub fn generate_follow_through_json(&self, request_json: &str) -> String {
        let Some(store) = &self.store else {
            return not_loaded_json();
        };
        let revision = store.revision();
        let request: FollowThroughJsonRequest = match serde_json::from_str(request_json) {
            Ok(request) => request,
            Err(error) => {
                return failure_json(
                    revision,
                    ErrorCode::ParseError,
                    format!("parse request: {error}"),
                    None,
                );
            }
        };
        if let Some(base_revision) = request.base_revision {
            if let Err(response) = check_read_revision(revision, base_revision) {
                return response;
            }
        }
        let runtime_request = FollowThroughRequest {
            clip: request.clip,
            name: request.name,
            node: request.node,
            duration_s: request.duration_s,
            lead_stop_s: request.lead_stop_s,
            translation_units: request.translation_units,
            rotation_rad: request.rotation_rad,
            oscillations: request.oscillations,
            damping: request.damping,
            easing: request.easing,
        };
        match generate_follow_through_clip(store.document(), &runtime_request) {
            Ok(clip) => serde_json::to_string(&ProceduralSuccess {
                ok: true,
                revision,
                clip: &clip,
            })
            .expect("follow-through generation envelope serializes"),
            Err(error) => procedural_failure_json(revision, &error),
        }
    }

    /// Preview deterministic motion variants of the loaded document.
    ///
    /// Input is `{ request, times_s?, nodes? }`; `request` is the closed
    /// `MotionVariantsRequest`. Read-only: the store, revision and history stay
    /// unchanged. Each variant reports its derived seed, offsets and support
    /// drift, plus the local transforms a bake would write at every requested
    /// `time_s` (bounded and filtered by `nodes`, which defaults to the offset
    /// channels). Failures return a `motion_variant_error` body with the
    /// runtime error `kind` and fields.
    pub fn preview_motion_variants_json(&self, request_json: &str) -> String {
        let Some(store) = &self.store else {
            return not_loaded_json();
        };
        let revision = store.revision();
        let input: PreviewMotionVariantsInput = match serde_json::from_str(request_json) {
            Ok(input) => input,
            Err(error) => {
                return failure_json(
                    revision,
                    ErrorCode::ParseError,
                    format!("parse request: {error}"),
                    None,
                );
            }
        };
        if input.times_s.len() > MAX_VARIANT_PREVIEW_TIMES {
            return failure_json(
                revision,
                ErrorCode::InvalidArgument,
                format!(
                    "preview accepts at most {MAX_VARIANT_PREVIEW_TIMES} times_s, got {}",
                    input.times_s.len()
                ),
                None,
            );
        }
        if input.nodes.len() > MAX_VARIANT_PREVIEW_NODES {
            return failure_json(
                revision,
                ErrorCode::InvalidArgument,
                format!(
                    "preview accepts at most {MAX_VARIANT_PREVIEW_NODES} nodes, got {}",
                    input.nodes.len()
                ),
                None,
            );
        }
        let document = store.document();
        if let Some(time_s) = input.times_s.iter().find(|time_s| !time_s.is_finite()) {
            return failure_json(
                revision,
                ErrorCode::InvalidArgument,
                format!("preview time_s must be finite, got {time_s}"),
                None,
            );
        }
        let selected: Vec<NodeId> = if input.nodes.is_empty() {
            let mut defaults: Vec<NodeId> = input
                .request
                .channels
                .iter()
                .map(|channel| channel.node.clone())
                .collect();
            if !defaults.contains(&input.request.support.node) {
                defaults.push(input.request.support.node.clone());
            }
            defaults
        } else {
            input.nodes.clone()
        };
        if let Some(node) = selected.iter().find(|node| {
            !document
                .skeleton
                .nodes
                .iter()
                .any(|entry| &entry.id == *node)
        }) {
            return failure_json(
                revision,
                ErrorCode::InvalidArgument,
                format!("unknown preview node {node:?}"),
                None,
            );
        }
        match generate_motion_variants(document, &input.request) {
            Ok(variants) => {
                let mut previews = Vec::with_capacity(variants.len());
                for variant in &variants {
                    let drift = match variant.support_drift(document) {
                        Ok(drift) => drift,
                        Err(error) => return motion_variant_failure_json(revision, &error),
                    };
                    let mut samples = Vec::with_capacity(input.times_s.len());
                    for time_s in &input.times_s {
                        let (locals, _) = match variant.baked_locals_at(document, *time_s) {
                            Ok(locals) => locals,
                            Err(error) => return motion_variant_failure_json(revision, &error),
                        };
                        let nodes = selected
                            .iter()
                            .filter_map(|id| {
                                locals
                                    .iter()
                                    .find(|(node, _)| node == id)
                                    .map(|(id, local)| MotionVariantNodeSample {
                                        id: id.clone(),
                                        local: *local,
                                    })
                            })
                            .collect();
                        samples.push(MotionVariantTimeSample {
                            time_s: *time_s,
                            nodes,
                        });
                    }
                    previews.push(MotionVariantPreview {
                        index: variant.index,
                        seed: variant.seed,
                        clip: variant.clip.clone(),
                        pose: variant.pose.clone(),
                        skin: variant.skin.clone(),
                        support: variant.support.clone(),
                        duration_s: variant.duration_s,
                        key_times: variant.key_times.clone(),
                        channels: variant.channels.clone(),
                        offsets: variant.offsets.clone(),
                        support_drift: drift,
                        samples,
                    });
                }
                serde_json::to_string(&MotionVariantsSuccess {
                    ok: true,
                    revision,
                    variants: previews,
                })
                .expect("motion variants preview envelope serializes")
            }
            Err(error) => motion_variant_failure_json(revision, &error),
        }
    }

    /// Export the current document as pretty-printed JSON in an envelope:
    /// `{ ok, revision, format: "json", document: "<json text>" }`.
    pub fn export_json(&self) -> String {
        let Some(store) = &self.store else {
            return not_loaded_json();
        };
        match store.document().to_json() {
            Ok(document) => export_success(store.revision(), "json", document),
            Err(error) => contract_serialize_failure(store.revision(), error),
        }
    }

    /// Export the current document as pretty-printed RON in an envelope:
    /// `{ ok, revision, format: "ron", document: "<ron text>" }`.
    pub fn export_ron(&self) -> String {
        let Some(store) = &self.store else {
            return not_loaded_json();
        };
        match store.document().to_ron() {
            Ok(document) => export_success(store.revision(), "ron", document),
            Err(error) => contract_serialize_failure(store.revision(), error),
        }
    }

    fn load(&mut self, parsed: Result<AnimDocument, ContractError>) -> String {
        match parsed.and_then(|document| {
            DocumentStore::new(document).map_err(|error| ContractError::Validation(error))
        }) {
            Ok(store) => {
                self.store = Some(store);
                serde_json::to_string(&LoadSuccess {
                    ok: true,
                    revision: 0,
                })
                .expect("load envelope serializes")
            }
            Err(error) => {
                let revision = self.store.as_ref().map_or(0, DocumentStore::revision);
                let (code, variant) = contract_error_code(&error);
                serde_json::to_string(&FailureBody {
                    ok: false,
                    revision,
                    error: ErrorBody {
                        code,
                        message: error.to_string(),
                        variant,
                    },
                })
                .expect("load failure envelope serializes")
            }
        }
    }

    fn history_op(
        &mut self,
        base_revision: f64,
        operation: impl FnOnce(&mut DocumentStore, u64) -> Result<u64, CommandError>,
    ) -> String {
        let Some(store) = &mut self.store else {
            return not_loaded_json();
        };
        let base_revision = match js_revision(base_revision) {
            Ok(revision) => revision,
            Err(error) => {
                return serde_json::to_string(&FailureResponse {
                    ok: false,
                    revision: store.revision(),
                    error,
                })
                .expect("failure envelope serializes");
            }
        };
        match operation(store, base_revision) {
            Ok(revision) => serde_json::to_string(&SuccessResponse {
                ok: true,
                revision,
                metrics: Vec::new(),
            })
            .expect("success envelope serializes"),
            Err(error) => serde_json::to_string(&FailureResponse {
                ok: false,
                revision: store.revision(),
                error,
            })
            .expect("failure envelope serializes"),
        }
    }
}

fn check_read_revision(revision: u64, base_revision: f64) -> Result<(), String> {
    let expected = js_revision(base_revision).map_err(|error| {
        serde_json::to_string(&FailureResponse {
            ok: false,
            revision,
            error,
        })
        .expect("failure envelope serializes")
    })?;
    if expected == revision {
        return Ok(());
    }
    let error = CommandError {
        code: ErrorCode::StaleRevision,
        message: format!("base_revision {expected} does not match current revision {revision}"),
        expected: Some(expected),
        actual: Some(revision),
        variant: None,
    };
    Err(serde_json::to_string(&FailureResponse {
        ok: false,
        revision,
        error,
    })
    .expect("failure envelope serializes"))
}

fn playback_failure_json(revision: u64, error: &PlaybackError) -> String {
    let mut body = serde_json::to_value(error).expect("playback error serializes");
    if let Some(object) = body.as_object_mut() {
        object.insert("code".into(), "playback_error".into());
        object.insert("message".into(), error.to_string().into());
    }
    serde_json::to_string(&DetailedFailure {
        ok: false,
        revision,
        error: body,
    })
    .expect("playback failure envelope serializes")
}

fn mix_failure_json(revision: u64, error: &MixError) -> String {
    let mut body = serde_json::to_value(error).expect("mix error serializes");
    if let Some(object) = body.as_object_mut() {
        object.insert("code".into(), "mix_error".into());
        object.insert("message".into(), error.to_string().into());
    }
    serde_json::to_string(&DetailedFailure {
        ok: false,
        revision,
        error: body,
    })
    .expect("mix failure envelope serializes")
}

fn sample_angle_failure_json(revision: u64, error: &SampleAngleError) -> String {
    let mut body = serde_json::to_value(error).expect("angle modifier error serializes");
    if let Some(object) = body.as_object_mut() {
        object.insert("code".into(), "sample_angle_error".into());
        object.insert("message".into(), error.to_string().into());
    }
    serde_json::to_string(&DetailedFailure {
        ok: false,
        revision,
        error: body,
    })
    .expect("sample_angle failure envelope serializes")
}

fn retarget_failure_json(revision: u64, error: &RetargetError) -> String {
    let mut body = serde_json::to_value(error).expect("retarget error serializes");
    if let Some(object) = body.as_object_mut() {
        object.insert("code".into(), "retarget_error".into());
        object.insert("message".into(), error.to_string().into());
    }
    serde_json::to_string(&DetailedFailure {
        ok: false,
        revision,
        error: body,
    })
    .expect("retarget failure envelope serializes")
}

fn procedural_failure_json(revision: u64, error: &ProceduralError) -> String {
    let mut body = serde_json::to_value(error).expect("procedural error serializes");
    if let Some(object) = body.as_object_mut() {
        object.insert("code".into(), "procedural_error".into());
        object.insert("message".into(), error.to_string().into());
    }
    serde_json::to_string(&DetailedFailure {
        ok: false,
        revision,
        error: body,
    })
    .expect("procedural failure envelope serializes")
}

fn motion_variant_failure_json(revision: u64, error: &MotionVariantError) -> String {
    let mut body = serde_json::to_value(error).expect("motion variant error serializes");
    if let Some(object) = body.as_object_mut() {
        object.insert("code".into(), "motion_variant_error".into());
        object.insert("message".into(), error.to_string().into());
    }
    serde_json::to_string(&DetailedFailure {
        ok: false,
        revision,
        error: body,
    })
    .expect("motion variant failure envelope serializes")
}

fn motion_failure_json(revision: u64, error: &MotionDiagnosticsError) -> String {
    let mut body = serde_json::to_value(error).expect("motion error serializes");
    if let Some(object) = body.as_object_mut() {
        object.insert("code".into(), "motion_error".into());
        object.insert("message".into(), error.to_string().into());
    }
    serde_json::to_string(&DetailedFailure {
        ok: false,
        revision,
        error: body,
    })
    .expect("motion failure envelope serializes")
}

fn balance_failure_json(revision: u64, error: &BalanceError) -> String {
    let kind = match error {
        BalanceError::CenterOfMass(error) => match error {
            avengine_animator_runtime::CenterOfMassError::NoSegmentMasses => "no_segment_masses",
            avengine_animator_runtime::CenterOfMassError::MissingNode { .. } => "missing_node",
            avengine_animator_runtime::CenterOfMassError::DuplicateNode { .. } => "duplicate_node",
            avengine_animator_runtime::CenterOfMassError::InvalidMass { .. } => "invalid_mass",
            avengine_animator_runtime::CenterOfMassError::InvalidLength { .. } => "invalid_length",
            avengine_animator_runtime::CenterOfMassError::NonFiniteTransform { .. } => {
                "non_finite_transform"
            }
            avengine_animator_runtime::CenterOfMassError::NonFiniteResult => "non_finite_result",
        },
        BalanceError::ContactPoint(ContactPointError::UnknownNode { .. }) => "unknown_node",
        BalanceError::ContactPoint(ContactPointError::Sample(_)) => "sample_error",
        BalanceError::Sample(_) => "sample_error",
        BalanceError::NoSupportPoints => "no_support_points",
        BalanceError::NonFiniteSupportPoint { .. } => "non_finite_support_point",
        BalanceError::NonFiniteResult => "non_finite_result",
    };
    serde_json::to_string(&DetailedFailure {
        ok: false,
        revision,
        error: serde_json::json!({
            "code": "balance_error",
            "kind": kind,
            "message": error.to_string(),
        }),
    })
    .expect("balance failure envelope serializes")
}

fn report_failure_json(revision: u64, error: &MotionReportError) -> String {
    let mut body = serde_json::to_value(error).expect("report error serializes");
    if let Some(object) = body.as_object_mut() {
        object.insert("code".into(), "report_error".into());
        object.insert("message".into(), error.to_string().into());
    }
    serde_json::to_string(&DetailedFailure {
        ok: false,
        revision,
        error: body,
    })
    .expect("report failure envelope serializes")
}

fn mesh_triangle_failure_json(revision: u64, error: &MeshTriangleDiagnosticsError) -> String {
    let mut body = serde_json::to_value(error).expect("mesh triangle error serializes");
    if let Some(object) = body.as_object_mut() {
        object.insert("code".into(), "mesh_error".into());
        object.insert("message".into(), error.to_string().into());
    }
    serde_json::to_string(&DetailedFailure {
        ok: false,
        revision,
        error: body,
    })
    .expect("mesh triangle failure envelope serializes")
}

fn pose_failure_json(revision: u64, error: &PoseDiagnosticError) -> String {
    let mut body = serde_json::to_value(error).expect("pose diagnostics error serializes");
    if let Some(object) = body.as_object_mut() {
        object.insert("code".into(), "pose_error".into());
        object.insert("message".into(), error.to_string().into());
    }
    serde_json::to_string(&DetailedFailure {
        ok: false,
        revision,
        error: body,
    })
    .expect("pose failure envelope serializes")
}

fn js_revision(value: f64) -> Result<u64, CommandError> {
    if !value.is_finite() || value < 0.0 || value.fract() != 0.0 || value > MAX_JS_SAFE_INTEGER {
        return Err(CommandError {
            code: ErrorCode::InvalidArgument,
            message: "base_revision must be a non-negative safe integer".to_owned(),
            expected: None,
            actual: None,
            variant: None,
        });
    }
    Ok(value as u64)
}

fn symmetry_resolution_wire(resolution: CounterpartResolution<'_>) -> SymmetryResolutionWire {
    match resolution {
        CounterpartResolution::Explicit(target) => SymmetryResolutionWire {
            status: "explicit",
            source: Some("explicit"),
            counterpart: Some(target.clone()),
            candidates: Vec::new(),
        },
        CounterpartResolution::Inferred(target) => SymmetryResolutionWire {
            status: "inferred",
            source: Some("inferred"),
            counterpart: Some(target.clone()),
            candidates: Vec::new(),
        },
        CounterpartResolution::Ambiguous(candidates) => SymmetryResolutionWire {
            status: "ambiguous",
            source: None,
            counterpart: None,
            candidates: candidates.into_iter().cloned().collect(),
        },
        CounterpartResolution::Unpaired => SymmetryResolutionWire {
            status: "unpaired",
            source: None,
            counterpart: None,
            candidates: Vec::new(),
        },
    }
}

fn not_loaded_json() -> String {
    serde_json::to_string(&FailureResponse {
        ok: false,
        revision: 0,
        error: CommandError {
            code: ErrorCode::NotLoaded,
            message: "no document is loaded".to_owned(),
            expected: None,
            actual: None,
            variant: None,
        },
    })
    .expect("not_loaded envelope serializes")
}

fn failure_json(
    revision: u64,
    code: ErrorCode,
    message: String,
    variant: Option<&'static str>,
) -> String {
    serde_json::to_string(&FailureResponse {
        ok: false,
        revision,
        error: CommandError {
            code,
            message,
            expected: None,
            actual: None,
            variant: variant.map(str::to_owned),
        },
    })
    .expect("failure envelope serializes")
}

fn export_success(revision: u64, format: &'static str, document: String) -> String {
    serde_json::to_string(&ExportSuccess {
        ok: true,
        revision,
        format,
        document,
    })
    .expect("export envelope serializes")
}

fn contract_serialize_failure(revision: u64, error: ContractError) -> String {
    failure_json(
        revision,
        ErrorCode::InvalidDocument,
        error.to_string(),
        Some("Serialization"),
    )
}

fn validation_variant(error: &ValidationError) -> &'static str {
    match error {
        ValidationError::UnsupportedVersion { .. } => "UnsupportedVersion",
        ValidationError::InvalidId { .. } => "InvalidId",
        ValidationError::DuplicateId { .. } => "DuplicateId",
        ValidationError::InvalidNumber { .. } => "InvalidNumber",
        ValidationError::InvalidValue { .. } => "InvalidValue",
        ValidationError::UnknownReference { .. } => "UnknownReference",
        ValidationError::DuplicateReference { .. } => "DuplicateReference",
        ValidationError::EmptySkeleton => "EmptySkeleton",
        ValidationError::MultipleRoots { .. } => "MultipleRoots",
        ValidationError::SelfParent { .. } => "SelfParent",
        ValidationError::HierarchyCycle { .. } => "HierarchyCycle",
        ValidationError::EmptyCollection { .. } => "EmptyCollection",
        ValidationError::InvalidKeys { .. } => "InvalidKeys",
        ValidationError::VersionRestricted { .. } => "VersionRestricted",
    }
}

fn contract_error_code(error: &ContractError) -> (&'static str, Option<&'static str>) {
    match error {
        ContractError::RonParse(_) | ContractError::JsonParse(_) => ("parse_error", None),
        ContractError::Validation(ValidationError::UnsupportedVersion { .. }) => {
            ("unsupported_schema_version", Some("UnsupportedVersion"))
        }
        ContractError::Validation(validation) => {
            ("invalid_document", Some(validation_variant(validation)))
        }
        ContractError::RonSerialize(_) | ContractError::JsonSerialize(_) => {
            ("invalid_document", Some("Serialization"))
        }
    }
}
