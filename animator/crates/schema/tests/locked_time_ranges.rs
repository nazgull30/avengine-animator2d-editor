//! Schema contract tests for the optional keyframe time range lock list.
//!
//! Time range locks are version-neutral authoring metadata: a document without
//! them keeps its exact bytes, a legacy rig keeps parsing, and a list naming a
//! missing clip, reversed or out-of-duration bounds or a repeated range is
//! rejected.

use avengine_animator_schema::{
    AnimDocument, ClipId, LockedTimeRange, SCHEMA_VERSION, SCHEMA_VERSION_V4, ValidationError,
};

const FIXTURE_JSON: &str = include_str!("fixtures/rig_v1.json");
const FIXTURE_RON: &str = include_str!("fixtures/rig_v1.ron");

fn fixture() -> AnimDocument {
    AnimDocument::from_json(FIXTURE_JSON).expect("fixture is valid")
}

fn range(clip: &str, start_s: f64, end_s: f64) -> LockedTimeRange {
    LockedTimeRange {
        clip: ClipId::from(clip),
        start_s,
        end_s,
    }
}

#[test]
fn documents_without_locks_keep_their_bytes_and_roundtrip() {
    let doc = fixture();
    assert!(doc.locked_time_ranges.is_empty());
    let json = doc.to_json().expect("JSON serializes");
    let ron = doc.to_ron().expect("RON serializes");
    assert!(!json.contains("locked_time_ranges"), "{json}");
    assert!(!ron.contains("locked_time_ranges"), "{ron}");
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
        doc.locked_time_ranges = vec![range("idle", 0.4, 0.8)];
        doc.validate().expect("valid time range lock");
        let json = doc.to_json().expect("JSON serializes");
        let ron = doc.to_ron().expect("RON serializes");
        assert!(json.contains("locked_time_ranges"), "{json}");
        assert!(ron.contains("locked_time_ranges"), "{ron}");
        assert_eq!(AnimDocument::from_json(&json).unwrap(), doc);
        assert_eq!(AnimDocument::from_ron(&ron).unwrap(), doc);
    }
}

#[test]
fn bounds_are_inclusive() {
    let lock = range("idle", 0.25, 0.75);
    assert!(!lock.contains(0.249));
    assert!(lock.contains(0.25));
    assert!(lock.contains(0.5));
    assert!(lock.contains(0.75));
    assert!(!lock.contains(0.751));
}

#[test]
fn rejects_unknown_clip() {
    let mut doc = fixture();
    doc.locked_time_ranges = vec![range("missing", 0.0, 0.5)];
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::UnknownReference { kind: "clip", .. })
    ));
}

#[test]
fn rejects_reversed_out_of_duration_and_non_finite_bounds() {
    let mut reversed = fixture();
    reversed.locked_time_ranges = vec![range("idle", 0.8, 0.4)];
    assert!(matches!(
        reversed.validate(),
        Err(ValidationError::InvalidValue { .. })
    ));

    let mut out_of_duration = fixture();
    out_of_duration.locked_time_ranges = vec![range("idle", 0.4, 1.5)];
    assert!(matches!(
        out_of_duration.validate(),
        Err(ValidationError::InvalidValue { .. })
    ));

    let mut non_finite = fixture();
    non_finite.locked_time_ranges = vec![range("idle", 0.0, f64::INFINITY)];
    assert!(matches!(
        non_finite.validate(),
        Err(ValidationError::InvalidNumber { .. })
    ));
}

#[test]
fn allows_a_zero_length_and_overlapping_ranges() {
    let mut doc = fixture();
    doc.locked_time_ranges = vec![
        range("idle", 0.4, 0.4),
        range("idle", 0.3, 0.6),
        range("idle", 0.5, 0.8),
    ];
    doc.validate()
        .expect("point and overlapping ranges are valid");
}

#[test]
fn rejects_a_repeated_range() {
    let mut duplicate = fixture();
    duplicate.locked_time_ranges = vec![range("idle", 0.4, 0.8), range("idle", 0.4, 0.8)];
    assert!(matches!(
        duplicate.validate(),
        Err(ValidationError::DuplicateReference {
            kind: "locked time range",
            ..
        })
    ));
}
