//! Time range lock command tests: a protected inclusive range rejects key
//! insertion inside it, removal of an in-range key and any move across either
//! boundary, atomically and across batches and whole-document replacement.
//! Explicit unlocking stays possible, keys outside every range and value edits
//! at already keyed in-range times keep editing, and documents without time
//! range locks keep round-tripping.

use avengine_animator_document::{
    Command, DocumentStore, ErrorCode, KeyValue, LockedTimeRangeState, TransformChannel,
    is_protected_time, snapshot_locked_time_ranges,
};
use avengine_animator_schema::{AnimDocument, ClipId, Interpolation, LockedTimeRange, NodeId};

const ORBIT_JSON: &str = include_str!("../../../editor/demo/orbit.json");
const CLIP: &str = "wave";

fn orbit_document() -> AnimDocument {
    AnimDocument::from_json(ORBIT_JSON).expect("orbit fixture is valid")
}

fn node(id: &str) -> NodeId {
    NodeId::from(id)
}

fn range(start_s: f64, end_s: f64) -> LockedTimeRange {
    LockedTimeRange {
        clip: ClipId::from(CLIP),
        start_s,
        end_s,
    }
}

fn lock(ranges: Vec<LockedTimeRange>) -> Command {
    Command::SetLockedTimeRanges { ranges }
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

fn rotation_key(store: &DocumentStore, target: &str, time_s: f64) -> Option<f64> {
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
                .map(|entry| entry.value)
        })
}

fn rotation_times(store: &DocumentStore, target: &str) -> Vec<f64> {
    store
        .document()
        .clips
        .iter()
        .find(|clip| clip.id.as_str() == CLIP)
        .expect("clip exists")
        .transform_tracks
        .iter()
        .find(|track| track.node == node(target))
        .map_or_else(Vec::new, |track| {
            track.rotation.iter().map(|entry| entry.time_s).collect()
        })
}

fn locked_store() -> DocumentStore {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    store
        .apply(0, lock(vec![range(0.25, 0.75)]))
        .expect("time range lock accepted");
    store
}

#[test]
fn insertion_inside_and_at_both_boundaries_is_rejected_atomically() {
    let mut store = locked_store();
    let before = store.snapshot();
    let locked_state: Vec<LockedTimeRangeState> = snapshot_locked_time_ranges(store.document());
    assert_eq!(locked_state.len(), 1);
    assert!(is_protected_time(
        store.document(),
        &ClipId::from(CLIP),
        0.25
    ));

    for (label, command) in [
        ("inside", set_rotation("chest", 0.3, 0.1)),
        ("start boundary", set_rotation("root", 0.25, 0.1)),
        ("end boundary", set_rotation("root", 0.75, 0.1)),
    ] {
        let error = store
            .apply(1, command)
            .expect_err(&format!("{label} insertion must be refused"));
        assert_eq!(error.code, ErrorCode::InvalidArgument, "{label}");
        assert!(error.message.contains("wave"), "{label}: {}", error.message);
        assert!(
            error.message.contains("0.25") && error.message.contains("0.75"),
            "{label}: {}",
            error.message
        );
        assert_eq!(store.revision(), 1, "{label} adds no revision");
        assert_eq!(store.document(), &before.document, "{label}");
    }

    assert_eq!(
        rotation_times(&store, "chest"),
        vec![0.0, 0.25, 0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0]
    );
    assert_eq!(rotation_times(&store, "root"), vec![0.0, 2.0]);

    // The rejected edits never entered history: one undo removes only the lock.
    store.undo(1).expect("undo of the accepted lock");
    assert!(store.document().locked_time_ranges.is_empty());
    assert_eq!(store.document(), &orbit_document());
}

#[test]
fn moves_into_out_of_within_and_across_either_boundary_are_rejected() {
    let mut store = locked_store();
    let before = store.snapshot();

    for (label, command) in [
        ("outside into range", move_rotation("head", 0.0, 0.3)),
        ("range out", move_rotation("chest", 0.5, 0.9)),
        ("start boundary out", move_rotation("chest", 0.25, 0.2)),
        ("end boundary out", move_rotation("chest", 0.75, 0.8)),
        ("within range", move_rotation("chest", 0.5, 0.6)),
        ("removal inside", remove_rotation("chest", 0.5)),
        ("removal at start boundary", remove_rotation("chest", 0.25)),
        ("removal at end boundary", remove_rotation("chest", 0.75)),
    ] {
        let error = store
            .apply(1, command)
            .expect_err(&format!("{label} must be refused"));
        assert_eq!(error.code, ErrorCode::InvalidArgument, "{label}");
        assert_eq!(store.revision(), 1, "{label} adds no revision");
        assert_eq!(store.document(), &before.document, "{label}");
    }

    // The same shift in the opposite direction, from outside to outside, is an
    // ordinary edit and never touches the protected set.
    store
        .apply(1, move_rotation("root", 0.0, 0.1))
        .expect("moving an outside key to another outside time stays editable");
    assert_eq!(rotation_times(&store, "root"), vec![0.1, 2.0]);
}

#[test]
fn unaffected_keys_values_and_outside_edits_stay_editable() {
    let mut store = locked_store();

    store
        .apply(1, set_rotation("chest", 0.5, 0.9))
        .expect("a value edit at an existing in-range time keeps the protected set");
    assert_eq!(rotation_key(&store, "chest", 0.5), Some(0.9));

    store
        .apply(2, set_rotation("root", 1.0, 0.2))
        .expect("a key inserted outside every range stays editable");
    assert_eq!(rotation_key(&store, "root", 1.0), Some(0.2));

    store
        .apply(3, remove_rotation("root", 2.0))
        .expect("a key outside every range stays removable");
    assert_eq!(rotation_key(&store, "root", 2.0), None);

    assert_eq!(store.document().locked_time_ranges, vec![range(0.25, 0.75)]);
}

#[test]
fn batch_rolls_back_and_unlock_edit_relock_commits_one_revision() {
    let mut store = locked_store();
    let before = store.snapshot();

    let error = store
        .apply(
            1,
            Command::Batch {
                commands: vec![
                    set_rotation("root", 1.0, 0.3),
                    set_rotation("chest", 0.3, 0.4),
                ],
            },
        )
        .expect_err("an in-range insertion rejects the whole batch");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(store.revision(), 1);
    assert_eq!(store.document(), &before.document);
    assert_eq!(
        rotation_key(&store, "root", 1.0),
        None,
        "the earlier command in the batch is rolled back too"
    );

    let error = store
        .apply(
            1,
            Command::Batch {
                commands: vec![set_rotation("chest", 0.3, 0.4), lock(vec![])],
            },
        )
        .expect_err("an in-range edit followed by an unlock is still guarded");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(store.document(), &before.document);

    let revision = store
        .apply(
            1,
            Command::Batch {
                commands: vec![
                    lock(vec![]),
                    set_rotation("chest", 0.3, 0.4),
                    lock(vec![range(0.25, 0.75)]),
                ],
            },
        )
        .expect("guards read the staged clone");
    assert_eq!(revision, 2);
    assert_eq!(rotation_key(&store, "chest", 0.3), Some(0.4));
    assert_eq!(store.document().locked_time_ranges, vec![range(0.25, 0.75)]);
    assert!(store.apply(2, set_rotation("chest", 0.35, 0.2)).is_err());

    store.undo(2).expect("undo the whole batch");
    assert_eq!(store.document(), &before.document);
    store.undo(3).expect("undo the accepted lock");
    assert!(store.document().locked_time_ranges.is_empty());
    store.redo(4).expect("redo the accepted lock");
    store.redo(5).expect("redo the whole batch");
    assert_eq!(rotation_key(&store, "chest", 0.3), Some(0.4));
}

#[test]
fn replace_document_cannot_bypass_a_time_range_lock() {
    let mut store = locked_store();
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
        .time_s = 0.6;
    let error = store
        .apply(
            1,
            Command::ReplaceDocument {
                document: replacement,
            },
        )
        .expect_err("a replacement that retimes an in-range key is refused");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(store.document(), &before.document);

    // A replacement that also clears the lock list is the same bypass.
    let mut bypass = before.document.clone();
    bypass.locked_time_ranges.clear();
    bypass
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
        .time_s = 0.6;
    let error = store
        .apply(1, Command::ReplaceDocument { document: bypass })
        .expect_err("clearing the list does not unlock in the same replacement");
    assert!(error.message.contains("chest"), "{}", error.message);
    assert_eq!(store.document().locked_time_ranges, vec![range(0.25, 0.75)]);

    // A replacement that only unlocks stays possible, and only then does the
    // same replacement become an ordinary accepted edit.
    let mut unlocked = before.document.clone();
    unlocked.locked_time_ranges.clear();
    store
        .apply(1, Command::ReplaceDocument { document: unlocked })
        .expect("an explicit unlock through replacement is accepted");

    let mut retimed = store.document().clone();
    retimed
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
        .time_s = 0.6;
    store
        .apply(2, Command::ReplaceDocument { document: retimed })
        .expect("an unlocked document accepts the retime");
    assert_eq!(
        rotation_key(&store, "chest", 0.6),
        Some(before_chest_value(&before.document))
    );
}

fn before_chest_value(document: &AnimDocument) -> f64 {
    document
        .clips
        .iter()
        .find(|clip| clip.id.as_str() == CLIP)
        .expect("clip exists")
        .transform_tracks
        .iter()
        .find(|track| track.node == node("chest"))
        .expect("chest track exists")
        .rotation
        .iter()
        .find(|entry| entry.time_s == 0.5)
        .expect("key exists")
        .value
}

#[test]
fn explicit_unlock_keeps_the_document_editable() {
    let mut store = locked_store();
    assert!(store.apply(1, set_rotation("chest", 0.3, 0.4)).is_err());

    store
        .apply(1, lock(vec![]))
        .expect("an empty list unlocks every range");
    assert!(store.document().locked_time_ranges.is_empty());
    store
        .apply(2, set_rotation("chest", 0.3, 0.4))
        .expect("the unlocked range accepts an insertion");

    store
        .apply(3, lock(vec![range(0.25, 0.75)]))
        .expect("re-locking is always possible");
    assert!(store.apply(4, set_rotation("chest", 0.35, 0.4)).is_err());
}

#[test]
fn empty_lock_list_rejects_an_unknown_clip_or_reversed_bounds() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    let error = store
        .apply(
            0,
            lock(vec![LockedTimeRange {
                clip: ClipId::from("missing"),
                start_s: 0.0,
                end_s: 1.0,
            }]),
        )
        .expect_err("an unknown clip is refused");
    assert_eq!(error.code, ErrorCode::UnknownId);

    let error = store
        .apply(0, lock(vec![range(0.75, 0.25)]))
        .expect_err("reversed bounds are refused");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(store.revision(), 0);
    assert_eq!(store.document(), &orbit_document());
}

#[test]
fn documents_without_time_range_locks_keep_their_bytes() {
    let doc = orbit_document();
    assert!(doc.locked_time_ranges.is_empty());
    let json = doc.to_json().expect("JSON serializes");
    let ron = doc.to_ron().expect("RON serializes");
    assert!(!json.contains("locked_time_ranges"), "{json}");
    assert!(!ron.contains("locked_time_ranges"), "{ron}");
    assert_eq!(AnimDocument::from_json(&json).unwrap(), doc);
    assert_eq!(AnimDocument::from_ron(&ron).unwrap(), doc);

    // The list is version-neutral: locking never upgrades a v1 document.
    let mut store = DocumentStore::new(doc).expect("valid store");
    store.apply(0, lock(vec![range(0.25, 0.75)])).unwrap();
    assert_eq!(store.document().schema_version, 1);
    store.apply(1, lock(vec![])).unwrap();
    assert!(
        !store
            .document()
            .to_json()
            .unwrap()
            .contains("locked_time_ranges")
    );
}
