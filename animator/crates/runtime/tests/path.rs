//! Focused checks for deterministic arc-length path sampling.

use avengine_animator_runtime::{
    PathError, PathGeometry, PathSample, PathSegment, PathSpec, PATH_MAX_SEGMENTS,
    PATH_ZERO_LENGTH_EPSILON,
};
use avengine_animator_schema::Vec2;

const KAPPA: f64 = 0.552_284_749_830_793_4;

fn point(x: f64, y: f64) -> Vec2 {
    Vec2::new(x, y)
}

fn line(x: f64, y: f64) -> PathSegment {
    PathSegment::Line { to: point(x, y) }
}

fn path(start: Vec2, segments: Vec<PathSegment>, closed: bool) -> PathGeometry {
    PathGeometry::new(start, &segments, closed).expect("test path is valid")
}

fn sample(path: &PathGeometry, distance: f64) -> PathSample {
    path.sample_at_length(distance)
        .expect("test distance is finite")
}

fn close_to(actual: f64, expected: f64, tolerance: f64) {
    assert!(
        (actual - expected).abs() <= tolerance,
        "expected {expected} within {tolerance}, got {actual}"
    );
}

fn close_vec(actual: Vec2, expected: Vec2, tolerance: f64) {
    close_to(actual.x, expected.x, tolerance);
    close_to(actual.y, expected.y, tolerance);
}

fn assert_unit(tangent: Vec2) {
    close_to(
        (tangent.x * tangent.x + tangent.y * tangent.y).sqrt(),
        1.0,
        1e-12,
    );
    assert!(tangent.is_finite());
}

/// A 3-4-5 line has exactly five rig units of length.
#[test]
fn straight_line_length_and_midpoint_are_known() {
    let path = path(Vec2::ZERO, vec![line(3.0, 4.0)], false);

    assert!(!path.is_closed());
    close_to(path.length(), 5.0, 1e-15);

    let middle = sample(&path, 2.5);
    close_vec(middle.position, point(1.5, 2.0), 1e-15);
    close_vec(middle.tangent, point(0.6, 0.8), 1e-15);
    close_to(middle.distance, 2.5, 1e-15);
    close_to(middle.segment_parameter, 0.5, 1e-15);
    assert_eq!(middle.segment_index, 0);
    assert_unit(middle.tangent);
}

/// Two joined lines form a right angle; the join reports the outgoing segment.
#[test]
fn join_reports_outgoing_position_and_tangent() {
    let path = path(Vec2::ZERO, vec![line(10.0, 0.0), line(10.0, 10.0)], false);

    close_to(path.length(), 20.0, 1e-15);
    let joined = sample(&path, 10.0);
    close_vec(joined.position, point(10.0, 0.0), 1e-15);
    close_vec(joined.tangent, point(0.0, 1.0), 1e-15);
    assert_eq!(joined.segment_index, 1);
    close_to(joined.segment_parameter, 0.0, 1e-15);

    let before = sample(&path, 9.999);
    close_to(before.position.x, 9.999, 1e-12);
    close_vec(before.tangent, point(1.0, 0.0), 1e-15);
    assert_eq!(before.segment_index, 0);

    let after = sample(&path, 10.001);
    close_to(after.position.y, 0.001, 1e-12);
    close_vec(after.tangent, point(0.0, 1.0), 1e-15);
    assert_eq!(after.segment_index, 1);
}

/// An open path clamps at both ends instead of wrapping.
#[test]
fn open_path_clamps_outside_distance() {
    let path = path(Vec2::ZERO, vec![line(4.0, 0.0), line(4.0, 3.0)], false);

    let low = sample(&path, -100.0);
    close_to(low.distance, 0.0, 1e-15);
    close_vec(low.position, Vec2::ZERO, 1e-15);
    close_vec(low.tangent, point(1.0, 0.0), 1e-15);
    assert_eq!(low.segment_index, 0);
    close_to(low.segment_parameter, 0.0, 1e-15);

    let high = sample(&path, 1_000.0);
    close_to(high.distance, 7.0, 1e-15);
    close_vec(high.position, point(4.0, 3.0), 1e-15);
    close_vec(high.tangent, point(0.0, 1.0), 1e-15);
    assert_eq!(high.segment_index, 1);
    close_to(high.segment_parameter, 1.0, 1e-15);
}

/// A closed square of side two has eight rig units of length and wraps.
#[test]
fn closed_path_wraps_and_closes_implicitly() {
    let path = path(
        Vec2::ZERO,
        vec![line(2.0, 0.0), line(2.0, 2.0), line(0.0, 2.0)],
        true,
    );

    assert!(path.is_closed());
    close_to(path.length(), 8.0, 1e-15);
    assert_eq!(path.segments().len(), 4);
    assert_eq!(path.segments()[3], line(0.0, 0.0));

    let wrapped = sample(&path, 9.0);
    close_to(wrapped.distance, 1.0, 1e-15);
    close_vec(wrapped.position, point(1.0, 0.0), 1e-15);
    close_vec(wrapped.tangent, point(1.0, 0.0), 1e-15);
    assert_eq!(wrapped.segment_index, 0);

    let exact = sample(&path, 8.0);
    close_to(exact.distance, 0.0, 1e-15);
    close_vec(exact.position, Vec2::ZERO, 1e-15);

    let negative = sample(&path, -1.5);
    close_to(negative.distance, 6.5, 1e-15);
    close_vec(negative.position, point(0.0, 1.5), 1e-15);
    close_vec(negative.tangent, point(0.0, -1.0), 1e-15);
}

/// A closed path whose authored end already meets the start adds no segment.
#[test]
fn closed_path_skips_redundant_closing_line() {
    let path = path(
        Vec2::ZERO,
        vec![
            line(2.0, 0.0),
            line(2.0, 2.0),
            line(0.0, 2.0),
            line(0.0, 0.0),
        ],
        true,
    );

    assert_eq!(path.segments().len(), 4);
    close_to(path.length(), 8.0, 1e-15);
}

/// Four cubic quarters approximate a unit circle with known perimeter.
#[test]
fn cubic_quarter_circles_match_known_perimeter() {
    // Each quarter leaves along its start tangent and arrives along its end
    // tangent with the classic KAPPA control distance.
    let arc =
        |from: (f64, f64), start_tangent: (f64, f64), to: (f64, f64), end_tangent: (f64, f64)| {
            PathSegment::Cubic {
                control1: point(
                    from.0 + KAPPA * start_tangent.0,
                    from.1 + KAPPA * start_tangent.1,
                ),
                control2: point(to.0 - KAPPA * end_tangent.0, to.1 - KAPPA * end_tangent.1),
                to: point(to.0, to.1),
            }
        };

    let path = path(
        point(1.0, 0.0),
        vec![
            arc((1.0, 0.0), (0.0, 1.0), (0.0, 1.0), (-1.0, 0.0)),
            arc((0.0, 1.0), (-1.0, 0.0), (-1.0, 0.0), (0.0, -1.0)),
            arc((-1.0, 0.0), (0.0, -1.0), (0.0, -1.0), (1.0, 0.0)),
            arc((0.0, -1.0), (1.0, 0.0), (1.0, 0.0), (0.0, 1.0)),
        ],
        true,
    );

    // Known perimeter of the unit circle. The four cubic quarters approximate
    // the circle with a bounded radial error, so their length is slightly long
    // while the sampled quarter points stay close to the exact unit points.
    close_to(path.length(), 2.0 * std::f64::consts::PI, 1e-3);

    let quarter_length = path.length() / 4.0;
    let diagonal = std::f64::consts::FRAC_1_SQRT_2;
    for (index, distance) in [
        0.0,
        quarter_length,
        2.0 * quarter_length,
        3.0 * quarter_length,
    ]
    .into_iter()
    .enumerate()
    {
        let expected = match index {
            0 => point(1.0, 0.0),
            1 => point(0.0, 1.0),
            2 => point(-1.0, 0.0),
            _ => point(0.0, -1.0),
        };
        let sampled = sample(&path, distance);
        close_vec(sampled.position, expected, 1e-6);
        assert_unit(sampled.tangent);
    }

    let eighth = sample(&path, quarter_length / 2.0);
    close_vec(eighth.position, point(diagonal, diagonal), 1e-4);
    assert_unit(eighth.tangent);
}

/// Arc-length parameterization is nonuniform for unevenly spaced controls.
#[test]
fn curved_segment_uses_arc_length_not_raw_parameter() {
    let path = path(
        Vec2::ZERO,
        vec![PathSegment::Cubic {
            control1: point(0.0, 0.0),
            control2: point(8.0, 0.0),
            to: point(10.0, 0.0),
        }],
        false,
    );

    close_to(path.length(), 10.0, 1e-9);

    let middle = sample(&path, 5.0);
    // Raw t = 0.5 of this cubic sits at x = 5.0 but the arc-length midpoint is
    // biased toward the dense control region, so the two must differ.
    assert!(
        (middle.segment_parameter - 0.5).abs() > 1e-3,
        "expected nonuniform parameter, got {}",
        middle.segment_parameter
    );
    close_to(middle.position.y, 0.0, 1e-12);

    // Arc length increases strictly and every sample round-trips its distance.
    let mut previous_x = f64::NEG_INFINITY;
    for step in 0..=10 {
        let distance = 10.0 * f64::from(step) / 10.0;
        let sampled = sample(&path, distance);
        assert!(sampled.position.x > previous_x);
        previous_x = sampled.position.x;
        close_to(sampled.distance, distance, 1e-15);
    }
}

/// A symmetric cubic samples its true geometric midpoint at half length.
#[test]
fn symmetric_cubic_midpoint_is_known() {
    let path = path(
        Vec2::ZERO,
        vec![PathSegment::Cubic {
            control1: point(2.0, 4.0),
            control2: point(8.0, 4.0),
            to: point(10.0, 0.0),
        }],
        false,
    );

    let middle = sample(&path, path.length() / 2.0);
    close_to(middle.segment_parameter, 0.5, 1e-9);
    close_vec(middle.position, point(5.0, 3.0), 1e-9);
    close_vec(middle.tangent, point(1.0, 0.0), 1e-9);
    assert_unit(middle.tangent);
}

/// Normalized sampling is a fraction of total arc length.
#[test]
fn normalized_sampling_follows_total_length() {
    let path = path(Vec2::ZERO, vec![line(1.0, 0.0), line(1.0, 3.0)], false);

    let start = path.sample_at_normalized(0.0).expect("finite parameter");
    close_vec(start.position, Vec2::ZERO, 1e-15);

    let end = path.sample_at_normalized(1.0).expect("finite parameter");
    close_vec(end.position, point(1.0, 3.0), 1e-15);

    let middle = path.sample_at_normalized(0.5).expect("finite parameter");
    close_vec(middle.position, point(1.0, 1.0), 1e-15);

    let clamped = path.sample_at_normalized(4.0).expect("finite parameter");
    close_vec(clamped.position, point(1.0, 3.0), 1e-15);
}

/// Zero-length segments and fully collapsed paths are handled explicitly.
#[test]
fn zero_length_paths_and_segments_are_handled() {
    assert!(matches!(
        PathGeometry::new(Vec2::ZERO, &[], false),
        Err(PathError::ZeroLength)
    ));

    assert!(matches!(
        PathGeometry::new(Vec2::ZERO, &[line(0.0, 0.0)], true),
        Err(PathError::ZeroLength)
    ));

    let tolerance = PATH_ZERO_LENGTH_EPSILON / 4.0;
    let degenerate = line(tolerance, 0.0);
    let path = path(Vec2::ZERO, vec![degenerate, line(2.0, 0.0)], false);
    assert_eq!(path.segments().len(), 2);
    close_to(path.length(), 2.0, 1e-12);

    // The dropped segment never owns a sample, so joins stay unambiguous.
    let start = sample(&path, 0.0);
    assert_eq!(start.segment_index, 1);
    close_vec(start.position, Vec2::ZERO, 1e-12);
}

/// Non-finite points and distances are rejected with displayable errors.
#[test]
fn invalid_inputs_are_rejected() {
    assert!(matches!(
        PathGeometry::new(point(f64::NAN, 0.0), &[line(1.0, 0.0)], false),
        Err(PathError::NonFiniteStart)
    ));

    let infinite = PathSegment::Cubic {
        control1: point(f64::INFINITY, 0.0),
        control2: point(1.0, 0.0),
        to: point(2.0, 0.0),
    };
    assert_eq!(
        PathGeometry::new(Vec2::ZERO, &[infinite], false).err(),
        Some(PathError::NonFiniteSegment { segment: 0 })
    );

    let path = path(Vec2::ZERO, vec![line(1.0, 0.0)], false);
    assert_eq!(
        path.sample_at_length(f64::INFINITY),
        Err(PathError::InvalidDistance {
            distance: f64::INFINITY
        })
    );
    assert!(matches!(
        path.sample_at_normalized(f64::NAN),
        Err(PathError::InvalidParameter { parameter }) if parameter.is_nan()
    ));

    let too_many = vec![line(1.0, 0.0); PATH_MAX_SEGMENTS + 1];
    assert_eq!(
        PathGeometry::new(Vec2::ZERO, &too_many, false).err(),
        Some(PathError::TooManySegments {
            segments: PATH_MAX_SEGMENTS + 1,
            max: PATH_MAX_SEGMENTS,
        })
    );

    for error in [
        PathError::NonFiniteStart,
        PathError::NonFiniteSegment { segment: 2 },
        PathError::TooManySegments {
            segments: 7,
            max: PATH_MAX_SEGMENTS,
        },
        PathError::ZeroLength,
        PathError::TooManyKnots { segment: 1, max: 4 },
        PathError::NonFiniteLength,
        PathError::InvalidDistance { distance: 0.5 },
        PathError::InvalidParameter { parameter: 0.5 },
    ] {
        let rendered = error.to_string();
        assert!(!rendered.is_empty());
        let json = serde_json::to_string(&error).expect("error serializes");
        let parsed: PathError = serde_json::from_str(&json).expect("error parses");
        assert_eq!(parsed, error);
    }
}

/// A cusp with a vanishing derivative still yields a finite unit tangent.
#[test]
fn degenerate_tangent_falls_back_deterministically() {
    let cusp = PathSegment::Cubic {
        control1: point(1.0, 1.0),
        control2: point(-1.0, 1.0),
        to: point(0.0, 0.0),
    };
    let path = path(Vec2::ZERO, vec![cusp], false);
    let start = sample(&path, 0.0);
    // The chord from start to end is zero, so the direction comes from the
    // derivative at the first probe.
    assert_unit(start.tangent);
    close_vec(start.position, Vec2::ZERO, 1e-15);
    close_vec(
        start.tangent,
        point(
            std::f64::consts::FRAC_1_SQRT_2,
            std::f64::consts::FRAC_1_SQRT_2,
        ),
        1e-15,
    );

    // A loop whose chord and start derivative are both zero searches the curve
    // for a non-degenerate direction.
    let looped = PathGeometry::new(
        Vec2::ZERO,
        &[PathSegment::Cubic {
            control1: point(0.0, 0.0),
            control2: point(2.0, 2.0),
            to: point(0.0, 0.0),
        }],
        false,
    )
    .expect("loop is a valid path");
    let looped_start = sample(&looped, 0.0);
    assert_unit(looped_start.tangent);
    close_vec(looped_start.position, Vec2::ZERO, 1e-15);
    assert!(looped_start.tangent.y > 0.0);

    let repeated = sample(&looped, 0.0);
    assert_eq!(looped_start, repeated);

    // A path that is a single constant point cannot be resolved at all.
    assert!(matches!(
        PathGeometry::new(Vec2::ZERO, &[line(0.0, 0.0)], false),
        Err(PathError::ZeroLength)
    ));
}

/// Sampling stays finite, unit-length and deterministic across many distances.
#[test]
fn sampling_is_finite_and_deterministic() {
    let path = path(
        point(-2.0, 0.5),
        vec![
            PathSegment::Cubic {
                control1: point(0.0, 6.0),
                control2: point(6.0, -6.0),
                to: point(8.0, 1.0),
            },
            line(8.0, 4.0),
            PathSegment::Cubic {
                control1: point(4.0, 9.0),
                control2: point(-4.0, 9.0),
                to: point(-2.0, 0.5),
            },
        ],
        true,
    );

    assert!(path.length().is_finite());
    let mut distances = Vec::new();
    for step in 0..=64 {
        let distance = path.length() * f64::from(step) / 64.0;
        distances.push(distance);
    }
    for distance in distances {
        let sampled = sample(&path, distance);
        assert!(sampled.position.is_finite());
        assert_unit(sampled.tangent);
        assert!(sampled.distance.is_finite());
        close_to(sampled.distance, distance.rem_euclid(path.length()), 1e-15);
        assert!(sampled.segment_parameter >= 0.0 && sampled.segment_parameter <= 1.0);
        assert_eq!(sampled, sample(&path, distance));
        if distance == 0.0 {
            let json = serde_json::to_string(&sampled).expect("sample serializes");
            let parsed: PathSample = serde_json::from_str(&json).expect("sample parses");
            assert_eq!(parsed, sampled);
        }
    }
}

/// Specs round-trip and resolve back to the same geometry.
#[test]
fn spec_round_trips_and_resolves() {
    let spec = PathSpec::new(
        point(1.0, 2.0),
        vec![
            line(4.0, 2.0),
            PathSegment::Cubic {
                control1: point(5.0, 3.0),
                control2: point(5.0, 4.0),
                to: point(4.0, 5.0),
            },
        ],
        true,
    );
    let json = serde_json::to_string(&spec).expect("spec serializes");
    let parsed: PathSpec = serde_json::from_str(&json).expect("spec parses");
    assert_eq!(parsed, spec);

    let geometry = PathGeometry::resolve(&spec).expect("spec resolves");
    let resolved = geometry.spec();
    assert_eq!(resolved.start, spec.start);
    assert_eq!(resolved.closed, spec.closed);
    // The authored end (4, 5) differs from the start, so resolving appends one
    // implicit closing line to (1, 2).
    assert_eq!(resolved.segments.len(), spec.segments.len() + 1);
    assert_eq!(resolved.segments[0], spec.segments[0]);
    assert_eq!(
        resolved.segments.last(),
        Some(&PathSegment::Line { to: spec.start })
    );
    let parsed_geometry = PathGeometry::resolve(&parsed).expect("parsed spec resolves");
    close_to(geometry.length(), parsed_geometry.length(), 0.0);

    let legacy: PathSpec = serde_json::from_str(r#"{"start":{"x":0.0,"y":0.0},"segments":[]}"#)
        .expect("legacy spec parses without closed");
    assert!(!legacy.closed);
    assert!(matches!(
        PathGeometry::resolve(&legacy),
        Err(PathError::ZeroLength)
    ));
}
