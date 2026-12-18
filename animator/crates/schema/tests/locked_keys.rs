//! Schema contract tests for the optional individual key lock list.
//!
//! Key locks are version-neutral authoring metadata: a document without them
//! keeps its exact bytes, a legacy rig keeps parsing, and a list naming a
//! missing clip, node, key or a repeated key is rejected.

use avengine_animator_schema::{
    AnimDocument, ClipId, Interpolation, LockedKey, NodeId, SCHEMA_VERSION, SCHEMA_VERSION_V4,
    TransformChannel, ValidationError, Vec2, Vec2Key,
};

const FIXTURE_JSON: &str = include_str!("fixtures/rig_v1.json");
const FIXTURE_RON: &str = include_str!("fixtures/rig_v1.ron");

fn fixture() -> AnimDocument {
    AnimDocument::from_json(FIXTURE_JSON).expect("fixture is valid")
}

fn node(id: &str) -> NodeId {
    NodeId::from(id)
}

fn key(clip: &str, node_id: &str, channel: TransformChannel, time_s: f64) -> LockedKey {
    LockedKey {
        clip: ClipId::from(clip),
        node: node(node_id),
        channel,
        time_s,
    }
}

#[test]
fn documents_without_locks_keep_their_bytes_and_roundtrip() {
    let doc = fixture();
    assert!(doc.locked_keys.is_empty());
    let json = doc.to_json().expect("JSON serializes");
    let ron = doc.to_ron().expect("RON serializes");
    assert!(!json.contains("locked_keys"), "{json}");
    assert!(!ron.contains("locked_keys"), "{ron}");
    assert_eq!(AnimDocument::from_json(&json).unwrap(), doc);
    assert_eq!(AnimDocument::from_ron(&ron).unwrap(), doc);
    assert_eq!(
        AnimDocument::from_ron(FIXTURE_RON).unwrap(),
        fixture(),
        "RON fixture remains compatible"
    );
}

#[test]
fn locks_are_version_neutral_and_roundtrip_in_both_encodings() {
    for version in [SCHEMA_VERSION, SCHEMA_VERSION_V4] {
        let mut doc = fixture();
        doc.schema_version = version;
        doc.locked_keys = vec![key("idle", "arm", TransformChannel::Rotation, 0.4)];
        doc.validate().expect("valid key lock");
        let json = doc.to_json().expect("JSON serializes");
        let ron = doc.to_ron().expect("RON serializes");
        assert!(json.contains("locked_keys"), "{json}");
        assert!(ron.contains("locked_keys"), "{ron}");
        assert_eq!(AnimDocument::from_json(&json).unwrap(), doc);
        assert_eq!(AnimDocument::from_ron(&ron).unwrap(), doc);
    }
}

#[test]
fn rejects_unknown_clip_node_and_key() {
    let mut unknown_clip = fixture();
    unknown_clip.locked_keys = vec![key("missing", "arm", TransformChannel::Rotation, 0.4)];
    assert!(matches!(
        unknown_clip.validate(),
        Err(ValidationError::UnknownReference { kind: "clip", .. })
    ));

    let mut unknown_node = fixture();
    unknown_node.locked_keys = vec![key("idle", "wing", TransformChannel::Rotation, 0.4)];
    assert!(matches!(
        unknown_node.validate(),
        Err(ValidationError::UnknownReference { kind: "node", .. })
    ));

    let mut missing_time = fixture();
    missing_time.locked_keys = vec![key("idle", "arm", TransformChannel::Rotation, 0.5)];
    assert!(matches!(
        missing_time.validate(),
        Err(ValidationError::InvalidValue { .. })
    ));

    let mut missing_channel = fixture();
    missing_channel.locked_keys = vec![key("idle", "arm", TransformChannel::Translation, 0.4)];
    assert!(matches!(
        missing_channel.validate(),
        Err(ValidationError::InvalidValue { .. })
    ));
}

#[test]
fn rejects_a_repeated_locked_key() {
    let mut duplicate = fixture();
    duplicate.locked_keys = vec![
        key("idle", "arm", TransformChannel::Rotation, 0.4),
        key("idle", "arm", TransformChannel::Rotation, 0.4),
    ];
    assert!(matches!(
        duplicate.validate(),
        Err(ValidationError::DuplicateReference {
            kind: "locked key",
            ..
        })
    ));
}

#[test]
fn shear_channel_locks_require_an_authored_shear_key() {
    let mut doc = fixture();
    doc.locked_keys = vec![key("idle", "arm", TransformChannel::Shear, 0.4)];
    assert!(
        matches!(
            doc.validate(),
            Err(ValidationError::InvalidValue { .. })
        ),
        "no shear key exists yet"
    );

    let track = doc
        .clips
        .iter_mut()
        .find(|clip| clip.id.as_str() == "idle")
        .expect("idle clip")
        .transform_tracks
        .iter_mut()
        .find(|track| track.node.as_str() == "arm")
        .expect("arm track");
    track.shear.push(Vec2Key {
        time_s: 0.4,
        value: Vec2::new(0.2, -0.1),
        interpolation: Interpolation::Linear,
    });
    doc.validate().expect("a locked shear key validates");

    let json = doc.to_json().expect("JSON serializes");
    let ron = doc.to_ron().expect("RON serializes");
    assert!(json.contains("shear"), "{json}");
    assert!(ron.contains("shear"), "{ron}");
    assert_eq!(AnimDocument::from_json(&json).unwrap(), doc);
    assert_eq!(AnimDocument::from_ron(&ron).unwrap(), doc);

    let mut missing_time = doc.clone();
    missing_time.locked_keys = vec![key("idle", "arm", TransformChannel::Shear, 0.5)];
    assert!(matches!(
        missing_time.validate(),
        Err(ValidationError::InvalidValue { .. })
    ));
}
