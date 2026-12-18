//! Focused tests for keyed path placement authoring (schema v8).
//!
//! Covered here: both channels upsert and prune their track, a legacy document
//! is upgraded to v8 in the same revision, invalid spacing and non-path
//! constraints are refused atomically, undo and redo reverse and replay the
//! whole edit, and the native sampler reads the keyed placement.

use avengine_animator_document::{Command, DocumentStore, ErrorCode};
use avengine_animator_runtime::{SampleRequest, sample};
use avengine_animator_schema::{
    AnimDocument, ConstraintKind, Interpolation, PathKeyChannel, PathMode, PathSegment, PathSpec,
    SCHEMA_VERSION_V2, SCHEMA_VERSION_V8, Vec2,
};

const FIXTURE_RON: &str = include_str!("../../schema/tests/fixtures/rig_v1.ron");

fn line_path() -> PathSpec {
    PathSpec::new(
        Vec2::new(0.0, 0.0),
        vec![
            PathSegment::Line {
                to: Vec2::new(4.0, 0.0),
            },
            PathSegment::Line {
                to: Vec2::new(4.0, 4.0),
            },
        ],
        false,
    )
}

fn closed_path() -> PathSpec {
    PathSpec::new(
        Vec2::new(0.0, 0.0),
        vec![
            PathSegment::Line {
                to: Vec2::new(4.0, 0.0),
            },
            PathSegment::Line {
                to: Vec2::new(4.0, 4.0),
            },
            PathSegment::Line {
                to: Vec2::new(0.0, 4.0),
            },
        ],
        true,
    )
}

fn path_constraint(path: PathSpec, spacing: f64, start: f64) -> Command {
    Command::AddConstraint {
        id: "chain_on_path".into(),
        name: String::new(),
        enabled: true,
        blend: 1.0,
        kind: ConstraintKind::BonePath {
            chain: vec!["body".into(), "arm".into()],
            path,
            spacing,
            start,
            mode: PathMode::default(),
        },
    }
}

fn store_with_path(path: PathSpec) -> DocumentStore {
    let mut store = DocumentStore::new(
        AnimDocument::from_ron(FIXTURE_RON).expect("fixture parses"),
    )
    .expect("fixture store");
    let revision = store.revision();
    store
        .apply(revision, path_constraint(path, 1.0, 0.0))
        .expect("path constraint applies");
    store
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

fn remove_key(channel: PathKeyChannel, time_s: f64) -> Command {
    Command::RemovePathKey {
        clip: "idle".into(),
        constraint: "chain_on_path".into(),
        channel,
        time_s,
    }
}

#[test]
fn path_keys_upgrade_a_legacy_document_and_prune_their_track() {
    let mut store = store_with_path(line_path());
    let mut revision = store.revision();
    assert_eq!(
        store.document().schema_version,
        SCHEMA_VERSION_V2,
        "the bone_path constraint alone upgrades to v2"
    );
    revision = store
        .apply(revision, set_key(PathKeyChannel::Start, 0.5, 1.0))
        .expect("start key");
    assert_eq!(
        store.document().schema_version,
        SCHEMA_VERSION_V8,
        "keying upgrades to v8"
    );
    let track = &store.document().clips[0].path_tracks[0];
    assert_eq!(track.start.len(), 1);
    assert!(track.spacing.is_empty());

    revision = store
        .apply(revision, set_key(PathKeyChannel::Spacing, 0.25, 0.5))
        .expect("spacing key");
    let track = &store.document().clips[0].path_tracks[0];
    assert_eq!(track.spacing.len(), 1);
    assert_eq!(store.document().clips[0].path_tracks.len(), 1);

    revision = store
        .apply(revision, set_key(PathKeyChannel::Start, 0.0, 0.0))
        .expect("earlier start key");
    let track = &store.document().clips[0].path_tracks[0];
    assert_eq!(track.start.len(), 2);
    assert_eq!(track.start[0].time_s, 0.0, "keys stay sorted by time");

    revision = store
        .apply(revision, set_key(PathKeyChannel::Start, 0.5, 2.5))
        .expect("upsert replaces");
    let track = &store.document().clips[0].path_tracks[0];
    assert_eq!(track.start.len(), 2);
    assert!((track.start[1].value - 2.5).abs() < 1e-9);

    revision = store
        .apply(revision, remove_key(PathKeyChannel::Start, 0.0))
        .expect("remove one start key");
    revision = store
        .apply(revision, remove_key(PathKeyChannel::Start, 0.5))
        .expect("remove the last start key");
    let track = &store.document().clips[0].path_tracks[0];
    assert!(track.start.is_empty(), "the empty channel is pruned");
    assert_eq!(track.spacing.len(), 1, "the other channel is untouched");

    store
        .apply(revision, remove_key(PathKeyChannel::Spacing, 0.25))
        .expect("remove the last spacing key");
    assert!(
        store.document().clips[0].path_tracks.is_empty(),
        "the empty track is pruned"
    );
}

#[test]
fn undo_and_redo_replay_path_keys_and_the_version_upgrade() {
    let mut store = store_with_path(line_path());
    let revision = store.revision();
    store
        .apply(revision, set_key(PathKeyChannel::Spacing, 0.5, 2.0))
        .expect("spacing key");
    let after = store.revision();
    store.undo(after).expect("undo");
    assert_eq!(store.document().schema_version, SCHEMA_VERSION_V2);
    assert!(store.document().clips[0].path_tracks.is_empty());
    let undone = store.revision();
    store.redo(undone).expect("redo");
    assert_eq!(store.document().schema_version, SCHEMA_VERSION_V8);
    let track = &store.document().clips[0].path_tracks[0];
    assert!((track.spacing[0].value - 2.0).abs() < 1e-9);
}

#[test]
fn invalid_path_keys_are_refused_atomically() {
    let mut store = store_with_path(line_path());
    let revision = store.revision();
    let snapshot = store.document().clone();

    assert_eq!(
        store
            .apply(revision, set_key(PathKeyChannel::Spacing, 0.5, 0.0))
            .expect_err("zero spacing")
            .code,
        ErrorCode::InvalidArgument
    );
    assert_eq!(
        store
            .apply(revision, set_key(PathKeyChannel::Spacing, 0.5, -1.0))
            .expect_err("negative spacing")
            .code,
        ErrorCode::InvalidArgument
    );
    assert_eq!(
        store
            .apply(revision, set_key(PathKeyChannel::Start, 0.5, f64::NAN))
            .expect_err("non-finite value")
            .code,
        ErrorCode::InvalidArgument
    );
    assert_eq!(
        store
            .apply(
                revision,
                Command::SetPathKey {
                    clip: "missing".into(),
                    constraint: "chain_on_path".into(),
                    channel: PathKeyChannel::Start,
                    time_s: 0.5,
                    value: 0.5,
                    interpolation: Interpolation::Linear,
                },
            )
            .expect_err("clip required")
            .code,
        ErrorCode::UnknownId
    );
    assert_eq!(
        store
            .apply(
                revision,
                Command::SetPathKey {
                    clip: "idle".into(),
                    constraint: "missing".into(),
                    channel: PathKeyChannel::Start,
                    time_s: 0.5,
                    value: 0.5,
                    interpolation: Interpolation::Linear,
                },
            )
            .expect_err("constraint required")
            .code,
        ErrorCode::UnknownId
    );
    assert_eq!(
        store
            .apply(revision, set_key(PathKeyChannel::Start, 1.5, 0.5))
            .expect_err("time outside the clip")
            .code,
        ErrorCode::InvalidDocument
    );

    assert_eq!(store.revision(), revision, "no revision is consumed");
    assert_eq!(*store.document(), snapshot);
}

#[test]
fn non_path_constraints_reject_path_keys() {
    let mut document =
        AnimDocument::from_ron(FIXTURE_RON).expect("fixture parses");
    document.schema_version = SCHEMA_VERSION_V2;
    document.constraints.push(avengine_animator_schema::Constraint {
        id: "look".into(),
        name: String::new(),
        enabled: true,
        blend: 1.0,
        kind: ConstraintKind::LookAt {
            node: "body".into(),
            target: Vec2::new(4.0, 0.0),
            offset_rad: 0.0,
            max_angle_rad: None,
        },
    });
    let mut store = DocumentStore::new(document).expect("store");
    let revision = store.revision();
    assert_eq!(
        store
            .apply(
                revision,
                Command::SetPathKey {
                    clip: "idle".into(),
                    constraint: "look".into(),
                    channel: PathKeyChannel::Start,
                    time_s: 0.5,
                    value: 0.5,
                    interpolation: Interpolation::Linear,
                },
            )
            .expect_err("look_at has no path")
            .code,
        ErrorCode::InvalidArgument
    );
}

#[test]
fn removing_an_absent_path_key_is_unknown_id() {
    let mut store = store_with_path(line_path());
    let revision = store.revision();
    store
        .apply(revision, set_key(PathKeyChannel::Start, 0.5, 1.0))
        .expect("key");
    let after = store.revision();
    assert_eq!(
        store
            .apply(after, remove_key(PathKeyChannel::Start, 0.75))
            .expect_err("absent key")
            .code,
        ErrorCode::UnknownId
    );
    assert_eq!(
        store
            .apply(after, remove_key(PathKeyChannel::Spacing, 0.5))
            .expect_err("absent channel")
            .code,
        ErrorCode::UnknownId
    );
    assert_eq!(
        store
            .apply(after, remove_key(PathKeyChannel::Start, 0.5))
            .expect("present key"),
        after + 1
    );
}

fn body_position(document: &AnimDocument, time_s: f64) -> Vec2 {
    let request = SampleRequest {
        clip: Some("idle".into()),
        pose: None,
        skin: "default".into(),
        time_s,
    };
    let sample = sample(document, &request).expect("sample");
    let body = sample
        .nodes
        .iter()
        .find(|node| node.id.as_str() == "body")
        .expect("body node");
    body.world.transform_point(Vec2::new(0.0, 0.0))
}

#[test]
fn native_sample_reads_the_keyed_start_and_spacing() {
    let mut store = store_with_path(line_path());
    let mut revision = store.revision();
    // The authored constant puts the chain root at the path start, which is the
    // document origin; keyed values move it to the middle of the first segment
    // and then to a distance past the end of an open path, which clamps.
    revision = store
        .apply(revision, set_key(PathKeyChannel::Start, 0.0, 2.0))
        .expect("start 2");
    revision = store
        .apply(revision, set_key(PathKeyChannel::Start, 0.5, 4.0))
        .expect("start 4");
    revision = store
        .apply(revision, set_key(PathKeyChannel::Start, 1.0, 100.0))
        .expect("start past the end");
    let _ = revision;

    let middle = body_position(store.document(), 0.0);
    assert!((middle.x - 2.0).abs() < 1e-6, "half of the first segment");
    assert!(middle.y.abs() < 1e-6);

    let quarter = body_position(store.document(), 0.25);
    assert!(
        (quarter.x - 3.0).abs() < 1e-6,
        "interpolated before the path is solved"
    );

    let clamped = body_position(store.document(), 0.999);
    assert!(
        (clamped.x - 4.0).abs() < 1e-6 && (clamped.y - 4.0).abs() < 1e-6,
        "an open path clamps a keyed distance past its length"
    );
}

#[test]
fn keyed_start_wraps_on_a_closed_path() {
    let mut store = store_with_path(closed_path());
    let length = 16.0;
    let mut revision = store.revision();
    revision = store
        .apply(revision, set_key(PathKeyChannel::Start, 0.0, length))
        .expect("keyed wrap point");
    let _ = revision;
    let wrapped = body_position(store.document(), 0.0);
    assert!(
        wrapped.x.abs() < 1e-6 && wrapped.y.abs() < 1e-6,
        "a closed path wraps a keyed distance of exactly its length"
    );
}
