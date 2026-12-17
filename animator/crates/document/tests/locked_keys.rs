//! Individual key-lock command tests: a protected key rejects overwrites,
//! moves and removal atomically, batches and whole-document replacement cannot
//! bypass a lock, explicit unlocking stays possible, unrelated keys and
//! channels keep editing, and documents without key locks keep round-tripping.
//! Procedural baking is covered on both sides: a bake that would rewrite the
//! locked key is refused, and the same bake commits once the key is unlocked.

use avengine_animator_document::{
    Command, DocumentStore, ErrorCode, KeyValue, LockedKeyState, TransformChannel, is_locked_key,
    snapshot_locked_keys,
};
use avengine_animator_schema::{
    AnimDocument, ClipId, Interpolation, LockedKey, NodeId, ScalarKey, Vec2,
};

const ORBIT_JSON: &str = include_str!("../../../editor/demo/orbit.json");
const CLIP: &str = "wave";

fn orbit_document() -> AnimDocument {
    AnimDocument::from_json(ORBIT_JSON).expect("orbit fixture is valid")
}

fn node(id: &str) -> NodeId {
    NodeId::from(id)
}

fn key(target: &str, channel: TransformChannel, time_s: f64) -> LockedKey {
    LockedKey {
        clip: ClipId::from(CLIP),
        node: node(target),
        channel,
        time_s,
    }
}

fn rotate(target: &str, time_s: f64) -> LockedKey {
    key(target, TransformChannel::Rotation, time_s)
}

fn lock(keys: Vec<LockedKey>) -> Command {
    Command::SetLockedKeys { keys }
}

fn set_rotation(target: &str, time_s: f64, value: f64) -> Command {
    Command::SetKeyframe {
        clip: ClipId::from(CLIP),
        node: node(target),
        channel: TransformChannel::Rotation,
        time_s,
        value: KeyValue::Scalar(value),
        interpolation: Interpolation::Linear,
    }
}

fn set_cubic_rotation(target: &str, time_s: f64, value: f64) -> Command {
    Command::SetKeyframe {
        clip: ClipId::from(CLIP),
        node: node(target),
        channel: TransformChannel::Rotation,
        time_s,
        value: KeyValue::Scalar(value),
        interpolation: Interpolation::CubicBezier {
            control1: Vec2::new(0.25, 0.0),
            control2: Vec2::new(0.75, 1.0),
        },
    }
}

fn remove_rotation(target: &str, time_s: f64) -> Command {
    Command::RemoveKeyframe {
        clip: ClipId::from(CLIP),
        node: node(target),
        channel: TransformChannel::Rotation,
        time_s,
    }
}

fn move_rotation(target: &str, from_time_s: f64, to_time_s: f64) -> Command {
    Command::MoveKeyframe {
        clip: ClipId::from(CLIP),
        node: node(target),
        channel: TransformChannel::Rotation,
        from_time_s,
        to_time_s,
    }
}

fn bake_procedural(start_s: f64, end_s: f64) -> Command {
    Command::BakeProceduralMotion {
        clip: ClipId::from(CLIP),
        start_s,
        end_s,
        tolerance: 1e-3,
        samples_per_span: 8,
    }
}

fn rotation_key(store: &DocumentStore, target: &str, time_s: f64) -> Option<ScalarKey> {
    store
        .document()
        .clips
        .iter()
        .find(|clip| clip.id.as_str() == CLIP)
        .expect("clip exists")
        .transform_tracks
        .iter()
        .find(|track| track.node == node(target))
        .and_then(|track| {
            track
                .rotation
                .iter()
                .find(|entry| entry.time_s == time_s)
                .copied()
        })
}

fn rotation_key_count(store: &DocumentStore, target: &str) -> usize {
    store
        .document()
        .clips
        .iter()
        .find(|clip| clip.id.as_str() == CLIP)
        .expect("clip exists")
        .transform_tracks
        .iter()
        .find(|track| track.node == node(target))
        .map_or(0, |track| track.rotation.len())
}

/// A store whose unlocked `chest` owns one cubic segment inside `0.25..=0.5`,
/// so a procedural bake over that interval has to rewrite the bone.
fn store_with_cubic_chest_segment() -> DocumentStore {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    store
        .apply(0, set_cubic_rotation("chest", 0.3, 0.4))
        .expect("unlocked chest accepts a cubic key");
    store
}

#[test]
fn locked_key_rejects_overwrite_move_and_removal_atomically() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    store
        .apply(0, lock(vec![rotate("chest", 0.5)]))
        .expect("lock accepted");
    assert!(is_locked_key(store.document(), &rotate("chest", 0.5)));
    let before = store.snapshot();
    let locked_state: Vec<LockedKeyState> = snapshot_locked_keys(store.document());
    assert_eq!(locked_state.len(), 1);
    let original = rotation_key(&store, "chest", 0.5).expect("key exists");

    for (label, command) in [
        ("overwrite", set_rotation("chest", 0.5, 0.9)),
        ("move", move_rotation("chest", 0.5, 0.6)),
        ("remove", remove_rotation("chest", 0.5)),
        (
            "easing",
            Command::SetKeyframe {
                clip: ClipId::from(CLIP),
                node: node("chest"),
                channel: TransformChannel::Rotation,
                time_s: 0.5,
                value: KeyValue::Scalar(original.value),
                interpolation: Interpolation::Linear,
            },
        ),
    ] {
        let error = store
            .apply(1, command)
            .expect_err(&format!("{label} must be refused"));
        assert_eq!(error.code, ErrorCode::InvalidArgument, "{label}");
        assert!(
            error.message.contains("chest"),
            "{label}: {}",
            error.message
        );
        assert!(error.message.contains("0.5"), "{label}: {}", error.message);
        assert_eq!(store.revision(), 1, "{label} adds no revision");
        assert_eq!(store.document(), &before.document, "{label}");
    }
    assert_eq!(rotation_key(&store, "chest", 0.5), Some(original));

    // The rejected edits never entered history: one undo removes only the lock.
    store.undo(1).expect("undo of the accepted lock");
    assert!(store.document().locked_keys.is_empty());
    assert_eq!(store.document(), &orbit_document());
}

#[test]
fn unaffected_keys_and_channels_stay_editable() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    store
        .apply(0, lock(vec![rotate("chest", 0.5)]))
        .expect("lock accepted");
    let unlocked_before = rotation_key(&store, "chest", 0.25).expect("key exists");

    store
        .apply(1, set_rotation("chest", 0.25, 0.9))
        .expect("another key of the same channel stays editable");
    assert_ne!(rotation_key(&store, "chest", 0.25), Some(unlocked_before));

    store
        .apply(
            2,
            Command::SetKeyframe {
                clip: ClipId::from(CLIP),
                node: node("chest"),
                channel: TransformChannel::Translation,
                time_s: 0.5,
                value: KeyValue::Vec2(Vec2::new(1.0, 2.0)),
                interpolation: Interpolation::Linear,
            },
        )
        .expect("another channel at the locked time stays editable");

    store
        .apply(3, set_rotation("head", 0.5, 0.9))
        .expect("another node stays editable");
    assert_eq!(store.document().locked_keys, vec![rotate("chest", 0.5)]);
}

#[test]
fn batch_rolls_back_and_unlock_edit_relock_commits_one_revision() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    store
        .apply(0, lock(vec![rotate("chest", 0.5)]))
        .expect("lock accepted");
    let before = store.snapshot();

    let error = store
        .apply(
            1,
            Command::Batch {
                commands: vec![
                    set_rotation("head", 0.3, 0.3),
                    remove_rotation("chest", 0.5),
                ],
            },
        )
        .expect_err("a locked removal rejects the whole batch");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(store.revision(), 1);
    assert_eq!(store.document(), &before.document);
    assert_eq!(
        rotation_key(&store, "head", 0.3),
        None,
        "the earlier command in the batch is rolled back too"
    );

    let revision = store
        .apply(
            1,
            Command::Batch {
                commands: vec![
                    lock(vec![]),
                    set_rotation("chest", 0.5, 0.9),
                    lock(vec![rotate("chest", 0.5)]),
                ],
            },
        )
        .expect("guards read the staged clone");
    assert_eq!(revision, 2);
    assert_eq!(
        rotation_key(&store, "chest", 0.5).map(|key| key.value),
        Some(0.9)
    );
    assert_eq!(store.document().locked_keys, vec![rotate("chest", 0.5)]);
    assert!(store.apply(2, set_rotation("chest", 0.5, 0.2)).is_err());

    // History holds exactly the accepted lock and the accepted batch: the
    // rejected commands never entered it.
    store.undo(2).expect("undo the whole batch");
    assert_eq!(store.document(), &before.document);
    store.undo(3).expect("undo the accepted lock");
    assert!(store.document().locked_keys.is_empty());
    store.redo(4).expect("redo the accepted lock");
    store.redo(5).expect("redo the whole batch");
    assert_eq!(
        rotation_key(&store, "chest", 0.5).map(|key| key.value),
        Some(0.9)
    );
}

#[test]
fn replace_document_cannot_bypass_a_key_lock() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    store
        .apply(0, lock(vec![rotate("chest", 0.5)]))
        .expect("lock accepted");
    let before = store.snapshot();

    let mut replacement = store.document().clone();
    replacement
        .clips
        .iter_mut()
        .find(|clip| clip.id.as_str() == CLIP)
        .expect("clip exists")
        .transform_tracks
        .iter_mut()
        .find(|track| track.node == node("chest"))
        .expect("chest track exists")
        .rotation
        .iter_mut()
        .find(|entry| entry.time_s == 0.5)
        .expect("key exists")
        .value = 0.9;
    let error = store
        .apply(
            1,
            Command::ReplaceDocument {
                document: replacement,
            },
        )
        .expect_err("a replacement that rewrites a locked key is refused");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(store.document(), &before.document);

    // A replacement that also clears the lock list is the same bypass.
    let mut bypass = before.document.clone();
    bypass.locked_keys.clear();
    bypass.clips[0]
        .transform_tracks
        .iter_mut()
        .find(|track| track.node == node("chest"))
        .expect("chest track exists")
        .rotation
        .iter_mut()
        .find(|entry| entry.time_s == 0.5)
        .expect("key exists")
        .value = 0.9;
    let error = store
        .apply(1, Command::ReplaceDocument { document: bypass })
        .expect_err("clearing the list does not unlock in the same replacement");
    assert!(error.message.contains("chest"), "{}", error.message);
    assert_eq!(store.document().locked_keys, vec![rotate("chest", 0.5)]);

    // A replacement that only unlocks stays possible, and only then does the
    // same replacement become an ordinary accepted edit.
    let mut unlocked = before.document.clone();
    unlocked.locked_keys.clear();
    store
        .apply(1, Command::ReplaceDocument { document: unlocked })
        .expect("a replacement that only unlocks is accepted");
    assert!(store.document().locked_keys.is_empty());
    store
        .apply(2, set_rotation("chest", 0.5, 0.9))
        .expect("the key is editable after an explicit unlock");
}

#[test]
fn procedural_bake_cannot_rewrite_a_locked_key() {
    let mut store = store_with_cubic_chest_segment();
    store
        .apply(1, lock(vec![rotate("chest", 0.3)]))
        .expect("lock accepted");
    let before = store.snapshot();
    let keys_before = rotation_key_count(&store, "chest");

    let error = store
        .apply(2, bake_procedural(0.25, 0.5))
        .expect_err("the bake would re-author the locked cubic segment");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(error.message.contains("chest"), "{}", error.message);
    assert_eq!(store.revision(), 2, "a rejected bake adds no revision");
    assert_eq!(store.document(), &before.document);
    assert_eq!(rotation_key_count(&store, "chest"), keys_before);

    let error = store
        .apply(
            2,
            Command::Batch {
                commands: vec![set_rotation("head", 0.3, 0.3), bake_procedural(0.25, 0.5)],
            },
        )
        .expect_err("a locked bake rejects the whole batch");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(store.document(), &before.document);
    assert_eq!(rotation_key(&store, "head", 0.3), None);

    store
        .apply(2, lock(vec![]))
        .expect("an empty lock list unlocks the key");
    let (revision, _) = store
        .apply_with_metrics(3, bake_procedural(0.25, 0.5))
        .expect("the unlocked bake commits");
    assert_eq!(revision, 4);
    assert!(rotation_key_count(&store, "chest") > keys_before);

    store.undo(4).expect("one undo removes the bake");
    assert_eq!(rotation_key_count(&store, "chest"), keys_before);
}

#[test]
fn set_locked_keys_rejects_unknown_and_repeated_keys() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    let error = store
        .apply(
            0,
            lock(vec![LockedKey {
                clip: ClipId::from("missing"),
                node: node("chest"),
                channel: TransformChannel::Rotation,
                time_s: 0.5,
            }]),
        )
        .expect_err("unknown clip");
    assert_eq!(error.code, ErrorCode::UnknownId);

    let error = store
        .apply(0, lock(vec![rotate("wing", 0.5)]))
        .expect_err("unknown node");
    assert_eq!(error.code, ErrorCode::UnknownId);

    let error = store
        .apply(0, lock(vec![rotate("chest", 0.6)]))
        .expect_err("unknown key time");
    assert_eq!(error.code, ErrorCode::UnknownId);

    let error = store
        .apply(0, lock(vec![rotate("chest", 0.5), rotate("chest", 0.5)]))
        .expect_err("repeated key");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(store.revision(), 0);
    assert!(store.document().locked_keys.is_empty());
}

#[test]
fn documents_without_key_locks_roundtrip_without_the_field() {
    let document = orbit_document();
    assert!(document.locked_keys.is_empty());
    let json = document.to_json().expect("JSON serializes");
    assert!(!json.contains("locked_keys"), "{json}");
    assert_eq!(
        AnimDocument::from_json(&json).expect("JSON parses"),
        document
    );
    let ron = document.to_ron().expect("RON serializes");
    assert!(!ron.contains("locked_keys"), "{ron}");
    assert_eq!(AnimDocument::from_ron(&ron).expect("RON parses"), document);
}
