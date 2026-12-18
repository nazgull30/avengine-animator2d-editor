//! CPU clipping of one draw item against a resolved slot range mask.
//!
//! The contract maps clipping to geometry: the animator ships each
//! `SlotRangeMask` outline as a presentation-pixel polygon plus `invert`, and a
//! host adapter clips every source triangle against it on the CPU. This module
//! is that intersection, engine-neutral and device-free:
//!
//! - [`ClipRegion::convex_pieces`] triangulates the outline into
//!   counter-clockwise convex pieces with the same deterministic ear clipping
//!   [`crate::triangulate_polygon`] uses, so a concave range mask stays exact.
//! - [`ClipRegion::clip`] clips a quad or a triangle mesh against those pieces
//!   with Sutherland–Hodgman, interpolating the region-relative UV of every new
//!   vertex so a clipped sprite keeps sampling the texel its unclipped corner
//!   covered.
//! - `invert` subtracts the outline from the item instead of intersecting it,
//!   which is the complement *within the item's own bounds*, exactly as the
//!   contract states. No target-sized mask texture, stencil attachment or second
//!   sampler binding is involved.
//! - [`clipped_geometry`] resolves one item to the geometry it draws, reporting
//!   a mask the list does not carry instead of drawing the item unclipped.
//!
//! A clipped item always becomes a [`Geometry::Mesh`] triangle list, including a
//! [`Geometry::Quad`] source, because a mask can turn a quad into a non-rectangular
//! outline. A fully covered item yields `None` and draws nothing, so masking never
//! changes item order and never removes a drawable from the list.

use std::borrow::Cow;
use std::fmt;

use avengine_animator_schema::{ClipMaskId, Vec2};

use crate::{ClipRegion, DrawItem, DrawList, Geometry, triangulate_polygon};

/// Largest number of convex pieces one source triangle may clip into.
///
/// Every piece is a disjoint subset of the source triangle, so the count is
/// bounded by the arrangement of the outline's edges inside it. A mask that
/// still exceeds this is rejected instead of silently dropping coverage.
pub const MAX_CLIPPED_PIECES: usize = 4096;

/// Smallest area, in square pixels, a clipped triangle needs to be drawn.
///
/// Slivers below this are sub-pixel and hold no coverage, so dropping them keeps
/// the triangle list finite without changing a visible edge.
pub const MIN_CLIPPED_TRIANGLE_AREA_PX: f32 = 1.0e-6;

/// One clipped vertex: presentation-pixel position and region-relative UV.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Vertex {
    position_px: [f32; 2],
    uv: [f32; 2],
}

impl Vertex {
    fn lerp(self, other: Self, t: f32) -> Self {
        let mix = |a: f32, b: f32| a + (b - a) * t;
        Self {
            position_px: [
                mix(self.position_px[0], other.position_px[0]),
                mix(self.position_px[1], other.position_px[1]),
            ],
            uv: [mix(self.uv[0], other.uv[0]), mix(self.uv[1], other.uv[1])],
        }
    }

    fn is_finite(self) -> bool {
        self.position_px[0].is_finite()
            && self.position_px[1].is_finite()
            && self.uv[0].is_finite()
            && self.uv[1].is_finite()
    }
}

/// Why a mask could not be applied to one item.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ClipError {
    /// The item names a mask the draw list does not carry.
    Missing {
        /// Mask the item references.
        clip: ClipMaskId,
    },
    /// The outline has fewer than three points, a non-finite point or no ear,
    /// so it is not a simple polygon.
    InvalidOutline {
        /// Mask whose outline is unusable.
        clip: ClipMaskId,
    },
    /// The item's own positions, UVs or indices disagree, so there is no
    /// triangle to clip.
    InconsistentGeometry {
        /// Mask that could not be applied.
        clip: ClipMaskId,
    },
    /// Clipping one item produced more than [`MAX_CLIPPED_PIECES`] pieces.
    TooComplex {
        /// Mask that produced too many pieces.
        clip: ClipMaskId,
    },
}

impl fmt::Display for ClipError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Missing { clip } => write!(
                f,
                "clip mask {clip:?} is referenced by a draw item but absent from the list"
            ),
            Self::InvalidOutline { clip } => {
                write!(f, "clip mask {clip:?} is not a finite simple polygon")
            }
            Self::InconsistentGeometry { clip } => write!(
                f,
                "clip mask {clip:?} cannot be applied to inconsistent item geometry"
            ),
            Self::TooComplex { clip } => write!(
                f,
                "clip mask {clip:?} produces more than {MAX_CLIPPED_PIECES} clipped pieces"
            ),
        }
    }
}

impl std::error::Error for ClipError {}

/// Resolve the geometry one item draws after its mask is applied.
///
/// An unclipped item borrows its own geometry, so the common path copies
/// nothing. `Ok(None)` means the mask covers no part of the item: the item keeps
/// its place in the list and draws no geometry this frame. `Err` reports a mask
/// the list does not carry or an outline that cannot be applied, so a host
/// rejects the frame instead of drawing the item unclipped.
///
/// # Errors
///
/// Returns [`ClipError`] for every reason in [`ClipRegion::clip`] and for a
/// missing mask.
pub fn clipped_geometry<'a>(
    item: &'a DrawItem,
    list: &DrawList,
) -> Result<Option<Cow<'a, Geometry>>, ClipError> {
    let Some(clip) = &item.clip else {
        return Ok(Some(Cow::Borrowed(&item.geometry)));
    };
    let region = list
        .clips
        .iter()
        .find(|region| &region.id == clip)
        .ok_or_else(|| ClipError::Missing { clip: clip.clone() })?;
    Ok(region.clip(&item.geometry)?.map(Cow::Owned))
}

impl ClipRegion {
    /// Triangulate the outline into counter-clockwise convex pieces.
    ///
    /// A concave range mask is triangulated once into simple convex pieces, so
    /// every later intersection is convex and exact. Returns `None` when the
    /// outline is not a finite simple polygon.
    #[must_use]
    pub fn convex_pieces(&self) -> Option<Vec<[[f32; 2]; 3]>> {
        if self.polygon_px.len() < 3
            || self
                .polygon_px
                .iter()
                .any(|point| !point[0].is_finite() || !point[1].is_finite())
        {
            return None;
        }
        let points = self
            .polygon_px
            .iter()
            .map(|point| Vec2::new(f64::from(point[0]), f64::from(point[1])))
            .collect::<Vec<_>>();
        let indices = triangulate_polygon(&points)?;
        let mut pieces = Vec::with_capacity(indices.len() / 3);
        for triangle in indices.chunks_exact(3) {
            let mut piece = [
                self.polygon_px[triangle[0] as usize],
                self.polygon_px[triangle[1] as usize],
                self.polygon_px[triangle[2] as usize],
            ];
            let area = signed_area(piece);
            if area < 0.0 {
                piece.swap(1, 2);
            } else if area == 0.0 {
                continue;
            }
            pieces.push(piece);
        }
        if pieces.is_empty() {
            None
        } else {
            Some(pieces)
        }
    }

    /// Clip one quad or triangle mesh against this outline.
    ///
    /// The result is a triangle list in presentation pixels whose UVs are
    /// linearly interpolated across every clipped edge, so a masked sprite keeps
    /// the texture coordinates it had. `invert` keeps the item minus the
    /// outline, which is the complement inside the item's own bounds.
    ///
    /// Returns `Ok(None)` when the outline or the complement covers nothing of
    /// the item, so the item draws no geometry.
    ///
    /// # Errors
    ///
    /// Returns [`ClipError::InvalidOutline`] for an unusable outline,
    /// [`ClipError::InconsistentGeometry`] for inconsistent item topology and
    /// [`ClipError::TooComplex`] when clipping exceeds [`MAX_CLIPPED_PIECES`].
    pub fn clip(&self, geometry: &Geometry) -> Result<Option<Geometry>, ClipError> {
        let pieces = self
            .convex_pieces()
            .ok_or_else(|| ClipError::InvalidOutline {
                clip: self.id.clone(),
            })?;
        self.clip_pieces(&pieces, geometry)
    }

    /// Clip against already triangulated pieces, as [`ClipRegion::convex_pieces`]
    /// returns them.
    ///
    /// A host that clips many items with one mask triangulates once and reuses
    /// the pieces.
    ///
    /// # Errors
    ///
    /// Returns every reason in [`ClipRegion::clip`].
    pub fn clip_pieces(
        &self,
        pieces: &[[[f32; 2]; 3]],
        geometry: &Geometry,
    ) -> Result<Option<Geometry>, ClipError> {
        let source = source_triangles(geometry).ok_or_else(|| ClipError::InconsistentGeometry {
            clip: self.id.clone(),
        })?;
        let mut triangles: Vec<[Vertex; 3]> = Vec::new();
        if self.invert {
            for triangle in &source {
                let mut parts: Vec<Vec<Vertex>> = vec![triangle.to_vec()];
                for piece in pieces {
                    let mut next: Vec<Vec<Vertex>> = Vec::new();
                    for part in &parts {
                        subtract_convex(part, piece, &mut next);
                        if next.len() > MAX_CLIPPED_PIECES {
                            return Err(ClipError::TooComplex {
                                clip: self.id.clone(),
                            });
                        }
                    }
                    parts = next;
                    if parts.is_empty() {
                        break;
                    }
                }
                for part in &parts {
                    push_fan(part, &mut triangles);
                }
            }
        } else {
            for triangle in &source {
                for piece in pieces {
                    let polygon = intersect_convex(triangle, piece);
                    push_fan(&polygon, &mut triangles);
                }
            }
        }
        Ok(build_geometry(triangles))
    }
}

/// Split one quad or mesh into triangles carrying their own position and UV.
fn source_triangles(geometry: &Geometry) -> Option<Vec<[Vertex; 3]>> {
    match geometry {
        Geometry::Quad {
            center_px,
            size_px,
            uv_rect,
        } => {
            let [half_width, half_height] = [size_px[0] * 0.5, size_px[1] * 0.5];
            let [u0, v0, u1, v1] = *uv_rect;
            // Corner order matches the sprite shader: unit corner `(0, 0)` is
            // the top-left of the pixel-space quad and owns `uv_rect.xy`.
            let corners = [
                Vertex {
                    position_px: [center_px[0] - half_width, center_px[1] - half_height],
                    uv: [u0, v0],
                },
                Vertex {
                    position_px: [center_px[0] + half_width, center_px[1] - half_height],
                    uv: [u1, v0],
                },
                Vertex {
                    position_px: [center_px[0] + half_width, center_px[1] + half_height],
                    uv: [u1, v1],
                },
                Vertex {
                    position_px: [center_px[0] - half_width, center_px[1] + half_height],
                    uv: [u0, v1],
                },
            ];
            if !corners.iter().all(|corner| corner.is_finite()) {
                return None;
            }
            Some(vec![
                [corners[0], corners[1], corners[2]],
                [corners[0], corners[2], corners[3]],
            ])
        }
        Geometry::Mesh {
            positions_px,
            uvs,
            indices,
        } => {
            if positions_px.len() != uvs.len()
                || indices.is_empty()
                || !indices.len().is_multiple_of(3)
                || indices
                    .iter()
                    .any(|index| *index as usize >= positions_px.len())
            {
                return None;
            }
            let vertex = |index: u32| Vertex {
                position_px: positions_px[index as usize],
                uv: uvs[index as usize],
            };
            Some(
                indices
                    .chunks_exact(3)
                    .map(|triangle| {
                        [
                            vertex(triangle[0]),
                            vertex(triangle[1]),
                            vertex(triangle[2]),
                        ]
                    })
                    .collect(),
            )
        }
    }
}

/// Keep the part of one convex polygon on one side of a directed edge.
///
/// `keep_positive` keeps the left side of `a -> b` (`cross >= 0`); otherwise it
/// keeps the right side. Intersections interpolate both position and UV, so a
/// clipped edge keeps its texture coordinates.
fn halfplane(polygon: &[Vertex], a: [f32; 2], b: [f32; 2], keep_positive: bool) -> Vec<Vertex> {
    if polygon.len() < 3 {
        return Vec::new();
    }
    let mut kept = Vec::with_capacity(polygon.len() + 1);
    for index in 0..polygon.len() {
        let current = polygon[index];
        let next = polygon[(index + 1) % polygon.len()];
        let sign = if keep_positive { 1.0 } else { -1.0 };
        let distance_current = sign * side(a, b, current.position_px);
        let distance_next = sign * side(a, b, next.position_px);
        if distance_current >= 0.0 {
            kept.push(current);
        }
        let crosses = (distance_current > 0.0 && distance_next < 0.0)
            || (distance_current < 0.0 && distance_next > 0.0);
        if crosses {
            let t = distance_current / (distance_current - distance_next);
            kept.push(current.lerp(next, t));
        }
    }
    if kept.len() < 3 { Vec::new() } else { kept }
}

/// Intersection of one convex subject polygon with one convex clip triangle.
fn intersect_convex(subject: &[Vertex], clip: &[[f32; 2]; 3]) -> Vec<Vertex> {
    let mut polygon = subject.to_vec();
    for index in 0..clip.len() {
        if polygon.len() < 3 {
            return Vec::new();
        }
        polygon = halfplane(&polygon, clip[index], clip[(index + 1) % clip.len()], true);
    }
    polygon
}

/// Append `subject` minus one convex clip triangle to `out`.
///
/// The subject is split by each clip edge in turn: every outside part is a
/// difference piece and the surviving inside part continues to the next edge.
/// The pieces are disjoint, convex and cover exactly `subject \ clip`.
fn subtract_convex(subject: &[Vertex], clip: &[[f32; 2]; 3], out: &mut Vec<Vec<Vertex>>) {
    let mut remaining = subject.to_vec();
    for index in 0..clip.len() {
        let a = clip[index];
        let b = clip[(index + 1) % clip.len()];
        let outside = halfplane(&remaining, a, b, false);
        if outside.len() >= 3 {
            out.push(outside);
        }
        remaining = halfplane(&remaining, a, b, true);
        if remaining.len() < 3 {
            return;
        }
    }
}

/// Triangulate one convex polygon as a fan, keeping its winding.
fn push_fan(polygon: &[Vertex], out: &mut Vec<[Vertex; 3]>) {
    if polygon.len() < 3 {
        return;
    }
    for index in 1..polygon.len() - 1 {
        out.push([polygon[0], polygon[index], polygon[index + 1]]);
    }
}

/// Collect the triangles that still cover an area into one triangle mesh.
fn build_geometry(triangles: Vec<[Vertex; 3]>) -> Option<Geometry> {
    let mut positions_px = Vec::with_capacity(triangles.len() * 3);
    let mut uvs = Vec::with_capacity(triangles.len() * 3);
    let mut indices = Vec::with_capacity(triangles.len() * 3);
    for triangle in triangles {
        if !triangle.iter().all(|vertex| vertex.is_finite()) {
            continue;
        }
        if triangle_area(triangle).abs() <= MIN_CLIPPED_TRIANGLE_AREA_PX {
            continue;
        }
        let base = positions_px.len() as u32;
        for vertex in triangle {
            positions_px.push(vertex.position_px);
            uvs.push(vertex.uv);
        }
        indices.extend_from_slice(&[base, base + 1, base + 2]);
    }
    if indices.is_empty() {
        return None;
    }
    Some(Geometry::Mesh {
        positions_px,
        uvs,
        indices,
    })
}

/// Signed area of a pixel-space triangle, positive when counter-clockwise.
fn triangle_area(triangle: [Vertex; 3]) -> f32 {
    let [a, b, c] = triangle.map(|vertex| vertex.position_px);
    ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) * 0.5
}

/// Signed area of one pixel-space outline, positive when counter-clockwise.
fn signed_area(points: [[f32; 2]; 3]) -> f32 {
    let [a, b, c] = points;
    ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) * 0.5
}

/// Twice the signed area of the triangle `a`, `b`, `point`.
fn side(a: [f32; 2], b: [f32; 2], point: [f32; 2]) -> f32 {
    (b[0] - a[0]) * (point[1] - a[1]) - (b[1] - a[1]) * (point[0] - a[0])
}
