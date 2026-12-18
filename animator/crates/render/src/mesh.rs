//! Reference indexed-mesh shader, its per-draw tint uniform and vertex layout.
//!
//! The shader is text: this crate still creates no device, pipeline, bind group
//! or sampler. A host builds its own triangle pipeline from [`MESH_WGSL`], binds
//! the shared atlas and one per-draw uniform, and keeps its blend state,
//! target and pass. The per-draw uniform is [`MeshUniforms`]: the same 32-byte
//! [`crate::SpriteUniforms`] region the sprite pass reads plus the draw's
//! straight light and dark tint ends, 64 bytes in total. It binds through the
//! same group 0 uniform layout, so a host can share one layout between both
//! shapes. Identical ends reproduce the single-tint result exactly.
//!
//! The fragment stage clamps the interpolated atlas UV to the region's outer
//! texel centres, exactly like the sprite pass: one texture holds every region
//! of an asset, so without the clamp a bilinear tap on an interior region edge
//! reads the neighbouring region. [`crate::SpriteUniforms::atlas_uv`] is the CPU
//! mirror of the same math for tests and offline verification.
//!
//! Geometry order is the draw list's order. A mesh and a sprite never reorder
//! each other: adjacent items merge only when their batch key and geometry shape
//! match, and the adapter records the resulting batches in list order.

use crate::SpriteUniforms;
/// The reference indexed-mesh shader source, as WGSL text.
pub const MESH_WGSL: &str = include_str!("../shaders/mesh.wgsl");

/// Bytes of the per-draw mesh uniform: the 32-byte sprite region plus two
/// `f32` RGBA tint ends, no padding.
pub const MESH_UNIFORM_BYTES: usize = 64;

/// Per-draw values the reference mesh shader reads.
///
/// The first eight `f32` are exactly a [`SpriteUniforms`] value; `tint` is the
/// draw's straight light tint and `dark` its dark end. The layout matches
/// `MeshFrame` in [`MESH_WGSL`], and its 64 bytes bind through the sprite
/// pass's group 0 uniform layout.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct MeshUniforms {
    /// Physical colour-target size in pixels.
    pub target_px: [f32; 2],
    /// Region minimum `(u, v)` in normalized atlas coordinates.
    pub region_min: [f32; 2],
    /// Region maximum `(u, v)` in normalized atlas coordinates.
    pub region_max: [f32; 2],
    /// One atlas texel in normalized atlas coordinates.
    pub texel_size: [f32; 2],
    /// Straight RGBA light end applied once to the sampled texel.
    pub tint: [f32; 4],
    /// Straight RGBA dark end; equal to `tint` when the slot has none.
    pub dark: [f32; 4],
}

impl MeshUniforms {
    /// Build the uniform for one atlas region and tint.
    ///
    /// `region` and `texture_px` follow [`SpriteUniforms::new`].
    ///
    /// # Errors
    ///
    /// Returns every [`crate::SpriteUniformError`] that
    /// [`SpriteUniforms::new`] reports.
    pub fn new(
        target_px: [f32; 2],
        region: Option<[u16; 4]>,
        texture_px: [u32; 2],
        tint: [f32; 4],
        dark: [f32; 4],
    ) -> Result<Self, crate::SpriteUniformError> {
        let frame = SpriteUniforms::new(target_px, region, texture_px)?;
        Ok(Self::from_sprite(frame, tint, dark))
    }

    /// Build the uniform for a resolved [`crate::TextureRegion`].
    ///
    /// # Errors
    ///
    /// Returns every [`crate::SpriteUniformError`] that
    /// [`SpriteUniforms::new`] reports.
    pub fn from_region(
        target_px: [f32; 2],
        region: &crate::TextureRegion,
        texture_px: [u32; 2],
        tint: [f32; 4],
        dark: [f32; 4],
    ) -> Result<Self, crate::SpriteUniformError> {
        Self::new(target_px, Some(region.rect), texture_px, tint, dark)
    }

    /// Extend an existing sprite region uniform with straight RGBA tint ends.
    #[must_use]
    pub const fn from_sprite(frame: SpriteUniforms, tint: [f32; 4], dark: [f32; 4]) -> Self {
        Self {
            target_px: frame.target_px,
            region_min: frame.region_min,
            region_max: frame.region_max,
            texel_size: frame.texel_size,
            tint,
            dark,
        }
    }

    /// The sprite region part of this uniform.
    #[must_use]
    pub const fn frame(self) -> SpriteUniforms {
        SpriteUniforms {
            target_px: self.target_px,
            region_min: self.region_min,
            region_max: self.region_max,
            texel_size: self.texel_size,
        }
    }

    /// Atlas UV the fragment stage samples, mirroring [`SpriteUniforms::atlas_uv`].
    #[must_use]
    pub fn atlas_uv(self, region_relative: [f32; 2]) -> [f32; 2] {
        self.frame().atlas_uv(region_relative)
    }

    /// Whether every uniform field, including both tint ends, is finite.
    #[must_use]
    pub fn is_finite(self) -> bool {
        self.frame().is_finite()
            && self
                .tint
                .iter()
                .chain(self.dark.iter())
                .all(|value| value.is_finite())
    }

    /// Little-endian bytes of the uniform, in field order.
    #[must_use]
    pub fn to_le_bytes(self) -> [u8; MESH_UNIFORM_BYTES] {
        let mut bytes = [0_u8; MESH_UNIFORM_BYTES];
        let frame = self.frame().to_le_bytes();
        bytes[..frame.len()].copy_from_slice(&frame);
        let mut offset = frame.len();
        for value in self.tint.into_iter().chain(self.dark) {
            bytes[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
            offset += 4;
        }
        bytes
    }
}

/// Bytes of one uploaded indexed-mesh vertex: two `f32` pairs, no padding.
pub const MESH_VERTEX_BYTES: usize = 16;

/// Vertex attributes a mesh pipeline binds, as `(location, offset, float count)`.
///
/// Location 0 is the presentation-pixel position and location 1 the
/// region-relative UV, both in the 16-byte vertex in buffer slot 0. Indices are
/// `Uint32` into the same vertex buffer.
pub const MESH_VERTEX_ATTRIBUTES: [(u32, u64, u64); 2] = [(0, 0, 2), (1, 8, 2)];

/// One mesh vertex: presentation pixels and region-relative UV.
///
/// Vertex buffer slot 0 of the host's triangle pipeline must read `Float32x2`
/// position at offset 0 and `Float32x2` UV at offset 8, as
/// [`MESH_VERTEX_ATTRIBUTES`] states.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct MeshVertex {
    /// Position in presentation pixels.
    pub position_px: [f32; 2],
    /// Region-relative UV, `0..=1`, Y down.
    pub uv: [f32; 2],
}

impl MeshVertex {
    /// Uploaded vertex size in bytes: two `f32` pairs, no padding.
    pub const BYTE_SIZE: usize = MESH_VERTEX_BYTES;

    /// Little-endian bytes of the vertex, in field order.
    #[must_use]
    pub fn to_le_bytes(self) -> [u8; Self::BYTE_SIZE] {
        let mut bytes = [0_u8; Self::BYTE_SIZE];
        bytes[0..4].copy_from_slice(&self.position_px[0].to_le_bytes());
        bytes[4..8].copy_from_slice(&self.position_px[1].to_le_bytes());
        bytes[8..12].copy_from_slice(&self.uv[0].to_le_bytes());
        bytes[12..16].copy_from_slice(&self.uv[1].to_le_bytes());
        bytes
    }
}
