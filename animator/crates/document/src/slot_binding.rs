//! Atomic slot-binding authoring.
//!
//! Two commands move an existing attachment or restack the whole slot list
//! without ever renumbering identity:
//!
//! - `set_attachment_slot` moves one attachment record between two slots of its
//!   owning skin. The record itself — id, name, pivot, region, size, mesh
//!   geometry, weights and corrective shapes — is copied unchanged, so every
//!   clip track, annotation, lock list and asset binding that names the
//!   attachment id keeps working. Only the owning `SlotSkin` entry changes.
//! - `set_slot_draw_order` writes dense `draw_order` values from one ordered
//!   list of every document slot. It moves no attachment byte, no clip track
//!   and no slot range mask, because the masks index the document slot list,
//!   which this command never reorders.
//!
//! Both are ordinary commands: one staged clone, whole-document validation, one
//! revision, one notification and one bounded undo state. A refusal leaves the
//! document, the revision and both history stacks untouched, and the existing
//! attachment, asset, bone, track, key and time-range locks still guard the
//! staged clone because the lock guards compare the whole protected state.

use std::collections::BTreeMap;

use avengine_animator_schema::{AnimDocument, AttachmentId, AttachmentKind, SlotId, SlotSkin};

use crate::CommandError;

/// Move one attachment between two slots of its owning skin.
///
/// The attachment record is kept exactly as it is: only its owning
/// `SlotSkin` entry changes. Refused atomically as `unknown_id` for an unknown
/// source or target slot and for an attachment no skin carries, and as
/// `invalid_argument` when `slot` is `target_slot`, when the attachment is
/// owned by another slot, when the target slot already holds that id, when the
/// attachment is a linked mesh (its source must stay in the same slot), when the
/// attachment is the source of another linked mesh, and when the source slot's
/// `default_attachment` names it.
pub(crate) fn set_attachment_slot(
    document: &mut AnimDocument,
    slot: &SlotId,
    attachment: &AttachmentId,
    target_slot: &SlotId,
) -> Result<(), CommandError> {
    if !document.slots.iter().any(|entry| &entry.id == slot) {
        return Err(CommandError::unknown_id("slot", slot.as_str()));
    }
    if !document.slots.iter().any(|entry| &entry.id == target_slot) {
        return Err(CommandError::unknown_id("slot", target_slot.as_str()));
    }
    if slot == target_slot {
        return Err(CommandError::invalid_argument(format!(
            "attachment {} already exists in slot {}",
            attachment.as_str(),
            target_slot.as_str()
        )));
    }
    let Some((skin_index, slot_skin_index, attachment_index)) =
        find_owned_attachment(document, attachment)
    else {
        return Err(CommandError::unknown_id(
            "attachment",
            attachment.as_str(),
        ));
    };
    let owner = document.skins[skin_index].slots[slot_skin_index].slot.clone();
    if &owner != slot {
        return Err(CommandError::invalid_argument(format!(
            "attachment {} is owned by slot {} and cannot move out of slot {}",
            attachment.as_str(),
            owner.as_str(),
            slot.as_str()
        )));
    }
    let moved = &document.skins[skin_index].slots[slot_skin_index].attachments[attachment_index];
    if matches!(moved.kind, AttachmentKind::LinkedMesh { .. }) {
        return Err(CommandError::invalid_argument(format!(
            "attachment {} is a linked mesh; its source mesh must stay in the same slot",
            attachment.as_str()
        )));
    }
    if let Some(link) = linked_mesh_source(document, attachment) {
        return Err(CommandError::invalid_argument(format!(
            "attachment {} is the source of linked mesh {}; detach the link before moving it",
            attachment.as_str(),
            link.as_str()
        )));
    }
    let default_names_moved = document
        .slots
        .iter()
        .find(|entry| &entry.id == slot)
        .and_then(|entry| entry.default_attachment.as_ref())
        .is_some_and(|default| default == attachment);
    if default_names_moved {
        return Err(CommandError::invalid_argument(format!(
            "slot {} defaults to attachment {}; clear that default before moving it",
            slot.as_str(),
            attachment.as_str()
        )));
    }
    let target_index = match document.skins[skin_index]
        .slots
        .iter()
        .position(|entry| &entry.slot == target_slot)
    {
        Some(index) => index,
        None => {
            document.skins[skin_index].slots.push(SlotSkin {
                slot: target_slot.clone(),
                attachments: Vec::new(),
            });
            document.skins[skin_index].slots.len() - 1
        }
    };
    if document.skins[skin_index].slots[target_index]
        .attachments
        .iter()
        .any(|entry| &entry.id == attachment)
    {
        return Err(CommandError::invalid_argument(format!(
            "attachment {} already exists in slot {}",
            attachment.as_str(),
            target_slot.as_str()
        )));
    }
    let moved = document.skins[skin_index].slots[slot_skin_index]
        .attachments
        .remove(attachment_index);
    document.skins[skin_index].slots[target_index]
        .attachments
        .push(moved);
    Ok(())
}

/// Assign dense draw order from one ordered list of every document slot.
///
/// `order` must name every slot exactly once: an unknown id is `unknown_id`,
/// and a repeated or missing slot is `invalid_argument`, so a partial or
/// ambiguous list never commits. The first named slot becomes the lowest draw
/// order and the last the highest. Nothing else is written: attachment records,
/// skins, clip tracks and slot range masks keep their exact bytes.
pub(crate) fn set_slot_draw_order(
    document: &mut AnimDocument,
    order: &[SlotId],
) -> Result<(), CommandError> {
    let mut ranks: BTreeMap<&str, i32> = BTreeMap::new();
    for (rank, slot) in order.iter().enumerate() {
        if !document.slots.iter().any(|entry| &entry.id == slot) {
            return Err(CommandError::unknown_id("slot", slot.as_str()));
        }
        if ranks.contains_key(slot.as_str()) {
            return Err(CommandError::invalid_argument(format!(
                "set_slot_draw_order repeats slot {}",
                slot.as_str()
            )));
        }
        let rank = i32::try_from(rank).map_err(|_| {
            CommandError::invalid_argument("set_slot_draw_order names more slots than fit in i32")
        })?;
        ranks.insert(slot.as_str(), rank);
    }
    for entry in &document.slots {
        if !ranks.contains_key(entry.id.as_str()) {
            return Err(CommandError::invalid_argument(format!(
                "set_slot_draw_order omits slot {}; name every slot in the document",
                entry.id.as_str()
            )));
        }
    }
    for entry in &mut document.slots {
        entry.draw_order = *ranks
            .get(entry.id.as_str())
            .expect("every slot was named above");
    }
    Ok(())
}

/// Owning skin, slot entry and attachment index of one attachment id.
fn find_owned_attachment(
    document: &AnimDocument,
    attachment: &AttachmentId,
) -> Option<(usize, usize, usize)> {
    for (skin_index, skin) in document.skins.iter().enumerate() {
        for (slot_skin_index, slot_skin) in skin.slots.iter().enumerate() {
            if let Some(attachment_index) = slot_skin
                .attachments
                .iter()
                .position(|entry| &entry.id == attachment)
            {
                return Some((skin_index, slot_skin_index, attachment_index));
            }
        }
    }
    None
}

/// One linked mesh that names `attachment` as its source, if any.
fn linked_mesh_source<'a>(
    document: &'a AnimDocument,
    attachment: &AttachmentId,
) -> Option<&'a AttachmentId> {
    document
        .skins
        .iter()
        .flat_map(|skin| skin.slots.iter())
        .flat_map(|slot_skin| slot_skin.attachments.iter())
        .find_map(|entry| match &entry.kind {
            AttachmentKind::LinkedMesh { source, .. } if source == attachment => Some(&entry.id),
            _ => None,
        })
}
