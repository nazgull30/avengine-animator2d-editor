//! Schema contract tests for the optional bone lock list.
//!
//! Locks are version-neutral authoring metadata: a document without them keeps
//! its exact bytes, a legacy rig keeps parsing, and a list naming a missing or
//! repeated node is rejected.

use avengine_animator_schema::{
    AnimDocument, NodeId, ValidationError, SCHEMA_VERSION, SCHEMA_VERSION_V4,
};

const FIXTURE_JSON: &str = include_str!("fixtures/rig_v1.json");
const FIXTURE_RON: &str = include_str!("fixtures/rig_v1.ron");

fn fixture() -> AnimDocument {
    AnimDocument::from_json(FIXTURE_JSON).expect("fixture is valid")
}

fn node(id: &str) -> NodeId {
    NodeId::from(id)
}

#[test]
fn documents_without_locks_keep_their_bytes_and_roundtrip() {
    let doc = fixture();
    assert!(doc.locked_bones.is_empty());
    let json = doc.to_json().expect("JSON serializes");
    let ron = doc.to_ron().expect("RON serializes");
    assert!(!json.contains("locked_bones"), "{json}");
    assert!(!ron.contains("locked_bones"), "{ron}");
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
        doc.locked_bones = vec![node("body"), node("arm")];
        doc.validate().expect("valid locks");
        let json = doc.to_json().expect("JSON serializes");
        let ron = doc.to_ron().expect("RON serializes");
        assert!(json.contains("locked_bones"), "{json}");
        assert!(ron.contains("locked_bones"), "{ron}");
        assert_eq!(AnimDocument::from_json(&json).unwrap(), doc);
        assert_eq!(AnimDocument::from_ron(&ron).unwrap(), doc);
    }
}

#[test]
fn rejects_unknown_and_duplicate_locked_bones() {
    let mut unknown = fixture();
    unknown.locked_bones = vec![node("missing")];
    assert!(matches!(
        unknown.validate(),
        Err(ValidationError::UnknownReference { kind: "node", .. })
    ));

    let mut duplicate = fixture();
    duplicate.locked_bones = vec![node("body"), node("body")];
    assert!(matches!(
        duplicate.validate(),
        Err(ValidationError::DuplicateReference {
            kind: "locked bone",
            ..
        })
    ));
}
