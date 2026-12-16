//! Atomic diagonal flips for textured mesh attachments.
//!
//! A flip rewrites only the triangle index array: two triangles that share one
//! interior edge are replaced by the two triangles across the quad's other
//! diagonal. Vertex order, `vertices`, `uvs`, every `bone_influences` column and
//! every `bone_weight_locks` row stay byte-for-byte unchanged, because a flip
//! never adds, drops or reorders a vertex.
//!
//! The flip is only accepted when it keeps the stored topology sound:
//!
//! - the edge must be shared by exactly two triangles that traverse it in
//!   opposite directions, so a boundary edge (one triangle), a non-manifold edge
//!   (three or more) or an inconsistently wound pair is rejected;
//! - the quad `c, a, d, b` around the edge must be a simple polygon;
//! - both new triangles must keep a strictly positive counter-clockwise winding,
//!   which rejects degenerate and non-convex quads;
//! - the new diagonal must not cross another retained mesh edge and must not
//!   already exist elsewhere in the mesh, so an intersecting flip is rejected.
//!
//! A bound `mesh_deform_tracks` entry records the exact rest geometry, so its
//! binding is rewritten with the new triangle list in the same atomic step.
//! Keys and offsets are never touched: a flip introduces no vertex and the
//! sparse offset encoding keeps addressing the same stable indices.
//!
//! Every check runs on a clone of the mesh payload and the tracks are staged
//! before the first write, so a rejection leaves the document unchanged.

use std::fmt;

use avengine_animator_schema::{AnimDocument, AttachmentId, SlotId};

use crate::mesh_vertex_edit::{
    DeformUpdate, MeshGeometry, is_simple_polygon, locate_mesh, ordered_edge, positive,
    read_geometry, segments_cross, triangle_cross, update_deform_tracks, write_geometry,
};

/// Rejection reasons for a mesh diagonal flip.
///
/// Every variant rejects the whole edit; an error never leaves a partially
/// retriangulated mesh in the document.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum MeshDiagonalEditError {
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
    /// The edge names the same vertex twice.
    DegenerateEdge { edge: [u16; 2] },
    /// One endpoint does not address the mesh `vertices` array.
    UnknownVertex { vertex: u16, vertices: usize },
    /// Only one triangle uses the edge, so it lies on the mesh boundary.
    BoundaryEdge { edge: [u16; 2] },
    /// More than two triangles use the edge, or both agree on its direction.
    NonManifoldEdge { edge: [u16; 2] },
    /// The quad around the edge is self-intersecting.
    SelfIntersectingQuad { edge: [u16; 2] },
    /// A new triangle would be clockwise, collinear or non-finite.
    NonConvexQuad { edge: [u16; 2] },
    /// The new diagonal crosses another retained mesh edge.
    IntersectingFlip { edge: [u16; 2] },
    /// The new diagonal is already an edge elsewhere in the mesh.
    ExistingDiagonal { edge: [u16; 2] },
    /// More than one mesh attachment matched the slot and attachment id.
    AmbiguousAttachment {
        slot: SlotId,
        attachment: AttachmentId,
    },
}

impl fmt::Display for MeshDiagonalEditError {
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
            Self::DegenerateEdge { edge } => {
                write!(
                    f,
                    "edge ({}, {}) must join two distinct vertices",
                    edge[0], edge[1]
                )
            }
            Self::UnknownVertex { vertex, vertices } => {
                write!(f, "vertex {vertex} is out of range for {vertices} vertices")
            }
            Self::BoundaryEdge { edge } => write!(
                f,
                "edge ({}, {}) borders the mesh and has no interior diagonal to flip",
                edge[0], edge[1]
            ),
            Self::NonManifoldEdge { edge } => write!(
                f,
                "edge ({}, {}) is not shared by exactly two oppositely wound triangles",
                edge[0], edge[1]
            ),
            Self::SelfIntersectingQuad { edge } => write!(
                f,
                "the quad around edge ({}, {}) is self-intersecting",
                edge[0], edge[1]
            ),
            Self::NonConvexQuad { edge } => write!(
                f,
                "flipping edge ({}, {}) would leave a clockwise, collinear or non-finite triangle",
                edge[0], edge[1]
            ),
            Self::IntersectingFlip { edge } => write!(
                f,
                "the diagonal created by flipping edge ({}, {}) crosses another mesh edge",
                edge[0], edge[1]
            ),
            Self::ExistingDiagonal { edge } => write!(
                f,
                "the diagonal ({}, {}) created by the flip is already a mesh edge",
                edge[0], edge[1]
            ),
            Self::AmbiguousAttachment { slot, attachment } => write!(
                f,
                "slot {slot:?} contributes more than one attachment {attachment:?}"
            ),
        }
    }
}

impl std::error::Error for MeshDiagonalEditError {}

/// Result of one accepted diagonal flip.
///
/// Both diagonals are ordered small-to-large so a caller can compare them
/// without knowing which triangle supplied which endpoint.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MeshDiagonalFlipSummary {
    /// Vertex count after the flip; a flip never changes it.
    pub vertices: usize,
    /// Triangle count after the flip; a flip never changes it.
    pub triangles: usize,
    /// The edge that was removed.
    pub removed_edge: [u16; 2],
    /// The edge that replaced it.
    pub added_edge: [u16; 2],
}

/// The two triangles and the quad a flip touches.
struct Quad {
    first: usize,
    second: usize,
    /// Shared edge endpoints in the order the first triangle traverses.
    a: u16,
    b: u16,
    /// Apex opposite the shared edge in the first triangle.
    c: u16,
    /// Apex opposite the shared edge in the second triangle.
    d: u16,
}

fn direction(triangle: [u16; 3], from: u16, to: u16) -> bool {
    let position = triangle
        .iter()
        .position(|&entry| entry == from)
        .expect("the triangle contains the endpoint");
    triangle[(position + 1) % 3] == to
}

/// Apex of `triangle` opposite its shared edge `a, b`.
fn apex(triangle: [u16; 3], a: u16, b: u16) -> u16 {
    triangle
        .iter()
        .copied()
        .find(|&entry| entry != a && entry != b)
        .expect("a triangle holds a third vertex")
}

fn find_quad(
    triangles: &[[u16; 3]],
    edge: [u16; 2],
    vertices: usize,
) -> Result<Quad, MeshDiagonalEditError> {
    if edge[0] == edge[1] {
        return Err(MeshDiagonalEditError::DegenerateEdge { edge });
    }
    for endpoint in edge {
        if usize::from(endpoint) >= vertices {
            return Err(MeshDiagonalEditError::UnknownVertex {
                vertex: endpoint,
                vertices,
            });
        }
    }
    let mut incident = Vec::with_capacity(2);
    for (index, triangle) in triangles.iter().enumerate() {
        if triangle.contains(&edge[0]) && triangle.contains(&edge[1]) {
            incident.push(index);
        }
    }
    match incident.len() {
        0 | 1 => return Err(MeshDiagonalEditError::BoundaryEdge { edge }),
        // A duplicate triangle pair would also land here; the winding check
        // below rejects it because both copies traverse the edge the same way.
        2 => {}
        _ => return Err(MeshDiagonalEditError::NonManifoldEdge { edge }),
    }
    let (first, second) = (incident[0], incident[1]);
    let forward_first = direction(triangles[first], edge[0], edge[1]);
    let forward_second = direction(triangles[second], edge[0], edge[1]);
    if forward_first == forward_second {
        return Err(MeshDiagonalEditError::NonManifoldEdge { edge });
    }
    let (first, second, a, b) = if forward_first {
        (first, second, edge[0], edge[1])
    } else {
        (second, first, edge[0], edge[1])
    };
    Ok(Quad {
        first,
        second,
        a,
        b,
        c: apex(triangles[first], a, b),
        d: apex(triangles[second], a, b),
    })
}

fn flip(
    mut geometry: MeshGeometry,
    edge: [u16; 2],
) -> Result<(MeshGeometry, MeshDiagonalFlipSummary, DeformUpdate), MeshDiagonalEditError> {
    let quad = find_quad(&geometry.triangles, edge, geometry.vertices.len())?;
    let point = |vertex: u16| geometry.vertices[usize::from(vertex)];
    let (pa, pb, pc, pd) = (point(quad.a), point(quad.b), point(quad.c), point(quad.d));
    // Boundary order of the two triangles: c -> a -> d -> b -> c.
    if !is_simple_polygon(&[pc, pa, pd, pb]) {
        return Err(MeshDiagonalEditError::SelfIntersectingQuad { edge });
    }
    // The new diagonal splits the quad into exactly these two triangles, kept
    // in the original slots so unaffected triangle indices stay stable.
    let replacement = [[quad.c, quad.a, quad.d], [quad.d, quad.b, quad.c]];
    if !positive(triangle_cross(pc, pa, pd)) || !positive(triangle_cross(pd, pb, pc)) {
        return Err(MeshDiagonalEditError::NonConvexQuad { edge });
    }

    let added = ordered_edge(quad.c, quad.d);
    let added_array = [added.0, added.1];
    for (index, triangle) in geometry.triangles.iter().enumerate() {
        if index == quad.first || index == quad.second {
            continue;
        }
        for corner in 0..3 {
            let from = triangle[corner];
            let to = triangle[(corner + 1) % 3];
            if ordered_edge(from, to) == added {
                return Err(MeshDiagonalEditError::ExistingDiagonal { edge: added_array });
            }
            if segments_cross(pc, pd, point(from), point(to)) {
                return Err(MeshDiagonalEditError::IntersectingFlip { edge });
            }
        }
    }

    geometry.triangles[quad.first] = replacement[0];
    geometry.triangles[quad.second] = replacement[1];
    let summary = MeshDiagonalFlipSummary {
        vertices: geometry.vertices.len(),
        triangles: geometry.triangles.len(),
        removed_edge: [
            ordered_edge(quad.a, quad.b).0,
            ordered_edge(quad.a, quad.b).1,
        ],
        added_edge: added_array,
    };
    let update = DeformUpdate::Retriangulate {
        vertices: geometry.vertices.clone(),
        triangles: geometry.triangles.clone(),
    };
    Ok((geometry, summary, update))
}

/// Flip one interior mesh diagonal.
///
/// `edge` names the two endpoints of an existing interior edge. The two
/// triangles that share it are replaced by the two triangles across the quad's
/// other diagonal, in the same triangle slots. `vertices`, `uvs`, every bone
/// weight column and every persistent weight lock are untouched, so stable
/// vertex identity and sparse animation indices do not move.
///
/// # Errors
///
/// [`MeshDiagonalEditError::UnknownSlot`],
/// [`MeshDiagonalEditError::UnknownAttachment`], [`MeshDiagonalEditError::NotMesh`],
/// [`MeshDiagonalEditError::LinkedMeshAttachment`],
/// [`MeshDiagonalEditError::DegenerateEdge`], [`MeshDiagonalEditError::UnknownVertex`],
/// [`MeshDiagonalEditError::BoundaryEdge`] for an edge used by fewer than two
/// triangles, [`MeshDiagonalEditError::NonManifoldEdge`] for more than two uses
/// or two triangles that agree on the edge direction,
/// [`MeshDiagonalEditError::SelfIntersectingQuad`],
/// [`MeshDiagonalEditError::NonConvexQuad`] for a degenerate or concave quad,
/// [`MeshDiagonalEditError::IntersectingFlip`] when the new diagonal crosses
/// another edge, and [`MeshDiagonalEditError::ExistingDiagonal`] when the new
/// diagonal already exists elsewhere in the mesh.
///
/// Every bound `mesh_deform_tracks` entry records the new triangle list, and the
/// whole edit is rejected atomically when any check fails.
pub fn flip_mesh_diagonal(
    document: &mut AnimDocument,
    slot: &SlotId,
    attachment: &AttachmentId,
    edge: [u16; 2],
) -> Result<MeshDiagonalFlipSummary, MeshDiagonalEditError> {
    let location = locate_mesh(document, slot, attachment)
        .map_err(|error| translate(error, slot, attachment))?;
    let geometry = read_geometry(document, location, attachment)
        .map_err(|error| translate(error, slot, attachment))?;
    let (geometry, summary, update) = flip(geometry, edge)?;
    update_deform_tracks(document, attachment, &update)
        .map_err(|error| translate(error, slot, attachment))?;
    write_geometry(document, location, geometry);
    Ok(summary)
}

/// Reuse the vertex-edit lookup diagnostics without widening this module's API.
fn translate(
    error: crate::mesh_vertex_edit::MeshVertexEditError,
    slot: &SlotId,
    attachment: &AttachmentId,
) -> MeshDiagonalEditError {
    match error {
        crate::mesh_vertex_edit::MeshVertexEditError::UnknownSlot { slot } => {
            MeshDiagonalEditError::UnknownSlot { slot }
        }
        crate::mesh_vertex_edit::MeshVertexEditError::AmbiguousAttachment { slot, attachment } => {
            MeshDiagonalEditError::AmbiguousAttachment { slot, attachment }
        }
        crate::mesh_vertex_edit::MeshVertexEditError::LinkedMeshAttachment { attachment, source } => {
            MeshDiagonalEditError::LinkedMeshAttachment { attachment, source }
        }
        _ => MeshDiagonalEditError::UnknownAttachment {
            slot: slot.clone(),
            attachment: attachment.clone(),
        },
    }
}
