//! Read-only triangle defect diagnostics for evaluated mesh draws.
//!
//! The API evaluates the visible mesh draws of one clip on a uniform time grid
//! through the shared sampler and the existing rest-pose skinning helpers
//! ([`crate::mesh_drawables_with_deform`]), so clip deformation, weighted
//! skinning and rigid attachment transforms are the ones a renderer sees. For
//! every evaluated triangle it compares the signed area in document space with
//! the area predicted by the bind pose and the sampled skin map, and reports
//! collapsed and inverted triangles with bounded, deterministic findings.
//!
//! Orientation is decided from the transforms, never from the evaluated areas:
//! the authored triangle list is counter-clockwise with positive local area, so
//! the sampled skin map's summed determinant gives the slot's expected winding
//! sign. A slot whose skin map is mirrored as a whole (negative scale on a bone
//! or on an ancestor) therefore reports `mirrored` instead of flagging every
//! triangle, while a triangle whose winding disagrees with that slot parity is
//! a local foldover.
//!
//! See `README.md` in this crate for the full contract.

use std::collections::HashMap;
use std::fmt;

use avengine_animator_schema::{
    AnimDocument, AttachmentId, AttachmentKind, ClipId, PoseId, SkinId, SlotId, Vec2,
};
use serde::{Deserialize, Serialize};

use crate::mesh::{
    MeshBindingError, MeshDeformOverride, node_rest_world, resolve_mesh_geometry, rest_worlds,
};
use crate::{Affine2, Sample, SampleError, SampleRequest, mesh_drawables_with_deform, sample};

/// Minimum uniform sample count: a single evaluation at time `0`.
pub const MIN_MESH_DIAGNOSTIC_SAMPLES: u32 = 1;
/// Maximum uniform sample count one request may evaluate.
pub const MAX_MESH_DIAGNOSTIC_SAMPLES: u32 = 512;
/// Maximum number of [`MeshTriangleIssue`] entries one report carries.
pub const MAX_MESH_DIAGNOSTIC_ISSUES: usize = 64;
/// Maximum number of evaluated triangles over all samples of one request.
pub const MAX_MESH_DIAGNOSTIC_TRIANGLE_EVALUATIONS: u64 = 4_000_000;
/// Default relative area limit below which a triangle counts as collapsed.
pub const DEFAULT_MESH_MIN_AREA_RATIO: f64 = 1e-3;

/// One triangle defect kind. JSON strings are `collapsed` and `inverted`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MeshTriangleIssueKind {
    /// The evaluated area collapsed towards zero relative to the prediction.
    Collapsed,
    /// The evaluated winding contradicts the slot's expected winding.
    Inverted,
}

fn default_min_area_ratio() -> f64 {
    DEFAULT_MESH_MIN_AREA_RATIO
}

/// Optional collapse limits for one diagnostics request.
///
/// A triangle is collapsed when its evaluated area magnitude falls below
/// `predicted_area * min_area_ratio`, where `predicted_area` is the bind-pose
/// rest area scaled by the sampled skin map's determinant. That prediction
/// carries any uniform or anisotropic scale of the rig, so ordinary scaling is
/// never reported; only a local loss of area (a degenerate deform, a collapsed
/// deformation, a winding that closes onto a line) is. When the prediction
/// itself degenerates (a singular skin map), the triangle counts as collapsed
/// only when its evaluated area is zero or at most `min_area_units2`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MeshTriangleThresholds {
    /// Relative collapse limit, finite and non-negative. Defaults to
    /// [`DEFAULT_MESH_MIN_AREA_RATIO`].
    #[serde(default = "default_min_area_ratio")]
    pub min_area_ratio: f64,
    /// Optional absolute collapse floor in document square rig units, finite
    /// and non-negative. Absent by default.
    #[serde(default)]
    pub min_area_units2: Option<f64>,
}

impl Default for MeshTriangleThresholds {
    fn default() -> Self {
        Self {
            min_area_ratio: DEFAULT_MESH_MIN_AREA_RATIO,
            min_area_units2: None,
        }
    }
}

/// Triangle diagnostics request for one clip.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MeshTriangleDiagnosticsRequest {
    /// Clip whose timeline is sampled.
    pub clip: ClipId,
    /// Optional named pose applied before the clip overlay.
    pub pose: Option<PoseId>,
    /// Active skin used to resolve mesh attachments.
    pub skin: SkinId,
    /// Uniform sample count across the clip range, in
    /// `MIN_MESH_DIAGNOSTIC_SAMPLES..=MAX_MESH_DIAGNOSTIC_SAMPLES`.
    pub sample_count: u32,
    /// Collapse limits. Omitted fields keep their documented defaults.
    #[serde(default)]
    pub thresholds: MeshTriangleThresholds,
}

/// One defect of one evaluated triangle.
///
/// `triangle` indexes the drawable's `indices` triples (three entries each), so
/// it matches the triangle order of the source mesh. `signed_area_units2` is
/// the evaluated document-space signed area; `predicted_area_units2` is
/// `|rest signed area| * |sampled skin determinant|` for the same triangle and
/// is `None` when that prediction degenerates. `area_ratio` is
/// `|signed_area_units2| / predicted_area_units2`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MeshTriangleIssue {
    pub kind: MeshTriangleIssueKind,
    pub slot: SlotId,
    pub attachment: AttachmentId,
    pub triangle: u32,
    pub time_s: f64,
    pub signed_area_units2: f64,
    pub predicted_area_units2: Option<f64>,
    pub area_ratio: Option<f64>,
}

/// Per-slot defect counts and orientation summary for one report.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MeshSlotTriangleDiagnostic {
    pub slot: SlotId,
    pub attachment: AttachmentId,
    /// Triangles the slot's drawable index buffer contains, independent of the
    /// number of samples.
    pub triangle_count: u32,
    /// `true` when the summed determinant of the sampled skin map is negative
    /// over every sample, i.e. the slot is mirrored as a whole and its
    /// triangles are expected to wind clockwise.
    pub mirrored: bool,
    /// Samples at which the summed determinant was zero or non-finite, so the
    /// expected winding was undefined and only collapse could be reported.
    pub orientation_undefined_samples: u32,
    pub collapsed_evaluations: u64,
    pub inverted_evaluations: u64,
    /// Smallest `area_ratio` observed for the slot, `None` when no triangle
    /// ever produced a finite prediction.
    pub min_area_ratio: Option<f64>,
}

/// Complete serializable triangle diagnostics report.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MeshTriangleDiagnosticsReport {
    pub clip: ClipId,
    pub looping: bool,
    pub duration_s: f64,
    pub sample_count: u32,
    /// Distance between consecutive grid samples in seconds; `0.0` for a
    /// single-sample request.
    pub sample_dt_s: f64,
    pub samples_evaluated: u32,
    /// Triangles evaluated over all samples, including skipped ones.
    pub triangle_evaluations: u64,
    /// Triangles skipped because their indices were out of range or their
    /// geometry was not finite.
    pub skipped_triangles: u64,
    pub collapsed_evaluations: u64,
    pub inverted_evaluations: u64,
    pub slots: Vec<MeshSlotTriangleDiagnostic>,
    /// Bounded, deterministically ordered findings.
    pub issues: Vec<MeshTriangleIssue>,
    /// `true` when more findings were detected than [`MAX_MESH_DIAGNOSTIC_ISSUES`];
    /// the counts above stay complete.
    pub truncated: bool,
}

/// Explicit triangle diagnostics request failure.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum MeshTriangleDiagnosticsError {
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
    /// The request would evaluate more triangles than one report may.
    TriangleBudgetExceeded {
        required_evaluations: u64,
        max_evaluations: u64,
    },
    Binding {
        error: MeshBindingError,
    },
    Sampling {
        error: SampleError,
    },
}

impl fmt::Display for MeshTriangleDiagnosticsError {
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
            Self::TriangleBudgetExceeded {
                required_evaluations,
                max_evaluations,
            } => write!(
                f,
                "request needs {required_evaluations} triangle evaluations, \
                 budget is {max_evaluations}"
            ),
            Self::Binding { error } => write!(f, "mesh binding failed: {error}"),
            Self::Sampling { error } => write!(f, "sampling failed: {error}"),
        }
    }
}

impl std::error::Error for MeshTriangleDiagnosticsError {}

fn map_sample_error(error: SampleError) -> MeshTriangleDiagnosticsError {
    match error {
        SampleError::UnknownClip { clip } => MeshTriangleDiagnosticsError::UnknownClip { clip },
        SampleError::UnknownSkin { skin } => MeshTriangleDiagnosticsError::UnknownSkin { skin },
        SampleError::UnknownPose { pose } => MeshTriangleDiagnosticsError::UnknownPose { pose },
        other => MeshTriangleDiagnosticsError::Sampling { error: other },
    }
}

/// One evaluated triangle in document space, with the numbers later area,
/// stretch and shear checks need.
///
/// `positions` are document-space rig-unit points (Y-up, already deformed and
/// skinned), parallel to `vertices`. `rest_signed_area_units2` comes from the
/// bind pose, `signed_area_units2` from the evaluated draw; both are half the
/// 2D cross product, so an authored counter-clockwise triangle has a positive
/// rest area. `orientation_sign` is the slot's expected winding at this sample:
/// `1.0` for counter-clockwise, `-1.0` when the slot is mirrored as a whole and
/// `0.0` when the sampled skin map is singular or non-finite.
///
/// `predicted_area_units2` is `|rest_signed_area_units2|` scaled by the
/// magnitude of the sampled skin map's determinant at the triangle's vertices,
/// and `area_ratio` is `|signed_area_units2| / predicted_area_units2`. Both are
/// `None` when the prediction degenerates.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MeshTriangleGeometry {
    pub slot: SlotId,
    pub attachment: AttachmentId,
    pub triangle: u32,
    pub vertices: [u32; 3],
    pub positions: [Vec2; 3],
    pub signed_area_units2: f64,
    pub rest_signed_area_units2: f64,
    pub predicted_area_units2: Option<f64>,
    pub area_ratio: Option<f64>,
    pub orientation_sign: f64,
}

/// Triangle count of one sampled drawable, following a linked mesh to the
/// canonical source whose triangle indices it borrows.
///
/// Non-mesh drawables contribute nothing, and a link that no longer resolves is
/// counted as zero here because the triangle walk reports it as a binding error.
fn drawable_triangle_count(document: &AnimDocument, drawable: &crate::Drawable) -> u64 {
    match &drawable.kind {
        AttachmentKind::Mesh { triangles, .. } => {
            u64::try_from(triangles.len()).unwrap_or(u64::MAX)
        }
        AttachmentKind::LinkedMesh { .. } => {
            resolve_mesh_geometry(document, &drawable.slot, &drawable.attachment_id, &drawable.kind)
                .map_or(0, |geometry| {
                    u64::try_from(geometry.triangles.len()).unwrap_or(u64::MAX)
                })
        }
        _ => 0,
    }
}

/// Evaluate every mesh triangle of one sample in document space.
///
/// This is the unbounded building block for diagnostics and for later stretch,
/// shear or area checks: it allocates one [`MeshTriangleGeometry`] per triangle
/// and performs no thresholding. [`diagnose_mesh_triangles`] is the bounded
/// reporting wrapper over the same evaluation. `deform` follows
/// [`crate::skin_mesh_slot_with_deform`]: `None` lets the sample's own clip and
/// time resolve sparse deformation, while `Some(list)` uses already blended
/// offsets from a composed mix or crossfade sample.
///
/// # Errors
///
/// Returns the underlying [`MeshBindingError`] when a visible mesh slot cannot
/// be resolved.
pub fn evaluate_mesh_triangles(
    document: &AnimDocument,
    sample: &Sample,
    deform: Option<&[MeshDeformOverride]>,
) -> Result<Vec<MeshTriangleGeometry>, MeshBindingError> {
    let mut out = Vec::new();
    let mut visit = |geometry: MeshTriangleGeometry| out.push(geometry);
    for_each_sample_triangle(document, sample, deform, &mut visit)?;
    Ok(out)
}

/// Walk the evaluated triangles of one sample in draw order.
///
/// Returns the number of skipped triangles (out-of-range indices, non-finite
/// points or areas) so callers can keep an honest total.
fn for_each_sample_triangle<F>(
    document: &AnimDocument,
    sample: &Sample,
    deform: Option<&[MeshDeformOverride]>,
    visit: &mut F,
) -> Result<u64, MeshBindingError>
where
    F: FnMut(MeshTriangleGeometry),
{
    let draws = mesh_drawables_with_deform(document, sample, deform)?;
    if draws.is_empty() {
        return Ok(0);
    }
    let rest_worlds = rest_worlds(document);
    let pose_worlds: HashMap<&str, Affine2> = sample
        .nodes
        .iter()
        .map(|node| (node.id.as_str(), node.world))
        .collect();
    let mut skipped = 0u64;
    for draw in &draws {
        let slot = sample
            .slots
            .iter()
            .find(|slot| slot.id == draw.slot)
            .ok_or_else(|| MeshBindingError::UnknownSlot {
                slot: draw.slot.clone(),
            })?;
        // Linked meshes borrow their source geometry, so the diagnostics key and
        // the triangle indices follow the canonical source attachment.
        let kind = slot
            .kind
            .as_ref()
            .ok_or_else(|| MeshBindingError::MissingAttachment {
                slot: draw.slot.clone(),
            })?;
        let geometry = resolve_mesh_geometry(document, &draw.slot, &draw.attachment, kind)?;
        let vertices = geometry.vertices;
        let bone_influences = geometry.bone_influences;
        let source = geometry.source;
        let pivot = slot
            .pivot
            .ok_or_else(|| MeshBindingError::MissingAttachment {
                slot: draw.slot.clone(),
            })?;
        let slot_rest = node_rest_world(document, slot.bone.as_str()).ok_or_else(|| {
            MeshBindingError::MissingBone {
                node: slot.bone.clone(),
            }
        })?;
        let attachment_rest = slot_rest.mul(Affine2::from_pivot(pivot));

        // Per-vertex determinant of the sampled skin map, following exactly the
        // influence rules `skin_mesh_slot_with_deform` uses, so a bind the
        // skinning pass skipped is skipped here too.
        let mut determinants: Vec<Option<f64>> = Vec::with_capacity(vertices.len());
        if bone_influences.is_empty() {
            let world =
                slot.attachment_world
                    .ok_or_else(|| MeshBindingError::MissingAttachment {
                        slot: draw.slot.clone(),
                    })?;
            let determinant = det2(linear_of(world));
            let entry = (determinant.is_finite()).then_some(determinant);
            determinants.resize(vertices.len(), entry);
        } else {
            for vertex_index in 0..vertices.len() {
                let mut linear = [0.0f64; 4];
                let mut total_weight = 0.0f64;
                for influence in bone_influences {
                    let Some(&weight) = influence.weights.get(vertex_index) else {
                        continue;
                    };
                    if !weight.is_finite() || weight <= 0.0 {
                        continue;
                    }
                    let Some(&bone_rest) = rest_worlds.get(influence.bone.as_str()) else {
                        continue;
                    };
                    let Some(inverse_rest) = bone_rest.try_inverse() else {
                        continue;
                    };
                    let Some(&bone_pose) = pose_worlds.get(influence.bone.as_str()) else {
                        continue;
                    };
                    let skin = bone_pose.mul(inverse_rest);
                    let mapped = linear_mul(skin, attachment_rest);
                    for (component, value) in linear.iter_mut().zip(mapped) {
                        *component += weight * value;
                    }
                    total_weight += weight;
                }
                let determinant = (total_weight > 0.0 && linear.iter().all(|v| v.is_finite()))
                    .then(|| det2(linear));
                determinants.push(determinant);
            }
        }

        let determinant_sum: f64 = determinants.iter().flatten().sum();
        let orientation_sign = if determinant_sum.is_finite() && determinant_sum != 0.0 {
            determinant_sum.signum()
        } else {
            0.0
        };

        let position_count = draw.positions.len();
        for (triangle_index, triple) in draw.indices.chunks_exact(3).enumerate() {
            let (Ok(ia), Ok(ib), Ok(ic)) = (
                usize::try_from(triple[0]),
                usize::try_from(triple[1]),
                usize::try_from(triple[2]),
            ) else {
                skipped += 1;
                continue;
            };
            if ia >= position_count
                || ib >= position_count
                || ic >= position_count
                || ia >= vertices.len()
                || ib >= vertices.len()
                || ic >= vertices.len()
            {
                skipped += 1;
                continue;
            }
            let positions = [draw.positions[ia], draw.positions[ib], draw.positions[ic]];
            if !positions.iter().all(|point| point.is_finite()) {
                skipped += 1;
                continue;
            }
            let signed_area = triangle_signed_area(positions[0], positions[1], positions[2]);
            let rest_points = [
                attachment_rest.transform_point(vertices[ia]),
                attachment_rest.transform_point(vertices[ib]),
                attachment_rest.transform_point(vertices[ic]),
            ];
            let rest_signed_area =
                triangle_signed_area(rest_points[0], rest_points[1], rest_points[2]);
            if !signed_area.is_finite() || !rest_signed_area.is_finite() {
                skipped += 1;
                continue;
            }
            // Exactly the three corners, never the index span between them:
            // a triangle may list noncontiguous indices, so a range would mix
            // in unrelated vertices and a descending order would not even be a
            // valid slice.
            let corners = [determinants[ia], determinants[ib], determinants[ic]];
            let predicted_area = predicted_area(rest_signed_area, &corners);
            let area_ratio = predicted_area.and_then(|predicted| {
                let ratio = signed_area.abs() / predicted;
                (ratio.is_finite()).then_some(ratio)
            });
            visit(MeshTriangleGeometry {
                slot: draw.slot.clone(),
                attachment: source.clone(),
                triangle: u32::try_from(triangle_index).unwrap_or(u32::MAX),
                vertices: [triple[0], triple[1], triple[2]],
                positions,
                signed_area_units2: signed_area,
                rest_signed_area_units2: rest_signed_area,
                predicted_area_units2: predicted_area,
                area_ratio,
                orientation_sign,
            });
        }
    }
    Ok(skipped)
}

/// Half the 2D cross product of `b - a` and `c - a`, the signed triangle area.
#[must_use]
pub fn triangle_signed_area(a: Vec2, b: Vec2, c: Vec2) -> f64 {
    0.5 * ((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x))
}

fn linear_of(matrix: Affine2) -> [f64; 4] {
    [matrix.m11, matrix.m12, matrix.m21, matrix.m22]
}

fn linear_mul(left: Affine2, right: Affine2) -> [f64; 4] {
    [
        left.m11 * right.m11 + left.m12 * right.m21,
        left.m11 * right.m12 + left.m12 * right.m22,
        left.m21 * right.m11 + left.m22 * right.m21,
        left.m21 * right.m12 + left.m22 * right.m22,
    ]
}

fn det2(linear: [f64; 4]) -> f64 {
    linear[0] * linear[3] - linear[1] * linear[2]
}

/// Predict one triangle's evaluated area magnitude from its rest area and the
/// determinants of the sampled skin map at exactly its three corner vertices.
fn predicted_area(rest_signed_area: f64, determinants: &[Option<f64>]) -> Option<f64> {
    let mut sum = 0.0f64;
    let mut count = 0u32;
    for determinant in determinants.iter().flatten() {
        sum += determinant.abs();
        count += 1;
    }
    if count == 0 {
        return None;
    }
    let predicted = rest_signed_area.abs() * (sum / f64::from(count));
    (predicted.is_finite() && predicted > 0.0).then_some(predicted)
}

/// One slot accumulator while a report is built.
struct SlotAccumulator {
    slot: SlotId,
    attachment: AttachmentId,
    triangle_count: u32,
    collapsed: u64,
    inverted: u64,
    orientation_sum: f64,
    orientation_undefined_samples: u32,
    min_area_ratio: Option<f64>,
}

/// Compute bounded, deterministic triangle diagnostics for one clip.
///
/// The clip timeline is sampled on a uniform grid: `sample_count` evenly spaced
/// times including both ends for a non-looping clip, and `sample_count` phases
/// over `[0, duration_s)` for a looping clip so no pose is evaluated twice.
/// Every visible mesh draw of every grid sample is evaluated once through the
/// shared sampler and skinning pass, and each triangle is classified:
///
/// * **collapsed** when its evaluated area magnitude is below the predicted
///   area times `min_area_ratio` (see [`MeshTriangleThresholds`]);
/// * **inverted** when it is not collapsed and its evaluated winding sign
///   contradicts the slot's `orientation_sign`, which is derived from the
///   sampled skin map's summed determinant rather than from the geometry, so a
///   globally mirrored slot is reported as `mirrored` and never as inverted,
///   while a single folded triangle in an otherwise intact mesh is.
///
/// Findings are appended in `(sample time, draw order, triangle index)` order
/// and stop at [`MAX_MESH_DIAGNOSTIC_ISSUES`]; the report's counts always cover
/// every evaluation, and `truncated` marks a shortened list. The input document
/// is never mutated.
///
/// # Errors
///
/// Returns [`MeshTriangleDiagnosticsError`] for an unknown clip, skin or pose,
/// an invalid duration, an out-of-range sample count, an invalid threshold, a
/// triangle budget overflow or an unresolvable mesh slot.
pub fn diagnose_mesh_triangles(
    document: &AnimDocument,
    request: &MeshTriangleDiagnosticsRequest,
) -> Result<MeshTriangleDiagnosticsReport, MeshTriangleDiagnosticsError> {
    let clip = document
        .clips
        .iter()
        .find(|clip| clip.id == request.clip)
        .ok_or_else(|| MeshTriangleDiagnosticsError::UnknownClip {
            clip: request.clip.clone(),
        })?;
    let looping = clip.looping;
    let duration_s = clip.duration_s;
    if !duration_s.is_finite() || duration_s <= 0.0 {
        return Err(MeshTriangleDiagnosticsError::InvalidDuration {
            clip: request.clip.clone(),
            duration_s,
        });
    }
    if !(MIN_MESH_DIAGNOSTIC_SAMPLES..=MAX_MESH_DIAGNOSTIC_SAMPLES).contains(&request.sample_count)
    {
        return Err(MeshTriangleDiagnosticsError::InvalidSampleCount {
            sample_count: request.sample_count,
            min_samples: MIN_MESH_DIAGNOSTIC_SAMPLES,
            max_samples: MAX_MESH_DIAGNOSTIC_SAMPLES,
        });
    }
    if !document.skins.iter().any(|skin| skin.id == request.skin) {
        return Err(MeshTriangleDiagnosticsError::UnknownSkin {
            skin: request.skin.clone(),
        });
    }
    if let Some(pose) = &request.pose {
        if !document.poses.iter().any(|item| &item.id == pose) {
            return Err(MeshTriangleDiagnosticsError::UnknownPose { pose: pose.clone() });
        }
    }
    validate_thresholds(&request.thresholds)?;

    let sample_count = request.sample_count;
    let dt = if sample_count > 1 {
        duration_s / f64::from(sample_count - 1)
    } else {
        0.0
    };
    let grid_times: Vec<f64> = if looping {
        let step = duration_s / f64::from(sample_count);
        (0..sample_count)
            .map(|index| f64::from(index) * step)
            .collect()
    } else if sample_count == 1 {
        vec![0.0]
    } else {
        (0..sample_count)
            .map(|index| {
                if index + 1 == sample_count {
                    duration_s
                } else {
                    f64::from(index) * dt
                }
            })
            .collect()
    };
    let sample_dt_s = if looping {
        duration_s / f64::from(sample_count)
    } else {
        dt
    };

    let request_for = |time_s: f64| SampleRequest {
        clip: Some(request.clip.clone()),
        pose: request.pose.clone(),
        skin: request.skin.clone(),
        time_s,
    };
    let first_sample = sample(document, &request_for(grid_times[0])).map_err(map_sample_error)?;

    let triangles_per_sample: u64 = first_sample
        .drawables
        .iter()
        .map(|drawable| drawable_triangle_count(document, drawable))
        .sum();
    let required_evaluations = triangles_per_sample * u64::from(sample_count);
    if required_evaluations > MAX_MESH_DIAGNOSTIC_TRIANGLE_EVALUATIONS {
        return Err(MeshTriangleDiagnosticsError::TriangleBudgetExceeded {
            required_evaluations,
            max_evaluations: MAX_MESH_DIAGNOSTIC_TRIANGLE_EVALUATIONS,
        });
    }

    let mut slots: Vec<SlotAccumulator> = Vec::new();
    let mut issues: Vec<MeshTriangleIssue> = Vec::new();
    let mut collapsed_evaluations = 0u64;
    let mut inverted_evaluations = 0u64;
    let mut skipped_triangles = 0u64;
    let mut triangle_evaluations = 0u64;
    let mut truncated = false;

    for (time_index, &time_s) in grid_times.iter().enumerate() {
        let evaluated = if time_index == 0 {
            None
        } else {
            Some(sample(document, &request_for(time_s)).map_err(map_sample_error)?)
        };
        let evaluated = evaluated.as_ref().unwrap_or(&first_sample);
        let sample_triangle_counts: Vec<(SlotId, u32)> = evaluated
            .drawables
            .iter()
            .filter_map(|drawable| {
                let count = drawable_triangle_count(document, drawable);
                (count > 0).then(|| {
                    (
                        drawable.slot.clone(),
                        u32::try_from(count).unwrap_or(u32::MAX),
                    )
                })
            })
            .collect();
        // Slot order and expected winding of this sample, in draw order.
        let mut sample_orientations: Vec<(SlotId, f64)> = Vec::new();
        let skipped = for_each_sample_triangle(
            document,
            evaluated,
            None,
            &mut |geometry: MeshTriangleGeometry| {
                triangle_evaluations += 1;
                let slot_index = match slots
                    .iter()
                    .position(|accumulator| accumulator.slot == geometry.slot)
                {
                    Some(index) => index,
                    None => {
                        let triangle_count = sample_triangle_counts
                            .iter()
                            .find(|(slot, _)| slot == &geometry.slot)
                            .map_or(0, |(_, count)| *count);
                        slots.push(SlotAccumulator {
                            slot: geometry.slot.clone(),
                            attachment: geometry.attachment.clone(),
                            triangle_count,
                            collapsed: 0,
                            inverted: 0,
                            orientation_sum: 0.0,
                            orientation_undefined_samples: 0,
                            min_area_ratio: None,
                        });
                        slots.len() - 1
                    }
                };
                let accumulator = &mut slots[slot_index];
                if let Some(ratio) = geometry.area_ratio {
                    accumulator.min_area_ratio = Some(
                        accumulator
                            .min_area_ratio
                            .map_or(ratio, |current| current.min(ratio)),
                    );
                }
                if !sample_orientations
                    .iter()
                    .any(|(slot, _)| slot == &geometry.slot)
                {
                    sample_orientations.push((geometry.slot.clone(), geometry.orientation_sign));
                }
                let collapsed = is_collapsed(&geometry, &request.thresholds);
                let inverted = !collapsed && is_inverted(&geometry);
                if collapsed {
                    accumulator.collapsed += 1;
                    collapsed_evaluations += 1;
                } else if inverted {
                    accumulator.inverted += 1;
                    inverted_evaluations += 1;
                }
                if collapsed || inverted {
                    if issues.len() < MAX_MESH_DIAGNOSTIC_ISSUES {
                        issues.push(MeshTriangleIssue {
                            kind: if collapsed {
                                MeshTriangleIssueKind::Collapsed
                            } else {
                                MeshTriangleIssueKind::Inverted
                            },
                            slot: geometry.slot.clone(),
                            attachment: geometry.attachment.clone(),
                            triangle: geometry.triangle,
                            time_s,
                            signed_area_units2: geometry.signed_area_units2,
                            predicted_area_units2: geometry.predicted_area_units2,
                            area_ratio: geometry.area_ratio,
                        });
                    } else {
                        truncated = true;
                    }
                }
            },
        )
        .map_err(|error| MeshTriangleDiagnosticsError::Binding { error })?;
        skipped_triangles += skipped;

        for (slot, orientation) in sample_orientations {
            if let Some(accumulator) = slots
                .iter_mut()
                .find(|accumulator| accumulator.slot == slot)
            {
                accumulator.orientation_sum += orientation;
                if orientation == 0.0 {
                    accumulator.orientation_undefined_samples += 1;
                }
            }
        }
    }

    Ok(MeshTriangleDiagnosticsReport {
        clip: request.clip.clone(),
        looping,
        duration_s,
        sample_count,
        sample_dt_s,
        samples_evaluated: sample_count,
        triangle_evaluations,
        skipped_triangles,
        collapsed_evaluations,
        inverted_evaluations,
        slots: slots
            .into_iter()
            .map(|accumulator| MeshSlotTriangleDiagnostic {
                slot: accumulator.slot,
                attachment: accumulator.attachment,
                triangle_count: accumulator.triangle_count,
                mirrored: accumulator.orientation_sum < 0.0,
                orientation_undefined_samples: accumulator.orientation_undefined_samples,
                collapsed_evaluations: accumulator.collapsed,
                inverted_evaluations: accumulator.inverted,
                min_area_ratio: accumulator.min_area_ratio,
            })
            .collect(),
        issues,
        truncated,
    })
}

fn validate_thresholds(
    thresholds: &MeshTriangleThresholds,
) -> Result<(), MeshTriangleDiagnosticsError> {
    if !thresholds.min_area_ratio.is_finite() || thresholds.min_area_ratio < 0.0 {
        return Err(MeshTriangleDiagnosticsError::InvalidThreshold {
            field: "min_area_ratio".to_owned(),
            reason: "must be finite and non-negative".to_owned(),
        });
    }
    if let Some(floor) = thresholds.min_area_units2 {
        if !floor.is_finite() || floor < 0.0 {
            return Err(MeshTriangleDiagnosticsError::InvalidThreshold {
                field: "min_area_units2".to_owned(),
                reason: "must be finite and non-negative".to_owned(),
            });
        }
    }
    Ok(())
}

/// Collapse test shared by the report and by callers reusing the geometry.
fn is_collapsed(geometry: &MeshTriangleGeometry, thresholds: &MeshTriangleThresholds) -> bool {
    let absolute = geometry.signed_area_units2.abs();
    if thresholds
        .min_area_units2
        .is_some_and(|floor| absolute <= floor)
    {
        return true;
    }
    match geometry.area_ratio {
        Some(ratio) => ratio < thresholds.min_area_ratio,
        // A singular prediction means the skin map itself collapsed the
        // triangle; only an exactly zero area counts without an explicit floor.
        None => absolute == 0.0,
    }
}

/// Inversion test: the evaluated winding must agree with the slot's expected
/// winding, which already accounts for a globally mirrored slot.
fn is_inverted(geometry: &MeshTriangleGeometry) -> bool {
    geometry.orientation_sign != 0.0
        && geometry.signed_area_units2 * geometry.orientation_sign < 0.0
}
