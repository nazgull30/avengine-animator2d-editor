//! Focused checks for deterministic alpha-mask contour extraction.

use avengine_animator_runtime::{
    AlphaContour, AlphaContourError, AlphaContourSet, AlphaMask, ContourOptions, ContourVertex,
    DEFAULT_ALPHA_CONTOUR_THRESHOLD, MAX_ALPHA_MASK_DIMENSION, MAX_ALPHA_MASK_PIXELS, Winding,
    trace_alpha_contours,
};

fn mask(width: u32, height: u32, coverage: Vec<f32>) -> AlphaMask {
    AlphaMask::new(width, height, coverage).expect("test mask is valid")
}

fn trace(mask: &AlphaMask, threshold: f32) -> AlphaContourSet {
    trace_alpha_contours(mask, ContourOptions { threshold }).expect("test threshold is valid")
}

fn vertices(contour: &AlphaContour) -> Vec<(u32, u32)> {
    contour
        .vertices()
        .iter()
        .map(|vertex| (vertex.x, vertex.y))
        .collect()
}

/// All coverage below the threshold.
#[test]
fn empty_mask_has_no_contours() {
    let mask = mask(4, 3, vec![0.0; 12]);
    let contours = trace(&mask, DEFAULT_ALPHA_CONTOUR_THRESHOLD);
    assert!(contours.is_empty());
    assert_eq!(contours.len(), 0);
    assert_eq!(contours.outer_count(), 0);
    assert_eq!(contours.hole_count(), 0);
    assert_eq!(contours.total_signed_area(), 0.0);
}

/// One isolated solid pixel is one clockwise unit square.
#[test]
fn single_pixel_is_one_clockwise_square() {
    let mut coverage = vec![0.0; 9];
    coverage[4] = 1.0;
    let mask = mask(3, 3, coverage);
    let contours = trace(&mask, 0.5);

    assert_eq!(contours.len(), 1);
    let contour = &contours.contours()[0];
    assert_eq!(vertices(contour), vec![(1, 1), (2, 1), (2, 2), (1, 2)]);
    assert_eq!(contour.signed_area(), 1.0);
    assert_eq!(contour.area(), 1.0);
    assert_eq!(contour.winding(), Winding::Clockwise);
    assert!(!contour.is_hole());
    assert_eq!(contours.total_signed_area(), 1.0);
}

/// A fully solid mask is a single rectangle spanning the whole padding grid.
#[test]
fn solid_rectangle_spans_the_pixel_corners() {
    let mask = mask(4, 3, vec![1.0; 12]);
    let contours = trace(&mask, 0.5);

    assert_eq!(contours.len(), 1);
    let contour = &contours.contours()[0];
    assert_eq!(vertices(contour), vec![(0, 0), (4, 0), (4, 3), (0, 3)]);
    assert_eq!(contour.signed_area(), 12.0);
    assert_eq!(contour.winding(), Winding::Clockwise);
}

/// A fully solid one-pixel mask still produces one closed square.
#[test]
fn single_pixel_mask_is_full_rectangle() {
    let mask = mask(1, 1, vec![1.0]);
    let contours = trace(&mask, 0.5);
    assert_eq!(contours.len(), 1);
    assert_eq!(
        vertices(&contours.contours()[0]),
        vec![(0, 0), (1, 0), (1, 1), (0, 1)]
    );
    assert_eq!(contours.contours()[0].signed_area(), 1.0);
}

/// A vertical stripe keeps its outer boundary on the mask border.
#[test]
fn single_column_stripe() {
    let mask = mask(1, 5, vec![1.0; 5]);
    let contours = trace(&mask, 0.5);
    assert_eq!(contours.len(), 1);
    assert_eq!(
        vertices(&contours.contours()[0]),
        vec![(0, 0), (1, 0), (1, 5), (0, 5)]
    );
    assert_eq!(contours.contours()[0].signed_area(), 5.0);
}

/// Adjacent solid pixels merge into one island.
#[test]
fn adjacent_pixels_merge() {
    let mut coverage = vec![0.0; 5];
    coverage[1] = 1.0;
    coverage[2] = 1.0;
    let mask = mask(5, 1, coverage);
    let contours = trace(&mask, 0.5);
    assert_eq!(contours.len(), 1);
    assert_eq!(
        vertices(&contours.contours()[0]),
        vec![(1, 0), (3, 0), (3, 1), (1, 1)]
    );
    assert_eq!(contours.contours()[0].signed_area(), 2.0);
}

/// A solid ring yields an outer contour and one negatively wound hole.
#[test]
fn hole_is_counter_clockwise() {
    let mut coverage = vec![1.0; 25];
    coverage[2 * 5 + 2] = 0.0;
    let mask = mask(5, 5, coverage);
    let contours = trace(&mask, 0.5);

    assert_eq!(contours.len(), 2);
    assert_eq!(contours.outer_count(), 1);
    assert_eq!(contours.hole_count(), 1);

    let outer = &contours.contours()[0];
    assert_eq!(vertices(outer), vec![(0, 0), (5, 0), (5, 5), (0, 5)]);
    assert_eq!(outer.signed_area(), 25.0);
    assert!(!outer.is_hole());

    let hole = &contours.contours()[1];
    assert_eq!(vertices(hole), vec![(2, 2), (2, 3), (3, 3), (3, 2)]);
    assert_eq!(hole.signed_area(), -1.0);
    assert_eq!(hole.area(), 1.0);
    assert_eq!(hole.winding(), Winding::CounterClockwise);
    assert!(hole.is_hole());

    assert_eq!(contours.total_signed_area(), 24.0);
}

/// Corner contact between solid pixels keeps them as separate islands.
#[test]
fn diagonal_solid_contact_is_two_islands() {
    let mut coverage = vec![0.0; 4];
    coverage[0] = 1.0;
    coverage[3] = 1.0;
    let mask = mask(2, 2, coverage);
    let contours = trace(&mask, 0.5);

    assert_eq!(contours.len(), 2);
    assert_eq!(contours.outer_count(), 2);
    assert_eq!(contours.hole_count(), 0);
    assert_eq!(
        vertices(&contours.contours()[0]),
        vec![(0, 0), (1, 0), (1, 1), (0, 1)]
    );
    assert_eq!(
        vertices(&contours.contours()[1]),
        vec![(1, 1), (2, 1), (2, 2), (1, 2)]
    );
    for contour in contours.contours() {
        assert_eq!(contour.signed_area(), 1.0);
        assert_eq!(contour.winding(), Winding::Clockwise);
    }
    assert_eq!(contours.total_signed_area(), 2.0);
}

/// A checkerboard of corner contacts is one island per solid pixel.
#[test]
fn checkerboard_is_one_island_per_pixel() {
    let mut coverage = vec![0.0; 9];
    for y in 0..3u32 {
        for x in 0..3u32 {
            if (x + y) % 2 == 0 {
                coverage[(y * 3 + x) as usize] = 1.0;
            }
        }
    }
    let mask = mask(3, 3, coverage);
    let contours = trace(&mask, 0.5);
    assert_eq!(contours.len(), 5);
    assert_eq!(contours.outer_count(), 5);
    assert_eq!(contours.hole_count(), 0);
    for contour in contours.contours() {
        assert_eq!(contour.signed_area(), 1.0);
        assert_eq!(contour.winding(), Winding::Clockwise);
    }
    assert_eq!(contours.total_signed_area(), 5.0);
}

/// Diagonal empty contact pinches one hole while the outer contour is whole.
#[test]
fn diagonal_empty_contact_pinches_one_hole() {
    let mut coverage = vec![1.0; 16];
    coverage[5] = 0.0;
    coverage[2 * 4 + 2] = 0.0;
    let mask = mask(4, 4, coverage);
    let contours = trace(&mask, 0.5);

    assert_eq!(contours.len(), 2);
    assert_eq!(contours.outer_count(), 1);
    assert_eq!(contours.hole_count(), 1);
    assert_eq!(
        vertices(&contours.contours()[0]),
        vec![(0, 0), (4, 0), (4, 4), (0, 4)]
    );
    assert_eq!(contours.contours()[0].signed_area(), 16.0);

    let hole = &contours.contours()[1];
    assert_eq!(
        vertices(hole),
        vec![
            (1, 1),
            (1, 2),
            (2, 2),
            (2, 3),
            (3, 3),
            (3, 2),
            (2, 2),
            (2, 1),
        ]
    );
    assert_eq!(hole.vertex_count(), 8);
    assert_eq!(hole.signed_area(), -2.0);
    assert!(hole.is_hole());
    // The pinch corner is visited twice in a single self-touching hole.
    assert_eq!(
        hole.vertices()
            .iter()
            .filter(|vertex| **vertex == ContourVertex::new(2, 2))
            .count(),
        2
    );
    assert_eq!(contours.total_signed_area(), 14.0);
}

/// The threshold is inclusive and selects whole pixels only.
#[test]
fn threshold_is_inclusive() {
    let mask = mask(4, 1, vec![0.2, 0.4, 0.6, 0.8]);

    let at_half = trace(&mask, 0.5);
    assert_eq!(at_half.len(), 1);
    assert_eq!(
        vertices(&at_half.contours()[0]),
        vec![(2, 0), (4, 0), (4, 1), (2, 1)]
    );
    assert_eq!(at_half.total_signed_area(), 2.0);

    let at_point_four = trace(&mask, 0.4);
    assert_eq!(at_point_four.len(), 1);
    assert_eq!(
        vertices(&at_point_four.contours()[0]),
        vec![(1, 0), (4, 0), (4, 1), (1, 1)]
    );

    let at_point_six = trace(&mask, 0.6);
    assert_eq!(at_point_six.len(), 1);
    assert_eq!(
        vertices(&at_point_six.contours()[0]),
        vec![(2, 0), (4, 0), (4, 1), (2, 1)]
    );

    // Only the 0.8 pixel remains above 0.61.
    let narrow = trace(&mask, 0.61);
    assert_eq!(narrow.len(), 1);
    assert_eq!(
        vertices(&narrow.contours()[0]),
        vec![(3, 0), (4, 0), (4, 1), (3, 1)]
    );

    // No pixel reaches the maximum coverage value.
    let above_max = trace(&mask, 1.0);
    assert!(above_max.is_empty());
}

/// A coverage value equal to the threshold counts as solid.
#[test]
fn threshold_equality_is_solid() {
    let mask = mask(2, 1, vec![0.5, 0.499]);
    let contours = trace(&mask, 0.5);
    assert_eq!(contours.len(), 1);
    assert_eq!(
        vertices(&contours.contours()[0]),
        vec![(0, 0), (1, 0), (1, 1), (0, 1)]
    );
}

/// A zero threshold treats every validated pixel as solid.
#[test]
fn zero_threshold_marks_every_pixel_solid() {
    let mask = mask(2, 2, vec![0.0; 4]);
    let contours = trace(&mask, 0.0);
    assert_eq!(contours.len(), 1);
    assert_eq!(contours.total_signed_area(), 4.0);
}

#[test]
fn solid_pixel_count_matches_threshold() {
    let mask = mask(2, 2, vec![0.0, 0.25, 0.5, 1.0]);
    assert_eq!(mask.solid_pixel_count(0.5).unwrap(), 2);
    assert_eq!(mask.solid_pixel_count(0.0).unwrap(), 4);
    assert_eq!(mask.solid_pixel_count(1.0).unwrap(), 1);
    assert!(matches!(
        mask.solid_pixel_count(f32::NAN),
        Err(AlphaContourError::NonFiniteThreshold { .. })
    ));
}

/// Tracing is a pure function of mask and options.
#[test]
fn tracing_is_deterministic() {
    let mask = mask(5, 5, vec![1.0; 25]);
    let first = trace(&mask, 0.5);
    let second = trace(&mask, 0.5);
    assert_eq!(first, second);
    assert_eq!(first.contours(), second.contours());
}

/// Every vertex sits on the bounded pixel-corner lattice and no contour
/// repeats its first vertex at the end.
#[test]
fn vertices_are_bounded_and_closed_implicitly() {
    let mut coverage = vec![1.0; 30];
    coverage[0] = 0.0;
    coverage[29] = 0.0;
    let mask = mask(6, 5, coverage);
    let contours = trace(&mask, 0.5);
    assert!(!contours.is_empty());
    for contour in contours.contours() {
        assert!(contour.vertex_count() >= 4);
        let first = *contour.vertices().first().expect("nonempty contour");
        let last = *contour.vertices().last().expect("nonempty contour");
        assert_ne!(first, last, "closing vertex must stay implicit");
        for vertex in contour.vertices() {
            assert!(vertex.x <= 6, "vertex x out of bounds: {vertex:?}");
            assert!(vertex.y <= 5, "vertex y out of bounds: {vertex:?}");
            let [x, y] = vertex.as_f64();
            assert_eq!(x, f64::from(vertex.x));
            assert_eq!(y, f64::from(vertex.y));
        }
    }
}

#[test]
fn pixel_accessor_is_bounds_checked() {
    let mask = mask(2, 2, vec![0.1, 0.2, 0.3, 0.4]);
    assert_eq!(mask.pixel(0, 0), Some(0.1));
    assert_eq!(mask.pixel(1, 1), Some(0.4));
    assert_eq!(mask.pixel(2, 0), None);
    assert_eq!(mask.pixel(0, 2), None);
    assert_eq!(mask.coverage().len(), 4);
    assert_eq!(mask.width(), 2);
    assert_eq!(mask.height(), 2);
}

#[test]
fn invalid_mask_shapes_are_rejected() {
    assert_eq!(
        AlphaMask::new(0, 4, Vec::new()),
        Err(AlphaContourError::ZeroDimension {
            width: 0,
            height: 4
        })
    );
    assert_eq!(
        AlphaMask::new(4, 0, Vec::new()),
        Err(AlphaContourError::ZeroDimension {
            width: 4,
            height: 0
        })
    );
    assert_eq!(
        AlphaMask::new(MAX_ALPHA_MASK_DIMENSION + 1, 1, Vec::new()),
        Err(AlphaContourError::DimensionTooLarge {
            width: MAX_ALPHA_MASK_DIMENSION + 1,
            height: 1
        })
    );
    assert_eq!(
        AlphaMask::new(
            MAX_ALPHA_MASK_DIMENSION,
            MAX_ALPHA_MASK_DIMENSION,
            Vec::new()
        ),
        Err(AlphaContourError::PixelCountTooLarge {
            width: MAX_ALPHA_MASK_DIMENSION,
            height: MAX_ALPHA_MASK_DIMENSION
        })
    );
    let largest_side_square =
        u64::from(MAX_ALPHA_MASK_DIMENSION) * u64::from(MAX_ALPHA_MASK_DIMENSION);
    assert!(MAX_ALPHA_MASK_PIXELS < largest_side_square);
    assert_eq!(
        AlphaMask::new(2, 2, vec![0.0; 3]),
        Err(AlphaContourError::CoverageLengthMismatch {
            expected: 4,
            actual: 3
        })
    );
    assert_eq!(
        AlphaMask::new(1, 2, vec![0.0, f32::NAN]),
        Err(AlphaContourError::NonFiniteCoverage { index: 1 })
    );
    assert_eq!(
        AlphaMask::new(1, 3, vec![0.0, -0.1, 1.0]),
        Err(AlphaContourError::CoverageOutOfRange {
            index: 1,
            value: -0.1
        })
    );
    assert_eq!(
        AlphaMask::new(1, 3, vec![0.0, 0.5, 1.1]),
        Err(AlphaContourError::CoverageOutOfRange {
            index: 2,
            value: 1.1
        })
    );
}

#[test]
fn invalid_thresholds_are_rejected() {
    assert!(matches!(
        ContourOptions::new(f32::NAN),
        Err(AlphaContourError::NonFiniteThreshold { threshold }) if threshold.is_nan()
    ));
    assert_eq!(
        ContourOptions::new(f32::INFINITY),
        Err(AlphaContourError::NonFiniteThreshold {
            threshold: f32::INFINITY
        })
    );
    assert_eq!(
        ContourOptions::new(-0.1),
        Err(AlphaContourError::ThresholdOutOfRange { threshold: -0.1 })
    );
    assert_eq!(
        ContourOptions::new(1.1),
        Err(AlphaContourError::ThresholdOutOfRange { threshold: 1.1 })
    );
    assert_eq!(
        ContourOptions::new(0.75).map(|options| options.threshold),
        Ok(0.75)
    );
    assert_eq!(
        ContourOptions::default().threshold,
        DEFAULT_ALPHA_CONTOUR_THRESHOLD
    );

    let mask = mask(2, 2, vec![1.0; 4]);
    assert_eq!(
        trace_alpha_contours(&mask, ContourOptions { threshold: 2.0 }),
        Err(AlphaContourError::ThresholdOutOfRange { threshold: 2.0 })
    );
}

/// Winding sign is a stable contract independent of vertex order helpers.
#[test]
fn winding_sign_matches_signed_area() {
    let mut coverage = vec![1.0; 9];
    coverage[4] = 0.0;
    let mask = mask(3, 3, coverage);
    let contours = trace(&mask, 0.5);
    for contour in contours.iter() {
        let expected = if contour.signed_area() < 0.0 {
            Winding::CounterClockwise
        } else {
            Winding::Clockwise
        };
        assert_eq!(contour.winding(), expected);
        assert_eq!(contour.winding().is_clockwise(), expected.is_clockwise());
        assert_eq!(contour.winding().as_str(), expected.as_str());
    }
}
