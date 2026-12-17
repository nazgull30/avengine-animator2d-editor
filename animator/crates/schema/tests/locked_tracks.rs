//! Schema contract tests for the optional animation track lock list.
//!
//! Track locks are version-neutral authoring metadata: a document without them
//! keeps its exact bytes, a legacy rig keeps parsing, and a list naming a
//! missing clip, a missing node or a repeated pair is rejected.

use avengine_animator_schema::{
    AnimDocument, ClipId, LockedTrack, NodeId, SCHEMA_VERSION, SCHEMA_VERSION_V4, ValidationError,
};

const FIXTURE_JSON: &str = include_str!("fixtures/rig_v1.json");
const FIXTURE_RON: &str = include_str!("fixtures/rig_v1.ron");

fn fixture() -> AnimDocument {
    AnimDocument::from_json(FIXTURE_JSON).expect("fixture is valid")
}

fn node(id: &str) -> NodeId {
    NodeId::from(id)
}

fn clip(id: &str) -> ClipId {
    ClipId::from(id)
}

fn track(clip_id: &str, node_id: &str) -> LockedTrack {
    LockedTrack {
        clip: clip(clip_id),
        node: node(node_id),
    }
}

#[test]
fn documents_without_track_locks_keep_their_bytes_and_roundtrip() {
    let doc = fixture();
    assert!(doc.locked_tracks.is_empty());
    let json = doc.to_json().expect("JSON serializes");
    let ron = doc.to_ron().expect("RON serializes");
    assert!(!json.contains("locked_tracks"), "{json}");
    assert!(!ron.contains("locked_tracks"), "{ron}");
    assert_eq!(AnimDocument::from_json(&json).unwrap(), doc);
    assert_eq!(AnimDocument::from_ron(&ron).unwrap(), doc);
    assert_eq!(
        AnimDocument::from_ron(FIXTURE_RON).unwrap(),
        fixture(),
        "RON fixture remains compatible"
    );
}

#[test]
fn track_locks_are_version_neutral_and_roundtrip_in_both_encodings() {
    for version in [SCHEMA_VERSION, SCHEMA_VERSION_V4] {
        let mut doc = fixture();
        doc.schema_version = version;
        doc.locked_tracks = vec![track("idle", "body"), track("idle", "arm")];
        doc.validate().expect("valid track locks");
        let json = doc.to_json().expect("JSON serializes");
        let ron = doc.to_ron().expect("RON serializes");
        assert!(json.contains("locked_tracks"), "{json}");
        assert!(ron.contains("locked_tracks"), "{ron}");
        assert_eq!(AnimDocument::from_json(&json).unwrap(), doc);
        assert_eq!(AnimDocument::from_ron(&ron).unwrap(), doc);
    }
}

#[test]
fn rejects_unknown_and_duplicate_locked_tracks() {
    let mut unknown_clip = fixture();
    unknown_clip.locked_tracks = vec![track("missing", "body")];
    assert!(matches!(
        unknown_clip.validate(),
        Err(ValidationError::UnknownReference { kind: "clip", .. })
    ));

    let mut unknown_node = fixture();
    unknown_node.locked_tracks = vec![track("idle", "missing")];
    assert!(matches!(
        unknown_node.validate(),
        Err(ValidationError::UnknownReference { kind: "node", .. })
    ));

    let mut duplicate = fixture();
    duplicate.locked_tracks = vec![track("idle", "body"), track("idle", "body")];
    assert!(matches!(
        duplicate.validate(),
        Err(ValidationError::DuplicateReference {
            kind: "locked track",
            ..
        })
    ));
}
