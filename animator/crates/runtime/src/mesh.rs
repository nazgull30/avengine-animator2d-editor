//! Rest-pose binding for weighted mesh attachments.
//!
//! `Node::rest` defines the bind pose `W_rest(b)`; `Node::local`, named poses
//! and clips define the sampled pose `W_pose(b)`. The runtime sampler uses the
//! latter only. A weighted mesh vertex is resolved against the bind pose:
//!
//! ```text
//! A_rest = W_rest(slot.bone) * T(pivot.offset) * R(pivot.rotation_rad)
//! p_rest = A_rest * v
//! p_skinned = sum_b weight(b, v) * (W_pose(b) * inverse(W_rest(b))) * p_rest
//! ```
//!
//! Non-finite or singular `W_rest(b)` matrices are skipped so an invalid bind
//! never produces non-finite vertex positions. If no influence contributes a
//! finite point, the vertex stays at its rest document point. Unweighted meshes
//! keep the existing rigid `attachment_world * v` behavior.

use std::collections::{HashMap, HashSet};
use std::fmt;

use avengine_animator_schema::{
    AnimDocument, AssetId, AttachmentId, AttachmentKind, Clip, LayerId, MeshBoneInfluence,
    MeshCorrectiveShape, MeshDeformTrack, MeshVertexOffset, NodeId, SlotId, Vec2,
};

use serde::{Deserialize, Serialize};

use crate::{
    angle::smoothstep, compose_world, eased_parameter, source_time, Affine2, Sample, SlotSample,
};

/// Failure to resolve one mesh slot for binding.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum MeshBindingError {
    /// The sample has no slot with the requested id.
    UnknownSlot { slot: SlotId },
    /// The slot resolved no attachment, so it has no mesh or pivot.
    MissingAttachment { slot: SlotId },
    /// The resolved attachment is not a mesh.
    NotMesh { slot: SlotId },
    /// The slot's bone is absent from the document skeleton.
    MissingBone { node: NodeId },
    /// A linked mesh names a source that is not a concrete mesh attachment of the
    /// same slot, so its geometry cannot be resolved without recursion.
    BrokenLink {
        slot: SlotId,
        attachment: AttachmentId,
    },
}

impl fmt::Display for MeshBindingError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnknownSlot { slot } => write!(f, "unknown mesh slot {slot:?}"),
            Self::MissingAttachment { slot } => {
                write!(f, "slot {slot:?} has no resolved attachment")
            }
            Self::NotMesh { slot } => write!(f, "slot {slot:?} is not a mesh attachment"),
            Self::MissingBone { node } => {
                write!(f, "mesh bind references missing skeleton node {node:?}")
            }
            Self::BrokenLink { slot, attachment } => write!(
                f,
                "linked mesh {attachment:?} in slot {slot:?} has no concrete mesh source in that slot"
            ),
        }
    }
}

impl std::error::Error for MeshBindingError {}

/// Interpolated sparse deformation of one mesh attachment at one clip time.
///
/// `offsets` is dense and parallel to the attachment's `vertices`: one entry per
/// vertex in array order, `Vec2::ZERO` for every vertex absent from both keys
/// bracketing the sample time. Offsets are attachment-local rig units (the same
/// frame as `vertices`, +X right, +Y up), so a caller adds them to the rest
/// vertices *before* the pivot and bone transforms. This is the shape later
/// WASM/JS callers should reuse instead of re-deriving the interpolation.
#[derive(Clone, Debug, PartialEq)]
pub struct MeshDeformSample {
    /// Document-unique attachment id the track addresses.
    pub attachment: AttachmentId,
    /// One interpolated offset per attachment vertex, in `vertices` order.
    pub offsets: Vec<Vec2>,
}

/// Expand one sparse key into a dense per-vertex offset vector.
fn dense_key_offsets(offsets: &[MeshVertexOffset], vertex_count: usize) -> Vec<Vec2> {
    let mut out = vec![Vec2::ZERO; vertex_count];
    for entry in offsets {
        if let Some(slot) = out.get_mut(usize::from(entry.vertex)) {
            *slot = entry.offset;
        }
    }
    out
}

/// Interpolate one sparse deformation track at an already normalized time.
///
/// The bracketing pair is selected with the same `<= t` / segment rule as every
/// other channel: before the first key the first state holds, at or after the
/// last key the last state holds, and inside `[t[i], t[i+1])` the parameter is
/// `u = (t - t[i]) / dt` eased by `t[i].interpolation`. A vertex absent from a
/// key has a zero offset there, so the two keys contribute additively with the
/// weights `1 - eased` and `eased`; a stepped segment keeps only the left key.
fn interpolate_track_offsets(
    track: &MeshDeformTrack,
    vertex_count: usize,
    time_s: f64,
) -> Vec<Vec2> {
    let keys = &track.keys;
    if keys.is_empty() {
        return vec![Vec2::ZERO; vertex_count];
    }
    if time_s <= keys[0].time_s {
        return dense_key_offsets(&keys[0].offsets, vertex_count);
    }
    let last = &keys[keys.len() - 1];
    if time_s >= last.time_s {
        return dense_key_offsets(&last.offsets, vertex_count);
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
    let mut out = vec![Vec2::ZERO; vertex_count];
    if eased == 0.0 {
        // Stepped (and any numerically zero easing) holds the left state.
        for entry in &left.offsets {
            if let Some(slot) = out.get_mut(usize::from(entry.vertex)) {
                *slot = entry.offset;
            }
        }
        return out;
    }
    for entry in &left.offsets {
        if let Some(slot) = out.get_mut(usize::from(entry.vertex)) {
            slot.x += entry.offset.x * (1.0 - eased);
            slot.y += entry.offset.y * (1.0 - eased);
        }
    }
    for entry in &right.offsets {
        if let Some(slot) = out.get_mut(usize::from(entry.vertex)) {
            slot.x += entry.offset.x * eased;
            slot.y += entry.offset.y * eased;
        }
    }
    out
}

/// Resolve every sparse deformation track of `clip` at a clip-local time.
///
/// `time_s` is normalized exactly like sampling: a looping clip wraps with
/// `rem_euclid(duration_s)`, a non-looping clip clamps to `[0, duration_s]`.
/// Without a clip the result is empty. Tracks keep document array order and each
/// one resolves independently, so a document without tracks, or a clip that
/// carries only transform channels, yields no deformation at all.
///
/// Cost per track is one dense `Vec<Vec2>` of the track's vertex count plus the
/// sparse entries of the two bracketing keys (`O(vertices + moving entries)`),
/// never a per-frame entry per vertex keyed in the document. Tracks are looked
/// up by `AttachmentId`, so a resolved sample carries the same identity the
/// authoring track uses.
#[must_use]
pub fn sample_mesh_deform_offsets(clip: Option<&Clip>, time_s: f64) -> Vec<MeshDeformSample> {
    let Some(clip) = clip else {
        return Vec::new();
    };
    let time_s = source_time(Some(clip), time_s);
    clip.mesh_deform_tracks
        .iter()
        .map(|track| MeshDeformSample {
            attachment: track.attachment.clone(),
            offsets: interpolate_track_offsets(track, track.geometry.vertices.len(), time_s),
        })
        .collect()
}

/// Interpolated offsets of the track addressing `attachment`, if the clip has
/// one and the track's own geometry defines the vertex count.
///
/// `time_s` is normalized exactly like sampling. This is the single-clip source
/// of truth shared by [`skin_mesh_slot`] and by composed mix/crossfade callers
/// that need the layer-local offsets before blending.
#[must_use]
pub fn clip_mesh_deform_offsets(
    clip: &Clip,
    attachment: &AttachmentId,
    vertex_count: usize,
    time_s: f64,
) -> Option<Vec<Vec2>> {
    clip_mesh_deform_offsets_at_source_time(
        clip,
        attachment,
        vertex_count,
        source_time(Some(clip), time_s),
    )
}

/// [`clip_mesh_deform_offsets`] for a caller that already holds the clip's
/// source key time, such as a mixed layer. `source_time_s` is used as-is and
/// is never remapped again.
#[must_use]
pub(crate) fn clip_mesh_deform_offsets_at_source_time(
    clip: &Clip,
    attachment: &AttachmentId,
    vertex_count: usize,
    source_time_s: f64,
) -> Option<Vec<Vec2>> {
    let track = clip
        .mesh_deform_tracks
        .iter()
        .find(|track| &track.attachment == attachment)?;
    Some(interpolate_track_offsets(
        track,
        vertex_count.max(track.geometry.vertices.len()),
        source_time_s,
    ))
}

/// Blended attachment-local offsets for one slot of a composed mix/crossfade
/// sample.
///
/// `offsets` is dense and parallel to the slot's resolved mesh `vertices`. A
/// composed [`Sample`] has `clip: None`, so callers that already folded the
/// contributing clips' tracks must pass these offsets into
/// [`mesh_drawables_with_deform`] instead of letting the binding pass sample a
/// single clip again (which would also double-apply any deformation).
#[derive(Clone, Debug, PartialEq)]
pub struct MeshDeformOverride {
    /// Slot whose resolved attachment the offsets address.
    pub slot: SlotId,
    /// One offset per resolved mesh vertex, in `vertices` array order.
    pub offsets: Vec<Vec2>,
}

/// Compute the bind-pose world matrix of one skeleton node from `Node::rest`.
pub(crate) fn node_rest_world(document: &AnimDocument, node_id: &str) -> Option<Affine2> {
    let nodes = &document.skeleton.nodes;
    let mut chain = Vec::new();
    let mut seen = HashSet::new();
    let mut current = node_id;
    loop {
        let node = nodes.iter().find(|node| node.id.as_str() == current)?;
        if !seen.insert(node.id.as_str()) {
            return None;
        }
        chain.push(node);
        match &node.parent {
            Some(parent) => current = parent.as_str(),
            None => break,
        }
    }
    let mut world = Affine2::IDENTITY;
    for node in chain.into_iter().rev() {
        world = compose_world(Some(world), node, node.rest);
    }
    Some(world)
}

pub(crate) fn rest_worlds(document: &AnimDocument) -> HashMap<&str, Affine2> {
    document
        .skeleton
        .nodes
        .iter()
        .filter_map(|node| {
            node_rest_world(document, node.id.as_str()).map(|world| (node.id.as_str(), world))
        })
        .collect()
}

/// Blend weight of one pose-driven corrective shape at one driver angle.
///
/// `from_deg` and `to_deg` are authored degrees and define a directed arc:
/// zero influence at `from_deg`, full influence at `to_deg`, wrapping through
/// ±180° when `to_deg` is smaller than `from_deg`. The result is the Hermite
/// smoothstep of the normalized arc progress, and exactly `0.0` everywhere
/// outside the arc (including the short way back around) or for a non-finite
/// driver angle or an empty arc. It is therefore safe to call with any sampled
/// rotation: a document that validates cannot produce a span of zero, and a
/// defensive caller still gets a neutral shape instead of a panic.
pub fn corrective_shape_weight_deg(driver_deg: f64, from_deg: f64, to_deg: f64) -> f64 {
    if !driver_deg.is_finite() || !from_deg.is_finite() || !to_deg.is_finite() {
        return 0.0;
    }
    let span = (to_deg - from_deg).rem_euclid(360.0);
    if !(span > 0.0) {
        return 0.0;
    }
    let progress = (driver_deg - from_deg).rem_euclid(360.0) / span;
    if progress > 1.0 {
        0.0
    } else {
        smoothstep(progress.clamp(0.0, 1.0))
    }
}

/// Sum the blended sparse corrections of one mesh attachment in one sample.
///
/// Returns dense attachment-local offsets parallel to `vertices`, or `None`
/// when nothing contributes, so a mesh without an active corrective keeps the
/// previous allocation-free path. A shape whose driver is absent from the
/// sample or whose weight is exactly zero is skipped, so a neutral shape can
/// never perturb a rest vertex. Overlapping shapes add, which keeps the result
/// independent of shape order.
fn corrective_offsets(
    shapes: &[MeshCorrectiveShape],
    sample: &Sample,
    vertex_count: usize,
) -> Option<Vec<Vec2>> {
    if shapes.is_empty() {
        return None;
    }
    let mut offsets = vec![Vec2::ZERO; vertex_count];
    let mut contributed = false;
    for shape in shapes {
        let Some(node) = sample.nodes.iter().find(|node| node.id == shape.driver) else {
            continue;
        };
        let weight = corrective_shape_weight_deg(
            node.local.rotation_rad.to_degrees(),
            shape.from_deg,
            shape.to_deg,
        );
        if weight == 0.0 || !weight.is_finite() {
            continue;
        }
        contributed = true;
        for entry in &shape.offsets {
            let Some(target) = offsets.get_mut(usize::from(entry.vertex)) else {
                continue;
            };
            target.x += weight * entry.offset.x;
            target.y += weight * entry.offset.y;
        }
    }
    contributed.then_some(offsets)
}

/// Concrete mesh data a slot draws, before any skinning.
/// A concrete `mesh` attachment supplies its own fields; a `linked_mesh`
/// attachment supplies its own `asset` and `region` but borrows geometry, UVs,
/// triangle indices and bone weights from the linked source. `source` is the
/// canonical concrete mesh attachment id, equal to the attachment itself for a
/// concrete mesh and the resolved link target otherwise.
pub(crate) struct MeshGeometry<'a> {
    pub(crate) vertices: &'a [Vec2],
    pub(crate) uvs: &'a [Vec2],
    pub(crate) triangles: &'a [[u16; 3]],
    pub(crate) bone_influences: &'a [MeshBoneInfluence],
    /// Pose-driven corrective shapes of the canonical concrete mesh attachment.
    pub(crate) corrective_shapes: &'a [MeshCorrectiveShape],
    pub(crate) asset: &'a AssetId,
    pub(crate) region: Option<[u16; 4]>,
    pub(crate) source: &'a AttachmentId,
}

/// Resolve one attachment's mesh data, following at most one link hop.
///
/// A linked mesh is only valid when its source is a concrete `mesh` attachment
/// of the same slot, so resolution never recurses and never crosses slots. Any
/// other link is reported as [`MeshBindingError::BrokenLink`] rather than
/// silently falling back to the link's own (absent) geometry.
pub(crate) fn resolve_mesh_geometry<'a>(
    document: &'a AnimDocument,
    slot_id: &SlotId,
    attachment_id: &'a AttachmentId,
    kind: &'a AttachmentKind,
) -> Result<MeshGeometry<'a>, MeshBindingError> {
    match kind {
        AttachmentKind::Mesh {
            asset,
            region,
            vertices,
            uvs,
            triangles,
            bone_influences,
            corrective_shapes,
            ..
        } => Ok(MeshGeometry {
            vertices,
            uvs,
            triangles,
            bone_influences,
            corrective_shapes,
            asset,
            region: *region,
            source: attachment_id,
        }),
        AttachmentKind::LinkedMesh {
            source,
            asset,
            region,
        } => {
            let AttachmentKind::Mesh {
                vertices,
                uvs,
                triangles,
                bone_influences,
                corrective_shapes,
                ..
            } = linked_mesh_source(document, slot_id, source).ok_or_else(|| {
                MeshBindingError::BrokenLink {
                    slot: slot_id.clone(),
                    attachment: attachment_id.clone(),
                }
            })?
            else {
                return Err(MeshBindingError::BrokenLink {
                    slot: slot_id.clone(),
                    attachment: attachment_id.clone(),
                });
            };
            Ok(MeshGeometry {
                vertices,
                uvs,
                triangles,
                bone_influences,
                corrective_shapes,
                asset,
                region: *region,
                source,
            })
        }
        _ => Err(MeshBindingError::NotMesh {
            slot: slot_id.clone(),
        }),
    }
}

/// Find a linked mesh's source attachment kind inside one slot.
fn linked_mesh_source<'a>(
    document: &'a AnimDocument,
    slot_id: &SlotId,
    source: &AttachmentId,
) -> Option<&'a AttachmentKind> {
    document
        .skins
        .iter()
        .flat_map(|skin| skin.slots.iter())
        .filter(|slot_skin| &slot_skin.slot == slot_id)
        .flat_map(|slot_skin| slot_skin.attachments.iter())
        .find(|attachment| &attachment.id == source)
        .map(|attachment| &attachment.kind)
}

/// Canonical source attachment and rest vertices of one resolved slot.
///
/// A linked mesh shares its source's vertices, so deformation keyed on the
/// canonical mesh applies to the source and to every link that points at it,
/// and both report the same vertex order. Returns `None` for a non-mesh slot or
/// a broken link, which contributors treat as no deformation.
pub(super) fn canonical_mesh_geometry<'a>(
    document: &'a AnimDocument,
    slot: &'a SlotSample,
) -> Option<(&'a AttachmentId, &'a [Vec2])> {
    let attachment = slot.attachment_id.as_ref()?;
    let kind = slot.kind.as_ref()?;
    let geometry = resolve_mesh_geometry(document, &slot.id, attachment, kind).ok()?;
    Some((geometry.source, geometry.vertices))
}

/// Resolve a mesh slot's vertex positions in document space for one real
/// [`Sample`].
///
/// Weighted meshes use `Node::rest` for the bind pose and the sample's world
/// matrices for the current pose, so a sample whose locals equal the rest
/// transforms preserves every vertex. Unweighted meshes use the sampled rigid
/// attachment world matrix. Singular or non-finite binds and non-finite weights
/// are skipped; a vertex with no usable influence keeps its rest point.
///
/// Full animated rendering is intentionally outside this helper: callers get
/// document-space vertices and choose how to submit them.
pub fn skin_mesh_slot(
    document: &AnimDocument,
    sample: &Sample,
    slot_id: &SlotId,
) -> Result<Vec<Vec2>, MeshBindingError> {
    skin_mesh_slot_with_deform(document, sample, slot_id, None)
}

/// Resolve a mesh slot's vertices using pre-blended deformation overrides.
///
/// With `deform == None` this behaves exactly like [`skin_mesh_slot`] and reads
/// the sample's own `clip`/`time_s`. With `Some(list)` the matching slot's
/// dense offsets are used and clip sampling is skipped entirely, so a composed
/// sample never applies deformation twice and a slot absent from the list has
/// no deformation.
pub fn skin_mesh_slot_with_deform(
    document: &AnimDocument,
    sample: &Sample,
    slot_id: &SlotId,
    deform: Option<&[MeshDeformOverride]>,
) -> Result<Vec<Vec2>, MeshBindingError> {
    let slot = sample
        .slots
        .iter()
        .find(|slot| &slot.id == slot_id)
        .ok_or_else(|| MeshBindingError::UnknownSlot {
            slot: slot_id.clone(),
        })?;
    let attachment_id =
        slot.attachment_id
            .as_ref()
            .ok_or_else(|| MeshBindingError::MissingAttachment {
                slot: slot_id.clone(),
            })?;
    let kind = slot
        .kind
        .as_ref()
        .ok_or_else(|| MeshBindingError::MissingAttachment {
            slot: slot_id.clone(),
        })?;
    let geometry = resolve_mesh_geometry(document, slot_id, attachment_id, kind)?;
    let vertices = geometry.vertices;
    let bone_influences = geometry.bone_influences;
    // Correctives are keyed on the canonical concrete mesh attachment, so a
    // linked mesh applies the source set exactly once and never its own.
    let corrective_shapes = geometry.corrective_shapes;

    // Deformation is interpolated in attachment-local rig units and added to the
    // rest vertices before the pivot, bone and skin transforms, exactly as the
    // schema documents. Tracks are keyed by the canonical source attachment, so
    // a linked mesh deforms from the same keys as its source in every skin. A
    // clip without a track for that attachment leaves the vertices untouched, so
    // ordinary meshes keep their previous results.
    let deformed = match deform {
        // A composed sample already folded its contributing layers; never fall
        // back to `sample.clip` here or offsets could be applied twice.
        Some(list) => list
            .iter()
            .find(|entry| &entry.slot == slot_id)
            .map(|entry| entry.offsets.clone()),
        None => sample
            .clip
            .as_ref()
            .and_then(|id| document.clips.iter().find(|clip| &clip.id == id))
            // A clip mask removes this slot's deformation exactly as it removes
            // the clip's discrete tracks, matching the layered path's clip mask.
            .filter(|clip| {
                let mask = clip
                    .mask
                    .as_ref()
                    .and_then(|id| document.masks.iter().find(|mask| &mask.id == id));
                crate::mask_allows_slot(mask, slot_id)
            })
            .and_then(|clip| {
                clip_mesh_deform_offsets(clip, geometry.source, vertices.len(), sample.time_s)
            }),
    };
    let keyed = deformed.as_deref().map(|offsets| {
        vertices
            .iter()
            .enumerate()
            .map(|(index, vertex)| match offsets.get(index) {
                Some(offset) => Vec2::new(vertex.x + offset.x, vertex.y + offset.y),
                None => *vertex,
            })
            .collect::<Vec<_>>()
    });
    // Pose-driven correctives are independent of clip time and of any composed
    // deformation override, so they are resolved from this sample's own pose
    // and added here once, together with the keyed offsets already folded in
    // above. That is also why a composed sample cannot apply them twice.
    let correctives = corrective_offsets(corrective_shapes, sample, vertices.len());
    let rest_owned = match (keyed, correctives) {
        (None, None) => None,
        (keyed, correctives) => Some(
            vertices
                .iter()
                .enumerate()
                .map(|(index, vertex)| {
                    let keyed = keyed.as_ref().and_then(|list| list.get(index));
                    let corrective = correctives.as_ref().and_then(|list| list.get(index));
                    let mut point = keyed.copied().unwrap_or(*vertex);
                    if let Some(corrective) = corrective {
                        point.x += corrective.x;
                        point.y += corrective.y;
                    }
                    point
                })
                .collect::<Vec<_>>(),
        ),
    };
    let rest_vertices: &[Vec2] = rest_owned.as_deref().unwrap_or(vertices);

    if bone_influences.is_empty() {
        let attachment_world =
            slot.attachment_world
                .ok_or_else(|| MeshBindingError::MissingAttachment {
                    slot: slot_id.clone(),
                })?;
        return Ok(rest_vertices
            .iter()
            .map(|vertex| attachment_world.transform_point(*vertex))
            .collect());
    }

    let pivot = slot
        .pivot
        .ok_or_else(|| MeshBindingError::MissingAttachment {
            slot: slot_id.clone(),
        })?;
    let slot_rest = node_rest_world(document, slot.bone.as_str()).ok_or_else(|| {
        MeshBindingError::MissingBone {
            node: slot.bone.clone(),
        }
    })?;
    let attachment_rest = slot_rest.mul(Affine2::from_pivot(pivot));
    let rest_worlds = rest_worlds(document);
    let pose_worlds: HashMap<&str, Affine2> = sample
        .nodes
        .iter()
        .map(|node| (node.id.as_str(), node.world))
        .collect();

    let mut output = Vec::with_capacity(rest_vertices.len());
    for (vertex_index, vertex) in rest_vertices.iter().enumerate() {
        let rest_point = attachment_rest.transform_point(*vertex);
        let mut skinned = Vec2::ZERO;
        let mut contributed = false;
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
            let moved = skin.transform_point(rest_point);
            if !moved.is_finite() {
                continue;
            }
            skinned.x += weight * moved.x;
            skinned.y += weight * moved.y;
            contributed = true;
        }
        if contributed && skinned.is_finite() {
            output.push(skinned);
        } else {
            output.push(rest_point);
        }
    }
    Ok(output)
}

/// One sampled mesh ready for a renderer, with explicit coordinate spaces.
///
/// `positions` are document-space points in rig units, Y-up, already resolved
/// by [`skin_mesh_slot`]: rigid meshes carry the sampled attachment world and
/// weighted meshes carry the skinned result. A renderer must therefore place
/// this geometry under an identity document transform and never re-apply the
/// slot's `attachment_world` to it.
///
/// `uvs` are region-relative normalized texture coordinates in `0..=1` with the
/// region's top-left at `(0, 0)` and Y down, parallel to `positions`. They are
/// relative to `region` when it is `Some`, and to the whole asset otherwise, so
/// a renderer binds the source texture and samples it with the region frame,
/// without adding the region offset again.
#[derive(Clone, Debug, PartialEq)]
pub struct MeshDraw {
    /// Slot that resolved this mesh.
    pub slot: SlotId,
    /// Mesh attachment id in the active skin. This is the target identity: for a
    /// linked mesh it is the link, not the source it borrows geometry from.
    pub attachment: AttachmentId,
    /// Canonical concrete mesh attachment supplying `positions`, `uvs` and
    /// `indices`. Equal to `attachment` for a concrete mesh; the resolved link
    /// source for a linked mesh, so a consumer can address the shared geometry
    /// for future deformation without duplicating it.
    pub source_attachment: AttachmentId,
    /// Layer owning the slot, used for back-to-front ordering.
    pub layer: LayerId,
    /// Slot draw order within its layer.
    pub draw_order: i32,
    /// Image asset holding the source texture.
    pub asset: AssetId,
    /// Source-pixel region `[x, y, width, height]`, or `None` for whole asset.
    pub region: Option<[u16; 4]>,
    /// Document-space vertices in rig units, Y-up, already skinned.
    pub positions: Vec<Vec2>,
    /// Region-relative `0..=1` texture coordinates, parallel to `positions`.
    pub uvs: Vec<Vec2>,
    /// Flattened counter-clockwise triangle index triples.
    pub indices: Vec<u32>,
}

/// Resolve every visible mesh drawable of one sample for rendering.
///
/// Drawables keep the sample's `(layer index, draw_order, slot index)` order, so
/// the result is already back-to-front. Non-mesh drawables are skipped. A linked
/// mesh draws its own `asset` and `region` with the shared source geometry, UVs
/// and weights, and reports the source attachment alongside its own identity.
/// Position resolution reuses [`skin_mesh_slot`] for concrete, linked, rigid and
/// weighted meshes, while `uvs`, `indices`, `asset` and `region` are carried
/// through from the resolved attachment so no mesh data is dropped.
///
/// # Errors
///
/// Returns the underlying [`MeshBindingError`] when a visible mesh slot cannot be
/// resolved, which for a validated document only happens after an invalid edit.
/// A linked mesh whose source is no longer a concrete mesh of the same slot
/// fails with [`MeshBindingError::BrokenLink`].
pub fn mesh_drawables(
    document: &AnimDocument,
    sample: &Sample,
) -> Result<Vec<MeshDraw>, MeshBindingError> {
    mesh_drawables_with_deform(document, sample, None)
}

/// Resolve every visible mesh drawable using pre-blended deformation overrides.
///
/// `deform == None` is exactly [`mesh_drawables`]. With `Some(list)` positions
/// come from [`skin_mesh_slot_with_deform`], so composed samples skin the
/// blended attachment-local offsets without sampling a single clip again.
pub fn mesh_drawables_with_deform(
    document: &AnimDocument,
    sample: &Sample,
    deform: Option<&[MeshDeformOverride]>,
) -> Result<Vec<MeshDraw>, MeshBindingError> {
    let mut output = Vec::new();
    for drawable in &sample.drawables {
        if !matches!(
            drawable.kind,
            AttachmentKind::Mesh { .. } | AttachmentKind::LinkedMesh { .. }
        ) {
            continue;
        }
        let geometry = resolve_mesh_geometry(
            document,
            &drawable.slot,
            &drawable.attachment_id,
            &drawable.kind,
        )?;
        let positions = skin_mesh_slot_with_deform(document, sample, &drawable.slot, deform)?;
        output.push(MeshDraw {
            slot: drawable.slot.clone(),
            attachment: drawable.attachment_id.clone(),
            source_attachment: geometry.source.clone(),
            layer: drawable.layer.clone(),
            draw_order: drawable.draw_order,
            asset: geometry.asset.clone(),
            region: geometry.region,
            positions,
            uvs: geometry.uvs.to_vec(),
            indices: geometry
                .triangles
                .iter()
                .flat_map(|triangle| triangle.iter().map(|index| u32::from(*index)))
                .collect(),
        });
    }
    Ok(output)
}
