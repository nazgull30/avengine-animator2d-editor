//! Reference sprite shader and the per-draw uniform it reads.
//!
//! The shader is text: this crate still creates no device, pipeline, bind group
//! or sampler. A host builds its own pipeline from [`SPRITE_WGSL`], binds the
//! shared atlas and this uniform, and keeps its blend state, target and pass.
//!
//! The uniform maps one atlas region into one draw:
//!
//! | Field | Meaning |
//! | --- | --- |
//! | `target_px` | Physical colour-target size in pixels |
//! | `region_min`, `region_max` | Atlas region in normalized texture coordinates |
//! | `texel_size` | One atlas texel in normalized coordinates |
//!
//! [`SpriteUniforms::new`] derives those values from the same source-pixel
//! `[x, y, width, height]` region the draw list and [`crate::TextureRegion`]
//! carry, so a host does not re-derive them.
//!
//! The fragment stage clamps the interpolated atlas UV to the region's outer
//! texel centres. One texture holds every region of an asset, so without the
//! clamp a bilinear tap on an interior region edge reads the neighbouring
//! region. Clamping keeps every tap inside the region, leaves the interior UVs
//! untouched, and collapses a one-texel region to that texel's centre (the only
//! value it could sample anyway). [`SpriteUniforms::atlas_uv`] is the CPU mirror
//! of the same math for tests and offline verification.

use std::fmt;

use crate::TextureRegion;

/// The reference sprite shader source, as WGSL text.
pub const SPRITE_WGSL: &str = include_str!("../shaders/sprite.wgsl");

/// Bytes of the per-draw sprite uniform: eight `f32`, no padding.
pub const SPRITE_UNIFORM_BYTES: usize = 32;

/// Vertex attributes a sprite pipeline binds, as `(location, offset, float count)`.
///
/// Location 0 is the unit quad in vertex buffer slot 0
/// ([`crate::UNIT_QUAD_VERTICES`]); locations 1 to 4 are the 48-byte
/// [`crate::QuadInstance`] layout in slot 1.
pub const SPRITE_INSTANCE_ATTRIBUTES: [(u32, u64, u64); 4] =
    [(1, 0, 2), (2, 8, 2), (3, 16, 4), (4, 32, 4)];

/// Per-draw values the reference sprite shader reads.
///
/// The layout is `target_px`, `region_min`, `region_max`, `texel_size`, each a
/// pair of `f32`, which matches `SpriteFrame` in [`SPRITE_WGSL`].
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SpriteUniforms {
    /// Physical colour-target size in pixels.
    pub target_px: [f32; 2],
    /// Region minimum `(u, v)` in normalized atlas coordinates.
    pub region_min: [f32; 2],
    /// Region maximum `(u, v)` in normalized atlas coordinates.
    pub region_max: [f32; 2],
    /// One atlas texel in normalized atlas coordinates.
    pub texel_size: [f32; 2],
}

impl SpriteUniforms {
    /// Build the uniform for one atlas region.
    ///
    /// `region` is the draw list's source-pixel `[x, y, width, height]`, or
    /// `None` for the whole image. `texture_px` is that asset's atlas size.
    ///
    /// # Errors
    ///
    /// Returns [`SpriteUniformError`] for a non-finite or empty target, an
    /// empty texture, a zero-sized region or a region outside the texture, so a
    /// host never uploads a uniform that would sample outside its atlas.
    pub fn new(
        target_px: [f32; 2],
        region: Option<[u16; 4]>,
        texture_px: [u32; 2],
    ) -> Result<Self, SpriteUniformError> {
        if !target_px.iter().all(|value| value.is_finite()) || target_px.iter().any(|v| *v <= 0.0) {
            return Err(SpriteUniformError::Target {
                width: target_px[0],
                height: target_px[1],
            });
        }
        if texture_px[0] == 0 || texture_px[1] == 0 {
            return Err(SpriteUniformError::EmptyTexture {
                width: texture_px[0],
                height: texture_px[1],
            });
        }
        let [texture_width, texture_height] = [texture_px[0], texture_px[1]];
        let rect = region.map_or([0, 0, texture_width, texture_height], |[x, y, w, h]| {
            [u32::from(x), u32::from(y), u32::from(w), u32::from(h)]
        });
        if rect[2] == 0 || rect[3] == 0 {
            return Err(SpriteUniformError::EmptyRegion {
                width: rect[2],
                height: rect[3],
            });
        }
        if rect[0] + rect[2] > texture_width || rect[1] + rect[3] > texture_height {
            return Err(SpriteUniformError::RegionOutsideTexture {
                region: [rect[0], rect[1], rect[2], rect[3]],
                texture: texture_px,
            });
        }
        let width = texture_width as f32;
        let height = texture_height as f32;
        Ok(Self {
            target_px,
            region_min: [rect[0] as f32 / width, rect[1] as f32 / height],
            region_max: [
                (rect[0] + rect[2]) as f32 / width,
                (rect[1] + rect[3]) as f32 / height,
            ],
            texel_size: [1.0 / width, 1.0 / height],
        })
    }

    /// Build the uniform for a resolved [`TextureRegion`].
    ///
    /// # Errors
    ///
    /// Returns every [`SpriteUniformError`] that [`SpriteUniforms::new`] reports.
    pub fn from_region(
        target_px: [f32; 2],
        region: &TextureRegion,
        texture_px: [u32; 2],
    ) -> Result<Self, SpriteUniformError> {
        Self::new(target_px, Some(region.rect), texture_px)
    }

    /// Clamp bounds the fragment stage uses, `[low, high]` in atlas UV.
    ///
    /// A one-texel region yields the same point twice, which is that texel's
    /// centre.
    #[must_use]
    pub fn clamp_bounds(self) -> ([f32; 2], [f32; 2]) {
        let inset = [self.texel_size[0] * 0.5, self.texel_size[1] * 0.5];
        let low = [self.region_min[0] + inset[0], self.region_min[1] + inset[1]];
        let high = [
            (self.region_max[0] - inset[0]).max(low[0]),
            (self.region_max[1] - inset[1]).max(low[1]),
        ];
        (low, high)
    }

    /// Atlas UV the fragment stage samples for one region-relative UV.
    ///
    /// This is the CPU mirror of `region_uv` in [`SPRITE_WGSL`].
    #[must_use]
    pub fn atlas_uv(self, region_relative: [f32; 2]) -> [f32; 2] {
        let atlas = [
            self.region_min[0] + (self.region_max[0] - self.region_min[0]) * region_relative[0],
            self.region_min[1] + (self.region_max[1] - self.region_min[1]) * region_relative[1],
        ];
        let (low, high) = self.clamp_bounds();
        [
            atlas[0].clamp(low[0], high[0]),
            atlas[1].clamp(low[1], high[1]),
        ]
    }

    /// Whether every uniform field is finite.
    #[must_use]
    pub fn is_finite(self) -> bool {
        self.target_px
            .iter()
            .chain(self.region_min.iter())
            .chain(self.region_max.iter())
            .chain(self.texel_size.iter())
            .all(|value| value.is_finite())
    }

    /// Little-endian bytes of the uniform, in field order.
    #[must_use]
    pub fn to_le_bytes(self) -> [u8; SPRITE_UNIFORM_BYTES] {
        let mut bytes = [0_u8; SPRITE_UNIFORM_BYTES];
        let mut offset = 0;
        for value in self
            .target_px
            .into_iter()
            .chain(self.region_min)
            .chain(self.region_max)
            .chain(self.texel_size)
        {
            bytes[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
            offset += 4;
        }
        bytes
    }
}

/// Why a sprite uniform could not be built.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum SpriteUniformError {
    /// The target size is not finite or not positive.
    Target {
        /// Target width.
        width: f32,
        /// Target height.
        height: f32,
    },
    /// The atlas texture reports a zero dimension.
    EmptyTexture {
        /// Texture width.
        width: u32,
        /// Texture height.
        height: u32,
    },
    /// The region has a zero width or height.
    EmptyRegion {
        /// Region width.
        width: u32,
        /// Region height.
        height: u32,
    },
    /// The region extends past the atlas texture.
    RegionOutsideTexture {
        /// `[x, y, width, height]` that was requested.
        region: [u32; 4],
        /// Atlas texture size.
        texture: [u32; 2],
    },
}

impl fmt::Display for SpriteUniformError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Target { width, height } => {
                write!(f, "sprite target size {width}x{height} must be positive")
            }
            Self::EmptyTexture { width, height } => {
                write!(f, "sprite atlas {width}x{height} must not be empty")
            }
            Self::EmptyRegion { width, height } => {
                write!(f, "sprite region {width}x{height} must not be empty")
            }
            Self::RegionOutsideTexture { region, texture } => write!(
                f,
                "sprite region {region:?} lies outside the {texture:?} atlas"
            ),
        }
    }
}

impl std::error::Error for SpriteUniformError {}
