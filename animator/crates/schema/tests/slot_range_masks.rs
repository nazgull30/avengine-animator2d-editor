//! Contract tests for schema v4 slot range clipping masks.
use avengine_animator_schema::{
    AnimDocument, ClipMaskId, SCHEMA_VERSION_V3, SCHEMA_VERSION_V4, SlotRange, SlotRangeMask,
    ValidationError, Vec2,
};

const FIXTURE_V1_RON: &str = include_str!("fixtures/rig_v1.ron");
const FIXTURE_V4_RON: &str = include_str!("fixtures/slot_range_masks_v4.ron");

fn fixture_v4() -> AnimDocument {
    AnimDocument::from_ron(FIXTURE_V4_RON).expect("v4 slot range fixture parses and validates")
}

fn extra_mask(id: &str, first: &str, last: &str) -> SlotRangeMask {
    SlotRangeMask {
        id: ClipMaskId::new(id),
        name: String::new(),
        bone: "clip_bone".into(),
        polygon: vec![
            Vec2::new(0.0, 0.0),
            Vec2::new(1.0, 0.0),
            Vec2::new(1.0, 1.0),
        ],
        range: SlotRange {
            first: first.into(),
            last: last.into(),
        },
        invert: true,
        clip_tracks: Vec::new(),
    }
}

fn expect_invalid_at(doc: &AnimDocument, path: &str) {
    match doc.validate() {
        Err(ValidationError::InvalidValue { path: found, .. })
        | Err(ValidationError::InvalidNumber { path: found }) => {
            assert!(
                found.starts_with(path),
                "unexpected invalid path {found:?}, expected {path:?}"
            );
        }
        other => panic!("expected an invalid value at {path}, got {other:?}"),
    }
}

#[test]
fn v4_fixture_parses_and_round_trips() {
    let doc = fixture_v4();
    assert_eq!(doc.schema_version, SCHEMA_VERSION_V4);
    assert_eq!(doc.slot_range_masks.len(), 1);
    let mask = &doc.slot_range_masks[0];
    assert_eq!(mask.id.as_str(), "clip_body");
    assert_eq!(mask.range.first.as_str(), "torso_slot");
    assert_eq!(mask.range.last.as_str(), "arm_slot");
    assert!(!mask.invert);

    let ron = doc.to_ron().expect("v4 serializes to RON");
    let json = doc.to_json().expect("v4 serializes to JSON");
    assert_eq!(AnimDocument::from_ron(&ron).unwrap(), doc);
    assert_eq!(AnimDocument::from_json(&json).unwrap(), doc);
}

#[test]
fn legacy_documents_never_gain_the_clip_mask_field() {
    let doc = AnimDocument::from_ron(FIXTURE_V1_RON).expect("v1 fixture still validates");
    assert!(doc.slot_range_masks.is_empty());
    let json = doc.to_json().expect("v1 serializes");
    assert!(!json.contains("slot_range_masks"), "{json}");
    let ron = doc.to_ron().expect("v1 serializes");
    assert!(!ron.contains("slot_range_masks"), "{ron}");
    assert_eq!(AnimDocument::from_json(&json).unwrap(), doc);
}

#[test]
fn slot_range_masks_require_schema_v4() {
    let mut doc = fixture_v4();
    doc.schema_version = SCHEMA_VERSION_V3;
    assert_eq!(
        doc.validate(),
        Err(ValidationError::VersionRestricted {
            path: "slot_range_masks[0]".to_owned(),
            feature: "slot range clipping mask",
            minimum_version: SCHEMA_VERSION_V4,
            found_version: SCHEMA_VERSION_V3,
        })
    );
}

#[test]
fn unknown_bone_and_slot_references_are_rejected() {
    let mut doc = fixture_v4();
    doc.slot_range_masks[0].bone = "missing_bone".into();
    assert_eq!(
        doc.validate(),
        Err(ValidationError::UnknownReference {
            kind: "node",
            from: "slot_range_masks[0].bone".to_owned(),
            target: "missing_bone".to_owned(),
        })
    );

    let mut doc = fixture_v4();
    doc.slot_range_masks[0].range.last = "missing_slot".into();
    assert_eq!(
        doc.validate(),
        Err(ValidationError::UnknownReference {
            kind: "slot",
            from: "slot_range_masks[0].range.last".to_owned(),
            target: "missing_slot".to_owned(),
        })
    );
}

#[test]
fn range_must_follow_slot_order() {
    let mut doc = fixture_v4();
    doc.slot_range_masks[0].range = SlotRange {
        first: "front_slot".into(),
        last: "torso_slot".into(),
    };
    expect_invalid_at(&doc, "slot_range_masks[0].range");
}

#[test]
fn overlapping_ranges_are_rejected() {
    let mut doc = fixture_v4();
    doc.slot_range_masks
        .push(extra_mask("clip_edges", "arm_slot", "front_slot"));
    expect_invalid_at(&doc, "slot_range_masks[1].range");
}

#[test]
fn adjacent_non_overlapping_ranges_are_accepted() {
    let mut doc = fixture_v4();
    doc.slot_range_masks
        .push(extra_mask("clip_front", "front_slot", "front_slot"));
    doc.validate().expect("adjacent ranges do not overlap");
    assert_eq!(doc.slot_range_masks.len(), 2);
}

#[test]
fn polygon_needs_three_finite_points() {
    let mut doc = fixture_v4();
    doc.slot_range_masks[0].polygon.truncate(2);
    expect_invalid_at(&doc, "slot_range_masks[0].polygon");

    let mut doc = fixture_v4();
    doc.slot_range_masks[0].polygon[1] = Vec2::new(f64::INFINITY, 0.0);
    expect_invalid_at(&doc, "slot_range_masks[0].polygon[1]");
}

#[test]
fn mask_ids_and_bones_are_validated() {
    let mut doc = fixture_v4();
    doc.slot_range_masks[0].id = ClipMaskId::new("bad id");
    assert_eq!(
        doc.validate(),
        Err(ValidationError::InvalidId {
            kind: "clip_mask",
            id: "bad id".to_owned(),
        })
    );

    let mut doc = fixture_v4();
    doc.slot_range_masks
        .push(extra_mask("clip_body", "back_slot", "back_slot"));
    assert_eq!(
        doc.validate(),
        Err(ValidationError::DuplicateId {
            kind: "clip_mask",
            id: "clip_body".to_owned(),
        })
    );
}
