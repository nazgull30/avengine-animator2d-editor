//! Bake sampled procedural clip motion into ordinary editable keys.
//!
//! A procedural clip authors its motion with cubic-Bezier keys. This module
//! re-authors a selected time interval with linear keys that stay within a
//! measured channel tolerance of the original sampled curve. Keys outside the
//! interval, stepped holds and linear segments keep their authored values,
//! times and interpolation. Cubic segments are subdivided adaptively until
//! every probe inside each resulting segment is within tolerance.
//!
//! Sampling is bounded rather than a continuous proof between probes, the same
//! contract as [`crate::simplify_clip_motion`]. Rotation error uses the
//! shortest wrapped angle; translation and scale use Euclidean distance.

use std::fmt;

use avengine_animator_schema::{Clip, Interpolation, ScalarKey, Vec2, Vec2Key};
use serde::{Deserialize, Serialize};

use crate::{sample_scalar_channel, sample_vec2_channel};

/// Default maximum channel error allowed when baking procedural motion.
pub const DEFAULT_PROCEDURAL_BAKE_TOLERANCE: f64 = 1e-3;

/// Default number of probes sampled inside each candidate linear segment.
pub const DEFAULT_PROCEDURAL_BAKE_SAMPLES_PER_SPAN: u32 = 8;

/// Largest accepted probe count inside one candidate linear segment.
pub const MAX_PROCEDURAL_BAKE_SAMPLES_PER_SPAN: u32 = 256;

/// Upper bound on transform keys produced by one procedural bake.
pub const MAX_PROCEDURAL_BAKE_KEYS: usize = 12_000;

const MAX_BAKE_DEPTH: u32 = 24;

/// Options for [`bake_procedural_motion`].
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProceduralBakeOptions {
    /// Clip-local start of the interval to re-author, in seconds.
    pub start_s: f64,
    /// Clip-local end of the interval to re-author, in seconds.
    pub end_s: f64,
    /// Maximum allowed per-channel sampled error. Rotation uses the shortest
    /// wrapped angle in radians; translation and scale use Euclidean distance.
    #[serde(default = "default_tolerance")]
    pub tolerance: f64,
    /// Number of probes sampled inside every candidate linear segment while
    /// checking its error, in `1..=MAX_PROCEDURAL_BAKE_SAMPLES_PER_SPAN`.
    #[serde(default = "default_samples_per_span")]
    pub samples_per_span: u32,
}

impl ProceduralBakeOptions {
    /// Options for the whole clip interval at the default tolerance.
    #[must_use]
    pub fn whole_clip(clip: &Clip) -> Self {
        Self {
            start_s: 0.0,
            end_s: clip.duration_s,
            tolerance: DEFAULT_PROCEDURAL_BAKE_TOLERANCE,
            samples_per_span: DEFAULT_PROCEDURAL_BAKE_SAMPLES_PER_SPAN,
        }
    }
}

const fn default_tolerance() -> f64 {
    DEFAULT_PROCEDURAL_BAKE_TOLERANCE
}

const fn default_samples_per_span() -> u32 {
    DEFAULT_PROCEDURAL_BAKE_SAMPLES_PER_SPAN
}

/// Result of one successful [`bake_procedural_motion`] call.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BakedProceduralMotion {
    /// Clip with the selected interval re-authored as linear keys and every
    /// other field copied unchanged.
    pub clip: Clip,
    /// Transform keys present before baking.
    pub keys_before: usize,
    /// Transform keys present after baking.
    pub keys_after: usize,
    /// Worst sampled channel error inside the baked interval, in channel units.
    pub max_error: f64,
}

/// Rejected procedural bake options.
#[derive(Clone, Debug, PartialEq)]
pub enum ProceduralBakeError {
    /// The interval is not finite, negative, inverted or outside the clip.
    InvalidInterval {
        start_s: f64,
        end_s: f64,
        duration_s: f64,
    },
    /// `tolerance` is not finite or is not positive.
    InvalidTolerance { tolerance: f64 },
    /// `samples_per_span` is zero or above the supported maximum.
    InvalidSamplesPerSpan { samples_per_span: u32 },
    /// The adaptive fit exceeded the per-bake key budget.
    KeyBudgetExceeded { keys: usize, max: usize },
    /// A cubic segment could not be fitted within tolerance and key budget.
    ToleranceNotReached { max_error: f64, tolerance: f64 },
}

impl fmt::Display for ProceduralBakeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidInterval {
                start_s,
                end_s,
                duration_s,
            } => write!(
                f,
                "procedural bake interval {start_s}..{end_s} must be finite, non-negative, increasing and inside 0..={duration_s}"
            ),
            Self::InvalidTolerance { tolerance } => write!(
                f,
                "procedural bake tolerance must be finite and positive, got {tolerance}"
            ),
            Self::InvalidSamplesPerSpan { samples_per_span } => write!(
                f,
                "procedural bake samples_per_span must be within 1..={MAX_PROCEDURAL_BAKE_SAMPLES_PER_SPAN}, got {samples_per_span}"
            ),
            Self::KeyBudgetExceeded { keys, max } => write!(
                f,
                "procedural bake would produce more than {max} transform keys, got at least {keys}"
            ),
            Self::ToleranceNotReached {
                max_error,
                tolerance,
            } => write!(
                f,
                "procedural bake could not fit a segment within tolerance {tolerance}, worst sampled error {max_error}"
            ),
        }
    }
}

impl std::error::Error for ProceduralBakeError {}

/// Bake a selected clip interval into ordinary editable keys.
///
/// Cubic-Bezier segments that overlap `options.start_s..=options.end_s` are
/// replaced by linear keys whose probed error stays within `options.tolerance`.
/// Stepped holds and linear segments keep their interpolation exactly, and keys
/// strictly outside the interval keep their authored time, value and
/// interpolation. Boundary keys are inserted at the selected start and end with
/// values sampled from the original clip. The function is pure: it validates
/// options before cloning the clip, and a rejected request changes nothing.
pub fn bake_procedural_motion(
    clip: &Clip,
    options: &ProceduralBakeOptions,
) -> Result<BakedProceduralMotion, ProceduralBakeError> {
    validate_options(clip, options)?;
    let keys_before = count_transform_keys(clip);
    if keys_before == 0 {
        return Ok(BakedProceduralMotion {
            clip: clip.clone(),
            keys_before,
            keys_after: keys_before,
            max_error: 0.0,
        });
    }

    let mut baked = clip.clone();
    let mut max_error = 0.0_f64;
    for track in &mut baked.transform_tracks {
        let rotation = bake_scalar_channel(&track.rotation, options, &mut max_error)?;
        let translation = bake_vec2_channel(&track.translation, options, &mut max_error)?;
        let scale = bake_vec2_channel(&track.scale, options, &mut max_error)?;
        track.rotation = rotation;
        track.translation = translation;
        track.scale = scale;
    }
    let keys_after = count_transform_keys(&baked);
    if keys_after > MAX_PROCEDURAL_BAKE_KEYS {
        return Err(ProceduralBakeError::KeyBudgetExceeded {
            keys: keys_after,
            max: MAX_PROCEDURAL_BAKE_KEYS,
        });
    }
    Ok(BakedProceduralMotion {
        clip: baked,
        keys_before,
        keys_after,
        max_error,
    })
}

fn validate_options(
    clip: &Clip,
    options: &ProceduralBakeOptions,
) -> Result<(), ProceduralBakeError> {
    if !options.tolerance.is_finite() || options.tolerance <= 0.0 {
        return Err(ProceduralBakeError::InvalidTolerance {
            tolerance: options.tolerance,
        });
    }
    if options.samples_per_span == 0
        || options.samples_per_span > MAX_PROCEDURAL_BAKE_SAMPLES_PER_SPAN
    {
        return Err(ProceduralBakeError::InvalidSamplesPerSpan {
            samples_per_span: options.samples_per_span,
        });
    }
    if !options.start_s.is_finite()
        || !options.end_s.is_finite()
        || options.start_s < 0.0
        || options.start_s >= options.end_s
        || options.end_s > clip.duration_s
    {
        return Err(ProceduralBakeError::InvalidInterval {
            start_s: options.start_s,
            end_s: options.end_s,
            duration_s: clip.duration_s,
        });
    }
    Ok(())
}

fn count_transform_keys(clip: &Clip) -> usize {
    clip.transform_tracks
        .iter()
        .map(|track| track.translation.len() + track.rotation.len() + track.scale.len())
        .sum()
}

fn bake_scalar_channel(
    keys: &[ScalarKey],
    options: &ProceduralBakeOptions,
    max_error: &mut f64,
) -> Result<Vec<ScalarKey>, ProceduralBakeError> {
    let Some((first, last)) = keys.first().zip(keys.last()) else {
        return Ok(Vec::new());
    };
    if first.time_s > options.end_s || last.time_s < options.start_s {
        return Ok(keys.to_vec());
    }

    let mut baked: Vec<ScalarKey> = keys.to_vec();
    if !keys.iter().any(|key| key.time_s == options.start_s) {
        baked.push(ScalarKey {
            time_s: options.start_s,
            value: sample_scalar_channel(keys, options.start_s),
            interpolation: governing_scalar_interpolation(keys, options.start_s),
        });
    }
    if !keys.iter().any(|key| key.time_s == options.end_s) {
        baked.push(ScalarKey {
            time_s: options.end_s,
            value: sample_scalar_channel(keys, options.end_s),
            interpolation: governing_scalar_interpolation(keys, options.end_s),
        });
    }

    for pair in keys.windows(2) {
        let left = &pair[0];
        let right = &pair[1];
        if !matches!(left.interpolation, Interpolation::CubicBezier { .. }) {
            continue;
        }
        let low = left.time_s.max(options.start_s);
        let high = right.time_s.min(options.end_s);
        if high <= low {
            continue;
        }
        if let Some(entry) = baked.iter_mut().find(|key| key.time_s == low) {
            entry.interpolation = Interpolation::Linear;
        }
        let left_value = sample_scalar_channel(keys, low);
        let right_value = sample_scalar_channel(keys, high);
        let mut interior = Vec::new();
        refine_scalar(
            keys,
            low,
            high,
            left_value,
            right_value,
            options,
            MAX_BAKE_DEPTH,
            &mut interior,
        )?;
        for time_s in interior {
            baked.push(ScalarKey {
                time_s,
                value: sample_scalar_channel(keys, time_s),
                interpolation: Interpolation::Linear,
            });
        }
    }

    if !keys.iter().any(|key| key.time_s > options.end_s)
        && let Some(entry) = baked.iter_mut().find(|key| key.time_s == options.end_s)
    {
        entry.interpolation = Interpolation::Linear;
    }
    baked.sort_by(|left, right| left.time_s.total_cmp(&right.time_s));
    baked.dedup_by(|left, right| left.time_s == right.time_s);
    *max_error = max_error.max(scalar_channel_error(
        keys,
        &baked,
        options.start_s,
        options.end_s,
        options.samples_per_span,
    ));
    Ok(baked)
}

fn bake_vec2_channel(
    keys: &[Vec2Key],
    options: &ProceduralBakeOptions,
    max_error: &mut f64,
) -> Result<Vec<Vec2Key>, ProceduralBakeError> {
    let Some((first, last)) = keys.first().zip(keys.last()) else {
        return Ok(Vec::new());
    };
    if first.time_s > options.end_s || last.time_s < options.start_s {
        return Ok(keys.to_vec());
    }

    let mut baked: Vec<Vec2Key> = keys.to_vec();
    if !keys.iter().any(|key| key.time_s == options.start_s) {
        baked.push(Vec2Key {
            time_s: options.start_s,
            value: sample_vec2_channel(keys, options.start_s),
            interpolation: governing_vec2_interpolation(keys, options.start_s),
        });
    }
    if !keys.iter().any(|key| key.time_s == options.end_s) {
        baked.push(Vec2Key {
            time_s: options.end_s,
            value: sample_vec2_channel(keys, options.end_s),
            interpolation: governing_vec2_interpolation(keys, options.end_s),
        });
    }

    for pair in keys.windows(2) {
        let left = &pair[0];
        let right = &pair[1];
        if !matches!(left.interpolation, Interpolation::CubicBezier { .. }) {
            continue;
        }
        let low = left.time_s.max(options.start_s);
        let high = right.time_s.min(options.end_s);
        if high <= low {
            continue;
        }
        if let Some(entry) = baked.iter_mut().find(|key| key.time_s == low) {
            entry.interpolation = Interpolation::Linear;
        }
        let left_value = sample_vec2_channel(keys, low);
        let right_value = sample_vec2_channel(keys, high);
        let mut interior = Vec::new();
        refine_vec2(
            keys,
            low,
            high,
            left_value,
            right_value,
            options,
            MAX_BAKE_DEPTH,
            &mut interior,
        )?;
        for time_s in interior {
            baked.push(Vec2Key {
                time_s,
                value: sample_vec2_channel(keys, time_s),
                interpolation: Interpolation::Linear,
            });
        }
    }

    if !keys.iter().any(|key| key.time_s > options.end_s)
        && let Some(entry) = baked.iter_mut().find(|key| key.time_s == options.end_s)
    {
        entry.interpolation = Interpolation::Linear;
    }
    baked.sort_by(|left, right| left.time_s.total_cmp(&right.time_s));
    baked.dedup_by(|left, right| left.time_s == right.time_s);
    *max_error = max_error.max(vec2_channel_error(
        keys,
        &baked,
        options.start_s,
        options.end_s,
        options.samples_per_span,
    ));
    Ok(baked)
}

fn governing_scalar_interpolation(keys: &[ScalarKey], time_s: f64) -> Interpolation {
    keys.iter()
        .rev()
        .find(|key| key.time_s <= time_s)
        .map_or(Interpolation::Linear, |key| {
            if matches!(key.interpolation, Interpolation::CubicBezier { .. }) {
                Interpolation::Linear
            } else {
                key.interpolation
            }
        })
}

fn governing_vec2_interpolation(keys: &[Vec2Key], time_s: f64) -> Interpolation {
    keys.iter()
        .rev()
        .find(|key| key.time_s <= time_s)
        .map_or(Interpolation::Linear, |key| {
            if matches!(key.interpolation, Interpolation::CubicBezier { .. }) {
                Interpolation::Linear
            } else {
                key.interpolation
            }
        })
}

#[allow(clippy::too_many_arguments)]
fn refine_scalar(
    keys: &[ScalarKey],
    low: f64,
    high: f64,
    low_value: f64,
    high_value: f64,
    options: &ProceduralBakeOptions,
    depth: u32,
    interior: &mut Vec<f64>,
) -> Result<(), ProceduralBakeError> {
    let probes = options.samples_per_span;
    let mut worst = 0.0_f64;
    for probe in 1..=probes {
        let fraction = f64::from(probe) / f64::from(probes + 1);
        let time_s = low + (high - low) * fraction;
        let expected = sample_scalar_channel(keys, time_s);
        let actual = low_value + (high_value - low_value) * fraction;
        worst = worst.max(wrapped_angle_error(expected, actual));
    }
    if worst <= options.tolerance {
        return Ok(());
    }
    if depth == 0 {
        return Err(ProceduralBakeError::ToleranceNotReached {
            max_error: worst,
            tolerance: options.tolerance,
        });
    }
    let middle = low + (high - low) * 0.5;
    if !(low < middle && middle < high) {
        return Err(ProceduralBakeError::ToleranceNotReached {
            max_error: worst,
            tolerance: options.tolerance,
        });
    }
    if interior.len() >= MAX_PROCEDURAL_BAKE_KEYS {
        return Err(ProceduralBakeError::KeyBudgetExceeded {
            keys: interior.len(),
            max: MAX_PROCEDURAL_BAKE_KEYS,
        });
    }
    interior.push(middle);
    let middle_value = sample_scalar_channel(keys, middle);
    refine_scalar(
        keys,
        low,
        middle,
        low_value,
        middle_value,
        options,
        depth - 1,
        interior,
    )?;
    refine_scalar(
        keys,
        middle,
        high,
        middle_value,
        high_value,
        options,
        depth - 1,
        interior,
    )
}

#[allow(clippy::too_many_arguments)]
fn refine_vec2(
    keys: &[Vec2Key],
    low: f64,
    high: f64,
    low_value: Vec2,
    high_value: Vec2,
    options: &ProceduralBakeOptions,
    depth: u32,
    interior: &mut Vec<f64>,
) -> Result<(), ProceduralBakeError> {
    let probes = options.samples_per_span;
    let mut worst = 0.0_f64;
    for probe in 1..=probes {
        let fraction = f64::from(probe) / f64::from(probes + 1);
        let time_s = low + (high - low) * fraction;
        let expected = sample_vec2_channel(keys, time_s);
        let actual = Vec2::new(
            low_value.x + (high_value.x - low_value.x) * fraction,
            low_value.y + (high_value.y - low_value.y) * fraction,
        );
        worst = worst.max(vector_error(expected, actual));
    }
    if worst <= options.tolerance {
        return Ok(());
    }
    if depth == 0 {
        return Err(ProceduralBakeError::ToleranceNotReached {
            max_error: worst,
            tolerance: options.tolerance,
        });
    }
    let middle = low + (high - low) * 0.5;
    if !(low < middle && middle < high) {
        return Err(ProceduralBakeError::ToleranceNotReached {
            max_error: worst,
            tolerance: options.tolerance,
        });
    }
    if interior.len() >= MAX_PROCEDURAL_BAKE_KEYS {
        return Err(ProceduralBakeError::KeyBudgetExceeded {
            keys: interior.len(),
            max: MAX_PROCEDURAL_BAKE_KEYS,
        });
    }
    interior.push(middle);
    let middle_value = sample_vec2_channel(keys, middle);
    refine_vec2(
        keys,
        low,
        middle,
        low_value,
        middle_value,
        options,
        depth - 1,
        interior,
    )?;
    refine_vec2(
        keys,
        middle,
        high,
        middle_value,
        high_value,
        options,
        depth - 1,
        interior,
    )
}

fn scalar_channel_error(
    source: &[ScalarKey],
    baked: &[ScalarKey],
    start_s: f64,
    end_s: f64,
    probes: u32,
) -> f64 {
    let mut worst = 0.0_f64;
    for pair in baked.windows(2) {
        let low = pair[0].time_s.max(start_s);
        let high = pair[1].time_s.min(end_s);
        if high <= low {
            continue;
        }
        for probe in 0..=probes {
            let fraction = f64::from(probe) / f64::from(probes);
            let time_s = low + (high - low) * fraction;
            worst = worst.max(wrapped_angle_error(
                sample_scalar_channel(source, time_s),
                sample_scalar_channel(baked, time_s),
            ));
        }
    }
    worst
}

fn vec2_channel_error(
    source: &[Vec2Key],
    baked: &[Vec2Key],
    start_s: f64,
    end_s: f64,
    probes: u32,
) -> f64 {
    let mut worst = 0.0_f64;
    for pair in baked.windows(2) {
        let low = pair[0].time_s.max(start_s);
        let high = pair[1].time_s.min(end_s);
        if high <= low {
            continue;
        }
        for probe in 0..=probes {
            let fraction = f64::from(probe) / f64::from(probes);
            let time_s = low + (high - low) * fraction;
            worst = worst.max(vector_error(
                sample_vec2_channel(source, time_s),
                sample_vec2_channel(baked, time_s),
            ));
        }
    }
    worst
}

fn wrapped_angle_error(expected: f64, actual: f64) -> f64 {
    let difference = (expected - actual).rem_euclid(std::f64::consts::TAU);
    if difference > std::f64::consts::PI {
        std::f64::consts::TAU - difference
    } else {
        difference
    }
}

fn vector_error(expected: Vec2, actual: Vec2) -> f64 {
    let dx = expected.x - actual.x;
    let dy = expected.y - actual.y;
    (dx * dx + dy * dy).sqrt()
}
