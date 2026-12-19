//! Persistent contact-drift correction command tests.
//!
//! A drift bake merges sampled keys with the authored ones and adds a bridge key
//! just after the corrected interval. These tests pin the resulting key times to
//! a strictly increasing series across repeated corrections, prove that a later
//! keyframe write still commits, that a locked authored key survives, and that
//! one undo removes the whole correction.

use avengine_animator_document::{
    is_locked_key, Command, DocumentStore, KeyValue, TransformChannel,
};
use avengine_animator_schema::{AnimDocument, ClipId, Interpolation, LockedKey, NodeId};

const DOCUMENT_JSON: &str = r#"{
  "schema_version": 1,
  "name": "contact_drift_commands",
  "units": { "pixels_per_unit": 1.0 },
  "skeleton": {
    "nodes": [
      {
        "id": "root",
        "name": "Root",
        "parent": null,
        "rest": {
          "translation": { "x": 0.0, "y": 0.0 },
          "rotation_rad": 0.0,
          "scale": { "x": 1.0, "y": 1.0 }
        },
        "local": {
          "translation": { "x": 0.0, "y": 0.0 },
          "rotation_rad": 0.0,
          "scale": { "x": 1.0, "y": 1.0 }
        },
        "length": null
      },
      {
        "id": "foot",
        "name": "Foot",
        "parent": "root",
        "rest": {
          "translation": { "x": 0.0, "y": 0.0 },
          "rotation_rad": 0.0,
          "scale": { "x": 1.0, "y": 1.0 }
        },
        "local": {
          "translation": { "x": 0.0, "y": 0.0 },
          "rotation_rad": 0.0,
          "scale": { "x": 1.0, "y": 1.0 }
        },
        "length": 1.0
      }
    ]
  },
  "slots": [],
  "skins": [{ "id": "default", "name": "Default", "slots": [] }],
  "default_skin": "default",
  "layers": [{ "id": "base", "name": "Base", "visible": true, "locked": false, "mask": null }],
  "clips": [
    {
      "id": "plant",
      "name": "Plant",
      "duration_s": 1.0,
      "looping": false,
      "transform_tracks": [
        {
          "node": "root",
          "translation": [
            { "time_s": 0.0, "value": { "x": 0.0, "y": 0.0 } },
            { "time_s": 0.5, "value": { "x": 2.0, "y": 0.0 } },
            { "time_s": 1.0, "value": { "x": 4.0, "y": 0.0 } }
          ]
        },
        {
          "node": "foot",
          "translation": [
            { "time_s": 0.25, "value": { "x": 0.0, "y": 0.0 } },
            { "time_s": 0.75, "value": { "x": 0.5, "y": 0.0 } }
          ],
          "rotation": [
            { "time_s": 0.0, "value": 0.0 },
            { "time_s": 1.0, "value": 0.5 }
          ]
        }
      ]
    }
  ]
}"#;

fn store() -> DocumentStore {
    DocumentStore::new(AnimDocument::from_json(DOCUMENT_JSON).expect("fixture is valid"))
        .expect("fixture validates")
}

fn correction() -> Command {
    Command::CorrectContactDrift {
        clip: ClipId::from("plant"),
        pose: None,
        skin: "default".into(),
        point: None,
        node: Some(NodeId::from("foot")),
        start_s: 0.1,
        end_s: 0.4,
        target: None,
    }
}

fn foot_translation_times(document: &AnimDocument) -> Vec<f64> {
    document.clips[0]
        .transform_tracks
        .iter()
        .find(|track| track.node.as_str() == "foot")
        .map(|track| track.translation.iter().map(|key| key.time_s).collect())
        .unwrap_or_default()
}

fn assert_strictly_increasing(times: &[f64]) {
    for pair in times.windows(2) {
        assert!(
            pair[1] > pair[0],
            "key times must stay strictly increasing, saw {} after {}",
            pair[1],
            pair[0]
        );
    }
}

#[test]
fn repeated_corrections_keep_times_increasing_and_allow_later_writes() {
    let mut store = store();
    let revision = store.apply(0, correction()).expect("first correction");
    let first = store.document().clone();
    assert_strictly_increasing(&foot_translation_times(&first));

    // The second correction sees the bridge key of the first one as the next
    // authored key; it must not write a second key at that exact time.
    let revision = store
        .apply(revision, correction())
        .expect("a repeated correction stays a valid document");
    assert_eq!(revision, 2);
    let second = store.document().clone();
    assert_strictly_increasing(&foot_translation_times(&second));
    second.validate().expect("corrected document validates");

    // A later write on the same clip is only possible when the stored document
    // is still valid, which the duplicate key times used to break.
    let revision = store
        .apply(
            revision,
            Command::SetKeyframe {
                clip: ClipId::from("plant"),
                node: NodeId::from("foot"),
                channel: TransformChannel::Rotation,
                time_s: 0.9,
                value: KeyValue::Scalar(0.25),
                interpolation: Interpolation::Linear,
            },
        )
        .expect("a later keyframe write commits");
    assert_eq!(revision, 3);

    // Saving the corrected clip and reopening the text keeps it editable.
    let saved = store
        .document()
        .to_ron()
        .expect("corrected document serializes");
    let reopened = AnimDocument::from_ron(&saved).expect("saved correction reopens");
    assert_eq!(
        foot_translation_times(&reopened),
        foot_translation_times(&second)
    );

    let revision = store.undo(revision).expect("later write undoes");
    assert_eq!(revision, 4);
    assert_eq!(store.document(), &second);
    let revision = store.undo(revision).expect("repeated correction undoes");
    assert_eq!(revision, 5);
    assert_eq!(store.document(), &first);
    let revision = store.undo(revision).expect("first correction undoes");
    assert_eq!(revision, 6);
    assert_eq!(foot_translation_times(store.document()), vec![0.25, 0.75]);
}

#[test]
fn a_locked_authored_key_survives_repeated_corrections() {
    let mut store = store();
    let locked = LockedKey {
        clip: ClipId::from("plant"),
        node: NodeId::from("foot"),
        channel: TransformChannel::Rotation,
        time_s: 1.0,
    };
    let revision = store
        .apply(
            0,
            Command::SetLockedKeys {
                keys: vec![locked.clone()],
            },
        )
        .expect("lock an authored key outside the corrected interval");

    let revision = store
        .apply(revision, correction())
        .expect("a lock outside the interval does not block the correction");
    let revision = store
        .apply(revision, correction())
        .expect("a repeated correction keeps the lock list");
    let document = store.document();
    assert!(is_locked_key(document, &locked));
    let rotation = &document.clips[0]
        .transform_tracks
        .iter()
        .find(|track| track.node.as_str() == "foot")
        .expect("foot track")
        .rotation;
    assert!(
        rotation.iter().any(|key| key.time_s == 1.0),
        "the locked authored key must still be stored"
    );
    assert_eq!(revision, 3);
}

#[test]
fn a_locked_key_inside_the_interval_rejects_the_whole_correction() {
    let mut store = store();
    let locked = LockedKey {
        clip: ClipId::from("plant"),
        node: NodeId::from("foot"),
        channel: TransformChannel::Translation,
        time_s: 0.25,
    };
    let revision = store
        .apply(0, Command::SetLockedKeys { keys: vec![locked] })
        .expect("lock a key inside the interval");
    let before = store.document().clone();
    let error = store
        .apply(revision, correction())
        .expect_err("the correction may not replace a locked track key");
    assert_eq!(
        error.code,
        avengine_animator_document::ErrorCode::InvalidArgument
    );
    assert_eq!(
        store.document(),
        &before,
        "a rejected correction writes nothing"
    );
    assert_eq!(store.revision(), revision);
}

#[test]
fn a_correction_preserves_motion_outside_the_interval() {
    let mut store = store();
    let before = store.document().clone();
    store.apply(0, correction()).expect("correction");
    let after = store.document().clone();
    assert_eq!(
        after.clips[0]
            .transform_tracks
            .iter()
            .find(|track| track.node.as_str() == "root")
            .expect("root track"),
        before.clips[0]
            .transform_tracks
            .iter()
            .find(|track| track.node.as_str() == "root")
            .expect("root track"),
    );
    let times = foot_translation_times(&after);
    assert!(times.iter().all(|time| (0.0..=1.0).contains(time)));
    assert_eq!(times.first().copied(), Some(0.1));
    assert!(times.last().copied().unwrap() > 0.4);
}
