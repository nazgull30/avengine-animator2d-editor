//! Authoring locks that protect individual transform keyframes.
//!
//! A document lists the keys it protects in [`AnimDocument::locked_keys`]. A
//! locked key is addressed by clip, node, channel and exact `time_s`, the same
//! address a keyframe command uses, so a lock names one key inside a track that
//! otherwise stays editable. Every command is applied to a staged clone of the
//! document; before the clone is validated this module compares each protected
//! key's value and interpolation with the state it had before the command.
//!
//! Comparing the whole key instead of enumerating commands means no command can
//! reach a locked key by a side effect: an overwrite, a move or a removal, a
//! clip-wide procedural bake, or a whole `replace_document`. A batch is a
//! sequence of ordinary commands on one staged clone, so a rejected command
//! rolls the whole batch back and no earlier command in it survives.
//!
//! [`Command::SetLockedKeys`](crate::Command::SetLockedKeys) is the explicit
//! lock/unlock path and is never blocked: it replaces the list as a whole and an
//! empty list unlocks every key. Locking therefore never traps a document, and
//! a caller can unlock a key, edit it and re-lock it in one atomic batch.
//! Bone locks stay independent: a locked bone protects its whole track, while a
//! key lock protects only that key even when its bone is unlocked.

use avengine_animator_schema::{
    AnimDocument, LockedColorKey, LockedKey, ScalarKey, SlotColorKey, TransformChannel, Vec2Key,
};

use crate::{CommandError, check_node_exists};

/// Captured authored value of one protected key.
#[derive(Clone, Debug, PartialEq)]
enum LockedKeyValue {
    Scalar(ScalarKey),
    Vec2(Vec2Key),
}

/// Authored state of one protected key.
///
/// A missing key is captured as `None`, so a removal differs from the captured
/// state and is rejected like a changed value or interpolation.
#[derive(Clone, Debug, PartialEq)]
pub struct LockedKeyState {
    key: LockedKey,
    value: Option<LockedKeyValue>,
}

/// Whether `key` is currently protected by the document's key lock list.
#[must_use]
pub fn is_locked_key(document: &AnimDocument, key: &LockedKey) -> bool {
    document.locked_keys.iter().any(|entry| entry == key)
}

/// Capture the authored value of every protected key before a command runs.
///
/// An empty lock list returns an empty vector, which makes the post-command
/// comparison a no-op for unprotected documents.
#[must_use]
pub fn snapshot_locked_keys(document: &AnimDocument) -> Vec<LockedKeyState> {
    document
        .locked_keys
        .iter()
        .map(|key| LockedKeyState {
            key: key.clone(),
            value: captured_key(document, key),
        })
        .collect()
}

/// Reject the staged command when it changed any protected key.
///
/// The error names the first changed key in lock-list order and is
/// `invalid_argument`, so callers see the same wire code as other refused
/// authoring edits. The caller discards the staged clone, which keeps the
/// document, revision and both history stacks untouched.
pub fn ensure_locked_keys_unchanged(
    document: &AnimDocument,
    before: &[LockedKeyState],
) -> Result<(), CommandError> {
    for captured in before {
        if captured_key(document, &captured.key) != captured.value {
            return Err(CommandError::invalid_argument(format!(
                "keyframe {} is locked; unlock it with set_locked_keys before editing",
                describe(&captured.key)
            )));
        }
    }
    Ok(())
}

/// Replace the whole key lock list.
///
/// Every entry must name an existing clip, an existing node and an existing key
/// at that clip, node, channel and exact time, and may appear only once. An
/// empty list unlocks every key. Supplied order is kept, so `set_locked_keys`
/// output round-trips exactly.
pub(crate) fn set_locked_keys(
    document: &mut AnimDocument,
    keys: Vec<LockedKey>,
) -> Result<(), CommandError> {
    let mut seen: Vec<String> = Vec::with_capacity(keys.len());
    for key in &keys {
        let description = describe(key);
        if !document.clips.iter().any(|clip| &clip.id == &key.clip) {
            return Err(CommandError::unknown_id("clip", key.clip.as_str()));
        }
        check_node_exists(document, &key.node)?;
        if captured_key(document, key).is_none() {
            return Err(CommandError::unknown_id("keyframe", &description));
        }
        if seen.contains(&description) {
            return Err(CommandError::invalid_argument(format!(
                "set_locked_keys repeats keyframe {description}"
            )));
        }
        seen.push(description);
    }
    document.locked_keys = keys;
    Ok(())
}

fn describe(key: &LockedKey) -> String {
    format!(
        "{}:{}:{:?}@{}",
        key.clip.as_str(),
        key.node.as_str(),
        key.channel,
        key.time_s
    )
}

fn captured_key(document: &AnimDocument, key: &LockedKey) -> Option<LockedKeyValue> {
    let clip = document.clips.iter().find(|clip| clip.id == key.clip)?;
    let track = clip
        .transform_tracks
        .iter()
        .find(|track| track.node == key.node)?;
    match key.channel {
        TransformChannel::Rotation => track
            .rotation
            .iter()
            .find(|entry| entry.time_s == key.time_s)
            .cloned()
            .map(LockedKeyValue::Scalar),
        TransformChannel::Translation => track
            .translation
            .iter()
            .find(|entry| entry.time_s == key.time_s)
            .cloned()
            .map(LockedKeyValue::Vec2),
        TransformChannel::Scale => track
            .scale
            .iter()
            .find(|entry| entry.time_s == key.time_s)
            .cloned()
            .map(LockedKeyValue::Vec2),
        TransformChannel::Shear => track
            .shear
            .iter()
            .find(|entry| entry.time_s == key.time_s)
            .cloned()
            .map(LockedKeyValue::Vec2),
    }
}

/// Authored state of one protected slot tint key.
///
/// A missing key is captured as `None`, so a removal differs from the captured
/// state and is rejected like a changed color or interpolation.
#[derive(Clone, Debug, PartialEq)]
pub struct LockedColorKeyState {
    key: LockedColorKey,
    value: Option<SlotColorKey>,
}

/// Capture the authored value of every protected slot tint key.
///
/// An empty lock list returns an empty vector, which makes the post-command
/// comparison a no-op for documents that lock no tint key.
#[must_use]
pub fn snapshot_locked_color_keys(document: &AnimDocument) -> Vec<LockedColorKeyState> {
    document
        .locked_color_keys
        .iter()
        .map(|key| LockedColorKeyState {
            key: key.clone(),
            value: captured_color_key(document, key),
        })
        .collect()
}

/// Reject the staged command when it changed any protected slot tint key.
///
/// The error names the first changed key in lock-list order and is
/// `invalid_argument`, so callers see the same wire code as other refused
/// authoring edits. The caller discards the staged clone, which keeps the
/// document, revision and both history stacks untouched.
pub fn ensure_locked_color_keys_unchanged(
    document: &AnimDocument,
    before: &[LockedColorKeyState],
) -> Result<(), CommandError> {
    for captured in before {
        if captured_color_key(document, &captured.key) != captured.value {
            return Err(CommandError::invalid_argument(format!(
                "slot tint keyframe {} is locked; unlock it with set_locked_color_keys before editing",
                describe_color_key(&captured.key)
            )));
        }
    }
    Ok(())
}

/// Replace the whole slot tint key lock list.
///
/// Every entry must name an existing clip and slot and an existing key of that
/// slot's track for the addressed layer at the exact time, and may appear only
/// once. An empty list unlocks every slot tint key. Supplied order is kept, so
/// `set_locked_color_keys` output round-trips exactly.
pub(crate) fn set_locked_color_keys(
    document: &mut AnimDocument,
    keys: Vec<LockedColorKey>,
) -> Result<(), CommandError> {
    let mut seen: Vec<String> = Vec::with_capacity(keys.len());
    for key in &keys {
        let description = describe_color_key(key);
        if !document.clips.iter().any(|clip| &clip.id == &key.clip) {
            return Err(CommandError::unknown_id("clip", key.clip.as_str()));
        }
        if !document.slots.iter().any(|slot| &slot.id == &key.slot) {
            return Err(CommandError::unknown_id("slot", key.slot.as_str()));
        }
        if captured_color_key(document, key).is_none() {
            return Err(CommandError::unknown_id("slot tint keyframe", &description));
        }
        if seen.contains(&description) {
            return Err(CommandError::invalid_argument(format!(
                "set_locked_color_keys repeats slot tint keyframe {description}"
            )));
        }
        seen.push(description);
    }
    document.locked_color_keys = keys;
    Ok(())
}

fn describe_color_key(key: &LockedColorKey) -> String {
    format!(
        "{}:{}:{:?}@{}",
        key.clip.as_str(),
        key.slot.as_str(),
        key.layer,
        key.time_s
    )
}

fn captured_color_key(document: &AnimDocument, key: &LockedColorKey) -> Option<SlotColorKey> {
    let clip = document.clips.iter().find(|clip| clip.id == key.clip)?;
    clip.color_tracks
        .iter()
        .find(|track| track.slot == key.slot && track.layer == key.layer)?
        .keys
        .iter()
        .find(|entry| entry.time_s == key.time_s)
        .copied()
}
