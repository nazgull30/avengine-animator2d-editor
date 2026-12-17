//! Deterministic clip playback event emission.
//!
//! Playback is a pure function of a validated [`AnimDocument`], a clip id and
//! absolute playback clock bounds. It never mutates the document. Events are
//! emitted in stable chronological order; occurrence times are absolute clock
//! times, so a looping clip advancing across several loop periods reports each
//! wrap in one ordered batch. Sampling remains event-free.

use std::collections::BTreeMap;
use std::fmt;

use avengine_animator_schema::{AnimDocument, Clip, ClipId, EventId, EventKey};
use serde::{Deserialize, Serialize};
use crate::clip_time::source_to_playback;

/// Maximum number of events one playback call may emit.
///
/// A range that would emit more events is rejected with
/// [`PlaybackError::AdvanceTooLarge`] (or [`PlaybackError::EventLimitExceeded`]
/// for a start), never truncated. The limit bounds both allocation and the
/// number of loop wraps a caller can request without an explicit plan.
pub const MAX_PLAYBACK_EVENTS: usize = 1_000_000;

/// Largest integer loop index represented exactly by an `f64` (`2^53 - 1`).
/// Bounds beyond this are rejected rather than silently rounded.
const MAX_EXACT_LOOP_INDEX: f64 = 9_007_199_254_740_991.0;

/// Playback event emission failure. All variants are serializable for
/// WASM/MCP callers.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PlaybackError {
    /// `from_s` or `to_s` was NaN or infinite.
    NonFiniteTime,
    /// `from_s` or `to_s` was negative, or `from_s >= to_s`.
    InvalidTimeRange { from_s: f64, to_s: f64 },
    /// The requested clip id does not exist in the document.
    UnknownClip { clip: ClipId },
    /// The clip duration is non-finite or not greater than zero.
    InvalidClipDuration { clip: ClipId },
    /// An event key time is outside the clip's valid range (`[0, duration_s]`,
    /// or `[0, duration_s)` for a looping clip) or is not finite.
    InvalidEventTime { clip: ClipId, event_index: usize },
    /// A start would emit more than [`MAX_PLAYBACK_EVENTS`] events.
    EventLimitExceeded { max_events: usize },
    /// The requested forward advance would emit more than
    /// [`MAX_PLAYBACK_EVENTS`] events, or its loop index cannot be represented
    /// exactly. The call emits nothing and never truncates the event list.
    AdvanceTooLarge {
        from_s: f64,
        to_s: f64,
        max_events: usize,
    },
}

impl fmt::Display for PlaybackError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NonFiniteTime => write!(f, "playback time must be finite"),
            Self::InvalidTimeRange { from_s, to_s } => write!(
                f,
                "forward playback requires 0 <= from_s < to_s, got {from_s}..{to_s}"
            ),
            Self::UnknownClip { clip } => write!(f, "unknown clip {clip:?}"),
            Self::InvalidClipDuration { clip } => {
                write!(f, "clip {clip:?} has an invalid duration")
            }
            Self::InvalidEventTime { clip, event_index } => {
                write!(f, "clip {clip:?} event {event_index} has an invalid time")
            }
            Self::EventLimitExceeded { max_events } => {
                write!(f, "playback start exceeds the {max_events} event limit")
            }
            Self::AdvanceTooLarge {
                from_s,
                to_s,
                max_events,
            } => write!(
                f,
                "playback advance {from_s}..{to_s} exceeds the {max_events} event limit"
            ),
        }
    }
}

impl std::error::Error for PlaybackError {}

/// One emitted clip event on the absolute playback clock.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PlaybackEvent {
    /// Event id from the source [`EventKey`].
    pub id: EventId,
    /// Event payload copied from the source [`EventKey`].
    pub payload: BTreeMap<String, String>,
    /// Absolute playback clock time in seconds at which this event fires.
    pub occurrence_s: f64,
    /// Source event key time inside the clip period, in seconds.
    pub clip_time_s: f64,
    /// Index of the source key in `Clip.events`; ties are ordered by this
    /// index so ordering is stable even for unsorted documents.
    pub event_index: usize,
}

/// Ordered result of a playback start or forward advance.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EventBatch {
    pub clip: ClipId,
    /// Whether the source clip loops.
    pub looping: bool,
    /// Effective absolute playback clock before this call (`0.0` for start).
    /// For a non-looping clip, clamped to `[0, duration_s]`.
    pub from_s: f64,
    /// Effective absolute playback clock after this call. For a non-looping
    /// clip, clamped to `[0, duration_s]`; for a looping clip it is the
    /// requested absolute `to_s` and may span several periods.
    pub to_s: f64,
    /// Emitted events sorted by `(occurrence_s, event_index)`.
    pub events: Vec<PlaybackEvent>,
}

/// Playback start at absolute time zero.
///
/// Emits every event key whose source time is exactly `0.0` once, in
/// `(occurrence_s, event_index)` order. Events are not filtered by clip or
/// layer masks. A looping clip's zero-time events occur again only on later
/// wraps reported by [`advance_events`].
pub fn start_events(
    document: &AnimDocument,
    clip_id: &ClipId,
) -> Result<EventBatch, PlaybackError> {
    let clip = resolve_playback_clip(document, clip_id)?;
    let mut events: Vec<PlaybackEvent> = clip
        .events
        .iter()
        .enumerate()
        .map(|(index, event)| (index, event, source_to_playback(clip, event.time_s)))
        .filter(|(_, _, playback_s)| *playback_s == 0.0)
        .map(|(index, event, playback_s)| emit(event, index, playback_s))
        .collect();
    if events.len() > MAX_PLAYBACK_EVENTS {
        return Err(PlaybackError::EventLimitExceeded {
            max_events: MAX_PLAYBACK_EVENTS,
        });
    }
    events.sort_by(|left, right| {
        left.occurrence_s
            .total_cmp(&right.occurrence_s)
            .then_with(|| left.event_index.cmp(&right.event_index))
    });
    Ok(EventBatch {
        clip: clip.id.clone(),
        looping: clip.looping,
        from_s: 0.0,
        to_s: 0.0,
        events,
    })
}

/// Forward playback advance over the absolute half-open interval
/// `(from_s, to_s]`.
///
/// Both bounds must be finite with `0 <= from_s < to_s`. A non-looping clip
/// clamps the effective interval to `[0, duration_s]`; once the clip has
/// reached its duration, later advances emit nothing. A looping clip emits
/// each event occurrence at `event.time_s + k * duration_s` that lies strictly
/// after `from_s` and at or before `to_s`, so repeated advances and one large
/// advance across multiple wraps emit the same events in the same order
/// without duplicating boundary events. Events are sorted by
/// `(occurrence_s, event_index)`.
///
/// Returns [`PlaybackError::AdvanceTooLarge`] without emitting or truncating
/// anything when the range would exceed [`MAX_PLAYBACK_EVENTS`] events or the
/// exact loop-index range.
pub fn advance_events(
    document: &AnimDocument,
    clip_id: &ClipId,
    from_s: f64,
    to_s: f64,
) -> Result<EventBatch, PlaybackError> {
    if !from_s.is_finite() || !to_s.is_finite() {
        return Err(PlaybackError::NonFiniteTime);
    }
    if from_s < 0.0 || to_s < 0.0 || from_s >= to_s {
        return Err(PlaybackError::InvalidTimeRange { from_s, to_s });
    }
    let clip = resolve_playback_clip(document, clip_id)?;
    if clip.looping {
        advance_looping(clip, from_s, to_s)
    } else {
        advance_non_looping(clip, from_s, to_s)
    }
}

fn resolve_playback_clip<'a>(
    document: &'a AnimDocument,
    clip_id: &ClipId,
) -> Result<&'a Clip, PlaybackError> {
    let clip = document
        .clips
        .iter()
        .find(|clip| &clip.id == clip_id)
        .ok_or_else(|| PlaybackError::UnknownClip {
            clip: clip_id.clone(),
        })?;
    if !clip.duration_s.is_finite() || clip.duration_s <= 0.0 {
        return Err(PlaybackError::InvalidClipDuration {
            clip: clip.id.clone(),
        });
    }
    for (index, event) in clip.events.iter().enumerate() {
        let invalid = !event.time_s.is_finite()
            || event.time_s < 0.0
            || event.time_s > clip.duration_s
            || (clip.looping && event.time_s >= clip.duration_s);
        if invalid {
            return Err(PlaybackError::InvalidEventTime {
                clip: clip.id.clone(),
                event_index: index,
            });
        }
    }
    Ok(clip)
}

fn emit(event: &EventKey, event_index: usize, occurrence_s: f64) -> PlaybackEvent {
    PlaybackEvent {
        id: event.id.clone(),
        payload: event.payload.clone(),
        occurrence_s,
        clip_time_s: event.time_s,
        event_index,
    }
}

fn advance_non_looping(clip: &Clip, from_s: f64, to_s: f64) -> Result<EventBatch, PlaybackError> {
    let duration = clip.duration_s;
    let effective_from = from_s.min(duration);
    let effective_to = to_s.min(duration);
    let mut events = Vec::new();
    if effective_from < effective_to {
        for (index, event) in clip.events.iter().enumerate() {
            let playback_s = source_to_playback(clip, event.time_s);
            if playback_s > effective_from && playback_s <= effective_to {
                if events.len() == MAX_PLAYBACK_EVENTS {
                    return Err(PlaybackError::AdvanceTooLarge {
                        from_s,
                        to_s,
                        max_events: MAX_PLAYBACK_EVENTS,
                    });
                }
                events.push(emit(event, index, playback_s));
            }
        }
    }
    events.sort_by(|left, right| {
        left.occurrence_s
            .total_cmp(&right.occurrence_s)
            .then_with(|| left.event_index.cmp(&right.event_index))
    });
    Ok(EventBatch {
        clip: clip.id.clone(),
        looping: false,
        from_s: effective_from,
        to_s: effective_to,
        events,
    })
}

fn advance_looping(clip: &Clip, from_s: f64, to_s: f64) -> Result<EventBatch, PlaybackError> {
    let duration = clip.duration_s;
    // Plan every event's occurrence index range before allocating output so a
    // large multi-wrap advance fails atomically instead of truncating.
    let mut plan: Vec<(usize, f64, usize)> = Vec::new();
    let mut total = 0usize;
    for (index, event) in clip.events.iter().enumerate() {
        let clip_time = source_to_playback(clip, event.time_s);
        let raw_first = ((from_s - clip_time) / duration).floor() + 1.0;
        let raw_last = ((to_s - clip_time) / duration).floor();

        if raw_last.is_nan() {
            return Err(PlaybackError::AdvanceTooLarge {
                from_s,
                to_s,
                max_events: MAX_PLAYBACK_EVENTS,
            });
        }
        if raw_last.is_infinite() && raw_last.is_sign_negative() {
            continue;
        }
        if !raw_last.is_finite() {
            return Err(PlaybackError::AdvanceTooLarge {
                from_s,
                to_s,
                max_events: MAX_PLAYBACK_EVENTS,
            });
        }
        if raw_last < 0.0 {
            continue;
        }
        if raw_last > MAX_EXACT_LOOP_INDEX {
            return Err(PlaybackError::AdvanceTooLarge {
                from_s,
                to_s,
                max_events: MAX_PLAYBACK_EVENTS,
            });
        }

        let first = if raw_first.is_nan() {
            return Err(PlaybackError::AdvanceTooLarge {
                from_s,
                to_s,
                max_events: MAX_PLAYBACK_EVENTS,
            });
        } else if raw_first.is_infinite() {
            if raw_first.is_sign_negative() {
                0.0
            } else {
                return Err(PlaybackError::AdvanceTooLarge {
                    from_s,
                    to_s,
                    max_events: MAX_PLAYBACK_EVENTS,
                });
            }
        } else if raw_first < 0.0 {
            0.0
        } else {
            raw_first
        };
        if first > raw_last {
            continue;
        }
        if first > MAX_EXACT_LOOP_INDEX {
            return Err(PlaybackError::AdvanceTooLarge {
                from_s,
                to_s,
                max_events: MAX_PLAYBACK_EVENTS,
            });
        }

        let count_f = raw_last - first + 1.0;
        let remaining = MAX_PLAYBACK_EVENTS - total;
        if !count_f.is_finite() || count_f > remaining as f64 {
            return Err(PlaybackError::AdvanceTooLarge {
                from_s,
                to_s,
                max_events: MAX_PLAYBACK_EVENTS,
            });
        }
        let count = count_f as usize;
        total += count;
        plan.push((index, first, count));
    }

    let mut events = Vec::with_capacity(total);
    for (index, first, count) in plan {
        let event = &clip.events[index];
        for offset in 0..count {
            let loop_index = first + offset as f64;
            let occurrence_s = source_to_playback(clip, event.time_s) + loop_index * duration;
            if !occurrence_s.is_finite() {
                return Err(PlaybackError::AdvanceTooLarge {
                    from_s,
                    to_s,
                    max_events: MAX_PLAYBACK_EVENTS,
                });
            }
            events.push(emit(event, index, occurrence_s));
        }
    }
    events.sort_by(|left, right| {
        left.occurrence_s
            .total_cmp(&right.occurrence_s)
            .then_with(|| left.event_index.cmp(&right.event_index))
    });
    Ok(EventBatch {
        clip: clip.id.clone(),
        looping: true,
        from_s,
        to_s,
        events,
    })
}
