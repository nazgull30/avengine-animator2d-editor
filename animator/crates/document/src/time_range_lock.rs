//! Authoring locks that protect keyframe times inside inclusive clip ranges.
//!
//! A document lists the ranges it protects in
//! [`AnimDocument::locked_time_ranges`]. A range is addressed by its clip and
//! its inclusive `start_s..=end_s` bounds; it stores no key addresses or
//! values. Every command is applied to a staged clone of the document; before
//! the clone is validated this module captures the set of authored transform
//! key times plus animated slot range mask key times inside each protected range
//! and compares it with the state the command produced.
//!
//! Comparing the whole in-range set instead of enumerating commands means no
//! command can reach a protected time by a side effect: inserting a key inside
//! the range, removing one, moving a key across either boundary (into or out of
//! the range) or shifting it to another in-range time changes the set and is
//! rejected. The boundaries are inclusive, so a key at exactly `start_s` or
//! `end_s` is protected. A value or interpolation edit at an already keyed
//! in-range time keeps the set unchanged, and every key outside the range stays
//! editable. A batch is a sequence of ordinary commands on one staged clone, so
//! a rejected command rolls the whole batch back and no earlier command in it
//! survives.
//!
//! [`Command::SetLockedTimeRanges`](crate::Command::SetLockedTimeRanges) is the
//! explicit lock/unlock path and is never blocked: it replaces the list as a
//! whole and an empty list unlocks every range. Locking therefore never traps a
//! document, and a caller can unlock a range, retime it and re-lock it in one
//! atomic batch. Bone and key locks stay independent: a locked bone protects its
//! whole track and a key lock protects one exact key, while a time range lock
//! protects every key time inside its bounds.

use std::collections::BTreeSet;

use avengine_animator_schema::{
    AnimDocument, ClipId, ClipMaskId, LockedTimeRange, NodeId, TransformChannel,
};

use crate::CommandError;

/// One authored key time inside a protected range.
///
/// Transform keys are addressed by node and channel; animated slot range mask
/// keys are addressed by mask id. Both are protected by the same clip range.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum KeyTime {
    Transform(NodeId, TransformChannel, u64),
    Mask(ClipMaskId, u64),
}

/// Authored key times of one protected time range.
///
/// An out-of-range or unknown clip captures the empty set, so removing that
/// clip differs from the captured state and is rejected like any other change
/// to an in-range key time.
#[derive(Clone, Debug, PartialEq)]
pub struct LockedTimeRangeState {
    range: LockedTimeRange,
    keys: BTreeSet<KeyTime>,
}

/// Whether `time_s` falls inside any protected range of `clip`.
#[must_use]
pub fn is_protected_time(document: &AnimDocument, clip: &ClipId, time_s: f64) -> bool {
    document
        .locked_time_ranges
        .iter()
        .any(|range| &range.clip == clip && range.contains(time_s))
}

/// Capture the authored key times inside every protected range before a
/// command runs.
///
/// An empty lock list returns an empty vector, which makes the post-command
/// comparison a no-op for unprotected documents.
#[must_use]
pub fn snapshot_locked_time_ranges(document: &AnimDocument) -> Vec<LockedTimeRangeState> {
    document
        .locked_time_ranges
        .iter()
        .map(|range| LockedTimeRangeState {
            range: range.clone(),
            keys: captured_times(document, range),
        })
        .collect()
}

/// Reject the staged command when it changed any protected range's key times.
///
/// The error names the first changed key in lock-list order and is
/// `invalid_argument`, so callers see the same wire code as other refused
/// authoring edits. The caller discards the staged clone, which keeps the
/// document, revision and both history stacks untouched.
pub fn ensure_locked_time_ranges_unchanged(
    document: &AnimDocument,
    before: &[LockedTimeRangeState],
) -> Result<(), CommandError> {
    for captured in before {
        let current = captured_times(document, &captured.range);
        if current != captured.keys {
            let changed = captured
                .keys
                .symmetric_difference(&current)
                .next()
                .map(|key| match key {
                    KeyTime::Transform(node, channel, bits) => {
                        format!("{}:{:?}@{}", node.as_str(), channel, f64::from_bits(*bits))
                    }
                    KeyTime::Mask(mask, bits) => {
                        format!("clip_mask {}@{}", mask.as_str(), f64::from_bits(*bits))
                    }
                })
                .unwrap_or_else(|| "key time".to_owned());
            return Err(CommandError::invalid_argument(format!(
                "keyframe {changed} is inside locked time range {}..={} of clip {}; unlock it with set_locked_time_ranges before inserting, moving or removing it",
                captured.range.start_s,
                captured.range.end_s,
                captured.range.clip.as_str()
            )));
        }
    }
    Ok(())
}

/// Replace the whole time range lock list.
///
/// Every entry must name an existing clip and an inclusive interval inside that
/// clip's duration with `start_s <= end_s`, and the same clip and interval may
/// appear only once. An empty list unlocks every range. Supplied order is kept,
/// so `set_locked_time_ranges` output round-trips exactly.
pub(crate) fn set_locked_time_ranges(
    document: &mut AnimDocument,
    ranges: Vec<LockedTimeRange>,
) -> Result<(), CommandError> {
    let mut seen: Vec<String> = Vec::with_capacity(ranges.len());
    for range in &ranges {
        let clip = document
            .clips
            .iter()
            .find(|clip| clip.id == range.clip)
            .ok_or_else(|| CommandError::unknown_id("clip", range.clip.as_str()))?;
        if !range.start_s.is_finite() || !range.end_s.is_finite() {
            return Err(CommandError::invalid_argument(
                "locked time range bounds must be finite",
            ));
        }
        if range.start_s < 0.0 || range.start_s > range.end_s || range.end_s > clip.duration_s {
            return Err(CommandError::invalid_argument(format!(
                "locked time range {}..={} of clip {} must satisfy 0.0 <= start_s <= end_s <= {}",
                range.start_s,
                range.end_s,
                range.clip.as_str(),
                clip.duration_s
            )));
        }
        let description = describe(range);
        if seen.contains(&description) {
            return Err(CommandError::invalid_argument(format!(
                "set_locked_time_ranges repeats range {description}"
            )));
        }
        seen.push(description);
    }
    document.locked_time_ranges = ranges;
    Ok(())
}

fn describe(range: &LockedTimeRange) -> String {
    format!(
        "{}@{}..={}",
        range.clip.as_str(),
        range.start_s,
        range.end_s
    )
}

fn captured_times(document: &AnimDocument, range: &LockedTimeRange) -> BTreeSet<KeyTime> {
    let Some(clip) = document.clips.iter().find(|clip| clip.id == range.clip) else {
        return BTreeSet::new();
    };
    let mut keys = BTreeSet::new();
    for track in &clip.transform_tracks {
        for key in &track.translation {
            if range.contains(key.time_s) {
                keys.insert(KeyTime::Transform(
                    track.node.clone(),
                    TransformChannel::Translation,
                    key.time_s.to_bits(),
                ));
            }
        }
        for key in &track.rotation {
            if range.contains(key.time_s) {
                keys.insert(KeyTime::Transform(
                    track.node.clone(),
                    TransformChannel::Rotation,
                    key.time_s.to_bits(),
                ));
            }
        }
        for key in &track.scale {
            if range.contains(key.time_s) {
                keys.insert(KeyTime::Transform(
                    track.node.clone(),
                    TransformChannel::Scale,
                    key.time_s.to_bits(),
                ));
            }
        }
        for key in &track.shear {
            if range.contains(key.time_s) {
                keys.insert(KeyTime::Transform(
                    track.node.clone(),
                    TransformChannel::Shear,
                    key.time_s.to_bits(),
                ));
            }
        }
    }
    for mask in &document.slot_range_masks {
        for track in &mask.clip_tracks {
            if track.clip != range.clip {
                continue;
            }
            for key in &track.keys {
                if range.contains(key.time_s) {
                    keys.insert(KeyTime::Mask(mask.id.clone(), key.time_s.to_bits()));
                }
            }
        }
    }
    keys
}
