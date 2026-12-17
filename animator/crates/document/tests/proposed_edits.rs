//! Selective acceptance of proposed transform-key edits: only the selected
//! channels and inclusive intervals are applied, omitted and unselected keys
//! survive, a selected move may not cross its selection boundary, every
//! authoring lock still refuses the command atomically, and all selected edits
//! commit as one revision and one undo step.

use avengine_animator_document::{
    Command, DocumentStore, ErrorCode, KeyValue, ProposedEditSelection, ProposedKeyEdit,
    TransformChannel,
};
use avengine_animator_schema::{AnimDocument, ClipId, Interpolation, NodeId, ScalarKey};

const ORBIT_JSON: &str = include_str!("../../../editor/demo/orbit.json");
const CLIP: &str = "wave";

fn orbit_document() -> AnimDocument {
    AnimDocument::from_json(ORBIT_JSON).expect("orbit fixture is valid")
}

fn store() -> DocumentStore {
    DocumentStore::new(orbit_document()).expect("valid store")
}

fn clip() -> ClipId {
    ClipId::from(CLIP)
}

fn node(id: &str) -> NodeId {
    NodeId::from(id)
}

fn selection(target: &str, start_s: f64, end_s: f64) -> ProposedEditSelection {
    ProposedEditSelection {
        clip: clip(),
        node: node(target),
        channels: vec![TransformChannel::Rotation],
        start_s,
        end_s,
    }
}

fn set_rotation(target: &str, time_s: f64, value: f64) -> ProposedKeyEdit {
    ProposedKeyEdit::Set {
        clip: clip(),
        node: node(target),
        channel: TransformChannel::Rotation,
        time_s,
        value: KeyValue::Scalar(value),
        interpolation: Interpolation::Linear,
    }
}

fn move_rotation(target: &str, from_time_s: f64, to_time_s: f64) -> ProposedKeyEdit {
    ProposedKeyEdit::Move {
        clip: clip(),
        node: node(target),
        channel: TransformChannel::Rotation,
        from_time_s,
        to_time_s,
    }
}

fn remove_rotation(target: &str, time_s: f64) -> ProposedKeyEdit {
    ProposedKeyEdit::Remove {
        clip: clip(),
        node: node(target),
        channel: TransformChannel::Rotation,
        time_s,
    }
}

fn apply(
    store: &mut DocumentStore,
    edits: Vec<ProposedKeyEdit>,
    selections: Vec<ProposedEditSelection>,
) -> Result<u64, avengine_animator_document::CommandError> {
    let revision = store.revision();
    store.apply(revision, Command::ApplyProposedEdits { edits, selections })
}

fn rotation_keys(store: &DocumentStore, target: &str) -> Vec<ScalarKey> {
    store
        .document()
        .clips
        .iter()
        .find(|clip| clip.id.as_str() == CLIP)
        .expect("clip exists")
        .transform_tracks
        .iter()
        .find(|track| track.node == node(target))
        .map(|track| track.rotation.clone())
        .unwrap_or_default()
}

fn rotation_key(store: &DocumentStore, target: &str, time_s: f64) -> Option<ScalarKey> {
    rotation_keys(store, target)
        .into_iter()
        .find(|key| key.time_s == time_s)
}

fn assert_rejected(
    result: &Result<u64, avengine_animator_document::CommandError>,
    expected: ErrorCode,
) {
    let error = result.as_ref().expect_err("command must be refused");
    assert_eq!(error.code, expected, "unexpected error: {error}");
}

#[test]
fn applies_only_selected_channels_and_intervals() {
    let mut store = store();
    let original_chest_075 = rotation_key(&store, "chest", 0.75).expect("fixture key");
    let original_head_05 = rotation_key(&store, "head", 0.5).expect("fixture key");
    let original_pelvis_025 = rotation_key(&store, "pelvis", 0.25);

    let revision = apply(
        &mut store,
        vec![
            set_rotation("chest", 0.25, 1.0),
            set_rotation("chest", 0.75, 2.0),
            set_rotation("head", 1.25, 3.0),
            set_rotation("head", 0.5, 4.0),
            set_rotation("pelvis", 0.25, 5.0),
        ],
        vec![selection("chest", 0.0, 0.5), selection("head", 1.0, 1.5)],
    )
    .expect("selected edits apply");

    assert_eq!(revision, 1);
    assert_eq!(rotation_key(&store, "chest", 0.25).unwrap().value, 1.0);
    assert_eq!(
        rotation_key(&store, "chest", 0.75),
        Some(original_chest_075)
    );
    assert_eq!(rotation_key(&store, "head", 1.25).unwrap().value, 3.0);
    assert_eq!(rotation_key(&store, "head", 0.5), Some(original_head_05));
    assert_eq!(rotation_key(&store, "pelvis", 0.25), original_pelvis_025);

    // Other channels and clip metadata stay exactly as they were.
    let edits = store.document().clips[0].transform_tracks.clone();
    let original = orbit_document();
    for (track, before) in edits.iter().zip(original.clips[0].transform_tracks.iter()) {
        assert_eq!(track.translation, before.translation);
        assert_eq!(track.scale, before.scale);
    }
}

#[test]
fn omission_and_unselected_removals_keep_keys() {
    let mut store = store();
    let kept = rotation_key(&store, "chest", 0.75).expect("fixture key");
    let before_count = rotation_keys(&store, "chest").len();

    apply(
        &mut store,
        vec![
            remove_rotation("chest", 0.5),
            remove_rotation("chest", 0.75),
            remove_rotation("head", 0.5),
        ],
        vec![selection("chest", 0.0, 0.5)],
    )
    .expect("selected removal applies");

    assert!(rotation_key(&store, "chest", 0.5).is_none());
    assert_eq!(rotation_key(&store, "chest", 0.75), Some(kept));
    assert_eq!(rotation_keys(&store, "chest").len(), before_count - 1);
    assert!(rotation_key(&store, "head", 0.5).is_some());
}

#[test]
fn selected_move_inside_selection_retimes_one_key() {
    let mut store = store();
    let before = rotation_key(&store, "chest", 0.25).expect("fixture key");
    let count = rotation_keys(&store, "chest").len();

    apply(
        &mut store,
        vec![move_rotation("chest", 0.25, 0.4)],
        vec![selection("chest", 0.0, 0.5)],
    )
    .expect("selected move applies");

    assert!(rotation_key(&store, "chest", 0.25).is_none());
    let moved = rotation_key(&store, "chest", 0.4).expect("moved key exists");
    assert_eq!(moved.value, before.value);
    assert_eq!(moved.interpolation, before.interpolation);
    assert_eq!(rotation_keys(&store, "chest").len(), count);
}

#[test]
fn move_crossing_its_selection_boundary_is_rejected_atomically() {
    let mut store = store();
    let before = store.document().clone();

    let result = apply(
        &mut store,
        vec![move_rotation("chest", 0.25, 0.75)],
        vec![selection("chest", 0.0, 0.5)],
    );

    assert_rejected(&result, ErrorCode::InvalidArgument);
    assert_eq!(store.revision(), 0);
    assert_eq!(store.document(), &before);
    assert!(store.undo(0).is_err(), "refusal keeps history untouched");
}

#[test]
fn move_destination_outside_clip_duration_is_rejected() {
    let mut store = store();
    let before = store.document().clone();

    let result = apply(
        &mut store,
        vec![move_rotation("chest", 1.75, 2.5)],
        vec![selection("chest", 1.5, 2.0)],
    );

    assert_rejected(&result, ErrorCode::InvalidArgument);
    assert_eq!(store.document(), &before);
}

#[test]
fn selection_bounds_are_inclusive() {
    let mut store = store();
    let start = rotation_key(&store, "chest", 0.25)
        .expect("fixture key")
        .value;
    let end = rotation_key(&store, "chest", 0.75)
        .expect("fixture key")
        .value;

    apply(
        &mut store,
        vec![
            set_rotation("chest", 0.25, start + 1.0),
            set_rotation("chest", 0.75, end + 1.0),
        ],
        vec![selection("chest", 0.25, 0.75)],
    )
    .expect("boundary keys are selected");

    assert_eq!(
        rotation_key(&store, "chest", 0.25).unwrap().value,
        start + 1.0
    );
    assert_eq!(
        rotation_key(&store, "chest", 0.75).unwrap().value,
        end + 1.0
    );
}

#[test]
fn invalid_selections_are_rejected_without_changes() {
    let mut store = store();
    let before = store.document().clone();

    for selection in [
        ProposedEditSelection {
            clip: clip(),
            node: node("chest"),
            channels: vec![TransformChannel::Rotation],
            start_s: 0.5,
            end_s: 0.25,
        },
        ProposedEditSelection {
            clip: clip(),
            node: node("chest"),
            channels: vec![TransformChannel::Rotation],
            start_s: -0.1,
            end_s: 0.5,
        },
        ProposedEditSelection {
            clip: clip(),
            node: node("chest"),
            channels: vec![TransformChannel::Rotation],
            start_s: 0.0,
            end_s: 2.5,
        },
        ProposedEditSelection {
            clip: ClipId::from("missing"),
            node: node("chest"),
            channels: vec![TransformChannel::Rotation],
            start_s: 0.0,
            end_s: 0.5,
        },
        ProposedEditSelection {
            clip: clip(),
            node: node("missing"),
            channels: vec![TransformChannel::Rotation],
            start_s: 0.0,
            end_s: 0.5,
        },
    ] {
        let result = apply(
            &mut store,
            vec![set_rotation("chest", 0.25, 1.0)],
            vec![selection],
        );
        assert!(result.is_err());
        assert_eq!(store.document(), &before);
        assert_eq!(store.revision(), 0);
    }
}

#[test]
fn duplicate_selected_edits_are_rejected() {
    let mut store = store();
    let before = store.document().clone();

    let result = apply(
        &mut store,
        vec![
            set_rotation("chest", 0.25, 1.0),
            set_rotation("chest", 0.25, 2.0),
        ],
        vec![selection("chest", 0.0, 0.5)],
    );

    assert_rejected(&result, ErrorCode::InvalidArgument);
    assert_eq!(store.document(), &before);
}

#[test]
fn locked_bone_or_track_refuses_the_whole_selection() {
    for lock in [
        Command::SetLockedBones {
            nodes: vec![node("chest")],
        },
        Command::SetLockedTracks {
            tracks: vec![avengine_animator_schema::LockedTrack {
                clip: clip(),
                node: node("chest"),
            }],
        },
    ] {
        let mut store = store();
        let revision = store.apply(0, lock).expect("unrelated lock applies");
        let before = store.document().clone();

        let result = apply(
            &mut store,
            vec![set_rotation("chest", 0.25, 1.0)],
            vec![selection("chest", 0.0, 0.5)],
        );

        assert_rejected(&result, ErrorCode::InvalidArgument);
        assert_eq!(store.revision(), revision);
        assert_eq!(store.document(), &before);
    }
}

#[test]
fn locked_key_refuses_every_selected_edit_in_one_rollback() {
    let mut store = store();
    let revision = store
        .apply(
            0,
            Command::SetLockedKeys {
                keys: vec![avengine_animator_schema::LockedKey {
                    clip: clip(),
                    node: node("chest"),
                    channel: TransformChannel::Rotation,
                    time_s: 0.25,
                }],
            },
        )
        .expect("key lock applies");
    let before_head = rotation_key(&store, "head", 1.5).expect("fixture key");
    let before = store.document().clone();

    let result = apply(
        &mut store,
        vec![
            set_rotation("head", 1.5, 9.0),
            set_rotation("chest", 0.25, 1.0),
        ],
        vec![selection("head", 1.0, 1.5), selection("chest", 0.0, 0.5)],
    );

    assert_rejected(&result, ErrorCode::InvalidArgument);
    assert_eq!(store.revision(), revision);
    assert_eq!(store.document(), &before);
    assert_eq!(rotation_key(&store, "head", 1.5), Some(before_head));
}

#[test]
fn locked_time_range_allows_value_edits_but_refuses_inserts_and_moves() {
    let mut store = store();
    store
        .apply(
            0,
            Command::SetLockedTimeRanges {
                ranges: vec![avengine_animator_schema::LockedTimeRange {
                    clip: clip(),
                    start_s: 0.0,
                    end_s: 1.0,
                }],
            },
        )
        .expect("time range lock applies");
    let revision = store.revision();
    let before = store.document().clone();

    apply(
        &mut store,
        vec![set_rotation("chest", 0.5, 0.5)],
        vec![selection("chest", 0.0, 1.0)],
    )
    .expect("value edit at an already keyed in-range time keeps the set");
    assert_eq!(rotation_key(&store, "chest", 0.5).unwrap().value, 0.5);
    let after_value_edit = store.document().clone();

    let insert = apply(
        &mut store,
        vec![set_rotation("chest", 0.1, 1.0)],
        vec![selection("chest", 0.0, 1.0)],
    );
    assert_rejected(&insert, ErrorCode::InvalidArgument);
    assert_eq!(store.document(), &after_value_edit);

    let moved = apply(
        &mut store,
        vec![move_rotation("chest", 0.5, 1.4)],
        vec![selection("chest", 0.0, 2.0)],
    );
    assert_rejected(&moved, ErrorCode::InvalidArgument);
    assert_eq!(store.document(), &after_value_edit);
    assert_eq!(store.revision(), revision + 1);
    assert_eq!(
        store.document().clips[0].transform_tracks.len(),
        before.clips[0].transform_tracks.len()
    );
}

#[test]
fn value_type_mismatch_rolls_back_every_selected_edit() {
    let mut store = store();
    let before = store.document().clone();

    let result = apply(
        &mut store,
        vec![
            set_rotation("head", 1.25, 9.0),
            ProposedKeyEdit::Set {
                clip: clip(),
                node: node("chest"),
                channel: TransformChannel::Translation,
                time_s: 0.5,
                value: KeyValue::Scalar(1.0),
                interpolation: Interpolation::Linear,
            },
        ],
        vec![
            selection("head", 1.0, 1.5),
            ProposedEditSelection {
                clip: clip(),
                node: node("chest"),
                channels: vec![TransformChannel::Translation],
                start_s: 0.0,
                end_s: 1.0,
            },
        ],
    );

    assert_rejected(&result, ErrorCode::InvalidArgument);
    assert_eq!(store.document(), &before);
}

#[test]
fn selected_edits_commit_as_one_revision_and_one_undo() {
    let mut store = store();
    let before = store.document().clone();

    let revision = apply(
        &mut store,
        vec![
            set_rotation("chest", 0.25, 1.0),
            set_rotation("head", 1.25, 3.0),
            remove_rotation("chest", 0.5),
        ],
        vec![selection("chest", 0.0, 0.5), selection("head", 1.0, 1.5)],
    )
    .expect("selected edits apply");
    let edited = store.document().clone();
    assert_eq!(revision, 1);

    let undo = store.undo(1).expect("one undo reverts the command");
    assert_eq!(undo, 2);
    assert_eq!(store.document(), &before);
    assert_eq!(store.revision(), 2);

    let redo = store.redo(2).expect("redo restores the command");
    assert_eq!(redo, 3);
    assert_eq!(store.document(), &edited);
}
