//! Isolated checks for deterministic polyline smoothing: turn metrics improve
//! before versus after, required waypoints and endpoints stay bit-exact, short
//! and straight paths stay unchanged, and degenerate or invalid data behaves
//! safely.

use avengine_animator_runtime::{PathSmoothingError, PathSmoothingOptions, smooth_path};
use avengine_animator_schema::Vec2;

fn point(x: f64, y: f64) -> Vec2 {
    Vec2::new(x, y)
}

fn bits(point: Vec2) -> (u64, u64) {
    (point.x.to_bits(), point.y.to_bits())
}

fn turn_metrics(points: &[Vec2]) -> (f64, f64) {
    let mut max_turn = 0.0_f64;
    let mut total_turn = 0.0_f64;
    let mut previous_direction: Option<f64> = None;
    for pair in points.windows(2) {
        let dx = pair[1].x - pair[0].x;
        let dy = pair[1].y - pair[0].y;
        if dx == 0.0 && dy == 0.0 {
            continue;
        }
        let direction = dy.atan2(dx);
        if let Some(previous) = previous_direction {
            let mut turn = direction - previous;
            while turn > std::f64::consts::PI {
                turn -= 2.0 * std::f64::consts::PI;
            }
            while turn < -std::f64::consts::PI {
                turn += 2.0 * std::f64::consts::PI;
            }
            let magnitude = turn.abs();
            total_turn += magnitude;
            max_turn = max_turn.max(magnitude);
        }
        previous_direction = Some(direction);
    }
    (max_turn, total_turn)
}

fn noisy_path(length: usize) -> Vec<Vec2> {
    (0..length)
        .map(|index| {
            let x = index as f64;
            let jitter = if index % 2 == 1 { 0.4 } else { 0.0 };
            point(x, jitter)
        })
        .collect()
}

#[test]
fn smoothing_reduces_measured_turns() {
    let path = noisy_path(21);
    let (before_max, before_total) = turn_metrics(&path);
    assert!(
        before_max > 0.5 && before_total > 5.0,
        "fixture must have corners"
    );

    let result = smooth_path(
        &path,
        &PathSmoothingOptions {
            required_waypoints: vec![5, 15],
            ..PathSmoothingOptions::default()
        },
    )
    .expect("noisy path smooths");
    let (after_max, after_total) = turn_metrics(&result.points);

    assert!(
        result.smoothed_points > 0,
        "interior vertices must be rewritten"
    );
    assert!(result.max_displacement > 0.0);
    assert!(
        after_total < before_total * 0.6,
        "measured total turn should drop: {before_total} -> {after_total}"
    );
    assert!(
        after_max < before_max * 0.75,
        "measured peak turn should drop: {before_max} -> {after_max}"
    );

    let measured_max = path
        .iter()
        .zip(&result.points)
        .map(|(before, after)| (after.x - before.x).hypot(after.y - before.y))
        .fold(0.0_f64, f64::max);
    assert!(
        (measured_max - result.max_displacement).abs() <= 1e-15,
        "reported max displacement matches measured movement"
    );
}

#[test]
fn required_waypoints_and_endpoints_stay_bit_exact() {
    let mut path = noisy_path(25);
    path[7] = point(7.125, -0.9375);
    path[18] = point(18.25, 1.375);
    let mut options = PathSmoothingOptions {
        passes: 2,
        strength: 0.75,
        required_waypoints: vec![18, 7, 7],
        ..PathSmoothingOptions::default()
    };
    let unchanged_anchors = smooth_path(&path, &options).expect("anchored path smooths");
    for index in [0, 7, 18, 24] {
        assert_eq!(
            bits(unchanged_anchors.points[index]),
            bits(path[index]),
            "anchor {index} must stay bit-exact"
        );
    }
    assert_ne!(
        bits(unchanged_anchors.points[1]),
        bits(path[1]),
        "unprotected interior point should move"
    );
    assert_ne!(
        bits(unchanged_anchors.points[8]),
        bits(path[8]),
        "span after an interior waypoint should still smooth"
    );

    options.required_waypoints = vec![0, 24];
    let endpoint_options = smooth_path(&path, &options).expect("endpoints as waypoints");
    for index in [0, 24] {
        assert_eq!(
            bits(endpoint_options.points[index]),
            bits(path[index]),
            "listed endpoint {index} stays exact"
        );
    }
}

#[test]
fn straight_and_short_paths_stay_unchanged() {
    for length in 0..=2 {
        let path = noisy_path(length);
        let result = smooth_path(&path, &PathSmoothingOptions::default())
            .expect("short path is a safe no-op");
        assert_eq!(result.smoothed_points, 0, "length {length}");
        assert_eq!(result.max_displacement, 0.0, "length {length}");
        assert_eq!(result.points, path, "length {length}");
    }

    let straight = vec![
        point(0.0, 0.0),
        point(0.25, 0.0),
        point(1.5, 0.0),
        point(4.0, 0.0),
        point(4.5, 0.0),
    ];
    let result = smooth_path(&straight, &PathSmoothingOptions::default())
        .expect("straight path smooths to itself");
    assert_eq!(result.smoothed_points, 0);
    assert_eq!(result.points, straight);

    let corner = vec![point(0.0, 0.0), point(1.0, 0.0), point(1.0, 1.0)];
    let corner_result =
        smooth_path(&corner, &PathSmoothingOptions::default()).expect("three points smooth");
    assert_eq!(corner_result.smoothed_points, 1);
    assert_eq!(corner_result.points[0], corner[0]);
    assert_eq!(corner_result.points[2], corner[2]);
    assert!(corner_result.points[1].x < 1.0 && corner_result.points[1].y < 1.0);
}

#[test]
fn degenerate_paths_remain_finite_and_deterministic() {
    let identical = vec![point(2.5, -1.25); 6];
    let unchanged = smooth_path(
        &identical,
        &PathSmoothingOptions {
            passes: 3,
            strength: 1.0,
            required_waypoints: vec![5, 3, 0, 3],
            ..PathSmoothingOptions::default()
        },
    )
    .expect("identical points stay finite");
    assert_eq!(unchanged.smoothed_points, 0);
    assert_eq!(unchanged.points, identical);

    let repeated = vec![
        point(0.0, 0.0),
        point(0.0, 0.0),
        point(1.0, 0.0),
        point(0.0, 0.0),
        point(0.0, 0.0),
    ];
    let options = PathSmoothingOptions {
        passes: 2,
        required_waypoints: vec![4, 0, 2, 2],
        ..PathSmoothingOptions::default()
    };
    let first = smooth_path(&repeated, &options).expect("repeated points stay finite");
    let second = smooth_path(&repeated, &options).expect("repeat call");
    assert_eq!(first, second, "same input and options yield identical bits");
    assert!(first.points.iter().all(|point| point.is_finite()));
    assert_eq!(bits(first.points[0]), bits(repeated[0]));
    assert_eq!(bits(first.points[2]), bits(repeated[2]));
    assert_eq!(bits(first.points[4]), bits(repeated[4]));
}

#[test]
fn invalid_options_and_points_are_rejected() {
    let path = noisy_path(5);
    assert_eq!(
        smooth_path(
            &[point(0.0, 0.0), point(f64::NAN, 1.0), point(2.0, 0.0)],
            &PathSmoothingOptions::default()
        ),
        Err(PathSmoothingError::NonFinitePoint { index: 1 })
    );
    assert_eq!(
        smooth_path(
            &[point(0.0, f64::INFINITY)],
            &PathSmoothingOptions::default()
        ),
        Err(PathSmoothingError::NonFinitePoint { index: 0 })
    );
    assert_eq!(
        smooth_path(
            &path,
            &PathSmoothingOptions {
                required_waypoints: vec![5],
                ..PathSmoothingOptions::default()
            }
        ),
        Err(PathSmoothingError::InvalidWaypoint {
            index: 5,
            point_count: 5
        })
    );
    assert_eq!(
        smooth_path(
            &[],
            &PathSmoothingOptions {
                required_waypoints: vec![0],
                ..PathSmoothingOptions::default()
            }
        ),
        Err(PathSmoothingError::InvalidWaypoint {
            index: 0,
            point_count: 0
        })
    );
    for strength in [-0.1, 1.1, f64::NAN, f64::INFINITY] {
        let error = smooth_path(
            &path,
            &PathSmoothingOptions {
                strength,
                ..PathSmoothingOptions::default()
            },
        )
        .expect_err("invalid strength is rejected");
        assert!(matches!(error, PathSmoothingError::InvalidStrength { .. }));
        if strength.is_finite() {
            assert_eq!(error, PathSmoothingError::InvalidStrength { strength });
        }
    }
    for tolerance in [-1e-3, f64::NAN, f64::INFINITY] {
        let error = smooth_path(
            &path,
            &PathSmoothingOptions {
                tolerance,
                ..PathSmoothingOptions::default()
            },
        )
        .expect_err("invalid tolerance is rejected");
        assert!(matches!(error, PathSmoothingError::InvalidTolerance { .. }));
        if tolerance.is_finite() {
            assert_eq!(error, PathSmoothingError::InvalidTolerance { tolerance });
        }
    }

    let no_passes = smooth_path(
        &path,
        &PathSmoothingOptions {
            passes: 0,
            ..PathSmoothingOptions::default()
        },
    )
    .expect("zero passes is a no-op");
    assert_eq!(no_passes.points, path);
    assert_eq!(no_passes.smoothed_points, 0);
    assert_eq!(no_passes.max_displacement, 0.0);

    let no_strength = smooth_path(
        &path,
        &PathSmoothingOptions {
            strength: 0.0,
            ..PathSmoothingOptions::default()
        },
    )
    .expect("zero strength is a no-op");
    assert_eq!(no_strength.points, path);
    assert_eq!(no_strength.smoothed_points, 0);
}
