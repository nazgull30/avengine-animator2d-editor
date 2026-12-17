//! Schema contract tests for optional per-segment mass assignments.

use avengine_animator_schema::{
    AnimDocument, ContractError, NodeId, SegmentMass, ValidationError, SCHEMA_VERSION,
    SCHEMA_VERSION_V4,
};

const FIXTURE_JSON: &str = include_str!("fixtures/rig_v1.json");
const FIXTURE_RON: &str = include_str!("fixtures/rig_v1.ron");

fn fixture() -> AnimDocument {
    AnimDocument::from_json(FIXTURE_JSON).expect("fixture is valid")
}

#[test]
fn documents_without_masses_keep_their_bytes_and_roundtrip() {
    let doc = fixture();
    assert!(doc.segment_masses.is_empty());
    let json = doc.to_json().expect("JSON serializes");
    let ron = doc.to_ron().expect("RON serializes");
    assert!(!json.contains("segment_masses"), "{json}");
    assert!(!ron.contains("segment_masses"), "{ron}");
    assert_eq!(AnimDocument::from_json(&json).unwrap(), doc);
    assert_eq!(AnimDocument::from_ron(&ron).unwrap(), doc);
    assert_eq!(
        AnimDocument::from_ron(FIXTURE_RON).unwrap(),
        fixture(),
        "RON fixture remains compatible"
    );
}

#[test]
fn masses_are_version_neutral_and_roundtrip_in_both_encodings() {
    for version in [SCHEMA_VERSION, SCHEMA_VERSION_V4] {
        let mut doc = fixture();
        doc.schema_version = version;
        doc.segment_masses = vec![
            SegmentMass::new(NodeId::from("arm"), 1.25),
            SegmentMass::new(NodeId::from("body"), 3.5),
        ];
        doc.validate().expect("valid assignments");
        let json = doc.to_json().expect("JSON serializes");
        let ron = doc.to_ron().expect("RON serializes");
        assert!(json.contains("segment_masses"));
        assert!(ron.contains("segment_masses"));
        assert_eq!(AnimDocument::from_json(&json).unwrap(), doc);
        assert_eq!(AnimDocument::from_ron(&ron).unwrap(), doc);
    }
}

#[test]
fn rejects_unknown_duplicate_and_invalid_masses() {
    let mut unknown = fixture();
    unknown.segment_masses = vec![SegmentMass::new(NodeId::from("missing"), 1.0)];
    assert!(matches!(
        unknown.validate(),
        Err(ValidationError::UnknownReference { kind: "node", .. })
    ));

    let mut duplicate = fixture();
    duplicate.segment_masses = vec![
        SegmentMass::new(NodeId::from("body"), 1.0),
        SegmentMass::new(NodeId::from("body"), 2.0),
    ];
    assert!(matches!(
        duplicate.validate(),
        Err(ValidationError::DuplicateReference {
            kind: "segment mass",
            ..
        })
    ));

    for bad in [0.0, -1.0, f64::NAN, f64::INFINITY] {
        let mut invalid = fixture();
        invalid.segment_masses = vec![SegmentMass::new(NodeId::from("body"), bad)];
        assert!(matches!(
            invalid.validate(),
            Err(ValidationError::InvalidValue { .. } | ValidationError::InvalidNumber { .. })
        ));
    }
}

#[test]
fn parse_rejects_invalid_mass_documents() {
    let json = FIXTURE_JSON.replace(
        "\"default_skin\": \"default\",",
        "\"default_skin\": \"default\", \"segment_masses\": [{\"node\": \"body\", \"mass\": 0.0}],",
    );
    assert!(matches!(
        AnimDocument::from_json(&json),
        Err(ContractError::Validation(_))
    ));
}
