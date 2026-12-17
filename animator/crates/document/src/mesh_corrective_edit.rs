//! Document-command helpers for pose-driven corrective mesh shapes.
//!
//! A corrective shape lives on one mesh attachment and is keyed by the
//! document-unique mesh `AttachmentId`, so these helpers address the attachment
//! directly and never need a slot. Shapes are addressed by their
//! `CorrectiveShapeId`, which is unique within the owning mesh, so one command
//! always touches exactly one named shape.
//!
//! `SetMeshCorrectiveShape` creates the shape when its id is absent and
//! replaces exactly that shape when it is present, keeping its blend position in
//! the list; every other shape keeps its id, name, driver, arc and offsets
//! untouched. `RemoveMeshCorrectiveShape` drops one named shape and leaves the
//! remaining order unchanged.
//!
//! Every field is checked before the first write: the id grammar, a driver node
//! that exists in the skeleton, a finite non-zero degree arc within
//! `-180..=180`, and sparse offsets that are finite, strictly increasing,
//! unique and in range. A rejected command therefore leaves the staged clone
//! unchanged, and the store's full schema validation still runs on commit.

use std::collections::HashSet;

use avengine_animator_schema::{
    AnimDocument, AttachmentId, AttachmentKind, CorrectiveShapeId, MeshCorrectiveShape,
    MeshVertexOffset,
};

use crate::CommandError;

/// Find the kind of one mesh attachment and reject non-mesh payloads.
fn find_mesh_kind<'a>(
    document: &'a AnimDocument,
    attachment_id: &AttachmentId,
) -> Result<&'a AttachmentKind, CommandError> {
    let kind = document
        .skins
        .iter()
        .flat_map(|skin| skin.slots.iter())
        .flat_map(|slot| slot.attachments.iter())
        .find(|attachment| &attachment.id == attachment_id)
        .map(|attachment| &attachment.kind);
    match kind {
        None => Err(CommandError::unknown_id(
            "mesh attachment",
            attachment_id.as_str(),
        )),
        Some(AttachmentKind::Mesh { .. }) => Ok(kind.expect("checked above")),
        Some(_) => Err(CommandError::invalid_argument(format!(
            "attachment {} is not a mesh; corrective shapes require a mesh attachment",
            attachment_id.as_str()
        ))),
    }
}

/// Count the vertices of the addressed mesh attachment.
fn mesh_vertex_count(
    document: &AnimDocument,
    attachment_id: &AttachmentId,
) -> Result<usize, CommandError> {
    let AttachmentKind::Mesh { vertices, .. } = find_mesh_kind(document, attachment_id)? else {
        unreachable!("find_mesh_kind only returns mesh attachments")
    };
    Ok(vertices.len())
}

/// Find the corrected mesh payload of one attachment for writing.
fn find_correctives_mut<'a>(
    document: &'a mut AnimDocument,
    attachment_id: &AttachmentId,
) -> Result<&'a mut Vec<MeshCorrectiveShape>, CommandError> {
    let kind = document
        .skins
        .iter_mut()
        .flat_map(|skin| skin.slots.iter_mut())
        .flat_map(|slot| slot.attachments.iter_mut())
        .find(|attachment| &attachment.id == attachment_id)
        .map(|attachment| &mut attachment.kind);
    match kind {
        None => Err(CommandError::unknown_id(
            "mesh attachment",
            attachment_id.as_str(),
        )),
        Some(AttachmentKind::Mesh {
            corrective_shapes, ..
        }) => Ok(corrective_shapes),
        Some(_) => Err(CommandError::invalid_argument(format!(
            "attachment {} is not a mesh; corrective shapes require a mesh attachment",
            attachment_id.as_str()
        ))),
    }
}

/// Check one sparse offset list against the schema's canonical encoding.
fn check_offsets(offsets: &[MeshVertexOffset], vertex_count: usize) -> Result<(), CommandError> {
    let mut seen: HashSet<u16> = HashSet::with_capacity(offsets.len());
    let mut previous: Option<u16> = None;
    for entry in offsets {
        let vertex = usize::from(entry.vertex);
        if vertex >= vertex_count {
            return Err(CommandError::invalid_argument(format!(
                "corrective offset vertex {vertex} is outside the attachment's {vertex_count} vertices"
            )));
        }
        if let Some(previous) = previous {
            if entry.vertex <= previous {
                return Err(CommandError::invalid_argument(format!(
                    "corrective offsets must be strictly increasing by vertex index; {} follows {previous}",
                    entry.vertex
                )));
            }
        }
        previous = Some(entry.vertex);
        if !seen.insert(entry.vertex) {
            return Err(CommandError::invalid_argument(format!(
                "duplicate vertex index {} in corrective offsets",
                entry.vertex
            )));
        }
        if !entry.offset.x.is_finite() || !entry.offset.y.is_finite() {
            return Err(CommandError::invalid_argument(format!(
                "corrective offset for vertex {vertex} must be finite"
            )));
        }
    }
    Ok(())
}

/// Check one complete shape against the document before anything is written.
fn check_shape(
    document: &AnimDocument,
    shape: &MeshCorrectiveShape,
    vertex_count: usize,
) -> Result<(), CommandError> {
    if !shape.id.is_valid() {
        return Err(CommandError::invalid_argument(format!(
            "corrective shape id {:?} is not a valid identifier",
            shape.id.as_str()
        )));
    }
    if !document
        .skeleton
        .nodes
        .iter()
        .any(|node| node.id == shape.driver)
    {
        return Err(CommandError::unknown_id("node", shape.driver.as_str()));
    }
    for (field, value) in [("from_deg", shape.from_deg), ("to_deg", shape.to_deg)] {
        if !value.is_finite() {
            return Err(CommandError::invalid_argument(format!(
                "corrective shape {field} must be finite"
            )));
        }
        if !(-180.0..=180.0).contains(&value) {
            return Err(CommandError::invalid_argument(format!(
                "corrective shape {field} must be within -180..=180 degrees"
            )));
        }
    }
    if shape.from_deg == shape.to_deg {
        return Err(CommandError::invalid_argument(
            "corrective shape angle range must span a non-zero arc",
        ));
    }
    check_offsets(&shape.offsets, vertex_count)
}

/// Insert or replace one named corrective shape on a mesh attachment.
///
/// The shape is addressed by its own `id`, so a present id replaces exactly
/// that shape in place and keeps its blend position in the list. A new id is
/// appended. Every field is validated before the first write: a malformed id, a
/// missing driver node, a non-finite or zero-span arc outside
/// `-180..=180` degrees, or sparse offsets that are out of range, duplicated,
/// unsorted or non-finite all reject the whole command.
pub(crate) fn set_mesh_corrective_shape(
    document: &mut AnimDocument,
    attachment_id: &AttachmentId,
    shape: MeshCorrectiveShape,
) -> Result<(), CommandError> {
    let vertex_count = mesh_vertex_count(document, attachment_id)?;
    check_shape(document, &shape, vertex_count)?;
    let shapes = find_correctives_mut(document, attachment_id)?;
    if let Some(index) = shapes.iter().position(|entry| entry.id == shape.id) {
        shapes[index] = shape;
    } else {
        shapes.push(shape);
    }
    Ok(())
}

/// Remove one named corrective shape from a mesh attachment.
///
/// Removing a shape that the mesh does not carry is `unknown_id`. The remaining
/// shapes keep their order and every field.
pub(crate) fn remove_mesh_corrective_shape(
    document: &mut AnimDocument,
    attachment_id: &AttachmentId,
    shape_id: &CorrectiveShapeId,
) -> Result<(), CommandError> {
    let shapes = find_correctives_mut(document, attachment_id)?;
    let index = shapes
        .iter()
        .position(|entry| &entry.id == shape_id)
        .ok_or_else(|| CommandError::unknown_id("corrective shape", shape_id.as_str()))?;
    shapes.remove(index);
    Ok(())
}
