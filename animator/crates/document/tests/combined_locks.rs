//! Combined authoring-lock tests: bone, track, key and time range locks stack
//! independently, so unlocking one gate leaves the others protecting the same
//! authored state, and a bulk command that mixes an unlock with a refused edit
//! rolls back atomically without entering history.
//!
//! Order of the guards inside one command is bone, track, key, then time range,
//! because that is the order the staged clone is compared against. Each test
//! therefore names the guard it expects to refuse the edit and unlocks the
//! earlier ones first.

use avengine_animator_document::{
    Command, DocumentStore, EditAuthor, ErrorCode, KeyValue, TransformChannel,
};
use avengine_animator_schema::{
    AnimDocument, ClipId, Interpolation, LockedKey, LockedTimeRange, LockedTrack, NodeId,
};

const ORBIT_JSON: &str = include_str!("../../../editor/demo/orbit.json");
const CLIP: &str = "wave";
/// An existing `chest` rotation key time that both a key lock and the time
/// range lock protect.
const PROTECTED_TIME: f64 = 0.5;
/// An existing `chest` rotation key time outside every range the tests lock.
const FREE_TIME: f64 = 1.75;

fn orbit_document() -> AnimDocument {
    AnimDocument::from_json(ORBIT_JSON).expect("orbit fixture is valid")
}

fn node(id: &str) -> NodeId {
    NodeId::from(id)
}

fn clip(id: &str) -> ClipId {
    ClipId::from(id)
}

fn lock_bones(nodes: &[&str]) -> Command {
    Command::SetLockedBones {
        nodes: nodes.iter().map(|id| node(id)).collect(),
    }
}

fn lock_tracks(tracks: &[&str]) -> Command {
    Command::SetLockedTracks {
        tracks: tracks
            .iter()
            .map(|id| LockedTrack {
                clip: clip(CLIP),
                node: node(id),
            })
            .collect(),
    }
}

fn lock_keys(entries: &[(&str, f64)]) -> Command {
    Command::SetLockedKeys {
        keys: entries
            .iter()
            .map(|(id, time_s)| LockedKey {
                clip: clip(CLIP),
                node: node(id),
                channel: TransformChannel::Rotation,
                time_s: *time_s,
            })
            .collect(),
    }
}

fn lock_range(start_s: f64, end_s: f64) -> Command {
    Command::SetLockedTimeRanges {
        ranges: vec![LockedTimeRange {
            clip: clip(CLIP),
            start_s,
            end_s,
        }],
    }
}

fn set_rotation(target: &str, time_s: f64, value: f64) -> Command {
    Command::SetKeyframe {
        clip: clip(CLIP),
        node: node(target),
        channel: TransformChannel::Rotation,
        time_s,
        value: KeyValue::Scalar(value),
        interpolation: Interpolation::Linear,
    }
}

fn remove_rotation(target: &str, time_s: f64) -> Command {
    Command::RemoveKeyframe {
        clip: clip(CLIP),
        node: node(target),
        channel: TransformChannel::Rotation,
        time_s,
    }
}

fn rotation_value(store: &DocumentStore, target: &str, time_s: f64) -> Option<f64> {
    store
        .document()
        .clips
        .iter()
        .find(|entry| entry.id.as_str() == CLIP)
        .and_then(|entry| {
            entry
                .transform_tracks
                .iter()
                .find(|entry| entry.node == node(target))
        })
        .and_then(|track| {
            track
                .rotation
                .iter()
                .find(|key| key.time_s == time_s)
                .map(|key| key.value)
        })
}

/// Lock a track and, independently, one key of the same track.
fn store_with_track_and_key_locks() -> DocumentStore {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    store
        .apply(0, lock_tracks(&["chest"]))
        .expect("track lock accepted");
    store
        .apply(1, lock_keys(&[("chest", PROTECTED_TIME)]))
        .expect("key lock accepted");
    store
}

#[test]
fn unlocking_a_track_keeps_an_independently_locked_key_protected() {
    let mut store = store_with_track_and_key_locks();
    assert_eq!(store.revision(), 2);

    assert_eq!(
        store
            .apply(2, lock_tracks(&[]))
            .expect("explicit track unlock is accepted"),
        3
    );
    let before = store.snapshot();
    let protected_value = rotation_value(&store, "chest", PROTECTED_TIME).expect("key exists");

    for command in [
        set_rotation("chest", PROTECTED_TIME, protected_value + 0.5),
        remove_rotation("chest", PROTECTED_TIME),
        Command::MoveKeyframe {
            clip: clip(CLIP),
            node: node("chest"),
            channel: TransformChannel::Rotation,
            from_time_s: PROTECTED_TIME,
            to_time_s: 0.3,
        },
    ] {
        let error = store
            .apply(3, command)
            .expect_err("the unlocked track still holds a locked key");
        assert_eq!(error.code, ErrorCode::InvalidArgument);
        assert!(
            error.message.contains("locked") && error.message.contains("set_locked_keys"),
            "{}",
            error.message
        );
        assert_eq!(store.revision(), 3);
        assert_eq!(store.document(), &before.document);
    }

    // Another key of the same, now unlocked track stays editable.
    assert_eq!(
        store
            .apply(3, set_rotation("chest", FREE_TIME, 0.4))
            .expect("an unlocked key of the unlocked track accepts edits"),
        4
    );
    assert_eq!(rotation_value(&store, "chest", FREE_TIME), Some(0.4));
}

#[test]
fn bulk_unlock_and_refused_edit_rolls_back_atomically() {
    let mut store = store_with_track_and_key_locks();
    let before = store.snapshot();

    // The batch unlocks the track first, so the failed step is the key guard.
    let error = store
        .apply(
            2,
            Command::Batch {
                commands: vec![
                    lock_tracks(&[]),
                    set_rotation("chest", PROTECTED_TIME, 2.0),
                    set_rotation("chest", PROTECTED_TIME, 3.0),
                ],
            },
        )
        .expect_err("a batch that unlocks a track cannot rewrite a locked key");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(store.revision(), 2);
    assert_eq!(store.document(), &before.document);
    assert_eq!(store.snapshot(), before);

    // No partial step entered history: one undo removes only the key lock,
    // and one redo restores it.
    assert_eq!(store.undo(2).expect("undo the key lock"), 3);
    assert!(store.document().locked_keys.is_empty());
    assert_eq!(store.document().locked_tracks.len(), 1);
    assert_eq!(store.redo(3).expect("redo the key lock"), 4);
    assert_eq!(store.document(), &before.document);
    let revision = store.revision();

    // Unlocking the key in the same batch makes the whole bulk edit commit as
    // one revision and one undo step.
    let revision = store
        .apply(
            revision,
            Command::Batch {
                commands: vec![
                    lock_tracks(&[]),
                    lock_keys(&[]),
                    set_rotation("chest", PROTECTED_TIME, 2.0),
                    set_rotation("chest", FREE_TIME, 2.5),
                ],
            },
        )
        .expect("unlocking both gates lets the bulk edit commit");
    assert_eq!(revision, 5);
    assert_eq!(rotation_value(&store, "chest", PROTECTED_TIME), Some(2.0));
    assert_eq!(rotation_value(&store, "chest", FREE_TIME), Some(2.5));
    assert_eq!(store.undo(5).expect("one undo reverts the batch"), 6);
    assert_eq!(store.document(), &before.document);
}

#[test]
fn overlapping_bone_track_key_and_range_locks_stack_independently() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    for (revision, command) in [
        lock_bones(&["chest"]),
        lock_tracks(&["chest"]),
        lock_keys(&[("chest", PROTECTED_TIME)]),
        lock_range(0.25, PROTECTED_TIME),
    ]
    .into_iter()
    .enumerate()
    {
        let expected = u64::try_from(revision).expect("small index") + 1;
        assert_eq!(
            store.apply(expected - 1, command).expect("lock accepted"),
            expected
        );
    }
    let mut revision = store.revision();
    let before = store.snapshot();

    // Refusals in guard order, each naming its own gate.
    for (command, expected) in [
        (set_rotation("chest", PROTECTED_TIME, 5.0), "set_locked_bones"),
        (remove_rotation("chest", PROTECTED_TIME), "set_locked_bones"),
    ] {
        let error = store.apply(revision, command).expect_err("bone lock refuses");
        assert_eq!(error.code, ErrorCode::InvalidArgument);
        assert!(
            error.message.contains(expected),
            "{}",
            error.message
        );
    }
    assert_eq!(store.snapshot(), before);

    // Drop the bone lock: the track lock now refuses the same edit.
    revision = store
        .apply(revision, lock_bones(&[]))
        .expect("bone unlock accepted");
    let error = store
        .apply(revision, set_rotation("chest", PROTECTED_TIME, 5.0))
        .expect_err("track lock refuses");
    assert!(error.message.contains("set_locked_tracks"), "{}", error.message);

    // Drop the track lock: the key lock refuses the same edit.
    revision = store
        .apply(revision, lock_tracks(&[]))
        .expect("track unlock accepted");
    let error = store
        .apply(revision, set_rotation("chest", PROTECTED_TIME, 5.0))
        .expect_err("key lock refuses");
    assert!(error.message.contains("set_locked_keys"), "{}", error.message);

    // The range guard protects a time that has no key of its own yet, so a
    // value edit cannot be mistaken for an accepted in-range rewrite.
    let error = store
        .apply(revision, set_rotation("chest", 0.4, 5.0))
        .expect_err("time range lock refuses an in-range insertion");
    assert!(
        error.message.contains("set_locked_time_ranges"),
        "{}",
        error.message
    );

    // Drop the key lock: the key is editable, the range still refuses to move
    // it across either bound, and a value edit at its in-range time is accepted.
    revision = store
        .apply(revision, lock_keys(&[]))
        .expect("key unlock accepted");
    let error = store
        .apply(
            revision,
            Command::MoveKeyframe {
                clip: clip(CLIP),
                node: node("chest"),
                channel: TransformChannel::Rotation,
                from_time_s: PROTECTED_TIME,
                to_time_s: 0.9,
            },
        )
        .expect_err("time range lock refuses leaving the range");
    assert!(
        error.message.contains("set_locked_time_ranges"),
        "{}",
        error.message
    );
    revision = store
        .apply(revision, set_rotation("chest", PROTECTED_TIME, 1.25))
        .expect("a value edit at an already keyed in-range time is accepted");
    assert_eq!(rotation_value(&store, "chest", PROTECTED_TIME), Some(1.25));

    // The stale time range lock still protects insertion inside the range.
    let error = store
        .apply(revision, set_rotation("chest", 0.4, 1.0))
        .expect_err("time range lock refuses an in-range insertion");
    assert!(
        error.message.contains("set_locked_time_ranges"),
        "{}",
        error.message
    );

    // An invalid range is refused before it can replace the list, so the
    // protection of `PROTECTED_TIME` survives a rejected unlock attempt.
    let error = store
        .apply(revision, lock_range(0.5, 0.25))
        .expect_err("a reversed range is refused");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    revision = store
        .apply(revision, Command::SetLockedTimeRanges { ranges: Vec::new() })
        .expect("range unlock accepted");
    revision = store
        .apply(revision, set_rotation("chest", 0.4, 1.0))
        .expect("no gate protects the time any more");
    assert_eq!(rotation_value(&store, "chest", 0.4), Some(1.0));
    assert_eq!(revision, store.revision());
}

#[test]
fn combined_locks_keep_typed_authorship_of_accepted_edits() {
    let mut store = store_with_track_and_key_locks();
    assert_eq!(store.current_author(), Some(EditAuthor::Human));

    store
        .apply_as(2, lock_tracks(&[]), EditAuthor::Human)
        .expect("track unlock is attributed");
    assert_eq!(store.current_author(), Some(EditAuthor::Human));

    let before = store.snapshot();
    let error = store
        .apply_as(
            3,
            set_rotation("chest", PROTECTED_TIME, 0.1),
            EditAuthor::Agent,
        )
        .expect_err("refused edit records nothing");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(store.snapshot(), before);
    assert_eq!(store.current_author(), Some(EditAuthor::Human));

    store
        .apply_as(3, set_rotation("chest", FREE_TIME, 0.2), EditAuthor::Agent)
        .expect("an unlocked key accepts the edit");
    assert_eq!(store.current_author(), Some(EditAuthor::Agent));
    store.undo(4).expect("undo the attributed edit");
    assert_eq!(store.current_author(), Some(EditAuthor::Human));
}
