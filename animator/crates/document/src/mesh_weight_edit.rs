//! Document-command helpers for manual and derived mesh weight edits.
//!
//! Every function here stages the complete new influence list in memory,
//! validates it with the existing mesh weight helpers and only then writes the
//! selected vertices back into a mesh attachment. Unselected vertices keep
//! their values bit-for-bit, and a failure leaves the document untouched
//! because the caller applies commands to a staged clone.
//!
//! Locks are explicit command fields and are never stored in the document:
//! there is no persistent lock matrix in the schema yet. Callers pass locks for
//! the current call only.

use std::collections::HashSet;

use avengine_animator_schema::{
    AnimDocument, AttachmentId, AttachmentKind, MESH_BONE_INFLUENCE_SUM_TOLERANCE,
    MeshBoneInfluence, NodeId, SlotId,
};

use crate::CommandError;
use crate::auto_weights::assign_automatic_mesh_weights;
use crate::mesh_weight_smoothing::smooth_mesh_weights;
use crate::mesh_weights::normalize_mesh_weights;

/// Stable failure for a mesh weight command rejected by its own contract.
fn rejected(message: impl Into<String>) -> CommandError {
    CommandError {
        code: crate::ErrorCode::InvalidArgument,
        message: message.into(),
        expected: None,
        actual: None,
        variant: None,
    }
}

fn find_attachment<'a>(
    document: &'a AnimDocument,
    slot_id: &SlotId,
    attachment_id: &AttachmentId,
) -> Result<&'a AttachmentKind, CommandError> {
    if !document.slots.iter().any(|slot| &slot.id == slot_id) {
        return Err(CommandError::unknown_id("mesh slot", slot_id.as_str()));
    }
    document
        .skins
        .iter()
        .flat_map(|skin| skin.slots.iter())
        .filter(|slot_skin| &slot_skin.slot == slot_id)
        .flat_map(|slot_skin| slot_skin.attachments.iter())
        .find(|attachment| &attachment.id == attachment_id)
        .map(|attachment| &attachment.kind)
        .ok_or_else(|| CommandError::unknown_id("mesh attachment", attachment_id.as_str()))
}

fn find_attachment_mut<'a>(
    document: &'a mut AnimDocument,
    slot_id: &SlotId,
    attachment_id: &AttachmentId,
) -> Result<&'a mut AttachmentKind, CommandError> {
    if !document.slots.iter().any(|slot| &slot.id == slot_id) {
        return Err(CommandError::unknown_id("mesh slot", slot_id.as_str()));
    }
    for skin in &mut document.skins {
        for slot_skin in &mut skin.slots {
            if &slot_skin.slot != slot_id {
                continue;
            }
            for attachment in &mut slot_skin.attachments {
                if &attachment.id == attachment_id {
                    return Ok(&mut attachment.kind);
                }
            }
        }
    }
    Err(CommandError::unknown_id(
        "mesh attachment",
        attachment_id.as_str(),
    ))
}

fn mesh_info<'a>(
    kind: &'a AttachmentKind,
    attachment_id: &AttachmentId,
) -> Result<
    (
        &'a [avengine_animator_schema::Vec2],
        &'a [MeshBoneInfluence],
    ),
    CommandError,
> {
    let AttachmentKind::Mesh {
        vertices,
        bone_influences,
        ..
    } = kind
    else {
        return Err(rejected(format!(
            "attachment {} is not a mesh",
            attachment_id.as_str()
        )));
    };
    Ok((vertices, bone_influences))
}

/// Resolve selected vertex indices, rejecting empty, repeated and out-of-range
/// selections.
fn selection_indices(selection: &[u32], vertex_count: usize) -> Result<Vec<usize>, CommandError> {
    if selection.is_empty() {
        return Err(rejected(
            "mesh weight commands need at least one selected vertex",
        ));
    }
    let mut seen = HashSet::with_capacity(selection.len());
    let mut indices = Vec::with_capacity(selection.len());
    for &raw in selection {
        let index = raw as usize;
        if index >= vertex_count {
            return Err(rejected(format!(
                "selected mesh vertex {raw} is out of range for {vertex_count} vertices"
            )));
        }
        if !seen.insert(index) {
            return Err(rejected(format!("selected mesh vertex {raw} is repeated")));
        }
        indices.push(index);
    }
    Ok(indices)
}

fn check_row_widths(rows: usize, width: usize) -> Result<(), CommandError> {
    if rows == 0 {
        return Err(rejected("mesh weight command needs influence rows"));
    }
    if width == 0 {
        return Err(rejected("mesh weight command needs selected vertices"));
    }
    Ok(())
}

/// Expand selection-parallel boolean locks to full mesh width. Unselected
/// columns are unlocked: their values are never written back.
fn expand_bool_locks(
    locks: &[Vec<bool>],
    rows: usize,
    indices: &[usize],
    vertex_count: usize,
) -> Result<Vec<Vec<bool>>, CommandError> {
    if locks.len() != rows {
        return Err(rejected(format!(
            "mesh weight locks need {rows} rows, got {}",
            locks.len()
        )));
    }
    let mut expanded = Vec::with_capacity(rows);
    for (row, row_locks) in locks.iter().enumerate() {
        if row_locks.len() != indices.len() {
            return Err(rejected(format!(
                "mesh weight lock row {row} needs {} columns, got {}",
                indices.len(),
                row_locks.len()
            )));
        }
        let mut full = vec![false; vertex_count];
        for (slot, &index) in indices.iter().enumerate() {
            full[index] = row_locks[slot];
        }
        expanded.push(full);
    }
    Ok(expanded)
}

/// Expand selection-parallel optional locks to full mesh width. Unselected
/// columns stay `None`; automatic weights ignore those values.
fn expand_option_locks(
    locks: &[Vec<Option<f64>>],
    rows: usize,
    indices: &[usize],
    vertex_count: usize,
) -> Result<Vec<Vec<Option<f64>>>, CommandError> {
    if locks.len() != rows {
        return Err(rejected(format!(
            "mesh weight locks need {rows} rows, got {}",
            locks.len()
        )));
    }
    let mut expanded = Vec::with_capacity(rows);
    for (row, row_locks) in locks.iter().enumerate() {
        if row_locks.len() != indices.len() {
            return Err(rejected(format!(
                "mesh weight lock row {row} needs {} columns, got {}",
                indices.len(),
                row_locks.len()
            )));
        }
        let mut full = vec![None; vertex_count];
        for (slot, &index) in indices.iter().enumerate() {
            full[index] = row_locks[slot];
        }
        expanded.push(full);
    }
    Ok(expanded)
}

/// Write computed weights for the selected vertices only, preserving every
/// other value and requiring identical bone order.
fn write_back(
    kind: &mut AttachmentKind,
    attachment_id: &AttachmentId,
    indices: &[usize],
    computed: &[MeshBoneInfluence],
) -> Result<(), CommandError> {
    let AttachmentKind::Mesh {
        bone_influences, ..
    } = kind
    else {
        return Err(rejected(format!(
            "attachment {} is not a mesh",
            attachment_id.as_str()
        )));
    };
    if bone_influences.len() != computed.len() {
        return Err(rejected("computed mesh weights changed the bone count"));
    }
    for (target, source) in bone_influences.iter_mut().zip(computed) {
        if target.bone != source.bone {
            return Err(rejected("computed mesh weights changed the bone order"));
        }
        for &index in indices {
            target.weights[index] = source.weights[index];
        }
    }
    Ok(())
}

fn check_manual_weights(rows: &[MeshBoneInfluence], indices: &[usize]) -> Result<(), CommandError> {
    let mut seen = HashSet::with_capacity(rows.len());
    for (row_index, row) in rows.iter().enumerate() {
        if !seen.insert(row.bone.as_str()) {
            return Err(rejected(format!(
                "manual mesh weights repeat bone {}",
                row.bone.as_str()
            )));
        }
        if row.weights.len() != indices.len() {
            return Err(rejected(format!(
                "manual mesh weight row {} needs {} weights, got {}",
                row_index,
                indices.len(),
                row.weights.len()
            )));
        }
        for (slot, weight) in row.weights.iter().enumerate() {
            if !weight.is_finite() || !(0.0..=1.0).contains(weight) {
                return Err(rejected(format!(
                    "manual mesh weight row {row_index} column {slot} must be finite and within 0..=1"
                )));
            }
        }
    }
    for (slot, &index) in indices.iter().enumerate() {
        let total: f64 = rows.iter().map(|row| row.weights[slot]).sum();
        if (total - 1.0).abs() > MESH_BONE_INFLUENCE_SUM_TOLERANCE {
            return Err(rejected(format!(
                "manual mesh weights for vertex {index} must sum to 1, got {total}"
            )));
        }
    }
    Ok(())
}

/// Replace the complete weight distribution of the selected mesh vertices.
pub(crate) fn set_vertex_weights(
    document: &mut AnimDocument,
    slot_id: &SlotId,
    attachment_id: &AttachmentId,
    selection: &[u32],
    rows: &[MeshBoneInfluence],
) -> Result<(), CommandError> {
    let (vertices, existing) = mesh_info(
        find_attachment(document, slot_id, attachment_id)?,
        attachment_id,
    )?;
    let vertex_count = vertices.len();
    let indices = selection_indices(selection, vertex_count)?;
    check_row_widths(rows.len(), indices.len())?;
    check_manual_weights(rows, &indices)?;
    for row in rows {
        if !document
            .skeleton
            .nodes
            .iter()
            .any(|node| node.id == row.bone)
        {
            return Err(CommandError::unknown_id("node", row.bone.as_str()));
        }
    }

    let mut merged = existing.to_vec();
    let supplied: HashSet<&str> = rows.iter().map(|row| row.bone.as_str()).collect();
    for influence in &mut merged {
        if supplied.contains(influence.bone.as_str()) {
            continue;
        }
        for &index in &indices {
            influence.weights[index] = 0.0;
        }
    }
    for row in rows {
        match merged
            .iter_mut()
            .find(|influence| influence.bone == row.bone)
        {
            Some(target) => {
                for (slot, &index) in indices.iter().enumerate() {
                    target.weights[index] = row.weights[slot];
                }
            }
            None => {
                let mut weights = vec![0.0; vertex_count];
                for (slot, &index) in indices.iter().enumerate() {
                    weights[index] = row.weights[slot];
                }
                merged.push(MeshBoneInfluence {
                    bone: row.bone.clone(),
                    weights,
                });
            }
        }
    }

    let kind = find_attachment_mut(document, slot_id, attachment_id)?;
    let AttachmentKind::Mesh {
        bone_influences, ..
    } = kind
    else {
        return Err(rejected(format!(
            "attachment {} is not a mesh",
            attachment_id.as_str()
        )));
    };
    *bone_influences = merged;
    Ok(())
}

/// Compute automatic weights for the selected vertices from a bone chain.
pub(crate) fn assign_automatic_weights(
    document: &mut AnimDocument,
    slot_id: &SlotId,
    attachment_id: &AttachmentId,
    chain: &[NodeId],
    selection: &[u32],
    locks: &[Vec<Option<f64>>],
) -> Result<(), CommandError> {
    let (vertices, existing) = mesh_info(
        find_attachment(document, slot_id, attachment_id)?,
        attachment_id,
    )?;
    let vertex_count = vertices.len();
    let indices = selection_indices(selection, vertex_count)?;
    check_row_widths(chain.len(), indices.len())?;
    let expanded = expand_option_locks(locks, chain.len(), &indices, vertex_count)?;

    let computed =
        assign_automatic_mesh_weights(document, slot_id, attachment_id, chain, &expanded)
            .map_err(|error| rejected(error.to_string()))?;

    let mut merged = existing.to_vec();
    for influence in &mut merged {
        for &index in &indices {
            influence.weights[index] = 0.0;
        }
    }
    for row in &computed {
        match merged
            .iter_mut()
            .find(|influence| influence.bone == row.bone)
        {
            Some(target) => {
                for &index in &indices {
                    target.weights[index] = row.weights[index];
                }
            }
            None => {
                let mut weights = vec![0.0; vertex_count];
                for &index in &indices {
                    weights[index] = row.weights[index];
                }
                merged.push(MeshBoneInfluence {
                    bone: row.bone.clone(),
                    weights,
                });
            }
        }
    }

    let kind = find_attachment_mut(document, slot_id, attachment_id)?;
    let AttachmentKind::Mesh {
        bone_influences, ..
    } = kind
    else {
        return Err(rejected(format!(
            "attachment {} is not a mesh",
            attachment_id.as_str()
        )));
    };
    *bone_influences = merged;
    Ok(())
}

/// Normalize the selected mesh vertices around explicit locks.
pub(crate) fn normalize_selected_weights(
    document: &mut AnimDocument,
    slot_id: &SlotId,
    attachment_id: &AttachmentId,
    selection: &[u32],
    locks: &[Vec<bool>],
) -> Result<(), CommandError> {
    let (vertices, existing) = mesh_info(
        find_attachment(document, slot_id, attachment_id)?,
        attachment_id,
    )?;
    if existing.is_empty() {
        return Err(rejected("mesh has no bone influences to normalize"));
    }
    let vertex_count = vertices.len();
    let indices = selection_indices(selection, vertex_count)?;
    let expanded = expand_bool_locks(locks, existing.len(), &indices, vertex_count)?;

    let mut working = existing.to_vec();
    normalize_mesh_weights(&mut working, &expanded).map_err(|error| rejected(error.to_string()))?;

    let kind = find_attachment_mut(document, slot_id, attachment_id)?;
    write_back(kind, attachment_id, &indices, &working)
}

/// Smooth the selected mesh vertices over triangle adjacency.
#[allow(clippy::too_many_arguments)]
pub(crate) fn smooth_selected_weights(
    document: &mut AnimDocument,
    slot_id: &SlotId,
    attachment_id: &AttachmentId,
    selection: &[u32],
    locks: &[Vec<bool>],
    iterations: u32,
    strength: f64,
    prune_threshold: f64,
) -> Result<(), CommandError> {
    let kind = find_attachment(document, slot_id, attachment_id)?;
    let AttachmentKind::Mesh {
        vertices,
        triangles,
        bone_influences,
        ..
    } = kind
    else {
        return Err(rejected(format!(
            "attachment {} is not a mesh",
            attachment_id.as_str()
        )));
    };
    if bone_influences.is_empty() {
        return Err(rejected("mesh has no bone influences to smooth"));
    }
    let vertex_count = vertices.len();
    let indices = selection_indices(selection, vertex_count)?;
    let expanded = expand_bool_locks(locks, bone_influences.len(), &indices, vertex_count)?;

    let mut working = bone_influences.to_vec();
    smooth_mesh_weights(
        &mut working,
        triangles,
        &expanded,
        iterations,
        strength,
        prune_threshold,
    )
    .map_err(|error| rejected(error.to_string()))?;

    let kind = find_attachment_mut(document, slot_id, attachment_id)?;
    write_back(kind, attachment_id, &indices, &working)
}

/// Prune small unlocked weights on the selected vertices without smoothing.
///
/// This reuses the smoothing helper with `strength = 0` and one pass, which
/// leaves every unlocked value bit-for-bit unchanged before pruning.
pub(crate) fn prune_selected_weights(
    document: &mut AnimDocument,
    slot_id: &SlotId,
    attachment_id: &AttachmentId,
    selection: &[u32],
    locks: &[Vec<bool>],
    threshold: f64,
) -> Result<(), CommandError> {
    smooth_selected_weights(
        document,
        slot_id,
        attachment_id,
        selection,
        locks,
        1,
        0.0,
        threshold,
    )
}
