//! Bounded atlas region preview and validation over one document.
//!
//! A document records regions, not sheets: an attachment names an asset and a
//! source-pixel rectangle, and several attachments may name the *same*
//! rectangle because identity is the attachment id. A packed
//! `avengine.texture-atlas` record names regions by asset instead, so the two
//! indexes never line up one to one. This module answers the three questions a
//! caller needs before it edits either side:
//!
//! - which record regions no attachment samples (unused, and never pruned);
//! - which record regions several attachments share (shared aliases, and never
//!   collapsed into one attachment);
//! - which attachments sample the sheet outside every declared region, or
//!   leave the declared sheet size (a stale region the caller must fix).
//!
//! Both calls are bounded: a preview returns at most
//! [`MAX_ATLAS_REGION_ROWS`] region rows with every attachment that shares them,
//! and validation stops at the first violation instead of walking a snapshot.

use avengine_animator_schema::{
    AnimDocument, AssetId, AtlasMetadata, AtlasRecordError, AtlasRegionRecord, AttachmentId,
    AttachmentKind, SlotId, Vec2,
};
use serde::{Deserialize, Serialize};

/// Most region rows one preview call returns.
pub const MAX_ATLAS_REGION_ROWS: usize = 64;
/// Most attachment rows one region row carries.
pub const MAX_ATLAS_REGION_ATTACHMENTS: usize = 32;

/// Which regions one preview call asks for.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct AtlasRegionQuery {
    /// Keep only this region asset.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asset: Option<AssetId>,
    /// Keep only regions an attachment of this slot samples.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slot: Option<SlotId>,
    /// Row bound; clamped to [`MAX_ATLAS_REGION_ROWS`], zero means the maximum.
    #[serde(default)]
    pub limit: usize,
}

/// One attachment that samples a declared region.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AtlasRegionAttachmentRow {
    /// Stable attachment id, the only region-bearing identity.
    pub attachment: AttachmentId,
    /// Slot that shows the attachment.
    pub slot: SlotId,
    /// Source-pixel region the attachment records.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub region: Option<[u16; 4]>,
    /// Displayed size in rig units.
    pub size: Vec2,
}

/// One declared region and every attachment that samples it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AtlasRegionRow {
    /// Region identity inside the sheet.
    pub asset: AssetId,
    /// Untrimmed page cell in sheet pixels.
    pub cell: [u16; 4],
    /// Decoded untrimmed source size in pixels.
    pub source: [u32; 2],
    /// Opaque sub-rectangle inside the source, when the record trims it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trim: Option<[u16; 4]>,
    /// Clockwise quarter turns applied while packing.
    pub rotated: u16,
    /// Pivot in source pixels from the source top-left.
    pub pivot: [f64; 2],
    /// Attachments that sample this region, bounded by
    /// [`MAX_ATLAS_REGION_ATTACHMENTS`].
    pub attachments: Vec<AtlasRegionAttachmentRow>,
    /// Whether the record declares more attachments than this row lists.
    pub truncated: bool,
    /// Whether no attachment samples this region.
    pub unused: bool,
    /// Whether more than one attachment samples this region.
    pub shared: bool,
}

/// One bounded preview of a packed sheet against the document.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AtlasRegionPreview {
    /// Sheet file the record names.
    pub image: String,
    /// Record version this preview read.
    pub version: u32,
    /// Declared sheet size in pixels.
    pub size: [u32; 2],
    /// Transparent gutter per side of every cell.
    pub padding: u32,
    /// Regions the record declares, before filtering.
    pub region_count: usize,
    /// Region rows this call returns.
    pub rows: Vec<AtlasRegionRow>,
    /// Whether filtering dropped rows that exist.
    pub truncated: bool,
    /// Declared regions no attachment samples.
    pub unused_regions: usize,
    /// Declared regions more than one attachment samples.
    pub shared_regions: usize,
    /// Attachments of the sheet that sample no declared region.
    pub undeclared_attachments: usize,
}

/// One blocking region violation found by [`validate_atlas_regions`].
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AtlasRegionViolation {
    /// Stable code, `invalid_record`, `region_out_of_bounds` or
    /// `undeclared_region`.
    pub code: String,
    /// Attachment the violation names, when it names one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attachment: Option<AttachmentId>,
    /// Region asset the violation names, when it names one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asset: Option<AssetId>,
    /// Actionable sentence; callers show it unchanged.
    pub detail: String,
}

/// Every image-side attachment the document places on `sheet`.
fn sheet_attachments<'a>(
    document: &'a AnimDocument,
    sheet: &'a AssetId,
) -> impl Iterator<Item = (&'a SlotId, &'a AttachmentId, Option<[u16; 4]>, Vec2)> + 'a {
    document
        .skins
        .iter()
        .flat_map(|skin| skin.slots.iter())
        .flat_map(move |slot_skin| {
            slot_skin.attachments.iter().filter_map(move |attachment| {
                let (asset, region) = match &attachment.kind {
                    AttachmentKind::Image { asset, region, .. }
                    | AttachmentKind::Mesh { asset, region, .. }
                    | AttachmentKind::LinkedMesh { asset, region, .. } => (asset, *region),
                    _ => return None,
                };
                (asset == sheet).then_some((
                    &slot_skin.slot,
                    &attachment.id,
                    region,
                    match &attachment.kind {
                        AttachmentKind::Image { size, .. } => *size,
                        _ => Vec2::ZERO,
                    },
                ))
            })
        })
}

/// Whether one attachment region samples this declared region.
///
/// A record may trim a region, so an attachment that predates the trim samples
/// the whole untrimmed cell and one written after it samples the visible cell;
/// both belong to the same declared region.
fn samples(record: &AtlasRegionRecord, region: Option<[u16; 4]>) -> bool {
    let Some(region) = region else {
        return false;
    };
    let cell = cell_of(record);
    let visible = record.visible_cell();
    let visible = [
        u16::try_from(visible.x).unwrap_or(u16::MAX),
        u16::try_from(visible.y).unwrap_or(u16::MAX),
        u16::try_from(visible.width).unwrap_or(u16::MAX),
        u16::try_from(visible.height).unwrap_or(u16::MAX),
    ];
    region == cell || region == visible
}

fn cell_of(record: &AtlasRegionRecord) -> [u16; 4] {
    [
        u16::try_from(record.x).unwrap_or(u16::MAX),
        u16::try_from(record.y).unwrap_or(u16::MAX),
        u16::try_from(record.width).unwrap_or(u16::MAX),
        u16::try_from(record.height).unwrap_or(u16::MAX),
    ]
}

/// Preview one packed sheet against the document, bounded by the query.
///
/// Unused regions and shared aliases are reported, never pruned or merged: the
/// document keeps every attachment id it had.
///
/// # Errors
///
/// Returns the record's own [`AtlasRecordError`] when the sheet metadata is not
/// a valid `avengine.texture-atlas` record.
pub fn preview_atlas_regions(
    document: &AnimDocument,
    atlas: &AtlasMetadata,
    sheet: &AssetId,
    query: &AtlasRegionQuery,
) -> Result<AtlasRegionPreview, AtlasRecordError> {
    atlas.validate()?;
    let limit = if query.limit == 0 {
        MAX_ATLAS_REGION_ROWS
    } else {
        query.limit.min(MAX_ATLAS_REGION_ROWS)
    };
    let attachments: Vec<(&SlotId, &AttachmentId, Option<[u16; 4]>, Vec2)> =
        sheet_attachments(document, sheet).collect();
    let mut rows = Vec::new();
    let mut unused_regions = 0;
    let mut shared_regions = 0;
    let mut matched = vec![false; attachments.len()];
    let mut visible_total = 0;
    for record in &atlas.regions {
        let mut row_attachments = Vec::new();
        for (index, (slot, id, region, size)) in attachments.iter().enumerate() {
            if samples(record, *region) {
                matched[index] = true;
                if row_attachments.len() < MAX_ATLAS_REGION_ATTACHMENTS {
                    row_attachments.push(AtlasRegionAttachmentRow {
                        attachment: (*id).clone(),
                        slot: (*slot).clone(),
                        region: *region,
                        size: *size,
                    });
                }
            }
        }
        let unused = row_attachments.is_empty();
        if unused {
            unused_regions += 1;
        }
        if row_attachments.len() > 1 {
            shared_regions += 1;
        }
        let keep = match (&query.asset, &query.slot) {
            (Some(asset), _) => &record.asset == asset,
            (None, Some(slot)) => row_attachments.iter().any(|row| &row.slot == slot),
            (None, None) => true,
        };
        if !keep {
            continue;
        }
        visible_total += 1;
        if rows.len() >= limit {
            continue;
        }
        let source = record.source_size();
        rows.push(AtlasRegionRow {
            asset: record.asset.clone(),
            cell: cell_of(record),
            source: [source.width, source.height],
            trim: record.trim.map(|trim| {
                [
                    u16::try_from(trim.x).unwrap_or(u16::MAX),
                    u16::try_from(trim.y).unwrap_or(u16::MAX),
                    u16::try_from(trim.width).unwrap_or(u16::MAX),
                    u16::try_from(trim.height).unwrap_or(u16::MAX),
                ]
            }),
            rotated: record.quarter_turns(),
            pivot: {
                let (x, y) = record.source_pivot();
                [x, y]
            },
            truncated: row_attachments.len() > MAX_ATLAS_REGION_ATTACHMENTS,
            shared: row_attachments.len() > 1,
            attachments: row_attachments,
            unused,
        });
    }
    let undeclared_attachments = matched.iter().filter(|matched| !**matched).count();
    Ok(AtlasRegionPreview {
        image: atlas.image.clone(),
        version: atlas.version,
        size: [atlas.size.width, atlas.size.height],
        padding: atlas.padding,
        region_count: atlas.regions.len(),
        rows,
        truncated: visible_total > limit,
        unused_regions,
        shared_regions,
        undeclared_attachments,
    })
}

/// Validate that every attachment of `sheet` stays inside the declared sheet and
/// samples a region the record declares.
///
/// Shared aliases and unused regions are legal and never reported here: they are
/// a property of authoring, not a violation.
///
/// # Errors
///
/// Returns the first violation as an [`AtlasRegionViolation`]; the record's own
/// validation failure is reported with code `invalid_record`.
pub fn validate_atlas_regions(
    document: &AnimDocument,
    atlas: &AtlasMetadata,
    sheet: &AssetId,
) -> Result<(), AtlasRegionViolation> {
    atlas.validate().map_err(|error| AtlasRegionViolation {
        code: error.code.as_str().to_owned(),
        attachment: None,
        asset: None,
        detail: error.message,
    })?;
    for (_, id, region, _) in sheet_attachments(document, sheet) {
        let Some([x, y, width, height]) = region else {
            continue;
        };
        if u32::from(x) + u32::from(width) > atlas.size.width
            || u32::from(y) + u32::from(height) > atlas.size.height
        {
            return Err(AtlasRegionViolation {
                code: "region_out_of_bounds".to_owned(),
                attachment: Some(id.clone()),
                asset: Some(sheet.clone()),
                detail: format!(
                    "attachment samples {}:{} {}x{}, outside the {}x{} sheet",
                    x, y, width, height, atlas.size.width, atlas.size.height
                ),
            });
        }
        if !atlas
            .regions
            .iter()
            .any(|record| samples(record, Some([x, y, width, height])))
        {
            return Err(AtlasRegionViolation {
                code: "undeclared_region".to_owned(),
                attachment: Some(id.clone()),
                asset: Some(sheet.clone()),
                detail: format!(
                    "attachment samples {}:{} {}x{}, which the sheet record does not declare",
                    x, y, width, height
                ),
            });
        }
    }
    Ok(())
}
