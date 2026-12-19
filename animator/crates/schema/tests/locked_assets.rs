//! Schema contract tests for the optional asset lock list.
//!
//! Asset locks are version-neutral authoring metadata: a document without them
//! keeps its exact bytes, a legacy rig keeps parsing, a sheet no attachment
//! samples is a valid lock target, and a list naming an unknown or repeated
//! asset is rejected.

use avengine_animator_schema::{AnimDocument, AssetId, SCHEMA_VERSION, SCHEMA_VERSION_V4, ValidationError};

const FIXTURE_JSON: &str = include_str!("fixtures/rig_v1.json");
const FIXTURE_RON: &str = include_str!("fixtures/rig_v1.ron");

fn fixture() -> AnimDocument {
    AnimDocument::from_json(FIXTURE_JSON).expect("fixture is valid")
}

fn asset(id: &str) -> AssetId {
    AssetId::from(id)
}

#[test]
fn documents_without_asset_locks_keep_their_bytes_and_roundtrip() {
    let doc = fixture();
    assert!(doc.locked_assets.is_empty());
    let json = doc.to_json().expect("JSON serializes");
    let ron = doc.to_ron().expect("RON serializes");
    assert!(!json.contains("locked_assets"), "{json}");
    assert!(!ron.contains("locked_assets"), "{ron}");
    assert_eq!(AnimDocument::from_json(&json).unwrap(), doc);
    assert_eq!(AnimDocument::from_ron(&ron).unwrap(), doc);
    assert_eq!(
        AnimDocument::from_ron(FIXTURE_RON).unwrap(),
        fixture(),
        "RON fixture remains compatible"
    );
}

#[test]
fn asset_locks_are_version_neutral_and_roundtrip_in_both_encodings() {
    for version in [SCHEMA_VERSION, SCHEMA_VERSION_V4] {
        let mut doc = fixture();
        doc.schema_version = version;
        // `unused.sheet` is declared in `textures` and sampled by nothing, so it
        // proves the unused-sheet case stays a valid lock target.
        doc.textures
            .insert(asset("unused.sheet"), "textures/unused.png".to_owned());
        doc.textures
            .insert(asset("locked.sheet"), "textures/locked.png".to_owned());
        doc.locked_assets = vec![asset("unused.sheet"), asset("locked.sheet")];
        doc.validate().expect("valid asset locks");
        let json = doc.to_json().expect("JSON serializes");
        let ron = doc.to_ron().expect("RON serializes");
        assert!(json.contains("locked_assets"), "{json}");
        assert!(ron.contains("locked_assets"), "{ron}");
        assert_eq!(AnimDocument::from_json(&json).unwrap(), doc);
        assert_eq!(AnimDocument::from_ron(&ron).unwrap(), doc);
        assert_eq!(
            doc.locked_assets,
            vec![asset("unused.sheet"), asset("locked.sheet")],
            "authored order is kept"
        );
    }
}

#[test]
fn rejects_unknown_and_duplicate_locked_assets() {
    let mut unknown = fixture();
    unknown.locked_assets = vec![asset("missing")];
    assert!(matches!(
        unknown.validate(),
        Err(ValidationError::UnknownReference {
            kind: "asset",
            ..
        })
    ));

    let mut duplicate = fixture();
    duplicate
        .textures
        .insert(asset("unused.sheet"), "textures/unused.png".to_owned());
    duplicate.locked_assets = vec![asset("unused.sheet"), asset("unused.sheet")];
    assert!(matches!(
        duplicate.validate(),
        Err(ValidationError::DuplicateReference {
            kind: "locked asset",
            ..
        })
    ));
}

#[test]
fn an_asset_lock_survives_a_validated_reload() {
    let mut doc = fixture();
    doc.textures
        .insert(asset("unused.sheet"), "textures/unused.png".to_owned());
    doc.locked_assets = vec![asset("unused.sheet")];
    doc.validate().expect("lock list is valid");
    let json = doc.to_json().expect("JSON serializes");
    let reopened = AnimDocument::from_json(&json).expect("reopened document is valid");
    assert_eq!(reopened.locked_assets, vec![asset("unused.sheet")]);
    assert_eq!(reopened, doc);
}
