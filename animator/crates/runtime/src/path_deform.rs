//! Sparse knot and handle deformation of path constraints.
//!
//! A [`PathTrack`] carries an optional [`PathDeform`] block: keys that displace
//! individual authored points of the curve itself, in document space. Offsets are
//! sparse per key, so a track costs one entry per moving knot or handle per key
//! rather than one per point, and a point absent from a key has a zero offset
//! there. The block is resolved on the clip clock and applied to the *live*
//! points, which the sampler then resolves into arc length before `start`,
//! `spacing` and `chain_scale` placement run.
//!
//! Conventions:
//! - an offset is a document-space displacement in rig units, `+X` right and
//!   `+Y` up, the same frame the authored path points use;
//! - offsets are added to the live points after any weighted influence average,
//!   so a deformation is independent of the driver weights and a free point and
//!   a weighted point move alike;
//! - keys hold before the first and after the last one and ease with the usual
//!   segment interpolation; a stepped segment keeps only its left key;
//! - `time_s` is normalized like every other channel: a looping clip wraps with
//!   `rem_euclid(duration_s)`, a non-looping clip clamps, and an authored
//!   `clip.time_map` retimes playback to source key time exactly once.

use avengine_animator_schema::{
    Clip, ConstraintId, PathDeform, PathPointOffset, PathSegment, PathSpec, Vec2,
};

use crate::clip_time::source_time;
use crate::eased_parameter;

/// Interpolated sparse deformation of one path constraint's curve.
///
/// `offsets` is dense and parallel to the authored path points in start,
/// control and end order — the order `PathSpec::points` and
/// `WeightedPathSpec::points` report — with `Vec2::ZERO` for every point absent
/// from both keys bracketing the sampled time. Callers add an offset to the live
/// point and then resolve the curve; they never re-derive the interpolation.
#[derive(Clone, Debug, PartialEq)]
pub struct PathDeformSample {
    /// Document-unique constraint id the deformation addresses.
    pub constraint: ConstraintId,
    /// One interpolated offset per authored path point, in authored order.
    pub offsets: Vec<Vec2>,
}

/// Expand one sparse key into a dense per-point offset vector.
fn dense_key_offsets(offsets: &[PathPointOffset], point_count: usize) -> Vec<Vec2> {
    let mut out = vec![Vec2::ZERO; point_count];
    for entry in offsets {
        if let Some(slot) = out.get_mut(usize::from(entry.point)) {
            *slot = entry.offset;
        }
    }
    out
}

/// Interpolate one sparse deformation block at a source key time.
///
/// The bracketing pair is selected with the same `<= t` / segment rule as every
/// other channel: before the first key the first state holds, at or after the
/// last key the last state holds, and inside `[t[i], t[i+1])` the parameter is
/// `u = (t - t[i]) / dt` eased by `t[i].interpolation`. A point absent from a key
/// has a zero offset there, so both keys contribute additively with the weights
/// `1 - eased` and `eased`; a stepped segment keeps only the left key.
fn interpolate_offsets(deform: &PathDeform, point_count: usize, time_s: f64) -> Vec<Vec2> {
    let point_count = point_count.max(deform.point_count());
    let keys = &deform.keys;
    if keys.is_empty() {
        return vec![Vec2::ZERO; point_count];
    }
    if time_s <= keys[0].time_s {
        return dense_key_offsets(&keys[0].offsets, point_count);
    }
    let last = &keys[keys.len() - 1];
    if time_s >= last.time_s {
        return dense_key_offsets(&last.offsets, point_count);
    }
    let index = keys
        .iter()
        .position(|key| key.time_s > time_s)
        .expect("time inside key range");
    let left = &keys[index - 1];
    let right = &keys[index];
    let dt = right.time_s - left.time_s;
    let u = (time_s - left.time_s) / dt;
    let eased = eased_parameter(left.interpolation, u);
    let mut out = vec![Vec2::ZERO; point_count];
    if eased == 0.0 {
        // Stepped (and any numerically zero easing) holds the left state.
        return dense_key_offsets(&left.offsets, point_count);
    }
    for entry in &left.offsets {
        if let Some(slot) = out.get_mut(usize::from(entry.point)) {
            slot.x += entry.offset.x * (1.0 - eased);
            slot.y += entry.offset.y * (1.0 - eased);
        }
    }
    for entry in &right.offsets {
        if let Some(slot) = out.get_mut(usize::from(entry.point)) {
            slot.x += entry.offset.x * eased;
            slot.y += entry.offset.y * eased;
        }
    }
    out
}

/// Resolve every path deformation block of `clip` at a playback time.
///
/// `time_s` is normalized exactly like sampling: a looping clip wraps with
/// `rem_euclid(duration_s)`, a non-looping clip clamps to `[0, duration_s]`, and
/// an authored `time_map` is applied once. Without a clip the result is empty.
/// Blocks keep document array order and each one resolves independently, so a
/// document without deformation, or a clip that only keys placement, yields no
/// offset at all.
#[must_use]
pub fn sample_path_deform_offsets(clip: Option<&Clip>, time_s: f64) -> Vec<PathDeformSample> {
    let Some(clip) = clip else {
        return Vec::new();
    };
    let time_s = source_time(Some(clip), time_s);
    let mut samples = Vec::new();
    for track in &clip.path_tracks {
        let Some(deform) = &track.deform else {
            continue;
        };
        if deform.is_empty() {
            continue;
        }
        samples.push(PathDeformSample {
            constraint: track.constraint.clone(),
            offsets: interpolate_offsets(deform, 0, time_s),
        });
    }
    samples
}

/// Interpolated live-point offsets of the path constraint named `constraint`, if
/// the clip has a deformation block for it.
///
/// `time_s` is normalized exactly like sampling. This is the single-clip source
/// of truth shared by the sampler and by callers that read a keyed curve out of
/// band, and it returns `None` for a clip without a block so a caller can skip
/// the work entirely.
#[must_use]
pub fn clip_path_deform_offsets(
    clip: &Clip,
    constraint: &ConstraintId,
    point_count: usize,
    time_s: f64,
) -> Option<Vec<Vec2>> {
    clip_path_deform_offsets_at_source_time(
        clip,
        constraint,
        point_count,
        source_time(Some(clip), time_s),
    )
}

/// [`clip_path_deform_offsets`] for a caller that already holds the clip's source
/// key time, such as the sampler. `source_time_s` is used as-is and is never
/// remapped again.
#[must_use]
pub(crate) fn clip_path_deform_offsets_at_source_time(
    clip: &Clip,
    constraint: &ConstraintId,
    point_count: usize,
    source_time_s: f64,
) -> Option<Vec<Vec2>> {
    let deform = clip
        .path_tracks
        .iter()
        .find(|track| &track.constraint == constraint)?
        .deform
        .as_ref()?;
    if deform.is_empty() {
        return None;
    }
    Some(interpolate_offsets(deform, point_count, source_time_s))
}

/// Offset one point by an interpolated deformation.
#[must_use]
pub(crate) fn offset_point(point: Vec2, offsets: &[Vec2], index: usize) -> Vec2 {
    match offsets.get(index) {
        Some(offset) => Vec2::new(point.x + offset.x, point.y + offset.y),
        None => point,
    }
}

/// Apply interpolated deformation to an authored path in place of its live points.
///
/// A `bone_path` stores no weighted points, so its live points are exactly the
/// authored ones and the offsets can be applied to the spec before the geometry
/// is resolved. An empty offset list returns the authored spec unchanged, which
/// keeps a deformation-free path byte- and sample-identical.
#[must_use]
pub(crate) fn offset_path_spec(spec: &PathSpec, offsets: &[Vec2]) -> PathSpec {
    if offsets.is_empty() {
        return spec.clone();
    }
    let mut cursor = 1usize;
    let segments = spec
        .segments
        .iter()
        .map(|segment| match *segment {
            PathSegment::Line { to } => {
                let live = offset_point(to, offsets, cursor);
                cursor += 1;
                PathSegment::Line { to: live }
            }
            PathSegment::Cubic {
                control1,
                control2,
                to,
            } => {
                let live1 = offset_point(control1, offsets, cursor);
                let live2 = offset_point(control2, offsets, cursor + 1);
                let live_to = offset_point(to, offsets, cursor + 2);
                cursor += 3;
                PathSegment::Cubic {
                    control1: live1,
                    control2: live2,
                    to: live_to,
                }
            }
        })
        .collect();
    PathSpec {
        start: offset_point(spec.start, offsets, 0),
        segments,
        closed: spec.closed,
    }
}
