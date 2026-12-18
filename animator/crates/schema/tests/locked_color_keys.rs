//! Schema contract tests for the optional slot tint key lock list.
//!
//! A lock list names one layer of one slot's keyed tint, so it exists only on a
//! v7 document. A document without locks keeps its exact bytes, a matching lock
//! round-trips in both encodings, and a list naming a missing clip, slot, key or
//! a repeated key is rejected.

use avengine_animator_schema::{
    AnimDocument, ClipId, Interpolation, LockedColorKey, SCHEMA_VERSION, SCHEMA_VERSION_V7,
    SlotColor, SlotColorKey, SlotColorTrack, SlotId, SlotTintLayer, ValidationError,
};

const FIXTURE_JSON: &str = include_str!("fixtures/rig_v1.json");
const FIXTURE_RON: &str = include_str!("fixtures/rig_v1.ron");

fn fixture() -> AnimDocument {
    AnimDocument::from_json(FIXTURE_JSON).expect("fixture is valid")
}

fn keyed_document(layer: SlotTintLayer) -> AnimDocument {
    let mut document = fixture();
    document.schema_version = SCHEMA_VERSION_V7;
    document.clips[0].color_tracks.push(SlotColorTrack {
        slot: SlotId::from("arm_slot"),
        layer,
        keys: vec![SlotColorKey {
            time_s: 0.5,
            color: SlotColor::new(0.1, 0.2, 0.3, 1.0),
            interpolation: Interpolation::Linear,
        }],
    });
    document
}

fn lock(layer: SlotTintLayer) -> LockedColorKey {
    LockedColorKey {
        clip: ClipId::from("idle"),
        slot: SlotId::from("arm_slot"),
        layer,
        time_s: 0.5,
    }
}

#[test]
fn documents_without_color_locks_keep_their_bytes() {
    let doc = fixture();
    assert!(doc.locked_color_keys.is_empty());
    let json = doc.to_json().expect("JSON serializes");
    let ron = doc.to_ron().expect("RON serializes");
    assert!(!json.contains("locked_color_keys"), "{json}");
    assert!(!ron.contains("locked_color_keys"), "{ron}");
    assert_eq!(AnimDocument::from_json(&json).unwrap(), doc);
    assert_eq!(AnimDocument::from_ron(FIXTURE_RON).unwrap(), doc);
}

#[test]
fn a_matching_lock_roundtrips_in_both_encodings() {
    for layer in [SlotTintLayer::Light, SlotTintLayer::Dark] {
        let mut doc = keyed_document(layer);
        doc.locked_color_keys = vec![lock(layer)];
        doc.validate().expect("valid slot tint key lock");
        let json = doc.to_json().expect("JSON serializes");
        let ron = doc.to_ron().expect("RON serializes");
        assert_eq!(AnimDocument::from_json(&json).unwrap(), doc);
        assert_eq!(AnimDocument::from_ron(&ron).unwrap(), doc);
        // The light layer is stored by omission, so only the dark lock names it.
        assert_eq!(json.contains("\"layer\": \"Dark\""), layer == SlotTintLayer::Dark, "{json}");
        assert_eq!(ron.contains("layer: Dark"), layer == SlotTintLayer::Dark, "{ron}");
    }
}

#[test]
fn a_v6_document_may_not_carry_the_lock_list() {
    let mut doc = keyed_document(SlotTintLayer::Dark);
    doc.schema_version = SCHEMA_VERSION;
    doc.locked_color_keys = vec![lock(SlotTintLayer::Dark)];
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::VersionRestricted { minimum_version, .. })
            if minimum_version == SCHEMA_VERSION_V7
    ));
}

#[test]
fn rejects_unknown_clip_slot_and_key() {
    let mut unknown_clip = keyed_document(SlotTintLayer::Dark);
    unknown_clip.locked_color_keys = vec![LockedColorKey {
        clip: ClipId::from("missing"),
        ..lock(SlotTintLayer::Dark)
    }];
    assert!(matches!(
        unknown_clip.validate(),
        Err(ValidationError::UnknownReference { kind: "clip", .. })
    ));

    let mut unknown_slot = keyed_document(SlotTintLayer::Dark);
    unknown_slot.locked_color_keys = vec![LockedColorKey {
        slot: SlotId::from("missing"),
        ..lock(SlotTintLayer::Dark)
    }];
    assert!(matches!(
        unknown_slot.validate(),
        Err(ValidationError::UnknownReference { kind: "slot", .. })
    ));

    let mut unknown_layer = keyed_document(SlotTintLayer::Light);
    unknown_layer.locked_color_keys = vec![lock(SlotTintLayer::Dark)];
    assert!(matches!(
        unknown_layer.validate(),
        Err(ValidationError::InvalidValue { .. })
    ));

    let mut unknown_time = keyed_document(SlotTintLayer::Dark);
    unknown_time.locked_color_keys = vec![LockedColorKey {
        time_s: 0.25,
        ..lock(SlotTintLayer::Dark)
    }];
    assert!(matches!(
        unknown_time.validate(),
        Err(ValidationError::InvalidValue { .. })
    ));
}

#[test]
fn rejects_a_repeated_lock() {
    let mut doc = keyed_document(SlotTintLayer::Dark);
    doc.locked_color_keys = vec![lock(SlotTintLayer::Dark), lock(SlotTintLayer::Dark)];
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::DuplicateReference {
            kind: "locked color key",
            ..
        })
    ));
}

#[test]
fn the_two_layers_of_one_slot_lock_independently() {
    let mut doc = keyed_document(SlotTintLayer::Dark);
    doc.clips[0].color_tracks.push(SlotColorTrack {
        slot: SlotId::from("arm_slot"),
        layer: SlotTintLayer::Light,
        keys: vec![SlotColorKey {
            time_s: 0.5,
            color: SlotColor::new(0.9, 0.9, 0.9, 1.0),
            interpolation: Interpolation::Linear,
        }],
    });
    doc.locked_color_keys = vec![lock(SlotTintLayer::Dark)];
    doc.validate().expect("one layer locked");
    doc.locked_color_keys = vec![lock(SlotTintLayer::Light), lock(SlotTintLayer::Dark)];
    doc.validate().expect("both layers locked independently");
}
