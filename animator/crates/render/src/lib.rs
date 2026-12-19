//! Engine-neutral native draw list for one sampled animator frame.
//!
//! The crate turns a runtime [`Sample`] and its [`MeshDraw`] list into an
//! ordered, back-to-front [`DrawList`] in presentation pixels, following
//! `docs/native-render-contract.md`. It owns no device, queue, surface,
//! pipeline, shader or texture bytes: the host owns all of those, and this
//! crate never pulls `wgpu` unless its `wgpu` feature is enabled.
//!
//! The pieces a host consumes are:
//!
//! - [`Frame::from_document`], which samples a document, resolves its meshes
//!   and builds the draw list without a JSON step, and [`Frame::from_sample`]
//!   for an already sampled frame; the `_with_camera` variants take a
//!   [`Camera`] instead of a hand-built [`Presentation`];
//! - [`Presentation`], which performs the single document-to-pixel conversion
//!   and Y flip;
//! - [`DrawItem`] with a [`Geometry`] of either a 64-byte [`QuadInstance`]
//!   layout or a triangle [`Geometry::Mesh`];
//! - [`ClipRegion`] polygons in pixels and the [`clip`] module, which clips a
//!   quad or mesh against them on the CPU with interpolated UVs, `invert`
//!   included, as the contract requires;
//! - [`Capabilities`] and [`DrawList::validate`], so a frame that a host cannot
//!   draw is rejected instead of silently degraded;
//! - [`DrawList::batches`], which merges only adjacent items sharing texture,
//!   blend mode and clip;
//! - [`TextureImage`], [`TextureAtlas`] and the region helpers, which validate
//!   host-supplied RGBA8 bytes, sample them with clamp-to-edge filtering and map
//!   cropped source regions without opening any file;
//! - [`SPRITE_WGSL`] and [`SpriteUniforms`], the reference sprite shader text
//!   and its per-draw uniform, which clamp the interpolated atlas UV to the
//!   region's outer texel centres so a bilinear tap never reads a neighbouring
//!   region; the crate creates no pipeline or bind group from them;
//! - [`MESH_WGSL`], [`MESH_UNIFORM_BYTES`], [`MESH_VERTEX_ATTRIBUTES`],
//!   [`MeshUniforms`] and [`MeshVertex`], the reference indexed-mesh shader text,
//!   its per-draw region-plus-tint uniform and its vertex layout, which apply
//!   the same clamp and the same one-time tint as the sprite pass;
//! - the optional `wgpu` module, which maps the blend modes, limits and
//!   capability set onto `wgpu =30.0.1` types without creating anything;
//! - the optional `wgpu` adapter, which accepts a host-owned device, queue,
//!   target format and pass to prepare one frame and record its draws without
//!   creating, clearing or submitting anything;
//! - the optional [`GpuAtlas`], which uploads each validated RGBA8 image
//!   once per asset id to a host-owned device, and [`RenderResources`], which
//!   replaces an edited texture, evicts assets a project no longer names and
//!   drops every texture when the host recreates its device.
//!
//! The `wgpu` feature is off by default. `avengine-animator-schema` and
//! `avengine-animator-runtime` do not depend on this crate, so they keep
//! building with no `wgpu`, no browser dependency and no editor.

use std::fmt;
use std::ops::Range;

use avengine_animator_runtime::{
    Affine2, CrossfadeRequest, MeshBindingError, MeshDraw, MixError, MixRequest, Sample,
    SampleError, SampleRequest, crossfade_with_mesh_deform, mesh_drawables,
    mesh_drawables_with_deform, mix_with_mesh_deform, sample,
};
use avengine_animator_schema::{
    AnimDocument, AssetId, AttachmentId, AttachmentKind, BlendMode, ClipId, ClipMaskId, LayerId,
    PoseId, SkinId, SlotColor, SlotId, Vec2,
};

mod camera;
mod capability;
mod clip;

#[cfg(feature = "wgpu")]
#[path = "gpu_atlas.rs"]
mod gpu_atlas;

pub use camera::{
    ATTACHMENT_X_AXIS, ATTACHMENT_Y_AXIS, AttachmentAxes, Camera, CameraError, VIEWPORT_X_AXIS,
    VIEWPORT_Y_AXIS, Viewport, WORLD_X_AXIS, WORLD_Y_AXIS,
};
pub use capability::{BlendSupport, Capabilities, CapabilityError};
pub use clip::{ClipError, MAX_CLIPPED_PIECES, MIN_CLIPPED_TRIANGLE_AREA_PX, clipped_geometry};

mod texture_atlas;

pub use texture_atlas::{
    MAX_TEXTURE_DIMENSION, RGBA8_TEXEL_BYTES, RegionError, TextureAtlas, TextureColorSpace,
    TextureError, TextureImage, TextureRegion, atlas_uv, premultiply, region_uv_rect,
    srgb_to_linear,
};

mod sprite;

pub use sprite::{
    SPRITE_INSTANCE_ATTRIBUTES, SPRITE_UNIFORM_BYTES, SPRITE_WGSL, SpriteUniformError,
    SpriteUniforms,
};

mod mesh;

pub use mesh::{
    MESH_UNIFORM_BYTES, MESH_VERTEX_ATTRIBUTES, MESH_VERTEX_BYTES, MESH_WGSL, MeshUniforms,
    MeshVertex,
};

#[cfg(feature = "wgpu")]
pub use gpu_atlas::{
    GpuAtlas, GpuTexture, UPLOAD_FORMAT, UPLOAD_USAGE, sampler_descriptor, upload_format,
};

#[cfg(feature = "wgpu")]
mod resources;

#[cfg(feature = "wgpu")]
pub use resources::{BatchTexture, RenderResources, ResourceStats};

#[cfg(feature = "wgpu")]
mod wgpu_bridge;

#[cfg(feature = "wgpu")]
pub use wgpu_bridge::{
    BASELINE_DEMANDS, BASELINE_LIMITS, BaselineDemands, BaselineShortfall, GLES_MIN_VERSION,
    REQUIRED_FEATURES, UnsupportedAdapter, VULKAN_1_0_DEVICE_EXTENSIONS,
    VULKAN_1_0_INSTANCE_EXTENSIONS, VULKAN_MIN_API_VERSION, VULKAN_PREFERRED_API_VERSION,
    blend_state, capabilities_from_limits, check_adapter, downlevel_limits,
};

#[cfg(feature = "wgpu")]
mod wgpu_adapter;

#[cfg(feature = "wgpu")]
pub use wgpu_adapter::{
    DeviceError, DrawKind, FramePlan, HostBatches, PlannedDraw, PrepareError, PreparedFrame,
    TargetError, TargetFormat, UNIT_QUAD_INDICES, UNIT_QUAD_VERTICES, placeholder_texel,
};

/// Number of segments a circle attachment is tessellated into.
pub const CIRCLE_SEGMENTS: usize = 64;

/// Straight RGBA8 texel a host binds when a draw has no resident texture.
///
/// The editor's silhouette palette has always drawn untextured shapes and
/// artwork whose named asset never loaded in this blue (`#89b6ff`), so the live
/// stage, an export and the Skin preview show the same placeholder. Each draw's
/// own tint still multiplies over it.
pub const PLACEHOLDER_RGBA8: [u8; 4] = [137, 182, 255, 255];

/// Source-pixel region and atlas size for one batch whose texture may be
/// absent from the host.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BatchTextureInputs {
    /// Source-pixel region the batch samples; `None` over the placeholder.
    pub region: Option<[u16; 4]>,
    /// Atlas size the region is measured against.
    pub texture_px: [u32; 2],
}

/// Resolve one batch's region and atlas size, widening an absent texture.
///
/// `resident` is the atlas size when the host holds the sampled texture, and
/// `None` when it must bind its own single-texel placeholder. A document region
/// cannot be sampled from one texel, so the placeholder widens it to the whole
/// texture; the placeholder colour then carries the draw. This is also what
/// keeps a missing mesh texture from trapping the frame on an out-of-texture
/// region.
#[must_use]
pub const fn batch_texture_inputs(
    region: Option<[u16; 4]>,
    resident: Option<[u32; 2]>,
) -> BatchTextureInputs {
    match resident {
        Some(texture_px) => BatchTextureInputs {
            region,
            texture_px,
        },
        None => BatchTextureInputs {
            region: None,
            texture_px: [1, 1],
        },
    }
}

/// Document-space to presentation-pixel conversion for one frame.
///
/// `pixel = (p * pixels_per_unit) * scale * axis + offset`, followed by the
/// single `pixel.y = frame_height - pixel.y` flip that the contract allows.
/// Nothing earlier in the pipeline applies a Y flip. `axis` is `+1` per axis by
/// default and `-1` on a mirrored axis, so one `Presentation` carries the single
/// Y flip and both mirror directions of a [`Camera`].
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Presentation {
    /// Rig units per pixel conversion from `units.pixels_per_unit`.
    pub pixels_per_unit: f64,
    /// Presentation scale on top of `pixels_per_unit` (camera/canvas fit).
    pub scale: f64,
    /// Presentation offset in pixels, before the Y flip.
    pub offset_px: [f64; 2],
    /// Target height in pixels used for the single Y flip.
    pub frame_height: f64,
    /// Whether the X and Y directions are mirrored before the Y flip.
    mirror: [bool; 2],
}

impl Presentation {
    /// Build a conversion; `pixels_per_unit` comes from the document units.
    #[must_use]
    pub const fn new(
        pixels_per_unit: f64,
        scale: f64,
        offset_px: [f64; 2],
        frame_height: f64,
    ) -> Self {
        Self {
            pixels_per_unit,
            scale,
            offset_px,
            frame_height,
            mirror: [false, false],
        }
    }

    /// Mirror one or both presentation axes.
    ///
    /// A mirrored axis negates that axis before the single Y flip, exactly like
    /// [`Camera::with_mirroring`], so the same builder draws a mirrored camera
    /// frame. [`Presentation::quad_uv_rect`] flips the UV rect of a textured
    /// quad on a mirrored axis, so artwork mirrors with the geometry.
    #[must_use]
    pub const fn with_mirroring(mut self, mirror_x: bool, mirror_y: bool) -> Self {
        self.mirror = [mirror_x, mirror_y];
        self
    }

    /// Whether the X direction is mirrored.
    #[must_use]
    pub const fn mirror_x(self) -> bool {
        self.mirror[0]
    }

    /// Whether the Y direction is mirrored.
    #[must_use]
    pub const fn mirror_y(self) -> bool {
        self.mirror[1]
    }

    /// Region-relative UV rect `[u0, v0, u1, v1]` a quad of this frame uses.
    ///
    /// The default is `[0, 0, 1, 1]`. A mirrored axis swaps its two ends so the
    /// texture mirrors with the quad geometry while the quad stays a positive
    /// axis-aligned rectangle.
    #[must_use]
    pub const fn quad_uv_rect(self) -> [f32; 4] {
        [
            if self.mirror[0] { 1.0 } else { 0.0 },
            if self.mirror[1] { 1.0 } else { 0.0 },
            if self.mirror[0] { 0.0 } else { 1.0 },
            if self.mirror[1] { 0.0 } else { 1.0 },
        ]
    }

    /// Sign applied to one axis before the Y flip.
    const fn axis(mirrored: bool) -> f64 {
        if mirrored { -1.0 } else { 1.0 }
    }

    /// A one-to-one conversion with no scale, offset or flip height.
    #[must_use]
    pub const fn identity() -> Self {
        Self::new(1.0, 1.0, [0.0, 0.0], 0.0)
    }

    /// Convert one document-space point to presentation pixels.
    #[must_use]
    pub fn to_pixels(self, point: Vec2) -> [f32; 2] {
        let unit = self.pixels_per_unit * self.scale;
        let x = point.x * unit * Self::axis(self.mirror[0]) + self.offset_px[0];
        let y = point.y * unit * Self::axis(self.mirror[1]) + self.offset_px[1];
        [(x as f32), (self.frame_height - y) as f32]
    }

    /// Convert a document-space length to presentation pixels.
    #[must_use]
    pub fn length(self, value: f64) -> f64 {
        value * self.pixels_per_unit * self.scale
    }

    /// Whether every conversion input is finite.
    ///
    /// A non-finite `pixels_per_unit`, `scale`, offset or frame height would
    /// turn every position into `NaN`, so the builder rejects it before
    /// producing geometry.
    #[must_use]
    pub fn is_finite(self) -> bool {
        self.pixels_per_unit.is_finite()
            && self.scale.is_finite()
            && self.offset_px.iter().all(|value| value.is_finite())
            && self.frame_height.is_finite()
    }

    /// Convert one presentation-pixel point back to document space.
    ///
    /// This is the exact inverse of [`Presentation::to_pixels`] for a finite,
    /// non-zero `pixels_per_unit * scale`; it exists so a host can line up
    /// pickers or debug overlays with the same frame that was drawn.
    #[must_use]
    pub fn to_document(self, point: [f32; 2]) -> Option<Vec2> {
        let factor = self.pixels_per_unit * self.scale;
        if !self.is_finite() || factor == 0.0 {
            return None;
        }
        Some(Vec2::new(
            (f64::from(point[0]) - self.offset_px[0]) / (factor * Self::axis(self.mirror[0])),
            (self.frame_height - f64::from(point[1]) - self.offset_px[1])
                / (factor * Self::axis(self.mirror[1])),
        ))
    }
}

/// One axis-aligned quad instance, the 16-`f32` layout the contract fixes.
///
/// Both colours are straight (non-premultiplied) RGBA in `0..=1`; a renderer
/// premultiplies before blending, exactly as the contract states. `dark` equals
/// `color` for a slot without a dark tint end, which reproduces the single-tint
/// result exactly.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct QuadInstance {
    /// Centre in presentation pixels.
    pub center_px: [f32; 2],
    /// Full size in presentation pixels.
    pub size_px: [f32; 2],
    /// Region-relative UV rectangle, `0..=1`, Y down.
    pub uv_rect: [f32; 4],
    /// Straight RGBA light tint end.
    pub color: [f32; 4],
    /// Straight RGBA dark tint end; equal to `color` when absent.
    pub dark: [f32; 4],
}

impl QuadInstance {
    /// Serialized instance size in bytes: 16 `f32`, no padding.
    pub const BYTE_SIZE: usize = 64;

    /// Little-endian bytes of the instance, in field order.
    #[must_use]
    pub fn to_le_bytes(self) -> [u8; Self::BYTE_SIZE] {
        let mut bytes = [0_u8; Self::BYTE_SIZE];
        let mut offset = 0;
        for value in self
            .center_px
            .into_iter()
            .chain(self.size_px)
            .chain(self.uv_rect)
            .chain(self.color)
            .chain(self.dark)
        {
            bytes[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
            offset += 4;
        }
        bytes
    }
}

impl QuadInstance {
    /// Build the instance for a quad item, reporting both straight tint ends.
    #[must_use]
    pub fn from_item(item: &DrawItem) -> Option<Self> {
        match item.geometry {
            Geometry::Quad {
                center_px,
                size_px,
                uv_rect,
            } => Some(Self {
                center_px,
                size_px,
                uv_rect,
                color: item.straight_rgba(),
                dark: item.dark_rgba(),
            }),
            Geometry::Mesh { .. } => None,
        }
    }
}

impl DrawItem {
    /// Straight RGBA light tint end as `f32`, clamped to `0..=1`.
    #[must_use]
    pub fn straight_rgba(&self) -> [f32; 4] {
        [
            self.tint.r.clamp(0.0, 1.0) as f32,
            self.tint.g.clamp(0.0, 1.0) as f32,
            self.tint.b.clamp(0.0, 1.0) as f32,
            self.tint.a.clamp(0.0, 1.0) as f32,
        ]
    }
    /// Straight RGBA dark tint end as `f32`, clamped to `0..=1`; equal to
    /// [`Self::straight_rgba`] when the item has no dark end.
    #[must_use]
    pub fn dark_rgba(&self) -> [f32; 4] {
        match self.dark_tint {
            Some(dark) => [
                dark.r.clamp(0.0, 1.0) as f32,
                dark.g.clamp(0.0, 1.0) as f32,
                dark.b.clamp(0.0, 1.0) as f32,
                dark.a.clamp(0.0, 1.0) as f32,
            ],
            None => self.straight_rgba(),
        }
    }
    /// Geometry this item draws once its clip mask is applied.
    ///
    /// Borrows the item's own geometry when it carries no mask, and reports a
    /// mask the list does not carry instead of drawing the item unclipped.
    ///
    /// # Errors
    ///
    /// Returns every [`ClipError`] that [`clipped_geometry`] reports.
    pub fn clipped_geometry<'a>(
        &'a self,
        list: &DrawList,
    ) -> Result<Option<std::borrow::Cow<'a, Geometry>>, ClipError> {
        clipped_geometry(self, list)
    }
}

/// Texture a draw item samples, resolved by the host from its own asset id.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TextureBinding {
    /// Stable document asset id.
    pub asset: AssetId,
    /// Source-pixel region `[x, y, width, height]`, or the whole asset.
    pub region: Option<[u16; 4]>,
}

/// Draw geometry in presentation pixels.
#[derive(Clone, Debug, PartialEq)]
pub enum Geometry {
    /// Axis-aligned quad with a full UV rectangle.
    Quad {
        center_px: [f32; 2],
        size_px: [f32; 2],
        uv_rect: [f32; 4],
    },
    /// Triangle list in presentation pixels; indices are document-space
    /// counter-clockwise and hosts do not cull.
    Mesh {
        positions_px: Vec<[f32; 2]>,
        uvs: Vec<[f32; 2]>,
        indices: Vec<u32>,
    },
}

impl Geometry {
    /// Whether every emitted coordinate is finite.
    ///
    /// A host rejects a frame where this is false instead of uploading `NaN`
    /// into a vertex buffer.
    #[must_use]
    pub fn is_finite(&self) -> bool {
        let finite_point = |point: &[f32; 2]| point[0].is_finite() && point[1].is_finite();
        match self {
            Self::Quad {
                center_px,
                size_px,
                uv_rect,
            } => {
                finite_point(center_px)
                    && finite_point(size_px)
                    && uv_rect.iter().all(|value| value.is_finite())
            }
            Self::Mesh {
                positions_px,
                uvs,
                indices,
            } => {
                positions_px.iter().all(finite_point)
                    && uvs.iter().all(finite_point)
                    && uvs.len() == positions_px.len()
                    && indices.len().is_multiple_of(3)
                    && indices
                        .iter()
                        .all(|index| (*index as usize) < positions_px.len())
            }
        }
    }

    /// Whether the geometry covers no area at all.
    ///
    /// A quad with a non-positive size, a mesh with fewer than three
    /// vertices or no triangle, or a mesh whose triangles are all collinear
    /// cannot add a pixel and is left out of the draw list by
    /// [`DrawList::from_sample`] rather than drawn as a degenerate triangle.
    #[must_use]
    pub fn is_degenerate(&self) -> bool {
        match self {
            Self::Quad { size_px, .. } => size_px[0] <= 0.0 || size_px[1] <= 0.0,
            Self::Mesh {
                positions_px,
                indices,
                ..
            } => {
                if positions_px.len() < 3 || indices.len() < 3 {
                    return true;
                }
                if indices
                    .iter()
                    .any(|index| (*index as usize) >= positions_px.len())
                {
                    return true;
                }
                let triangle_count = indices.len() / 3;
                !(0..triangle_count).any(|triangle| {
                    let base = triangle * 3;
                    let a = positions_px[indices[base] as usize];
                    let b = positions_px[indices[base + 1] as usize];
                    let c = positions_px[indices[base + 2] as usize];
                    let area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
                    area != 0.0 && area.is_finite()
                })
            }
        }
    }

    /// Per-axis minimum and maximum in presentation pixels.
    ///
    /// Returns `None` for a mesh without vertices; a quad always has bounds.
    #[must_use]
    pub fn bounds_px(&self) -> Option<([f32; 2], [f32; 2])> {
        match self {
            Self::Quad {
                center_px, size_px, ..
            } => Some((
                [
                    center_px[0] - size_px[0] * 0.5,
                    center_px[1] - size_px[1] * 0.5,
                ],
                [
                    center_px[0] + size_px[0] * 0.5,
                    center_px[1] + size_px[1] * 0.5,
                ],
            )),
            Self::Mesh { positions_px, .. } => {
                let first = *positions_px.first()?;
                let mut min = first;
                let mut max = first;
                for point in positions_px {
                    min[0] = min[0].min(point[0]);
                    min[1] = min[1].min(point[1]);
                    max[0] = max[0].max(point[0]);
                    max[1] = max[1].max(point[1]);
                }
                Some((min, max))
            }
        }
    }

    /// Whether the geometry is a [`Geometry::Quad`].
    #[must_use]
    pub const fn is_quad(&self) -> bool {
        matches!(self, Self::Quad { .. })
    }
}

/// One drawable in final draw order.
#[derive(Clone, Debug, PartialEq)]
pub struct DrawItem {
    /// Slot identity.
    pub slot: SlotId,
    /// Attachment identity.
    pub attachment: AttachmentId,
    /// Layer identity; ordering already accounts for the layer index.
    pub layer: LayerId,
    /// Effective draw order within the layer.
    pub draw_order: i32,
    /// Compositing mode resolved for this frame.
    pub blend: BlendMode,
    /// Straight RGBA light tint end resolved for this frame. The sprite pass
    /// applies it per instance and the mesh pass applies it once per draw,
    /// after the sampled texel.
    pub tint: SlotColor,
    /// Straight RGBA dark tint end resolved for this frame, `None` when the
    /// slot has no two-color dark end and the light end applies alone.
    pub dark_tint: Option<SlotColor>,
    /// Texture to sample, `None` for untextured shapes.
    pub texture: Option<TextureBinding>,
    /// Mask that clips this item on the CPU, when present.
    pub clip: Option<ClipMaskId>,
    /// Pixel geometry to draw.
    pub geometry: Geometry,
}

/// One clip mask outline in presentation pixels.
#[derive(Clone, Debug, PartialEq)]
pub struct ClipRegion {
    /// Mask identity referenced by [`DrawItem::clip`].
    pub id: ClipMaskId,
    /// Whether the item is the complement of the polygon inside its bounds.
    pub invert: bool,
    /// Closed outline already transformed into presentation pixels.
    pub polygon_px: Vec<[f32; 2]>,
}

/// Ordered draw list for one immutable sample.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct DrawList {
    /// Items in the sample's `(layer index, draw_order, slot index)` order.
    pub items: Vec<DrawItem>,
    /// Resolved clip outlines in document order.
    pub clips: Vec<ClipRegion>,
}

/// Why a sample could not become a draw list.
#[derive(Clone, Debug, PartialEq)]
pub enum BuildError {
    /// The presentation conversion has a non-finite entry.
    NonFinitePresentation,
    /// A transformed point or matrix entry is not finite.
    NonFiniteGeometry {
        slot: SlotId,
        attachment: AttachmentId,
    },
    /// A shape has no area, so it cannot become a triangle or a quad.
    DegenerateGeometry {
        slot: SlotId,
        attachment: AttachmentId,
    },
    /// A mesh drawable has no matching [`MeshDraw`] in the supplied list.
    MissingMesh {
        slot: SlotId,
        attachment: AttachmentId,
    },
    /// Mesh positions, UVs and indices disagree.
    InvalidMeshTopology {
        slot: SlotId,
        attachment: AttachmentId,
    },
    /// A polygon has fewer than three usable points or cannot be triangulated.
    InvalidPolygon {
        slot: SlotId,
        attachment: AttachmentId,
    },
    /// A resolved clip outline is non-finite or has fewer than three points.
    InvalidClip { id: ClipMaskId },
    /// Mesh binding failed inside the runtime.
    MeshBinding(MeshBindingError),
    /// Sampling a document failed inside the runtime.
    Sample(SampleError),
    /// Mixing or crossfading layers failed inside the runtime.
    Mix(MixError),
}

impl fmt::Display for BuildError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NonFinitePresentation => {
                write!(f, "presentation conversion must be finite")
            }
            Self::NonFiniteGeometry { slot, attachment } => write!(
                f,
                "non-finite geometry for slot {slot:?} attachment {attachment:?}"
            ),
            Self::DegenerateGeometry { slot, attachment } => write!(
                f,
                "degenerate geometry for slot {slot:?} attachment {attachment:?}"
            ),
            Self::MissingMesh { slot, attachment } => write!(
                f,
                "missing mesh draw for slot {slot:?} attachment {attachment:?}"
            ),
            Self::InvalidMeshTopology { slot, attachment } => write!(
                f,
                "invalid mesh topology for slot {slot:?} attachment {attachment:?}"
            ),
            Self::InvalidPolygon { slot, attachment } => write!(
                f,
                "invalid polygon for slot {slot:?} attachment {attachment:?}"
            ),
            Self::InvalidClip { id } => write!(f, "invalid clip outline {id:?}"),
            Self::MeshBinding(error) => write!(f, "mesh binding failed: {error}"),
            Self::Sample(error) => write!(f, "sampling failed: {error}"),
            Self::Mix(error) => write!(f, "mixing failed: {error}"),
        }
    }
}

impl std::error::Error for BuildError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::MeshBinding(error) => Some(error),
            Self::Sample(error) => Some(error),
            Self::Mix(error) => Some(error),
            _ => None,
        }
    }
}

impl From<MeshBindingError> for BuildError {
    fn from(error: MeshBindingError) -> Self {
        Self::MeshBinding(error)
    }
}

impl From<SampleError> for BuildError {
    fn from(error: SampleError) -> Self {
        Self::Sample(error)
    }
}

impl From<MixError> for BuildError {
    fn from(error: MixError) -> Self {
        Self::Mix(error)
    }
}

impl DrawList {
    /// Convert one sample and its resolved mesh draws into a pixel draw list.
    ///
    /// Item order is preserved from [`Sample::drawables`] and never re-sorted.
    /// Rect and image attachments become [`Geometry::Quad`] when their
    /// attachment matrix is axis-aligned and positive; rotated, mirrored or
    /// skewed ones and every polygon, circle and mesh become triangle meshes.
    ///
    /// # Errors
    ///
    /// Returns [`BuildError`] for a non-finite transform, a polygon that cannot
    /// be triangulated, and a mesh whose supplied topology is inconsistent.
    /// A drawable whose transform collapses it to no area - the ordinary way a
    /// rig hides an element, such as the tank's muzzle smoke resting at a zero
    /// bone scale - is omitted from the list instead of failing the frame,
    /// because it cannot contribute a pixel. A zero-size or zero-radius
    /// attachment and an untriangulable polygon stay validation errors.
    pub fn from_sample(
        sample: &Sample,
        meshes: &[MeshDraw],
        presentation: Presentation,
    ) -> Result<Self, BuildError> {
        if !presentation.is_finite() {
            return Err(BuildError::NonFinitePresentation);
        }
        let mut items = Vec::with_capacity(sample.drawables.len());
        for drawable in &sample.drawables {
            let slot = drawable.slot.clone();
            let attachment = drawable.attachment_id.clone();
            if !drawable.attachment_world.is_finite()
                || !drawable.tint.is_finite()
                || drawable.dark_tint.is_some_and(|dark| !dark.is_finite())
            {
                return Err(BuildError::NonFiniteGeometry { slot, attachment });
            }
            let shape_is_finite = match &drawable.kind {
                AttachmentKind::Rect { size } | AttachmentKind::Image { size, .. } => {
                    size.is_finite()
                }
                AttachmentKind::Circle { radius } => radius.is_finite(),
                AttachmentKind::Polygon { points } => points.iter().all(|point| point.is_finite()),
                AttachmentKind::Mesh { .. } | AttachmentKind::LinkedMesh { .. } => true,
            };
            if !shape_is_finite {
                return Err(BuildError::NonFiniteGeometry { slot, attachment });
            }
            let (texture, geometry) = match &drawable.kind {
                AttachmentKind::Mesh { .. } | AttachmentKind::LinkedMesh { .. } => {
                    let mesh = meshes
                        .iter()
                        .find(|mesh| mesh.slot == drawable.slot && mesh.attachment == attachment)
                        .ok_or_else(|| BuildError::MissingMesh {
                            slot: slot.clone(),
                            attachment: attachment.clone(),
                        })?;
                    let texture = TextureBinding {
                        asset: mesh.asset.clone(),
                        region: mesh.region,
                    };
                    let geometry = mesh_geometry(mesh, presentation).ok_or_else(|| {
                        BuildError::InvalidMeshTopology {
                            slot: slot.clone(),
                            attachment: attachment.clone(),
                        }
                    })?;
                    (Some(texture), geometry)
                }
                AttachmentKind::Rect { size } => (
                    None,
                    rect_geometry(drawable.attachment_world, *size, presentation).ok_or_else(
                        || BuildError::DegenerateGeometry {
                            slot: slot.clone(),
                            attachment: attachment.clone(),
                        },
                    )?,
                ),
                AttachmentKind::Circle { radius } => (
                    None,
                    circle_geometry(drawable.attachment_world, *radius, presentation).ok_or_else(
                        || BuildError::DegenerateGeometry {
                            slot: slot.clone(),
                            attachment: attachment.clone(),
                        },
                    )?,
                ),
                AttachmentKind::Polygon { points } => (
                    None,
                    polygon_geometry(drawable.attachment_world, points, presentation).ok_or_else(
                        || BuildError::InvalidPolygon {
                            slot: slot.clone(),
                            attachment: attachment.clone(),
                        },
                    )?,
                ),
                AttachmentKind::Image {
                    asset,
                    region,
                    size,
                    ..
                } => (
                    Some(TextureBinding {
                        asset: asset.clone(),
                        region: *region,
                    }),
                    rect_geometry(drawable.attachment_world, *size, presentation).ok_or_else(
                        || BuildError::DegenerateGeometry {
                            slot: slot.clone(),
                            attachment: attachment.clone(),
                        },
                    )?,
                ),
            };
            if !geometry.is_finite() {
                return Err(BuildError::NonFiniteGeometry { slot, attachment });
            }
            if geometry.is_degenerate() {
                // The transform collapsed this drawable to no area, so it adds no
                // pixel. Hidden-by-zero-scale is ordinary authoring and the rest
                // of the frame still has to present: skip the item, do not fail.
                continue;
            }
            items.push(DrawItem {
                slot,
                attachment,
                layer: drawable.layer.clone(),
                draw_order: drawable.draw_order,
                blend: drawable.blend_mode,
                tint: drawable.tint,
                dark_tint: drawable.dark_tint,
                texture,
                clip: drawable.clip_mask.clone(),
                geometry,
            });
        }
        let mut clips = Vec::with_capacity(sample.slot_clips.len());
        for clip in &sample.slot_clips {
            if clip.polygon.len() < 3 || clip.polygon.iter().any(|point| !point.is_finite()) {
                return Err(BuildError::InvalidClip {
                    id: clip.id.clone(),
                });
            }
            let polygon_px = clip
                .polygon
                .iter()
                .map(|point| presentation.to_pixels(*point))
                .collect::<Vec<_>>();
            if polygon_px
                .iter()
                .any(|point| !point[0].is_finite() || !point[1].is_finite())
            {
                return Err(BuildError::InvalidClip {
                    id: clip.id.clone(),
                });
            }
            clips.push(ClipRegion {
                id: clip.id.clone(),
                invert: clip.invert,
                polygon_px,
            });
        }
        Ok(Self { items, clips })
    }

    /// Convert one sample and its mesh draws through a camera.
    ///
    /// This is the camera entry point: the camera's [`Presentation`], mirroring
    /// included, replaces a hand-built conversion, so a mirrored camera keeps a
    /// positive quad instead of falling back to a mesh.
    ///
    /// # Errors
    ///
    /// Returns every [`BuildError`] that [`DrawList::from_sample`] reports.
    pub fn from_sample_with_camera(
        sample: &Sample,
        meshes: &[MeshDraw],
        camera: Camera,
    ) -> Result<Self, BuildError> {
        Self::from_sample(sample, meshes, camera.presentation())
    }

    /// Reject a frame the declared capability set cannot draw.
    ///
    /// # Errors
    ///
    /// Returns the first [`CapabilityError`] in item order.
    pub fn validate(&self, capabilities: &Capabilities) -> Result<(), CapabilityError> {
        capabilities.validate(self)
    }

    /// Merge only adjacent items sharing texture, blend mode and clip.
    ///
    /// The returned ranges index [`DrawList::items`] and never reorder it.
    #[must_use]
    pub fn batches(&self) -> Vec<Batch> {
        let mut batches: Vec<Batch> = Vec::new();
        for (index, item) in self.items.iter().enumerate() {
            let key = BatchKey {
                texture: item.texture.as_ref().map(|texture| texture.asset.clone()),
                region: item.texture.as_ref().and_then(|texture| texture.region),
                blend: item.blend,
                clip: item.clip.clone(),
            };
            match batches.last_mut() {
                Some(batch) if batch.key == key => batch.range.end = index + 1,
                _ => batches.push(Batch {
                    key,
                    range: index..index + 1,
                }),
            }
        }
        batches
    }
}

/// Identity that an adjacent batch must share.
///
/// The atlas region joins the identity because the sprite shader maps exactly
/// one region per draw: two adjacent items of one asset that sample different
/// crops cannot share the region uniform, so they never merge.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BatchKey {
    /// Sampled texture asset, `None` for untextured shapes.
    pub texture: Option<AssetId>,
    /// Source-pixel atlas region `[x, y, width, height]`, `None` for the whole
    /// asset or an untextured shape.
    pub region: Option<[u16; 4]>,
    /// Compositing mode.
    pub blend: BlendMode,
    /// CPU clip mask, `None` when unclipped.
    pub clip: Option<ClipMaskId>,
}

/// One run of adjacent items that may merge into a single bind and draw.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Batch {
    /// What every item in the run shares.
    pub key: BatchKey,
    /// Half-open item range.
    pub range: Range<usize>,
}

/// One immutable sampled frame: a draw list plus its sampling context.
///
/// [`Frame::from_document`] runs the sampler, the mesh resolver and
/// [`DrawList::from_sample`] in a single call, so a host builds pixels straight
/// from the Rust sample with no JSON round trip in between. The context keeps
/// the active skin and the sampled clip, pose and time beside the list, so an
/// adapter can key skins, textures and caches by identity instead of inferring
/// them from the geometry.
#[derive(Clone, Debug, PartialEq)]
pub struct Frame {
    /// Normalized sample time.
    pub time_s: f64,
    /// Clip that was sampled, `None` for a base pose or a named pose only.
    pub clip: Option<ClipId>,
    /// Named pose that replaced the listed node locals.
    pub pose: Option<PoseId>,
    /// Active skin that resolved every attachment.
    pub skin: SkinId,
    /// Ordered draw list in presentation pixels.
    pub list: DrawList,
}

impl Frame {
    /// Pair a draw list with the context of the sample it was built from.
    #[must_use]
    pub fn new(sampled: &Sample, list: DrawList) -> Self {
        Self {
            time_s: sampled.time_s,
            clip: sampled.clip.clone(),
            pose: sampled.pose.clone(),
            skin: sampled.skin.clone(),
            list,
        }
    }

    /// Build a frame from one already sampled frame and its mesh draws.
    ///
    /// # Errors
    ///
    /// Returns every [`BuildError`] that [`DrawList::from_sample`] reports.
    pub fn from_sample(
        sampled: &Sample,
        meshes: &[MeshDraw],
        presentation: Presentation,
    ) -> Result<Self, BuildError> {
        let list = DrawList::from_sample(sampled, meshes, presentation)?;
        Ok(Self::new(sampled, list))
    }

    /// Build a frame from an already sampled pose and the document it came from.
    ///
    /// The runtime's own mesh resolver skins exactly the sampled locals, so a
    /// composed pose - a layer mix, a crossfade or an angle-modifier sample -
    /// keeps its geometry instead of being sampled a second time.
    ///
    /// # Errors
    ///
    /// Returns [`BuildError::MeshBinding`] or any other [`BuildError`] that mesh
    /// resolution or the draw list reports.
    pub fn from_sampled(
        document: &AnimDocument,
        sampled: &Sample,
        presentation: Presentation,
    ) -> Result<Self, BuildError> {
        let meshes = mesh_drawables(document, sampled)?;
        Self::from_sample(sampled, &meshes, presentation)
    }

    /// Sample a validated document and build its frame without a JSON step.
    ///
    /// This is the native equivalent of the editor's `sample` plus
    /// `mesh_drawables` plus draw-list path: the same runtime helpers produce
    /// the same sample and mesh draws, and only the presentation conversion
    /// happens here.
    ///
    /// # Errors
    ///
    /// Returns [`BuildError::Sample`] when sampling fails, and
    /// [`BuildError::MeshBinding`] or any other [`BuildError`] when mesh
    /// resolution or conversion fails.
    pub fn from_document(
        document: &AnimDocument,
        request: &SampleRequest,
        presentation: Presentation,
    ) -> Result<Self, BuildError> {
        let sampled = sample(document, request)?;
        let meshes = mesh_drawables(document, &sampled)?;
        Self::from_sample(&sampled, &meshes, presentation)
    }

    /// Sample an ordered layer mix and build its frame.
    ///
    /// The runtime returns the composed sample and its pre-blended mesh
    /// deformation, so the shared resolver skins the same pose the layers
    /// produced and no layer is sampled a second time.
    ///
    /// # Errors
    ///
    /// Returns [`BuildError::Mix`] for an unknown skin, pose, clip or mask, an
    /// invalid weight or time, and every other [`BuildError`] the draw list
    /// reports.
    pub fn from_mix(
        document: &AnimDocument,
        request: &MixRequest,
        presentation: Presentation,
    ) -> Result<Self, BuildError> {
        let (sampled, deform) = mix_with_mesh_deform(document, request)?;
        let meshes = mesh_drawables_with_deform(document, &sampled, Some(&deform))?;
        Self::from_sample(&sampled, &meshes, presentation)
    }

    /// Sample a crossfade between two clips and build its frame.
    ///
    /// A crossfade is the runtime's one-layer mix on both sides, so the same
    /// deformation blending and the same draw list apply.
    ///
    /// # Errors
    ///
    /// Returns [`BuildError::Mix`] for an unknown clip, skin, pose or mask, an
    /// invalid blend, and every other [`BuildError`] the draw list reports.
    pub fn from_crossfade(
        document: &AnimDocument,
        request: &CrossfadeRequest,
        presentation: Presentation,
    ) -> Result<Self, BuildError> {
        let (sampled, deform) = crossfade_with_mesh_deform(document, request)?;
        let meshes = mesh_drawables_with_deform(document, &sampled, Some(&deform))?;
        Self::from_sample(&sampled, &meshes, presentation)
    }

    /// Sample a document and build its frame through a camera.
    ///
    /// This is the single camera-to-frame call a host needs: the camera
    /// provides the presentation, mirroring included, and the shared sampler
    /// and mesh resolver provide the drawables.
    ///
    /// # Errors
    ///
    /// Returns every [`BuildError`] that [`Frame::from_document`] reports.
    pub fn from_document_with_camera(
        document: &AnimDocument,
        request: &SampleRequest,
        camera: Camera,
    ) -> Result<Self, BuildError> {
        Self::from_document(document, request, camera.presentation())
    }

    /// Build a frame from a sample and mesh draws through a camera.
    ///
    /// # Errors
    ///
    /// Returns every [`BuildError`] that [`Frame::from_sample`] reports.
    pub fn from_sample_with_camera(
        sampled: &Sample,
        meshes: &[MeshDraw],
        camera: Camera,
    ) -> Result<Self, BuildError> {
        Self::from_sample(sampled, meshes, camera.presentation())
    }
}

/// Build rect geometry, rejecting a non-finite or zero-area size.
///
/// A positive axis-aligned scale folds into a [`Geometry::Quad`]; a negative
/// size mirrors the corners and therefore becomes a triangle mesh, so a quad
/// never carries a negative width or height.
fn rect_geometry(world: Affine2, size: Vec2, presentation: Presentation) -> Option<Geometry> {
    if !size.is_finite() || size.x == 0.0 || size.y == 0.0 || !world.is_finite() {
        return None;
    }
    let half_width = size.x * 0.5;
    let half_height = size.y * 0.5;
    if size.x > 0.0
        && size.y > 0.0
        && let Some(scale) = axis_aligned_scale(world)
    {
        let center = presentation.to_pixels(world.transform_point(Vec2::ZERO));
        return Some(Geometry::Quad {
            center_px: center,
            size_px: [
                presentation.length(size.x * scale[0]) as f32,
                presentation.length(size.y * scale[1]) as f32,
            ],
            uv_rect: presentation.quad_uv_rect(),
        });
    }
    let corners = [
        Vec2::new(-half_width, -half_height),
        Vec2::new(half_width, -half_height),
        Vec2::new(half_width, half_height),
        Vec2::new(-half_width, half_height),
    ];
    let positions_px = corners
        .iter()
        .map(|point| presentation.to_pixels(world.transform_point(*point)))
        .collect();
    Some(Geometry::Mesh {
        positions_px,
        // Region-relative UVs put the region's top-left at `(0, 0)` and run Y
        // down, so the world top-left corner owns `(0, 0)`. The corner order
        // stays counter-clockwise in document space, and a negative size
        // mirrors the UVs together with the corners.
        uvs: vec![[0.0, 1.0], [1.0, 1.0], [1.0, 0.0], [0.0, 0.0]],
        indices: vec![0, 1, 2, 0, 2, 3],
    })
}

fn axis_aligned_scale(world: Affine2) -> Option<[f64; 2]> {
    if world.m12 == 0.0 && world.m21 == 0.0 && world.m11 > 0.0 && world.m22 > 0.0 {
        Some([world.m11, world.m22])
    } else {
        None
    }
}

/// Build a circle fan, rejecting a non-finite or zero radius.
fn circle_geometry(world: Affine2, radius: f64, presentation: Presentation) -> Option<Geometry> {
    if !radius.is_finite() || radius == 0.0 || !world.is_finite() {
        return None;
    }
    let radius = radius.abs();
    let mut positions_px = Vec::with_capacity(CIRCLE_SEGMENTS + 1);
    positions_px.push(presentation.to_pixels(world.transform_point(Vec2::ZERO)));
    for segment in 0..CIRCLE_SEGMENTS {
        let angle = std::f64::consts::TAU * (segment as f64) / (CIRCLE_SEGMENTS as f64);
        let point = Vec2::new(radius * angle.cos(), radius * angle.sin());
        positions_px.push(presentation.to_pixels(world.transform_point(point)));
    }
    let mut indices = Vec::with_capacity(CIRCLE_SEGMENTS * 3);
    for segment in 0..CIRCLE_SEGMENTS {
        let current = segment as u32 + 1;
        let next = (segment + 1) as u32 % CIRCLE_SEGMENTS as u32 + 1;
        indices.extend_from_slice(&[0, current, next]);
    }
    let uvs = vec![[0.0, 0.0]; positions_px.len()];
    Some(Geometry::Mesh {
        positions_px,
        uvs,
        indices,
    })
}

fn polygon_geometry(
    world: Affine2,
    points: &[Vec2],
    presentation: Presentation,
) -> Option<Geometry> {
    if points.iter().any(|point| !point.is_finite()) {
        return None;
    }
    let indices = triangulate_polygon(points)?;
    let positions_px = points
        .iter()
        .map(|point| presentation.to_pixels(world.transform_point(*point)))
        .collect::<Vec<_>>();
    let uvs = vec![[0.0, 0.0]; positions_px.len()];
    Some(Geometry::Mesh {
        positions_px,
        uvs,
        indices,
    })
}

fn mesh_geometry(mesh: &MeshDraw, presentation: Presentation) -> Option<Geometry> {
    if mesh.positions.len() != mesh.uvs.len()
        || mesh.positions.len() < 3
        || mesh.indices.is_empty()
        || !mesh.indices.len().is_multiple_of(3)
        || mesh
            .indices
            .iter()
            .any(|index| *index as usize >= mesh.positions.len())
        || mesh.positions.iter().any(|point| !point.is_finite())
        || mesh.uvs.iter().any(|uv| !uv.is_finite())
    {
        return None;
    }
    let positions_px = mesh
        .positions
        .iter()
        .map(|point| presentation.to_pixels(*point))
        .collect::<Vec<_>>();
    let uvs = mesh
        .uvs
        .iter()
        .map(|uv| [uv.x as f32, uv.y as f32])
        .collect::<Vec<_>>();
    if positions_px
        .iter()
        .any(|point| !point[0].is_finite() || !point[1].is_finite())
        || uvs
            .iter()
            .any(|uv| !uv[0].is_finite() || !uv[1].is_finite())
    {
        return None;
    }
    Some(Geometry::Mesh {
        positions_px,
        uvs,
        indices: mesh.indices.clone(),
    })
}

/// Deterministic ear clipping for one simple polygon.
///
/// The polygon is normalized to positive signed area, then the lowest index
/// ear is clipped each round, so identical input always yields identical
/// indices. Collinear and zero-area corners are not ears, and a polygon that
/// runs out of ears is rejected.
#[must_use]
pub fn triangulate_polygon(points: &[Vec2]) -> Option<Vec<u32>> {
    if points.len() < 3 {
        return None;
    }
    let area = signed_area(points);
    if !area.is_finite() || area == 0.0 {
        return None;
    }
    let mut remaining: Vec<usize> = if area > 0.0 {
        (0..points.len()).collect()
    } else {
        (0..points.len()).rev().collect()
    };
    let mut indices = Vec::with_capacity(points.len().saturating_sub(2) * 3);
    let mut guard = 0;
    while remaining.len() > 3 {
        guard += 1;
        if guard > points.len() * points.len() {
            return None;
        }
        let mut clipped = false;
        for position in 0..remaining.len() {
            let previous = remaining[(position + remaining.len() - 1) % remaining.len()];
            let current = remaining[position];
            let next = remaining[(position + 1) % remaining.len()];
            if cross(points[previous], points[current], points[next]) <= 0.0 {
                continue;
            }
            if remaining.iter().any(|candidate| {
                *candidate != previous
                    && *candidate != current
                    && *candidate != next
                    && point_in_triangle(
                        points[*candidate],
                        points[previous],
                        points[current],
                        points[next],
                    )
            }) {
                continue;
            }
            indices.extend_from_slice(&[previous as u32, current as u32, next as u32]);
            remaining.remove(position);
            clipped = true;
            break;
        }
        if !clipped {
            return None;
        }
    }
    indices.extend_from_slice(&[
        remaining[0] as u32,
        remaining[1] as u32,
        remaining[2] as u32,
    ]);
    Some(indices)
}

fn signed_area(points: &[Vec2]) -> f64 {
    let mut total = 0.0;
    for index in 0..points.len() {
        let current = points[index];
        let next = points[(index + 1) % points.len()];
        total += current.x * next.y - next.x * current.y;
    }
    total * 0.5
}

fn cross(a: Vec2, b: Vec2, c: Vec2) -> f64 {
    (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
}

fn point_in_triangle(point: Vec2, a: Vec2, b: Vec2, c: Vec2) -> bool {
    let first = cross(a, b, point);
    let second = cross(b, c, point);
    let third = cross(c, a, point);
    first >= 0.0 && second >= 0.0 && third >= 0.0
}

#[cfg(test)]
mod placeholder_tests {
    use super::{BatchTextureInputs, PLACEHOLDER_RGBA8, batch_texture_inputs};

    #[test]
    fn a_resident_texture_keeps_its_region() {
        assert_eq!(
            batch_texture_inputs(Some([4, 8, 16, 16]), Some([64, 64])),
            BatchTextureInputs {
                region: Some([4, 8, 16, 16]),
                texture_px: [64, 64],
            }
        );
    }

    #[test]
    fn a_placeholder_widens_the_region_to_its_own_texel() {
        // The mesh fixture names a 16x16 region but the host holds no image:
        // keeping that region over the single placeholder texel would fail
        // uniform validation and trap the frame, so the placeholder drops it.
        assert_eq!(
            batch_texture_inputs(Some([0, 0, 16, 16]), None),
            BatchTextureInputs {
                region: None,
                texture_px: [1, 1],
            }
        );
    }

    #[test]
    fn the_placeholder_is_the_editor_silhouette_blue() {
        assert_eq!(PLACEHOLDER_RGBA8, [0x89, 0xb6, 0xff, 0xff]);
    }
}

#[cfg(all(test, feature = "wgpu"))]
mod placeholder_texel_tests {
    use super::{PLACEHOLDER_RGBA8, placeholder_texel};
    use wgpu::TextureFormat;

    #[test]
    fn an_rgba_target_keeps_the_channel_order() {
        assert_eq!(placeholder_texel(TextureFormat::Rgba8Unorm), PLACEHOLDER_RGBA8);
    }

    #[test]
    fn a_bgra_target_swaps_red_and_blue() {
        assert_eq!(
            placeholder_texel(TextureFormat::Bgra8Unorm),
            [0xff, 0xb6, 0x89, 0xff]
        );
    }
}
