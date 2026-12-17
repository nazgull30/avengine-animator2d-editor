//! Atomic vertex-level edits for textured mesh attachments.
//!
//! `AttachmentKind::Mesh` stores `vertices`, `uvs`, `triangles` and optional
//! per-bone `bone_influences` as parallel arrays. Array order is the stable
//! vertex identity that triangles and weights reference by index, so every
//! edit here either leaves indices alone or remaps them explicitly in the same
//! change:
//!
//! - [`move_mesh_vertex`] moves one point and touches nothing else. UVs, bone
//!   weights, triangles and every other vertex stay byte-for-byte unchanged.
//!   The move is rejected when an incident triangle would lose its positive
//!   counter-clockwise winding. Any `mesh_deform_tracks` entry bound to the
//!   same mesh records the new rest vertex, so the exact geometry binding stays
//!   valid. Authored offsets keep their values and now apply to the moved rest
//!   position, and no keyed cell is dropped.
//! - [`insert_mesh_vertex`] appends one vertex at the end of `vertices`, so
//!   every existing index is preserved. The new vertex splits one triangle into
//!   three by barycentric interpolation of UVs and bone weights. Interpolated
//!   weights are clamped and renormalized together, and the new vertex joins no
//!   persistent lock. A bound deform track gains the same rest vertex and split
//!   triangles, and each key receives the barycentric interpolation of the
//!   corner offsets, so the inserted vertex animates like its neighbourhood
//!   instead of jumping to an unauthored zero offset. Every corrective shape
//!   keeps its authored offsets and gains the same barycentric interpolation
//!   for the new vertex, so a corrected region stays continuous.
//! - [`remove_mesh_vertex`] drops one vertex, rewrites every remaining index
//!   through an explicit remap (`index > removed` shifts down by one) and
//!   retriangulates only the one-ring hole the incident triangles leave behind.
//!   Persistent `bone_weight_locks` follow the same remap, and a vertex pinned
//!   by a lock is rejected instead of being silently unlocked. A vertex named
//!   by any key of a bound deform track is rejected the same way, because
//!   removing it would silently discard authored animation; surviving offsets
//!   are remapped with the geometry. A vertex named by any corrective shape
//!   offset is rejected for the same reason, and surviving corrective offsets
//!   follow the same index remap.
//!
//! Every helper works on a clone of the mesh payload and writes back only after
//! all checks pass, so a rejection leaves the document unchanged. The schema
//! validator still runs on the committed revision and rejects anything this
//! module could not prove locally.

use std::collections::{HashMap, HashSet};
use std::fmt;

use avengine_animator_schema::{
    AnimDocument, AttachmentId, AttachmentKind, MAX_MESH_VERTICES, MeshBoneInfluence,
    MeshBoneWeightLock, MeshCorrectiveShape, MeshDeformTrack, MeshGeometryBinding,
    MeshVertexOffset, SlotId, Vec2,
};

/// Largest one-ring hole a single vertex removal will retriangulate.
///
/// The bound keeps the local simplicity check and ear clipping predictable.
/// A higher-valence ring is rejected as `ring_too_large` instead of risking a
/// slow or non-simple local retriangulation.
pub const MAX_VERTEX_RING: usize = 1024;

/// Rejection reasons for a mesh vertex edit.
///
/// Every variant rejects the whole edit; an error never leaves a partial mesh
/// in the document.
#[derive(Clone, Debug, PartialEq)]
pub enum MeshVertexEditError {
    /// The requested slot is not in the document.
    UnknownSlot { slot: SlotId },
    /// The requested attachment is not contributed by the requested slot.
    UnknownAttachment {
        slot: SlotId,
        attachment: AttachmentId,
    },
    /// The resolved attachment is not a mesh.
    NotMesh { attachment: AttachmentId },
    /// The resolved attachment is a linked mesh; its geometry lives on `source`.
    LinkedMeshAttachment {
        attachment: AttachmentId,
        source: AttachmentId,
    },
    /// The vertex index does not address the mesh `vertices` array.
    UnknownVertex { vertex: u16, vertices: usize },
    /// The triangle index does not address the mesh `triangles` array.
    UnknownTriangle { triangle: usize, triangles: usize },
    /// The new vertex position is not finite.
    NonFinitePosition { position: Vec2 },
    /// The mesh already holds [`MAX_MESH_VERTICES`] vertices.
    VertexLimit { limit: usize },
    /// The point does not lie strictly inside the requested triangle.
    OutsideTriangle { triangle: usize },
    /// Moving the vertex would make an incident triangle clockwise, collinear
    /// or non-finite.
    WouldFlipTriangle { triangle: usize },
    /// No triangle references the vertex, so there is no hole to retriangulate.
    UnreferencedVertex { vertex: u16 },
    /// The incident triangles do not form one manifold fan around the vertex.
    NonManifoldRing { vertex: u16 },
    /// The one-ring polygon is self-intersecting or has no valid ear.
    UnretriangulatableRing { vertex: u16 },
    /// The one-ring has more neighbors than [`MAX_VERTEX_RING`].
    RingTooLarge {
        vertex: u16,
        ring: usize,
        limit: usize,
    },
    /// Removing the vertex would leave fewer than three vertices.
    TooFewVertices { remaining: usize },
    /// Removing the vertex would leave no triangle.
    TooFewTriangles { remaining: usize },
    /// A persistent weight lock pins one of this vertex's weights.
    LockedVertex { vertex: u16 },
    /// A mesh deform track animates this vertex, so removing it would discard
    /// authored offsets.
    KeyedVertex { vertex: u16 },
    /// A pose corrective shape corrects this vertex, so removing it would
    /// discard authored offsets.
    CorrectedVertex { vertex: u16 },
    /// The interpolated corrective offsets of the inserted vertex are not
    /// finite.
    InsertedCorrectiveOffset { shape: usize, triangle: usize },
    /// The interpolated offsets of the inserted vertex are not finite.
    InsertedDeformOffset { triangle: usize },
    /// More than one mesh attachment matched the slot and attachment id.
    AmbiguousAttachment {
        slot: SlotId,
        attachment: AttachmentId,
    },
    /// The interpolated weights of the inserted vertex cannot be normalized.
    InsertedWeightsUnnormalizable { triangle: usize },
}

impl fmt::Display for MeshVertexEditError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnknownSlot { slot } => write!(f, "unknown slot {slot:?}"),
            Self::UnknownAttachment { slot, attachment } => {
                write!(f, "slot {slot:?} has no attachment {attachment:?}")
            }
            Self::NotMesh { attachment } => {
                write!(f, "attachment {attachment:?} is not a mesh attachment")
            }
            Self::LinkedMeshAttachment { attachment, source } => write!(
                f,
                "attachment {attachment:?} is a linked mesh; edit its source {source:?} instead"
            ),
            Self::UnknownVertex { vertex, vertices } => {
                write!(f, "vertex {vertex} is out of range for {vertices} vertices")
            }
            Self::UnknownTriangle {
                triangle,
                triangles,
            } => write!(
                f,
                "triangle {triangle} is out of range for {triangles} triangles"
            ),
            Self::NonFinitePosition { position } => write!(
                f,
                "vertex position ({}, {}) must be finite",
                position.x, position.y
            ),
            Self::VertexLimit { limit } => {
                write!(f, "mesh already holds the maximum of {limit} vertices")
            }
            Self::OutsideTriangle { triangle } => write!(
                f,
                "inserted vertex must lie strictly inside triangle {triangle}"
            ),
            Self::WouldFlipTriangle { triangle } => write!(
                f,
                "moving the vertex would reverse or flatten triangle {triangle}"
            ),
            Self::UnreferencedVertex { vertex } => {
                write!(f, "vertex {vertex} is not referenced by any triangle")
            }
            Self::NonManifoldRing { vertex } => write!(
                f,
                "triangles around vertex {vertex} do not form one manifold fan"
            ),
            Self::UnretriangulatableRing { vertex } => write!(
                f,
                "the one-ring around vertex {vertex} cannot be retriangulated"
            ),
            Self::RingTooLarge {
                vertex,
                ring,
                limit,
            } => write!(
                f,
                "the one-ring around vertex {vertex} has {ring} neighbors, limit is {limit}"
            ),
            Self::TooFewVertices { remaining } => write!(
                f,
                "removing the vertex would leave {remaining} vertices, at least three are required"
            ),
            Self::TooFewTriangles { remaining } => write!(
                f,
                "removing the vertex would leave {remaining} triangles, at least one is required"
            ),
            Self::LockedVertex { vertex } => write!(
                f,
                "vertex {vertex} is pinned by a weight lock and cannot be removed"
            ),
            Self::KeyedVertex { vertex } => write!(
                f,
                "vertex {vertex} is animated by a mesh deform track and cannot be removed"
            ),
            Self::CorrectedVertex { vertex } => write!(
                f,
                "vertex {vertex} is corrected by a pose corrective shape and cannot be removed"
            ),
            Self::InsertedCorrectiveOffset { shape, triangle } => write!(
                f,
                "the corrective offsets of shape {shape} interpolated inside triangle {triangle} are not finite"
            ),
            Self::InsertedDeformOffset { triangle } => write!(
                f,
                "the deform offsets interpolated inside triangle {triangle} are not finite"
            ),
            Self::AmbiguousAttachment { slot, attachment } => write!(
                f,
                "slot {slot:?} contributes more than one attachment {attachment:?}"
            ),
            Self::InsertedWeightsUnnormalizable { triangle } => write!(
                f,
                "the weights interpolated inside triangle {triangle} cannot be normalized"
            ),
        }
    }
}

impl std::error::Error for MeshVertexEditError {}

/// Indices produced by one accepted vertex edit.
///
/// `vertex_remap[i]` is the new index of the old vertex `i`, or `None` when the
/// edit removed it. Insertions keep every old index, so their remap is the
/// identity and the appended vertex is not part of it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MeshVertexEditSummary {
    /// Vertex count after the edit.
    pub vertices: usize,
    /// Triangle count after the edit.
    pub triangles: usize,
    /// Explicit old-to-new vertex index remap.
    pub vertex_remap: Vec<Option<u16>>,
}

/// The mutable mesh payload of one attachment.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct MeshGeometry {
    pub(crate) vertices: Vec<Vec2>,
    pub(crate) uvs: Vec<Vec2>,
    pub(crate) triangles: Vec<[u16; 3]>,
    pub(crate) influences: Vec<MeshBoneInfluence>,
    pub(crate) locks: Vec<MeshBoneWeightLock>,
    correctives: Vec<MeshCorrectiveShape>,
}

type MeshLocation = (usize, usize, usize);

pub(crate) fn locate_mesh(
    document: &AnimDocument,
    slot: &SlotId,
    attachment: &AttachmentId,
) -> Result<MeshLocation, MeshVertexEditError> {
    if !document.slots.iter().any(|entry| &entry.id == slot) {
        return Err(MeshVertexEditError::UnknownSlot { slot: slot.clone() });
    }
    let mut found = None;
    for (skin_index, skin) in document.skins.iter().enumerate() {
        for (slot_index, slot_skin) in skin.slots.iter().enumerate() {
            if &slot_skin.slot != slot {
                continue;
            }
            for (attachment_index, entry) in slot_skin.attachments.iter().enumerate() {
                if &entry.id != attachment {
                    continue;
                }
                if found.is_some() {
                    return Err(MeshVertexEditError::AmbiguousAttachment {
                        slot: slot.clone(),
                        attachment: attachment.clone(),
                    });
                }
                found = Some((skin_index, slot_index, attachment_index));
            }
        }
    }
    found.ok_or_else(|| MeshVertexEditError::UnknownAttachment {
        slot: slot.clone(),
        attachment: attachment.clone(),
    })
}

pub(crate) fn read_geometry(
    document: &AnimDocument,
    location: MeshLocation,
    attachment: &AttachmentId,
) -> Result<MeshGeometry, MeshVertexEditError> {
    let kind = &document.skins[location.0].slots[location.1].attachments[location.2].kind;
    if let AttachmentKind::LinkedMesh { source, .. } = kind {
        return Err(MeshVertexEditError::LinkedMeshAttachment {
            attachment: attachment.clone(),
            source: source.clone(),
        });
    }
    let AttachmentKind::Mesh {
        vertices,
        uvs,
        triangles,
        bone_influences,
        bone_weight_locks,
        corrective_shapes,
        ..
    } = kind
    else {
        return Err(MeshVertexEditError::NotMesh {
            attachment: attachment.clone(),
        });
    };
    Ok(MeshGeometry {
        vertices: vertices.clone(),
        uvs: uvs.clone(),
        triangles: triangles.clone(),
        influences: bone_influences.clone(),
        locks: bone_weight_locks.clone(),
        correctives: corrective_shapes.clone(),
    })
}

pub(crate) fn write_geometry(
    document: &mut AnimDocument,
    location: MeshLocation,
    geometry: MeshGeometry,
) {
    let AttachmentKind::Mesh {
        vertices,
        uvs,
        triangles,
        bone_influences,
        bone_weight_locks,
        corrective_shapes,
        ..
    } = &mut document.skins[location.0].slots[location.1].attachments[location.2].kind
    else {
        unreachable!("the mesh location was checked before reading");
    };
    *vertices = geometry.vertices;
    *uvs = geometry.uvs;
    *triangles = geometry.triangles;
    *bone_influences = geometry.influences;
    *bone_weight_locks = geometry.locks;
    *corrective_shapes = geometry.correctives;
}

/// How one accepted geometry edit must be carried into bound deform tracks.
///
/// Each variant carries the post-edit rest geometry, because every bound track
/// records an exact copy of it and a stale binding is a document validation
/// error.
pub(crate) enum DeformUpdate {
    /// A rest vertex moved; offsets and keys are untouched.
    Move {
        vertices: Vec<Vec2>,
        triangles: Vec<[u16; 3]>,
    },
    /// Triangles were retriangulated without touching vertices, UVs or weights;
    /// every key and offset keeps its value.
    Retriangulate {
        vertices: Vec<Vec2>,
        triangles: Vec<[u16; 3]>,
    },
    /// One vertex was appended by splitting `triangle`; each key receives the
    /// barycentric interpolation of the corner offsets.
    Insert {
        vertices: Vec<Vec2>,
        triangles: Vec<[u16; 3]>,
        triangle: usize,
        corners: [u16; 3],
        barycentric: [f64; 3],
        new_vertex: u16,
    },
    /// One vertex was dropped; surviving offsets follow the index remap.
    Remove {
        vertices: Vec<Vec2>,
        triangles: Vec<[u16; 3]>,
        removed: u16,
    },
}

/// Reject removing a vertex that any bound deform track animates.
fn ensure_vertex_unkeyed(
    document: &AnimDocument,
    attachment: &AttachmentId,
    vertex: u16,
) -> Result<(), MeshVertexEditError> {
    for clip in &document.clips {
        for track in &clip.mesh_deform_tracks {
            if &track.attachment != attachment {
                continue;
            }
            if track
                .keys
                .iter()
                .any(|key| key.offsets.iter().any(|entry| entry.vertex == vertex))
            {
                return Err(MeshVertexEditError::KeyedVertex { vertex });
            }
        }
    }
    Ok(())
}

/// Carry one accepted edit into every deform track bound to the attachment.
///
/// Every track is cloned and rewritten before the first write, so a rejection
/// leaves every track and the mesh untouched. A track bound to another
/// attachment is never inspected.
pub(crate) fn update_deform_tracks(
    document: &mut AnimDocument,
    attachment: &AttachmentId,
    update: &DeformUpdate,
) -> Result<(), MeshVertexEditError> {
    let mut planned: Vec<(usize, usize, MeshDeformTrack)> = Vec::new();
    for (clip_index, clip) in document.clips.iter().enumerate() {
        for (track_index, track) in clip.mesh_deform_tracks.iter().enumerate() {
            if &track.attachment != attachment {
                continue;
            }
            planned.push((clip_index, track_index, updated_track(track, update)?));
        }
    }
    for (clip_index, track_index, track) in planned {
        document.clips[clip_index].mesh_deform_tracks[track_index] = track;
    }
    Ok(())
}

fn binding_of(vertices: &[Vec2], triangles: &[[u16; 3]]) -> MeshGeometryBinding {
    MeshGeometryBinding {
        vertices: vertices.to_vec(),
        triangles: triangles.to_vec(),
    }
}

fn updated_track(
    track: &MeshDeformTrack,
    update: &DeformUpdate,
) -> Result<MeshDeformTrack, MeshVertexEditError> {
    let mut next = track.clone();
    match update {
        DeformUpdate::Move {
            vertices,
            triangles,
        }
        | DeformUpdate::Retriangulate {
            vertices,
            triangles,
        } => {
            next.geometry = binding_of(vertices, triangles);
        }
        DeformUpdate::Insert {
            vertices,
            triangles,
            triangle,
            corners,
            barycentric,
            new_vertex,
        } => {
            next.geometry = binding_of(vertices, triangles);
            for key in &mut next.keys {
                let mut interpolated = Vec2::new(0.0, 0.0);
                for (corner, weight) in corners.iter().zip(barycentric) {
                    let found = key
                        .offsets
                        .binary_search_by_key(corner, |entry| entry.vertex);
                    if let Ok(position) = found {
                        let offset = key.offsets[position].offset;
                        interpolated.x += weight * offset.x;
                        interpolated.y += weight * offset.y;
                    }
                }
                if !(interpolated.x.is_finite() && interpolated.y.is_finite()) {
                    return Err(MeshVertexEditError::InsertedDeformOffset {
                        triangle: *triangle,
                    });
                }
                // A cell that interpolates to exactly zero is omitted: an
                // absent vertex already means a zero offset, so the sparse
                // canonical encoding stays unchanged for unaffected keys.
                if interpolated.x != 0.0 || interpolated.y != 0.0 {
                    // The new vertex is the highest index, so appending keeps
                    // the strictly increasing order the schema requires.
                    key.offsets.push(MeshVertexOffset {
                        vertex: *new_vertex,
                        offset: interpolated,
                    });
                }
            }
        }
        DeformUpdate::Remove {
            vertices,
            triangles,
            removed,
        } => {
            next.geometry = binding_of(vertices, triangles);
            let removed = usize::from(*removed);
            for key in &mut next.keys {
                key.offsets
                    .retain(|entry| usize::from(entry.vertex) != removed);
                for entry in &mut key.offsets {
                    if usize::from(entry.vertex) > removed {
                        entry.vertex -= 1;
                    }
                }
            }
        }
    }
    Ok(next)
}

/// Move one mesh vertex to `position`, preserving every other field.
///
/// `position` is attachment-local rig units and must be finite. UVs, bone
/// weights, triangle indices and every other vertex are untouched. The edit is
/// rejected with [`MeshVertexEditError::WouldFlipTriangle`] when an incident
/// triangle would become clockwise, collinear or non-finite, so the stored
/// winding stays valid.
///
/// # Errors
///
/// [`MeshVertexEditError::UnknownSlot`],
/// [`MeshVertexEditError::UnknownAttachment`], [`MeshVertexEditError::NotMesh`],
/// [`MeshVertexEditError::UnknownVertex`], [`MeshVertexEditError::NonFinitePosition`]
/// and [`MeshVertexEditError::WouldFlipTriangle`].
///
/// A `mesh_deform_tracks` entry bound to the same attachment records the new
/// rest vertex, so its exact geometry binding stays valid. Its keys and offsets
/// keep the values they had; the deformation is applied to the moved rest point.
pub fn move_mesh_vertex(
    document: &mut AnimDocument,
    slot: &SlotId,
    attachment: &AttachmentId,
    vertex: u16,
    position: Vec2,
) -> Result<MeshVertexEditSummary, MeshVertexEditError> {
    let location = locate_mesh(document, slot, attachment)?;
    let geometry = read_geometry(document, location, attachment)?;
    let (geometry, summary) = move_vertex(geometry, vertex, position)?;
    let update = DeformUpdate::Move {
        vertices: geometry.vertices.clone(),
        triangles: geometry.triangles.clone(),
    };
    update_deform_tracks(document, attachment, &update)?;
    write_geometry(document, location, geometry);
    Ok(summary)
}

fn move_vertex(
    mut geometry: MeshGeometry,
    vertex: u16,
    position: Vec2,
) -> Result<(MeshGeometry, MeshVertexEditSummary), MeshVertexEditError> {
    if !position.is_finite() {
        return Err(MeshVertexEditError::NonFinitePosition { position });
    }
    let index = usize::from(vertex);
    if index >= geometry.vertices.len() {
        return Err(MeshVertexEditError::UnknownVertex {
            vertex,
            vertices: geometry.vertices.len(),
        });
    }
    geometry.vertices[index] = position;
    for (triangle_index, triangle) in geometry.triangles.iter().enumerate() {
        if !triangle.contains(&vertex) {
            continue;
        }
        if !positive(triangle_cross(
            geometry.vertices[usize::from(triangle[0])],
            geometry.vertices[usize::from(triangle[1])],
            geometry.vertices[usize::from(triangle[2])],
        )) {
            return Err(MeshVertexEditError::WouldFlipTriangle {
                triangle: triangle_index,
            });
        }
    }
    let summary = MeshVertexEditSummary {
        vertices: geometry.vertices.len(),
        triangles: geometry.triangles.len(),
        vertex_remap: identity_remap(geometry.vertices.len()),
    };
    Ok((geometry, summary))
}

/// Insert one vertex strictly inside an existing triangle.
///
/// The new vertex is appended to `vertices`, so every existing vertex index is
/// preserved. Its UV and every bone weight are the barycentric interpolation of
/// the three triangle corners at `position`, clamped to `0..=1` and
/// renormalized across bones so the committed weights sum to 1. All other
/// vertices, UVs, weights, locks and triangles are untouched, and the new
/// vertex is not added to any persistent weight lock. The addressed triangle is
/// replaced by three counter-clockwise triangles that keep the winding valid.
/// Every corrective shape keeps its authored offsets, and the new vertex gets
/// the same barycentric interpolation of the corner offsets as a deform key.
///
/// # Errors
///
/// [`MeshVertexEditError::UnknownSlot`],
/// [`MeshVertexEditError::UnknownAttachment`], [`MeshVertexEditError::NotMesh`],
/// [`MeshVertexEditError::UnknownTriangle`], [`MeshVertexEditError::NonFinitePosition`],
/// [`MeshVertexEditError::VertexLimit`] and
/// [`MeshVertexEditError::OutsideTriangle`] for a point on or outside the
/// triangle (including an edge, which would create a degenerate triangle), and
/// [`MeshVertexEditError::InsertedWeightsUnnormalizable`] when the interpolated
/// weights cannot be normalized, and
/// [`MeshVertexEditError::InsertedDeformOffset`] when a bound track cannot
/// interpolate finite offsets, and
/// [`MeshVertexEditError::InsertedCorrectiveOffset`] for the same failure in a
/// corrective shape.
pub fn insert_mesh_vertex(
    document: &mut AnimDocument,
    slot: &SlotId,
    attachment: &AttachmentId,
    triangle: usize,
    position: Vec2,
) -> Result<MeshVertexEditSummary, MeshVertexEditError> {
    let location = locate_mesh(document, slot, attachment)?;
    let geometry = read_geometry(document, location, attachment)?;
    let (geometry, summary, update) = insert_vertex(geometry, triangle, position)?;
    update_deform_tracks(document, attachment, &update)?;
    write_geometry(document, location, geometry);
    Ok(summary)
}

fn insert_vertex(
    mut geometry: MeshGeometry,
    triangle_index: usize,
    position: Vec2,
) -> Result<(MeshGeometry, MeshVertexEditSummary, DeformUpdate), MeshVertexEditError> {
    if !position.is_finite() {
        return Err(MeshVertexEditError::NonFinitePosition { position });
    }
    if triangle_index >= geometry.triangles.len() {
        return Err(MeshVertexEditError::UnknownTriangle {
            triangle: triangle_index,
            triangles: geometry.triangles.len(),
        });
    }
    if geometry.vertices.len() >= MAX_MESH_VERTICES {
        return Err(MeshVertexEditError::VertexLimit {
            limit: MAX_MESH_VERTICES,
        });
    }

    let triangle = geometry.triangles[triangle_index];
    let a = geometry.vertices[usize::from(triangle[0])];
    let b = geometry.vertices[usize::from(triangle[1])];
    let c = geometry.vertices[usize::from(triangle[2])];
    let denominator = triangle_cross(a, b, c);
    if !positive(denominator) {
        return Err(MeshVertexEditError::OutsideTriangle {
            triangle: triangle_index,
        });
    }
    let weight_a = triangle_cross(b, c, position) / denominator;
    let weight_b = triangle_cross(c, a, position) / denominator;
    let weight_c = triangle_cross(a, b, position) / denominator;
    if !(weight_a.is_finite() && weight_b.is_finite() && weight_c.is_finite())
        || !(positive(weight_a) && positive(weight_b) && positive(weight_c))
    {
        return Err(MeshVertexEditError::OutsideTriangle {
            triangle: triangle_index,
        });
    }

    let new_vertex =
        u16::try_from(geometry.vertices.len()).map_err(|_| MeshVertexEditError::VertexLimit {
            limit: MAX_MESH_VERTICES,
        })?;
    let uv = interpolate_vec2(
        geometry.uvs[usize::from(triangle[0])],
        geometry.uvs[usize::from(triangle[1])],
        geometry.uvs[usize::from(triangle[2])],
        weight_a,
        weight_b,
        weight_c,
    );
    // Interpolate every bone weight first, then clamp and renormalize the whole
    // column at once. Clamping each bone on its own could push the vertex sum
    // away from 1 and leave the mesh unloadable, so the committed weights always
    // satisfy the schema contract instead of relying on validation to reject.
    let mut interpolated: Vec<f64> = Vec::with_capacity(geometry.influences.len());
    for influence in &geometry.influences {
        let weight = weight_a * influence.weights[usize::from(triangle[0])]
            + weight_b * influence.weights[usize::from(triangle[1])]
            + weight_c * influence.weights[usize::from(triangle[2])];
        if weight.is_finite() {
            interpolated.push(weight.clamp(0.0, 1.0));
        } else {
            return Err(MeshVertexEditError::InsertedWeightsUnnormalizable {
                triangle: triangle_index,
            });
        }
    }
    let total: f64 = interpolated.iter().sum();
    // A rigid mesh has no weight column to normalize.
    if !interpolated.is_empty() && (!positive(total) || !total.is_finite()) {
        return Err(MeshVertexEditError::InsertedWeightsUnnormalizable {
            triangle: triangle_index,
        });
    }
    geometry.vertices.push(position);
    geometry
        .uvs
        .push(Vec2::new(uv.x.clamp(0.0, 1.0), uv.y.clamp(0.0, 1.0)));
    for (influence, weight) in geometry.influences.iter_mut().zip(&interpolated) {
        influence.weights.push(weight / total);
    }
    // Corrective offsets name vertices by index and the new vertex is appended,
    // so every authored offset keeps its index. The new vertex gets the same
    // barycentric interpolation the deform tracks use, so a corrected region
    // stays continuous; a zero neighbourhood stays omitted, which is the same
    // authored state as a zero offset.
    for (shape_index, shape) in geometry.correctives.iter_mut().enumerate() {
        let mut corrective = Vec2::new(0.0, 0.0);
        for (corner, weight) in triangle.iter().zip([weight_a, weight_b, weight_c]) {
            if let Some(entry) = shape.offsets.iter().find(|entry| entry.vertex == *corner) {
                corrective.x += weight * entry.offset.x;
                corrective.y += weight * entry.offset.y;
            }
        }
        if !(corrective.x.is_finite() && corrective.y.is_finite()) {
            return Err(MeshVertexEditError::InsertedCorrectiveOffset {
                shape: shape_index,
                triangle: triangle_index,
            });
        }
        if corrective.x != 0.0 || corrective.y != 0.0 {
            // The new vertex has the highest index, so appending keeps the
            // strictly increasing order the schema requires.
            shape.offsets.push(MeshVertexOffset {
                vertex: new_vertex,
                offset: corrective,
            });
        }
    }

    let split = [
        [triangle[0], triangle[1], new_vertex],
        [triangle[1], triangle[2], new_vertex],
        [triangle[2], triangle[0], new_vertex],
    ];
    for triangle in split {
        if !positive(triangle_cross(
            geometry.vertices[usize::from(triangle[0])],
            geometry.vertices[usize::from(triangle[1])],
            geometry.vertices[usize::from(triangle[2])],
        )) {
            return Err(MeshVertexEditError::OutsideTriangle {
                triangle: triangle_index,
            });
        }
    }
    geometry.triangles[triangle_index] = split[0];
    geometry.triangles.push(split[1]);
    geometry.triangles.push(split[2]);

    let summary = MeshVertexEditSummary {
        vertices: geometry.vertices.len(),
        triangles: geometry.triangles.len(),
        vertex_remap: identity_remap(geometry.vertices.len() - 1),
    };
    let update = DeformUpdate::Insert {
        vertices: geometry.vertices.clone(),
        triangles: geometry.triangles.clone(),
        triangle: triangle_index,
        corners: triangle,
        barycentric: [weight_a, weight_b, weight_c],
        new_vertex,
    };
    Ok((geometry, summary, update))
}

/// Remove one vertex and retriangulate only its one-ring hole.
///
/// The incident triangles are replaced by a local retriangulation of the ring
/// polygon they leave behind. Every unaffected triangle keeps its data and its
/// indices go through an explicit remap: indices above the removed vertex shift
/// down by one, indices below stay. UVs, every bone weight and every persistent
/// `bone_weight_locks` index set for the removed vertex are dropped from the
/// same index, so the remaining weights and lock cells are unchanged. Surviving
/// corrective offsets follow the same remap, which keeps every shape's sparse
/// order valid.
///
/// A vertex pinned by any persistent weight lock is rejected instead of being
/// removed and unlocked. A vertex corrected by any pose corrective shape is
/// rejected the same way, because dropping its offset would silently change the
/// authored correction.
///
/// Supported topology is one manifold fan around the vertex: an interior
/// vertex whose incident triangles form one closed cycle, or a boundary vertex
/// whose incident triangles form one open chain. The hole polygon must be
/// simple and ear-clippable in counter-clockwise order.
///
/// # Errors
///
/// [`MeshVertexEditError::UnknownSlot`],
/// [`MeshVertexEditError::UnknownAttachment`], [`MeshVertexEditError::NotMesh`],
/// [`MeshVertexEditError::UnknownVertex`],
/// [`MeshVertexEditError::UnreferencedVertex`],
/// [`MeshVertexEditError::NonManifoldRing`] for more than one fan, a ring edge
/// shared with a non-incident triangle, or duplicate ring edges,
/// [`MeshVertexEditError::UnretriangulatableRing`] for a self-intersecting or
/// non-ear-clippable ring, [`MeshVertexEditError::RingTooLarge`],
/// [`MeshVertexEditError::TooFewVertices`] and
/// [`MeshVertexEditError::TooFewTriangles`], and
/// [`MeshVertexEditError::LockedVertex`] for a vertex a persistent lock pins,
/// [`MeshVertexEditError::KeyedVertex`] for a vertex any bound mesh deform
/// track animates, and [`MeshVertexEditError::CorrectedVertex`] for a vertex any
/// corrective shape corrects. Surviving offsets in bound tracks and corrective
/// shapes follow the same index remap as the vertices and triangles.
pub fn remove_mesh_vertex(
    document: &mut AnimDocument,
    slot: &SlotId,
    attachment: &AttachmentId,
    vertex: u16,
) -> Result<MeshVertexEditSummary, MeshVertexEditError> {
    let location = locate_mesh(document, slot, attachment)?;
    let geometry = read_geometry(document, location, attachment)?;
    // Keyed protection runs before the retriangulation so an animated vertex
    // reports the reason an author can act on.
    ensure_vertex_unkeyed(document, attachment, vertex)?;
    let (geometry, summary, update) = remove_vertex(geometry, vertex)?;
    update_deform_tracks(document, attachment, &update)?;
    write_geometry(document, location, geometry);
    Ok(summary)
}

fn remove_vertex(
    mut geometry: MeshGeometry,
    vertex: u16,
) -> Result<(MeshGeometry, MeshVertexEditSummary, DeformUpdate), MeshVertexEditError> {
    let index = usize::from(vertex);
    if index >= geometry.vertices.len() {
        return Err(MeshVertexEditError::UnknownVertex {
            vertex,
            vertices: geometry.vertices.len(),
        });
    }
    let incident: Vec<usize> = geometry
        .triangles
        .iter()
        .enumerate()
        .filter(|(_, triangle)| triangle.contains(&vertex))
        .map(|(triangle_index, _)| triangle_index)
        .collect();
    if incident.is_empty() {
        return Err(MeshVertexEditError::UnreferencedVertex { vertex });
    }
    if geometry.vertices.len() <= 3 {
        return Err(MeshVertexEditError::TooFewVertices {
            remaining: geometry.vertices.len() - 1,
        });
    }
    if incident.len() == geometry.triangles.len() {
        return Err(MeshVertexEditError::TooFewTriangles { remaining: 0 });
    }
    // The ring has at most one more neighbour than there are incident
    // triangles, so this bound settles the large-ring case before the quadratic
    // simplicity test and ear clipping allocate work for it.
    if incident.len() > MAX_VERTEX_RING {
        return Err(MeshVertexEditError::RingTooLarge {
            vertex,
            ring: incident.len() + 1,
            limit: MAX_VERTEX_RING,
        });
    }
    if geometry.locks.iter().any(|lock| {
        lock.vertices
            .iter()
            .any(|entry| *entry == u32::from(vertex))
    }) {
        return Err(MeshVertexEditError::LockedVertex { vertex });
    }
    // A corrective offset names the removed vertex by index, so dropping it
    // would silently change the authored correction. The removal is rejected
    // instead, mirroring the keyed-vertex rule; surviving offsets follow the
    // remap below.
    if geometry
        .correctives
        .iter()
        .any(|shape| shape.offsets.iter().any(|entry| entry.vertex == vertex))
    {
        return Err(MeshVertexEditError::CorrectedVertex { vertex });
    }
    let incident_set: HashSet<usize> = incident.iter().copied().collect();

    let mut outgoing: HashMap<u16, u16> = HashMap::with_capacity(incident.len());
    let mut incoming: HashSet<u16> = HashSet::with_capacity(incident.len());
    for &triangle_index in &incident {
        let triangle = geometry.triangles[triangle_index];
        let position = triangle
            .iter()
            .position(|&entry| entry == vertex)
            .expect("the incident triangle contains the vertex");
        let from = triangle[(position + 1) % 3];
        let to = triangle[(position + 2) % 3];
        if outgoing.insert(from, to).is_some() {
            return Err(MeshVertexEditError::NonManifoldRing { vertex });
        }
        if !incoming.insert(to) {
            return Err(MeshVertexEditError::NonManifoldRing { vertex });
        }
    }

    let mut chain_starts: Vec<u16> = outgoing
        .keys()
        .copied()
        .filter(|source| !incoming.contains(source))
        .collect();
    let start = match chain_starts.len() {
        0 => *outgoing
            .keys()
            .min()
            .expect("at least one incident triangle provides a ring edge"),
        1 => chain_starts.pop().expect("one chain start"),
        _ => return Err(MeshVertexEditError::NonManifoldRing { vertex }),
    };

    let mut ring = vec![start];
    let mut current = start;
    let mut closed = false;
    while let Some(&next) = outgoing.get(&current) {
        if next == start {
            closed = true;
            break;
        }
        if ring.len() > incident.len() || ring.contains(&next) {
            return Err(MeshVertexEditError::NonManifoldRing { vertex });
        }
        ring.push(next);
        current = next;
    }
    let expected = if closed {
        incident.len()
    } else {
        incident.len() + 1
    };
    if ring.len() != expected {
        return Err(MeshVertexEditError::NonManifoldRing { vertex });
    }
    if ring.len() > MAX_VERTEX_RING {
        return Err(MeshVertexEditError::RingTooLarge {
            vertex,
            ring: ring.len(),
            limit: MAX_VERTEX_RING,
        });
    }

    // A ring edge may keep at most one triangle on its far side: exactly one is
    // the normal manifold case, two or more would make the edge non-manifold.
    let mut remaining_edges: HashMap<(u16, u16), usize> = HashMap::new();
    for (triangle_index, triangle) in geometry.triangles.iter().enumerate() {
        if incident_set.contains(&triangle_index) {
            continue;
        }
        for edge in 0..3 {
            let pair = ordered_edge(triangle[edge], triangle[(edge + 1) % 3]);
            *remaining_edges.entry(pair).or_default() += 1;
        }
    }
    for positions in 0..ring.len() {
        let pair = ordered_edge(ring[positions], ring[(positions + 1) % ring.len()]);
        if remaining_edges.get(&pair).copied().unwrap_or(0) > 1 {
            return Err(MeshVertexEditError::NonManifoldRing { vertex });
        }
    }

    let ring_points: Vec<Vec2> = ring
        .iter()
        .map(|entry| geometry.vertices[usize::from(*entry)])
        .collect();
    if !is_simple_polygon(&ring_points) {
        return Err(MeshVertexEditError::UnretriangulatableRing { vertex });
    }
    let hole = triangulate_ring(&ring_points, &ring)
        .ok_or(MeshVertexEditError::UnretriangulatableRing { vertex })?;

    let remap = |old: u16| -> Option<u16> {
        if old == vertex {
            None
        } else if old < vertex {
            Some(old)
        } else {
            Some(old - 1)
        }
    };
    let mut triangles = Vec::with_capacity(geometry.triangles.len() - incident.len() + hole.len());
    for (triangle_index, triangle) in geometry.triangles.iter().enumerate() {
        if incident_set.contains(&triangle_index) {
            continue;
        }
        let mut mapped = [0u16; 3];
        for (slot, old) in mapped.iter_mut().zip(triangle.iter()) {
            *slot = remap(*old).expect("a retained triangle cannot reference the removed vertex");
        }
        triangles.push(mapped);
    }
    for triangle in &hole {
        let mut mapped = [0u16; 3];
        for (slot, old) in mapped.iter_mut().zip(triangle.iter()) {
            *slot = remap(*old).expect("the hole ring excludes the removed vertex");
        }
        triangles.push(mapped);
    }
    if triangles.is_empty() {
        return Err(MeshVertexEditError::TooFewTriangles { remaining: 0 });
    }

    geometry.vertices.remove(index);
    geometry.uvs.remove(index);
    for influence in &mut geometry.influences {
        influence.weights.remove(index);
    }
    geometry.triangles = triangles;
    // Locks name vertices by index, so they follow the same explicit remap as
    // the weights. A lock that loses its last vertex would be invalid under the
    // schema contract, so the whole empty row is dropped; every surviving lock
    // keeps its bone identity and the exact locked cells it had before.
    let removed = u32::try_from(index).expect("mesh indices fit u32");
    for lock in &mut geometry.locks {
        lock.vertices = lock
            .vertices
            .iter()
            .filter(|entry| **entry != removed)
            .map(|entry| if *entry > removed { entry - 1 } else { *entry })
            .collect();
    }
    geometry.locks.retain(|lock| !lock.vertices.is_empty());
    // Corrective offsets name vertices the same way the weights do. The removed
    // vertex cannot appear here (that is rejected above), so the surviving
    // offsets only need the same monotonic index remap, which keeps every
    // shape's strictly increasing order.
    for shape in &mut geometry.correctives {
        shape.offsets.retain(|entry| entry.vertex != vertex);
        for entry in &mut shape.offsets {
            if entry.vertex > vertex {
                entry.vertex -= 1;
            }
        }
    }

    let summary = MeshVertexEditSummary {
        vertices: geometry.vertices.len(),
        triangles: geometry.triangles.len(),
        vertex_remap: remove_remap(index, geometry.vertices.len() + 1),
    };
    let update = DeformUpdate::Remove {
        vertices: geometry.vertices.clone(),
        triangles: geometry.triangles.clone(),
        removed: vertex,
    };
    Ok((geometry, summary, update))
}

fn identity_remap(vertices: usize) -> Vec<Option<u16>> {
    (0..vertices)
        .map(|index| Some(u16::try_from(index).expect("mesh indices fit u16")))
        .collect()
}

/// Explicit old-to-new remap for removing `removed` from `old_count` vertices.
fn remove_remap(removed: usize, old_count: usize) -> Vec<Option<u16>> {
    (0..old_count)
        .map(|old| {
            if old == removed {
                None
            } else if old < removed {
                Some(u16::try_from(old).expect("mesh indices fit u16"))
            } else {
                Some(u16::try_from(old - 1).expect("mesh indices fit u16"))
            }
        })
        .collect()
}

pub(crate) fn ordered_edge(a: u16, b: u16) -> (u16, u16) {
    if a < b { (a, b) } else { (b, a) }
}

/// Strict positivity that rejects `NaN` as well as zero and negatives.
pub(crate) fn positive(value: f64) -> bool {
    value > 0.0
}

fn interpolate_vec2(a: Vec2, b: Vec2, c: Vec2, wa: f64, wb: f64, wc: f64) -> Vec2 {
    Vec2::new(
        wa * a.x + wb * b.x + wc * c.x,
        wa * a.y + wb * b.y + wc * c.y,
    )
}

/// Twice the signed area of triangle `(a, b, c)`, scaled to stay finite.
///
/// The sign is the orientation: positive is counter-clockwise. Edge vectors are
/// scaled by their largest component before the cross product so huge finite
/// coordinates cannot overflow into a misleading sign.
pub(crate) fn triangle_cross(a: Vec2, b: Vec2, c: Vec2) -> f64 {
    let ab_x = b.x - a.x;
    let ab_y = b.y - a.y;
    let ac_x = c.x - a.x;
    let ac_y = c.y - a.y;
    let scale = ab_x.abs().max(ab_y.abs()).max(ac_x.abs()).max(ac_y.abs());
    if !positive(scale) {
        return 0.0;
    }
    (ab_x / scale) * (ac_y / scale) - (ab_y / scale) * (ac_x / scale)
}

fn polygon_signed_area(points: &[Vec2]) -> f64 {
    if points.len() < 3 {
        return 0.0;
    }
    // Translate to the first point and scale by the largest offset before the
    // shoelace sum. Large absolute coordinates would otherwise cancel or
    // overflow and could reverse the sign that chooses the clipping order.
    let origin = points[0];
    let scale = points.iter().fold(0.0_f64, |largest, point| {
        largest
            .max((point.x - origin.x).abs())
            .max((point.y - origin.y).abs())
    });
    if !positive(scale) || !scale.is_finite() {
        return 0.0;
    }
    let mut total = 0.0;
    for index in 0..points.len() {
        let current = points[index];
        let next = points[(index + 1) % points.len()];
        let current_x = (current.x - origin.x) / scale;
        let current_y = (current.y - origin.y) / scale;
        let next_x = (next.x - origin.x) / scale;
        let next_y = (next.y - origin.y) / scale;
        total += current_x * next_y - next_x * current_y;
    }
    total / 2.0 * scale * scale
}

/// Whether `p` lies strictly inside the counter-clockwise triangle `(a, b, c)`.
fn point_strictly_inside(p: Vec2, a: Vec2, b: Vec2, c: Vec2) -> bool {
    triangle_cross(a, b, p) > 0.0 && triangle_cross(b, c, p) > 0.0 && triangle_cross(c, a, p) > 0.0
}

/// Whether two closed segments cross properly.
pub(crate) fn segments_cross(p1: Vec2, p2: Vec2, p3: Vec2, p4: Vec2) -> bool {
    let d1 = triangle_cross(p3, p4, p1);
    let d2 = triangle_cross(p3, p4, p2);
    let d3 = triangle_cross(p1, p2, p3);
    let d4 = triangle_cross(p1, p2, p4);
    ((d1 > 0.0 && d2 < 0.0) || (d1 < 0.0 && d2 > 0.0))
        && ((d3 > 0.0 && d4 < 0.0) || (d3 < 0.0 && d4 > 0.0))
}

/// Whether the ring polygon has no crossing between non-adjacent edges.
pub(crate) fn is_simple_polygon(points: &[Vec2]) -> bool {
    let count = points.len();
    if count < 3 {
        return false;
    }
    for first in 0..count {
        let a1 = points[first];
        let a2 = points[(first + 1) % count];
        for second in (first + 1)..count {
            if second == first || second == (first + 1) % count || (second + 1) % count == first {
                continue;
            }
            if segments_cross(a1, a2, points[second], points[(second + 1) % count]) {
                return false;
            }
        }
    }
    true
}

/// Ear-clip a simple ring polygon into counter-clockwise triangles.
///
/// `ring` holds the old vertex indices in polygon order and `points` holds
/// their coordinates. Returns `None` when the polygon has no ear or produces a
/// non-positive triangle, which keeps invalid winding out of the document.
fn triangulate_ring(points: &[Vec2], ring: &[u16]) -> Option<Vec<[u16; 3]>> {
    let count = points.len();
    if count < 3 || ring.len() != count {
        return None;
    }
    if points.iter().any(|point| !point.is_finite()) {
        return None;
    }
    let area = polygon_signed_area(points);
    if !area.is_finite() || area == 0.0 {
        return None;
    }
    let mut order: Vec<usize> = (0..count).collect();
    if area < 0.0 {
        order.reverse();
    }
    let mut triangles = Vec::with_capacity(count - 2);
    while order.len() > 3 {
        let live = order.len();
        let mut clipped = false;
        for position in 0..live {
            let previous = (position + live - 1) % live;
            let next = (position + 1) % live;
            let a = points[order[previous]];
            let b = points[order[position]];
            let c = points[order[next]];
            if !positive(triangle_cross(a, b, c)) {
                continue;
            }
            let blocked = order.iter().enumerate().any(|(other, &index)| {
                other != previous
                    && other != position
                    && other != next
                    && point_strictly_inside(points[index], a, b, c)
            });
            if blocked {
                continue;
            }
            triangles.push([
                ring[order[previous]],
                ring[order[position]],
                ring[order[next]],
            ]);
            order.remove(position);
            clipped = true;
            break;
        }
        if !clipped {
            return None;
        }
    }
    let [first, second, third] = [order[0], order[1], order[2]];
    if !positive(triangle_cross(points[first], points[second], points[third])) {
        return None;
    }
    triangles.push([ring[first], ring[second], ring[third]]);
    Some(triangles)
}
