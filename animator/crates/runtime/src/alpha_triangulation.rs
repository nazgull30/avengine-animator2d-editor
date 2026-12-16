//! Deterministic triangulation of traced alpha contours.
//!
//! The triangulator consumes an [`AlphaContourSet`] produced by
//! [`trace_alpha_contours`](crate::trace_alpha_contours). It validates the
//! rectilinear topology first, then decomposes the even-odd filled region into
//! axis-aligned vertical slabs and splits every filled band into two
//! clockwise (positive area) triangles. Concavity, separate islands,
//! holes and islands nested inside holes therefore all follow from one
//! deterministic rule, with no hashing-dependent ordering and no new
//! dependency.
//!
//! Self-touching contours, self-intersections, overlapping or partially
//! touching contours and mis-nested windings are rejected with
//! [`AlphaTriangulationError`]. A rejected contour set never returns a partial
//! mesh, so a pinched hole cannot silently be filled or ignored. See
//! `ALPHA_TRIANGULATION.md` in this crate for the exact contract.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

use crate::alpha_contours::{AlphaContour, AlphaContourSet, ContourVertex};

/// A validated, deterministic triangle mesh covering the solid area of an
/// [`AlphaContourSet`].
///
/// Vertices are unique and ordered by their first deterministic appearance
/// while slabs are emitted. Triangles index into [`Self::vertices`] and are
/// always positively wound (`Winding::Clockwise` with `+y` down), matching
/// outer alpha contours.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct AlphaTriangulation {
    vertices: Vec<ContourVertex>,
    triangles: Vec<[u32; 3]>,
}

impl AlphaTriangulation {
    /// Unique mesh vertices on the pixel-corner lattice.
    #[must_use]
    pub fn vertices(&self) -> &[ContourVertex] {
        &self.vertices
    }

    /// Triangle index triples, each wound positively in `+y` down space.
    #[must_use]
    pub fn triangles(&self) -> &[[u32; 3]] {
        &self.triangles
    }

    /// Number of triangles.
    #[must_use]
    pub fn triangle_count(&self) -> usize {
        self.triangles.len()
    }

    /// Whether the mesh has no triangles.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.triangles.is_empty()
    }

    /// The three vertices of one triangle in winding order, or `None` when the
    /// index is out of bounds.
    #[must_use]
    pub fn triangle_vertices(&self, index: usize) -> Option<[ContourVertex; 3]> {
        let triangle = *self.triangles.get(index)?;
        Some([
            self.vertices[triangle[0] as usize],
            self.vertices[triangle[1] as usize],
            self.vertices[triangle[2] as usize],
        ])
    }

    /// Signed area of every triangle summed together. Every emitted triangle
    /// is positively wound, so this equals the covered solid area in square
    /// pixels.
    #[must_use]
    pub fn signed_area(&self) -> f64 {
        self.triangles
            .iter()
            .map(|triangle| {
                let [a, b, c] = [
                    self.vertices[triangle[0] as usize],
                    self.vertices[triangle[1] as usize],
                    self.vertices[triangle[2] as usize],
                ];
                triangle_signed_area(a, b, c)
            })
            .sum()
    }

    /// Magnitude of the covered area in square pixels.
    #[must_use]
    pub fn area(&self) -> f64 {
        self.signed_area().abs()
    }
}

/// Rejection reasons for [`triangulate_alpha_contours`].
///
/// Every variant rejects the whole contour set; no partial mesh is returned.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum AlphaTriangulationError {
    /// A contour has fewer than three vertices.
    TooFewVertices { contour: usize, vertices: usize },
    /// A contour visits the same vertex more than once, including a pinched
    /// hole that touches itself at a corner.
    RepeatedVertex {
        contour: usize,
        vertex: ContourVertex,
    },
    /// An edge is neither horizontal nor vertical. Only rectilinear alpha
    /// contours are accepted.
    NonAxisAlignedEdge { contour: usize, edge: usize },
    /// Two non-adjacent edges of one contour intersect or overlap.
    SelfIntersectingEdges {
        contour: usize,
        edge_a: usize,
        edge_b: usize,
    },
    /// A contour has zero enclosed area.
    DegenerateContour { contour: usize },
    /// A counter-clockwise ring has no containing outer ring, so it cannot be a
    /// hole of anything.
    UnparentedHole { contour: usize },
    /// A contour is directly nested in another contour with the same winding.
    /// Outer rings must be enclosed only by holes and holes only by outer
    /// rings (directly, in the geometric containment tree).
    InvalidNesting { contour: usize, parent: usize },
    /// Boundaries of two distinct contours cross, overlap or meet at a
    /// T-junction. An isolated shared corner between separate islands is
    /// allowed.
    OverlappingContours { first: usize, second: usize },
    /// A vertical slab crossed an odd number of horizontal boundary edges.
    UnbalancedBoundary { x: u32, crossings: usize },
    /// Two horizontal boundary edges coincide along the top or bottom of a
    /// slab after clustering, which would make a zero-area or duplicate band.
    CoincidentBoundary { x: u32, y: u32 },
}

impl fmt::Display for AlphaTriangulationError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::TooFewVertices { contour, vertices } => {
                write!(
                    f,
                    "contour {contour} has {vertices} vertices, need at least 3"
                )
            }
            Self::RepeatedVertex { contour, vertex } => write!(
                f,
                "contour {contour} revisits vertex ({}, {})",
                vertex.x, vertex.y
            ),
            Self::NonAxisAlignedEdge { contour, edge } => write!(
                f,
                "contour {contour} edge {edge} is not horizontal or vertical"
            ),
            Self::SelfIntersectingEdges {
                contour,
                edge_a,
                edge_b,
            } => write!(f, "contour {contour} edges {edge_a} and {edge_b} intersect"),
            Self::DegenerateContour { contour } => {
                write!(f, "contour {contour} encloses zero area")
            }
            Self::UnparentedHole { contour } => write!(
                f,
                "hole contour {contour} is not enclosed by an outer contour"
            ),
            Self::InvalidNesting { contour, parent } => write!(
                f,
                "contour {contour} is nested directly inside contour {parent} with the same winding"
            ),
            Self::OverlappingContours { first, second } => write!(
                f,
                "contours {first} and {second} cross, overlap or meet at a T-junction"
            ),
            Self::UnbalancedBoundary { x, crossings } => write!(
                f,
                "vertical slab starting at x={x} has {crossings} horizontal crossings"
            ),
            Self::CoincidentBoundary { x, y } => write!(
                f,
                "coincident horizontal boundaries at x={x}, y={y} form a degenerate band"
            ),
        }
    }
}

impl std::error::Error for AlphaTriangulationError {}

/// Triangulate the solid region described by traced alpha contours.
///
/// The function validates every contour's winding and ordinary rectilinear
/// topology, checks that holes and islands are consistently nested, and
/// produces a deterministic mesh. Outer contours (`Winding::Clockwise`,
/// positive signed area) add fill; holes (`Winding::CounterClockwise`,
/// negative signed area) remove it. The result's [`AlphaTriangulation::area`]
/// equals [`AlphaContourSet::total_signed_area`] for a valid contour set.
///
/// # Errors
///
/// Returns [`AlphaTriangulationError`] for self-touching or self-intersecting
/// rings, overlapping contours, non-rectilinear edges, degenerate rings or
/// winding/nesting inconsistencies. Self-touching holes are rejected rather
/// than silently split or filled.
pub fn triangulate_alpha_contours(
    contours: &AlphaContourSet,
) -> Result<AlphaTriangulation, AlphaTriangulationError> {
    let slices = contours.contours();
    if slices.is_empty() {
        return Ok(AlphaTriangulation::default());
    }

    let mut areas = Vec::with_capacity(slices.len());
    let mut points = Vec::with_capacity(slices.len());
    for (index, contour) in slices.iter().enumerate() {
        let area2 = validate_contour(index, contour)?;
        areas.push(area2);
        let positive = area2 > 0;
        points.push(interior_point(contour, positive));
    }

    for first in 0..slices.len() {
        for second in first + 1..slices.len() {
            if contours_conflict(&slices[first], &slices[second]) {
                return Err(AlphaTriangulationError::OverlappingContours { first, second });
            }
        }
    }

    validate_nesting(slices, &areas, &points)?;

    let mut horizontal_edges = Vec::new();
    let mut xs = BTreeSet::new();
    for contour in slices {
        for vertex in contour.vertices() {
            xs.insert(vertex.x);
        }
        let vertices = contour.vertices();
        for (index, start) in vertices.iter().enumerate() {
            let end = vertices[(index + 1) % vertices.len()];
            if start.y == end.y {
                let (x0, x1) = if start.x <= end.x {
                    (start.x, end.x)
                } else {
                    (end.x, start.x)
                };
                horizontal_edges.push(HorizontalEdge { x0, x1, y: start.y });
            }
        }
    }
    horizontal_edges.sort_unstable_by_key(|edge| (edge.x0, edge.x1, edge.y));

    let xs: Vec<u32> = xs.into_iter().collect();
    let mut active: Vec<HorizontalEdge> = Vec::new();
    let mut next_edge = 0usize;
    let mut builder = MeshBuilder::default();

    for slab in xs.windows(2) {
        let x0 = slab[0];
        let x1 = slab[1];
        active.retain(|edge| edge.x1 > x0);
        while next_edge < horizontal_edges.len() && horizontal_edges[next_edge].x0 <= x0 {
            let edge = horizontal_edges[next_edge];
            if edge.x1 > x0 {
                active.push(edge);
            }
            next_edge += 1;
        }
        if active.is_empty() {
            continue;
        }

        let mut ys: Vec<u32> = active.iter().map(|edge| edge.y).collect();
        ys.sort_unstable();
        if ys.len() % 2 != 0 {
            return Err(AlphaTriangulationError::UnbalancedBoundary {
                x: x0,
                crossings: ys.len(),
            });
        }
        for pair in ys.chunks_exact(2) {
            let y0 = pair[0];
            let y1 = pair[1];
            if y0 == y1 {
                return Err(AlphaTriangulationError::CoincidentBoundary { x: x0, y: y0 });
            }
            builder.add_band(x0, x1, y0, y1);
        }
    }

    Ok(builder.finish())
}

#[derive(Clone, Copy, Debug)]
struct HorizontalEdge {
    x0: u32,
    x1: u32,
    y: u32,
}

#[derive(Default)]
struct MeshBuilder {
    vertex_indices: BTreeMap<ContourVertex, u32>,
    vertices: Vec<ContourVertex>,
    triangles: Vec<[u32; 3]>,
}

impl MeshBuilder {
    fn intern(&mut self, vertex: ContourVertex) -> u32 {
        if let Some(index) = self.vertex_indices.get(&vertex) {
            return *index;
        }
        let index = self.vertices.len() as u32;
        self.vertices.push(vertex);
        self.vertex_indices.insert(vertex, index);
        index
    }

    /// Split one positively oriented band into two positively oriented
    /// triangles along its top-left to bottom-right diagonal.
    fn add_band(&mut self, x0: u32, x1: u32, y0: u32, y1: u32) {
        debug_assert!(x0 < x1 && y0 < y1);
        let top_left = ContourVertex::new(x0, y0);
        let top_right = ContourVertex::new(x1, y0);
        let bottom_right = ContourVertex::new(x1, y1);
        let bottom_left = ContourVertex::new(x0, y1);
        let a = self.intern(top_left);
        let b = self.intern(top_right);
        let c = self.intern(bottom_right);
        let d = self.intern(bottom_left);
        self.triangles.push([a, b, c]);
        self.triangles.push([a, c, d]);
    }

    fn finish(self) -> AlphaTriangulation {
        AlphaTriangulation {
            vertices: self.vertices,
            triangles: self.triangles,
        }
    }
}

/// Validate one ring and return twice its exact signed area.
fn validate_contour(
    contour_index: usize,
    contour: &AlphaContour,
) -> Result<i128, AlphaTriangulationError> {
    let vertices = contour.vertices();
    if vertices.len() < 3 {
        return Err(AlphaTriangulationError::TooFewVertices {
            contour: contour_index,
            vertices: vertices.len(),
        });
    }

    let mut seen = BTreeSet::new();
    for vertex in vertices {
        if !seen.insert(*vertex) {
            return Err(AlphaTriangulationError::RepeatedVertex {
                contour: contour_index,
                vertex: *vertex,
            });
        }
    }

    let count = vertices.len();
    for index in 0..count {
        let start = vertices[index];
        let end = vertices[(index + 1) % count];
        let horizontal = start.y == end.y;
        let vertical = start.x == end.x;
        if horizontal == vertical {
            return Err(AlphaTriangulationError::NonAxisAlignedEdge {
                contour: contour_index,
                edge: index,
            });
        }
    }

    for first in 0..count {
        let first_start = vertices[first];
        let first_end = vertices[(first + 1) % count];
        for second in first + 1..count {
            if second == (first + 1) % count || first == (second + 1) % count {
                continue;
            }
            let second_start = vertices[second];
            let second_end = vertices[(second + 1) % count];
            if segments_conflict(first_start, first_end, second_start, second_end) {
                return Err(AlphaTriangulationError::SelfIntersectingEdges {
                    contour: contour_index,
                    edge_a: first,
                    edge_b: second,
                });
            }
        }
    }

    let area2 = shoelace_area2(vertices);
    if area2 == 0 {
        return Err(AlphaTriangulationError::DegenerateContour {
            contour: contour_index,
        });
    }
    Ok(area2)
}

/// A point strictly inside the geometric polygon, expressed in coordinates
/// scaled by four. Because every edge lies on the integer lattice, moving a
/// quarter unit inward from an edge midpoint always lands in the open cell on
/// that side of the edge.
fn interior_point(contour: &AlphaContour, positive: bool) -> (i64, i64) {
    let vertices = contour.vertices();
    let (start, end) = vertices
        .iter()
        .enumerate()
        .map(|(index, start)| (*start, vertices[(index + 1) % vertices.len()]))
        .find(|(start, end)| start.y == end.y)
        .expect("validated axis-aligned ring has a horizontal edge");
    let sx = (i64::from(end.x) - i64::from(start.x)).signum();
    let sign = if positive { 1 } else { -1 };
    // Right normal in +y down is (-dy, dx); holes use the left normal. A
    // horizontal edge has dy == 0, so the quarter-unit shift is vertical and
    // the scaled point's y coordinate never equals an integer-lattice vertex.
    let ny = sign * sx;
    (
        2 * (i64::from(start.x) + i64::from(end.x)),
        2 * (i64::from(start.y) + i64::from(end.y)) + ny,
    )
}

fn validate_nesting(
    contours: &[AlphaContour],
    areas: &[i128],
    points: &[(i64, i64)],
) -> Result<(), AlphaTriangulationError> {
    for index in 0..contours.len() {
        let (px, py) = points[index];
        let mut parent: Option<usize> = None;
        let mut parent_area = 0i128;
        for (candidate_index, candidate) in contours.iter().enumerate() {
            if candidate_index == index {
                continue;
            }
            if !point_in_polygon(px, py, candidate.vertices()) {
                continue;
            }
            let candidate_area = areas[candidate_index].abs();
            if parent.is_none() || candidate_area < parent_area {
                parent = Some(candidate_index);
                parent_area = candidate_area;
            }
        }

        let is_hole = areas[index] < 0;
        if is_hole {
            let Some(parent_index) = parent else {
                return Err(AlphaTriangulationError::UnparentedHole { contour: index });
            };
            if areas[parent_index] < 0 {
                return Err(AlphaTriangulationError::InvalidNesting {
                    contour: index,
                    parent: parent_index,
                });
            }
        } else if let Some(parent_index) = parent {
            if areas[parent_index] > 0 {
                return Err(AlphaTriangulationError::InvalidNesting {
                    contour: index,
                    parent: parent_index,
                });
            }
        }
    }
    Ok(())
}

/// Even-odd point-in-polygon test for a point scaled by four that is guaranteed
/// not to lie on any integer-lattice edge.
fn point_in_polygon(px: i64, py: i64, vertices: &[ContourVertex]) -> bool {
    let mut inside = false;
    let count = vertices.len();
    for index in 0..count {
        let start = vertices[index];
        let end = vertices[(index + 1) % count];
        if start.x != end.x {
            continue;
        }
        let y0 = i64::from(start.y) * 4;
        let y1 = i64::from(end.y) * 4;
        if (y0 > py) != (y1 > py) {
            let x = i64::from(start.x) * 4;
            if px < x {
                inside = !inside;
            }
        }
    }
    inside
}

fn contours_conflict(first: &AlphaContour, second: &AlphaContour) -> bool {
    let first_vertices = first.vertices();
    let second_vertices = second.vertices();
    for (first_index, first_start) in first_vertices.iter().enumerate() {
        let first_end = first_vertices[(first_index + 1) % first_vertices.len()];
        for (second_index, second_start) in second_vertices.iter().enumerate() {
            let second_end = second_vertices[(second_index + 1) % second_vertices.len()];
            if segments_conflict(*first_start, first_end, *second_start, second_end) {
                return true;
            }
        }
    }
    false
}

/// Whether two axis-aligned closed segments cross, overlap along a positive
/// length, or meet at a T-junction. An isolated shared corner is not a
/// conflict.
fn segments_conflict(
    first_start: ContourVertex,
    first_end: ContourVertex,
    second_start: ContourVertex,
    second_end: ContourVertex,
) -> bool {
    let first_horizontal = first_start.y == first_end.y;
    let second_horizontal = second_start.y == second_end.y;
    if first_horizontal && second_horizontal {
        if first_start.y != second_start.y {
            return false;
        }
        let (a0, a1) = ordered(first_start.x, first_end.x);
        let (b0, b1) = ordered(second_start.x, second_end.x);
        let overlap_start = a0.max(b0);
        let overlap_end = a1.min(b1);
        return overlap_start < overlap_end;
    }
    if !first_horizontal && !second_horizontal {
        if first_start.x != second_start.x {
            return false;
        }
        let (a0, a1) = ordered(first_start.y, first_end.y);
        let (b0, b1) = ordered(second_start.y, second_end.y);
        let overlap_start = a0.max(b0);
        let overlap_end = a1.min(b1);
        return overlap_start < overlap_end;
    }
    let (horizontal_start, horizontal_end, vertical_start, vertical_end) = if first_horizontal {
        (first_start, first_end, second_start, second_end)
    } else {
        (second_start, second_end, first_start, first_end)
    };
    let (hx0, hx1) = ordered(horizontal_start.x, horizontal_end.x);
    let (vy0, vy1) = ordered(vertical_start.y, vertical_end.y);
    let cross_x = vertical_start.x;
    let cross_y = horizontal_start.y;
    if cross_x < hx0 || cross_x > hx1 || cross_y < vy0 || cross_y > vy1 {
        return false;
    }
    let horizontal_endpoint = cross_x == hx0 || cross_x == hx1;
    let vertical_endpoint = cross_y == vy0 || cross_y == vy1;
    !(horizontal_endpoint && vertical_endpoint)
}

const fn ordered(a: u32, b: u32) -> (u32, u32) {
    if a <= b { (a, b) } else { (b, a) }
}

/// Twice the exact signed shoelace sum on the integer lattice.
fn shoelace_area2(vertices: &[ContourVertex]) -> i128 {
    let mut sum = 0i128;
    let count = vertices.len();
    for index in 0..count {
        let current = vertices[index];
        let next = vertices[(index + 1) % count];
        sum +=
            i128::from(current.x) * i128::from(next.y) - i128::from(next.x) * i128::from(current.y);
    }
    sum
}

fn triangle_signed_area(a: ContourVertex, b: ContourVertex, c: ContourVertex) -> f64 {
    let ab = (
        f64::from(b.x) - f64::from(a.x),
        f64::from(b.y) - f64::from(a.y),
    );
    let ac = (
        f64::from(c.x) - f64::from(a.x),
        f64::from(c.y) - f64::from(a.y),
    );
    0.5 * (ab.0 * ac.1 - ab.1 * ac.0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::AlphaMask;
    use crate::alpha_contours::{
        AlphaContour, AlphaContourSet, ContourOptions, trace_alpha_contours,
    };

    fn contour(points: &[(u32, u32)]) -> AlphaContour {
        AlphaContour::from_vertices(
            points
                .iter()
                .map(|&(x, y)| ContourVertex::new(x, y))
                .collect(),
        )
    }

    fn set(contours: &[&[(u32, u32)]]) -> AlphaContourSet {
        AlphaContourSet::from_contours(contours.iter().map(|points| contour(points)).collect())
    }

    #[test]
    fn hand_built_self_touching_ring_is_rejected() {
        let contours = set(&[&[(0, 0), (2, 0), (2, 2), (1, 2), (1, 1), (1, 2), (0, 2)]]);
        assert_eq!(
            triangulate_alpha_contours(&contours),
            Err(AlphaTriangulationError::RepeatedVertex {
                contour: 0,
                vertex: ContourVertex::new(1, 2),
            })
        );
    }

    #[test]
    fn hand_built_self_intersecting_ring_is_rejected() {
        let contours = set(&[&[
            (0, 0),
            (4, 0),
            (4, 4),
            (2, 4),
            (2, 1),
            (3, 1),
            (3, 3),
            (1, 3),
            (1, 1),
            (0, 1),
        ]]);
        assert!(matches!(
            triangulate_alpha_contours(&contours),
            Err(AlphaTriangulationError::SelfIntersectingEdges { contour: 0, .. })
        ));
    }

    #[test]
    fn hand_built_wrong_winding_topology_is_rejected() {
        let lone_hole = set(&[&[(0, 0), (0, 2), (2, 2), (2, 0)]]);
        assert_eq!(
            triangulate_alpha_contours(&lone_hole),
            Err(AlphaTriangulationError::UnparentedHole { contour: 0 })
        );
        let nested_outers = set(&[
            &[(0, 0), (4, 0), (4, 4), (0, 4)],
            &[(1, 1), (3, 1), (3, 3), (1, 3)],
        ]);
        let vertical_first = set(&[
            &[(0, 0), (6, 0), (6, 4), (0, 4)],
            &[(1, 1), (5, 1), (5, 3), (1, 3)],
        ]);
        assert_eq!(
            triangulate_alpha_contours(&nested_outers),
            Err(AlphaTriangulationError::InvalidNesting {
                contour: 1,
                parent: 0,
            })
        );
        assert_eq!(
            triangulate_alpha_contours(&vertical_first),
            Err(AlphaTriangulationError::InvalidNesting {
                contour: 1,
                parent: 0,
            })
        );
    }

    #[test]
    fn hand_built_overlapping_contours_are_rejected() {
        let contours = set(&[
            &[(0, 0), (3, 0), (3, 3), (0, 3)],
            &[(1, 1), (4, 1), (4, 4), (1, 4)],
        ]);
        assert_eq!(
            triangulate_alpha_contours(&contours),
            Err(AlphaTriangulationError::OverlappingContours {
                first: 0,
                second: 1
            })
        );
    }

    #[test]
    fn hand_built_non_axis_edge_and_degenerate_ring_are_rejected() {
        let diagonal = set(&[&[(0, 0), (2, 1), (1, 2)]]);
        assert_eq!(
            triangulate_alpha_contours(&diagonal),
            Err(AlphaTriangulationError::NonAxisAlignedEdge {
                contour: 0,
                edge: 0
            })
        );
        let collinear = set(&[&[(0, 0), (2, 0), (1, 0)]]);
        assert!(matches!(
            triangulate_alpha_contours(&collinear),
            Err(AlphaTriangulationError::NonAxisAlignedEdge { .. })
                | Err(AlphaTriangulationError::DegenerateContour { .. })
        ));
    }

    #[test]
    fn traced_pinched_hole_is_rejected_not_filled() {
        let mut coverage = vec![1.0; 16];
        coverage[5] = 0.0;
        coverage[2 * 4 + 2] = 0.0;
        let mask = AlphaMask::new(4, 4, coverage).unwrap();
        let contours =
            trace_alpha_contours(&mask, ContourOptions::default()).expect("valid threshold");
        assert_eq!(
            triangulate_alpha_contours(&contours),
            Err(AlphaTriangulationError::RepeatedVertex {
                contour: 1,
                vertex: ContourVertex::new(2, 2),
            })
        );
    }
}
