//! Focused tests for keyed path knot and handle deformation (schema v8).
//!
//! Covered here: both a knot and a cubic handle are upserted through the
//! command, sparse offsets stay sorted and unique, the topology binding is
//! captured on the first key and refuses a re-authored curve, invalid keys are
//! refused atomically, a batch of deformation and placement edits is one undo
//! step, and a document keeps independent `start`, `spacing` and deformation
//! state across save and reopen in RON and JSON.

use avengine_animator_document::{Command, DocumentStore, ErrorCode};
use avengine_animator_schema::{
    AnimDocument, ConstraintKind, Interpolation, PathKeyChannel, PathMode, PathPointOffset,
    PathSegment, PathSpec, PathTopologyBinding, SCHEMA_VERSION_V2, SCHEMA_VERSION_V8, Vec2,
};

const FIXTURE_RON: &str = include_str!("../../schema/tests/fixtures/rig_v1.ron");

/// One cubic curve with a start knot and two handles: four authored points.
fn curve_path() -> PathSpec {
    PathSpec::new(
        Vec2::ZERO,
        vec![PathSegment::Cubic {
            control1: Vec2::new(1.0, 1.0),
            control2: Vec2::new(2.0, -1.0),
            to: Vec2::new(4.0, 0.0),
        }],
        false,
    )
}

fn path_constraint(path: PathSpec) -> Command {
    Command::AddConstraint {
        id: "chain_on_path".into(),
        name: String::new(),
        enabled: true,
        blend: 1.0,
        kind: ConstraintKind::BonePath {
            chain: vec!["body".into(), "arm".into()],
            path,
            spacing: 1.0,
            start: 0.0,
            mode: PathMode::default(),
        },
    }
}

fn store_with_path(path: PathSpec) -> DocumentStore {
    let mut store =
        DocumentStore::new(AnimDocument::from_ron(FIXTURE_RON).expect("fixture parses"))
            .expect("fixture store");
    let revision = store.revision();
    store
        .apply(revision, path_constraint(path))
        .expect("path constraint applies");
    store
}

fn offset(point: u16, x: f64, y: f64) -> PathPointOffset {
    PathPointOffset {
        point,
        offset: Vec2::new(x, y),
    }
}

fn set_deform(time_s: f64, offsets: Vec<PathPointOffset>) -> Command {
    Command::SetPathDeformKey {
        clip: "idle".into(),
        constraint: "chain_on_path".into(),
        time_s,
        offsets,
        interpolation: Interpolation::Linear,
    }
}

fn remove_deform(time_s: f64) -> Command {
    Command::RemovePathDeformKey {
        clip: "idle".into(),
        constraint: "chain_on_path".into(),
        time_s,
    }
}

fn set_key(channel: PathKeyChannel, time_s: f64, value: f64) -> Command {
    Command::SetPathKey {
        clip: "idle".into(),
        constraint: "chain_on_path".into(),
        channel,
        time_s,
        value,
        interpolation: Interpolation::Linear,
    }
}

fn topology() -> PathTopologyBinding {
    PathTopologyBinding {
        points: vec![
            Vec2::ZERO,
            Vec2::new(1.0, 1.0),
            Vec2::new(2.0, -1.0),
            Vec2::new(4.0, 0.0),
        ],
        closed: false,
    }
}

#[test]
fn deform_keys_upsert_sorted_sparse_offsets_and_prune_their_block() {
    let mut store = store_with_path(curve_path());
    let mut revision = store.revision();
    assert_eq!(
        store.document().schema_version,
        SCHEMA_VERSION_V2,
        "the bone_path constraint alone upgrades to v2"
    );

    // Entries arrive out of order and are sorted, because their order carries
    // no meaning; the knot and both handles belong to one sparse key.
    revision = store
        .apply(
            revision,
            set_deform(0.25, vec![offset(2, 0.5, 0.5), offset(0, 1.0, 0.0)]),
        )
        .expect("first deformation key");
    assert_eq!(
        store.document().schema_version,
        SCHEMA_VERSION_V8,
        "a deformation key upgrades to v8"
    );
    let track = &store.document().clips[0].path_tracks[0];
    let deform = track.deform.as_ref().expect("deform block");
    assert_eq!(deform.topology, topology(), "the first key binds the curve");
    assert_eq!(deform.keys.len(), 1);
    assert_eq!(deform.keys[0].offsets[0].point, 0, "sparse points are sorted");
    assert_eq!(deform.keys[0].offsets[1].point, 2);

    // A key at an earlier time sorts before it, and an exact-time upsert
    // replaces the offsets and the interpolation in place.
    revision = store
        .apply(revision, set_deform(0.0, vec![offset(3, 0.0, 2.0)]))
        .expect("earlier key");
    revision = store
        .apply(
            revision,
            Command::SetPathDeformKey {
                clip: "idle".into(),
                constraint: "chain_on_path".into(),
                time_s: 0.25,
                offsets: vec![offset(1, -0.5, 0.25)],
                interpolation: Interpolation::Stepped,
            },
        )
        .expect("exact-time upsert");
    let keys = &store.document().clips[0].path_tracks[0]
        .deform
        .as_ref()
        .expect("deform block")
        .keys;
    assert_eq!(keys.len(), 2, "the upsert replaces instead of appending");
    assert_eq!(keys[0].time_s, 0.0);
    assert_eq!(keys[1].time_s, 0.25);
    assert_eq!(keys[1].offsets, vec![offset(1, -0.5, 0.25)]);
    assert_eq!(keys[1].interpolation, Interpolation::Stepped);

    // Removing the last key drops the block and then the now-empty track, since
    // the schema rejects an empty block and an empty track.
    revision = store
        .apply(revision, remove_deform(0.0))
        .expect("remove the first key");
    assert!(
        store.document().clips[0].path_tracks[0]
            .deform
            .is_some(),
        "one key remains"
    );
    store
        .apply(revision, remove_deform(0.25))
        .expect("remove the last key");
    assert!(
        store.document().clips[0].path_tracks.is_empty(),
        "the empty track is pruned"
    );
}

#[test]
fn deformation_keeps_independent_path_position_and_spacing() {
    let mut store = store_with_path(curve_path());
    let mut revision = store.revision();
    for command in [
        set_key(PathKeyChannel::Start, 0.0, 0.5),
        set_key(PathKeyChannel::Spacing, 0.0, 0.75),
        set_deform(0.0, vec![offset(0, 0.25, 0.25)]),
    ] {
        revision = store.apply(revision, command).expect("authoring command");
    }
    let track = &store.document().clips[0].path_tracks[0];
    assert_eq!(track.start.len(), 1);
    assert_eq!(track.spacing.len(), 1);
    assert!(track.deform.is_some());

    revision = store
        .apply(revision, remove_deform(0.0))
        .expect("remove deformation");
    let track = &store.document().clips[0].path_tracks[0];
    assert!(track.deform.is_none(), "the block is pruned");
    assert_eq!(track.start.len(), 1, "keyed position survives");
    assert_eq!(track.spacing.len(), 1, "keyed spacing survives");
    assert_eq!(track.spacing[0].value, 0.75);

    // Placement edits never drop the deformation block either.
    revision = store
        .apply(revision, set_deform(0.5, vec![offset(1, 1.0, 1.0)]))
        .expect("re-author deformation");
    revision = store
        .apply(revision, set_key(PathKeyChannel::Spacing, 0.5, 1.25))
        .expect("spacing key");
    let track = &store.document().clips[0].path_tracks[0];
    assert_eq!(track.spacing.len(), 2);
    assert_eq!(
        track
            .deform
            .as_ref()
            .expect("deform block")
            .keys
            .len(),
        1,
        "placement edits keep the deformation"
    );
    let _ = revision;
}

#[test]
fn invalid_deformation_is_refused_atomically() {
    let mut store = store_with_path(curve_path());
    let revision = store.revision();
    let snapshot = store.document().clone();

    assert_eq!(
        store
            .apply(revision, set_deform(0.5, vec![offset(0, f64::NAN, 0.0)]))
            .expect_err("non-finite offset")
            .code,
        ErrorCode::InvalidArgument
    );
    assert_eq!(
        store
            .apply(revision, set_deform(0.5, vec![offset(4, 1.0, 0.0)]))
            .expect_err("point outside the curve")
            .code,
        ErrorCode::InvalidArgument
    );
    assert_eq!(
        store
            .apply(
                revision,
                set_deform(0.5, vec![offset(1, 0.0, 0.0), offset(1, 1.0, 0.0)]),
            )
            .expect_err("duplicate point")
            .code,
        ErrorCode::InvalidArgument
    );
    // An out-of-clip time is refused by the schema validation every command
    // runs before it commits, so the store reports the invalid document.
    assert_eq!(
        store
            .apply(revision, set_deform(1.5, vec![offset(0, 1.0, 0.0)]))
            .expect_err("time beyond the clip")
            .code,
        ErrorCode::InvalidDocument
    );
    assert_eq!(
        store
            .apply(revision, remove_deform(0.5))
            .expect_err("no track yet")
            .code,
        ErrorCode::UnknownId
    );
    assert_eq!(store.document(), &snapshot, "refusals change nothing");
    assert_eq!(store.revision(), revision, "refusals write no revision");

    // A non-path constraint cannot own a deformation track.
    let mut store = store_with_path(curve_path());
    let revision = store.revision();
    store
        .apply(
            revision,
            Command::AddConstraint {
                id: "look".into(),
                name: String::new(),
                enabled: true,
                blend: 1.0,
                kind: ConstraintKind::LookAt {
                    node: "arm".into(),
                    target: Vec2::ZERO,
                    offset_rad: 0.0,
                    max_angle_rad: None,
                },
            },
        )
        .expect("look_at constraint");
    let revision = store.revision();
    assert_eq!(
        store
            .apply(
                revision,
                Command::SetPathDeformKey {
                    clip: "idle".into(),
                    constraint: "look".into(),
                    time_s: 0.5,
                    offsets: Vec::new(),
                    interpolation: Interpolation::Linear,
                },
            )
            .expect_err("look_at has no path")
            .code,
        ErrorCode::InvalidArgument
    );
}

#[test]
fn a_batch_of_deformation_and_placement_edits_is_one_undo_step() {
    let mut store = store_with_path(curve_path());
    let revision = store.revision();
    let batch = Command::Batch {
        commands: vec![
            set_key(PathKeyChannel::Start, 0.0, 0.5),
            set_key(PathKeyChannel::Spacing, 0.0, 0.75),
            set_deform(0.0, vec![offset(0, 1.0, 0.0)]),
            set_deform(0.5, vec![offset(1, 0.0, 1.0), offset(2, 0.5, 0.5)]),
        ],
    };
    let after = store.apply(revision, batch).expect("atomic batch");
    assert_eq!(after, revision + 1, "one revision for the whole batch");
    let track = &store.document().clips[0].path_tracks[0];
    assert_eq!(track.start.len(), 1);
    assert_eq!(track.spacing.len(), 1);
    assert_eq!(
        track.deform.as_ref().expect("deform block").keys.len(),
        2,
        "both knot and handle key"
    );

    store.undo(after).expect("undo the batch");
    assert_eq!(
        store.document().schema_version,
        SCHEMA_VERSION_V2,
        "undo drops the v8 upgrade with the batch"
    );
    assert!(
        store.document().clips[0].path_tracks.is_empty(),
        "undo reverses every command in the batch"
    );
    let undone = store.revision();
    store.redo(undone).expect("redo the batch");
    let keys = &store.document().clips[0].path_tracks[0]
        .deform
        .as_ref()
        .expect("deform block")
        .keys;
    assert_eq!(keys.len(), 2, "redo replays the whole batch");

    // One invalid command still refuses the whole batch without a revision.
    let revision = store.revision();
    assert_eq!(
        store
            .apply(
                revision,
                Command::Batch {
                    commands: vec![
                        set_deform(0.25, vec![offset(0, 1.0, 0.0)]),
                        set_deform(0.5, vec![offset(9, 1.0, 0.0)]),
                    ],
                },
            )
            .expect_err("one invalid deformation key")
            .code,
        ErrorCode::InvalidArgument
    );
    assert_eq!(store.revision(), revision, "the batch rolled back");
    assert_eq!(
        store.document().clips[0].path_tracks[0]
            .deform
            .as_ref()
            .expect("deform block")
            .keys
            .len(),
        2,
        "the refused batch wrote nothing"
    );
}

#[test]
fn a_reedited_path_is_refused_until_its_deformation_is_removed() {
    let mut store = store_with_path(curve_path());
    let revision = store
        .apply(store.revision(), set_deform(0.0, vec![offset(0, 1.0, 0.0)]))
        .expect("deform key");
    let mut moved = curve_path();
    moved.start = Vec2::new(0.0, 1.0);
    // The live path cannot drift away from the binding at all: the update that
    // moves it is refused by the same topology check, so a stale sparse index
    // never reaches a document.
    let revision = store.revision();
    assert_eq!(
        store
            .apply(
                revision,
                Command::UpdateConstraint {
                    id: "chain_on_path".into(),
                    name: None,
                    enabled: None,
                    blend: None,
                    kind: Some(ConstraintKind::BonePath {
                        chain: vec!["body".into(), "arm".into()],
                        path: moved.clone(),
                        spacing: 1.0,
                        start: 0.0,
                        mode: PathMode::default(),
                    }),
                },
            )
            .expect_err("moving the bound path")
            .code,
        ErrorCode::InvalidDocument
    );
    assert_eq!(store.revision(), revision, "the refusal writes no revision");
    let authored = store
        .document()
        .constraints
        .iter()
        .find(|entry| entry.id.as_str() == "chain_on_path")
        .expect("the path constraint");
    assert_eq!(
        authored.kind.path_topology(),
        Some((topology().points, false)),
        "the refused update kept the authored curve"
    );

    store
        .apply(revision, remove_deform(0.0))
        .expect("remove the stale key");
    store
        .apply(
            store.revision(),
            Command::UpdateConstraint {
                id: "chain_on_path".into(),
                name: None,
                enabled: None,
                blend: None,
                kind: Some(ConstraintKind::BonePath {
                    chain: vec!["body".into(), "arm".into()],
                    path: moved.clone(),
                    spacing: 1.0,
                    start: 0.0,
                    mode: PathMode::default(),
                }),
            },
        )
        .expect("moving the path once the keys are gone");
    store
        .apply(store.revision(), set_deform(0.5, vec![offset(1, 1.0, 0.0)]))
        .expect("re-authoring binds the moved path");
    let deform = store.document().clips[0].path_tracks[0]
        .deform
        .as_ref()
        .expect("deform block");
    assert_eq!(deform.topology.points[0], moved.start);
}

#[test]
fn repeated_insertion_and_updates_keep_an_unchanged_topology() {
    let mut store = store_with_path(curve_path());
    let mut revision = store.revision();
    for (time_s, offsets) in [
        (0.2, vec![offset(0, 1.0, 0.0)]),
        (0.6, vec![offset(2, 0.0, 1.0)]),
        (0.4, vec![offset(1, 0.5, 0.5)]),
    ] {
        revision = store
            .apply(revision, set_deform(time_s, offsets))
            .expect("a key on the same topology applies");
    }
    let before = store.document().clips[0].path_tracks[0]
        .deform
        .clone()
        .expect("deform block");
    assert_eq!(before.keys.len(), 3);
    assert_eq!(before.topology, topology(), "the binding never changes");

    // Updating an existing key on the same topology replaces its offsets in
    // place, and a further point becomes addressable without a rebind.
    revision = store
        .apply(revision, set_deform(0.4, vec![offset(3, -1.0, 0.0)]))
        .expect("an update on the same topology applies");
    let after = store.document().clips[0].path_tracks[0]
        .deform
        .clone()
        .expect("deform block");
    assert_eq!(after.topology, before.topology);
    assert_eq!(after.keys.len(), 3, "the update did not add a key");
    assert_eq!(after.keys[1].offsets, vec![offset(3, -1.0, 0.0)]);
    let _ = revision;
}

#[test]
fn save_and_reopen_keep_position_spacing_and_deformation() {
    let mut store = store_with_path(curve_path());
    let mut revision = store.revision();
    for command in [
        set_key(PathKeyChannel::Start, 0.0, 0.5),
        set_key(PathKeyChannel::Start, 0.5, 1.5),
        set_key(PathKeyChannel::Spacing, 0.0, 0.75),
        set_deform(0.0, vec![offset(0, 1.0, 0.0)]),
        set_deform(0.5, vec![offset(1, 0.0, 1.0), offset(3, -0.5, 0.0)]),
    ] {
        revision = store.apply(revision, command).expect("authoring command");
    }
    let authored = store.document().clone();
    let expected = authored.clips[0].path_tracks[0].clone();

    let reopened = AnimDocument::from_ron(&authored.to_ron().expect("RON serializes"))
        .expect("RON reopens");
    assert_eq!(reopened, authored, "RON round-trips byte-compatibly");
    assert_eq!(reopened.clips[0].path_tracks[0], expected);

    let reopened = AnimDocument::from_json(&authored.to_json().expect("JSON serializes"))
        .expect("JSON reopens");
    assert_eq!(reopened, authored, "JSON round-trips the same document");
    let track = &reopened.clips[0].path_tracks[0];
    assert_eq!(track.start.len(), 2, "keyed position survives reopen");
    assert_eq!(track.spacing.len(), 1, "keyed spacing survives reopen");
    let deform = track.deform.as_ref().expect("deformation survives reopen");
    assert_eq!(deform.topology, topology());
    assert_eq!(deform.keys.len(), 2);
    assert_eq!(deform.keys[1].offsets.len(), 2);
}
