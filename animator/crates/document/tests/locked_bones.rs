//! Bone-lock command tests: protected bones reject direct and batched edits
//! atomically, whole-document replacement cannot bypass a lock, explicit
//! unlocking stays possible, and old documents without locks keep working.

use avengine_animator_document::{Command, DocumentStore, ErrorCode, KeyValue, TransformChannel};
use avengine_animator_schema::{AnimDocument, ClipId, Interpolation, NodeId};

const ORBIT_JSON: &str = include_str!("../../../editor/demo/orbit.json");
const CLIP: &str = "wave";

fn orbit_document() -> AnimDocument {
    AnimDocument::from_json(ORBIT_JSON).expect("orbit fixture is valid")
}

fn node(id: &str) -> NodeId {
    NodeId::from(id)
}

fn lock(nodes: &[&str]) -> Command {
    Command::SetLockedBones {
        nodes: nodes.iter().map(|id| node(id)).collect(),
    }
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
        .map_or(0, |track| {
            track
                .rotation
                .iter()
                .filter(|key| key.time_s == 0.3)
                .count()
        })
}

#[test]
fn locked_bone_rejects_a_direct_edit_without_touching_any_state() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    assert_eq!(store.apply(0, lock(&["chest"])).expect("lock accepted"), 1);
    let before = store.snapshot();

    let error = store
        .apply(1, set_rotation("chest", 0.3, 0.5))
        .expect_err("locked chest refuses a key edit");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(error.message.contains("chest"), "{}", error.message);
    assert_eq!(store.revision(), 1);
    assert_eq!(store.document(), &before.document);
    assert_eq!(rotation_key_count(&store, "chest"), 0);

    // The rejected edit never entered history: one undo removes only the lock.
    let revision = store.undo(1).expect("undo of the accepted lock");
    assert_eq!(revision, 2);
    assert!(store.document().locked_bones.is_empty());
    assert_eq!(store.document(), &orbit_document());
}

#[test]
fn a_batch_with_one_locked_edit_rolls_back_every_command() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    store.apply(0, lock(&["chest"])).expect("lock accepted");
    let before = store.snapshot();

    let error = store
        .apply(
            1,
            Command::Batch {
                commands: vec![
                    set_rotation("head", 0.3, 0.3),
                    set_rotation("chest", 0.3, 0.5),
                ],
            },
        )
        .expect_err("locked command rejects the whole batch");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(store.revision(), 1);
    assert_eq!(store.document(), &before.document);
    assert_eq!(rotation_key_count(&store, "head"), 0);
    assert_eq!(rotation_key_count(&store, "chest"), 0);
    assert!(
        store.undo(1).is_ok(),
        "history holds only the accepted lock"
    );
}

#[test]
fn explicit_unlocking_allows_edits_and_an_empty_list_unlocks_everything() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    store
        .apply(0, lock(&["chest", "head"]))
        .expect("lock accepted");
    store.apply(1, lock(&["head"])).expect("chest unlocked");
    assert_eq!(
        store.document().locked_bones,
        vec![node("head")],
        "the lock list keeps the supplied order"
    );
    store
        .apply(2, set_rotation("chest", 0.3, 0.5))
        .expect("unlocked chest accepts a key edit");
    assert_eq!(rotation_key_count(&store, "chest"), 1);
    assert!(store.apply(3, set_rotation("head", 0.3, 0.5)).is_err());

    store.apply(3, lock(&[])).expect("empty lock list");
    assert!(store.document().locked_bones.is_empty());
    store
        .apply(4, set_rotation("head", 0.3, 0.5))
        .expect("empty lock list unlocks head");
}

#[test]
fn unlocking_editing_and_relocking_in_one_batch_commit_as_one_revision() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    store.apply(0, lock(&["chest"])).expect("lock accepted");
    let revision = store
        .apply(
            1,
            Command::Batch {
                commands: vec![lock(&[]), set_rotation("chest", 0.3, 0.5), lock(&["chest"])],
            },
        )
        .expect("guards read the staged clone");
    assert_eq!(revision, 2);
    assert_eq!(rotation_key_count(&store, "chest"), 1);
    assert_eq!(store.document().locked_bones, vec![node("chest")]);
    assert!(store.apply(2, set_rotation("chest", 0.5, 0.1)).is_err());

    store.undo(2).expect("undo the whole batch");
    assert_eq!(store.document().locked_bones, vec![node("chest")]);
    assert_eq!(rotation_key_count(&store, "chest"), 0);
    store.redo(3).expect("redo the whole batch");
    assert_eq!(rotation_key_count(&store, "chest"), 1);
}

#[test]
fn a_locked_edit_followed_by_an_unlock_in_one_batch_is_rejected() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    store.apply(0, lock(&["chest"])).expect("lock accepted");
    let before = store.snapshot();
    let error = store
        .apply(
            1,
            Command::Batch {
                commands: vec![set_rotation("chest", 0.3, 0.5), lock(&[])],
            },
        )
        .expect_err("a lock applies to every later command in the batch");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(store.document(), &before.document);
    assert_eq!(store.document().locked_bones, vec![node("chest")]);
}

#[test]
fn replace_document_cannot_bypass_a_lock() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    store.apply(0, lock(&["chest"])).expect("lock accepted");

    let mut edited = store.document().clone();
    let chest = edited
        .skeleton
        .nodes
        .iter_mut()
        .find(|entry| entry.id == node("chest"))
        .expect("chest exists");
    chest.local.translation.x += 1.0;
    let before = store.snapshot();
    let error = store
        .apply(
            1,
            Command::ReplaceDocument {
                document: edited.clone(),
            },
        )
        .expect_err("a replacement that moves a locked bone is refused");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(error.message.contains("chest"), "{}", error.message);
    assert_eq!(store.document(), &before.document);

    // Unlocking alone stays possible, and only then does the same replacement
    // become an ordinary accepted edit.
    let mut unlocked = before.document.clone();
    unlocked.locked_bones.clear();
    store
        .apply(1, Command::ReplaceDocument { document: unlocked })
        .expect("a replacement that only unlocks is accepted");
    assert!(store.document().locked_bones.is_empty());
    store
        .apply(2, set_rotation("chest", 0.3, 0.5))
        .expect("the bone is editable after an explicit unlock");
}

#[test]
fn replacement_that_adds_keys_while_unlocking_is_rejected() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    store.apply(0, lock(&["chest"])).expect("lock accepted");

    let mut replacement = store.document().clone();
    replacement.locked_bones.clear();
    let clip = replacement
        .clips
        .iter_mut()
        .find(|clip| clip.id.as_str() == CLIP)
        .expect("clip exists");
    clip.transform_tracks
        .iter_mut()
        .find(|track| track.node == node("chest"))
        .expect("chest track exists")
        .rotation
        .push(avengine_animator_schema::ScalarKey {
            time_s: 0.3,
            value: 0.5,
            interpolation: Interpolation::Linear,
        });
    let error = store
        .apply(
            1,
            Command::ReplaceDocument {
                document: replacement,
            },
        )
        .expect_err("unlocking and editing in one replacement is a bypass");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(store.document().locked_bones, vec![node("chest")]);
}

#[test]
fn clip_wide_commands_cannot_rewrite_a_locked_bone() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    store.apply(0, lock(&["chest"])).expect("lock accepted");
    let before = store.snapshot();

    let error = store
        .apply(
            1,
            Command::BakeModifiers {
                clip: ClipId::from(CLIP),
                fps: 30,
            },
        )
        .expect_err("bake writes every node, including the locked bone");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(store.document(), &before.document);

    store
        .apply(
            1,
            Command::SetNodeParent {
                node: node("chest"),
                parent: Some(node("head")),
            },
        )
        .expect_err("reparenting a locked bone rewrites its record");
    assert_eq!(store.document(), &before.document);
    assert_eq!(store.document().locked_bones, vec![node("chest")]);
}

#[test]
fn set_locked_bones_rejects_unknown_and_repeated_bones() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    let error = store
        .apply(0, lock(&["missing"]))
        .expect_err("unknown bone");
    assert_eq!(error.code, ErrorCode::UnknownId);
    let error = store
        .apply(0, lock(&["chest", "chest"]))
        .expect_err("repeated bone");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(store.revision(), 0);
    assert!(store.document().locked_bones.is_empty());
}

#[test]
fn documents_without_locks_roundtrip_without_the_field() {
    let document = orbit_document();
    assert!(document.locked_bones.is_empty());
    let json = document.to_json().expect("JSON serializes");
    assert!(!json.contains("locked_bones"), "{json}");
    assert_eq!(
        AnimDocument::from_json(&json).expect("JSON parses"),
        document
    );
}
