//! `avengine.texture-atlas` metadata record shared by the planner, the
//! standalone reader and the document command layer.
//!
//! The record describes one packed sheet: the sheet file, its pixel size, the
//! transparent gutter and one region per asset. Region identity is the asset
//! id, never a file name, an index or a rectangle, so two attachments that
//! share one rectangle stay two records in the document while the sheet keeps
//! a single region.
//!
//! Version 1 carries `asset`, `path`, `x`, `y`, `width`, `height` and `source`,
//! where `source` always equals `width`/`height`. Version 2 adds only optional
//! members, so every v1 record keeps parsing and serializing unchanged:
//!
//! | Member | Meaning |
//! | --- | --- |
//! | region `x`, `y`, `width`, `height` | untrimmed cell in page pixels |
//! | region `trim` | opaque sub-rectangle measured inside `source` |
//! | region `rotated` | clockwise quarter turns applied while packing |
//! | region `pivot` | pivot in source pixels from the source top-left |
//! | page `assets[]` | one `asset`, `path`, `source` row per declared asset |
//!
//! A consumer that does not understand a member falls back to the whole
//! untrimmed cell and `rotated: 0`, which is exactly what v1 describes.
//!
//! This module owns the record, its validation and the pure geometry that turns
//! a region back into a document attachment placement. It reads no document,
//! opens no file and samples no pose.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

use serde::{Deserialize, Serialize};

use crate::geometry::{Pivot, Vec2};
use crate::id::AssetId;

/// Record format tag written into every sheet metadata file.
pub const ATLAS_FORMAT: &str = "avengine.texture-atlas";
/// Oldest record version this module still reads.
pub const ATLAS_MIN_VERSION: u32 = 1;
/// Newest record version this module reads and the version it writes.
pub const ATLAS_VERSION: u32 = 2;
/// Longest allowed sheet side, matching the per-image header limit.
pub const ATLAS_MAX_DIMENSION: u32 = 8192;
/// Largest allowed sheet pixel count; a 4096 × 4096 sheet exactly fits.
pub const ATLAS_MAX_PIXELS: u64 = 16_777_216;
/// Most regions one sheet record may declare.
pub const ATLAS_MAX_REGIONS: usize = 512;
/// Largest accepted transparent gutter per side of a cell.
pub const ATLAS_MAX_PADDING: u32 = 64;
/// Gutter the planner uses when a record does not say otherwise.
pub const ATLAS_PADDING: u32 = 1;

/// Stable machine-readable failure reasons shared with the standalone reader.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AtlasErrorCode {
    /// The record is malformed, out of range or otherwise unusable.
    InvalidRecord,
    /// The record declares a version this module does not read.
    UnsupportedVersion,
    /// A region cell leaves the declared sheet.
    RegionOutOfBounds,
    /// A trim rectangle leaves the declared source.
    TrimOutOfBounds,
    /// A rotated region's cell is not the rotated source shape.
    RotatedDimensions,
    /// Two regions of one sheet name the same asset.
    DuplicateAsset,
    /// The record declares more regions than one sheet may hold.
    TooManyRegions,
    /// An edit named a region the sheet does not declare.
    UnknownRegion,
    /// An edit would give two regions the same asset id.
    DuplicateRename,
    /// An edit produced a non-finite or out-of-range value.
    InvalidEdit,
}

impl AtlasErrorCode {
    /// Lowercase wire name, identical to the standalone reader's codes.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::InvalidRecord => "invalid_atlas",
            Self::UnsupportedVersion => "unsupported_version",
            Self::RegionOutOfBounds => "region_out_of_bounds",
            Self::TrimOutOfBounds => "trim_out_of_bounds",
            Self::RotatedDimensions => "rotated_dimensions",
            Self::DuplicateAsset => "duplicate_asset",
            Self::TooManyRegions => "too_many_regions",
            Self::UnknownRegion => "unknown_region",
            Self::DuplicateRename => "duplicate_rename",
            Self::InvalidEdit => "invalid_edit",
        }
    }
}

impl fmt::Display for AtlasErrorCode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// One typed refusal from atlas record parsing, validation or editing.
#[derive(Clone, Debug, PartialEq)]
pub struct AtlasRecordError {
    /// Stable wire code the reader and the command layer both report.
    pub code: AtlasErrorCode,
    /// Record path or member the failure points at.
    pub path: String,
    /// Actionable sentence; consumers show it unchanged.
    pub message: String,
}

impl AtlasRecordError {
    fn new(code: AtlasErrorCode, path: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code,
            path: path.into(),
            message: message.into(),
        }
    }
}

impl fmt::Display for AtlasRecordError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for AtlasRecordError {}

/// Sheet or source extent in pixels.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AtlasSize {
    pub width: u32,
    pub height: u32,
}

impl AtlasSize {
    #[must_use]
    pub const fn new(width: u32, height: u32) -> Self {
        Self { width, height }
    }

    fn validate(&self, path: &str, field: &str) -> Result<(), AtlasRecordError> {
        for (name, value) in [("width", self.width), ("height", self.height)] {
            if value == 0 || value > ATLAS_MAX_DIMENSION {
                return Err(AtlasRecordError::new(
                    AtlasErrorCode::InvalidRecord,
                    path,
                    format!(
                        "{field}.{name} must be an integer in 1..={ATLAS_MAX_DIMENSION}, got {value}"
                    ),
                ));
            }
        }
        Ok(())
    }

    /// Continuous centre in the same pixel space.
    #[must_use]
    pub fn centre(self) -> (f64, f64) {
        (
            f64::from(self.width) * 0.5,
            f64::from(self.height) * 0.5,
        )
    }
}

/// One non-negative pixel rectangle; `x`/`y` may be zero, sizes may not.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AtlasRect {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

impl AtlasRect {
    #[must_use]
    pub const fn new(x: u32, y: u32, width: u32, height: u32) -> Self {
        Self {
            x,
            y,
            width,
            height,
        }
    }

    fn validate(&self, path: &str, field: &str) -> Result<(), AtlasRecordError> {
        for (name, value, min) in [
            ("x", self.x, 0),
            ("y", self.y, 0),
            ("width", self.width, 1),
            ("height", self.height, 1),
        ] {
            if value < min || value > ATLAS_MAX_DIMENSION {
                return Err(AtlasRecordError::new(
                    AtlasErrorCode::InvalidRecord,
                    path,
                    format!(
                        "{field}.{name} must be an integer in {min}..={ATLAS_MAX_DIMENSION}, got {value}"
                    ),
                ));
            }
        }
        Ok(())
    }

    /// Whether this rectangle lies inside `size` with non-zero extents.
    #[must_use]
    pub fn fits_inside(self, size: AtlasSize) -> bool {
        self.width > 0
            && self.height > 0
            && self.x.saturating_add(self.width) <= size.width
            && self.y.saturating_add(self.height) <= size.height
    }

    /// Continuous centre in the same pixel space.
    #[must_use]
    pub fn centre(self) -> (f64, f64) {
        (
            f64::from(self.x) + f64::from(self.width) * 0.5,
            f64::from(self.y) + f64::from(self.height) * 0.5,
        )
    }
}

/// Pivot in source pixels measured from the source top-left.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct AtlasPivot {
    pub x: f64,
    pub y: f64,
}

impl AtlasPivot {
    #[must_use]
    pub const fn new(x: f64, y: f64) -> Self {
        Self { x, y }
    }
}

/// One asset's declared rectangle inside one sheet.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AtlasRegionRecord {
    /// Stable region identity inside this sheet.
    pub asset: AssetId,
    /// Document-relative source path recorded by the planner, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    /// Untrimmed cell left edge in page pixels.
    pub x: u32,
    /// Untrimmed cell top edge in page pixels.
    pub y: u32,
    /// Untrimmed cell width in page pixels.
    pub width: u32,
    /// Untrimmed cell height in page pixels.
    pub height: u32,
    /// Decoded size of the untrimmed source; absent means `width` × `height`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<AtlasSize>,
    /// Opaque sub-rectangle measured inside `source`; absent means no trim.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trim: Option<AtlasRect>,
    /// Clockwise quarter turns applied while packing; absent means `0`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rotated: Option<u16>,
    /// Pivot in source pixels; absent means the source centre.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pivot: Option<AtlasPivot>,
    /// Every member this version does not model, kept exactly as the reader
    /// parsed it and written back unchanged, so a newer record loses nothing
    /// when an older tool edits one region.
    #[serde(flatten, default)]
    pub extra: BTreeMap<String, serde_json::Value>,
}

impl AtlasRegionRecord {
    /// Untrimmed source size, defaulting to the cell extents a v1 record names.
    #[must_use]
    pub fn source_size(&self) -> AtlasSize {
        self.source
            .unwrap_or(AtlasSize::new(self.width, self.height))
    }

    /// The opaque rectangle inside `source`, or the whole source.
    #[must_use]
    pub fn trim_rect(&self) -> AtlasRect {
        self.trim.unwrap_or_else(|| {
            let source = self.source_size();
            AtlasRect::new(0, 0, source.width, source.height)
        })
    }

    /// Normalized quarter turns: `0`, `90`, `180` or `270`.
    #[must_use]
    pub fn quarter_turns(&self) -> u16 {
        self.rotated.unwrap_or(0)
    }

    /// Truncated quarter turns as `90`-degree steps, for geometry callers.
    #[must_use]
    pub fn turn_count(&self) -> u16 {
        self.quarter_turns() / 90
    }

    /// Pivot in source pixels, defaulting to the source centre.
    #[must_use]
    pub fn source_pivot(&self) -> (f64, f64) {
        match self.pivot {
            Some(pivot) => (pivot.x, pivot.y),
            None => self.source_size().centre(),
        }
    }

    /// Page rectangle of the visible (trimmed) artwork.
    #[must_use]
    pub fn visible_cell(&self) -> AtlasRect {
        let source = self.source_size();
        let rect = source_rect_to_cell(source, self.quarter_turns(), self.trim_rect());
        AtlasRect::new(
            self.x.saturating_add(rect.x),
            self.y.saturating_add(rect.y),
            rect.width,
            rect.height,
        )
    }

    fn validate(&self, path: &str, index: usize, sheet: AtlasSize) -> Result<(), AtlasRecordError> {
        let label = format!("{path}: region {index} ({})", self.asset.as_str());
        if !self.asset.is_valid() {
            return Err(AtlasRecordError::new(
                AtlasErrorCode::InvalidRecord,
                label,
                "asset must match the document asset id grammar",
            ));
        }
        AtlasRect::new(self.x, self.y, self.width, self.height).validate(&label, "cell")?;
        if self.x + self.width > sheet.width || self.y + self.height > sheet.height {
            return Err(AtlasRecordError::new(
                AtlasErrorCode::RegionOutOfBounds,
                label,
                format!(
                    "cell {}:{} {}x{} leaves the {}x{} sheet",
                    self.x, self.y, self.width, self.height, sheet.width, sheet.height
                ),
            ));
        }
        if let Some(source) = self.source {
            source.validate(&label, "source")?;
        }
        let source = self.source_size();
        let turns = self.quarter_turns();
        if !matches!(turns, 0 | 90 | 180 | 270) {
            return Err(AtlasRecordError::new(
                AtlasErrorCode::InvalidRecord,
                label,
                format!("rotated must be one of 0, 90, 180, 270, got {turns}"),
            ));
        }
        if turns != 0 {
            let expected = if turns == 180 {
                source
            } else {
                AtlasSize::new(source.height, source.width)
            };
            if self.width != expected.width || self.height != expected.height {
                return Err(AtlasRecordError::new(
                    AtlasErrorCode::RotatedDimensions,
                    label,
                    format!(
                        "rotated {turns} but the {}x{} cell does not match the {}x{} rotated source",
                        self.width, self.height, expected.width, expected.height
                    ),
                ));
            }
        }
        if let Some(trim) = self.trim {
            trim.validate(&label, "trim")?;
            if !trim.fits_inside(source) {
                return Err(AtlasRecordError::new(
                    AtlasErrorCode::TrimOutOfBounds,
                    label,
                    format!(
                        "trim {}:{} {}x{} leaves the {}x{} source",
                        trim.x, trim.y, trim.width, trim.height, source.width, source.height
                    ),
                ));
            }
        }
        if let Some(pivot) = self.pivot {
            if !pivot.x.is_finite() || !pivot.y.is_finite() {
                return Err(AtlasRecordError::new(
                    AtlasErrorCode::InvalidRecord,
                    label,
                    "pivot must be finite source-pixel coordinates",
                ));
            }
        }
        if let Some(declared) = &self.path {
            if declared.is_empty() {
                return Err(AtlasRecordError::new(
                    AtlasErrorCode::InvalidRecord,
                    label,
                    "path must be a non-empty string or absent",
                ));
            }
        }
        Ok(())
    }
}

/// One asset row of the optional page-level `assets[]` index.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AtlasAssetRecord {
    pub asset: AssetId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<AtlasSize>,
    /// Members this version does not model, written back unchanged.
    #[serde(flatten, default)]
    pub extra: BTreeMap<String, serde_json::Value>,
}

/// One parsed `avengine.texture-atlas` metadata record.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AtlasMetadata {
    pub format: String,
    pub version: u32,
    /// Sheet file name or document-relative path.
    pub image: String,
    /// Sheet size in pixels.
    pub size: AtlasSize,
    /// Transparent gutter per side of every cell.
    #[serde(default = "default_padding")]
    pub padding: u32,
    /// One region per asset, sorted by asset id after validation.
    pub regions: Vec<AtlasRegionRecord>,
    /// Optional page-level asset index; regions stay the only index.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub assets: Option<Vec<AtlasAssetRecord>>,
    /// Every page-level member this version does not model, kept exactly as the
    /// reader parsed it and written back unchanged.
    #[serde(flatten, default)]
    pub extra: BTreeMap<String, serde_json::Value>,
}

const fn default_padding() -> u32 {
    ATLAS_PADDING
}

/// Where one atlas region puts its artwork on the sheet and how a document
/// attachment must sample it to draw the untrimmed source unchanged.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct AtlasRegionPlacement {
    /// Document source region in sheet pixels, covering exactly the visible
    /// artwork after trim.
    pub region: [u16; 4],
    /// Visible extents in source pixels before any rig-unit scale.
    pub size_px: [f64; 2],
    /// Attachment-local offset of the visible centre from the pivot, in source
    /// pixels with the document y flip applied (positive y is up).
    pub offset_px: [f64; 2],
    /// Attachment rotation that undoes the packing quarter turn.
    pub rotation_rad: f64,
    /// Quarter turns the region carries, for previews and diagnostics.
    pub rotated: u16,
    /// Whether the region samples less than its whole untrimmed cell.
    pub trimmed: bool,
}

impl AtlasRegionPlacement {
    /// Displayed size in rig units for `scale` rig units per source pixel.
    #[must_use]
    pub fn size(&self, scale: f64) -> Vec2 {
        Vec2::new(self.size_px[0] * scale, self.size_px[1] * scale)
    }

    /// Attachment pivot for `scale` rig units per source pixel.
    #[must_use]
    pub fn pivot(&self, scale: f64) -> Pivot {
        Pivot {
            offset: Vec2::new(self.offset_px[0] * scale, self.offset_px[1] * scale),
            rotation_rad: self.rotation_rad,
        }
    }
}

/// Map one continuous source-pixel point into its packed cell.
///
/// `turns` is the clockwise quarter turn applied while packing, so `(0, 0)`
/// moves to the top-right corner of a `90`-turn cell and to the bottom-left
/// corner of a `270`-turn cell.
#[must_use]
pub fn source_point_to_cell(source: AtlasSize, turns: u16, point: (f64, f64)) -> (f64, f64) {
    let width = f64::from(source.width);
    let height = f64::from(source.height);
    match turns {
        90 => (height - point.1, point.0),
        180 => (width - point.0, height - point.1),
        270 => (point.1, width - point.0),
        _ => point,
    }
}

/// Map one source-pixel rectangle into its packed cell.
///
/// A `90` or `270` turn swaps the rectangle's extents; a `180` turn keeps them.
#[must_use]
pub fn source_rect_to_cell(source: AtlasSize, turns: u16, rect: AtlasRect) -> AtlasRect {
    let left = f64::from(rect.x);
    let top = f64::from(rect.y);
    let right = left + f64::from(rect.width);
    let bottom = top + f64::from(rect.height);
    let corners = [
        source_point_to_cell(source, turns, (left, top)),
        source_point_to_cell(source, turns, (right, top)),
        source_point_to_cell(source, turns, (left, bottom)),
        source_point_to_cell(source, turns, (right, bottom)),
    ];
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for (x, y) in corners {
        min_x = min_x.min(x);
        min_y = min_y.min(y);
        max_x = max_x.max(x);
        max_y = max_y.max(y);
    }
    AtlasRect::new(
        min_x.round() as u32,
        min_y.round() as u32,
        (max_x - min_x).round() as u32,
        (max_y - min_y).round() as u32,
    )
}

impl AtlasMetadata {
    /// Parse and validate one metadata document.
    ///
    /// # Errors
    ///
    /// Returns [`AtlasRecordError`] with code `invalid_atlas` for malformed
    /// JSON and the validation code for a well-formed record that breaks the
    /// contract.
    pub fn parse_json(text: &str) -> Result<Self, AtlasRecordError> {
        let record: Self = serde_json::from_str(text).map_err(|error| {
            AtlasRecordError::new(
                AtlasErrorCode::InvalidRecord,
                "<record>",
                format!("cannot read an {ATLAS_FORMAT} record: {error}"),
            )
        })?;
        record.validate()?;
        Ok(record)
    }

    /// Serialize as the same pretty two-space JSON the planner writes.
    ///
    /// # Errors
    ///
    /// Returns the `serde_json` error for a record that cannot be written.
    pub fn to_json_pretty(&self) -> Result<String, serde_json::Error> {
        let mut text = serde_json::to_string_pretty(self)?;
        text.push('\n');
        Ok(text)
    }

    /// Validate the whole record: format, version, sheet, gutter and regions.
    ///
    /// # Errors
    ///
    /// Returns the first contract violation with its stable code.
    pub fn validate(&self) -> Result<(), AtlasRecordError> {
        if self.format != ATLAS_FORMAT {
            return Err(AtlasRecordError::new(
                AtlasErrorCode::InvalidRecord,
                "<record>",
                format!("format must be {ATLAS_FORMAT}, got {}", self.format),
            ));
        }
        if self.version < ATLAS_MIN_VERSION {
            return Err(AtlasRecordError::new(
                AtlasErrorCode::InvalidRecord,
                "<record>",
                format!("version must be at least {ATLAS_MIN_VERSION}"),
            ));
        }
        if self.version > ATLAS_VERSION {
            return Err(AtlasRecordError::new(
                AtlasErrorCode::UnsupportedVersion,
                "<record>",
                format!(
                    "version {} is newer than the supported {ATLAS_VERSION}",
                    self.version
                ),
            ));
        }
        if self.image.is_empty() {
            return Err(AtlasRecordError::new(
                AtlasErrorCode::InvalidRecord,
                "<record>",
                "image must name the sheet file",
            ));
        }
        self.size.validate("<record>", "size")?;
        if u64::from(self.size.width) * u64::from(self.size.height) > ATLAS_MAX_PIXELS {
            return Err(AtlasRecordError::new(
                AtlasErrorCode::InvalidRecord,
                "<record>",
                format!(
                    "sheet {}x{} is above the {ATLAS_MAX_PIXELS} pixel bound",
                    self.size.width, self.size.height
                ),
            ));
        }
        if self.padding > ATLAS_MAX_PADDING {
            return Err(AtlasRecordError::new(
                AtlasErrorCode::InvalidRecord,
                "<record>",
                format!("padding must be at most {ATLAS_MAX_PADDING}"),
            ));
        }
        if self.regions.len() > ATLAS_MAX_REGIONS {
            return Err(AtlasRecordError::new(
                AtlasErrorCode::TooManyRegions,
                "<record>",
                format!(
                    "{} regions are above the {ATLAS_MAX_REGIONS} region bound",
                    self.regions.len()
                ),
            ));
        }
        let mut seen = BTreeSet::new();
        for (index, region) in self.regions.iter().enumerate() {
            region.validate("<record>", index, self.size)?;
            if !seen.insert(region.asset.as_str()) {
                return Err(AtlasRecordError::new(
                    AtlasErrorCode::DuplicateAsset,
                    "<record>",
                    format!(
                        "region {} is declared twice; one asset is one region per sheet",
                        region.asset.as_str()
                    ),
                ));
            }
        }
        if let Some(assets) = &self.assets {
            for (index, asset) in assets.iter().enumerate() {
                if !asset.asset.is_valid() {
                    return Err(AtlasRecordError::new(
                        AtlasErrorCode::InvalidRecord,
                        format!("<record>: assets[{index}]"),
                        "asset must match the document asset id grammar",
                    ));
                }
                if let Some(source) = asset.source {
                    source.validate(&format!("<record>: assets[{index}]"), "source")?;
                }
            }
        }
        Ok(())
    }

    /// The region declared for `asset`, if the sheet carries one.
    #[must_use]
    pub fn region(&self, asset: &AssetId) -> Option<&AtlasRegionRecord> {
        self.regions.iter().find(|region| &region.asset == asset)
    }

    /// Assets this sheet declares, in record order.
    #[must_use]
    pub fn assets(&self) -> impl Iterator<Item = &AssetId> {
        self.regions.iter().map(|region| &region.asset)
    }

    /// Turn one region into the placement a document attachment needs.
    ///
    /// The document region is the visible page cell, the displayed size is the
    /// visible source extent, the attachment rotation undoes the packing turn
    /// and the pivot offset re-expresses the record pivot against the visible
    /// centre, so the artwork lands exactly where the untrimmed source would.
    ///
    /// # Errors
    ///
    /// Returns `unknown_region` when the sheet declares no such asset and
    /// `invalid_edit` when the derived placement leaves the declared bounds.
    pub fn placement(&self, asset: &AssetId) -> Result<AtlasRegionPlacement, AtlasRecordError> {
        let region = self.region(asset).ok_or_else(|| {
            AtlasRecordError::new(
                AtlasErrorCode::UnknownRegion,
                "<record>",
                format!("sheet declares no region {}", asset.as_str()),
            )
        })?;
        let source = region.source_size();
        let cell = region.visible_cell();
        let turns = region.quarter_turns();
        let (pivot_x, pivot_y) = region.source_pivot();
        // The visible cell already carries the packing turn: a `90` or `270`
        // turn swaps its extents, so the drawn size is the cell itself.
        let size_px = [f64::from(cell.width), f64::from(cell.height)];
        // The record pivot is measured from the source top-left; the document
        // y axis points up, so the vertical offset is mirrored and measured
        // from the source centre, exactly like PSD import places a layer. The
        // offset depends only on the untrimmed source and the pivot, so a crop
        // moves the sampled region without moving the drawn artwork.
        let offset_px = [
            f64::from(source.width) * 0.5 - pivot_x,
            pivot_y - f64::from(source.height) * 0.5,
        ];
        if !offset_px[0].is_finite() || !offset_px[1].is_finite() {
            return Err(AtlasRecordError::new(
                AtlasErrorCode::InvalidEdit,
                "<record>",
                format!("region {} has a non-finite pivot", asset.as_str()),
            ));
        }
        if cell.x + cell.width > region.x + region.width
            || cell.y + cell.height > region.y + region.height
            || cell.x + cell.width > self.size.width
            || cell.y + cell.height > self.size.height
        {
            return Err(AtlasRecordError::new(
                AtlasErrorCode::InvalidEdit,
                "<record>",
                format!(
                    "visible cell of {} leaves its {}x{} region",
                    asset.as_str(),
                    region.width,
                    region.height
                ),
            ));
        }
        let region_rect = [
            u16::try_from(cell.x),
            u16::try_from(cell.y),
            u16::try_from(cell.width),
            u16::try_from(cell.height),
        ];
        let (Ok(x), Ok(y), Ok(width), Ok(height)) =
            (region_rect[0], region_rect[1], region_rect[2], region_rect[3])
        else {
            return Err(AtlasRecordError::new(
                AtlasErrorCode::InvalidEdit,
                "<record>",
                format!(
                    "visible cell of {} is too large for a document region",
                    asset.as_str()
                ),
            ));
        };
        Ok(AtlasRegionPlacement {
            region: [x, y, width, height],
            size_px,
            offset_px,
            rotation_rad: f64::from(turns).to_radians(),
            rotated: turns,
            trimmed: region.trim.is_some(),
        })
    }

    /// Crop one region to an opaque sub-rectangle measured in source pixels.
    ///
    /// The cell, the source size and the page stay untouched, so the record
    /// still describes where the untrimmed image lives on the sheet and the
    /// crop stays reversible from the record alone.
    ///
    /// # Errors
    ///
    /// Returns `unknown_region` for an undeclared asset and `trim_out_of_bounds`
    /// when the rectangle leaves the source.
    pub fn crop(
        &mut self,
        asset: &AssetId,
        rect: AtlasRect,
    ) -> Result<(), AtlasRecordError> {
        let index = self.index_of(asset)?;
        let source = self.regions[index].source_size();
        if !rect.fits_inside(source) {
            return Err(AtlasRecordError::new(
                AtlasErrorCode::TrimOutOfBounds,
                format!("region {}", asset.as_str()),
                format!(
                    "crop {}:{} {}x{} leaves the {}x{} source",
                    rect.x, rect.y, rect.width, rect.height, source.width, source.height
                ),
            ));
        }
        self.regions[index].trim = Some(rect);
        Ok(())
    }

    /// Drop a trim so the region samples its whole untrimmed cell again.
    ///
    /// # Errors
    ///
    /// Returns `unknown_region` for an undeclared asset.
    pub fn clear_trim(&mut self, asset: &AssetId) -> Result<(), AtlasRecordError> {
        let index = self.index_of(asset)?;
        self.regions[index].trim = None;
        Ok(())
    }

    /// Move one region's cell to a new page position.
    ///
    /// # Errors
    ///
    /// Returns `unknown_region` for an undeclared asset and
    /// `region_out_of_bounds` when the cell would leave the sheet.
    pub fn set_cell(
        &mut self,
        asset: &AssetId,
        x: u32,
        y: u32,
    ) -> Result<(), AtlasRecordError> {
        let index = self.index_of(asset)?;
        let region = &self.regions[index];
        let moved = AtlasRect::new(x, y, region.width, region.height);
        if !moved.fits_inside(self.size) {
            return Err(AtlasRecordError::new(
                AtlasErrorCode::RegionOutOfBounds,
                format!("region {}", asset.as_str()),
                format!(
                    "cell {x}:{y} {}x{} leaves the {}x{} sheet",
                    region.width, region.height, self.size.width, self.size.height
                ),
            ));
        }
        self.regions[index].x = x;
        self.regions[index].y = y;
        Ok(())
    }

    /// Replace one region's pivot, measured in source pixels from the top-left.
    ///
    /// # Errors
    ///
    /// Returns `unknown_region` for an undeclared asset and `invalid_edit` for a
    /// non-finite pivot.
    pub fn set_pivot(
        &mut self,
        asset: &AssetId,
        pivot: AtlasPivot,
    ) -> Result<(), AtlasRecordError> {
        if !pivot.x.is_finite() || !pivot.y.is_finite() {
            return Err(AtlasRecordError::new(
                AtlasErrorCode::InvalidEdit,
                format!("region {}", asset.as_str()),
                "pivot must be finite source-pixel coordinates",
            ));
        }
        let index = self.index_of(asset)?;
        self.regions[index].pivot = Some(pivot);
        Ok(())
    }

    /// Apply a clockwise quarter turn to one region, swapping its cell extents.
    ///
    /// # Errors
    ///
    /// Returns `unknown_region` for an undeclared asset, `invalid_edit` for a
    /// turn that is not a quarter turn and `region_out_of_bounds` when the
    /// turned cell would leave the sheet.
    pub fn set_rotation(
        &mut self,
        asset: &AssetId,
        rotated: u16,
    ) -> Result<(), AtlasRecordError> {
        if !matches!(rotated, 0 | 90 | 180 | 270) {
            return Err(AtlasRecordError::new(
                AtlasErrorCode::InvalidEdit,
                format!("region {}", asset.as_str()),
                format!("rotated must be one of 0, 90, 180, 270, got {rotated}"),
            ));
        }
        let index = self.index_of(asset)?;
        let region = &self.regions[index];
        let source = region.source_size();
        let (width, height) = if rotated == 90 || rotated == 270 {
            (source.height, source.width)
        } else {
            (source.width, source.height)
        };
        let cell = AtlasRect::new(region.x, region.y, width, height);
        if !cell.fits_inside(self.size) {
            return Err(AtlasRecordError::new(
                AtlasErrorCode::RegionOutOfBounds,
                format!("region {}", asset.as_str()),
                format!(
                    "cell {}:{} {}x{} would leave the {}x{} sheet",
                    cell.x, cell.y, cell.width, cell.height, self.size.width, self.size.height
                ),
            ));
        }
        self.regions[index].rotated = (rotated != 0).then_some(rotated);
        self.regions[index].width = width;
        self.regions[index].height = height;
        Ok(())
    }

    /// Rename one region's asset id without touching bytes, cells or pivots.
    ///
    /// # Errors
    ///
    /// Returns `unknown_region` for an undeclared asset, `invalid_edit` for a
    /// target that is not a valid asset id and `duplicate_rename` when the sheet
    /// already declares the target.
    pub fn rename_asset(
        &mut self,
        from: &AssetId,
        to: &AssetId,
    ) -> Result<(), AtlasRecordError> {
        if !to.is_valid() {
            return Err(AtlasRecordError::new(
                AtlasErrorCode::InvalidEdit,
                format!("region {}", from.as_str()),
                format!("{} is not a valid asset id", to.as_str()),
            ));
        }
        if from == to {
            return Ok(());
        }
        let index = self.index_of(from)?;
        if self.region(to).is_some() {
            return Err(AtlasRecordError::new(
                AtlasErrorCode::DuplicateRename,
                format!("region {}", from.as_str()),
                format!("sheet already declares {}", to.as_str()),
            ));
        }
        self.regions[index].asset = to.clone();
        if let Some(assets) = &mut self.assets {
            for asset in assets.iter_mut() {
                if &asset.asset == from {
                    asset.asset = to.clone();
                }
            }
        }
        Ok(())
    }

    fn index_of(&self, asset: &AssetId) -> Result<usize, AtlasRecordError> {
        self.regions
            .iter()
            .position(|region| &region.asset == asset)
            .ok_or_else(|| {
                AtlasRecordError::new(
                    AtlasErrorCode::UnknownRegion,
                    format!("region {}", asset.as_str()),
                    format!("sheet declares no region {}", asset.as_str()),
                )
            })
    }
}
