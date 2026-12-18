//! Focused tests for the optional dark slot tint authoring commands.
//!
//! Covered here: the dark end command upgrades and clears in one revision, the
//! light and dark key layers stay independent, reset clears both ends and every
//! track, a locked tint key refuses edits until it is unlocked, and a saved
//! document reopens with the legacy light tint shape unchanged.

use avengine_animator_document::{Command, DocumentStore, ErrorCode};
use avengine_animator_runtime::{SampleRequest, Sample, sample};
use avengine_animator_schema::{
    AnimDocument, Interpolation, LockedColorKey, SCHEMA_VERSION, SCHEMA_VERSION_V7, SlotColor,
    SlotColorKey, SlotTintLayer,
};

const FIXTURE_RON: &str = include_str!("../../schema/tests/fixtures/rig_v1.ron");

const LIGHT: SlotColor = SlotColor::new(1.0, 0.25, 0.25, 1.0);
const DARK: SlotColor = SlotColor::new(0.05, 0.0, 0.2, 1.0);
const DARKER: SlotColor = SlotColor::new(0.0, 0.0, 0.05, 1.0);

fn fixture() -> AnimDocument {
    let mut document = AnimDocument::from_ron(FIXTURE_RON).expect("fixture parses");
    for constraint in &mut document.constraints {
        constraint.enabled = false;
    }
    document.validate().expect("fixture validates");
    document
}

fn store() -> DocumentStore {
    DocumentStore::new(fixture()).expect("fixture store")
}

fn sample_at(document: &AnimDocument, time_s: f64) -> Sample {
    sample(
        document,
        &SampleRequest {
            clip: Some("idle".into()),
            pose: None,
            skin: "default".into(),
            time_s,
        },
    )
    .expect("sample")
}

fn dark_tint(document: &AnimDocument, time_s: f64) -> Option<SlotColor> {
    sample_at(document, time_s)
        .slots
        .iter()
        .find(|slot| slot.id.as_str() == "arm_slot")
        .expect("body slot sample")
        .dark_tint
}

fn light_tint(document: &AnimDocument, time_s: f64) -> Option<SlotColor> {
    let tint = sample_at(document, time_s)
        .slots
        .iter()
        .find(|slot| slot.id.as_str() == "arm_slot")
        .expect("body slot sample")
        .tint;
    // The sample omits the identity, so read it the same way here.
    (tint != SlotColor::WHITE).then_some(tint)
}

fn set_dark(dark_tint: Option<SlotColor>) -> Command {
    Command::SetSlotDarkTint {
        slot: "arm_slot".into(),
        dark_tint,
    }
}

fn set_layer_key(layer: SlotTintLayer, time_s: f64, color: SlotColor) -> Command {
    Command::SetSlotColorKey {
        clip: "idle".into(),
        slot: "arm_slot".into(),
        layer,
        time_s,
        color,
        interpolation: Interpolation::Linear,
    }
}

fn remove_layer_key(layer: SlotTintLayer, time_s: f64) -> Command {
    Command::RemoveSlotColorKey {
        clip: "idle".into(),
        slot: "arm_slot".into(),
        layer,
        time_s,
    }
}

fn lock(layer: SlotTintLayer, time_s: f64) -> Command {
    Command::SetLockedColorKeys {
        keys: vec![LockedColorKey {
            clip: "idle".into(),
            slot: "arm_slot".into(),
            layer,
            time_s,
        }],
    }
}

fn tracks(document: &AnimDocument) -> &[avengine_animator_schema::SlotColorTrack] {
    &document.clips[0].color_tracks
}

#[test]
fn dark_tint_upgrades_and_clears_in_one_revision() {
    let mut store = store();
    assert_eq!(store.document().schema_version, SCHEMA_VERSION);

    let revision = store.apply(0, set_dark(Some(DARK))).expect("dark tint set");
    assert_eq!(revision, 1);
    assert_eq!(store.document().schema_version, SCHEMA_VERSION_V7);
    assert_eq!(store.document().slots[1].dark_tint, Some(DARK));
    assert_eq!(dark_tint(store.document(), 0.0), Some(DARK));

    let revision = store.apply(revision, set_dark(None)).expect("dark tint cleared");
    assert_eq!(revision, 2);
    assert_eq!(store.document().slots[1].dark_tint, None);
    assert_eq!(dark_tint(store.document(), 0.0), None);
    // Clearing returns the document to the legacy single-tint shape.
    assert!(!store.document().to_ron().expect("ron").contains("dark_tint"));
}

#[test]
fn invalid_dark_tints_and_unknown_slots_are_refused_atomically() {
    let mut store = store();
    let snapshot = store.document().clone();

    for dark in [
        SlotColor::new(2.0, 0.0, 0.0, 1.0),
        SlotColor::new(f64::NAN, 0.0, 0.0, 1.0),
    ] {
        assert_eq!(
            store.apply(0, set_dark(Some(dark))).expect_err("refused").code,
            ErrorCode::InvalidArgument
        );
    }
    assert_eq!(
        store
            .apply(
                0,
                Command::SetSlotDarkTint {
                    slot: "missing".into(),
                    dark_tint: Some(DARK),
                },
            )
            .expect_err("unknown slot")
            .code,
        ErrorCode::UnknownId
    );
    assert_eq!(store.revision(), 0);
    assert_eq!(store.document(), &snapshot);
}

#[test]
fn light_and_dark_key_layers_stay_independent() {
    let mut store = store();
    let mut revision = store
        .apply(0, set_layer_key(SlotTintLayer::Light, 0.0, LIGHT))
        .expect("light key");
    revision = store
        .apply(revision, set_layer_key(SlotTintLayer::Dark, 0.0, DARK))
        .expect("dark key");
    assert_eq!(revision, 2);
    assert_eq!(tracks(store.document()).len(), 2);
    assert_eq!(light_tint(store.document(), 0.0), Some(LIGHT));
    assert_eq!(dark_tint(store.document(), 0.0), Some(DARK));

    // Replacing the dark key at the same time leaves the light key alone.
    revision = store
        .apply(revision, set_layer_key(SlotTintLayer::Dark, 0.0, DARKER))
        .expect("dark key replaced");
    assert_eq!(light_tint(store.document(), 0.0), Some(LIGHT));
    assert_eq!(dark_tint(store.document(), 0.0), Some(DARKER));

    // Removing the dark key prunes only the dark track.
    revision = store
        .apply(revision, remove_layer_key(SlotTintLayer::Dark, 0.0))
        .expect("dark key removed");
    assert_eq!(tracks(store.document()).len(), 1);
    assert_eq!(tracks(store.document())[0].layer, SlotTintLayer::Light);
    assert_eq!(dark_tint(store.document(), 0.0), None);
    assert_eq!(light_tint(store.document(), 0.0), Some(LIGHT));

    // An omitted layer keeps the legacy light meaning on the wire.
    let command: Command = serde_json::from_value(serde_json::json!({
        "type": "set_slot_color_key",
        "clip": "idle",
        "slot": "arm_slot",
        "time_s": 1.0,
        "color": { "r": 1.0, "g": 1.0, "b": 1.0, "a": 1.0 },
    }))
    .expect("legacy command parses");
    revision = store.apply(revision, command).expect("legacy light key");
    let light = tracks(store.document())
        .iter()
        .find(|track| track.layer == SlotTintLayer::Light)
        .expect("light track");
    assert_eq!(light.keys.len(), 2);
    assert_eq!(revision, 5);
}

#[test]
fn reset_clears_both_ends_and_every_track_and_undo_restores_it() {
    let mut store = store();
    let mut revision = store.apply(0, set_dark(Some(DARK))).expect("dark tint");
    revision = store
        .apply(revision, Command::SetSlotTint {
            slot: "arm_slot".into(),
            tint: LIGHT,
        })
        .expect("light tint");
    revision = store
        .apply(revision, set_layer_key(SlotTintLayer::Light, 0.0, LIGHT))
        .expect("light key");
    revision = store
        .apply(revision, set_layer_key(SlotTintLayer::Dark, 0.5, DARK))
        .expect("dark key");
    assert_eq!(revision, 4);

    revision = store
        .apply(revision, Command::ResetSlotTint {
            slot: "arm_slot".into(),
        })
        .expect("reset");
    assert_eq!(revision, 5);
    let document = store.document();
    assert_eq!(document.slots[1].tint, SlotColor::WHITE);
    assert_eq!(document.slots[1].dark_tint, None);
    assert!(tracks(document).is_empty(), "both tracks are dropped");
    assert_eq!(light_tint(document, 0.0), None);
    assert_eq!(dark_tint(document, 0.5), None);

    let revision = store.undo(revision).expect("undo reset");
    assert_eq!(revision, 6);
    assert_eq!(store.document().slots[1].dark_tint, Some(DARK));
    assert_eq!(store.document().slots[1].tint, LIGHT);
    assert_eq!(tracks(store.document()).len(), 2);
    assert_eq!(dark_tint(store.document(), 0.5), Some(DARK));

    let revision = store.redo(revision).expect("redo reset");
    assert_eq!(revision, 7);
    assert!(tracks(store.document()).is_empty());
    assert_eq!(store.document().slots[1].dark_tint, None);
}

#[test]
fn reset_keeps_other_slots_and_tracks() {
    // The fixture clip masks arm_slot, so it is the sampled slot here and
    // body_slot is the untouched neighbour.
    let mut store = store();
    let mut revision = store
        .apply(
            0,
            Command::SetSlotDarkTint {
                slot: "body_slot".into(),
                dark_tint: Some(DARK),
            },
        )
        .expect("body dark tint");
    revision = store
        .apply(revision, Command::SetSlotTint {
            slot: "body_slot".into(),
            tint: LIGHT,
        })
        .expect("body tint");
    revision = store
        .apply(revision, Command::SetSlotColorKey {
            clip: "idle".into(),
            slot: "body_slot".into(),
            layer: SlotTintLayer::Dark,
            time_s: 0.25,
            color: DARK,
            interpolation: Interpolation::Linear,
        })
        .expect("body dark key");
    revision = store
        .apply(revision, Command::ResetSlotTint {
            slot: "arm_slot".into(),
        })
        .expect("reset arm");

    let document = store.document();
    assert_eq!(revision, 4);
    assert_eq!(document.slots[0].dark_tint, Some(DARK));
    assert_eq!(document.slots[0].tint, LIGHT);
    assert_eq!(document.slots[1].dark_tint, None);
    assert_eq!(tracks(document).len(), 1);
    assert_eq!(tracks(document)[0].slot.as_str(), "body_slot");
}

#[test]
fn reset_clears_every_clip_and_a_lock_in_any_clip_refuses_it() {
    // A second clip proves the reset is slot-wide rather than sampled-clip-only,
    // and that a lock anywhere in the document refuses the whole reset.
    let mut document = fixture();
    let mut aim = document.clips[0].clone();
    aim.id = "aim".into();
    aim.name = "Aim".into();
    document.clips.push(aim);
    document.validate().expect("two clips validate");
    let mut store = DocumentStore::new(document).expect("store");

    let mut revision = store
        .apply(0, set_layer_key(SlotTintLayer::Dark, 0.5, DARK))
        .expect("idle dark key");
    revision = store
        .apply(revision, Command::SetSlotColorKey {
            clip: "aim".into(),
            slot: "arm_slot".into(),
            layer: SlotTintLayer::Dark,
            time_s: 0.25,
            color: DARKER,
            interpolation: Interpolation::Linear,
        })
        .expect("aim dark key");
    assert_eq!(revision, 2);
    assert_eq!(store.document().clips[0].color_tracks.len(), 1);
    assert_eq!(store.document().clips[1].color_tracks.len(), 1);

    // A lock on the second clip's key refuses the reset atomically.
    let locked = store
        .apply(revision, Command::SetLockedColorKeys {
            keys: vec![LockedColorKey {
                clip: "aim".into(),
                slot: "arm_slot".into(),
                layer: SlotTintLayer::Dark,
                time_s: 0.25,
            }],
        })
        .expect("aim key locked");
    assert_eq!(
        store
            .apply(locked, Command::ResetSlotTint {
                slot: "arm_slot".into(),
            })
            .expect_err("locked key refuses the reset")
            .code,
        ErrorCode::InvalidArgument
    );
    assert_eq!(store.revision(), locked);
    assert_eq!(store.document().clips[0].color_tracks.len(), 1);
    assert_eq!(store.document().clips[1].color_tracks.len(), 1);

    // Unlocking lets the reset drop the slot's tracks in both clips at once.
    let unlocked = store
        .apply(locked, Command::SetLockedColorKeys {
            keys: Vec::new(),
        })
        .expect("unlock");
    let reset = store
        .apply(unlocked, Command::ResetSlotTint {
            slot: "arm_slot".into(),
        })
        .expect("reset");
    assert_eq!(reset, unlocked + 1);
    assert!(store.document().clips[0].color_tracks.is_empty());
    assert!(store.document().clips[1].color_tracks.is_empty());

    let undone = store.undo(reset).expect("undo reset");
    assert_eq!(store.document().clips[0].color_tracks.len(), 1);
    assert_eq!(store.document().clips[1].color_tracks.len(), 1);
    assert_eq!(store.document().clips[1].color_tracks[0].keys[0].color, DARKER);
    assert_eq!(undone, reset + 1);
}

#[test]
fn a_locked_dark_key_refuses_value_remove_and_reset_until_unlocked() {
    let mut store = store();
    let revision = store
        .apply(0, set_layer_key(SlotTintLayer::Dark, 0.5, DARK))
        .expect("dark key");
    let revision = store
        .apply(revision, lock(SlotTintLayer::Dark, 0.5))
        .expect("dark key locked");

    for command in [
        set_layer_key(SlotTintLayer::Dark, 0.5, DARKER),
        remove_layer_key(SlotTintLayer::Dark, 0.5),
        Command::ResetSlotTint {
            slot: "arm_slot".into(),
        },
    ] {
        assert_eq!(
            store.apply(revision, command).expect_err("locked").code,
            ErrorCode::InvalidArgument
        );
        assert_eq!(store.revision(), revision);
    }

    // The light layer stays editable and locking is itself undoable.
    let revision = store
        .apply(revision, set_layer_key(SlotTintLayer::Light, 0.5, LIGHT))
        .expect("light key");
    assert_eq!(dark_tint(store.document(), 0.5), Some(DARK));

    let revision = store
        .apply(revision, Command::SetLockedColorKeys { keys: Vec::new() })
        .expect("unlock");
    assert!(store.document().locked_color_keys.is_empty());
    let revision = store
        .apply(revision, set_layer_key(SlotTintLayer::Dark, 0.5, DARKER))
        .expect("dark key edited");
    assert_eq!(dark_tint(store.document(), 0.5), Some(DARKER));
    assert_eq!(revision, 5);
}

#[test]
fn save_and_reopen_preserve_both_layers_and_a_legacy_light_shape() {
    let mut store = store();
    let mut revision = store.apply(0, set_dark(Some(DARK))).expect("dark tint");
    revision = store
        .apply(revision, set_layer_key(SlotTintLayer::Light, 0.0, LIGHT))
        .expect("light key");
    revision = store
        .apply(revision, set_layer_key(SlotTintLayer::Dark, 0.5, DARK))
        .expect("dark key");
    assert_eq!(revision, 3);

    for reopened in [
        AnimDocument::from_ron(store.document().to_ron().expect("ron export").as_str())
            .expect("RON reopens"),
        AnimDocument::from_json(store.document().to_json().expect("json export").as_str())
            .expect("JSON reopens"),
    ] {
        assert_eq!(&reopened, store.document());
        assert_eq!(reopened.slots[1].dark_tint, Some(DARK));
        assert_eq!(tracks(&reopened).len(), 2);
        assert_eq!(dark_tint(&reopened, 0.5), Some(DARK));
        assert_eq!(light_tint(&reopened, 0.0), Some(LIGHT));
    }

    // A legacy light-only document keeps the omitted dark end and layer.
    let mut legacy = DocumentStore::new(fixture()).expect("legacy store");
    let revision = legacy
        .apply(0, Command::SetSlotTint {
            slot: "arm_slot".into(),
            tint: LIGHT,
        })
        .expect("legacy light tint");
    legacy
        .apply(revision, set_layer_key(SlotTintLayer::Light, 0.0, LIGHT))
        .expect("legacy light key");
    let ron = legacy.document().to_ron().expect("ron export");
    assert!(!ron.contains("dark_tint"));
    // The light layer is stored by omission, so no authored layer appears.
    assert!(!ron.contains("Dark"));
    let reopened = AnimDocument::from_ron(&ron).expect("legacy shape reopens");
    assert_eq!(reopened.slots[1].dark_tint, None);
    assert_eq!(light_tint(&reopened, 0.0), Some(LIGHT));
}

#[test]
fn dark_keys_interpolate_independently_of_the_light_end() {
    let mut store = store();
    let mut revision = store
        .apply(0, set_layer_key(SlotTintLayer::Dark, 0.0, DARK))
        .expect("dark key start");
    revision = store
        .apply(revision, set_layer_key(SlotTintLayer::Dark, 1.0, DARKER))
        .expect("dark key end");
    revision = store
        .apply(revision, set_layer_key(SlotTintLayer::Light, 0.0, LIGHT))
        .expect("light key");
    assert_eq!(revision, 3);

    let document = store.document();
    assert_eq!(dark_tint(document, 0.0), Some(DARK));
    let half = dark_tint(document, 0.5).expect("interpolated dark end");
    assert!((half.r - (DARK.r + DARKER.r) / 2.0).abs() < 1e-9);
    assert!((half.b - (DARK.b + DARKER.b) / 2.0).abs() < 1e-9);
    // The light end is a single key, so it holds for the whole clip.
    assert_eq!(light_tint(document, 0.5), Some(LIGHT));
    // The drawable carries the same evaluated dark end the stage renders, so a
    // keyed dark layer is not a document-only change.
    let sampled = sample_at(document, 0.5);
    let drawable = sampled
        .drawables
        .iter()
        .find(|drawable| drawable.slot.as_str() == "arm_slot")
        .expect("arm drawable");
    assert_eq!(drawable.dark_tint, Some(half));
    assert_eq!(drawable.tint, LIGHT);
    let keys: Vec<SlotColorKey> = tracks(document)
        .iter()
        .find(|track| track.layer == SlotTintLayer::Dark)
        .expect("dark track")
        .keys
        .clone();
    assert_eq!(keys.len(), 2);
}
