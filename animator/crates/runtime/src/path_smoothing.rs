//! Deterministic polyline smoothing that keeps required waypoints fixed.
//!
//! Each interior vertex is moved toward its closest point on the chord between
//! its immediate neighbours, blended by `strength`. Moving only the deviation
//! from that chord removes high-frequency zigzags without changing spacing
//! along an already straight path. The first and last points are always anchors;
//! every index listed in [`PathSmoothingOptions::required_waypoints`] is also an
//! anchor. Anchors split the path into independent spans, keep their authored
//! bits exactly, and are never moved by any pass.
//!
//! Paths shorter than three points, and spans with fewer than three points,
//! have no movable interior vertices and are returned unchanged. Options and
//! input points are validated before any work: non-finite points, out-of-range
//! waypoint indices, non-finite or out-of-range strength, and non-finite or
//! negative tolerance are rejected. Filtering is pure and deterministic.

use std::fmt;

use avengine_animator_schema::Vec2;
use serde::{Deserialize, Serialize};

/// Default number of smoothing passes.
pub const DEFAULT_PATH_SMOOTHING_PASSES: u32 = 1;

/// Default blend toward the neighbour-chord projection, in `0..=1`.
pub const DEFAULT_PATH_SMOOTHING_STRENGTH: f64 = 0.5;

/// Default smallest point displacement that is written, in rig units.
pub const DEFAULT_PATH_SMOOTHING_TOLERANCE: f64 = 1e-9;

/// Options for [`smooth_path`].
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PathSmoothingOptions {
    /// Number of smoothing passes. Each pass reads the previous pass's points
    /// and writes every movable interior point once. `0` returns the path
    /// unchanged.
    #[serde(default = "default_passes")]
    pub passes: u32,
    /// Blend from the current point toward its neighbour-chord projection, in
    /// `0..=1`. `1` replaces it with the projection; `0` writes nothing.
    #[serde(default = "default_strength")]
    pub strength: f64,
    /// Smallest Euclidean displacement that is written. Moves at or below this
    /// distance keep the authored point bits unchanged, so straight paths stay
    /// bit-exact despite floating-point rounding.
    #[serde(default = "default_tolerance")]
    pub tolerance: f64,
    /// Zero-based point indices that must stay bit-exact in the output and
    /// split the path into independent smoothing spans. Endpoints are always
    /// anchors even when not listed here. Duplicates are accepted; unsorted
    /// entries are handled deterministically. Every index must be in bounds.
    #[serde(default)]
    pub required_waypoints: Vec<usize>,
}

impl Default for PathSmoothingOptions {
    fn default() -> Self {
        Self {
            passes: DEFAULT_PATH_SMOOTHING_PASSES,
            strength: DEFAULT_PATH_SMOOTHING_STRENGTH,
            tolerance: DEFAULT_PATH_SMOOTHING_TOLERANCE,
            required_waypoints: Vec::new(),
        }
    }
}

const fn default_passes() -> u32 {
    DEFAULT_PATH_SMOOTHING_PASSES
}

const fn default_strength() -> f64 {
    DEFAULT_PATH_SMOOTHING_STRENGTH
}

const fn default_tolerance() -> f64 {
    DEFAULT_PATH_SMOOTHING_TOLERANCE
}

/// Result of one successful [`smooth_path`] call.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SmoothedPath {
    /// Smoothed points with anchors preserved bit-for-bit.
    pub points: Vec<Vec2>,
    /// Number of points whose final value differs bit-for-bit from the input.
    pub smoothed_points: usize,
    /// Largest Euclidean displacement of any point from its authored position.
    pub max_displacement: f64,
}

/// Rejected smoothing options or path data.
#[derive(Clone, Debug, PartialEq)]
pub enum PathSmoothingError {
    /// A point carried a non-finite coordinate.
    NonFinitePoint {
        /// Rejected point index.
        index: usize,
    },
    /// `strength` is not finite or lies outside `0..=1`.
    InvalidStrength {
        /// The rejected strength.
        strength: f64,
    },
    /// `tolerance` is not finite or is negative.
    InvalidTolerance {
        /// The rejected tolerance.
        tolerance: f64,
    },
    /// A required waypoint index is outside `0..point_count`.
    InvalidWaypoint {
        /// The rejected waypoint index.
        index: usize,
        /// Number of points in the input path.
        point_count: usize,
    },
}

impl fmt::Display for PathSmoothingError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NonFinitePoint { index } => {
                write!(f, "path point {index} must be finite")
            }
            Self::InvalidStrength { strength } => write!(
                f,
                "path smoothing strength must be finite and within 0..=1, got {strength}"
            ),
            Self::InvalidTolerance { tolerance } => write!(
                f,
                "path smoothing tolerance must be finite and non-negative, got {tolerance}"
            ),
            Self::InvalidWaypoint { index, point_count } => write!(
                f,
                "path smoothing waypoint {index} is out of range for {point_count} points"
            ),
        }
    }
}

impl std::error::Error for PathSmoothingError {}

/// Smooth a polyline while keeping endpoints and required waypoints exact.
///
/// Validation runs before any work. The input path is cloned, and anchors
/// (first point, last point and every required waypoint) are restored from the
/// authored bits even when a span is very short. Each movable point moves
/// toward the closest point on the chord between its immediate neighbours by
/// `strength`, and moves at or below `tolerance` are skipped. Repeated passes
/// read the previous pass's points, making the result deterministic.
pub fn smooth_path(
    points: &[Vec2],
    options: &PathSmoothingOptions,
) -> Result<SmoothedPath, PathSmoothingError> {
    if !options.strength.is_finite() || !(0.0..=1.0).contains(&options.strength) {
        return Err(PathSmoothingError::InvalidStrength {
            strength: options.strength,
        });
    }
    if !options.tolerance.is_finite() || options.tolerance < 0.0 {
        return Err(PathSmoothingError::InvalidTolerance {
            tolerance: options.tolerance,
        });
    }
    if let Some(index) = options
        .required_waypoints
        .iter()
        .copied()
        .find(|&index| index >= points.len())
    {
        return Err(PathSmoothingError::InvalidWaypoint {
            index,
            point_count: points.len(),
        });
    }
    if let Some(index) = points.iter().position(|point| !point.is_finite()) {
        return Err(PathSmoothingError::NonFinitePoint { index });
    }

    let original = points.to_vec();
    if options.passes == 0
        || options.strength == 0.0
        || points.len() < 3
        || count_movable_points(points.len(), options) == 0
    {
        return Ok(SmoothedPath {
            points: original,
            smoothed_points: 0,
            max_displacement: 0.0,
        });
    }

    let anchors = anchor_indices(points.len(), &options.required_waypoints);
    let mut working = original.clone();
    for _ in 0..options.passes {
        let previous = working.clone();
        for span in anchors.windows(2) {
            let start = span[0];
            let end = span[1];
            if end - start < 2 {
                continue;
            }
            for index in (start + 1)..end {
                let before = previous[index - 1];
                let current = previous[index];
                let after = previous[index + 1];
                let target = chord_projection(before, current, after);
                let delta = Vec2::new(target.x - current.x, target.y - current.y);
                if delta.x.hypot(delta.y) <= options.tolerance {
                    continue;
                }
                let candidate = Vec2::new(
                    current.x + options.strength * delta.x,
                    current.y + options.strength * delta.y,
                );
                if candidate.is_finite() {
                    working[index] = candidate;
                }
            }
        }
    }

    for &index in &anchors {
        working[index] = original[index];
    }

    let mut smoothed_points = 0;
    let mut max_displacement = 0.0_f64;
    for (before, after) in original.iter().zip(&working) {
        if point_bits(*before) != point_bits(*after) {
            smoothed_points += 1;
        }
        let distance = (after.x - before.x).hypot(after.y - before.y);
        max_displacement = max_displacement.max(distance);
    }

    Ok(SmoothedPath {
        points: working,
        smoothed_points,
        max_displacement,
    })
}

fn count_movable_points(point_count: usize, options: &PathSmoothingOptions) -> usize {
    let anchors = anchor_indices(point_count, &options.required_waypoints);
    anchors
        .windows(2)
        .map(|span| span[1].saturating_sub(span[0] + 1))
        .sum()
}

fn anchor_indices(point_count: usize, required_waypoints: &[usize]) -> Vec<usize> {
    let mut anchors = Vec::with_capacity(required_waypoints.len() + 2);
    anchors.push(0);
    anchors.extend(
        required_waypoints
            .iter()
            .copied()
            .filter(|&index| index < point_count),
    );
    if point_count > 1 {
        anchors.push(point_count - 1);
    }
    anchors.sort_unstable();
    anchors.dedup();
    anchors
}

/// Closest point to `current` on the chord from `before` to `after`.
fn chord_projection(before: Vec2, current: Vec2, after: Vec2) -> Vec2 {
    let chord = Vec2::new(after.x - before.x, after.y - before.y);
    let length_squared = chord.x * chord.x + chord.y * chord.y;
    if length_squared <= 0.0 || !length_squared.is_finite() {
        return before;
    }
    let offset = Vec2::new(current.x - before.x, current.y - before.y);
    let parameter = ((offset.x * chord.x + offset.y * chord.y) / length_squared).clamp(0.0, 1.0);
    Vec2::new(
        before.x + chord.x * parameter,
        before.y + chord.y * parameter,
    )
}

fn point_bits(point: Vec2) -> (u64, u64) {
    (point.x.to_bits(), point.y.to_bits())
}
