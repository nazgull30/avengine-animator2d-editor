//! Atomic image-attachment region authoring commands.
//!
//! These commands let a caller create an image attachment at an explicit
//! source-pixel region, crop it without moving the artwork on the stage, adjust
//! its region, pivot and displayed size, rename the asset that region belongs
//! to, and apply a packed `avengine.texture-atlas` record in one atomic
//! revision.
//!
//! Shared properties of every command here:
//!
//! - attachment, slot and asset identifiers are supplied by the caller and are
//!   never renumbered, re-derived or re-indexed, so two attachments that sample
//!   one shared rectangle stay two records and every existing track that names
//!   them keeps working;
//! - unused atlas regions are ignored, not pruned, so a sheet that declares
//!   more artwork than a project places stays byte-compatible with its record;
//! - every write is one revision and one undo step, and a refusal leaves the
//!   document, revision and history untouched, like every other command;
//! - every write is guarded by the `base_revision` check, atomic refusal and the
//!   schema's region bounds check, and by the narrow `locked_attachments` and
//!   `locked_assets` lists when the record or its sheet is protected.

use std::collections::BTreeMap;

use avengine_animator_schema::{
    AssetId, AtlasMetadata, Attachment, AttachmentId, AttachmentKind, Pivot, SkinId,
    SlotId, SlotSkin, Vec2,
};

use crate::{
    AtlasPlacement, CommandError, ImageRegionChange, find_slot_attachment,
};

/// Create one image attachment from an explicit region, pivot and size.
pub(crate) fn create_image_attachment(
    document: &mut avengine_animator_schema::AnimDocument,
    slot: &SlotId,
    id: &AttachmentId,
    name: String,
    asset: AssetId,
    region: Option<[u16; 4]>,
    pivot: Option<Pivot>,
    size: Vec2,
) -> Result<(), CommandError> {
    if !id.is_valid() {
        return Err(CommandError::invalid_argument(format!(
            "{} is not a valid attachment id",
            id.as_str()
        )));
    }
    if !document.slots.iter().any(|entry| &entry.id == slot) {
        return Err(CommandError::unknown_id("slot", slot.as_str()));
    }
    if find_attachment(document, id).is_some() {
        return Err(CommandError::invalid_argument(format!(
            "attachment {} already exists",
            id.as_str()
        )));
    }
    check_size(size)?;
    check_region(region)?;
    let skin_index = owning_skin(document, slot)?;
    let slot_skin_index = ensure_slot_skin(document, skin_index, slot);
    document.skins[skin_index].slots[slot_skin_index]
        .attachments
        .push(Attachment {
            id: id.clone(),
            name,
            pivot: pivot.unwrap_or_default(),
            kind: AttachmentKind::Image {
                asset,
                region,
                size,
            },
        });
    Ok(())
}

/// Crop one image attachment to a sub-rectangle of its current region.
///
/// The displayed size and the pivot offset are recomputed from the crop, so the
/// pixels keep their size and their place on the stage: only the sampled part of
/// the source changes. A crop needs an explicit current region, because an
/// attachment that samples its whole image does not record the image size.
pub(crate) fn crop_image_attachment(
    document: &mut avengine_animator_schema::AnimDocument,
    slot: &SlotId,
    attachment: &AttachmentId,
    region: [u16; 4],
) -> Result<(), CommandError> {
    let (current, size, pivot) = image_geometry(document, slot, attachment)?;
    let Some(current) = current else {
        return Err(CommandError::invalid_argument(format!(
            "attachment {} samples its whole image and records no source pixels; \
             set an explicit region before cropping it",
            attachment.as_str()
        )));
    };
    check_region(Some(region))?;
    let [ox, oy, ow, oh] = current;
    let [nx, ny, nw, nh] = region;
    if nx < ox || ny < oy || u32::from(nx) + u32::from(nw) > u32::from(ox) + u32::from(ow) {
        return Err(outside_crop(attachment, current, region));
    }
    if u32::from(ny) + u32::from(nh) > u32::from(oy) + u32::from(oh) {
        return Err(outside_crop(attachment, current, region));
    }
    let scale_x = size.x / f64::from(ow);
    let scale_y = size.y / f64::from(oh);
    let new_size = Vec2::new(f64::from(nw) * scale_x, f64::from(nh) * scale_y);
    if !new_size.is_finite() || !(new_size.x > 0.0) || !(new_size.y > 0.0) {
        return Err(CommandError::invalid_argument(format!(
            "cropping {} to {}x{} would give a non-positive displayed size",
            attachment.as_str(),
            nw,
            nh
        )));
    }
    // The drawn image is centred on the pivot, so the offset follows the crop
    // centre: the top-left of the crop is `-ow/2` from the old centre and the
    // document y axis is flipped against source pixel rows.
    let dx = (f64::from(nx) + f64::from(nw) * 0.5)
        - (f64::from(ox) + f64::from(ow) * 0.5);
    let dy = (f64::from(oy) + f64::from(oh) * 0.5)
        - (f64::from(ny) + f64::from(nh) * 0.5);
    let offset = Vec2::new(
        pivot.offset.x + dx * scale_x,
        pivot.offset.y + dy * scale_y,
    );
    if !offset.is_finite() {
        return Err(CommandError::invalid_argument(format!(
            "cropping {} would give a non-finite pivot",
            attachment.as_str()
        )));
    }
    set_image(document, slot, attachment, Some(region), new_size, Some(Pivot {
        offset,
        rotation_rad: pivot.rotation_rad,
    }))
}

/// Replace one image attachment's region, pivot or displayed size.
pub(crate) fn set_image_attachment_region(
    document: &mut avengine_animator_schema::AnimDocument,
    slot: &SlotId,
    attachment: &AttachmentId,
    region: ImageRegionChange,
    pivot: Option<Pivot>,
    size: Option<Vec2>,
) -> Result<(), CommandError> {
    let (current, current_size, current_pivot) = image_geometry(document, slot, attachment)?;
    let region = match region {
        ImageRegionChange::Keep => current,
        ImageRegionChange::Whole => None,
        ImageRegionChange::Region { region } => {
            check_region(Some(region))?;
            Some(region)
        }
    };
    if region.is_none() && current.is_some() && size.is_none() {
        // Dropping the crop keeps the current drawn size, which no longer
        // matches the sampled pixels; a caller that widens a region must say
        // how big the result is.
        return Err(CommandError::invalid_argument(format!(
            "clearing the region of {} needs an explicit displayed size",
            attachment.as_str()
        )));
    }
    let size = size.unwrap_or(current_size);
    check_size(size)?;
    let pivot = match pivot {
        Some(pivot) => {
            if !pivot.is_finite() {
                return Err(CommandError::invalid_argument(format!(
                    "pivot of {} must be finite",
                    attachment.as_str()
                )));
            }
            pivot
        }
        None => current_pivot,
    };
    set_image(document, slot, attachment, region, size, Some(pivot))
}

/// Place one image attachment from source-space geometry.
///
/// `source` is the untrimmed source size in pixels, `pivot` is the record
/// pivot in source pixels from the source top-left, `turns` is the clockwise
/// quarter turn the sheet packing applied and `scale` is rig units per source
/// pixel. The sampled region is the visible page cell after trim and turn, and
/// the displayed size is that cell's extent, so trimming and turning change the
/// region, the size and the rotation while the pivot offset — which depends
/// only on the untrimmed source and the pivot — keeps the visible artwork where
/// it was. The arithmetic is the same one an atlas region placement applies, so
/// a single placed region and a whole atlas import agree.
///
/// Refused atomically as `unknown_id` for an unknown slot or attachment and as
/// `invalid_argument` for a non-image attachment, a non-positive source size or
/// scale, a non-finite pivot, a turn that is not a whole quarter, or a visible
/// cell larger than the source extent it is cut from.
pub(crate) fn place_image_attachment(
    document: &mut avengine_animator_schema::AnimDocument,
    slot: &SlotId,
    attachment: &AttachmentId,
    region: Option<[u16; 4]>,
    source: [u32; 2],
    pivot: [f64; 2],
    turns: u16,
    scale: f64,
) -> Result<(), CommandError> {
    image_geometry(document, slot, attachment)?;
    let (size, pivot) = source_placement(attachment, region, source, pivot, turns, scale)?;
    set_image(document, slot, attachment, region, size, Some(pivot))
}

/// Resolve the displayed size and pivot one source-space placement describes.
fn source_placement(
    attachment: &AttachmentId,
    region: Option<[u16; 4]>,
    source: [u32; 2],
    pivot: [f64; 2],
    turns: u16,
    scale: f64,
) -> Result<(Vec2, Pivot), CommandError> {
    if source[0] == 0 || source[1] == 0 {
        return Err(CommandError::invalid_argument(format!(
            "placement of {} needs a positive untrimmed source width and height",
            attachment.as_str()
        )));
    }
    if !scale.is_finite() || !(scale > 0.0) {
        return Err(CommandError::invalid_argument(format!(
            "placement of {} needs a finite scale greater than zero",
            attachment.as_str()
        )));
    }
    if !pivot[0].is_finite() || !pivot[1].is_finite() {
        return Err(CommandError::invalid_argument(format!(
            "placement pivot of {} must be finite",
            attachment.as_str()
        )));
    }
    let turns = turns % 360;
    if turns % 90 != 0 {
        return Err(CommandError::invalid_argument(format!(
            "placement of {} needs a whole clockwise quarter turn, got {turns} degrees",
            attachment.as_str()
        )));
    }
    check_region(region)?;
    let (visible_width, visible_height) = match region {
        Some([_, _, width, height]) => (u32::from(width), u32::from(height)),
        None => (source[0], source[1]),
    };
    // A quarter turn swaps the source extents in the page cell, so a turned cell
    // is cut from the source with its width and height exchanged.
    let (available_width, available_height) = if matches!(turns, 90 | 270) {
        (source[1], source[0])
    } else {
        (source[0], source[1])
    };
    if visible_width > available_width || visible_height > available_height {
        return Err(CommandError::invalid_argument(format!(
            "visible cell {visible_width}x{visible_height} of {} leaves its \
             {available_width}x{available_height} source extent",
            attachment.as_str()
        )));
    }
    // The drawn image is centred on the pivot, measured from the untrimmed
    // source centre with the document y flip, exactly like the atlas record.
    let size = Vec2::new(
        f64::from(visible_width) * scale,
        f64::from(visible_height) * scale,
    );
    let offset = Vec2::new(
        (f64::from(source[0]) * 0.5 - pivot[0]) * scale,
        (pivot[1] - f64::from(source[1]) * 0.5) * scale,
    );
    let pivot = Pivot {
        offset,
        rotation_rad: f64::from(turns).to_radians(),
    };
    if !size.is_finite() || !(size.x > 0.0) || !(size.y > 0.0) {
        return Err(CommandError::invalid_argument(format!(
            "placement of {} would give a non-positive displayed size",
            attachment.as_str()
        )));
    }
    if !pivot.is_finite() {
        return Err(CommandError::invalid_argument(format!(
            "placement of {} would give a non-finite pivot",
            attachment.as_str()
        )));
    }
    Ok((size, pivot))
}

/// Rename one asset id across textures and every attachment that samples it.
///
/// Attachment ids, slots, pivots, regions and every animation track that names
/// an attachment stay untouched, so a rename never renumbers artwork identity.
pub(crate) fn rename_asset(
    document: &mut avengine_animator_schema::AnimDocument,
    from: &AssetId,
    to: &AssetId,
) -> Result<(), CommandError> {
    if !to.is_valid() {
        return Err(CommandError::invalid_argument(format!(
            "{} is not a valid asset id",
            to.as_str()
        )));
    }
    if from == to {
        return Ok(());
    }
    let declared = document.textures.contains_key(from);
    let referenced = document
        .skins
        .iter()
        .flat_map(|skin| skin.slots.iter())
        .flat_map(|slot_skin| slot_skin.attachments.iter())
        .any(|attachment| attachment_asset(attachment) == Some(from));
    if !declared && !referenced {
        return Err(CommandError::unknown_id("asset", from.as_str()));
    }
    let taken = document.textures.contains_key(to)
        || document
            .skins
            .iter()
            .flat_map(|skin| skin.slots.iter())
            .flat_map(|slot_skin| slot_skin.attachments.iter())
            .any(|attachment| attachment_asset(attachment) == Some(to));
    if taken {
        return Err(CommandError::invalid_argument(format!(
            "asset {} already exists",
            to.as_str()
        )));
    }
    if let Some(path) = document.textures.remove(from) {
        document.textures.insert(to.clone(), path);
    }
    for skin in &mut document.skins {
        for slot_skin in &mut skin.slots {
            for attachment in &mut slot_skin.attachments {
                match &mut attachment.kind {
                    AttachmentKind::Image { asset, .. }
                    | AttachmentKind::Mesh { asset, .. }
                    | AttachmentKind::LinkedMesh { asset, .. } => {
                        if asset == from {
                            *asset = to.clone();
                        }
                    }
                    AttachmentKind::Rect { .. }
                    | AttachmentKind::Circle { .. }
                    | AttachmentKind::Polygon { .. } => {}
                }
            }
        }
    }
    Ok(())
}

/// Apply one packed atlas record as a single atomic revision.
///
/// Each placement creates an image attachment at the region's resolved cell, or
/// updates the attachment of the same id when it already exists in that slot and
/// samples the same asset, so re-importing a corrected sheet keeps every id.
/// Regions the record declares but no placement names are left alone, and two
/// placements may share one region because identity is the attachment id.
pub(crate) fn import_atlas_metadata(
    document: &mut avengine_animator_schema::AnimDocument,
    atlas: &AtlasMetadata,
    sheet: &AssetId,
    sheet_path: Option<String>,
    skin: &SkinId,
    placements: &[AtlasPlacement],
) -> Result<(), CommandError> {
    atlas.validate().map_err(atlas_error)?;
    if !sheet.is_valid() {
        return Err(CommandError::invalid_argument(format!(
            "{} is not a valid asset id",
            sheet.as_str()
        )));
    }
    if !document.skins.iter().any(|entry| &entry.id == skin) {
        return Err(CommandError::unknown_id("skin", skin.as_str()));
    }
    let skin_index = document
        .skins
        .iter()
        .position(|entry| &entry.id == skin)
        .expect("the skin was resolved above");
    let mut seen: BTreeMap<&str, usize> = BTreeMap::new();
    let mut pending = Vec::with_capacity(placements.len());
    for (index, placement) in placements.iter().enumerate() {
        if let Some(first) = seen.insert(placement.attachment.as_str(), index) {
            return Err(CommandError::invalid_argument(format!(
                "placement {} and placement {} both claim attachment {}",
                first,
                index,
                placement.attachment.as_str()
            )));
        }
        if !placement.attachment.is_valid() {
            return Err(CommandError::invalid_argument(format!(
                "{} is not a valid attachment id",
                placement.attachment.as_str()
            )));
        }
        if !document
            .skins[skin_index]
            .slots
            .iter()
            .any(|slot_skin| slot_skin.slot == placement.slot)
            && !document.slots.iter().any(|entry| entry.id == placement.slot)
        {
            return Err(CommandError::unknown_id("slot", placement.slot.as_str()));
        }
        let resolved = atlas.placement(&placement.asset).map_err(atlas_error)?;
        let size = placement.size.unwrap_or_else(|| resolved.size(1.0));
        check_size(size)?;
        let pivot = placement.pivot.unwrap_or_else(|| resolved.pivot(1.0));
        if !pivot.is_finite() {
            return Err(CommandError::invalid_argument(format!(
                "pivot of {} must be finite",
                placement.attachment.as_str()
            )));
        }
        pending.push((placement, resolved.region, size, pivot));
    }
    if let Some(path) = sheet_path {
        document.textures.insert(sheet.clone(), path);
    }
    let current_skin = skin_index;
    for (placement, region, size, pivot) in pending {
        if let Some(existing) = find_attachment(document, &placement.attachment) {
            let (existing_slot, existing_asset) = existing;
            if existing_slot != placement.slot {
                return Err(CommandError::invalid_argument(format!(
                    "attachment {} already exists in slot {}",
                    placement.attachment.as_str(),
                    existing_slot.as_str()
                )));
            }
            let Some(asset) = existing_asset else {
                return Err(CommandError::invalid_argument(format!(
                    "attachment {} is not an image attachment",
                    placement.attachment.as_str()
                )));
            };
            if asset.as_str() != sheet.as_str() {
                return Err(CommandError::invalid_argument(format!(
                    "attachment {} samples {} and cannot be re-imported as {}",
                    placement.attachment.as_str(),
                    asset.as_str(),
                    sheet.as_str()
                )));
            }
            set_image(
                document,
                &placement.slot,
                &placement.attachment,
                Some(region),
                size,
                Some(pivot),
            )?;
            continue;
        }
        let slot_skin_index = ensure_slot_skin(document, current_skin, &placement.slot);
        document.skins[current_skin].slots[slot_skin_index]
            .attachments
            .push(Attachment {
                id: placement.attachment.clone(),
                name: placement.name.clone(),
                pivot,
                kind: AttachmentKind::Image {
                    asset: sheet.clone(),
                    region: Some(region),
                    size,
                },
            });
    }
    Ok(())
}

fn atlas_error(error: avengine_animator_schema::AtlasRecordError) -> CommandError {
    CommandError::invalid_argument(format!("atlas record {}: {}", error.code, error.message))
}

fn outside_crop(
    attachment: &AttachmentId,
    current: [u16; 4],
    requested: [u16; 4],
) -> CommandError {
    CommandError::invalid_argument(format!(
        "crop {}:{} {}x{} of {} leaves the current {}:{} {}x{} region",
        requested[0], requested[1], requested[2], requested[3],
        attachment.as_str(),
        current[0], current[1], current[2], current[3]
    ))
}

fn check_size(size: Vec2) -> Result<(), CommandError> {
    if !size.is_finite() || !(size.x > 0.0) || !(size.y > 0.0) {
        return Err(CommandError::invalid_argument(
            "image attachment size must be finite and positive on both axes",
        ));
    }
    Ok(())
}

fn check_region(region: Option<[u16; 4]>) -> Result<(), CommandError> {
    if let Some([x, y, width, height]) = region {
        if width == 0 || height == 0 {
            return Err(CommandError::invalid_argument(format!(
                "region {x}:{y} has no area; width and height must be greater than zero"
            )));
        }
        if u32::from(x) + u32::from(width) > u32::from(u16::MAX)
            || u32::from(y) + u32::from(height) > u32::from(u16::MAX)
        {
            return Err(CommandError::invalid_argument(
                "region leaves the source-pixel coordinate range",
            ));
        }
    }
    Ok(())
}

/// Attachment identity of every image-side record in the document.
fn find_attachment(
    document: &avengine_animator_schema::AnimDocument,
    id: &AttachmentId,
) -> Option<(SlotId, Option<AssetId>)> {
    document
        .skins
        .iter()
        .flat_map(|skin| skin.slots.iter())
        .flat_map(|slot_skin| {
            slot_skin
                .attachments
                .iter()
                .map(move |attachment| (slot_skin.slot.clone(), attachment))
        })
        .find(|(_, attachment)| &attachment.id == id)
        .map(|(slot, attachment)| (slot, attachment_asset(attachment).cloned()))
}

fn attachment_asset(attachment: &Attachment) -> Option<&AssetId> {
    match &attachment.kind {
        AttachmentKind::Image { asset, .. }
        | AttachmentKind::Mesh { asset, .. }
        | AttachmentKind::LinkedMesh { asset, .. } => Some(asset),
        AttachmentKind::Rect { .. }
        | AttachmentKind::Circle { .. }
        | AttachmentKind::Polygon { .. } => None,
    }
}

/// Read one image attachment's region, displayed size and pivot.
fn image_geometry(
    document: &avengine_animator_schema::AnimDocument,
    slot: &SlotId,
    attachment: &AttachmentId,
) -> Result<(Option<[u16; 4]>, Vec2, Pivot), CommandError> {
    let found = find_slot_attachment(document, slot, attachment)
        .ok_or_else(|| CommandError::unknown_id("attachment", attachment.as_str()))?;
    match &found.kind {
        AttachmentKind::Image { region, size, .. } => Ok((*region, *size, found.pivot)),
        AttachmentKind::Mesh { .. } => Err(CommandError::invalid_argument(format!(
            "attachment {} is a mesh; its region follows its UVs and vertices",
            attachment.as_str()
        ))),
        AttachmentKind::LinkedMesh { .. } => Err(CommandError::invalid_argument(format!(
            "attachment {} is a linked mesh; its region follows its source geometry",
            attachment.as_str()
        ))),
        _ => Err(CommandError::invalid_argument(format!(
            "attachment {} is not an image attachment",
            attachment.as_str()
        ))),
    }
}

fn set_image(
    document: &mut avengine_animator_schema::AnimDocument,
    slot: &SlotId,
    attachment: &AttachmentId,
    region: Option<[u16; 4]>,
    size: Vec2,
    pivot: Option<Pivot>,
) -> Result<(), CommandError> {
    let found = document
        .skins
        .iter_mut()
        .flat_map(|skin| skin.slots.iter_mut())
        .filter(|slot_skin| &slot_skin.slot == slot)
        .flat_map(|slot_skin| slot_skin.attachments.iter_mut())
        .find(|entry| &entry.id == attachment)
        .ok_or_else(|| CommandError::unknown_id("attachment", attachment.as_str()))?;
    let AttachmentKind::Image {
        region: current_region,
        size: current_size,
        ..
    } = &mut found.kind
    else {
        return Err(CommandError::invalid_argument(format!(
            "attachment {} is not an image attachment",
            attachment.as_str()
        )));
    };
    *current_region = region;
    *current_size = size;
    if let Some(pivot) = pivot {
        found.pivot = pivot;
    }
    Ok(())
}

fn owning_skin(
    document: &avengine_animator_schema::AnimDocument,
    slot: &SlotId,
) -> Result<usize, CommandError> {
    if let Some(index) = document
        .skins
        .iter()
        .position(|skin| skin.slots.iter().any(|slot_skin| &slot_skin.slot == slot))
    {
        return Ok(index);
    }
    match document.default_skin.as_str() {
        "" => Ok(0),
        default => document
            .skins
            .iter()
            .position(|skin| skin.id.as_str() == default)
            .ok_or_else(|| CommandError::unknown_id("skin", default)),
    }
}

fn ensure_slot_skin(
    document: &mut avengine_animator_schema::AnimDocument,
    skin_index: usize,
    slot: &SlotId,
) -> usize {
    if let Some(index) = document.skins[skin_index]
        .slots
        .iter()
        .position(|slot_skin| &slot_skin.slot == slot)
    {
        return index;
    }
    document.skins[skin_index].slots.push(SlotSkin {
        slot: slot.clone(),
        attachments: Vec::new(),
    });
    document.skins[skin_index].slots.len() - 1
}
