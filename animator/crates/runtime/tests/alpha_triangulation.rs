//! Focused checks for deterministic triangulation of traced alpha contours.

use avengine_animator_runtime::{
    AlphaContourSet, AlphaMask, AlphaTriangulation, AlphaTriangulationError, ContourOptions,
    ContourVertex, trace_alpha_contours, triangulate_alpha_contours,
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
