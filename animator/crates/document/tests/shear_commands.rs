//! Undoable shear keyframe authoring through the shared document commands.
//!
//! Shear is the fourth transform channel: a `shear` key holds a dimensionless
//! X and Y pair, the same value shape as translation and scale. These tests
//! drive it through `set_keyframe`, `move_keyframe` and `remove_keyframe`,
//! check that the per-key and time-range authoring locks protect it like every
//! other channel, and prove that authored shear survives a save and reopen in
//! both wire formats. A document that never authors shear keeps omitting the
//! field, so the identity default stays byte-compatible.

use avengine_animator_document::{
    Command, DocumentStore, ErrorCode, KeyValue, TransformChannel,
};
use avengine_animator_schema::{
    AnimDocument, ClipId, Interpolation, LockedKey, LockedTimeRange, NodeId, Vec2, Vec2Key,
};

const ORBIT_JSON: &str = include_str!("../../../editor/demo/orbit.json");
const CLIP: &str = "wave";

fn orbit_document() -> AnimDocument {
    AnimDocument::from_json(ORBIT_JSON).expect("orbit fixture is valid")
}

fn node(id: &str) -> NodeId {
    NodeId::from(id)
}

fn set_shear(target: &str, time_s: f64, value: Vec2) -> Command {
    Command::SetKeyframe {
        clip: ClipId::from(CLIP),
        node: node(target),
        channel: TransformChannel::Shear,
        time_s,
        value: KeyValue::Vec2(value),
        interpolation: Interpolation::Linear,
    }
}

fn move_shear(target: &str, from_time_s: f64, to_time_s: f64) -> Command {
    Command::MoveKeyframe {
        clip: ClipId::from(CLIP),
        node: node(target),
        channel: TransformChannel::Shear,
        from_time_s,
        to_time_s,
    }
}

fn remove_shear(target: &str, time_s: f64) -> Command {
    Command::RemoveKeyframe {
        clip: ClipId::from(CLIP),
        node: node(target),
        channel: TransformChannel::Shear,
        time_s,
    }
}

fn shear_key(target: &str, time_s: f64) -> LockedKey {
    LockedKey {
        clip: ClipId::from(CLIP),
        node: node(target),
        channel: TransformChannel::Shear,
        time_s,
    }
}

fn lock(keys: Vec<LockedKey>) -> Command {
    Command::SetLockedKeys { keys }
}

fn authored_shear(store: &DocumentStore, target: &str, time_s: f64) -> Option<Vec2Key> {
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
                .shear
                .iter()
                .find(|entry| entry.time_s == time_s)
                .copied()
        })
}

#[test]
fn shear_keys_set_move_and_remove_as_undoable_revisions() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    let first = Vec2::new(0.2, -0.1);
    let second = Vec2::new(-0.3, 0.4);

    assert_eq!(
        store
            .apply(0, set_shear("chest", 0.3, first))
            .expect("shear key accepted"),
        1
    );
    assert_eq!(
        store
            .apply(1, set_shear("chest", 0.7, second))
            .expect("second shear key accepted"),
        2
    );
    assert_eq!(
        authored_shear(&store, "chest", 0.3).map(|key| key.value),
        Some(first)
    );

    assert_eq!(
        store
            .apply(2, move_shear("chest", 0.3, 0.4))
            .expect("shear key moves"),
        3
    );
    assert_eq!(authored_shear(&store, "chest", 0.3), None);
    assert_eq!(
        authored_shear(&store, "chest", 0.4).map(|key| key.value),
        Some(first)
    );

    assert_eq!(
        store
            .apply(3, remove_shear("chest", 0.7))
            .expect("shear key removed"),
        4
    );
    assert_eq!(authored_shear(&store, "chest", 0.7), None);

    store.undo(4).expect("undo the removal");
    assert_eq!(
        authored_shear(&store, "chest", 0.7).map(|key| key.value),
        Some(second)
    );
    store.undo(5).expect("undo the move");
    assert_eq!(
        authored_shear(&store, "chest", 0.3).map(|key| key.value),
        Some(first)
    );
    store.undo(6).expect("undo the second key");
    store.undo(7).expect("undo back to the fixture");
    assert_eq!(store.document(), &orbit_document());
    assert!(store.revision() > 4, "undo revisions keep advancing");
}

#[test]
fn shear_keys_round_trip_through_both_formats_and_a_reopened_store() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    store
        .apply(0, set_shear("chest", 0.5, Vec2::new(0.25, -0.5)))
        .expect("shear key accepted");
    let authored = store.document().clone();

    let ron = authored.to_ron().expect("RON serializes");
    assert!(ron.contains("shear"), "{ron}");
    let from_ron = AnimDocument::from_ron(&ron).expect("RON reopens");
    assert_eq!(from_ron, authored);
    let mut reopened = DocumentStore::new(from_ron).expect("reopened store is valid");
    assert_eq!(
        authored_shear(&reopened, "chest", 0.5).map(|key| key.value),
        Some(Vec2::new(0.25, -0.5))
    );
    let error = reopened.undo(0).expect_err("a reopened store has no history");
    assert_eq!(error.code, ErrorCode::InvalidArgument);

    let json = authored.to_json().expect("JSON serializes");
    assert!(json.contains("shear"), "{json}");
    let from_json = AnimDocument::from_json(&json).expect("JSON reopens");
    assert_eq!(from_json, authored);
}

#[test]
fn shear_key_lock_protects_only_the_shear_channel() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    let authored = Vec2::new(0.2, 0.1);
    store
        .apply(0, set_shear("chest", 0.5, authored))
        .expect("shear key accepted");
    store
        .apply(1, lock(vec![shear_key("chest", 0.5)]))
        .expect("shear channel key locks");
    let before = store.snapshot();

    for (label, command) in [
        ("overwrite", set_shear("chest", 0.5, Vec2::new(0.9, 0.9))),
        ("move", move_shear("chest", 0.5, 0.6)),
        ("remove", remove_shear("chest", 0.5)),
    ] {
        let error = store
            .apply(2, command)
            .expect_err(&format!("{label} must be refused"));
        assert_eq!(error.code, ErrorCode::InvalidArgument, "{label}");
        assert_eq!(store.revision(), 2, "{label} adds no revision");
        assert_eq!(store.document(), &before.document, "{label}");
    }
    assert_eq!(
        authored_shear(&store, "chest", 0.5).map(|key| key.value),
        Some(authored)
    );

    // Another channel at the same time and node stays editable.
    store
        .apply(
            2,
            Command::SetKeyframe {
                clip: ClipId::from(CLIP),
                node: node("chest"),
                channel: TransformChannel::Rotation,
                time_s: 0.5,
                value: KeyValue::Scalar(0.3),
                interpolation: Interpolation::Linear,
            },
        )
        .expect("rotation at the locked shear time stays editable");

    let error = store
        .apply(3, lock(vec![shear_key("chest", 0.6)]))
        .expect_err("locking a missing shear key is unknown");
    assert_eq!(error.code, ErrorCode::UnknownId);

    store
        .apply(3, lock(vec![]))
        .expect("unlocking accepts the move");
    store
        .apply(4, move_shear("chest", 0.5, 0.6))
        .expect("the shear key moves after an explicit unlock");
    assert_eq!(
        authored_shear(&store, "chest", 0.6).map(|key| key.value),
        Some(authored)
    );
}

#[test]
fn shear_time_range_lock_protects_key_times_and_values() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    store
        .apply(0, set_shear("chest", 0.3, Vec2::new(0.1, 0.0)))
        .expect("shear key accepted");
    store
        .apply(
            1,
            Command::SetLockedTimeRanges {
                ranges: vec![LockedTimeRange {
                    clip: ClipId::from(CLIP),
                    start_s: 0.25,
                    end_s: 0.5,
                }],
            },
        )
        .expect("time range lock accepted");
    let before = store.snapshot();

    for (label, command) in [
        ("move out", move_shear("chest", 0.3, 0.6)),
        ("insert", set_shear("chest", 0.4, Vec2::new(0.2, 0.0))),
        ("remove", remove_shear("chest", 0.3)),
    ] {
        let error = store
            .apply(2, command)
            .expect_err(&format!("{label} must be refused"));
        assert_eq!(error.code, ErrorCode::InvalidArgument, "{label}");
        assert_eq!(store.document(), &before.document, "{label}");
    }

    store
        .apply(2, set_shear("chest", 0.3, Vec2::new(0.4, 0.0)))
        .expect("an in-range value edit keeps the protected key set");
    assert_eq!(
        authored_shear(&store, "chest", 0.3).map(|key| key.value),
        Some(Vec2::new(0.4, 0.0))
    );
}

#[test]
fn legacy_documents_keep_shear_omitted_and_reject_bad_values() {
    let document = orbit_document();
    assert!(document
        .skeleton
        .nodes
        .iter()
        .all(|entry| entry.local.shear.is_zero() && entry.rest.shear.is_zero()));
    let json = document.to_json().expect("JSON serializes");
    assert!(!json.contains("shear"), "{json}");
    let ron = document.to_ron().expect("RON serializes");
    assert!(!ron.contains("shear"), "{ron}");
    assert_eq!(
        AnimDocument::from_json(&json).expect("JSON reopens"),
        document
    );
    assert_eq!(AnimDocument::from_ron(&ron).expect("RON reopens"), document);

    let mut store = DocumentStore::new(document).expect("valid store");
    let before = store.snapshot();
    for (label, value, time_s) in [
        ("non-finite component", Vec2::new(f64::NAN, 0.0), 0.3),
        ("non-finite time", Vec2::new(0.1, 0.0), f64::INFINITY),
    ] {
        let error = store
            .apply(0, set_shear("chest", time_s, value))
            .expect_err(&format!("{label} must be refused"));
        assert_eq!(store.revision(), 0, "{label}");
        assert_eq!(store.document(), &before.document, "{label}");
        assert!(
            matches!(
                error.code,
                ErrorCode::InvalidArgument | ErrorCode::InvalidDocument
            ),
            "{label}: {:?}",
            error.code
        );
    }
}
