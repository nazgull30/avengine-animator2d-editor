//! Track-lock command tests: one protected clip track rejects direct, bulk and
//! whole-document replacement edits atomically, other tracks stay editable,
//! explicit unlocking stays possible, and every accepted edit keeps its typed
//! authorship.
//!
//! A track lock is keyed by `(clip, node)` and protects only that
//! `NodeTransformTrack`. It therefore needs no bone lock and must not stop an
//! edit to another node of the same clip or to the same node in another clip.

use avengine_animator_document::{
    Command, DocumentStore, EditAuthor, ErrorCode, KeyValue, TransformChannel,
};
use avengine_animator_schema::{
    AnimDocument, ClipId, Interpolation, LockedTrack, NodeId, SCHEMA_VERSION_V4,
};

const ORBIT_JSON: &str = include_str!("../../../editor/demo/orbit.json");
const CLIP: &str = "wave";

fn orbit_document() -> AnimDocument {
    AnimDocument::from_json(ORBIT_JSON).expect("orbit fixture is valid")
}

fn node(id: &str) -> NodeId {
    NodeId::from(id)
}

fn clip(id: &str) -> ClipId {
    ClipId::from(id)
}

fn track_pair(clip_id: &str, node_id: &str) -> LockedTrack {
    LockedTrack {
        clip: clip(clip_id),
        node: node(node_id),
    }
}

fn lock(tracks: &[(&str, &str)]) -> Command {
    Command::SetLockedTracks {
        tracks: tracks
            .iter()
            .map(|(clip_id, node_id)| track_pair(clip_id, node_id))
            .collect(),
    }
}

fn set_rotation(clip_id: &str, target: &str, time_s: f64, value: f64) -> Command {
    Command::SetKeyframe {
        clip: clip(clip_id),
        node: node(target),
        channel: TransformChannel::Rotation,
        time_s,
        value: KeyValue::Scalar(value),
        interpolation: Interpolation::Linear,
    }
}

fn set_cubic_rotation(clip_id: &str, target: &str, time_s: f64, value: f64) -> Command {
    Command::SetKeyframe {
        clip: clip(clip_id),
        node: node(target),
        channel: TransformChannel::Rotation,
        time_s,
        value: KeyValue::Scalar(value),
        interpolation: Interpolation::CubicBezier {
            control1: avengine_animator_schema::Vec2::new(0.25, 0.0),
            control2: avengine_animator_schema::Vec2::new(0.75, 1.0),
        },
    }
}

fn bake_procedural(clip_id: &str, start_s: f64, end_s: f64) -> Command {
    Command::BakeProceduralMotion {
        clip: clip(clip_id),
        start_s,
        end_s,
        tolerance: 1e-3,
        samples_per_span: 8,
    }
}

fn remove_rotation(clip_id: &str, target: &str, time_s: f64) -> Command {
    Command::RemoveKeyframe {
        clip: clip(clip_id),
        node: node(target),
        channel: TransformChannel::Rotation,
        time_s,
    }
}

fn first_rotation_time(store: &DocumentStore, clip_id: &str, target: &str) -> f64 {
    store
        .document()
        .clips
        .iter()
        .find(|entry| entry.id.as_str() == clip_id)
        .and_then(|entry| {
            entry
                .transform_tracks
                .iter()
                .find(|entry| entry.node == node(target))
        })
        .and_then(|track| track.rotation.first())
        .map_or_else(
            || panic!("{target} has no rotation key in {clip_id}"),
            |key| key.time_s,
        )
}

fn rotation_key_count(store: &DocumentStore, clip_id: &str, target: &str) -> usize {
    // The fixtures never key 0.3, so this counts the edits these tests make
    // without depending on each track's authored key count.
    store
        .document()
        .clips
        .iter()
        .find(|entry| entry.id.as_str() == clip_id)
        .and_then(|entry| {
            entry
                .transform_tracks
                .iter()
                .find(|entry| entry.node == node(target))
        })
        .map_or(0, |track| {
            track
                .rotation
                .iter()
                .filter(|key| key.time_s == 0.3)
                .count()
        })
}

/// A store that owns a second clip cloned from `wave` before any lock is set.
fn store_with_two_clips() -> DocumentStore {
    let mut document = orbit_document();
    let mut second = document
        .clips
        .iter()
        .find(|entry| entry.id.as_str() == CLIP)
        .expect("wave clip exists")
        .clone();
    second.id = clip("wave2");
    second.name = "Wave copy".to_owned();
    document.clips.push(second);
    DocumentStore::new(document).expect("two clips validate")
}

#[test]
fn locked_track_rejects_direct_edits_without_touching_any_state() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    assert_eq!(
        store
            .apply(0, lock(&[(CLIP, "chest")]))
            .expect("lock accepted"),
        1
    );
    let before = store.snapshot();
    let key_time = first_rotation_time(&store, CLIP, "chest");
    let key_count = rotation_key_count(&store, CLIP, "chest");

    for command in [
        set_rotation(CLIP, "chest", 0.3, 0.5),
        remove_rotation(CLIP, "chest", key_time),
    ] {
        let error = store
            .apply(1, command)
            .expect_err("locked track refuses direct edits");
        assert_eq!(error.code, ErrorCode::InvalidArgument);
        assert!(error.message.contains("chest"), "{}", error.message);
        assert!(error.message.contains(CLIP), "{}", error.message);
        assert_eq!(store.revision(), 1);
        assert_eq!(store.document(), &before.document);
        assert_eq!(rotation_key_count(&store, CLIP, "chest"), key_count);
    }

    // Neither refusal entered history: one undo removes only the lock.
    assert_eq!(store.undo(1).expect("undo of the accepted lock"), 2);
    assert!(store.document().locked_tracks.is_empty());
    assert_eq!(store.document(), &orbit_document());
}

#[test]
fn a_batch_with_one_locked_track_edit_rolls_back_every_command() {
    let mut store = store_with_two_clips();
    store
        .apply(0, lock(&[(CLIP, "chest")]))
        .expect("lock accepted");
    let before = store.snapshot();

    let error = store
        .apply(
            1,
            Command::Batch {
                commands: vec![
                    set_rotation(CLIP, "head", 0.3, 0.3),
                    set_rotation(CLIP, "chest", 0.3, 0.5),
                ],
            },
        )
        .expect_err("a locked command rejects the whole batch");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(store.revision(), 1);
    assert_eq!(store.document(), &before.document);
    assert_eq!(rotation_key_count(&store, CLIP, "head"), 0);
    assert_eq!(rotation_key_count(&store, CLIP, "chest"), 0);
    assert!(
        store.undo(1).is_ok(),
        "history holds only the accepted lock"
    );
}

#[test]
fn other_nodes_and_other_clips_stay_editable() {
    let mut store = store_with_two_clips();
    store
        .apply(0, lock(&[(CLIP, "chest")]))
        .expect("lock accepted");

    store
        .apply(1, set_rotation(CLIP, "head", 0.3, 0.3))
        .expect("another node in the same clip stays editable");
    store
        .apply(2, set_rotation("wave2", "chest", 0.3, 0.4))
        .expect("the same node in another clip stays editable");
    assert_eq!(rotation_key_count(&store, CLIP, "head"), 1);
    assert_eq!(rotation_key_count(&store, "wave2", "chest"), 1);

    let error = store
        .apply(3, set_rotation(CLIP, "chest", 0.3, 0.5))
        .expect_err("the locked pair itself stays protected");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
}

#[test]
fn clip_wide_commands_cannot_rewrite_a_locked_track() {
    let mut store = store_with_two_clips();
    store
        .apply(0, set_cubic_rotation(CLIP, "chest", 0.3, 0.4))
        .expect("cubic key accepted before locking");
    store
        .apply(1, lock(&[(CLIP, "chest")]))
        .expect("lock accepted");
    let before = store.snapshot();

    let error = store
        .apply(2, bake_procedural(CLIP, 0.25, 0.5))
        .expect_err("bake re-authors the locked chest segment");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(store.document(), &before.document);

    // The same bake in the unlocked second clip is an ordinary accepted bulk
    // edit, so the guard is scoped to the locked pair.
    store
        .apply(2, bake_procedural("wave2", 0.25, 0.5))
        .expect("the unlocked clip still accepts a bulk edit");
}

#[test]
fn unlocking_editing_and_relocking_in_one_batch_commit_as_one_revision() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    store
        .apply(0, lock(&[(CLIP, "chest")]))
        .expect("lock accepted");
    let revision = store
        .apply(
            1,
            Command::Batch {
                commands: vec![
                    lock(&[]),
                    set_rotation(CLIP, "chest", 0.3, 0.5),
                    lock(&[(CLIP, "chest")]),
                ],
            },
        )
        .expect("guards read the staged clone");
    assert_eq!(revision, 2);
    assert_eq!(rotation_key_count(&store, CLIP, "chest"), 1);
    assert_eq!(
        store.document().locked_tracks,
        vec![track_pair(CLIP, "chest")]
    );
    assert!(
        store
            .apply(2, set_rotation(CLIP, "chest", 0.5, 0.1))
            .is_err()
    );

    store.undo(2).expect("undo the whole batch");
    assert_eq!(
        store.document().locked_tracks,
        vec![track_pair(CLIP, "chest")]
    );
    assert_eq!(rotation_key_count(&store, CLIP, "chest"), 0);
    store.redo(3).expect("redo the whole batch");
    assert_eq!(rotation_key_count(&store, CLIP, "chest"), 1);
}

#[test]
fn replace_document_cannot_bypass_a_locked_track() {
    let mut store = store_with_two_clips();
    store
        .apply(0, lock(&[(CLIP, "chest")]))
        .expect("lock accepted");
    let before = store.snapshot();

    // The replacement both removes the lock and adds a key to the protected
    // track, which is the same bypass the bone locks reject.
    let mut replacement = store.document().clone();
    replacement.locked_tracks.clear();
    replacement
        .clips
        .iter_mut()
        .find(|entry| entry.id.as_str() == CLIP)
        .expect("wave clip exists")
        .transform_tracks
        .iter_mut()
        .find(|entry| entry.node == node("chest"))
        .expect("chest track exists")
        .rotation
        .first_mut()
        .expect("chest track has keys")
        .value += 0.1;
    let error = store
        .apply(
            1,
            Command::ReplaceDocument {
                document: replacement,
            },
        )
        .expect_err("unlocking and editing in one replacement is a bypass");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(store.document(), &before.document);

    // Editing another clip track while keeping the lock is an ordinary
    // accepted replacement.
    let mut other_track = before.document.clone();
    other_track
        .clips
        .iter_mut()
        .find(|entry| entry.id.as_str() == "wave2")
        .expect("wave2 clip exists")
        .transform_tracks
        .iter_mut()
        .find(|entry| entry.node == node("chest"))
        .expect("chest track exists")
        .rotation
        .first_mut()
        .expect("chest track has keys")
        .value += 0.1;
    store
        .apply(
            1,
            Command::ReplaceDocument {
                document: other_track,
            },
        )
        .expect("a replacement that leaves the locked track untouched is accepted");

    // Unlocking alone stays possible, and only then does the same replacement
    // become an ordinary accepted edit.
    let mut unlocked = store.document().clone();
    unlocked.locked_tracks.clear();
    store
        .apply(2, Command::ReplaceDocument { document: unlocked })
        .expect("a replacement that only unlocks is accepted");
    assert!(store.document().locked_tracks.is_empty());
    store
        .apply(3, set_rotation(CLIP, "chest", 0.75, 0.2))
        .expect("the track is editable after an explicit unlock");
}

#[test]
fn set_locked_tracks_rejects_unknown_and_repeated_tracks() {
    let mut store = store_with_two_clips();
    let error = store
        .apply(0, lock(&[("missing", "chest")]))
        .expect_err("unknown clip");
    assert_eq!(error.code, ErrorCode::UnknownId);
    let error = store
        .apply(0, lock(&[(CLIP, "missing")]))
        .expect_err("unknown node");
    assert_eq!(error.code, ErrorCode::UnknownId);
    let error = store
        .apply(0, lock(&[(CLIP, "chest"), (CLIP, "chest")]))
        .expect_err("repeated pair");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(store.revision(), 0);
    assert!(store.document().locked_tracks.is_empty());
}

#[test]
fn locking_an_absent_track_rejects_creating_it() {
    let mut document = orbit_document();
    document
        .clips
        .iter_mut()
        .find(|entry| entry.id.as_str() == CLIP)
        .expect("wave clip exists")
        .transform_tracks
        .retain(|track| track.node != node("head"));
    let mut store = DocumentStore::new(document).expect("valid store");
    store
        .apply(0, lock(&[(CLIP, "head")]))
        .expect("an absent track can be locked");
    let before = store.snapshot();

    let error = store
        .apply(1, set_rotation(CLIP, "head", 0.3, 0.5))
        .expect_err("creating a locked track is a protected change");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(store.document(), &before.document);
}

#[test]
fn track_locks_are_version_neutral_and_roundtrip_without_the_field() {
    let document = orbit_document();
    assert!(document.locked_tracks.is_empty());
    let json = document.to_json().expect("JSON serializes");
    assert!(!json.contains("locked_tracks"), "{json}");

    let mut locked = document.clone();
    locked.schema_version = SCHEMA_VERSION_V4;
    locked.locked_tracks = vec![track_pair(CLIP, "chest")];
    locked.validate().expect("track lock validates at v4");
    let json = locked.to_json().expect("JSON serializes");
    assert!(json.contains("locked_tracks"), "{json}");
    assert_eq!(AnimDocument::from_json(&json).unwrap(), locked);
}

#[test]
fn locked_edits_keep_edit_authorship_consistent() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    store
        .apply_as(0, lock(&[(CLIP, "chest")]), EditAuthor::Human)
        .expect("lock accepted");
    let before = store.snapshot();

    let error = store
        .apply_as(1, set_rotation(CLIP, "chest", 0.3, 0.5), EditAuthor::Agent)
        .expect_err("a rejected locked edit records no attribution");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(store.snapshot(), before);
    assert_eq!(store.current_author(), Some(EditAuthor::Human));

    store
        .apply_as(1, set_rotation(CLIP, "head", 0.3, 0.3), EditAuthor::Agent)
        .expect("an unlocked track accepts the attributed edit");
    assert_eq!(store.current_author(), Some(EditAuthor::Agent));

    store.undo(2).expect("undo the attributed edit");
    assert_eq!(store.current_author(), Some(EditAuthor::Human));
    store.redo(3).expect("redo the attributed edit");
    assert_eq!(store.current_author(), Some(EditAuthor::Agent));
}
