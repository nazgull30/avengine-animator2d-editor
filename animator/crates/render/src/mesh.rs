//! Reference indexed-mesh shader and the vertex layout it reads.
//!
//! The shader is text: this crate still creates no device, pipeline, bind group
//! or sampler. A host builds its own triangle pipeline from [`MESH_WGSL`], binds
//! the shared atlas and one per-draw region uniform, and keeps its blend state,
//! target and pass. The per-draw uniform is the same 32-byte
//! [`crate::SpriteUniforms`] the sprite pass reads, so a host can share one
//! uniform layout between both shapes.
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

/// The reference indexed-mesh shader source, as WGSL text.
pub const MESH_WGSL: &str = include_str!("../shaders/mesh.wgsl");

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
