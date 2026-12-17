use std::cell::RefCell;
use std::rc::Rc;

use avengine_animator_document::{
    ApplyResponse, Command, CommandError, DocumentStore, ErrorCode, KeyValue, TransformChannel,
};
use avengine_animator_schema::{
    AnimDocument, AssetId, ClipId, Interpolation, NodeId, SCHEMA_VERSION_V5, SCHEMA_VERSION_V6, Vec2,
};
use serde_json::Value;

const ORBIT_JSON: &str = include_str!("../../../editor/demo/orbit.json");
const LEGACY_RON: &str = include_str!("../../schema/tests/fixtures/rig_v1.ron");

fn orbit_document() -> AnimDocument {
    AnimDocument::from_json(ORBIT_JSON).expect("orbit fixture is valid")
}

fn set_rotation(time_s: f64, value: f64) -> Command {
    Command::SetKeyframe {
        clip: ClipId::from("wave"),
        node: NodeId::from("upper_arm.L"),
        channel: TransformChannel::Rotation,
        time_s,
        value: KeyValue::Scalar(value),
        interpolation: Interpolation::Stepped,
    }
}

fn request(base_revision: u64, command: &Command) -> String {
    serde_json::to_string(&serde_json::json!({
        "base_revision": base_revision,
        "command": command,
    }))
    .expect("request serializes")
}

#[test]
fn new_store_starts_at_revision_zero_and_snapshots() {
    let document = orbit_document();
    let store = DocumentStore::new(document.clone()).expect("valid store");
    assert_eq!(store.revision(), 0);
    let snapshot = store.snapshot();
    assert_eq!(snapshot.revision, 0);
    assert_eq!(snapshot.document, document);
    assert_eq!(store.document(), &document);
}

#[test]
fn new_store_rejects_invalid_document() {
    let mut document = orbit_document();
    document.schema_version = SCHEMA_VERSION_V6 + 1;
    let error = DocumentStore::new(document).expect_err("unsupported version rejected");
    assert!(matches!(
        error,
        avengine_animator_schema::ValidationError::UnsupportedVersion { found, .. }
            if found == SCHEMA_VERSION_V6 + 1
    ));
}

#[test]
fn set_move_remove_keyframes_with_interpolation() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");

    let interpolation = Interpolation::CubicBezier {
        control1: Vec2::new(0.25, 0.0),
        control2: Vec2::new(0.75, 1.0),
    };
    let rev = store
        .apply(
            0,
            Command::SetKeyframe {
                clip: ClipId::from("wave"),
                node: NodeId::from("upper_arm.L"),
                channel: TransformChannel::Rotation,
                time_s: 0.25,
                value: KeyValue::Scalar(0.5),
                interpolation,
            },
        )
        .expect("insert key");
    assert_eq!(rev, 1);

    let track = store
        .document()
        .clips
        .iter()
        .find(|clip| clip.id.as_str() == "wave")
        .unwrap()
        .transform_tracks
        .iter()
        .find(|track| track.node.as_str() == "upper_arm.L")
        .unwrap();
    let times: Vec<f64> = track.rotation.iter().map(|key| key.time_s).collect();
    assert_eq!(times, vec![0.0, 0.25, 0.5, 1.0, 1.5, 2.0]);
    let inserted = track
        .rotation
        .iter()
        .find(|key| key.time_s == 0.25)
        .unwrap();
    assert_eq!(inserted.value, 0.5);
    assert_eq!(inserted.interpolation, interpolation);

    let rev = store
        .apply(
            1,
            Command::MoveKeyframe {
                clip: ClipId::from("wave"),
                node: NodeId::from("upper_arm.L"),
                channel: TransformChannel::Rotation,
                from_time_s: 0.25,
                to_time_s: 0.3,
            },
        )
        .expect("move key");
    assert_eq!(rev, 2);
    let track = store
        .document()
        .clips
        .iter()
        .find(|clip| clip.id.as_str() == "wave")
        .unwrap()
        .transform_tracks
        .iter()
        .find(|track| track.node.as_str() == "upper_arm.L")
        .unwrap();
    let moved = track.rotation.iter().find(|key| key.time_s == 0.3).unwrap();
    assert_eq!(moved.value, 0.5);
    assert_eq!(moved.interpolation, interpolation);

    let rev = store
        .apply(
            2,
            Command::RemoveKeyframe {
                clip: ClipId::from("wave"),
                node: NodeId::from("upper_arm.L"),
                channel: TransformChannel::Rotation,
                time_s: 0.3,
            },
        )
        .expect("remove key");
    assert_eq!(rev, 3);
    let track = store
        .document()
        .clips
        .iter()
        .find(|clip| clip.id.as_str() == "wave")
        .unwrap()
        .transform_tracks
        .iter()
        .find(|track| track.node.as_str() == "upper_arm.L")
        .unwrap();
    assert!(track.rotation.iter().all(|key| key.time_s != 0.3));

    // Replacement at an existing time updates both value and interpolation.
    store
        .apply(
            3,
            Command::SetKeyframe {
                clip: ClipId::from("wave"),
                node: NodeId::from("upper_arm.L"),
                channel: TransformChannel::Rotation,
                time_s: 0.5,
                value: KeyValue::Scalar(-1.0),
                interpolation: Interpolation::Linear,
            },
        )
        .expect("replace key");
    let track = store
        .document()
        .clips
        .iter()
        .find(|clip| clip.id.as_str() == "wave")
        .unwrap()
        .transform_tracks
        .iter()
        .find(|track| track.node.as_str() == "upper_arm.L")
        .unwrap();
    let replaced = track.rotation.iter().find(|key| key.time_s == 0.5).unwrap();
    assert_eq!(replaced.value, -1.0);
    assert_eq!(replaced.interpolation, Interpolation::Linear);
}

#[test]
fn translation_and_scale_require_vec2_and_tracks_are_created() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    let error = store
        .apply(
            0,
            Command::SetKeyframe {
                clip: ClipId::from("wave"),
                node: NodeId::from("head"),
                channel: TransformChannel::Translation,
                time_s: 0.125,
                value: KeyValue::Scalar(1.0),
                interpolation: Interpolation::Linear,
            },
        )
        .expect_err("scalar translation rejected");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(store.revision(), 0);

    store
        .apply(
            0,
            Command::SetKeyframe {
                clip: ClipId::from("wave"),
                node: NodeId::from("head"),
                channel: TransformChannel::Translation,
                time_s: 0.125,
                value: KeyValue::Vec2(Vec2::new(4.0, -2.0)),
                interpolation: Interpolation::Linear,
            },
        )
        .expect("translation key creates track");
    store
        .apply(
            1,
            Command::SetKeyframe {
                clip: ClipId::from("wave"),
                node: NodeId::from("head"),
                channel: TransformChannel::Scale,
                time_s: 0.25,
                value: KeyValue::Vec2(Vec2::new(1.2, 0.8)),
                interpolation: Interpolation::Stepped,
            },
        )
        .expect("scale key");
    let clip = store
        .document()
        .clips
        .iter()
        .find(|clip| clip.id.as_str() == "wave")
        .unwrap();
    let track = clip
        .transform_tracks
        .iter()
        .find(|track| track.node.as_str() == "head")
        .expect("track created for head");
    assert_eq!(track.translation[0].value, Vec2::new(4.0, -2.0));
    assert_eq!(track.scale[0].value, Vec2::new(1.2, 0.8));
}

#[test]
fn stale_revision_uses_exact_json_failure_envelope() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    let success = store.apply_json(&request(0, &set_rotation(0.25, 0.25)));
    let value: Value = serde_json::from_str(&success).unwrap();
    assert_eq!(value, serde_json::json!({ "ok": true, "revision": 1 }));

    let failure = store.apply_json(&request(0, &set_rotation(0.3, 0.5)));
    let value: Value = serde_json::from_str(&failure).unwrap();
    assert_eq!(
        value,
        serde_json::json!({
            "ok": false,
            "revision": 1,
            "error": {
                "code": "stale_revision",
                "message": "base_revision 0 does not match current revision 1",
                "expected": 0,
                "actual": 1
            }
        })
    );
    assert_eq!(store.revision(), 1);
    let parsed: ApplyResponse = serde_json::from_str(&failure).unwrap();
    match parsed {
        ApplyResponse::Failure(response) => {
            assert_eq!(response.error.code, ErrorCode::StaleRevision);
            assert_eq!(response.error.expected, Some(0));
            assert_eq!(response.error.actual, Some(1));
        }
        ApplyResponse::Success(_) => panic!("expected failure envelope"),
    }
}

#[test]
fn json_request_success_failure_and_parse_error() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    let body = serde_json::json!({
        "base_revision": 0,
        "command": {
            "type": "set_keyframe",
            "clip": "wave",
            "node": "upper_arm.L",
            "channel": "rotation",
            "time_s": 0.4,
            "value": 0.25,
            "interpolation": { "mode": "linear" }
        }
    });
    let success = store.apply_json(&body.to_string());
    assert_eq!(
        serde_json::from_str::<Value>(&success).unwrap(),
        serde_json::json!({ "ok": true, "revision": 1 })
    );

    let unknown = serde_json::json!({
        "base_revision": 1,
        "command": {
            "type": "remove_keyframe",
            "clip": "missing",
            "node": "upper_arm.L",
            "channel": "rotation",
            "time_s": 0.4
        }
    });
    let failure: Value = serde_json::from_str(&store.apply_json(&unknown.to_string())).unwrap();
    assert_eq!(failure["ok"], false);
    assert_eq!(failure["revision"], 1);
    assert_eq!(failure["error"]["code"], "unknown_id");

    let parse_failure: Value = serde_json::from_str(&store.apply_json("{not json")).unwrap();
    assert_eq!(parse_failure["ok"], false);
    assert_eq!(parse_failure["revision"], 1);
    assert_eq!(parse_failure["error"]["code"], "parse_error");
    assert_eq!(store.revision(), 1);
}

#[test]
fn atomic_batch_rolls_back_everything_on_failure() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    let before = store.snapshot();
    let notified = Rc::new(RefCell::new(Vec::new()));
    let sink = Rc::clone(&notified);
    let _subscription = store.subscribe(move |event| sink.borrow_mut().push(event.revision));

    let batch = Command::Batch {
        commands: vec![
            set_rotation(0.25, 0.25),
            Command::SetKeyframe {
                clip: ClipId::from("wave"),
                node: NodeId::from("head"),
                channel: TransformChannel::Translation,
                time_s: 0.5,
                value: KeyValue::Vec2(Vec2::new(1.0, 2.0)),
                interpolation: Interpolation::Linear,
            },
            // Out of range key fails whole-document validation.
            set_rotation(3.0, 1.0),
        ],
    };
    let error = store.apply(0, batch).expect_err("batch fails validation");
    assert_eq!(error.code, ErrorCode::InvalidDocument);
    assert_eq!(error.variant.as_deref(), Some("InvalidValue"));
    assert!(error.message.contains("InvalidValue"));
    assert_eq!(store.snapshot(), before);
    assert_eq!(store.revision(), 0);
    assert!(notified.borrow().is_empty());
    assert_eq!(store.undo(0).unwrap_err().code, ErrorCode::InvalidArgument);

    let batch = Command::Batch {
        commands: vec![set_rotation(0.25, 0.25), set_rotation(0.3, 0.4)],
    };
    assert_eq!(store.apply(0, batch).unwrap(), 1);
    assert_eq!(*notified.borrow(), vec![1]);
    assert_eq!(store.undo(1).unwrap(), 2);
    assert_eq!(*notified.borrow(), vec![1, 2]);
}

#[test]
fn failed_batch_keeps_the_redo_stack_and_a_commit_is_one_history_step() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");

    // Build a nonempty redo stack: commit one keyframe, then undo it.
    assert_eq!(store.apply(0, set_rotation(0.25, 0.5)).unwrap(), 1);
    let applied = store.snapshot();
    assert_eq!(store.undo(1).unwrap(), 2);
    let undone = store.snapshot();
    assert_ne!(undone.document, applied.document);

    // Two writes that would succeed, then a last command that fails.
    let failing = Command::Batch {
        commands: vec![
            set_rotation(0.5, 0.25),
            Command::SetKeyframe {
                clip: ClipId::from("wave"),
                node: NodeId::from("head"),
                channel: TransformChannel::Translation,
                time_s: 0.5,
                value: KeyValue::Vec2(Vec2::new(1.0, 2.0)),
                interpolation: Interpolation::Linear,
            },
            Command::RemoveKeyframe {
                clip: ClipId::from("wave"),
                node: NodeId::from("forearm.R"),
                channel: TransformChannel::Rotation,
                time_s: 9.99,
            },
        ],
    };
    let error = store
        .apply(2, failing)
        .expect_err("batch fails on its last command");
    assert_eq!(error.code, ErrorCode::UnknownId);
    // Document, revision and both history stacks are untouched.
    assert_eq!(store.snapshot(), undone);
    assert_eq!(store.revision(), 2);
    assert_eq!(store.redo(2).unwrap(), 3);
    assert_eq!(store.snapshot().document, applied.document);

    // A committed batch is one history step: one undo reverts both writes.
    let batch = Command::Batch {
        commands: vec![set_rotation(0.5, 0.25), set_rotation(0.75, -0.5)],
    };
    assert_eq!(store.apply(3, batch).unwrap(), 4);
    let committed = store.snapshot();
    assert_eq!(store.undo(4).unwrap(), 5);
    assert_eq!(store.snapshot().document, applied.document);
    assert_eq!(store.redo(5).unwrap(), 6);
    assert_eq!(store.snapshot().document, committed.document);
}

#[test]
fn failed_command_leaves_all_state_and_history_unchanged() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    store.apply(0, set_rotation(0.25, 0.25)).unwrap();
    let before = store.snapshot();

    let error: CommandError = store
        .apply(
            1,
            Command::SetKeyframe {
                clip: ClipId::from("wave"),
                node: NodeId::from("upper_arm.L"),
                channel: TransformChannel::Rotation,
                time_s: 0.5,
                value: KeyValue::Scalar(0.0),
                interpolation: Interpolation::CubicBezier {
                    control1: Vec2::new(-0.5, 0.0),
                    control2: Vec2::new(0.5, 1.0),
                },
            },
        )
        .expect_err("invalid Bezier control x rejected");
    assert_eq!(error.code, ErrorCode::InvalidDocument);
    assert_eq!(error.variant.as_deref(), Some("InvalidValue"));
    assert_eq!(store.snapshot(), before);
    assert_eq!(store.revision(), 1);
    assert_eq!(store.undo(1).unwrap(), 2);
    assert_eq!(store.redo(2).unwrap(), 3);
}

#[test]
fn unknown_ids_and_invalid_arguments_are_reported_atomically() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    let before = store.snapshot();

    let error = store
        .apply(
            0,
            Command::SetKeyframe {
                clip: ClipId::from("missing"),
                node: NodeId::from("upper_arm.L"),
                channel: TransformChannel::Rotation,
                time_s: 0.25,
                value: KeyValue::Scalar(0.0),
                interpolation: Interpolation::Stepped,
            },
        )
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::UnknownId);
    assert_eq!(store.snapshot(), before);

    let error = store
        .apply(
            0,
            Command::SetKeyframe {
                clip: ClipId::from("wave"),
                node: NodeId::from("missing"),
                channel: TransformChannel::Rotation,
                time_s: 0.25,
                value: KeyValue::Scalar(0.0),
                interpolation: Interpolation::Stepped,
            },
        )
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::UnknownId);

    let error = store
        .apply(
            0,
            Command::RemoveKeyframe {
                clip: ClipId::from("wave"),
                node: NodeId::from("upper_arm.L"),
                channel: TransformChannel::Rotation,
                time_s: 0.123,
            },
        )
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::UnknownId);

    let error = store
        .apply(
            0,
            Command::MoveKeyframe {
                clip: ClipId::from("wave"),
                node: NodeId::from("upper_arm.L"),
                channel: TransformChannel::Rotation,
                from_time_s: 0.0,
                to_time_s: 0.5,
            },
        )
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::InvalidArgument);

    let error = store
        .apply(
            0,
            Command::SetKeyframe {
                clip: ClipId::from("wave"),
                node: NodeId::from("upper_arm.L"),
                channel: TransformChannel::Rotation,
                time_s: f64::NAN,
                value: KeyValue::Scalar(0.0),
                interpolation: Interpolation::Stepped,
            },
        )
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(store.snapshot(), before);
}

#[test]
fn undo_redo_bounded_and_redo_cleared_by_new_edit() {
    let mut store = DocumentStore::with_history_limit(orbit_document(), 2).expect("store");
    let notified = Rc::new(RefCell::new(Vec::new()));
    let sink = Rc::clone(&notified);
    let subscription = store.subscribe(move |event| sink.borrow_mut().push(event.revision));

    assert_eq!(store.apply(0, set_rotation(0.25, 0.1)).unwrap(), 1);
    assert_eq!(store.apply(1, set_rotation(0.3, 0.2)).unwrap(), 2);
    assert_eq!(store.apply(2, set_rotation(0.35, 0.3)).unwrap(), 3);
    assert_eq!(*notified.borrow(), vec![1, 2, 3]);

    // Revision 0 history was evicted: only revisions 1 and 2 can be undone.
    assert_eq!(store.undo(3).unwrap(), 4);
    assert_eq!(store.undo(4).unwrap(), 5);
    let error = store.undo(5).unwrap_err();
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(store.revision(), 5);
    assert_eq!(*notified.borrow(), vec![1, 2, 3, 4, 5]);

    // Undo then apply a new command clears redo, while revisions keep growing.
    assert_eq!(store.redo(5).unwrap(), 6);
    store.apply(6, set_rotation(0.4, 0.9)).unwrap();
    let error = store.redo(7).unwrap_err();
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(store.revision(), 7);

    // Stale undo/redo are rejected.
    assert_eq!(store.undo(6).unwrap_err().code, ErrorCode::StaleRevision);
    drop(subscription);
    assert_eq!(store.apply(7, set_rotation(0.45, 0.1)).unwrap(), 8);
    assert_eq!(*notified.borrow(), vec![1, 2, 3, 4, 5, 6, 7]);
}

#[test]
fn replace_document_accepts_arbitrary_schema_edits_and_ron_roundtrip() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    let mut edited = store.document().clone();
    edited.name = "Orbit edited".to_owned();
    edited.skeleton.nodes[0].local.translation = Vec2::new(10.0, 20.0);
    let rev = store
        .apply(
            0,
            Command::ReplaceDocument {
                document: edited.clone(),
            },
        )
        .unwrap();
    assert_eq!(rev, 1);
    assert_eq!(store.document(), &edited);
    assert_eq!(edited.validate(), Ok(()));

    let ron = store.document().to_ron().unwrap();
    let reparsed = AnimDocument::from_ron(&ron).unwrap();
    assert_eq!(reparsed, edited);

    // Invalid replacement is rejected and leaves the store untouched.
    let before = store.snapshot();
    let mut invalid = edited.clone();
    invalid.schema_version = SCHEMA_VERSION_V6 + 1;
    let error = store
        .apply(1, Command::ReplaceDocument { document: invalid })
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::UnsupportedSchemaVersion);
    assert_eq!(store.snapshot(), before);

    let mut invalid = edited.clone();
    invalid.skeleton.nodes[0].local.translation.x = f64::NAN;
    let error = store
        .apply(1, Command::ReplaceDocument { document: invalid })
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::InvalidDocument);
    assert_eq!(error.variant.as_deref(), Some("InvalidNumber"));
    assert_eq!(store.snapshot(), before);
}

#[test]
fn orbit_edit_ron_roundtrip_and_undo_redo() {
    let mut store = DocumentStore::new(orbit_document()).expect("orbit valid");
    store
        .apply(0, set_rotation(0.25, 0.5))
        .expect("edit orbit wave");
    let edited = store.document().clone();
    let ron = edited.to_ron().unwrap();
    let roundtrip = AnimDocument::from_ron(&ron).unwrap();
    assert_eq!(roundtrip, edited);
    let json = edited.to_json().unwrap();
    assert_eq!(AnimDocument::from_json(&json).unwrap(), edited);

    let rev = store.undo(1).unwrap();
    assert_eq!(rev, 2);
    assert!(
        store
            .document()
            .clips
            .iter()
            .find(|clip| clip.id.as_str() == "wave")
            .unwrap()
            .transform_tracks
            .iter()
            .find(|track| track.node.as_str() == "upper_arm.L")
            .unwrap()
            .rotation
            .iter()
            .all(|key| key.time_s != 0.25)
    );
    let rev = store.redo(2).unwrap();
    assert_eq!(rev, 3);
    assert!(
        store
            .document()
            .clips
            .iter()
            .find(|clip| clip.id.as_str() == "wave")
            .unwrap()
            .transform_tracks
            .iter()
            .find(|track| track.node.as_str() == "upper_arm.L")
            .unwrap()
            .rotation
            .iter()
            .any(|key| key.time_s == 0.25)
    );
}

#[test]
fn texture_references_survive_revisions_undo_redo_and_roundtrips() {
    let mut base = orbit_document();
    base.textures
        .insert(AssetId::new("hero_body"), "parts/body.png".to_owned());
    base.textures
        .insert(AssetId::new("hero_arm"), "parts/arms/arm.webp".to_owned());
    let mut store = DocumentStore::new(base.clone()).expect("store with textures");

    let rev = store.apply(0, set_rotation(0.25, 0.5)).unwrap();
    assert_eq!(rev, 1);
    assert_eq!(store.document().textures, base.textures);

    let rev = store.undo(1).unwrap();
    assert_eq!(rev, 2);
    assert_eq!(store.document(), &base);

    let rev = store.redo(2).unwrap();
    assert_eq!(rev, 3);
    assert_eq!(store.snapshot().document.textures, base.textures);

    // Both encodings keep the map, so a saved document reopens with it.
    let json = store.document().to_json().unwrap();
    let ron = store.document().to_ron().unwrap();
    assert!(json.contains("parts/body.png"));
    assert!(ron.contains("parts/arms/arm.webp"));
    assert_eq!(
        AnimDocument::from_json(&json).unwrap().textures,
        base.textures
    );
    assert_eq!(
        AnimDocument::from_ron(&ron).unwrap().textures,
        base.textures
    );
}

#[test]
fn repeated_undo_redo_cycles_restore_exact_reference_snapshots() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    let origin = store.snapshot();

    // A single keyframe write.
    assert_eq!(store.apply(0, set_rotation(0.25, 0.5)).unwrap(), 1);
    let after_first = store.snapshot();

    // Removing an existing keyframe of another bone.
    assert_eq!(
        store
            .apply(
                1,
                Command::RemoveKeyframe {
                    clip: ClipId::from("wave"),
                    node: NodeId::from("forearm.R"),
                    channel: TransformChannel::Rotation,
                    time_s: 0.5,
                },
            )
            .unwrap(),
        2
    );
    let after_second = store.snapshot();

    // One grouped transaction mixing a translation write and a rotation write.
    let batch = Command::Batch {
        commands: vec![
            Command::SetKeyframe {
                clip: ClipId::from("wave"),
                node: NodeId::from("head"),
                channel: TransformChannel::Translation,
                time_s: 0.5,
                value: KeyValue::Vec2(Vec2::new(1.0, 2.0)),
                interpolation: Interpolation::Linear,
            },
            set_rotation(1.0, -0.25),
        ],
    };
    assert_eq!(store.apply(2, batch).unwrap(), 3);
    let after_batch = store.snapshot();

    // A further single edit on top of the grouped transaction.
    assert_eq!(store.apply(3, set_rotation(1.5, 0.8)).unwrap(), 4);
    let after_fourth = store.snapshot();

    let references = [after_first, after_second, after_batch, after_fourth];

    // Two full rounds: four undos back to the origin, then four redos.
    for round in 0..2 {
        let mut revision = 4 + round * 8;
        for reference in references[..3].iter().rev() {
            assert_eq!(store.undo(revision).unwrap(), revision + 1);
            revision += 1;
            assert_eq!(store.revision(), revision);
            assert_eq!(store.snapshot().document, reference.document);
        }
        assert_eq!(store.undo(revision).unwrap(), revision + 1);
        revision += 1;
        assert_eq!(store.snapshot().document, origin.document);
        assert_eq!(store.revision(), revision);
        assert_eq!(store.snapshot().revision, revision);

        for reference in references.iter() {
            assert_eq!(store.redo(revision).unwrap(), revision + 1);
            revision += 1;
            assert_eq!(store.revision(), revision);
            assert_eq!(store.snapshot().document, reference.document);
        }
    }
    assert_eq!(store.revision(), 20);
}

#[test]
fn edited_legacy_fixture_reopens_at_revision_zero_without_history() {
    let legacy = AnimDocument::from_ron(LEGACY_RON).expect("legacy fixture is valid");
    let mut store = DocumentStore::new(legacy.clone()).expect("legacy store");

    let rev = store
        .apply(
            0,
            Command::SetKeyframe {
                clip: ClipId::from("idle"),
                node: NodeId::from("arm"),
                channel: TransformChannel::Rotation,
                time_s: 0.2,
                value: KeyValue::Scalar(0.1),
                interpolation: Interpolation::Linear,
            },
        )
        .expect("legacy edit applies");
    assert_eq!(rev, 1);
    assert_ne!(store.document(), &legacy);

    let edited = store.document().clone();
    let saved = [
        AnimDocument::from_json(&edited.to_json().expect("JSON serialization"))
            .expect("saved JSON reopens"),
        AnimDocument::from_ron(&edited.to_ron().expect("RON serialization"))
            .expect("saved RON reopens"),
    ];
    for reopened_document in saved {
        assert_eq!(reopened_document, edited);
        let mut reopened =
            DocumentStore::new(reopened_document).expect("saved document opens a store");
        assert_eq!(reopened.revision(), 0, "a reopened store starts at revision zero");
        assert_eq!(
            reopened.undo(0).unwrap_err().code,
            ErrorCode::InvalidArgument,
            "reopening does not restore undo history"
        );
        assert_eq!(
            reopened.redo(0).unwrap_err().code,
            ErrorCode::InvalidArgument,
            "reopening does not restore redo history"
        );
    }
}
