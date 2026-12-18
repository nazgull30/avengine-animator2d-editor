//! Deterministic transform-key reduction within a bounded pose tolerance.
//!
//! Simplification removes interior `translation`, `rotation` and `scale` keys
//! only when the remaining keys still reproduce every original key time and the
//! curve between original keys within `tolerance`. Reconstructed segments use
//! the standard clip interpolation of the kept left key, so linear, stepped and
//! cubic-Bezier motion is compared with the same sampler the runtime uses.
//!
//! Endpoints are always preserved bit-for-bit, kept keys keep their authored
//! times, values and interpolation modes, and non-transform clip data is copied
//! unchanged. Error is checked on every original key interval at the configured
//! number of subdivisions; this is bounded sampling rather than a continuous
//! proof between samples. Rotation error is the shortest wrapped angle, while
//! translation and scale use Euclidean vector distance. A zero tolerance is a
//! no-op that returns the input unchanged.

use std::fmt;

use avengine_animator_schema::{Clip, NodeTransformTrack, ScalarKey, Vec2, Vec2Key};
use serde::{Deserialize, Serialize};

use crate::eased_parameter;

/// Default maximum channel error allowed when removing a transform key.
pub const DEFAULT_MOTION_SIMPLIFY_TOLERANCE: f64 = 1e-4;

/// Default number of subdivisions sampled inside each original key interval.
pub const DEFAULT_MOTION_SIMPLIFY_SAMPLES_PER_SPAN: u32 = 16;

/// Largest accepted [`MotionSimplifyOptions::samples_per_span`] value.
pub const MAX_MOTION_SIMPLIFY_SAMPLES_PER_SPAN: u32 = 256;

/// Options for [`simplify_clip_motion`].
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MotionSimplifyOptions {
    /// Maximum allowed per-channel pose error. Rotation uses the shortest
    /// wrapped angle in radians; translation and scale use Euclidean distance.
    /// Must be finite and non-negative. `0` returns the clip unchanged.
    #[serde(default = "default_tolerance")]
    pub tolerance: f64,
    /// Number of subdivisions sampled inside every original key interval while
    /// checking a candidate removal, in `1..=MAX_MOTION_SIMPLIFY_SAMPLES_PER_SPAN`.
    /// Every original key time is also checked explicitly.
    #[serde(default = "default_samples_per_span")]
    pub samples_per_span: u32,
}

impl Default for MotionSimplifyOptions {
    fn default() -> Self {
        Self {
            tolerance: DEFAULT_MOTION_SIMPLIFY_TOLERANCE,
            samples_per_span: DEFAULT_MOTION_SIMPLIFY_SAMPLES_PER_SPAN,
        }
    }
}

const fn default_tolerance() -> f64 {
    DEFAULT_MOTION_SIMPLIFY_TOLERANCE
}

const fn default_samples_per_span() -> u32 {
    DEFAULT_MOTION_SIMPLIFY_SAMPLES_PER_SPAN
}

/// Result of one successful [`simplify_clip_motion`] call.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SimplifiedMotion {
    /// Clip with removable interior transform keys dropped and all other fields
    /// copied unchanged.
    pub clip: Clip,
    /// Transform keys present before simplification.
    pub keys_before: usize,
    /// Transform keys present after simplification.
    pub keys_after: usize,
    /// Transform keys removed by simplification.
    pub removed_keys: usize,
    /// Worst sampled error among accepted removals, in channel units. Zero when
    /// no key was removed.
    pub max_error: f64,
}

/// Rejected simplify options.
#[derive(Clone, Debug, PartialEq)]
pub enum MotionSimplifyError {
    /// `tolerance` is not finite or is negative.
    InvalidTolerance {
        /// The rejected tolerance.
        tolerance: f64,
    },
    /// `samples_per_span` is zero or above the supported maximum.
    InvalidSamplesPerSpan {
        /// The rejected subdivision count.
        samples_per_span: u32,
    },
}

impl fmt::Display for MotionSimplifyError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidTolerance { tolerance } => write!(
                f,
                "motion simplify tolerance must be finite and non-negative, got {tolerance}"
            ),
            Self::InvalidSamplesPerSpan { samples_per_span } => write!(
                f,
                "motion simplify samples_per_span must be within 1..={MAX_MOTION_SIMPLIFY_SAMPLES_PER_SPAN}, got {samples_per_span}"
            ),
        }
    }
}

impl std::error::Error for MotionSimplifyError {}

/// Remove interior transform keys whose removal keeps every channel within
/// `options.tolerance`.
///
/// Only `translation`, `rotation` and `scale` keys are considered. The first
/// and last key of each non-empty channel are always kept bit-for-bit, and
/// kept keys retain their authored times, values and interpolation modes. A key
/// is removed only when interpolating directly between its kept neighbours,
/// using the left key's interpolation, stays within tolerance at every original
/// key time and at `samples_per_span` subdivisions of every original interval
/// across the merged span. Rotation error wraps to `[0, pi]`; vector channels
/// use Euclidean distance.
///
/// The operation is deterministic, clones the input and validates options
/// before doing any work. A tolerance of `0` returns the input clip unchanged.
pub fn simplify_clip_motion(
    clip: &Clip,
    options: &MotionSimplifyOptions,
) -> Result<SimplifiedMotion, MotionSimplifyError> {
    if !options.tolerance.is_finite() || options.tolerance < 0.0 {
        return Err(MotionSimplifyError::InvalidTolerance {
            tolerance: options.tolerance,
        });
    }
    if options.samples_per_span == 0
        || options.samples_per_span > MAX_MOTION_SIMPLIFY_SAMPLES_PER_SPAN
    {
        return Err(MotionSimplifyError::InvalidSamplesPerSpan {
            samples_per_span: options.samples_per_span,
        });
    }

    let keys_before = count_transform_keys(clip);
    let mut simplified = clip.clone();
    if options.tolerance == 0.0 {
        return Ok(SimplifiedMotion {
            clip: simplified,
            keys_before,
            keys_after: keys_before,
            removed_keys: 0,
            max_error: 0.0,
        });
    }

    let mut removed_keys = 0;
    let mut max_error = 0.0_f64;
    for track in &mut simplified.transform_tracks {
        simplify_track(track, options, &mut removed_keys, &mut max_error);
    }
    let keys_after = count_transform_keys(&simplified);
    Ok(SimplifiedMotion {
        clip: simplified,
        keys_before,
        keys_after,
        removed_keys,
        max_error,
    })
}

fn simplify_track(
    track: &mut NodeTransformTrack,
    options: &MotionSimplifyOptions,
    removed_keys: &mut usize,
    max_error: &mut f64,
) {
    let (translation, removed, error) =
        simplify_vec2_channel(&track.translation, options, vec2_error);
    if removed > 0 {
        track.translation = translation;
        *removed_keys += removed;
        *max_error = max_error.max(error);
    }

    let (rotation, removed, error) =
        simplify_scalar_channel(&track.rotation, options, wrapped_angle_error);
    if removed > 0 {
        track.rotation = rotation;
        *removed_keys += removed;
        *max_error = max_error.max(error);
    }

    let (scale, removed, error) = simplify_vec2_channel(&track.scale, options, vec2_error);
    if removed > 0 {
        track.scale = scale;
        *removed_keys += removed;
        *max_error = max_error.max(error);
    }
}

fn simplify_scalar_channel(
    keys: &[ScalarKey],
    options: &MotionSimplifyOptions,
    error_of: fn(f64, f64) -> f64,
) -> (Vec<ScalarKey>, usize, f64) {
    if keys.len() <= 2 {
        return (keys.to_vec(), 0, 0.0);
    }
    let mut kept: Vec<usize> = (0..keys.len()).collect();
    let mut removed = 0;
    let mut max_error = 0.0_f64;
    loop {
        let mut removed_any = false;
        let mut position = 1;
        while position + 1 < kept.len() {
            let left = kept[position - 1];
            let right = kept[position + 1];
            if let Some(error) =
                scalar_span_error(keys, left, right, options.samples_per_span, error_of)
                && error <= options.tolerance
            {
                kept.remove(position);
                removed += 1;
                max_error = max_error.max(error);
                removed_any = true;
                continue;
            }
            position += 1;
        }
        if !removed_any {
            break;
        }
    }
    let simplified = kept.into_iter().map(|index| keys[index]).collect();
    (simplified, removed, max_error)
}

fn simplify_vec2_channel(
    keys: &[Vec2Key],
    options: &MotionSimplifyOptions,
    error_of: fn(Vec2, Vec2) -> f64,
) -> (Vec<Vec2Key>, usize, f64) {
    if keys.len() <= 2 {
        return (keys.to_vec(), 0, 0.0);
    }
    let mut kept: Vec<usize> = (0..keys.len()).collect();
    let mut removed = 0;
    let mut max_error = 0.0_f64;
    loop {
        let mut removed_any = false;
        let mut position = 1;
        while position + 1 < kept.len() {
            let left = kept[position - 1];
            let right = kept[position + 1];
            if let Some(error) =
                vec2_span_error(keys, left, right, options.samples_per_span, error_of)
                && error <= options.tolerance
            {
                kept.remove(position);
                removed += 1;
                max_error = max_error.max(error);
                removed_any = true;
                continue;
            }
            position += 1;
        }
        if !removed_any {
            break;
        }
    }
    let simplified = kept.into_iter().map(|index| keys[index]).collect();
    (simplified, removed, max_error)
}

fn scalar_span_error(
    keys: &[ScalarKey],
    left: usize,
    right: usize,
    samples_per_span: u32,
    error_of: fn(f64, f64) -> f64,
) -> Option<f64> {
    let candidate = (keys[left], keys[right]);
    let mut max_error = 0.0_f64;
    for segment in left..right {
        let start = keys[segment];
        let end = keys[segment + 1];
        if !start.time_s.is_finite() || !end.time_s.is_finite() || end.time_s <= start.time_s {
            return None;
        }
        for step in 0..samples_per_span {
            let fraction = f64::from(step) / f64::from(samples_per_span);
            let time_s = start.time_s + (end.time_s - start.time_s) * fraction;
            let original = interpolate_scalar_key(&start, &end, time_s);
            let simplified = interpolate_scalar_key(&candidate.0, &candidate.1, time_s);
            let error = error_of(original, simplified);
            if !error.is_finite() {
                return None;
            }
            max_error = max_error.max(error);
        }
    }
    let last_start = keys[right - 1];
    let last_end = keys[right];
    let time_s = last_end.time_s;
    let original = interpolate_scalar_key(&last_start, &last_end, time_s);
    let simplified = interpolate_scalar_key(&candidate.0, &candidate.1, time_s);
    let error = error_of(original, simplified);
    if !error.is_finite() {
        return None;
    }
    Some(max_error.max(error))
}

fn vec2_span_error(
    keys: &[Vec2Key],
    left: usize,
    right: usize,
    samples_per_span: u32,
    error_of: fn(Vec2, Vec2) -> f64,
) -> Option<f64> {
    let candidate = (keys[left], keys[right]);
    let mut max_error = 0.0_f64;
    for segment in left..right {
        let start = keys[segment];
        let end = keys[segment + 1];
        if !start.time_s.is_finite() || !end.time_s.is_finite() || end.time_s <= start.time_s {
            return None;
        }
        for step in 0..samples_per_span {
            let fraction = f64::from(step) / f64::from(samples_per_span);
            let time_s = start.time_s + (end.time_s - start.time_s) * fraction;
            let original = interpolate_vec2_key(&start, &end, time_s);
            let simplified = interpolate_vec2_key(&candidate.0, &candidate.1, time_s);
            let error = error_of(original, simplified);
            if !error.is_finite() {
                return None;
            }
            max_error = max_error.max(error);
        }
    }
    let last_start = keys[right - 1];
    let last_end = keys[right];
    let time_s = last_end.time_s;
    let original = interpolate_vec2_key(&last_start, &last_end, time_s);
    let simplified = interpolate_vec2_key(&candidate.0, &candidate.1, time_s);
    let error = error_of(original, simplified);
    if !error.is_finite() {
        return None;
    }
    Some(max_error.max(error))
}

fn interpolate_scalar_key(left: &ScalarKey, right: &ScalarKey, time_s: f64) -> f64 {
    if time_s >= right.time_s {
        return right.value;
    }
    if time_s <= left.time_s {
        return left.value;
    }
    let dt = right.time_s - left.time_s;
    if dt <= 0.0 {
        return left.value;
    }
    let u = (time_s - left.time_s) / dt;
    let eased = eased_parameter(left.interpolation, u);
    left.value + (right.value - left.value) * eased
}

fn interpolate_vec2_key(left: &Vec2Key, right: &Vec2Key, time_s: f64) -> Vec2 {
    if time_s >= right.time_s {
        return right.value;
    }
    if time_s <= left.time_s {
        return left.value;
    }
    let dt = right.time_s - left.time_s;
    if dt <= 0.0 {
        return left.value;
    }
    let u = (time_s - left.time_s) / dt;
    let eased = eased_parameter(left.interpolation, u);
    Vec2::new(
        left.value.x + (right.value.x - left.value.x) * eased,
        left.value.y + (right.value.y - left.value.y) * eased,
    )
}

fn wrapped_angle_error(a: f64, b: f64) -> f64 {
    let difference = (a - b).rem_euclid(std::f64::consts::TAU);
    if difference > std::f64::consts::PI {
        std::f64::consts::TAU - difference
    } else {
        difference
    }
}

fn vec2_error(a: Vec2, b: Vec2) -> f64 {
    (a.x - b.x).hypot(a.y - b.y)
}

fn count_transform_keys(clip: &Clip) -> usize {
    clip.transform_tracks
        .iter()
        .map(|track| {
            track.translation.len()
                + track.rotation.len()
                + track.scale.len()
                + track.shear.len()
        })
        .sum()
}
