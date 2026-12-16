//! Document-command helpers for manual and derived mesh weight edits.
//!
//! Every function here stages the complete new influence list in memory,
//! validates it with the existing mesh weight helpers and only then writes the
//! selected vertices back into a mesh attachment. Unselected vertices keep
//! their values bit-for-bit, and a failure leaves the document untouched
//! because the caller applies commands to a staged clone.
//!
//! Persistent locks live in the document as `MeshBoneWeightLock { bone,
//! vertices }` rows on the mesh attachment. They are keyed by bone identity and
//! vertex, never by influence array position, and they store no weight of their
//! own: the locked value is always the weight the document already holds. Every
//! command here unions them with the per-call lock inputs, preserves the locked
//! cells bit-for-bit and rejects an explicit per-call value that disagrees.

use std::collections::{HashMap, HashSet};

use avengine_animator_schema::{
    AnimDocument, AttachmentId, AttachmentKind, MESH_BONE_INFLUENCE_SUM_TOLERANCE,
    MeshBoneInfluence, MeshBoneWeightLock, NodeId, SlotId,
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

fn mesh_locks<'a>(
    kind: &'a AttachmentKind,
    attachment_id: &AttachmentId,
) -> Result<&'a [MeshBoneWeightLock], CommandError> {
    let AttachmentKind::Mesh {
        bone_weight_locks, ..
    } = kind
    else {
        return Err(rejected(format!(
            "attachment {} is not a mesh",
            attachment_id.as_str()
        )));
    };
    Ok(bone_weight_locks)
}

/// A locked cell: one bone identity at one vertex index.
type CellKey = (NodeId, u32);

/// Resolve every persistent lock to the exact value the document currently
/// holds. Lock rows that name a bone without an influence row cannot be
/// resolved and are rejected instead of being silently skipped.
fn lock_cells(
    influences: &[MeshBoneInfluence],
    locks: &[MeshBoneWeightLock],
) -> Result<HashMap<CellKey, f64>, CommandError> {
    let mut cells = HashMap::new();
    for lock in locks {
        let row = influences
            .iter()
            .find(|influence| influence.bone == lock.bone)
            .ok_or_else(|| {
                rejected(format!(
                    "mesh weight lock bone {} has no bone influences on this mesh",
                    lock.bone.as_str()
                ))
            })?;
        for &vertex in &lock.vertices {
            let index = usize::try_from(vertex)
                .ok()
                .filter(|index| *index < row.weights.len())
                .ok_or_else(|| {
                    rejected(format!(
                        "mesh weight lock vertex {vertex} is out of range for {} vertices",
                        row.weights.len()
                    ))
                })?;
            let key = (lock.bone.clone(), vertex);
            if cells.insert(key.clone(), row.weights[index]).is_some() {
                return Err(rejected(format!(
                    "mesh weight lock repeats bone {} vertex {vertex}",
                    key.0.as_str()
                )));
            }
        }
    }
    Ok(cells)
}

/// Mark every persistently locked cell in an already expanded per-call boolean
/// lock matrix, matching rows by bone identity so influence order is irrelevant.
fn merge_bool_locks(
    influences: &[MeshBoneInfluence],
    expanded: &mut [Vec<bool>],
    cells: &HashMap<CellKey, f64>,
) -> Result<(), CommandError> {
    if expanded.len() != influences.len() {
        return Err(rejected("mesh weight lock matrix changed the bone count"));
    }
    let width = influences.first().map_or(0, |row| row.weights.len());
    for row in expanded.iter() {
        if row.len() != width {
            return Err(rejected("mesh weight lock matrix changed the vertex count"));
        }
    }
    for ((bone, vertex), _) in cells {
        let Some(index) = influences
            .iter()
            .position(|influence| &influence.bone == bone)
        else {
            return Err(rejected(format!(
                "mesh weight lock bone {} has no bone influences on this mesh",
                bone.as_str()
            )));
        };
        expanded[index][*vertex as usize] = true;
    }
    Ok(())
}

/// A per-call value that must survive unchanged because it is explicitly locked
/// for this call or persistently locked in the document.
struct FixedCell {
    value: f64,
}

/// Verify that every fixed cell still holds its exact original bits.
fn verify_fixed_cells(
    rows: &[MeshBoneInfluence],
    fixed: &HashMap<CellKey, FixedCell>,
) -> Result<(), CommandError> {
    for ((bone, vertex), cell) in fixed {
        let Some(row) = rows.iter().find(|influence| &influence.bone == bone) else {
            return Err(rejected(format!(
                "mesh weight command removed locked bone {}",
                bone.as_str()
            )));
        };
        let value = row.weights[*vertex as usize];
        if value.to_bits() != cell.value.to_bits() {
            return Err(rejected(format!(
                "mesh weight command changed locked weight for bone {} at vertex {vertex}",
                bone.as_str()
            )));
        }
    }
    Ok(())
}

/// Rescale the free cells of each selected vertex so the total returns to 1
/// while every fixed cell keeps its exact bits. A locked mass above 1 is an
/// impossible change and is rejected atomically.
fn enforce_fixed_mass(
    rows: &mut [MeshBoneInfluence],
    indices: &[usize],
    fixed: &HashMap<CellKey, FixedCell>,
) -> Result<(), CommandError> {
    for &index in indices {
        let mut fixed_sum = 0.0;
        let mut free_sum = 0.0;
        for row in rows.iter() {
            let weight = row.weights[index];
            match fixed.get(&(row.bone.clone(), index as u32)) {
                Some(cell) => {
                    if weight.to_bits() != cell.value.to_bits() {
                        return Err(rejected(format!(
                            "mesh weight command changed locked weight for bone {} at vertex {index}",
                            row.bone.as_str()
                        )));
                    }
                    fixed_sum += weight;
                }
                None => free_sum += weight,
            }
        }
        let total = fixed_sum + free_sum;
        if (total - 1.0).abs() <= MESH_BONE_INFLUENCE_SUM_TOLERANCE {
            continue;
        }
        if fixed_sum > 1.0 + MESH_BONE_INFLUENCE_SUM_TOLERANCE {
            return Err(rejected(format!(
                "locked mesh weights for vertex {index} sum to {fixed_sum}, above 1"
            )));
        }
        let target = 1.0 - fixed_sum;
        if free_sum <= 0.0 {
            if target <= MESH_BONE_INFLUENCE_SUM_TOLERANCE {
                continue;
            }
            return Err(rejected(format!(
                "locked mesh weights for vertex {index} leave no free mass to reach 1"
            )));
        }
        let scale = target / free_sum;
        for row in rows.iter_mut() {
            if fixed.contains_key(&(row.bone.clone(), index as u32)) {
                continue;
            }
            row.weights[index] *= scale;
        }
    }
    Ok(())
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

/// Validate the structure of a manual distribution: unique bones, one weight
/// per selected vertex, finite values within `0..=1`.
fn check_manual_rows(rows: &[MeshBoneInfluence], indices: &[usize]) -> Result<(), CommandError> {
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
    let kind = find_attachment(document, slot_id, attachment_id)?;
    let (vertices, existing) = mesh_info(kind, attachment_id)?;
    let locks = mesh_locks(kind, attachment_id)?.to_vec();
    let vertex_count = vertices.len();
    let indices = selection_indices(selection, vertex_count)?;
    check_row_widths(rows.len(), indices.len())?;
    check_manual_rows(rows, &indices)?;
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

    let cells = lock_cells(existing, &locks)?;
    for row in rows {
        for (slot, &index) in indices.iter().enumerate() {
            if let Some(locked) = cells.get(&(row.bone.clone(), index as u32)) {
                if row.weights[slot].to_bits() != locked.to_bits() {
                    return Err(rejected(format!(
                        "manual mesh weight for bone {} at locked vertex {index} must equal its locked value {locked}",
                        row.bone.as_str()
                    )));
                }
            }
        }
    }

    let supplied: HashSet<&str> = rows.iter().map(|row| row.bone.as_str()).collect();
    for (slot, &index) in indices.iter().enumerate() {
        let mut total: f64 = rows.iter().map(|row| row.weights[slot]).sum();
        for lock in &locks {
            if supplied.contains(lock.bone.as_str()) || !lock.vertices.contains(&(index as u32)) {
                continue;
            }
            if let Some(locked) = cells.get(&(lock.bone.clone(), index as u32)) {
                total += *locked;
            }
        }
        if !total.is_finite() || (total - 1.0).abs() > MESH_BONE_INFLUENCE_SUM_TOLERANCE {
            return Err(rejected(format!(
                "manual mesh weights for vertex {index} must sum to 1 with locked values, got {total}"
            )));
        }
    }

    let mut merged = existing.to_vec();
    for influence in &mut merged {
        if supplied.contains(influence.bone.as_str()) {
            continue;
        }
        for &index in &indices {
            if !cells.contains_key(&(influence.bone.clone(), index as u32)) {
                influence.weights[index] = 0.0;
            }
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

    let fixed = fixed_from_cells(&cells);
    let kind = find_attachment(document, slot_id, attachment_id)?;
    let (_, after) = mesh_info(kind, attachment_id)?;
    verify_fixed_cells(after, &fixed)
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
    let kind = find_attachment(document, slot_id, attachment_id)?;
    let (vertices, existing) = mesh_info(kind, attachment_id)?;
    let persistent = mesh_locks(kind, attachment_id)?.to_vec();
    let vertex_count = vertices.len();
    let indices = selection_indices(selection, vertex_count)?;
    check_row_widths(chain.len(), indices.len())?;
    let mut expanded = expand_option_locks(locks, chain.len(), &indices, vertex_count)?;
    let cells = lock_cells(existing, &persistent)?;

    // Explicit per-call values and persistent locks become the fixed cells. A
    // per-call value that disagrees with a stored lock is a conflict.
    let mut fixed: HashMap<CellKey, FixedCell> = HashMap::new();
    for (row, bone) in chain.iter().enumerate() {
        for &index in &indices {
            if let Some(locked) = cells.get(&(bone.clone(), index as u32)) {
                if let Some(requested) = expanded[row][index] {
                    if requested.to_bits() != locked.to_bits() {
                        return Err(rejected(format!(
                            "automatic mesh weight lock for bone {} at vertex {index} conflicts with the stored locked value {locked}",
                            bone.as_str()
                        )));
                    }
                }
                expanded[row][index] = Some(*locked);
                fixed.insert((bone.clone(), index as u32), FixedCell { value: *locked });
            } else if let Some(requested) = expanded[row][index] {
                fixed.insert((bone.clone(), index as u32), FixedCell { value: requested });
            }
        }
    }
    for ((bone, vertex), value) in &cells {
        fixed
            .entry((bone.clone(), *vertex))
            .or_insert(FixedCell { value: *value });
    }

    let computed =
        assign_automatic_mesh_weights(document, slot_id, attachment_id, chain, &expanded)
            .map_err(|error| rejected(error.to_string()))?;

    let mut merged = existing.to_vec();
    for influence in &mut merged {
        for &index in &indices {
            if !cells.contains_key(&(influence.bone.clone(), index as u32)) {
                influence.weights[index] = 0.0;
            }
        }
    }
    for row in &computed {
        match merged
            .iter_mut()
            .find(|influence| influence.bone == row.bone)
        {
            Some(target) => {
                for &index in &indices {
                    if !cells.contains_key(&(row.bone.clone(), index as u32)) {
                        target.weights[index] = row.weights[index];
                    }
                }
            }
            None => {
                let mut weights = vec![0.0; vertex_count];
                for &index in &indices {
                    if !cells.contains_key(&(row.bone.clone(), index as u32)) {
                        weights[index] = row.weights[index];
                    }
                }
                merged.push(MeshBoneInfluence {
                    bone: row.bone.clone(),
                    weights,
                });
            }
        }
    }

    enforce_fixed_mass(&mut merged, &indices, &fixed)?;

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

    let kind = find_attachment(document, slot_id, attachment_id)?;
    let (_, after) = mesh_info(kind, attachment_id)?;
    verify_fixed_cells(after, &fixed)
}

/// Normalize the selected mesh vertices around explicit and persistent locks.
pub(crate) fn normalize_selected_weights(
    document: &mut AnimDocument,
    slot_id: &SlotId,
    attachment_id: &AttachmentId,
    selection: &[u32],
    locks: &[Vec<bool>],
) -> Result<(), CommandError> {
    let kind = find_attachment(document, slot_id, attachment_id)?;
    let (vertices, existing) = mesh_info(kind, attachment_id)?;
    let persistent = mesh_locks(kind, attachment_id)?.to_vec();
    if existing.is_empty() {
        return Err(rejected("mesh has no bone influences to normalize"));
    }
    let vertex_count = vertices.len();
    let indices = selection_indices(selection, vertex_count)?;
    let mut expanded = expand_bool_locks(locks, existing.len(), &indices, vertex_count)?;
    let cells = lock_cells(existing, &persistent)?;
    merge_bool_locks(existing, &mut expanded, &cells)?;

    let mut working = existing.to_vec();
    normalize_mesh_weights(&mut working, &expanded).map_err(|error| rejected(error.to_string()))?;

    let kind = find_attachment_mut(document, slot_id, attachment_id)?;
    write_back(kind, attachment_id, &indices, &working)?;

    let kind = find_attachment(document, slot_id, attachment_id)?;
    let (_, after) = mesh_info(kind, attachment_id)?;
    verify_fixed_cells(after, &fixed_from_cells(&cells))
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
    let persistent = mesh_locks(kind, attachment_id)?.to_vec();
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
    let mut expanded = expand_bool_locks(locks, bone_influences.len(), &indices, vertex_count)?;
    let cells = lock_cells(bone_influences, &persistent)?;
    merge_bool_locks(bone_influences, &mut expanded, &cells)?;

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
    write_back(kind, attachment_id, &indices, &working)?;

    let kind = find_attachment(document, slot_id, attachment_id)?;
    let (_, after) = mesh_info(kind, attachment_id)?;
    verify_fixed_cells(after, &fixed_from_cells(&cells))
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

fn fixed_from_cells(cells: &HashMap<CellKey, f64>) -> HashMap<CellKey, FixedCell> {
    cells
        .iter()
        .map(|(key, value)| (key.clone(), FixedCell { value: *value }))
        .collect()
}

/// Replace the complete persistent weight lock set of one mesh attachment.
pub(crate) fn set_weight_locks(
    document: &mut AnimDocument,
    slot_id: &SlotId,
    attachment_id: &AttachmentId,
    locks: &[MeshBoneWeightLock],
) -> Result<(), CommandError> {
    let kind = find_attachment(document, slot_id, attachment_id)?;
    let (vertices, influences) = mesh_info(kind, attachment_id)?;
    let vertex_count = vertices.len();
    let mut seen: HashSet<NodeId> = HashSet::with_capacity(locks.len());
    for (row, lock) in locks.iter().enumerate() {
        if !document
            .skeleton
            .nodes
            .iter()
            .any(|node| node.id == lock.bone)
        {
            return Err(CommandError::unknown_id("node", lock.bone.as_str()));
        }
        if !influences
            .iter()
            .any(|influence| influence.bone == lock.bone)
        {
            return Err(rejected(format!(
                "mesh weight lock block {row} names bone {} without bone influences on this mesh",
                lock.bone.as_str()
            )));
        }
        if !seen.insert(lock.bone.clone()) {
            return Err(rejected(format!(
                "mesh weight lock repeats bone {}",
                lock.bone.as_str()
            )));
        }
        if lock.vertices.is_empty() {
            return Err(rejected(format!(
                "mesh weight lock for bone {} needs at least one vertex",
                lock.bone.as_str()
            )));
        }
        let mut previous: Option<u32> = None;
        for &vertex in &lock.vertices {
            if usize::try_from(vertex).map_or(true, |index| index >= vertex_count) {
                return Err(rejected(format!(
                    "mesh weight lock vertex {vertex} is out of range for {vertex_count} vertices"
                )));
            }
            if previous.is_some_and(|last| vertex <= last) {
                return Err(rejected(
                    "mesh weight lock vertices must be unique and strictly increasing",
                ));
            }
            previous = Some(vertex);
        }
    }

    let kind = find_attachment_mut(document, slot_id, attachment_id)?;
    let AttachmentKind::Mesh {
        bone_weight_locks, ..
    } = kind
    else {
        return Err(rejected(format!(
            "attachment {} is not a mesh",
            attachment_id.as_str()
        )));
    };
    *bone_weight_locks = locks.to_vec();
    Ok(())
}
