//! Schema contract tests for the optional attachment lock list.
//!
//! Attachment locks are version-neutral authoring metadata: a document without
//! them keeps its exact bytes, a legacy rig keeps parsing, and a list naming a
//! missing or repeated attachment is rejected. The protected state is the whole
//! attachment record, so the list names stable attachment ids only.

use avengine_animator_schema::{
    AnimDocument, AttachmentId, SCHEMA_VERSION, SCHEMA_VERSION_V4, ValidationError,
};

const FIXTURE_JSON: &str = include_str!("fixtures/rig_v1.json");
const FIXTURE_RON: &str = include_str!("fixtures/rig_v1.ron");

fn fixture() -> AnimDocument {
    AnimDocument::from_json(FIXTURE_JSON).expect("fixture is valid")
}

fn attachment(id: &str) -> AttachmentId {
    AttachmentId::from(id)
}

#[test]
fn documents_without_attachment_locks_keep_their_bytes_and_roundtrip() {
    let doc = fixture();
    assert!(doc.locked_attachments.is_empty());
    let json = doc.to_json().expect("JSON serializes");
    let ron = doc.to_ron().expect("RON serializes");
    assert!(!json.contains("locked_attachments"), "{json}");
    assert!(!ron.contains("locked_attachments"), "{ron}");
    assert_eq!(AnimDocument::from_json(&json).unwrap(), doc);
    assert_eq!(AnimDocument::from_ron(&ron).unwrap(), doc);
    assert_eq!(
        AnimDocument::from_ron(FIXTURE_RON).unwrap(),
        fixture(),
        "RON fixture remains compatible"
    );
}

#[test]
fn attachment_locks_are_version_neutral_and_roundtrip_in_both_encodings() {
    for version in [SCHEMA_VERSION, SCHEMA_VERSION_V4] {
        let mut doc = fixture();
        doc.schema_version = version;
        doc.locked_attachments = vec![attachment("body_rect"), attachment("hand_circle")];
        doc.validate().expect("valid attachment locks");
        let json = doc.to_json().expect("JSON serializes");
        let ron = doc.to_ron().expect("RON serializes");
        assert!(json.contains("locked_attachments"), "{json}");
        assert!(ron.contains("locked_attachments"), "{ron}");
        assert_eq!(AnimDocument::from_json(&json).unwrap(), doc);
        assert_eq!(AnimDocument::from_ron(&ron).unwrap(), doc);
        assert_eq!(
            doc.locked_attachments,
            vec![attachment("body_rect"), attachment("hand_circle")],
            "authored order is kept"
        );
    }
}

#[test]
fn rejects_unknown_and_duplicate_locked_attachments() {
    let mut unknown = fixture();
    unknown.locked_attachments = vec![attachment("missing")];
    assert!(matches!(
        unknown.validate(),
        Err(ValidationError::UnknownReference {
            kind: "attachment",
            ..
        })
    ));

    let mut duplicate = fixture();
    duplicate.locked_attachments = vec![attachment("body_rect"), attachment("body_rect")];
    assert!(matches!(
        duplicate.validate(),
        Err(ValidationError::DuplicateReference {
            kind: "locked attachment",
            ..
        })
    ));
}

#[test]
fn an_attachment_lock_survives_a_validated_reload() {
    let mut doc = fixture();
    doc.locked_attachments = vec![attachment("body_rect")];
    doc.validate().expect("lock list is valid");
    let ron = doc.to_ron().expect("RON serializes");
    let reopened = AnimDocument::from_ron(&ron).expect("reopened document is valid");
    assert_eq!(reopened.locked_attachments, vec![attachment("body_rect")]);
    assert_eq!(reopened, doc);
}
