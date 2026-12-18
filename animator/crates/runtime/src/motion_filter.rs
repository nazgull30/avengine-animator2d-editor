//! Deterministic keyframe smoothing that suppresses jitter without moving
//! anchors.
//!
//! The filter rewrites only the values of unprotected interior transform keys.
//! Key times and interpolation modes are copied unchanged, endpoints are always
//! treated as anchors, and any caller-supplied anchor time pins every key at
//! that exact time across all tracks and channels. A local quadratic
//! least-squares fit over a five-key window predicts each interior value, so
//! straight and quadratic motion is preserved while alternating high-frequency
//! noise is damped. Changes smaller than `tolerance` are never written, which
//! keeps already clean motion bit-for-bit identical.
//!
//! Anchors split a channel into independent segments. Segments with fewer than
//! five keys are left untouched, so short clips and short anchored spans are
//! safe no-ops. Filtering is pure: the input clip is cloned, options are
//! validated before any work, and the same input always produces byte-equal
//! output.

use std::fmt;

use avengine_animator_schema::{Clip, NodeTransformTrack, ScalarKey, Vec2, Vec2Key};
use serde::{Deserialize, Serialize};

/// Keys required in one anchored segment before interior keys are filtered.
pub const MIN_MOTION_FILTER_SEGMENT_KEYS: usize = 5;

/// Half-width of the local quadratic window, in key intervals.
const MOTION_FILTER_WINDOW_RADIUS: usize = 2;

/// Full width of the local quadratic window, in keys.
const MOTION_FILTER_WINDOW_KEYS: usize = MOTION_FILTER_WINDOW_RADIUS * 2 + 1;

/// Default number of filter passes.
pub const DEFAULT_MOTION_FILTER_PASSES: u32 = 1;

/// Default blend between the authored value and the local fit, in `0..=1`.
pub const DEFAULT_MOTION_FILTER_STRENGTH: f64 = 1.0;

/// Default smallest per-component change that is written back.
pub const DEFAULT_MOTION_FILTER_TOLERANCE: f64 = 1e-9;

/// Options for [`filter_clip_motion`].
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MotionFilterOptions {
    /// Number of smoothing passes over the authored clip. Each pass reads the
    /// previous pass's values and writes every unprotected interior key once.
    /// `0` validates options and returns the clip unchanged.
    #[serde(default = "default_passes")]
    pub passes: u32,
    /// Blend from the current value toward the local quadratic prediction, in
    /// `0..=1`. `1` replaces it with the prediction; `0` writes nothing.
    #[serde(default = "default_strength")]
    pub strength: f64,
    /// Smallest absolute per-component change that is written. Changes at or
    /// below this value leave the authored value bit-for-bit untouched, so
    /// clean linear motion stays exact.
    #[serde(default = "default_tolerance")]
    pub tolerance: f64,
    /// Exact key times treated as anchors in every transform track and channel.
    /// A key at an anchor time keeps its value, interpolation and time bits
    /// untouched and splits its channel into independent filter segments.
    /// Endpoints are always anchors even when not listed here.
    #[serde(default)]
    pub anchor_times: Vec<f64>,
}

impl Default for MotionFilterOptions {
    fn default() -> Self {
        Self {
            passes: DEFAULT_MOTION_FILTER_PASSES,
            strength: DEFAULT_MOTION_FILTER_STRENGTH,
            tolerance: DEFAULT_MOTION_FILTER_TOLERANCE,
            anchor_times: Vec::new(),
        }
    }
}

const fn default_passes() -> u32 {
    DEFAULT_MOTION_FILTER_PASSES
}

const fn default_strength() -> f64 {
    DEFAULT_MOTION_FILTER_STRENGTH
}

const fn default_tolerance() -> f64 {
    DEFAULT_MOTION_FILTER_TOLERANCE
}

/// Result of one successful [`filter_clip_motion`] call.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FilteredMotion {
    /// Filtered clip with every key time, interpolation and anchor preserved.
    pub clip: Clip,
    /// Number of transform keys whose value changed by more than `tolerance`.
    pub filtered_keys: usize,
}

/// Rejected filter options.
#[derive(Clone, Debug, PartialEq)]
pub enum MotionFilterError {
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
    /// An anchor time is not finite.
    InvalidAnchorTime {
        /// The rejected anchor time.
        time_s: f64,
    },
}

impl fmt::Display for MotionFilterError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidStrength { strength } => write!(
                f,
                "motion filter strength must be finite and within 0..=1, got {strength}"
            ),
            Self::InvalidTolerance { tolerance } => write!(
                f,
                "motion filter tolerance must be finite and non-negative, got {tolerance}"
            ),
            Self::InvalidAnchorTime { time_s } => {
                write!(f, "motion filter anchor time must be finite, got {time_s}")
            }
        }
    }
}

impl std::error::Error for MotionFilterError {}

/// Filter high-frequency jitter out of a clip's transform keys.
///
/// Only `translation`, `rotation` and `scale` key values are rewritten. Key
/// times, interpolation modes, discrete tracks, events, attachments and clips'
/// non-transform fields are copied unchanged. Endpoints and every key whose
/// time equals an `anchor_times` entry are never written. Each anchored segment
/// with at least [`MIN_MOTION_FILTER_SEGMENT_KEYS`] keys smooths its interior
/// keys with a local quadratic least-squares fit over the nearest five keys;
/// segments must be at least that long, so short clips are returned unchanged.
///
/// For each component, the candidate value is
/// `current + strength * (fit - current)` and is written only when
/// `|fit - current| > tolerance`; values below that threshold keep their exact
/// authored bits. The operation is deterministic and never reorders keys.
pub fn filter_clip_motion(
    clip: &Clip,
    options: &MotionFilterOptions,
) -> Result<FilteredMotion, MotionFilterError> {
    if !options.strength.is_finite() || !(0.0..=1.0).contains(&options.strength) {
        return Err(MotionFilterError::InvalidStrength {
            strength: options.strength,
        });
    }
    if !options.tolerance.is_finite() || options.tolerance < 0.0 {
        return Err(MotionFilterError::InvalidTolerance {
            tolerance: options.tolerance,
        });
    }
    if let Some(time_s) = options.anchor_times.iter().find(|time| !time.is_finite()) {
        return Err(MotionFilterError::InvalidAnchorTime { time_s: *time_s });
    }

    let mut filtered = clip.clone();
    for track in &mut filtered.transform_tracks {
        filter_track(track, options);
    }

    let filtered_keys = count_changed_keys(clip, &filtered);
    Ok(FilteredMotion {
        clip: filtered,
        filtered_keys,
    })
}

fn filter_track(track: &mut NodeTransformTrack, options: &MotionFilterOptions) {
    filter_vec2_keys(&mut track.translation, options);
    filter_scalar_keys(&mut track.rotation, options);
    filter_vec2_keys(&mut track.scale, options);
}

fn filter_scalar_keys(keys: &mut [ScalarKey], options: &MotionFilterOptions) {
    if options.passes == 0 || options.strength == 0.0 || keys.len() < MIN_MOTION_FILTER_SEGMENT_KEYS
    {
        return;
    }
    let times: Vec<f64> = keys.iter().map(|key| key.time_s).collect();
    let anchors = anchor_indices(&times, &options.anchor_times);
    let original: Vec<ScalarKey> = keys.to_vec();
    let mut working = original.clone();
    for _ in 0..options.passes {
        let previous = working.clone();
        for segment in anchors.windows(2) {
            let start = segment[0];
            let end = segment[1];
            if end + 1 - start < MIN_MOTION_FILTER_SEGMENT_KEYS {
                continue;
            }
            for index in (start + 1)..end {
                if let Some(fit) = scalar_fit(&times, &previous, index, start, end) {
                    let current = previous[index].value;
                    let delta = fit - current;
                    if delta.abs() > options.tolerance {
                        let candidate = current + options.strength * delta;
                        if candidate.is_finite() {
                            working[index].value = candidate;
                        }
                    }
                }
            }
        }
    }
    for (target, source) in keys.iter_mut().zip(working) {
        *target = source;
    }
    // Anchor keys are restored from the untouched source bits even if a future
    // change to the pass loop ever touched them accidentally.
    for (index, anchor) in original.iter().enumerate() {
        if is_anchor_time(anchor.time_s, &options.anchor_times)
            || index == 0
            || index + 1 == original.len()
        {
            keys[index] = *anchor;
        }
    }
}

fn filter_vec2_keys(keys: &mut [Vec2Key], options: &MotionFilterOptions) {
    if options.passes == 0 || options.strength == 0.0 || keys.len() < MIN_MOTION_FILTER_SEGMENT_KEYS
    {
        return;
    }
    let times: Vec<f64> = keys.iter().map(|key| key.time_s).collect();
    let anchors = anchor_indices(&times, &options.anchor_times);
    let original: Vec<Vec2Key> = keys.to_vec();
    let mut working = original.clone();
    for _ in 0..options.passes {
        let previous = working.clone();
        for segment in anchors.windows(2) {
            let start = segment[0];
            let end = segment[1];
            if end + 1 - start < MIN_MOTION_FILTER_SEGMENT_KEYS {
                continue;
            }
            for index in (start + 1)..end {
                let Some((fit_x, fit_y)) = vec2_fit(&times, &previous, index, start, end) else {
                    continue;
                };
                let current = previous[index].value;
                let delta_x = fit_x - current.x;
                let delta_y = fit_y - current.y;
                let update_x = delta_x.abs() > options.tolerance;
                let update_y = delta_y.abs() > options.tolerance;
                if !update_x && !update_y {
                    continue;
                }
                let candidate = Vec2::new(
                    if update_x {
                        current.x + options.strength * delta_x
                    } else {
                        current.x
                    },
                    if update_y {
                        current.y + options.strength * delta_y
                    } else {
                        current.y
                    },
                );
                if candidate.x.is_finite() && candidate.y.is_finite() {
                    working[index].value = candidate;
                }
            }
        }
    }
    for (target, source) in keys.iter_mut().zip(working) {
        *target = source;
    }
    for (index, anchor) in original.iter().enumerate() {
        if is_anchor_time(anchor.time_s, &options.anchor_times)
            || index == 0
            || index + 1 == original.len()
        {
            keys[index] = *anchor;
        }
    }
}

fn anchor_indices(times: &[f64], anchor_times: &[f64]) -> Vec<usize> {
    let mut anchors = Vec::new();
    for (index, &time_s) in times.iter().enumerate() {
        if index == 0 || index + 1 == times.len() || is_anchor_time(time_s, anchor_times) {
            anchors.push(index);
        }
    }
    anchors
}

fn is_anchor_time(time_s: f64, anchor_times: &[f64]) -> bool {
    anchor_times.iter().any(|anchor| *anchor == time_s)
}

fn scalar_fit(
    times: &[f64],
    keys: &[ScalarKey],
    index: usize,
    start: usize,
    end: usize,
) -> Option<f64> {
    let (window_start, window_end) = window_bounds(index, start, end);
    let values: Vec<f64> = keys[window_start..=window_end]
        .iter()
        .map(|key| key.value)
        .collect();
    quadratic_center_fit(&times[window_start..=window_end], &values, times[index])
}

fn vec2_fit(
    times: &[f64],
    keys: &[Vec2Key],
    index: usize,
    start: usize,
    end: usize,
) -> Option<(f64, f64)> {
    let (window_start, window_end) = window_bounds(index, start, end);
    let window_times = &times[window_start..=window_end];
    let x: Vec<f64> = keys[window_start..=window_end]
        .iter()
        .map(|key| key.value.x)
        .collect();
    let y: Vec<f64> = keys[window_start..=window_end]
        .iter()
        .map(|key| key.value.y)
        .collect();
    let fit_x = quadratic_center_fit(window_times, &x, times[index])?;
    let fit_y = quadratic_center_fit(window_times, &y, times[index])?;
    Some((fit_x, fit_y))
}

/// Five consecutive keys inside `start..=end` containing `index`, shifted inward
/// when the key lies within one window radius of an anchored endpoint.
fn window_bounds(index: usize, start: usize, end: usize) -> (usize, usize) {
    let mut window_start = index.saturating_sub(MOTION_FILTER_WINDOW_RADIUS).max(start);
    if window_start + MOTION_FILTER_WINDOW_KEYS - 1 > end {
        window_start = end - (MOTION_FILTER_WINDOW_KEYS - 1);
    }
    (window_start, window_start + MOTION_FILTER_WINDOW_KEYS - 1)
}

/// Predict the value at `at_time` from a quadratic least-squares fit over a
/// five-key window. Returns `None` for a singular or non-finite system.
fn quadratic_center_fit(times: &[f64], values: &[f64], at_time: f64) -> Option<f64> {
    if times.len() != values.len() || times.len() < 3 {
        return None;
    }
    let scale = times
        .iter()
        .map(|time| (time - at_time).abs())
        .fold(0.0_f64, f64::max);
    if !scale.is_finite() || scale == 0.0 {
        return None;
    }
    let mut matrix = [[0.0_f64; 3]; 3];
    let mut rhs = [0.0_f64; 3];
    for (&time, &value) in times.iter().zip(values) {
        let x = (time - at_time) / scale;
        let x2 = x * x;
        let basis = [1.0, x, x2];
        for row in 0..3 {
            for column in 0..3 {
                matrix[row][column] += basis[row] * basis[column];
            }
            rhs[row] += basis[row] * value;
        }
    }
    let solution = solve_three_by_three(matrix, rhs)?;
    let prediction = solution[0];
    prediction.is_finite().then_some(prediction)
}

fn solve_three_by_three(mut matrix: [[f64; 3]; 3], mut rhs: [f64; 3]) -> Option<[f64; 3]> {
    for column in 0..3 {
        let mut pivot_row = column;
        let mut pivot_value = matrix[column][column].abs();
        for (row, values) in matrix.iter().enumerate().skip(column + 1) {
            let magnitude = values[column].abs();
            if magnitude > pivot_value {
                pivot_value = magnitude;
                pivot_row = row;
            }
        }
        if pivot_value <= 1e-12 || !pivot_value.is_finite() {
            return None;
        }
        if pivot_row != column {
            matrix.swap(column, pivot_row);
            rhs.swap(column, pivot_row);
        }
        let divisor = matrix[column][column];
        for row in (column + 1)..3 {
            let factor = matrix[row][column] / divisor;
            if factor == 0.0 {
                continue;
            }
            for cell in column..3 {
                matrix[row][cell] -= factor * matrix[column][cell];
            }
            rhs[row] -= factor * rhs[column];
        }
    }
    let mut solution = [0.0_f64; 3];
    for row in (0..3).rev() {
        let mut remaining = rhs[row];
        for (column, &value) in solution.iter().enumerate().skip(row + 1) {
            remaining -= matrix[row][column] * value;
        }
        let diagonal = matrix[row][row];
        if diagonal == 0.0 || !diagonal.is_finite() {
            return None;
        }
        solution[row] = remaining / diagonal;
        if !solution[row].is_finite() {
            return None;
        }
    }
    Some(solution)
}

fn count_changed_keys(before: &Clip, after: &Clip) -> usize {
    let mut changed = 0;
    for (old_track, new_track) in before.transform_tracks.iter().zip(&after.transform_tracks) {
        for (old, new) in old_track.translation.iter().zip(&new_track.translation) {
            if vec2_bits(old.value) != vec2_bits(new.value) {
                changed += 1;
            }
        }
        for (old, new) in old_track.rotation.iter().zip(&new_track.rotation) {
            if old.value.to_bits() != new.value.to_bits() {
                changed += 1;
            }
        }
        for (old, new) in old_track.scale.iter().zip(&new_track.scale) {
            if vec2_bits(old.value) != vec2_bits(new.value) {
                changed += 1;
            }
        }
        for (old, new) in old_track.shear.iter().zip(&new_track.shear) {
            if vec2_bits(old.value) != vec2_bits(new.value) {
                changed += 1;
            }
        }
    }
    changed
}

fn vec2_bits(value: Vec2) -> (u64, u64) {
    (value.x.to_bits(), value.y.to_bits())
}
