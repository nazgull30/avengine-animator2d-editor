//! Command tests for schema v9 animated slot range mask keys.
//!
//! Mask keys are authored through the ordinary revisioned command surface, so
//! every case here also covers atomicity, the v9 upgrade and undo/redo; none of
//! them needs a bespoke MCP tool. One mask carries independent tracks per clip,
//! and a keyed outline is checked against the static polygon length.
use avengine_animator_document::{Command, DocumentStore, ErrorCode};
use avengine_animator_schema::{
    AnimDocument, ClipId, ClipMaskId, LockedTimeRange, NodeId, SCHEMA_VERSION_V4,
    SCHEMA_VERSION_V9, SlotId, Vec2,
};

const ORBIT_JSON: &str = include_str!("../../../editor/demo/orbit.json");

const MASK: &str = "clip_torso";
const WAVE: &str = "wave";
const HOLD: &str = "hold";

/// Orbit plus a second clip, so one mask can be keyed per clip.
fn two_clip_document() -> AnimDocument {
    let mut document = AnimDocument::from_json(ORBIT_JSON).expect("orbit fixture is valid");
    let mut hold = document.clips[0].clone();
    hold.id = ClipId::from(HOLD);
    hold.name = "Hold".to_owned();
    hold.transform_tracks.clear();
    hold.attachment_tracks.clear();
    hold.draw_order_tracks.clear();
    hold.events.clear();
    document.clips.push(hold);
    document.validate().expect("two-clip fixture is valid");
    document
}

fn square() -> Vec<Vec2> {
    vec![
        Vec2::new(-1.0, -1.0),
        Vec2::new(1.0, -1.0),
        Vec2::new(1.0, 1.0),
        Vec2::new(-1.0, 1.0),
    ]
}

fn offsets(dx: f64) -> Vec<Vec2> {
    square()
        .into_iter()
        .map(|point| Vec2::new(point.x + dx, point.y))
        .collect()
}

fn author_mask() -> Command {
    Command::SetSlotRangeMask {
        id: ClipMaskId::from(MASK),
        name: "Torso Clip".to_owned(),
        bone: NodeId::from("chest"),
        polygon: square(),
        first: SlotId::from("slot.pelvis"),
        last: SlotId::from("slot.chest"),
        invert: false,
    }
}

fn set_key(clip: &str, time_s: f64, active: bool, offsets: Vec<Vec2>) -> Command {
    Command::SetMaskKey {
        mask: ClipMaskId::from(MASK),
        clip: ClipId::from(clip),
        time_s,
        active,
        offsets,
    }
}

fn remove_key(clip: &str, time_s: f64) -> Command {
    Command::RemoveMaskKey {
        mask: ClipMaskId::from(MASK),
        clip: ClipId::from(clip),
        time_s,
    }
}

fn store_with_mask() -> DocumentStore {
    let mut store = DocumentStore::new(two_clip_document()).expect("valid store");
    store.apply(0, author_mask()).expect("mask authored");
    store
}

#[test]
fn a_mask_key_upgrades_to_v9_and_undo_restores_the_v4_document() {
    let mut store = store_with_mask();
    assert_eq!(store.document().schema_version, SCHEMA_VERSION_V4);
    let before = store.document().clone();

    let revision = store
        .apply(1, set_key(WAVE, 0.5, true, offsets(0.25)))
        .expect("mask key authored");
    assert_eq!(revision, 2);
    let document = store.document();
    assert_eq!(document.schema_version, SCHEMA_VERSION_V9);
    let mask = &document.slot_range_masks[0];
    assert_eq!(mask.clip_tracks.len(), 1);
    assert_eq!(mask.clip_tracks[0].clip.as_str(), WAVE);
    assert_eq!(mask.clip_tracks[0].keys.len(), 1);
    let key = &mask.clip_tracks[0].keys[0];
    assert_eq!(key.time_s, 0.5);
    assert!(key.active);
    assert_eq!(key.offsets.len(), 4);

    // Undo returns the untouched v4 document, version included.
    assert_eq!(store.undo(2).expect("undo"), 3);
    assert_eq!(store.document(), &before);
    assert_eq!(store.redo(3).expect("redo"), 4);
    assert_eq!(
        store.document().slot_range_masks[0].clip_tracks[0]
            .keys
            .len(),
        1
    );
}

#[test]
fn an_existing_key_is_replaced_in_time_order_and_activation_is_stepped() {
    let mut store = store_with_mask();
    store
        .apply(1, set_key(WAVE, 1.5, true, offsets(0.5)))
        .expect("later key");
    store
        .apply(2, set_key(WAVE, 0.0, false, Vec::new()))
        .expect("earlier key");
    store
        .apply(3, set_key(WAVE, 1.5, false, offsets(0.75)))
        .expect("replace");

    let keys = &store.document().slot_range_masks[0].clip_tracks[0].keys;
    assert_eq!(keys.len(), 2);
    assert_eq!(keys[0].time_s, 0.0);
    assert!(!keys[0].active);
    assert!(
        keys[0].offsets.is_empty(),
        "an empty key reuses the static outline"
    );
    assert_eq!(keys[1].time_s, 1.5);
    assert!(!keys[1].active);
    assert_eq!(keys[1].offsets[0].x, 0.75 - 1.0);
}

#[test]
fn each_clip_keeps_its_own_track_and_removal_prunes_only_its_last_key() {
    let mut store = store_with_mask();
    store
        .apply(1, set_key(WAVE, 0.5, true, offsets(0.1)))
        .expect("wave key");
    store
        .apply(2, set_key(HOLD, 0.5, false, Vec::new()))
        .expect("hold key");
    {
        let mask = &store.document().slot_range_masks[0];
        assert_eq!(mask.clip_tracks.len(), 2);
    }

    // Removing the hold key prunes only that track; the wave key survives.
    store.apply(3, remove_key(HOLD, 0.5)).expect("remove hold");
    {
        let mask = &store.document().slot_range_masks[0];
        assert_eq!(mask.clip_tracks.len(), 1);
        assert_eq!(mask.clip_tracks[0].clip.as_str(), WAVE);
    }
    assert_eq!(store.document().schema_version, SCHEMA_VERSION_V9);

    // Removing the last key prunes the last track, and the mask itself stays.
    store.apply(4, remove_key(WAVE, 0.5)).expect("remove wave");
    let document = store.document();
    assert_eq!(document.slot_range_masks.len(), 1);
    assert!(document.slot_range_masks[0].clip_tracks.is_empty());

    // The removal of an already pruned key is an unknown id, not a no-op.
    let error = store
        .apply(5, remove_key(WAVE, 0.5))
        .expect_err("unknown key");
    assert_eq!(error.code, ErrorCode::UnknownId);
    assert_eq!(store.revision(), 5);

    // Undo restores the removed key and its track.
    assert_eq!(store.undo(5).expect("undo"), 6);
    assert_eq!(
        store.document().slot_range_masks[0].clip_tracks[0]
            .keys
            .len(),
        1
    );
}

#[test]
fn invalid_keys_are_refused_without_writing_a_revision() {
    let mut store = store_with_mask();
    let cases = [
        // Wrong offset count for the four-point polygon.
        (
            set_key(WAVE, 0.5, true, vec![Vec2::new(1.0, 0.0)]),
            ErrorCode::InvalidArgument,
        ),
        // Non-finite offset component.
        (
            set_key(
                WAVE,
                0.5,
                true,
                vec![
                    Vec2::new(f64::NAN, 0.0),
                    Vec2::new(0.0, 0.0),
                    Vec2::new(0.0, 0.0),
                    Vec2::new(0.0, 0.0),
                ],
            ),
            ErrorCode::InvalidArgument,
        ),
        // Non-finite time.
        (
            set_key(WAVE, f64::INFINITY, true, Vec::new()),
            ErrorCode::InvalidArgument,
        ),
        // Unknown mask and unknown clip.
        (
            Command::SetMaskKey {
                mask: ClipMaskId::from("missing"),
                clip: ClipId::from(WAVE),
                time_s: 0.5,
                active: true,
                offsets: Vec::new(),
            },
            ErrorCode::UnknownId,
        ),
        (
            Command::SetMaskKey {
                mask: ClipMaskId::from(MASK),
                clip: ClipId::from("missing"),
                time_s: 0.5,
                active: true,
                offsets: Vec::new(),
            },
            ErrorCode::UnknownId,
        ),
        // A time beyond the clip duration fails staged validation.
        (
            set_key(WAVE, 9.0, true, Vec::new()),
            ErrorCode::InvalidDocument,
        ),
    ];
    for (command, code) in cases {
        let error = store.apply(1, command).expect_err("key is refused");
        assert_eq!(error.code, code);
        assert_eq!(store.revision(), 1);
        assert!(store.document().slot_range_masks[0].clip_tracks.is_empty());
    }
}

#[test]
fn changing_the_polygon_under_a_keyed_outline_is_refused() {
    let mut store = store_with_mask();
    store
        .apply(1, set_key(WAVE, 0.5, true, offsets(0.2)))
        .expect("keyed outline");
    let before = store.document().clone();
    // A three-point polygon no longer matches the keyed four offsets.
    let error = store
        .apply(
            2,
            Command::SetSlotRangeMask {
                id: ClipMaskId::from(MASK),
                name: "Torso Clip".to_owned(),
                bone: NodeId::from("chest"),
                polygon: vec![
                    Vec2::new(0.0, 0.0),
                    Vec2::new(1.0, 0.0),
                    Vec2::new(0.0, 1.0),
                ],
                first: SlotId::from("slot.pelvis"),
                last: SlotId::from("slot.chest"),
                invert: false,
            },
        )
        .expect_err("mismatched polygon is refused");
    assert_eq!(error.code, ErrorCode::InvalidDocument);
    assert_eq!(store.document(), &before);
    // The same polygon length replaces the mask and keeps its keys.
    store
        .apply(
            2,
            Command::SetSlotRangeMask {
                id: ClipMaskId::from(MASK),
                name: "Renamed".to_owned(),
                bone: NodeId::from("chest"),
                polygon: square(),
                first: SlotId::from("slot.pelvis"),
                last: SlotId::from("slot.chest"),
                invert: true,
            },
        )
        .expect("same length keeps the keys");
    assert_eq!(
        store.document().slot_range_masks[0].clip_tracks[0]
            .keys
            .len(),
        1
    );
}

#[test]
fn mask_keys_survive_json_and_ron_round_trips_and_a_reopened_store() {
    let mut store = store_with_mask();
    store
        .apply(1, set_key(WAVE, 0.0, false, Vec::new()))
        .expect("first key");
    store
        .apply(2, set_key(WAVE, 1.0, true, offsets(0.5)))
        .expect("second key");
    store
        .apply(3, set_key(HOLD, 0.5, true, offsets(-0.25)))
        .expect("other clip key");

    let json = store.document().to_json().expect("v9 document serializes");
    assert!(json.contains("\"clip_tracks\""), "{json}");
    let from_json = AnimDocument::from_json(&json).expect("v9 JSON round-trips");
    assert_eq!(&from_json, store.document());

    let ron = store.document().to_ron().expect("v9 document serializes");
    assert!(ron.contains("schema_version: 9"), "{ron}");
    assert!(ron.contains("clip_tracks:"), "{ron}");
    let from_ron = AnimDocument::from_ron(&ron).expect("v9 RON round-trips");
    assert_eq!(&from_ron, store.document());

    let reopened = DocumentStore::new(from_ron).expect("reopened store");
    assert_eq!(reopened.document(), store.document());
    assert_eq!(reopened.revision(), 0);
    let mask = &reopened.document().slot_range_masks[0];
    assert_eq!(mask.clip_tracks.len(), 2);

    // A document without animated masks stays byte-clean.
    let legacy = two_clip_document()
        .to_ron()
        .expect("legacy document serializes");
    assert!(!legacy.contains("clip_tracks"), "{legacy}");
}

#[test]
fn a_locked_time_range_protects_mask_key_times_only_inside_its_bounds() {
    let mut store = store_with_mask();
    // One key already sits inside the range that is locked afterwards.
    store
        .apply(1, set_key(WAVE, 0.5, true, Vec::new()))
        .expect("in-range key before the lock");
    store
        .apply(
            2,
            Command::SetLockedTimeRanges {
                ranges: vec![LockedTimeRange {
                    clip: ClipId::from(WAVE),
                    start_s: 0.25,
                    end_s: 0.75,
                }],
            },
        )
        .expect("range locked");

    // A key outside the range still applies.
    store
        .apply(3, set_key(WAVE, 1.5, true, Vec::new()))
        .expect("outside the lock");
    assert_eq!(store.revision(), 4);

    // Inserting a new mask key inside the locked range is refused.
    let error = store
        .apply(4, set_key(WAVE, 0.4, true, Vec::new()))
        .expect_err("inside the lock");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(
        error.message.contains("locked time range"),
        "{}",
        error.message
    );
    assert_eq!(store.revision(), 4);
    assert_eq!(store.document().slot_range_masks[0].clip_tracks.len(), 1);

    // The same key time stays editable in the other clip.
    store
        .apply(4, set_key(HOLD, 0.5, false, Vec::new()))
        .expect("other clip is unlocked");

    // A value edit at an already keyed in-range time keeps the set unchanged.
    store
        .apply(5, set_key(WAVE, 0.5, false, offsets(0.1)))
        .expect("edit the in-range key");
    let error = store
        .apply(6, remove_key(WAVE, 0.5))
        .expect_err("removal changes the locked set");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(store.revision(), 6);
    let keys = &store.document().slot_range_masks[0].clip_tracks[0].keys;
    assert_eq!(keys.len(), 2);
    assert!(!keys[0].active);
}
