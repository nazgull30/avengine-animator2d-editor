//! Deterministic playback-to-source clip time remapping.
//!
//! A clip may carry an optional [`ClipTimeMap`] that reinterprets the playback
//! clock before keys, influence curves, deformation tracks and events are
//! sampled. Mapping always happens after the existing looping wrap or
//! non-looping clamp and exactly once per call, so keys keep their authored
//! source times and a nested sampling helper never applies the map twice.
//!
//! Both directions are total: a map that is absent or not well formed for the
//! clip duration maps a time to itself, which is the legacy behavior. Schema
//! validation rejects such a document, so the fallback only keeps an
//! unvalidated caller from panicking or sampling a different clip time on each
//! call.

use avengine_animator_schema::{Clip, ClipTimeMap, ClipTimePoint};

/// Source key time sampled at one already-normalized playback time.
///
/// Values outside a well-formed map's playback range clamp to its endpoints.
/// Without a clip or without a map the input is returned unchanged.
#[must_use]
pub(crate) fn source_time(clip: Option<&Clip>, time_s: f64) -> f64 {
    let normalized = crate::normalize_time(clip, time_s);
    match clip {
        Some(clip) => match clip.time_map.as_ref() {
            Some(map) => map_playback_to_source(map, clip.duration_s, normalized),
            None => normalized,
        },
        None => normalized,
    }
}

/// Playback time that reaches one authored source key time.
///
/// This is the inverse of [`source_time`] and is used by playback events, whose
/// authored keys stay on the source clock while occurrence times belong to the
/// playback clock. A clip without a well-formed map returns `source_s`.
#[must_use]
pub(crate) fn source_to_playback(clip: &Clip, source_s: f64) -> f64 {
    match clip.time_map.as_ref() {
        Some(map) => map_source_to_playback(map, clip.duration_s, source_s),
        None => source_s,
    }
}

/// Piecewise-linear interpolation of the source time at `playback_s`.
#[must_use]
pub fn map_playback_to_source(map: &ClipTimeMap, duration_s: f64, playback_s: f64) -> f64 {
    if !map.is_well_formed(duration_s) || !playback_s.is_finite() {
        return playback_s;
    }
    let points = &map.points;
    interpolate(
        points,
        playback_s,
        |point| point.playback_s,
        |point| point.source_s,
    )
}

/// Piecewise-linear inverse of [`map_playback_to_source`].
#[must_use]
pub fn map_source_to_playback(map: &ClipTimeMap, duration_s: f64, source_s: f64) -> f64 {
    if !map.is_well_formed(duration_s) || !source_s.is_finite() {
        return source_s;
    }
    let points = &map.points;
    interpolate(
        points,
        source_s,
        |point| point.source_s,
        |point| point.playback_s,
    )
}

/// Shared monotone interpolation over one axis of an ordered point list.
///
/// Exact point hits return the stored value so both endpoints are reproduced
/// bit-for-bit, and out-of-range values clamp to the nearest endpoint. The
/// caller has already checked that both axes increase strictly, so the first
/// segment whose upper bound is reached is the only possible match.
fn interpolate(
    points: &[ClipTimePoint],
    value: f64,
    lower: impl Fn(&ClipTimePoint) -> f64,
    upper: impl Fn(&ClipTimePoint) -> f64,
) -> f64 {
    let first = &points[0];
    let last = &points[points.len() - 1];
    if value <= lower(first) {
        return upper(first);
    }
    if value >= lower(last) {
        return upper(last);
    }
    for pair in points.windows(2) {
        let (start, end) = (&pair[0], &pair[1]);
        let start_lower = lower(start);
        let end_lower = lower(end);
        if value == start_lower {
            return upper(start);
        }
        if value < end_lower {
            let span = end_lower - start_lower;
            let fraction = (value - start_lower) / span;
            return upper(start) + (upper(end) - upper(start)) * fraction;
        }
        if value == end_lower {
            return upper(end);
        }
    }
    upper(last)
}
