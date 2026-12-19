//! Read-only pose defect diagnostics over evaluated weighted geometry.
//!
//! This is the shared layer the editor and the standalone MCP server consume
//! (through their own bindings) so neither grows a second geometry path. It
//! evaluates the visible mesh draws of one pose through the same sampler and
//! skinning helpers a renderer uses ([`crate::mesh_drawables_with_deform`],
//! [`crate::evaluate_mesh_triangles`] and [`crate::mesh_self_intersections`])
//! and reports five defect kinds with explicit thresholds:
//!
//! * **gap** — two distinct vertices of one attachment whose bind positions
//!   coincide (a seam, within [`POSE_SEAM_EPSILON`]) and whose posed distance
//!   exceeds `max_gap_units`.
//! * **detached part** — two triangle islands of one attachment whose centroid
//!   separation grows by more than `max_detachment_growth_units` over the bind
//!   separation.
//! * **clipping** — a positive-area overlap between two posed triangles larger
//!   than `min_overlap_area_units2`, reusing
//!   [`crate::mesh_self_intersections`] and its permitted-pair options.
//! * **inverted triangle** — a triangle whose posed winding contradicts the
//!   slot's expected winding derived from the sampled skin map, so a globally
//!   mirrored slot is never reported.
//! * **unstable weights** — an edge whose skinned weight gradient exceeds
//!   `max_weight_gradient` *and* whose posed stretch exceeds `max_stretch_ratio`,
//!   i.e. weights that visibly tear the surface apart instead of merely varying.
//!
//! Every finding carries a stable string id built from the case, the canonical
//! slot and attachment ids and the affected vertex, island, edge or triangle
//! indices, plus the sample `time_s`, the measured value and the threshold it
//! crossed. Lists are bounded by [`MAX_POSE_DIAGNOSTIC_FINDINGS`]; counts stay
//! complete and `truncated` marks a shortened list, so a later UI or report can
//! never silently imply a clean pose.
//!
//! The healthy control is the same evaluated geometry at a pose where nothing
//! crosses a threshold, so `healthy` in a report means every configured check
//! ran and found nothing. The input document is never mutated.

use std::fmt;

use avengine_animator_schema::{
    AnimDocument, AttachmentId, ClipId, MeshBoneInfluence, PoseId, SkinId, SlotId, Vec2,
};
use serde::{Deserialize, Serialize};

use crate::mesh::{
    MeshBindingError, MeshDeformOverride, MeshGeometry, node_rest_world, resolve_mesh_geometry,
};
use crate::mesh_diagnostics::evaluate_mesh_triangles;
use crate::mesh_self_intersections::{
    MeshIntersectingTriangle, MeshSelfIntersectionOptions, mesh_self_intersections,
};
use crate::{Affine2, Sample, SampleError, SampleRequest, sample};

/// Minimum uniform sample count: a single evaluation at time `0`.
pub const MIN_POSE_DIAGNOSTIC_SAMPLES: u32 = 1;
/// Maximum uniform sample count one request may evaluate.
pub const MAX_POSE_DIAGNOSTIC_SAMPLES: u32 = 512;
/// Maximum number of [`PoseDefect`] entries one pose evaluation carries.
pub const MAX_POSE_DIAGNOSTIC_FINDINGS: usize = 64;

/// Distance in rig units under which two bind vertices count as a seam.
///
/// Distinct vertices closer than this in the bind pose are treated as one
/// authored seam; larger bind distances are ordinary geometry and are never
/// paired as a gap.
pub const POSE_SEAM_EPSILON: f64 = 1e-6;

/// Default seam separation at which a gap is reported, in rig units.
pub const DEFAULT_POSE_MAX_GAP_UNITS: f64 = 0.5;
/// Default island separation growth at which a detached part is reported.
pub const DEFAULT_POSE_MAX_DETACHMENT_GROWTH_UNITS: f64 = 0.5;
/// Default minimum positive overlap area at which clipping is reported.
pub const DEFAULT_POSE_MIN_OVERLAP_AREA_UNITS2: f64 = 0.01;
/// Default posed edge stretch at which an edge is considered torn.
pub const DEFAULT_POSE_MAX_STRETCH_RATIO: f64 = 2.0;
/// Default per-edge weight gradient at which a weight split is considered hard.
pub const DEFAULT_POSE_MAX_WEIGHT_GRADIENT: f64 = 1.5;

fn default_max_gap_units() -> f64 {
    DEFAULT_POSE_MAX_GAP_UNITS
}

fn default_max_detachment_growth_units() -> f64 {
    DEFAULT_POSE_MAX_DETACHMENT_GROWTH_UNITS
}

fn default_min_overlap_area_units2() -> f64 {
    DEFAULT_POSE_MIN_OVERLAP_AREA_UNITS2
}

fn default_max_stretch_ratio() -> f64 {
    DEFAULT_POSE_MAX_STRETCH_RATIO
}

fn default_max_weight_gradient() -> f64 {
    DEFAULT_POSE_MAX_WEIGHT_GRADIENT
}

fn default_true() -> bool {
    true
}

/// Explicit limits of one pose diagnostics call.
///
/// Every field has a documented default, is finite and non-negative, and is
/// serialized with `deny_unknown_fields` so a typo is a parse error rather than
/// a silently ignored limit. Distances are document rig units, areas are
/// document square rig units and ratios are dimensionless.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PoseDiagnosticThresholds {
    /// Seam separation above which a gap is reported. Defaults to
    /// [`DEFAULT_POSE_MAX_GAP_UNITS`].
    #[serde(default = "default_max_gap_units")]
    pub max_gap_units: f64,
    /// Centroid-separation growth above the bind separation above which two
    /// islands count as a detached part. Defaults to
    /// [`DEFAULT_POSE_MAX_DETACHMENT_GROWTH_UNITS`].
    #[serde(default = "default_max_detachment_growth_units")]
    pub max_detachment_growth_units: f64,
    /// Minimum positive overlap area, in document square rig units, at which a
    /// triangle pair counts as clipping. Defaults to
    /// [`DEFAULT_POSE_MIN_OVERLAP_AREA_UNITS2`].
    #[serde(default = "default_min_overlap_area_units2")]
    pub min_overlap_area_units2: f64,
    /// Posed edge stretch `|posed edge| / |bind edge|` above which an edge is
    /// torn. Defaults to [`DEFAULT_POSE_MAX_STRETCH_RATIO`].
    #[serde(default = "default_max_stretch_ratio")]
    pub max_stretch_ratio: f64,
    /// Skinned weight gradient above which an edge is a hard weight split.
    ///
    /// The gradient of an edge is the sum over every influencing bone of the
    /// absolute weight difference between its two vertices, so a fully rigid
    /// split reads `2.0` and a normalized halfway blend reads `1.0`. Defaults
    /// to [`DEFAULT_POSE_MAX_WEIGHT_GRADIENT`].
    #[serde(default = "default_max_weight_gradient")]
    pub max_weight_gradient: f64,
}

impl Default for PoseDiagnosticThresholds {
    fn default() -> Self {
        Self {
            max_gap_units: DEFAULT_POSE_MAX_GAP_UNITS,
            max_detachment_growth_units: DEFAULT_POSE_MAX_DETACHMENT_GROWTH_UNITS,
            min_overlap_area_units2: DEFAULT_POSE_MIN_OVERLAP_AREA_UNITS2,
            max_stretch_ratio: DEFAULT_POSE_MAX_STRETCH_RATIO,
            max_weight_gradient: DEFAULT_POSE_MAX_WEIGHT_GRADIENT,
        }
    }
}

/// One defect kind. JSON strings are `gap`, `detached_part`, `clipping`,
/// `inverted_triangle` and `unstable_weights`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PoseDefectKind {
    Gap,
    DetachedPart,
    Clipping,
    InvertedTriangle,
    UnstableWeights,
}

/// One reported pose defect with its stable id, location, measurement and
/// threshold.
///
/// `id` is stable across evaluations of the same document: it is built only
/// from the defect kind, the canonical slot and attachment ids and the affected
/// vertex, island, edge or triangle indices, never from a time or an array
/// position that could shift. `time_s` is the evaluated sample time.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PoseDefect {
    /// Two bind-coincident vertices of one attachment separated in the pose.
    Gap {
        id: String,
        time_s: f64,
        slot: SlotId,
        attachment: AttachmentId,
        first_vertex: u32,
        second_vertex: u32,
        rest_distance_units: f64,
        posed_distance_units: f64,
        threshold_units: f64,
    },
    /// Two triangle islands of one attachment drifted apart relative to bind.
    DetachedPart {
        id: String,
        time_s: f64,
        slot: SlotId,
        attachment: AttachmentId,
        first_island: u32,
        second_island: u32,
        rest_separation_units: f64,
        posed_separation_units: f64,
        growth_units: f64,
        threshold_units: f64,
    },
    /// Two posed triangles overlap with a positive area above the limit.
    Clipping {
        id: String,
        time_s: f64,
        first: MeshIntersectingTriangle,
        second: MeshIntersectingTriangle,
        region: Vec<Vec2>,
        overlap_area_units2: f64,
        threshold_units2: f64,
    },
    /// A posed triangle winds against the slot's expected winding.
    InvertedTriangle {
        id: String,
        time_s: f64,
        slot: SlotId,
        attachment: AttachmentId,
        triangle: u32,
        signed_area_units2: f64,
        rest_signed_area_units2: f64,
    },
    /// An edge with a hard weight split that also tears under the pose.
    UnstableWeights {
        id: String,
        time_s: f64,
        slot: SlotId,
        attachment: AttachmentId,
        first_vertex: u32,
        second_vertex: u32,
        weight_gradient: f64,
        stretch_ratio: f64,
        max_weight_gradient: f64,
        max_stretch_ratio: f64,
    },
}

impl PoseDefect {
    /// Stable identity shared by every evaluation of the same document.
    #[must_use]
    pub fn id(&self) -> &str {
        match self {
            Self::Gap { id, .. }
            | Self::DetachedPart { id, .. }
            | Self::Clipping { id, .. }
            | Self::InvertedTriangle { id, .. }
            | Self::UnstableWeights { id, .. } => id,
        }
    }

    /// Defect kind of this finding.
    #[must_use]
    pub fn kind(&self) -> PoseDefectKind {
        match self {
            Self::Gap { .. } => PoseDefectKind::Gap,
            Self::DetachedPart { .. } => PoseDefectKind::DetachedPart,
            Self::Clipping { .. } => PoseDefectKind::Clipping,
            Self::InvertedTriangle { .. } => PoseDefectKind::InvertedTriangle,
            Self::UnstableWeights { .. } => PoseDefectKind::UnstableWeights,
        }
    }

    /// Sample time in seconds this finding was evaluated at.
    #[must_use]
    pub fn time_s(&self) -> f64 {
        match self {
            Self::Gap { time_s, .. }
            | Self::DetachedPart { time_s, .. }
            | Self::Clipping { time_s, .. }
            | Self::InvertedTriangle { time_s, .. }
            | Self::UnstableWeights { time_s, .. } => *time_s,
        }
    }
}

impl fmt::Display for PoseDefect {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{} at {:.3}s", self.id(), self.time_s())
    }
}

/// Complete per-kind counts of one pose evaluation.
///
/// Counts cover every detected defect even when the finding list was shortened
/// by [`MAX_POSE_DIAGNOSTIC_FINDINGS`].
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PoseDefectCounts {
    pub gap: u64,
    pub detached_part: u64,
    pub clipping: u64,
    pub inverted_triangle: u64,
    pub unstable_weights: u64,
}

impl PoseDefectCounts {
    /// Total defects across every kind.
    #[must_use]
    pub fn total(&self) -> u64 {
        self.gap
            + self.detached_part
            + self.clipping
            + self.inverted_triangle
            + self.unstable_weights
    }

    /// `true` when no defect of any kind was detected.
    #[must_use]
    pub fn is_healthy(&self) -> bool {
        self.total() == 0
    }

    fn add(&mut self, kind: PoseDefectKind, count: u64) {
        match kind {
            PoseDefectKind::Gap => self.gap += count,
            PoseDefectKind::DetachedPart => self.detached_part += count,
            PoseDefectKind::Clipping => self.clipping += count,
            PoseDefectKind::InvertedTriangle => self.inverted_triangle += count,
            PoseDefectKind::UnstableWeights => self.unstable_weights += count,
        }
    }
}

/// Bounded defect report for exactly one evaluated pose.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PoseSampleDiagnostics {
    /// Evaluated time in seconds.
    pub time_s: f64,
    /// Complete per-kind counts.
    pub counts: PoseDefectCounts,
    /// Deterministically ordered findings, bounded by
    /// [`MAX_POSE_DIAGNOSTIC_FINDINGS`].
    pub findings: Vec<PoseDefect>,
    /// `true` when more defects were detected than the list carries.
    pub truncated: bool,
}

impl PoseSampleDiagnostics {
    /// `true` when no defect of any kind was detected in this pose.
    #[must_use]
    pub fn healthy(&self) -> bool {
        self.counts.is_healthy()
    }
}

/// Bounded defect report over a uniform clip grid.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PoseDiagnosticReport {
    pub clip: ClipId,
    pub pose: Option<PoseId>,
    pub skin: SkinId,
    pub looping: bool,
    pub duration_s: f64,
    pub sample_count: u32,
    /// Distance between consecutive grid samples in seconds; `0.0` for a
    /// single-sample request.
    pub sample_dt_s: f64,
    pub samples_evaluated: u32,
    /// `true` when clipping detection ran.
    pub clipping: bool,
    /// Complete per-kind counts over every evaluated sample.
    pub counts: PoseDefectCounts,
    /// Findings ordered by `(time_s, kind order, geometry order)` and bounded
    /// by [`MAX_POSE_DIAGNOSTIC_FINDINGS`].
    pub findings: Vec<PoseDefect>,
    /// `true` when more defects were detected than the list carries.
    pub truncated: bool,
    /// Convenience flag: every check ran and found nothing.
    pub healthy: bool,
}

/// Options of one pose evaluation.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PoseDiagnosticOptions {
    #[serde(default)]
    pub thresholds: PoseDiagnosticThresholds,
    #[serde(default)]
    pub intersections: MeshSelfIntersectionOptions,
    /// Run the clipping check. Defaults to `true`.
    #[serde(default = "default_true")]
    pub clipping: bool,
}

impl Default for PoseDiagnosticOptions {
    fn default() -> Self {
        Self {
            thresholds: PoseDiagnosticThresholds::default(),
            intersections: MeshSelfIntersectionOptions::default(),
            clipping: true,
        }
    }
}

/// One clip request for the shared pose diagnostics.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PoseDiagnosticRequest {
    /// Clip whose timeline is sampled.
    pub clip: ClipId,
    /// Optional named pose applied before the clip overlay.
    pub pose: Option<PoseId>,
    /// Active skin used to resolve mesh attachments.
    pub skin: SkinId,
    /// Uniform sample count across the clip range, in
    /// `MIN_POSE_DIAGNOSTIC_SAMPLES..=MAX_POSE_DIAGNOSTIC_SAMPLES`.
    pub sample_count: u32,
    #[serde(default)]
    pub thresholds: PoseDiagnosticThresholds,
    #[serde(default)]
    pub intersections: MeshSelfIntersectionOptions,
    #[serde(default = "default_true")]
    pub clipping: bool,
}

impl PoseDiagnosticRequest {
    /// Options composed from the request's threshold, intersection and
    /// clipping flags.
    #[must_use]
    pub fn options(&self) -> PoseDiagnosticOptions {
        PoseDiagnosticOptions {
            thresholds: self.thresholds.clone(),
            intersections: self.intersections.clone(),
            clipping: self.clipping,
        }
    }
}

/// Explicit pose diagnostics failure.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PoseDiagnosticError {
    UnknownClip {
        clip: ClipId,
    },
    UnknownSkin {
        skin: SkinId,
    },
    UnknownPose {
        pose: PoseId,
    },
    InvalidDuration {
        clip: ClipId,
        duration_s: f64,
    },
    InvalidSampleCount {
        sample_count: u32,
        min_samples: u32,
        max_samples: u32,
    },
    /// A threshold field was negative or non-finite.
    InvalidThreshold {
        field: String,
        reason: String,
    },
    Binding {
        error: MeshBindingError,
    },
    Sampling {
        error: SampleError,
    },
}

impl fmt::Display for PoseDiagnosticError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnknownClip { clip } => write!(f, "unknown clip {clip:?}"),
            Self::UnknownSkin { skin } => write!(f, "unknown skin {skin:?}"),
            Self::UnknownPose { pose } => write!(f, "unknown pose {pose:?}"),
            Self::InvalidDuration { clip, duration_s } => {
                write!(f, "clip {clip:?} has invalid duration {duration_s}")
            }
            Self::InvalidSampleCount {
                sample_count,
                min_samples,
                max_samples,
            } => write!(
                f,
                "sample_count {sample_count} outside {min_samples}..={max_samples}"
            ),
            Self::InvalidThreshold { field, reason } => {
                write!(f, "threshold {field} is invalid: {reason}")
            }
            Self::Binding { error } => write!(f, "mesh binding failed: {error}"),
            Self::Sampling { error } => write!(f, "sampling failed: {error}"),
        }
    }
}

impl std::error::Error for PoseDiagnosticError {}

fn map_sample_error(error: SampleError) -> PoseDiagnosticError {
    match error {
        SampleError::UnknownClip { clip } => PoseDiagnosticError::UnknownClip { clip },
        SampleError::UnknownSkin { skin } => PoseDiagnosticError::UnknownSkin { skin },
        SampleError::UnknownPose { pose } => PoseDiagnosticError::UnknownPose { pose },
        other => PoseDiagnosticError::Sampling { error: other },
    }
}

/// One mesh draw prepared for the per-kind checks.
struct PlannedDraw<'a> {
    slot: SlotId,
    /// Canonical source attachment, so linked meshes report the geometry owner.
    attachment: AttachmentId,
    vertices: &'a [Vec2],
    /// Flattened triangle indices of the drawable.
    indices: &'a [u32],
    influences: &'a [MeshBoneInfluence],
    /// Bind-pose document-space positions, parallel to `vertices`.
    rest: Vec<Vec2>,
    /// Posed document-space positions, parallel to `vertices`.
    posed: &'a [Vec2],
}

fn plan_draws<'a>(
    document: &'a AnimDocument,
    sample: &'a Sample,
    draws: &'a [crate::MeshDraw],
) -> Result<Vec<PlannedDraw<'a>>, PoseDiagnosticError> {
    let mut planned = Vec::with_capacity(draws.len());
    for draw in draws {
        let slot = sample
            .slots
            .iter()
            .find(|slot| slot.id == draw.slot)
            .ok_or_else(|| PoseDiagnosticError::Binding {
                error: MeshBindingError::UnknownSlot {
                    slot: draw.slot.clone(),
                },
            })?;
        let kind = slot
            .kind
            .as_ref()
            .ok_or_else(|| PoseDiagnosticError::Binding {
                error: MeshBindingError::MissingAttachment {
                    slot: draw.slot.clone(),
                },
            })?;
        let geometry: MeshGeometry<'a> =
            resolve_mesh_geometry(document, &draw.slot, &draw.attachment, kind)
                .map_err(|error| PoseDiagnosticError::Binding { error })?;
        let pivot = slot.pivot.ok_or_else(|| PoseDiagnosticError::Binding {
            error: MeshBindingError::MissingAttachment {
                slot: draw.slot.clone(),
            },
        })?;
        let slot_rest = node_rest_world(document, slot.bone.as_str()).ok_or_else(|| {
            PoseDiagnosticError::Binding {
                error: MeshBindingError::MissingBone {
                    node: slot.bone.clone(),
                },
            }
        })?;
        let attachment_rest = slot_rest.mul(Affine2::from_pivot(pivot));
        let rest = geometry
            .vertices
            .iter()
            .map(|vertex| attachment_rest.transform_point(*vertex))
            .collect();
        planned.push(PlannedDraw {
            slot: draw.slot.clone(),
            attachment: geometry.source.clone(),
            vertices: geometry.vertices,
            indices: &draw.indices,
            influences: geometry.bone_influences,
            rest,
            posed: &draw.positions,
        });
    }
    Ok(planned)
}

fn distance(left: Vec2, right: Vec2) -> f64 {
    let dx = left.x - right.x;
    let dy = left.y - right.y;
    (dx * dx + dy * dy).sqrt()
}

fn finite_point(point: Vec2) -> bool {
    point.is_finite()
}

/// Bound vertices to the shared index range of the rest and posed arrays.
fn common_vertex_count(draw: &PlannedDraw<'_>) -> usize {
    draw.vertices.len().min(draw.posed.len())
}

/// Collect seam gaps of one drawable.
///
/// Vertices are ordered by bind `x` so only bind-coincident candidates are
/// compared; the output is re-sorted by vertex indices for deterministic ids.
fn collect_gaps(
    draw: &PlannedDraw<'_>,
    thresholds: &PoseDiagnosticThresholds,
    time_s: f64,
    out: &mut Vec<(PoseDefectKind, PoseDefect)>,
) {
    let count = common_vertex_count(draw);
    if count < 2 {
        return;
    }
    let mut order: Vec<u32> = (0..u32::try_from(count).unwrap_or(u32::MAX)).collect();
    order.retain(|index| {
        let index = *index as usize;
        finite_point(draw.rest[index]) && finite_point(draw.posed[index])
    });
    order.sort_by(|left, right| {
        draw.rest[*left as usize]
            .x
            .total_cmp(&draw.rest[*right as usize].x)
            .then_with(|| left.cmp(right))
    });
    let mut pairs: Vec<(u32, u32)> = Vec::new();
    for (position, &first) in order.iter().enumerate() {
        let first_rest = draw.rest[first as usize];
        for &second in &order[(position + 1)..] {
            let second_rest = draw.rest[second as usize];
            if second_rest.x - first_rest.x > POSE_SEAM_EPSILON {
                break;
            }
            if distance(first_rest, second_rest) > POSE_SEAM_EPSILON {
                continue;
            }
            pairs.push((first.min(second), first.max(second)));
        }
    }
    pairs.sort_unstable();
    pairs.dedup();
    for (first, second) in pairs {
        let posed = distance(draw.posed[first as usize], draw.posed[second as usize]);
        if !posed.is_finite() || posed <= thresholds.max_gap_units {
            continue;
        }
        let rest = distance(draw.rest[first as usize], draw.rest[second as usize]);
        out.push((
            PoseDefectKind::Gap,
            PoseDefect::Gap {
                id: format!(
                    "gap:{}:{}:{first}-{second}",
                    draw.slot.as_str(),
                    draw.attachment.as_str()
                ),
                time_s,
                slot: draw.slot.clone(),
                attachment: draw.attachment.clone(),
                first_vertex: first,
                second_vertex: second,
                rest_distance_units: rest,
                posed_distance_units: posed,
                threshold_units: thresholds.max_gap_units,
            },
        ));
    }
}

/// Union-find over vertices joined by triangles.
struct Islands {
    parent: Vec<usize>,
}

impl Islands {
    fn new(count: usize) -> Self {
        Self {
            parent: (0..count).collect(),
        }
    }

    fn find(&mut self, index: usize) -> usize {
        let mut root = index;
        while self.parent[root] != root {
            root = self.parent[root];
        }
        let mut current = index;
        while self.parent[current] != root {
            let next = self.parent[current];
            self.parent[current] = root;
            current = next;
        }
        root
    }

    fn union(&mut self, left: usize, right: usize) {
        let left_root = self.find(left);
        let right_root = self.find(right);
        if left_root != right_root {
            // Attach the taller index to the lower one so the root is the
            // smallest vertex index and island numbering is stable.
            let (low, high) = if left_root < right_root {
                (left_root, right_root)
            } else {
                (right_root, left_root)
            };
            self.parent[high] = low;
        }
    }
}

/// Collect detached islands of one drawable.
fn collect_detached(
    draw: &PlannedDraw<'_>,
    thresholds: &PoseDiagnosticThresholds,
    time_s: f64,
    out: &mut Vec<(PoseDefectKind, PoseDefect)>,
) {
    let count = common_vertex_count(draw);
    if count == 0 {
        return;
    }
    let mut islands = Islands::new(count);
    for triple in draw.indices.chunks_exact(3) {
        let (Ok(a), Ok(b), Ok(c)) = (
            usize::try_from(triple[0]),
            usize::try_from(triple[1]),
            usize::try_from(triple[2]),
        ) else {
            continue;
        };
        if a >= count || b >= count || c >= count {
            continue;
        }
        islands.union(a, b);
        islands.union(b, c);
    }
    // Only vertices referenced by a triangle belong to an island.
    let mut referenced = vec![false; count];
    for triple in draw.indices.chunks_exact(3) {
        for entry in triple {
            if let Ok(index) = usize::try_from(*entry) {
                if index < count {
                    referenced[index] = true;
                }
            }
        }
    }
    let mut groups: Vec<(usize, Vec<usize>)> = Vec::new();
    for index in 0..count {
        if !referenced[index] {
            continue;
        }
        let root = islands.find(index);
        match groups.iter_mut().find(|(key, _)| *key == root) {
            Some((_, members)) => members.push(index),
            None => groups.push((root, vec![index])),
        }
    }
    groups.sort_by_key(|(root, _)| *root);
    if groups.len() < 2 {
        return;
    }
    let centroids: Vec<(Vec2, Vec2)> = groups
        .iter()
        .map(|(_, members)| {
            let mut rest_sum = Vec2::ZERO;
            let mut posed_sum = Vec2::ZERO;
            let mut valid = true;
            for &index in members {
                if !finite_point(draw.rest[index]) || !finite_point(draw.posed[index]) {
                    valid = false;
                    break;
                }
                rest_sum.x += draw.rest[index].x;
                rest_sum.y += draw.rest[index].y;
                posed_sum.x += draw.posed[index].x;
                posed_sum.y += draw.posed[index].y;
            }
            let divisor = members.len() as f64;
            if valid {
                (
                    Vec2::new(rest_sum.x / divisor, rest_sum.y / divisor),
                    Vec2::new(posed_sum.x / divisor, posed_sum.y / divisor),
                )
            } else {
                (Vec2::new(f64::NAN, f64::NAN), Vec2::new(f64::NAN, f64::NAN))
            }
        })
        .collect();
    let mut findings: Vec<(u32, u32, f64, f64, f64)> = Vec::new();
    for first in 0..groups.len() {
        for second in (first + 1)..groups.len() {
            let (first_rest, first_posed) = centroids[first];
            let (second_rest, second_posed) = centroids[second];
            if !first_rest.is_finite()
                || !second_rest.is_finite()
                || !first_posed.is_finite()
                || !second_posed.is_finite()
            {
                continue;
            }
            let rest_separation = distance(first_rest, second_rest);
            let posed_separation = distance(first_posed, second_posed);
            let growth = posed_separation - rest_separation;
            if !growth.is_finite() || growth <= thresholds.max_detachment_growth_units {
                continue;
            }
            findings.push((
                u32::try_from(first).unwrap_or(u32::MAX),
                u32::try_from(second).unwrap_or(u32::MAX),
                rest_separation,
                posed_separation,
                growth,
            ));
        }
    }
    findings.sort_by(|left, right| (left.0, left.1).cmp(&(right.0, right.1)));
    for (first, second, rest_separation, posed_separation, growth) in findings {
        out.push((
            PoseDefectKind::DetachedPart,
            PoseDefect::DetachedPart {
                id: format!(
                    "detached:{}:{}:{first}-{second}",
                    draw.slot.as_str(),
                    draw.attachment.as_str()
                ),
                time_s,
                slot: draw.slot.clone(),
                attachment: draw.attachment.clone(),
                first_island: first,
                second_island: second,
                rest_separation_units: rest_separation,
                posed_separation_units: posed_separation,
                growth_units: growth,
                threshold_units: thresholds.max_detachment_growth_units,
            },
        ));
    }
}

/// Weight of `vertex` in one influence row, treating an absent entry as zero.
fn weight_at(influence: &MeshBoneInfluence, vertex: usize) -> f64 {
    influence.weights.get(vertex).copied().unwrap_or(0.0)
}

/// Collect torn edges with a hard weight split.
fn collect_unstable_weights(
    draw: &PlannedDraw<'_>,
    thresholds: &PoseDiagnosticThresholds,
    time_s: f64,
    out: &mut Vec<(PoseDefectKind, PoseDefect)>,
) {
    let count = common_vertex_count(draw);
    if count < 2 || draw.influences.is_empty() {
        return;
    }
    let mut edges: Vec<(u32, u32)> = Vec::new();
    for triple in draw.indices.chunks_exact(3) {
        for edge in 0..3 {
            let left = triple[edge];
            let right = triple[(edge + 1) % 3];
            let (Ok(left), Ok(right)) = (usize::try_from(left), usize::try_from(right)) else {
                continue;
            };
            if left >= count || right >= count {
                continue;
            }
            let pair = if left < right {
                (
                    u32::try_from(left).unwrap_or(u32::MAX),
                    u32::try_from(right).unwrap_or(u32::MAX),
                )
            } else {
                (
                    u32::try_from(right).unwrap_or(u32::MAX),
                    u32::try_from(left).unwrap_or(u32::MAX),
                )
            };
            edges.push(pair);
        }
    }
    edges.sort_unstable();
    edges.dedup();
    let mut findings: Vec<(u32, u32, f64, f64)> = Vec::new();
    for (first, second) in edges {
        let (first_index, second_index) = (first as usize, second as usize);
        if !finite_point(draw.rest[first_index])
            || !finite_point(draw.rest[second_index])
            || !finite_point(draw.posed[first_index])
            || !finite_point(draw.posed[second_index])
        {
            continue;
        }
        let mut gradient = 0.0f64;
        let mut finite = true;
        for influence in draw.influences {
            let left = weight_at(influence, first_index);
            let right = weight_at(influence, second_index);
            if !left.is_finite() || !right.is_finite() {
                finite = false;
                break;
            }
            gradient += (left - right).abs();
        }
        if !finite || gradient <= thresholds.max_weight_gradient {
            continue;
        }
        let rest_length = distance(draw.rest[first_index], draw.rest[second_index]);
        if rest_length <= POSE_SEAM_EPSILON {
            continue;
        }
        let posed_length = distance(draw.posed[first_index], draw.posed[second_index]);
        let stretch = posed_length / rest_length;
        if !stretch.is_finite() || stretch <= thresholds.max_stretch_ratio {
            continue;
        }
        findings.push((first, second, gradient, stretch));
    }
    findings.sort_by(|left, right| (left.0, left.1).cmp(&(right.0, right.1)));
    for (first, second, gradient, stretch) in findings {
        out.push((
            PoseDefectKind::UnstableWeights,
            PoseDefect::UnstableWeights {
                id: format!(
                    "weights:{}:{}:{first}-{second}",
                    draw.slot.as_str(),
                    draw.attachment.as_str()
                ),
                time_s,
                slot: draw.slot.clone(),
                attachment: draw.attachment.clone(),
                first_vertex: first,
                second_vertex: second,
                weight_gradient: gradient,
                stretch_ratio: stretch,
                max_weight_gradient: thresholds.max_weight_gradient,
                max_stretch_ratio: thresholds.max_stretch_ratio,
            },
        ));
    }
}

/// Keep findings in kind order, then geometry order, and bound the list.
fn bound(
    mut ordered: Vec<(PoseDefectKind, PoseDefect)>,
    counts: &mut PoseDefectCounts,
) -> (Vec<PoseDefect>, bool) {
    ordered.sort_by_key(|(kind, _)| *kind);
    for (kind, _) in &ordered {
        counts.add(*kind, 1);
    }
    let truncated = ordered.len() > MAX_POSE_DIAGNOSTIC_FINDINGS;
    ordered.truncate(MAX_POSE_DIAGNOSTIC_FINDINGS);
    (
        ordered.into_iter().map(|(_, defect)| defect).collect(),
        truncated,
    )
}

/// Evaluate every configured defect check for one already sampled pose.
///
/// `deform` follows [`crate::skin_mesh_slot_with_deform`]: `None` resolves the
/// sample's own clip and time deformation, while `Some(list)` uses already
/// blended offsets from a composed mix or crossfade sample. No sampling and no
/// mutation happens here, so the editor can call this for the pose on screen
/// and the MCP server can call it inside its own grid loop.
///
/// The findings are ordered by kind (`gap`, `detached_part`, `clipping`,
/// `inverted_triangle`, `unstable_weights`) and then by geometry order, and are
/// bounded by [`MAX_POSE_DIAGNOSTIC_FINDINGS`]; `counts` stays complete.
///
/// # Errors
///
/// Returns [`PoseDiagnosticError::Binding`] when a visible mesh slot cannot be
/// resolved and [`PoseDiagnosticError::InvalidThreshold`] for an invalid limit.
pub fn evaluate_pose_defects_at(
    document: &AnimDocument,
    sample: &Sample,
    deform: Option<&[MeshDeformOverride]>,
    options: &PoseDiagnosticOptions,
) -> Result<PoseSampleDiagnostics, PoseDiagnosticError> {
    validate_thresholds(&options.thresholds)?;
    let time_s = sample.time_s;
    let mut counts = PoseDefectCounts::default();

    // Binding is resolved once, before any detector runs, so an unresolvable
    // slot is an error rather than a silently skipped mesh.
    let draws = crate::mesh_drawables_with_deform(document, sample, deform)
        .map_err(|error| PoseDiagnosticError::Binding { error })?;
    let planned = plan_draws(document, sample, &draws)?;

    let mut ordered: Vec<(PoseDefectKind, PoseDefect)> = Vec::new();
    for draw in &planned {
        collect_gaps(draw, &options.thresholds, time_s, &mut ordered);
    }
    for draw in &planned {
        collect_detached(draw, &options.thresholds, time_s, &mut ordered);
    }
    if options.clipping {
        let intersections =
            mesh_self_intersections(document, sample, deform, &options.intersections)
                .map_err(|error| PoseDiagnosticError::Binding { error })?;
        for intersection in intersections {
            if intersection.overlap_area_units2 < options.thresholds.min_overlap_area_units2 {
                continue;
            }
            ordered.push((
                PoseDefectKind::Clipping,
                PoseDefect::Clipping {
                    id: format!(
                        "clipping:{}:{}:{}:{}:{}:{}",
                        intersection.first.slot.as_str(),
                        intersection.first.attachment.as_str(),
                        intersection.first.triangle,
                        intersection.second.slot.as_str(),
                        intersection.second.attachment.as_str(),
                        intersection.second.triangle
                    ),
                    time_s,
                    first: intersection.first,
                    second: intersection.second,
                    region: intersection.region,
                    overlap_area_units2: intersection.overlap_area_units2,
                    threshold_units2: options.thresholds.min_overlap_area_units2,
                },
            ));
        }
    }

    let triangles = evaluate_mesh_triangles(document, sample, deform)
        .map_err(|error| PoseDiagnosticError::Binding { error })?;
    for geometry in triangles {
        if geometry.orientation_sign == 0.0 {
            continue;
        }
        if geometry.signed_area_units2 * geometry.orientation_sign >= -POSE_SEAM_EPSILON {
            continue;
        }
        ordered.push((
            PoseDefectKind::InvertedTriangle,
            PoseDefect::InvertedTriangle {
                id: format!(
                    "inverted:{}:{}:{}",
                    geometry.slot.as_str(),
                    geometry.attachment.as_str(),
                    geometry.triangle
                ),
                time_s,
                slot: geometry.slot,
                attachment: geometry.attachment,
                triangle: geometry.triangle,
                signed_area_units2: geometry.signed_area_units2,
                rest_signed_area_units2: geometry.rest_signed_area_units2,
            },
        ));
    }

    for draw in &planned {
        collect_unstable_weights(draw, &options.thresholds, time_s, &mut ordered);
    }

    let (findings, truncated) = bound(ordered, &mut counts);
    Ok(PoseSampleDiagnostics {
        time_s,
        counts,
        findings,
        truncated,
    })
}

/// Uniform sample times of a clip, matching the motion and mesh diagnostics
/// grid: both ends included for a non-looping clip and `sample_count` phases
/// over `[0, duration_s)` for a looping clip.
fn grid_times(duration_s: f64, looping: bool, sample_count: u32) -> Vec<f64> {
    if looping {
        let step = duration_s / f64::from(sample_count);
        (0..sample_count)
            .map(|index| f64::from(index) * step)
            .collect()
    } else if sample_count == 1 {
        vec![0.0]
    } else {
        let dt = duration_s / f64::from(sample_count - 1);
        (0..sample_count)
            .map(|index| {
                if index + 1 == sample_count {
                    duration_s
                } else {
                    f64::from(index) * dt
                }
            })
            .collect()
    }
}

/// Compute bounded pose defect diagnostics over a uniform clip grid.
///
/// Each grid pose is evaluated once through [`evaluate_pose_defects_at`], so
/// the editor, the MCP report and this function share exactly one geometry
/// path. Findings are appended by `(sample time, kind order, geometry order)`
/// and stop at [`MAX_POSE_DIAGNOSTIC_FINDINGS`]; `counts` always covers every
/// evaluated sample and `truncated` marks a shortened list. A report whose
/// counts are all zero is `healthy`.
///
/// # Errors
///
/// Returns [`PoseDiagnosticError`] for an unknown clip, skin or pose, an
/// invalid duration, an out-of-range sample count, an invalid threshold or an
/// unresolvable mesh slot.
pub fn diagnose_pose_defects(
    document: &AnimDocument,
    request: &PoseDiagnosticRequest,
) -> Result<PoseDiagnosticReport, PoseDiagnosticError> {
    let clip = document
        .clips
        .iter()
        .find(|clip| clip.id == request.clip)
        .ok_or_else(|| PoseDiagnosticError::UnknownClip {
            clip: request.clip.clone(),
        })?;
    let looping = clip.looping;
    let duration_s = clip.duration_s;
    if !duration_s.is_finite() || duration_s <= 0.0 {
        return Err(PoseDiagnosticError::InvalidDuration {
            clip: request.clip.clone(),
            duration_s,
        });
    }
    if !(MIN_POSE_DIAGNOSTIC_SAMPLES..=MAX_POSE_DIAGNOSTIC_SAMPLES).contains(&request.sample_count)
    {
        return Err(PoseDiagnosticError::InvalidSampleCount {
            sample_count: request.sample_count,
            min_samples: MIN_POSE_DIAGNOSTIC_SAMPLES,
            max_samples: MAX_POSE_DIAGNOSTIC_SAMPLES,
        });
    }
    if !document.skins.iter().any(|skin| skin.id == request.skin) {
        return Err(PoseDiagnosticError::UnknownSkin {
            skin: request.skin.clone(),
        });
    }
    if let Some(pose) = &request.pose {
        if !document.poses.iter().any(|item| &item.id == pose) {
            return Err(PoseDiagnosticError::UnknownPose { pose: pose.clone() });
        }
    }
    let options = request.options();
    validate_thresholds(&options.thresholds)?;

    let times = grid_times(duration_s, looping, request.sample_count);
    let sample_dt_s = if times.len() > 1 {
        if looping {
            duration_s / f64::from(request.sample_count)
        } else {
            duration_s / f64::from(request.sample_count - 1)
        }
    } else {
        0.0
    };
    let mut counts = PoseDefectCounts::default();
    let mut findings: Vec<PoseDefect> = Vec::new();
    let mut truncated = false;
    for &time_s in &times {
        let evaluated = sample(
            document,
            &SampleRequest {
                clip: Some(request.clip.clone()),
                pose: request.pose.clone(),
                skin: request.skin.clone(),
                time_s,
            },
        )
        .map_err(map_sample_error)?;
        let pose_report = evaluate_pose_defects_at(document, &evaluated, None, &options)?;
        counts.gap += pose_report.counts.gap;
        counts.detached_part += pose_report.counts.detached_part;
        counts.clipping += pose_report.counts.clipping;
        counts.inverted_triangle += pose_report.counts.inverted_triangle;
        counts.unstable_weights += pose_report.counts.unstable_weights;
        truncated |= pose_report.truncated;
        for finding in pose_report.findings {
            if findings.len() < MAX_POSE_DIAGNOSTIC_FINDINGS {
                findings.push(finding);
            } else {
                truncated = true;
            }
        }
    }

    Ok(PoseDiagnosticReport {
        clip: request.clip.clone(),
        pose: request.pose.clone(),
        skin: request.skin.clone(),
        looping,
        duration_s,
        sample_count: request.sample_count,
        sample_dt_s,
        samples_evaluated: request.sample_count,
        clipping: options.clipping,
        counts,
        findings,
        truncated,
        healthy: counts.is_healthy(),
    })
}

fn validate_thresholds(thresholds: &PoseDiagnosticThresholds) -> Result<(), PoseDiagnosticError> {
    let fields = [
        ("max_gap_units", thresholds.max_gap_units),
        (
            "max_detachment_growth_units",
            thresholds.max_detachment_growth_units,
        ),
        (
            "min_overlap_area_units2",
            thresholds.min_overlap_area_units2,
        ),
        ("max_stretch_ratio", thresholds.max_stretch_ratio),
        ("max_weight_gradient", thresholds.max_weight_gradient),
    ];
    for (field, value) in fields {
        if !value.is_finite() || value < 0.0 {
            return Err(PoseDiagnosticError::InvalidThreshold {
                field: field.to_owned(),
                reason: "must be finite and non-negative".to_owned(),
            });
        }
    }
    Ok(())
}
