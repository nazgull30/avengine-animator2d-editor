//! Read-only self-intersection detection for posed mesh geometry.
//!
//! The detector reuses [`evaluate_mesh_triangles`], so skinned vertices, sparse
//! clip deformation, corrective shapes and composed `deform` overrides are
//! exactly the ones the renderer sees. Every pair of evaluated triangles is
//! clipped in document space and reported only when their interiors overlap
//! with a positive area.
//!
//! Triangles that merely share a vertex or an edge — including topological
//! neighbours in a healthy mesh — have a zero-area intersection and are not
//! reported. That deliberately keeps folded neighbours detectable: two
//! adjacent triangles that fold over each other still produce a positive-area
//! evidence polygon. Callers can explicitly permit pairs of slots or canonical
//! attachments (for example, layered clothing) through
//! [`MeshSelfIntersectionOptions`].
//!
//! Findings keep evaluation order: first triangle in `evaluate_mesh_triangles`
//! order, then the second. Each evidence polygon is a counter-clockwise convex
//! polygon starting at its lexicographically smallest `(x, y)` vertex, so
//! repeated calls and swapped triangle orientations produce identical
//! highlight geometry.

use std::fmt;

use avengine_animator_schema::{AnimDocument, AttachmentId, SlotId, Vec2};
use serde::{Deserialize, Serialize};

use crate::mesh::MeshDeformOverride;
use crate::mesh_diagnostics::{evaluate_mesh_triangles, triangle_signed_area};
use crate::{MeshBindingError, Sample};

/// Absolute tolerance in rig units for clipping, deduplication and the minimum
/// positive overlap area.
pub const MESH_INTERSECTION_EPSILON: f64 = 1e-9;

/// Explicit pairs of objects that are allowed to overlap.
///
/// Pair matching is unordered: `[a, b]` permits both `(a, b)` and `(b, a)`.
/// A slot pair permits any triangles of those two slots (including the same
/// slot when both entries match) to overlap. An attachment pair does the same
/// for canonical source attachments, including linked meshes. Both lists are
/// empty by default, so every positive-area overlap is reported.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MeshSelfIntersectionOptions {
    /// Unordered slot pairs whose overlaps are permitted.
    #[serde(default)]
    pub permitted_slot_pairs: Vec<[SlotId; 2]>,
    /// Unordered canonical attachment pairs whose overlaps are permitted.
    #[serde(default)]
    pub permitted_attachment_pairs: Vec<[AttachmentId; 2]>,
}

/// Stable identity of one triangle in a self-intersection finding.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MeshIntersectingTriangle {
    pub slot: SlotId,
    /// Canonical source attachment (equal to the drawn attachment for concrete
    /// meshes, and the borrowed source for linked meshes).
    pub attachment: AttachmentId,
    /// Triangle index in the evaluated drawable's index buffer.
    pub triangle: u32,
    /// The three mesh vertex indices of this triangle.
    pub vertices: [u32; 3],
}

/// One positive-area overlap between two posed triangles.
///
/// `region` is the convex intersection polygon in document-space rig units,
/// ordered counter-clockwise and rotated to start at its lexicographically
/// smallest `(x, y)` vertex. `overlap_area_units2` is its positive area.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MeshSelfIntersection {
    pub first: MeshIntersectingTriangle,
    pub second: MeshIntersectingTriangle,
    pub region: Vec<Vec2>,
    pub overlap_area_units2: f64,
}

impl fmt::Display for MeshIntersectingTriangle {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "slot {:?} attachment {:?} triangle {}",
            self.slot, self.attachment, self.triangle
        )
    }
}

/// Find positive-area self-intersections in one posed sample.
///
/// `deform` follows [`crate::skin_mesh_slot_with_deform`]: `None` resolves the
/// sample's own clip deformation, while `Some(list)` uses already blended
/// offsets from a composed mix or crossfade sample. The document is never
/// mutated. Findings are ordered by triangle evaluation order and then by
/// second triangle index, and each region is normalized for deterministic
/// highlighting.
///
/// # Errors
///
/// Returns the underlying [`MeshBindingError`] when a visible mesh slot cannot
/// be resolved, exactly like [`evaluate_mesh_triangles`].
pub fn mesh_self_intersections(
    document: &AnimDocument,
    sample: &Sample,
    deform: Option<&[MeshDeformOverride]>,
    options: &MeshSelfIntersectionOptions,
) -> Result<Vec<MeshSelfIntersection>, MeshBindingError> {
    let triangles = evaluate_mesh_triangles(document, sample, deform)?;
    let mut findings = Vec::new();
    for first_index in 0..triangles.len() {
        for second_index in (first_index + 1)..triangles.len() {
            let first = &triangles[first_index];
            let second = &triangles[second_index];
            if is_permitted(
                &first.slot,
                &first.attachment,
                &second.slot,
                &second.attachment,
                options,
            ) {
                continue;
            }
            let Some((region, area)) = triangle_overlap_region(first.positions, second.positions)
            else {
                continue;
            };
            findings.push(MeshSelfIntersection {
                first: MeshIntersectingTriangle {
                    slot: first.slot.clone(),
                    attachment: first.attachment.clone(),
                    triangle: first.triangle,
                    vertices: first.vertices,
                },
                second: MeshIntersectingTriangle {
                    slot: second.slot.clone(),
                    attachment: second.attachment.clone(),
                    triangle: second.triangle,
                    vertices: second.vertices,
                },
                region,
                overlap_area_units2: area,
            });
        }
    }
    Ok(findings)
}

fn is_permitted(
    first_slot: &SlotId,
    first_attachment: &AttachmentId,
    second_slot: &SlotId,
    second_attachment: &AttachmentId,
    options: &MeshSelfIntersectionOptions,
) -> bool {
    options
        .permitted_slot_pairs
        .iter()
        .any(|pair| unordered_match(first_slot, second_slot, &pair[0], &pair[1]))
        || options
            .permitted_attachment_pairs
            .iter()
            .any(|pair| unordered_match(first_attachment, second_attachment, &pair[0], &pair[1]))
}

fn unordered_match<T: PartialEq>(a: &T, b: &T, x: &T, y: &T) -> bool {
    (a == x && b == y) || (a == y && b == x)
}

/// Clip two evaluated triangles and return their positive-area intersection
/// polygon with its normalized winding and area.
fn triangle_overlap_region(first: [Vec2; 3], second: [Vec2; 3]) -> Option<(Vec<Vec2>, f64)> {
    let first_area = triangle_signed_area(first[0], first[1], first[2]);
    let second_area = triangle_signed_area(second[0], second[1], second[2]);
    if !first_area.is_finite()
        || !second_area.is_finite()
        || first_area.abs() <= MESH_INTERSECTION_EPSILON
        || second_area.abs() <= MESH_INTERSECTION_EPSILON
    {
        return None;
    }
    let orientation = second_area.signum();
    let mut polygon = first.to_vec();
    for edge_index in 0..3 {
        let start = second[edge_index];
        let end = second[(edge_index + 1) % 3];
        polygon = clip_polygon(&polygon, start, end, orientation);
        if polygon.len() < 3 {
            return None;
        }
    }
    let polygon = normalize_region(polygon);
    if polygon.len() < 3 {
        return None;
    }
    let area = polygon_signed_area(&polygon).abs();
    if !area.is_finite() || area <= MESH_INTERSECTION_EPSILON {
        return None;
    }
    Some((polygon, area))
}

fn cross(left: Vec2, right: Vec2) -> f64 {
    left.x * right.y - left.y * right.x
}

fn subtract(left: Vec2, right: Vec2) -> Vec2 {
    Vec2::new(left.x - right.x, left.y - right.y)
}

fn points_close(left: Vec2, right: Vec2) -> bool {
    let dx = left.x - right.x;
    let dy = left.y - right.y;
    dx * dx + dy * dy <= MESH_INTERSECTION_EPSILON * MESH_INTERSECTION_EPSILON
}

fn inside_half_plane(point: Vec2, edge_start: Vec2, edge_end: Vec2, orientation: f64) -> bool {
    let edge = subtract(edge_end, edge_start);
    let offset = subtract(point, edge_start);
    cross(edge, offset) * orientation >= -MESH_INTERSECTION_EPSILON
}

/// Intersect segment `start..end` with the infinite line through `edge_start`
/// and `edge_end`, returning the point if the segment crosses that line.
fn segment_line_intersection(
    start: Vec2,
    end: Vec2,
    edge_start: Vec2,
    edge_end: Vec2,
) -> Option<Vec2> {
    let edge = subtract(edge_end, edge_start);
    let segment = subtract(end, start);
    let denominator = cross(edge, segment);
    if denominator.abs() <= MESH_INTERSECTION_EPSILON {
        return None;
    }
    let t = cross(edge, subtract(edge_start, start)) / denominator;
    let t = t.clamp(0.0, 1.0);
    Some(Vec2::new(start.x + segment.x * t, start.y + segment.y * t))
}

fn push_distinct(points: &mut Vec<Vec2>, point: Vec2) {
    if points.last().is_none_or(|last| !points_close(*last, point)) {
        points.push(point);
    }
}

/// Sutherland-Hodgman clip of a convex polygon by one directed half-plane.
fn clip_polygon(polygon: &[Vec2], edge_start: Vec2, edge_end: Vec2, orientation: f64) -> Vec<Vec2> {
    if polygon.is_empty() {
        return Vec::new();
    }
    let mut output = Vec::with_capacity(polygon.len() + 1);
    for index in 0..polygon.len() {
        let current = polygon[index];
        let next = polygon[(index + 1) % polygon.len()];
        let current_inside = inside_half_plane(current, edge_start, edge_end, orientation);
        let next_inside = inside_half_plane(next, edge_start, edge_end, orientation);
        if current_inside != next_inside {
            if let Some(point) = segment_line_intersection(current, next, edge_start, edge_end) {
                push_distinct(&mut output, point);
            }
        }
        if next_inside {
            push_distinct(&mut output, next);
        }
    }
    if output.len() > 1 && points_close(output[0], output[output.len() - 1]) {
        output.pop();
    }
    output
}

fn polygon_signed_area(polygon: &[Vec2]) -> f64 {
    let mut sum = 0.0f64;
    for index in 0..polygon.len() {
        let current = polygon[index];
        let next = polygon[(index + 1) % polygon.len()];
        sum += current.x * next.y - current.y * next.x;
    }
    0.5 * sum
}

/// Remove duplicate and collinear vertices, orient counter-clockwise and start
/// at the lexicographically smallest `(x, y)` vertex.
fn normalize_region(mut polygon: Vec<Vec2>) -> Vec<Vec2> {
    let mut deduplicated: Vec<Vec2> = Vec::with_capacity(polygon.len());
    for point in polygon.drain(..) {
        push_distinct(&mut deduplicated, point);
    }
    while deduplicated.len() > 1
        && points_close(deduplicated[0], deduplicated[deduplicated.len() - 1])
    {
        deduplicated.pop();
    }
    polygon = deduplicated;
    while polygon.len() > 3 {
        let mut kept = Vec::with_capacity(polygon.len());
        let mut removed = false;
        for index in 0..polygon.len() {
            let previous = polygon[(index + polygon.len() - 1) % polygon.len()];
            let current = polygon[index];
            let next = polygon[(index + 1) % polygon.len()];
            let turn = cross(subtract(current, previous), subtract(next, current));
            if turn.abs() <= MESH_INTERSECTION_EPSILON {
                removed = true;
            } else {
                kept.push(current);
            }
        }
        if !removed {
            break;
        }
        polygon = kept;
        if polygon.len() <= 2 {
            break;
        }
    }
    if polygon.len() < 3 {
        return polygon;
    }
    if polygon_signed_area(&polygon) < 0.0 {
        polygon.reverse();
    }
    let start = polygon
        .iter()
        .enumerate()
        .min_by(|(_, left), (_, right)| {
            left.x
                .total_cmp(&right.x)
                .then_with(|| left.y.total_cmp(&right.y))
        })
        .map_or(0, |(index, _)| index);
    polygon.rotate_left(start);
    polygon
}
