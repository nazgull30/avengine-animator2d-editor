//! Focused checks for deterministic triangulation of traced alpha contours.

use std::collections::BTreeSet;

use avengine_animator_runtime::{
    AlphaContourSet, AlphaMask, AlphaTriangulation, AlphaTriangulationError,
    AlphaTriangulationOptions, ContourOptions, ContourVertex,
    MAX_ALPHA_TRIANGULATION_INPUT_VERTICES, MAX_ALPHA_TRIANGULATION_TRIANGLES,
    MAX_ALPHA_TRIANGULATION_VERTICES, trace_alpha_contours, triangulate_alpha_contours,
    triangulate_alpha_contours_with_options,
};

fn mask(width: u32, height: u32, coverage: Vec<f32>) -> AlphaMask {
    AlphaMask::new(width, height, coverage).expect("test mask is valid")
}

fn trace(mask: &AlphaMask) -> AlphaContourSet {
    trace_alpha_contours(mask, ContourOptions::default()).expect("default threshold is valid")
}

fn triangulate(contours: &AlphaContourSet) -> AlphaTriangulation {
    triangulate_alpha_contours(contours).expect("valid traced contours triangulate")
}

fn triangle_signed_area(vertices: [ContourVertex; 3]) -> f64 {
    let [a, b, c] = vertices;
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

fn assert_positive_mesh(mesh: &AlphaTriangulation, max_x: u32, max_y: u32) {
    assert_eq!(mesh.triangles().len(), mesh.triangle_count());
    for vertex in mesh.vertices() {
        assert!(vertex.x <= max_x, "vertex x out of bounds: {vertex:?}");
        assert!(vertex.y <= max_y, "vertex y out of bounds: {vertex:?}");
    }
    let mut summed = 0.0;
    for index in 0..mesh.triangle_count() {
        let vertices = mesh.triangle_vertices(index).expect("triangle in range");
        let area = triangle_signed_area(vertices);
        assert!(
            area > 0.0,
            "triangle {index} is not positively wound: {area}"
        );
        summed += area;
    }
    assert_eq!(summed, mesh.signed_area());
    assert_eq!(mesh.area(), mesh.signed_area().abs());
    assert!(mesh.signed_area() >= 0.0);
}

fn ordered_edge(a: ContourVertex, b: ContourVertex) -> (ContourVertex, ContourVertex) {
    if a <= b { (a, b) } else { (b, a) }
}

fn mesh_edges(mesh: &AlphaTriangulation) -> BTreeSet<(ContourVertex, ContourVertex)> {
    let mut edges = BTreeSet::new();
    for index in 0..mesh.triangle_count() {
        let [a, b, c] = mesh.triangle_vertices(index).expect("triangle in range");
        edges.insert(ordered_edge(a, b));
        edges.insert(ordered_edge(b, c));
        edges.insert(ordered_edge(c, a));
    }
    edges
}

fn strictly_on_segment(a: ContourVertex, b: ContourVertex, p: ContourVertex) -> bool {
    if p == a || p == b {
        return false;
    }
    let cross = (i64::from(b.x) - i64::from(a.x)) * (i64::from(p.y) - i64::from(a.y))
        - (i64::from(b.y) - i64::from(a.y)) * (i64::from(p.x) - i64::from(a.x));
    if cross != 0 {
        return false;
    }
    let (min_x, max_x) = if a.x <= b.x { (a.x, b.x) } else { (b.x, a.x) };
    let (min_y, max_y) = if a.y <= b.y { (a.y, b.y) } else { (b.y, a.y) };
    p.x >= min_x && p.x <= max_x && p.y >= min_y && p.y <= max_y
}

fn assert_no_t_junctions(mesh: &AlphaTriangulation) {
    let edges = mesh_edges(mesh);
    for &(a, b) in &edges {
        for &vertex in mesh.vertices() {
            assert!(
                !strictly_on_segment(a, b, vertex),
                "vertex ({}, {}) lies inside edge ({}, {})-({}, {})",
                vertex.x,
                vertex.y,
                a.x,
                a.y,
                b.x,
                b.y
            );
        }
    }
}

/// No solid coverage yields no triangles.
#[test]
fn empty_contours_triangulate_to_empty_mesh() {
    let contours = trace(&mask(4, 3, vec![0.0; 12]));
    let mesh = triangulate(&contours);
    assert!(mesh.is_empty());
    assert_eq!(mesh.triangle_count(), 0);
    assert_eq!(mesh.vertices().len(), 0);
    assert_eq!(mesh.area(), 0.0);
    assert_eq!(mesh, AlphaTriangulation::default());
}

/// A solid rectangle becomes two positively wound triangles with exact area.
#[test]
fn rectangle_is_two_positive_triangles() {
    let contours = trace(&mask(4, 3, vec![1.0; 12]));
    let mesh = triangulate(&contours);
    assert_eq!(mesh.triangle_count(), 2);
    assert_eq!(mesh.vertices().len(), 4);
    assert_eq!(mesh.area(), 12.0);
    assert_eq!(mesh.area(), contours.total_signed_area());
    assert_positive_mesh(&mesh, 4, 3);
}

/// Concave L-shaped coverage is covered without filling the missing quadrant.
#[test]
fn concave_contour_preserves_area() {
    let coverage = vec![
        1.0, 0.0, 0.0, //
        1.0, 0.0, 0.0, //
        1.0, 1.0, 1.0,
    ];
    let contours = trace(&mask(3, 3, coverage));
    assert_eq!(contours.outer_count(), 1);
    let mesh = triangulate(&contours);
    assert_eq!(mesh.area(), 5.0);
    assert_eq!(mesh.area(), contours.total_signed_area());
    assert_positive_mesh(&mesh, 3, 3);
    // The missing top-right quadrant must not be covered: no triangle centroid
    // may lie inside it.
    for index in 0..mesh.triangle_count() {
        let [a, b, c] = mesh.triangle_vertices(index).unwrap();
        let cx = (f64::from(a.x) + f64::from(b.x) + f64::from(c.x)) / 3.0;
        let cy = (f64::from(a.y) + f64::from(b.y) + f64::from(c.y)) / 3.0;
        assert!(
            !(cx > 1.0 && cy < 2.0),
            "triangle centroid filled concavity"
        );
    }
}

/// Separate diagonal islands are both triangulated in one mesh.
#[test]
fn diagonal_islands_keep_both_areas() {
    let contours = trace(&mask(2, 2, vec![1.0, 0.0, 0.0, 1.0]));
    assert_eq!(contours.outer_count(), 2);
    let mesh = triangulate(&contours);
    assert_eq!(mesh.area(), 2.0);
    assert_eq!(mesh.area(), contours.total_signed_area());
    assert_eq!(mesh.triangle_count(), 4);
    assert_eq!(mesh.vertices().len(), 7);
    assert_positive_mesh(&mesh, 2, 2);
}

/// A hole removes its exact area and every emitted triangle stays positive.
#[test]
fn hole_is_subtracted_from_mesh_area() {
    let mut coverage = vec![1.0; 25];
    coverage[2 * 5 + 2] = 0.0;
    let contours = trace(&mask(5, 5, coverage));
    assert_eq!(contours.outer_count(), 1);
    assert_eq!(contours.hole_count(), 1);
    let mesh = triangulate(&contours);
    assert_eq!(mesh.area(), 24.0);
    assert_eq!(mesh.area(), contours.total_signed_area());
    assert_positive_mesh(&mesh, 5, 5);
}

/// An island inside a hole is filled again while the surrounding hole stays
/// empty.
#[test]
fn island_inside_hole_conserves_area() {
    let mut coverage = vec![1.0; 49];
    for y in 1..6u32 {
        for x in 1..6u32 {
            coverage[(y * 7 + x) as usize] = 0.0;
        }
    }
    coverage[(3 * 7 + 3) as usize] = 1.0;
    let contours = trace(&mask(7, 7, coverage));
    assert_eq!(contours.outer_count(), 2);
    assert_eq!(contours.hole_count(), 1);
    assert_eq!(contours.total_signed_area(), 25.0);
    let mesh = triangulate(&contours);
    assert_eq!(mesh.area(), 25.0);
    assert_eq!(mesh.area(), contours.total_signed_area());
    assert_positive_mesh(&mesh, 7, 7);
}

/// Point-in-polygon hole detection is irrelevant to the even-odd fill: a ring
/// plus several non-convex notches still conserves area.
#[test]
fn winding_matches_signed_area_for_concave_hole() {
    let mut coverage = vec![1.0; 36];
    for y in 1..5u32 {
        for x in 1..5u32 {
            coverage[(y * 6 + x) as usize] = 0.0;
        }
    }
    // Re-fill one corner of the hole to make it concave.
    coverage[(1 * 6 + 1) as usize] = 1.0;
    let contours = trace(&mask(6, 6, coverage));
    let mesh = triangulate(&contours);
    assert_eq!(mesh.area(), contours.total_signed_area());
    assert_eq!(mesh.area(), 36.0 - 16.0 + 1.0);
    assert_positive_mesh(&mesh, 6, 6);
}

/// Triangulation is a pure deterministic function of the contour set.
#[test]
fn triangulation_is_deterministic() {
    let mut coverage = vec![1.0; 25];
    coverage[2 * 5 + 2] = 0.0;
    let contours = trace(&mask(5, 5, coverage));
    let first = triangulate(&contours);
    let second = triangulate(&contours);
    assert_eq!(first, second);
    assert_eq!(first.vertices(), second.vertices());
    assert_eq!(first.triangles(), second.triangles());
}

/// A pinched, self-touching hole is rejected instead of being silently split
/// or filled.
#[test]
fn self_touching_hole_is_rejected_without_filling() {
    let mut coverage = vec![1.0; 16];
    coverage[5] = 0.0;
    coverage[2 * 4 + 2] = 0.0;
    let contours = trace(&mask(4, 4, coverage));
    assert_eq!(contours.len(), 2);
    let result = triangulate_alpha_contours(&contours);
    assert_eq!(
        result,
        Err(AlphaTriangulationError::RepeatedVertex {
            contour: 1,
            vertex: ContourVertex::new(2, 2),
        })
    );
}

/// The concave L contour splits its vertical edge at (1, 1) on both sides of
/// the shared slab boundary, leaving no T-junction.
#[test]
fn concave_l_contour_shares_split_edges_without_t_junction() {
    let contours = trace(&mask(2, 2, vec![1.0, 0.0, 1.0, 1.0]));
    let mesh = triangulate(&contours);
    assert_eq!(mesh.area(), 3.0);
    assert_positive_mesh(&mesh, 2, 2);
    assert_no_t_junctions(&mesh);
    let edges = mesh_edges(&mesh);
    let p = ContourVertex::new(1, 0);
    let split = ContourVertex::new(1, 1);
    let bottom = ContourVertex::new(1, 2);
    assert!(edges.contains(&ordered_edge(p, split)));
    assert!(edges.contains(&ordered_edge(split, bottom)));
    assert!(!edges.contains(&ordered_edge(p, bottom)));
}

/// Both sides of a 5 x 5 hole share the same vertical split points and keep
/// exact area without T-junctions.
#[test]
fn five_by_five_hole_shares_split_edges_without_t_junction() {
    let mut coverage = vec![1.0; 25];
    coverage[2 * 5 + 2] = 0.0;
    let contours = trace(&mask(5, 5, coverage));
    let mesh = triangulate(&contours);
    assert_eq!(mesh.area(), 24.0);
    assert_eq!(mesh.area(), contours.total_signed_area());
    assert_positive_mesh(&mesh, 5, 5);
    assert_no_t_junctions(&mesh);
    let edges = mesh_edges(&mesh);
    for x in [2u32, 3u32] {
        let upper = ContourVertex::new(x, 2);
        let lower = ContourVertex::new(x, 3);
        assert!(edges.contains(&ordered_edge(upper, lower)));
    }
}

/// A y flip plus winding reversal keeps document-space triangles positive and
/// preserves the area; the pixel-space contract itself stays +y down.
#[test]
fn document_space_y_flip_and_winding_correction_preserve_positive_area() {
    let mut coverage = vec![1.0; 25];
    coverage[2 * 5 + 2] = 0.0;
    let contours = trace(&mask(5, 5, coverage));
    let mesh = triangulate(&contours);
    assert_positive_mesh(&mesh, 5, 5);

    let height = 5.0f64;
    let mut document_sum = 0.0f64;
    for index in 0..mesh.triangle_count() {
        let [a, b, c] = mesh.triangle_vertices(index).expect("triangle in range");
        let document = [
            [f64::from(a.x), height - f64::from(a.y)],
            [f64::from(c.x), height - f64::from(c.y)],
            [f64::from(b.x), height - f64::from(b.y)],
        ];
        let ab = (
            document[1][0] - document[0][0],
            document[1][1] - document[0][1],
        );
        let ac = (
            document[2][0] - document[0][0],
            document[2][1] - document[0][1],
        );
        let area = 0.5 * (ab.0 * ac.1 - ab.1 * ac.0);
        assert!(
            area > 0.0,
            "document-space triangle {index} is not positively wound: {area}"
        );
        document_sum += area;
    }
    assert_eq!(document_sum, mesh.area());
    assert_eq!(document_sum, contours.total_signed_area());
}

/// A 272 x 542 comb whose old slab mesh needed 73 714 vertices now fails with
/// the vertex cap instead of overflowing or allocating an oversized mesh.
#[test]
fn comb_exceeding_vertex_cap_is_rejected() {
    let width = 272u32;
    let height = 542u32;
    let mut coverage = vec![0.0f32; (width * height) as usize];
    for y in 0..height {
        if y % 2 == 0 {
            let bar = y / 2;
            let length = width - bar;
            for x in 0..length {
                coverage[(y * width + x) as usize] = 1.0;
            }
        }
        coverage[(y * width) as usize] = 1.0;
    }
    let contours = trace(&mask(width, height, coverage));
    let input_vertices: usize = contours.iter().map(|contour| contour.vertex_count()).sum();
    assert!(
        input_vertices <= MAX_ALPHA_TRIANGULATION_INPUT_VERTICES,
        "comb input unexpectedly exceeded validation bound: {input_vertices}"
    );
    assert_eq!(
        triangulate_alpha_contours(&contours),
        Err(AlphaTriangulationError::TooManyVertices {
            limit: MAX_ALPHA_TRIANGULATION_VERTICES,
        })
    );
}

/// Inputs above the practical validation bound are rejected before quadratic
/// topology checks start.
#[test]
fn input_above_validation_bound_is_rejected_before_quadratic_work() {
    let mut coverage = vec![0.0f32; 64 * 64];
    for y in 0..64u32 {
        for x in 0..64u32 {
            if (x + y) % 2 == 0 {
                coverage[(y * 64 + x) as usize] = 1.0;
            }
        }
    }
    let contours = trace(&mask(64, 64, coverage));
    let input_vertices: usize = contours.iter().map(|contour| contour.vertex_count()).sum();
    assert!(input_vertices > MAX_ALPHA_TRIANGULATION_INPUT_VERTICES);
    assert_eq!(
        triangulate_alpha_contours(&contours),
        Err(AlphaTriangulationError::TooComplex {
            vertices: input_vertices,
            limit: MAX_ALPHA_TRIANGULATION_INPUT_VERTICES,
        })
    );
}

/// A hand-checkable error shape is displayable and implements `Error`.
#[test]
fn error_is_displayable_and_std_error() {
    let error = AlphaTriangulationError::RepeatedVertex {
        contour: 1,
        vertex: ContourVertex::new(2, 2),
    };
    assert!(error.to_string().contains("contour 1"));
    let _: &dyn std::error::Error = &error;
}

fn grid_mesh(contours: &AlphaContourSet, step: u32) -> AlphaTriangulation {
    triangulate_alpha_contours_with_options(
        contours,
        AlphaTriangulationOptions::with_grid_step(step),
    )
    .expect("grid refinement of valid traced contours succeeds")
}

fn directed_edge_counts(
    mesh: &AlphaTriangulation,
) -> std::collections::BTreeMap<(ContourVertex, ContourVertex), usize> {
    let mut counts = std::collections::BTreeMap::new();
    for index in 0..mesh.triangle_count() {
        let [a, b, c] = mesh.triangle_vertices(index).expect("triangle in range");
        for (start, end) in [(a, b), (b, c), (c, a)] {
            *counts.entry((start, end)).or_insert(0) += 1;
        }
    }
    counts
}

/// Every interior edge is used exactly once in each direction and every
/// boundary edge exactly once, so no edge is split differently on either side.
fn assert_conforming_edges(mesh: &AlphaTriangulation) {
    let counts = directed_edge_counts(mesh);
    for (&(start, end), &count) in &counts {
        assert_eq!(count, 1, "directed edge ({start:?}, {end:?}) emitted twice");
        let reverse = counts.get(&(end, start)).copied().unwrap_or(0);
        assert!(
            reverse <= 1,
            "directed edge ({end:?}, {start:?}) emitted twice"
        );
    }
}

fn boundary_edges(mesh: &AlphaTriangulation) -> BTreeSet<(ContourVertex, ContourVertex)> {
    let counts = directed_edge_counts(mesh);
    let mut boundary = BTreeSet::new();
    for (&(start, end), _) in &counts {
        if !counts.contains_key(&(end, start)) {
            boundary.insert(ordered_edge(start, end));
        }
    }
    boundary
}

fn edge_length(a: ContourVertex, b: ContourVertex) -> u64 {
    u64::from(a.x.abs_diff(b.x)) + u64::from(a.y.abs_diff(b.y))
}

fn contour_perimeter(contours: &AlphaContourSet) -> u64 {
    let mut perimeter = 0;
    for contour in contours.iter() {
        let vertices = contour.vertices();
        for index in 0..vertices.len() {
            perimeter += edge_length(vertices[index], vertices[(index + 1) % vertices.len()]);
        }
    }
    perimeter
}

fn on_some_contour_edge(contours: &AlphaContourSet, a: ContourVertex, b: ContourVertex) -> bool {
    for contour in contours.iter() {
        let vertices = contour.vertices();
        for index in 0..vertices.len() {
            let start = vertices[index];
            let end = vertices[(index + 1) % vertices.len()];
            if (start == a || end == a || strictly_on_segment(start, end, a))
                && (start == b || end == b || strictly_on_segment(start, end, b))
            {
                return true;
            }
        }
    }
    false
}

/// The exact silhouette and area survive refinement: every boundary edge lies
/// on a contour edge and the boundary length matches the contour perimeter.
fn assert_exact_silhouette(contours: &AlphaContourSet, mesh: &AlphaTriangulation) {
    assert_eq!(mesh.area(), contours.total_signed_area());
    assert_positive_mesh(mesh, u32::MAX, u32::MAX);
    assert_no_t_junctions(mesh);
    assert_conforming_edges(mesh);
    let boundary = boundary_edges(mesh);
    let mut length = 0;
    for &(a, b) in &boundary {
        assert!(
            on_some_contour_edge(contours, a, b),
            "boundary edge ({a:?}, {b:?}) leaves the contour"
        );
        length += edge_length(a, b);
    }
    assert_eq!(length, contour_perimeter(contours));
}

/// Finer steps add interior vertices and triangles while the boundary-only
/// default stays exactly as before.
#[test]
fn grid_density_adds_interior_vertices_and_triangles() {
    let contours = trace(&mask(4, 3, vec![1.0; 12]));
    let boundary = triangulate(&contours);
    let coarse = grid_mesh(&contours, 3);
    let medium = grid_mesh(&contours, 2);
    let fine = grid_mesh(&contours, 1);
    assert_eq!(boundary.triangle_count(), 2);
    assert_eq!(boundary.vertices().len(), 4);
    assert_eq!(coarse.triangle_count(), 4);
    assert_eq!(coarse.vertices().len(), 6);
    assert_eq!(medium.triangle_count(), 8);
    assert_eq!(fine.triangle_count(), 24);
    assert_eq!(fine.vertices().len(), 20);
    for mesh in [&coarse, &medium, &fine] {
        assert_eq!(mesh.area(), 12.0);
        assert_eq!(mesh.area(), contours.total_signed_area());
        assert_positive_mesh(mesh, 4, 3);
    }
    assert!(medium.vertices().contains(&ContourVertex::new(2, 2)));
    assert!(fine.vertices().contains(&ContourVertex::new(1, 1)));
    for mesh in [&boundary, &coarse, &medium, &fine] {
        assert_exact_silhouette(&contours, mesh);
    }
}

/// Explicit default options produce the byte-identical boundary-only mesh.
#[test]
fn default_options_preserve_boundary_only_mesh() {
    let mut coverage = vec![1.0; 25];
    coverage[2 * 5 + 2] = 0.0;
    let contours = trace(&mask(5, 5, coverage));
    let legacy = triangulate(&contours);
    let default = triangulate_alpha_contours_with_options(&contours, Default::default())
        .expect("default options triangulate");
    let boundary_only = triangulate_alpha_contours_with_options(
        &contours,
        AlphaTriangulationOptions::boundary_only(),
    )
    .expect("boundary-only options triangulate");
    assert_eq!(default, legacy);
    assert_eq!(boundary_only, legacy);
    assert_eq!(AlphaTriangulationOptions::default().grid_step, None);
    assert_eq!(
        AlphaTriangulationOptions::with_grid_step(2).grid_step,
        Some(2)
    );
}

/// Concave holes keep their exact area, winding and shared edges when refined.
#[test]
fn grid_refinement_preserves_area_and_shared_edges() {
    let mut coverage = vec![1.0; 36];
    for y in 1..5u32 {
        for x in 1..5u32 {
            coverage[(y * 6 + x) as usize] = 0.0;
        }
    }
    coverage[6 + 1] = 1.0;
    let contours = trace(&mask(6, 6, coverage));
    let expected = contours.total_signed_area();
    assert_eq!(expected, 36.0 - 16.0 + 1.0);
    for step in [1u32, 2, 3] {
        let mesh = grid_mesh(&contours, step);
        assert_eq!(mesh.area(), expected, "step {step} changed the area");
        assert_exact_silhouette(&contours, &mesh);
        assert!(mesh.triangle_count() > 2);
    }
}

/// Refinement is a pure deterministic function of the contour set and step.
#[test]
fn grid_refinement_is_deterministic() {
    let mut coverage = vec![1.0; 49];
    for y in 1..6u32 {
        for x in 1..6u32 {
            coverage[(y * 7 + x) as usize] = 0.0;
        }
    }
    coverage[3 * 7 + 3] = 1.0;
    let contours = trace(&mask(7, 7, coverage));
    let first = grid_mesh(&contours, 2);
    let second = grid_mesh(&contours, 2);
    assert_eq!(first, second);
    assert_eq!(first.vertices(), second.vertices());
    assert_eq!(first.triangles(), second.triangles());
}

/// A zero step is rejected instead of producing an unbounded lattice.
#[test]
fn zero_grid_step_is_rejected() {
    let contours = trace(&mask(2, 2, vec![1.0; 4]));
    let error = triangulate_alpha_contours_with_options(
        &contours,
        AlphaTriangulationOptions::with_grid_step(0),
    );
    assert_eq!(error, Err(AlphaTriangulationError::InvalidGridStep));
    assert!(
        AlphaTriangulationError::InvalidGridStep
            .to_string()
            .contains("grid step")
    );
    assert!(triangulate_alpha_contours(&contours).is_ok());
}

/// Detecting an oversized lattice happens before rows or triangles allocate.
#[test]
fn grid_exceeding_triangle_cap_is_rejected_before_allocation() {
    let contours = trace(&mask(512, 512, vec![1.0; 512 * 512]));
    assert_eq!(contours.len(), 1);
    let error = triangulate_alpha_contours_with_options(
        &contours,
        AlphaTriangulationOptions::with_grid_step(1),
    );
    assert_eq!(
        error,
        Err(AlphaTriangulationError::TooManyTriangles {
            limit: MAX_ALPHA_TRIANGULATION_TRIANGLES,
        })
    );
}
