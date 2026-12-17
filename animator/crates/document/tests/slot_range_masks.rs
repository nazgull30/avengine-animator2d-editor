//! Command tests for schema v4 slot range clipping masks.
//!
//! Masks are authored, inspected and removed through the ordinary revisioned
//! command surface, so every case here also covers atomicity, the v4 upgrade
//! and undo/redo; none of them needs a bespoke MCP tool.
use avengine_animator_document::{Command, DocumentStore, ErrorCode};
use avengine_animator_schema::{
    AnimDocument, ClipMaskId, NodeId, SCHEMA_VERSION, SCHEMA_VERSION_V4, SlotId, Vec2,
};

const ORBIT_JSON: &str = include_str!("../../../editor/demo/orbit.json");

fn orbit_document() -> AnimDocument {
    AnimDocument::from_json(ORBIT_JSON).expect("orbit fixture is valid")
}

fn square() -> Vec<Vec2> {
    vec![
        Vec2::new(-1.0, -1.0),
        Vec2::new(1.0, -1.0),
        Vec2::new(1.0, 1.0),
        Vec2::new(-1.0, 1.0),
    ]
}

fn set_mask(first: &str, last: &str) -> Command {
    Command::SetSlotRangeMask {
        id: ClipMaskId::from("clip_torso"),
        name: "Torso Clip".to_owned(),
        bone: NodeId::from("chest"),
        polygon: square(),
        first: SlotId::from(first),
        last: SlotId::from(last),
        invert: false,
    }
}

#[test]
fn authoring_a_mask_upgrades_to_v4_and_undo_restores_the_legacy_document() {
    let original = orbit_document();
    assert_eq!(original.schema_version, SCHEMA_VERSION);
    assert!(original.slot_range_masks.is_empty());
    let mut store = DocumentStore::new(original.clone()).expect("valid store");

    let revision = store
        .apply(0, set_mask("slot.shin.L", "slot.shin.R"))
        .expect("mask is authored");
    assert_eq!(revision, 1);
    let document = store.document();
    assert_eq!(document.schema_version, SCHEMA_VERSION_V4);
    assert_eq!(document.slot_range_masks.len(), 1);
    let mask = &document.slot_range_masks[0];
    assert_eq!(mask.id.as_str(), "clip_torso");
    assert_eq!(mask.name, "Torso Clip");
    assert_eq!(mask.bone.as_str(), "chest");
    assert_eq!(mask.polygon.len(), 4);
    assert_eq!(mask.range.first.as_str(), "slot.shin.L");
    assert_eq!(mask.range.last.as_str(), "slot.shin.R");
    assert!(!mask.invert);

    // The authored mask is visible in the snapshot the tools read.
    let snapshot = store.snapshot();
    assert_eq!(snapshot.revision, 1);
    assert_eq!(snapshot.document.slot_range_masks.len(), 1);

    // Undo returns the untouched legacy document, version included.
    assert_eq!(store.undo(1).expect("undo"), 2);
    assert_eq!(store.document(), &original);
    assert_eq!(store.redo(2).expect("redo"), 3);
    assert_eq!(store.document().slot_range_masks.len(), 1);
}

#[test]
fn authoring_the_same_id_replaces_in_place() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    store
        .apply(0, set_mask("slot.shin.L", "slot.shin.R"))
        .expect("first author");
    let revision = store
        .apply(
            1,
            Command::SetSlotRangeMask {
                id: ClipMaskId::from("clip_torso"),
                name: "Renamed".to_owned(),
                bone: NodeId::from("pelvis"),
                polygon: vec![
                    Vec2::new(0.0, 0.0),
                    Vec2::new(2.0, 0.0),
                    Vec2::new(0.0, 2.0),
                ],
                first: SlotId::from("slot.pelvis"),
                last: SlotId::from("slot.chest"),
                invert: true,
            },
        )
        .expect("same id is replaced");
    assert_eq!(revision, 2);
    let document = store.document();
    assert_eq!(document.slot_range_masks.len(), 1);
    let mask = &document.slot_range_masks[0];
    assert_eq!(mask.name, "Renamed");
    assert_eq!(mask.bone.as_str(), "pelvis");
    assert_eq!(mask.polygon.len(), 3);
    assert!(mask.invert);
}

#[test]
fn removing_a_mask_deletes_only_it_and_rejects_unknown_ids() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    store
        .apply(0, set_mask("slot.shin.L", "slot.shin.R"))
        .expect("author");
    let revision = store
        .apply(
            1,
            Command::RemoveSlotRangeMask {
                id: ClipMaskId::from("clip_torso"),
            },
        )
        .expect("remove");
    assert_eq!(revision, 2);
    let document = store.document();
    assert!(document.slot_range_masks.is_empty());
    // Nothing downgrades the document, so the version stays at v4.
    assert_eq!(document.schema_version, SCHEMA_VERSION_V4);

    let error = store
        .apply(
            2,
            Command::RemoveSlotRangeMask {
                id: ClipMaskId::from("clip_torso"),
            },
        )
        .expect_err("unknown mask is rejected");
    assert_eq!(error.code, ErrorCode::UnknownId);
    assert_eq!(store.revision(), 2);
    assert!(store.document().slot_range_masks.is_empty());
}

#[test]
fn invalid_ranges_are_rejected_without_mutating_the_document() {
    let cases = [
        // Reversed range.
        ("slot.shin.R", "slot.shin.L"),
        // Unknown slot in either end.
        ("slot.missing", "slot.shin.R"),
        ("slot.shin.L", "slot.missing"),
    ];
    for (first, last) in cases {
        let mut store = DocumentStore::new(orbit_document()).expect("valid store");
        let error = store
            .apply(0, set_mask(first, last))
            .expect_err("invalid range is rejected");
        assert_eq!(error.code, ErrorCode::InvalidDocument, "{first}..{last}");
        assert_eq!(store.revision(), 0);
        assert!(store.document().slot_range_masks.is_empty());
        assert_eq!(store.document().schema_version, SCHEMA_VERSION);
    }
}

#[test]
fn unknown_bone_and_short_or_non_finite_polygons_are_rejected() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    let error = store
        .apply(
            0,
            Command::SetSlotRangeMask {
                id: ClipMaskId::from("clip_torso"),
                name: String::new(),
                bone: NodeId::from("missing"),
                polygon: square(),
                first: SlotId::from("slot.shin.L"),
                last: SlotId::from("slot.shin.R"),
                invert: false,
            },
        )
        .expect_err("unknown bone is rejected");
    assert_eq!(error.code, ErrorCode::InvalidDocument);

    for polygon in [
        vec![Vec2::new(0.0, 0.0), Vec2::new(1.0, 0.0)],
        vec![
            Vec2::new(0.0, 0.0),
            Vec2::new(1.0, 0.0),
            Vec2::new(f64::NAN, 0.0),
        ],
    ] {
        let error = store
            .apply(
                0,
                Command::SetSlotRangeMask {
                    id: ClipMaskId::from("clip_torso"),
                    name: String::new(),
                    bone: NodeId::from("chest"),
                    polygon,
                    first: SlotId::from("slot.shin.L"),
                    last: SlotId::from("slot.shin.R"),
                    invert: false,
                },
            )
            .expect_err("bad polygon is rejected");
        assert_eq!(error.code, ErrorCode::InvalidDocument);
    }
    assert!(store.document().slot_range_masks.is_empty());
}

#[test]
fn overlapping_ranges_are_rejected() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    store
        .apply(0, set_mask("slot.shin.L", "slot.shin.R"))
        .expect("first range");
    let error = store
        .apply(
            1,
            Command::SetSlotRangeMask {
                id: ClipMaskId::from("clip_overlap"),
                name: String::new(),
                bone: NodeId::from("chest"),
                polygon: square(),
                first: SlotId::from("slot.shin.R"),
                last: SlotId::from("slot.upper_arm.L"),
                invert: false,
            },
        )
        .expect_err("overlap is rejected");
    assert_eq!(error.code, ErrorCode::InvalidDocument);
    assert!(error.message.contains("overlaps"));
    assert_eq!(store.revision(), 1);
    assert_eq!(store.document().slot_range_masks.len(), 1);
}

#[test]
fn a_rejected_batch_keeps_the_document_unchanged() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    let original = store.document().clone();
    let error = store
        .apply(
            0,
            Command::Batch {
                commands: vec![set_mask("slot.shin.L", "slot.shin.R"), set_mask("slot.shin.R", "slot.shin.L")],
            },
        )
        .expect_err("second command fails");
    assert_eq!(error.code, ErrorCode::InvalidDocument);
    assert_eq!(store.revision(), 0);
    assert_eq!(store.document(), &original);
}

#[test]
fn v4_masks_persist_across_ron_and_json_and_legacy_text_stays_clean() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    store
        .apply(0, set_mask("slot.shin.L", "slot.shin.R"))
        .expect("author");

    let ron = store.document().to_ron().expect("v4 document serializes");
    assert!(ron.contains("slot_range_masks:"), "{ron}");
    assert!(ron.contains("schema_version: 4"), "{ron}");
    let reparsed = AnimDocument::from_ron(&ron).expect("v4 RON round-trips");
    assert_eq!(&reparsed, store.document());

    let json = store.document().to_json().expect("v4 document serializes");
    let reparsed = AnimDocument::from_json(&json).expect("v4 JSON round-trips");
    assert_eq!(&reparsed, store.document());

    // A legacy document never mentions the v4 collection at all.
    let legacy = orbit_document().to_ron().expect("legacy document serializes");
    assert!(!legacy.contains("slot_range_masks"), "{legacy}");
}

#[test]
fn both_mask_commands_round_trip_through_the_json_wire_format() {
    let authored = set_mask("slot.shin.L", "slot.shin.R");
    let json = serde_json::to_string(&authored).expect("command serializes");
    assert!(json.contains(r#""type":"set_slot_range_mask""#), "{json}");
    assert_eq!(serde_json::from_str::<Command>(&json).unwrap(), authored);

    let removed = Command::RemoveSlotRangeMask {
        id: ClipMaskId::from("clip_torso"),
    };
    let json = serde_json::to_string(&removed).expect("command serializes");
    assert!(
        json.contains(r#""type":"remove_slot_range_mask""#),
        "{json}"
    );
    assert_eq!(serde_json::from_str::<Command>(&json).unwrap(), removed);
}
