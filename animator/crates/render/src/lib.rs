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
//! - [`Presentation`], which performs the single document-to-pixel conversion
//!   and Y flip;
//! - [`DrawItem`] with a [`Geometry`] of either a 48-byte [`QuadInstance`]
//!   layout or a triangle [`Geometry::Mesh`];
//! - [`ClipRegion`] polygons in pixels for CPU clipping by the adapter;
//! - [`Capabilities`] and [`DrawList::validate`], so a frame that a host cannot
//!   draw is rejected instead of silently degraded;
//! - [`DrawList::batches`], which merges only adjacent items sharing texture,
//!   blend mode and clip;
//! - the optional `wgpu` module, which maps the blend modes, limits and
//!   capability set onto `wgpu =30.0.1` types without creating anything;
//! - the optional `wgpu` adapter, which accepts a host-owned device, queue,
//!   target format and pass to prepare one frame and record its draws without
//!   creating, clearing or submitting anything.
//!
//! The `wgpu` feature is off by default. `avengine-animator-schema` and
//! `avengine-animator-runtime` do not depend on this crate, so they keep
//! building with no `wgpu`, no browser dependency and no editor.

use std::fmt;
use std::ops::Range;

use avengine_animator_runtime::{Affine2, MeshBindingError, MeshDraw, Sample};
use avengine_animator_schema::{
    AssetId, AttachmentId, AttachmentKind, BlendMode, ClipMaskId, LayerId, SlotColor, SlotId, Vec2,
};

mod capability;

pub use capability::{BlendSupport, Capabilities, CapabilityError};

#[cfg(feature = "wgpu")]
mod wgpu_bridge;

#[cfg(feature = "wgpu")]
pub use wgpu_bridge::{REQUIRED_FEATURES, blend_state, capabilities_from_limits, downlevel_limits};

#[cfg(feature = "wgpu")]
mod wgpu_adapter;

#[cfg(feature = "wgpu")]
pub use wgpu_adapter::{
    DeviceError, DrawKind, FramePlan, HostBatches, MeshVertex, PlannedDraw, PrepareError,
    PreparedFrame, TargetError, TargetFormat, UNIT_QUAD_INDICES, UNIT_QUAD_VERTICES,
};

/// Number of segments a circle attachment is tessellated into.
pub const CIRCLE_SEGMENTS: usize = 64;

/// Document-space to presentation-pixel conversion for one frame.
///
/// `pixel = (p * pixels_per_unit) * scale + offset`, followed by the single
/// `pixel.y = frame_height - pixel.y` flip that the contract allows. Nothing
/// earlier in the pipeline applies a Y flip.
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
        }
    }

    /// A one-to-one conversion with no scale, offset or flip height.
    #[must_use]
    pub const fn identity() -> Self {
        Self::new(1.0, 1.0, [0.0, 0.0], 0.0)
    }

    /// Convert one document-space point to presentation pixels.
    #[must_use]
    pub fn to_pixels(self, point: Vec2) -> [f32; 2] {
        let x = point.x * self.pixels_per_unit * self.scale + self.offset_px[0];
        let y = point.y * self.pixels_per_unit * self.scale + self.offset_px[1];
        [(x as f32), (self.frame_height - y) as f32]
    }

    /// Convert a document-space length to presentation pixels.
    #[must_use]
    pub fn length(self, value: f64) -> f64 {
        value * self.pixels_per_unit * self.scale
    }
}

/// One axis-aligned quad instance, the 12-`f32` layout the contract fixes.
///
/// The colour is straight (non-premultiplied) RGBA in `0..=1`; a renderer
/// premultiplies before blending, exactly as the contract states.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct QuadInstance {
    /// Centre in presentation pixels.
    pub center_px: [f32; 2],
    /// Full size in presentation pixels.
    pub size_px: [f32; 2],
    /// Region-relative UV rectangle, `0..=1`, Y down.
    pub uv_rect: [f32; 4],
    /// Straight RGBA colour multiplier.
    pub color: [f32; 4],
}

impl QuadInstance {
    /// Serialized instance size in bytes: 12 `f32`, no padding.
    pub const BYTE_SIZE: usize = 48;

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
        {
            bytes[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
            offset += 4;
        }
        bytes
    }
}

impl QuadInstance {
    /// Build the instance for a quad item, reporting its straight tint.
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
            }),
            Geometry::Mesh { .. } => None,
        }
    }
}

impl DrawItem {
    /// Straight RGBA colour multiplier as `f32`, clamped to `0..=1`.
    #[must_use]
    pub fn straight_rgba(&self) -> [f32; 4] {
        [
            self.tint.r.clamp(0.0, 1.0) as f32,
            self.tint.g.clamp(0.0, 1.0) as f32,
            self.tint.b.clamp(0.0, 1.0) as f32,
            self.tint.a.clamp(0.0, 1.0) as f32,
        ]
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
    /// Straight RGBA multiplier resolved for this frame.
    pub tint: SlotColor,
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
    /// A transformed point or matrix entry is not finite.
    NonFiniteGeometry {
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
    /// Mesh binding failed inside the runtime.
    MeshBinding(MeshBindingError),
}

impl fmt::Display for BuildError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NonFiniteGeometry { slot, attachment } => write!(
                f,
                "non-finite geometry for slot {slot:?} attachment {attachment:?}"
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
            Self::MeshBinding(error) => write!(f, "mesh binding failed: {error}"),
        }
    }
}

impl std::error::Error for BuildError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::MeshBinding(error) => Some(error),
            _ => None,
        }
    }
}

impl From<MeshBindingError> for BuildError {
    fn from(error: MeshBindingError) -> Self {
        Self::MeshBinding(error)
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
    pub fn from_sample(
        sample: &Sample,
        meshes: &[MeshDraw],
        presentation: Presentation,
    ) -> Result<Self, BuildError> {
        let mut items = Vec::with_capacity(sample.drawables.len());
        for drawable in &sample.drawables {
            let slot = drawable.slot.clone();
            let attachment = drawable.attachment_id.clone();
            if !drawable.attachment_world.is_finite() {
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
                    rect_geometry(drawable.attachment_world, *size, presentation),
                ),
                AttachmentKind::Circle { radius } => (
                    None,
                    circle_geometry(drawable.attachment_world, *radius, presentation),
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
                    rect_geometry(drawable.attachment_world, *size, presentation),
                ),
            };
            items.push(DrawItem {
                slot,
                attachment,
                layer: drawable.layer.clone(),
                draw_order: drawable.draw_order,
                blend: drawable.blend_mode,
                tint: drawable.tint,
                texture,
                clip: drawable.clip_mask.clone(),
                geometry,
            });
        }
        let clips = sample
            .slot_clips
            .iter()
            .map(|clip| ClipRegion {
                id: clip.id.clone(),
                invert: clip.invert,
                polygon_px: clip
                    .polygon
                    .iter()
                    .map(|point| presentation.to_pixels(*point))
                    .collect(),
            })
            .collect();
        Ok(Self { items, clips })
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
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BatchKey {
    /// Sampled texture asset, `None` for untextured shapes.
    pub texture: Option<AssetId>,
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

fn rect_geometry(world: Affine2, size: Vec2, presentation: Presentation) -> Geometry {
    let half_width = size.x * 0.5;
    let half_height = size.y * 0.5;
    if let Some(scale) = axis_aligned_scale(world) {
        let center = presentation.to_pixels(world.transform_point(Vec2::ZERO));
        return Geometry::Quad {
            center_px: center,
            size_px: [
                presentation.length(size.x * scale[0]) as f32,
                presentation.length(size.y * scale[1]) as f32,
            ],
            uv_rect: [0.0, 0.0, 1.0, 1.0],
        };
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
    Geometry::Mesh {
        positions_px,
        uvs: vec![[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]],
        indices: vec![0, 1, 2, 0, 2, 3],
    }
}

fn axis_aligned_scale(world: Affine2) -> Option<[f64; 2]> {
    if world.m12 == 0.0 && world.m21 == 0.0 && world.m11 > 0.0 && world.m22 > 0.0 {
        Some([world.m11, world.m22])
    } else {
        None
    }
}

fn circle_geometry(world: Affine2, radius: f64, presentation: Presentation) -> Geometry {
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
    Geometry::Mesh {
        positions_px,
        uvs,
        indices,
    }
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
        .collect();
    let uvs = mesh
        .uvs
        .iter()
        .map(|uv| [uv.x as f32, uv.y as f32])
        .collect();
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
