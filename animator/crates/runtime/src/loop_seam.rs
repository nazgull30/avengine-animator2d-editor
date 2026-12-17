//! Deterministic repair of pose and velocity discontinuities at looping seams.
//!
//! A looping clip repeats its frames at `duration_s`. When the authored first
//! and last transform keys disagree in value, the loop has a pose jump; when
//! their boundary segments leave and enter the seam with different slopes, it
//! has a velocity jump. This module moves only the first and last key values of
//! each channel so both the pose and the boundary velocity agree, while every
//! interior key, key time and interpolation mode stays bit-exact.
//!
//! Rotation channels are unwrapped before matching: the endpoint winding is
//! preserved, so a seamless full turn keeps its winding and a next-turn branch
//! crossing is measured by the shortest arc instead of a whole-turn jump. Eased
//! boundary segments use their endpoint slopes (smooth zero-slope easing keeps
//! zero velocity), and scale, translation and rotation are handled per
//! component. Channels with fewer than [`MIN_LOOP_SEAM_KEYS`] keys are left
//! untouched because there is not enough boundary data to preserve the middle
//! motion safely. Non-looping clips, already continuous seams and channels with
//! degenerate timing are returned unchanged bit-for-bit.
//!
//! The operation is pure and deterministic: the input clip is cloned, options
//! are implicit, and repeating the repair on its own result is a no-op.

use avengine_animator_schema::{Clip, Interpolation, NodeTransformTrack, ScalarKey, Vec2, Vec2Key};
use serde::{Deserialize, Serialize};

/// Minimum keys in one channel before its loop seam is repaired.
///
/// Fewer keys leave too little room between the boundary keys to preserve the
/// middle motion, so short clips are returned unchanged.
pub const MIN_LOOP_SEAM_KEYS: usize = 5;

/// Smallest pose or velocity residual treated as an already closed seam.
///
/// Residuals at or below this value keep the authored bits untouched, which
/// makes clean and smooth loops and repeated repairs bit-exact no-ops.
pub const LOOP_SEAM_TOLERANCE: f64 = 1e-9;

const FULL_TURN: f64 = std::f64::consts::TAU;

/// Result of one successful [`repair_clip_loop_seam`] call.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RepairedLoopSeam {
    /// Clip with only repaired boundary key values rewritten.
    pub clip: Clip,
    /// Number of transform keys whose value changed.
    pub repaired_keys: usize,
}

/// Repair pose and velocity jumps at the loop seam of a looping clip.
///
/// Only the first and last value of each transform channel can change. Key
/// times, interpolation modes, every interior key and all non-transform clip
/// data are copied unchanged. Non-looping clips, clips whose channels have fewer
/// than [`MIN_LOOP_SEAM_KEYS`] keys, and channels already within
/// [`LOOP_SEAM_TOLERANCE`] of a closed pose and velocity seam are returned
/// bit-exact. Interior keys keep their sampled motion; only the two boundary
/// segments are redirected to the common seam value.
pub fn repair_clip_loop_seam(clip: &Clip) -> RepairedLoopSeam {
    if !clip.looping {
        return RepairedLoopSeam {
            clip: clip.clone(),
            repaired_keys: 0,
        };
    }
    let mut repaired = clip.clone();
    let mut repaired_keys = 0;
    for track in &mut repaired.transform_tracks {
        repaired_keys += repair_track(track);
    }
    RepairedLoopSeam {
        clip: repaired,
        repaired_keys,
    }
}

fn repair_track(track: &mut NodeTransformTrack) -> usize {
    repair_vec2_channel(&mut track.translation)
        + repair_scalar_channel(&mut track.rotation, true)
        + repair_vec2_channel(&mut track.scale)
}

fn repair_scalar_channel(keys: &mut [ScalarKey], wrapping: bool) -> usize {
    let Some((start_index, end_index)) = seam_key_indices(keys.len()) else {
        return 0;
    };
    let Some((new_start, new_end)) = seam_values(
        keys[0].value,
        keys[1].value,
        keys[keys.len() - 2].value,
        keys[keys.len() - 1].value,
        keys[0].interpolation,
        keys[keys.len() - 2].interpolation,
        keys[1].time_s - keys[0].time_s,
        keys[keys.len() - 1].time_s - keys[keys.len() - 2].time_s,
        wrapping,
    ) else {
        return 0;
    };
    let mut changed = 0;
    if new_start != keys[start_index].value {
        keys[start_index].value = new_start;
        changed += 1;
    }
    if new_end != keys[end_index].value {
        keys[end_index].value = new_end;
        changed += 1;
    }
    changed
}

fn repair_vec2_channel(keys: &mut [Vec2Key]) -> usize {
    let Some((start_index, end_index)) = seam_key_indices(keys.len()) else {
        return 0;
    };
    let start_interpolation = keys[0].interpolation;
    let end_interpolation = keys[keys.len() - 2].interpolation;
    let start_dt = keys[1].time_s - keys[0].time_s;
    let end_dt = keys[keys.len() - 1].time_s - keys[keys.len() - 2].time_s;
    let start_old = keys[start_index].value;
    let end_old = keys[end_index].value;
    let start_candidate = seam_vec2_values(
        start_old,
        keys[1].value,
        keys[keys.len() - 2].value,
        end_old,
        start_interpolation,
        end_interpolation,
        start_dt,
        end_dt,
    );
    let Some((new_start, new_end)) = start_candidate else {
        return 0;
    };
    let start = Vec2::new(
        if new_start.x != start_old.x {
            new_start.x
        } else {
            start_old.x
        },
        if new_start.y != start_old.y {
            new_start.y
        } else {
            start_old.y
        },
    );
    let end = Vec2::new(
        if new_end.x != end_old.x {
            new_end.x
        } else {
            end_old.x
        },
        if new_end.y != end_old.y {
            new_end.y
        } else {
            end_old.y
        },
    );
    let mut changed = 0;
    if start != start_old {
        keys[start_index].value = start;
        changed += 1;
    }
    if end != end_old {
        keys[end_index].value = end;
        changed += 1;
    }
    changed
}

fn seam_key_indices(len: usize) -> Option<(usize, usize)> {
    if len >= MIN_LOOP_SEAM_KEYS {
        Some((0, len - 1))
    } else {
        None
    }
}

#[allow(clippy::too_many_arguments)]
fn seam_vec2_values(
    start: Vec2,
    first_neighbor: Vec2,
    penultimate: Vec2,
    end: Vec2,
    start_interpolation: Interpolation,
    end_interpolation: Interpolation,
    start_dt: f64,
    end_dt: f64,
) -> Option<(Vec2, Vec2)> {
    let (new_x_start, new_x_end) = seam_values(
        start.x,
        first_neighbor.x,
        penultimate.x,
        end.x,
        start_interpolation,
        end_interpolation,
        start_dt,
        end_dt,
        false,
    )?;
    let (new_y_start, new_y_end) = seam_values(
        start.y,
        first_neighbor.y,
        penultimate.y,
        end.y,
        start_interpolation,
        end_interpolation,
        start_dt,
        end_dt,
        false,
    )?;
    Some((
        Vec2::new(new_x_start, new_y_start),
        Vec2::new(new_x_end, new_y_end),
    ))
}

#[allow(clippy::too_many_arguments)]
fn seam_values(
    start: f64,
    first_neighbor: f64,
    penultimate: f64,
    end: f64,
    start_interpolation: Interpolation,
    end_interpolation: Interpolation,
    start_dt: f64,
    end_dt: f64,
    wrapping: bool,
) -> Option<(f64, f64)> {
    if !start_dt.is_finite()
        || !end_dt.is_finite()
        || start_dt <= 0.0
        || end_dt <= 0.0
        || [start, first_neighbor, penultimate, end]
            .iter()
            .any(|value| !value.is_finite())
    {
        return None;
    }
    let start_slope = start_slope_factor(start_interpolation)?;
    let end_slope = end_slope_factor(end_interpolation)?;
    let winding = if wrapping {
        ((end - start) / FULL_TURN).round()
    } else {
        0.0
    };
    let winding_shift = winding * FULL_TURN;
    let pose_residual = end - start - winding_shift;
    let start_velocity = start_slope * (first_neighbor - start) / start_dt;
    let end_velocity = end_slope * (end - penultimate) / end_dt;
    if pose_residual.abs() <= LOOP_SEAM_TOLERANCE
        && (end_velocity - start_velocity).abs() <= LOOP_SEAM_TOLERANCE
    {
        return Some((start, end));
    }

    let start_weight = start_slope / start_dt;
    let end_weight = end_slope / end_dt;
    let total_weight = start_weight + end_weight;
    let seam = if start_slope.abs() <= LOOP_SEAM_TOLERANCE && end_slope.abs() <= LOOP_SEAM_TOLERANCE
    {
        start + pose_residual * 0.5
    } else if total_weight.abs()
        <= LOOP_SEAM_TOLERANCE * (start_weight.abs() + end_weight.abs()).max(1.0)
    {
        start + pose_residual * 0.5
    } else {
        (start_weight * first_neighbor + end_weight * penultimate - end_weight * winding_shift)
            / total_weight
    };
    if !seam.is_finite() {
        return None;
    }
    let new_end = seam + winding_shift;
    new_end.is_finite().then_some((seam, new_end))
}

fn start_slope_factor(interpolation: Interpolation) -> Option<f64> {
    match interpolation {
        Interpolation::Stepped => Some(0.0),
        Interpolation::Linear => Some(1.0),
        Interpolation::CubicBezier { control1, .. } => {
            if !control1.x.is_finite() || !control1.y.is_finite() || control1.x < 0.0 {
                None
            } else if control1.x > 0.0 {
                Some(control1.y / control1.x)
            } else if control1.y == 0.0 {
                Some(0.0)
            } else {
                None
            }
        }
    }
}

fn end_slope_factor(interpolation: Interpolation) -> Option<f64> {
    match interpolation {
        Interpolation::Stepped => Some(0.0),
        Interpolation::Linear => Some(1.0),
        Interpolation::CubicBezier { control2, .. } => {
            if !control2.x.is_finite() || !control2.y.is_finite() || control2.x > 1.0 {
                None
            } else if control2.x < 1.0 {
                Some((1.0 - control2.y) / (1.0 - control2.x))
            } else if control2.y == 1.0 {
                Some(0.0)
            } else {
                None
            }
        }
    }
}
