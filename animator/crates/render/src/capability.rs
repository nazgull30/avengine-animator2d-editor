//! Capability declaration and frame rejection.

use std::fmt;

use avengine_animator_schema::{AssetId, BlendMode, SlotId};

use crate::DrawList;

/// Blend modes an adapter implements.
///
/// The contract's `multiply` and `screen` have no reference-host blend
/// state, so an adapter must declare whether it draws them instead of
/// silently compositing them as `normal`. The crate's `wgpu` adapter now
/// declares all four through premultiplied fixed-function state; the
/// conservative [`BlendSupport::NORMAL_ADDITIVE`] set stays available for a
/// host that only reproduces the two reference modes.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct BlendSupport {
    /// Source-over `normal` mode.
    pub normal: bool,
    /// `additive` mode.
    pub additive: bool,
    /// `multiply` mode.
    pub multiply: bool,
    /// `screen` mode.
    pub screen: bool,
}

impl BlendSupport {
    /// Only the modes both reference hosts implement.
    pub const NORMAL_ADDITIVE: Self = Self {
        normal: true,
        additive: true,
        multiply: false,
        screen: false,
    };

    /// Every schema blend mode.
    pub const ALL: Self = Self {
        normal: true,
        additive: true,
        multiply: true,
        screen: true,
    };

    /// Whether this set implements `mode`.
    #[must_use]
    pub const fn supports(self, mode: BlendMode) -> bool {
        match mode {
            BlendMode::Normal => self.normal,
            BlendMode::Additive => self.additive,
            BlendMode::Multiply => self.multiply,
            BlendMode::Screen => self.screen,
        }
    }
}

/// What one adapter can draw.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Capabilities {
    /// Implemented blend modes.
    pub blends: BlendSupport,
    /// Largest accepted texture width or height in pixels.
    pub max_texture_dimension_2d: u32,
}

impl Capabilities {
    /// The conservative envelope both reference hosts fit: normal and
    /// additive blending, and the host's 2048 px resource cap.
    pub const BASE: Self = Self {
        blends: BlendSupport::NORMAL_ADDITIVE,
        max_texture_dimension_2d: 2048,
    };

    /// Reject the first item this capability set cannot draw.
    ///
    /// # Errors
    ///
    /// Returns [`CapabilityError`] for an unimplemented blend mode or a texture
    /// region above the dimension limit.
    pub fn validate(self, list: &DrawList) -> Result<(), CapabilityError> {
        for (index, item) in list.items.iter().enumerate() {
            if !self.blends.supports(item.blend) {
                return Err(CapabilityError::UnsupportedBlend {
                    index,
                    slot: item.slot.clone(),
                    blend: item.blend,
                });
            }
            if let Some(texture) = &item.texture
                && let Some([_, _, width, height]) = texture.region
            {
                let dimension = u32::from(width.max(height));
                if dimension > self.max_texture_dimension_2d {
                    return Err(CapabilityError::TextureTooLarge {
                        index,
                        asset: texture.asset.clone(),
                        width,
                        height,
                        limit: self.max_texture_dimension_2d,
                    });
                }
            }
        }
        Ok(())
    }
}

impl Default for Capabilities {
    fn default() -> Self {
        Self::BASE
    }
}

/// Why a frame exceeds a capability set.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CapabilityError {
    /// The adapter does not declare this blend mode.
    UnsupportedBlend {
        /// Item position in [`DrawList::items`].
        index: usize,
        /// Slot that needs the mode.
        slot: SlotId,
        /// Mode that is not implemented.
        blend: BlendMode,
    },
    /// A texture region exceeds the adapter's dimension limit.
    TextureTooLarge {
        /// Item position in [`DrawList::items`].
        index: usize,
        /// Asset whose region is too large.
        asset: AssetId,
        /// Region width in source pixels.
        width: u16,
        /// Region height in source pixels.
        height: u16,
        /// Declared maximum dimension.
        limit: u32,
    },
}

impl fmt::Display for CapabilityError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnsupportedBlend { index, slot, blend } => write!(
                f,
                "item {index} in slot {slot:?} needs unimplemented blend mode {blend:?}"
            ),
            Self::TextureTooLarge {
                index,
                asset,
                width,
                height,
                limit,
            } => write!(
                f,
                "item {index} samples {width}x{height} of {asset:?} above the {limit} px limit"
            ),
        }
    }
}

impl std::error::Error for CapabilityError {}
