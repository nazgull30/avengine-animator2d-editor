//! Focused tests for the per-slot RGBA tint authoring commands.
//!
//! Covered here: the static tint command upgrades a legacy document to v6 in
//! one revision, color keys upsert and prune their track, stale revisions and
//! invalid values are refused atomically, undo and redo reverse and replay the
//! whole edit, and the native sampler reads the authored values.

use avengine_animator_document::{Command, DocumentStore, ErrorCode};
use avengine_animator_runtime::{SampleRequest, sample};
use avengine_animator_schema::{
    AnimDocument, Interpolation, SCHEMA_VERSION, SCHEMA_VERSION_V7, SlotColor, SlotTintLayer,
};

const FIXTURE_RON: &str = include_str!("../../schema/tests/fixtures/rig_v1.ron");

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

fn tin(color: SlotColor) -> Command {
    Command::SetSlotTint {
        slot: "body_slot".into(),
        tint: color,
    }
}

fn set_key(time_s: f64, color: SlotColor) -> Command {
    Command::SetSlotColorKey {
        clip: "idle".into(),
        slot: "arm_slot".into(),
        layer: SlotTintLayer::Light,
        time_s,
        color,
        interpolation: Interpolation::Linear,
    }
}

fn remove_key(time_s: f64) -> Command {
    Command::RemoveSlotColorKey {
        clip: "idle".into(),
        slot: "arm_slot".into(),
        layer: SlotTintLayer::Light,
        time_s,
    }
}

fn track<'a>(document: &'a AnimDocument, slot: &str) -> Option<&'a avengine_animator_schema::SlotColorTrack> {
    document.clips[0]
        .color_tracks
        .iter()
        .find(|track| track.slot.as_str() == slot)
}

#[test]
fn setting_a_tint_upgrades_a_legacy_document_to_v6() {
    let mut store = store();
    let revision = store.revision();
    let color = SlotColor::new(0.25, 0.5, 0.75, 0.5);
    assert_eq!(store.document().schema_version, SCHEMA_VERSION);
    store.apply(revision, tin(color)).expect("tint applies");
    assert_eq!(store.document().schema_version, SCHEMA_VERSION_V7);
    assert_eq!(store.document().slots[0].tint, color);
    assert_eq!(store.revision(), revision + 1);
}

#[test]
fn undo_and_redo_replay_the_tint_and_the_version_upgrade() {
    let mut store = store();
    let revision = store.revision();
    let color = SlotColor::new(0.1, 0.2, 0.3, 0.4);
    store.apply(revision, tin(color)).expect("tint applies");
    let after = store.revision();
    store.undo(after).expect("undo");
    assert_eq!(store.document().schema_version, SCHEMA_VERSION);
    assert_eq!(store.document().slots[0].tint, SlotColor::WHITE);
    let undone = store.revision();
    store.redo(undone).expect("redo");
    assert_eq!(store.document().schema_version, SCHEMA_VERSION_V7);
    assert_eq!(store.document().slots[0].tint, color);
}

#[test]
fn color_keys_upsert_into_one_track_and_prune_when_empty() {
    let mut store = store();
    let mut revision = store.revision();
    revision = store
        .apply(revision, set_key(0.5, SlotColor::new(1.0, 0.0, 0.0, 0.5)))
        .expect("first key");
    let created = store.document().schema_version;
    assert_eq!(created, SCHEMA_VERSION_V7, "keying upgrades to v6");
    assert_eq!(track(store.document(), "arm_slot").expect("track").keys.len(), 1);

    revision = store
        .apply(revision, set_key(0.0, SlotColor::WHITE))
        .expect("second key");
    let keys = &track(store.document(), "arm_slot").expect("track").keys;
    assert_eq!(keys.len(), 2);
    assert_eq!(keys[0].time_s, 0.0, "keys stay sorted by time");

    revision = store
        .apply(revision, set_key(0.5, SlotColor::new(0.0, 1.0, 0.0, 1.0)))
        .expect("upsert replaces");
    let keys = &track(store.document(), "arm_slot").expect("track").keys;
    assert_eq!(keys.len(), 2, "same time replaces, never duplicates");
    assert_eq!(keys[1].color, SlotColor::new(0.0, 1.0, 0.0, 1.0));

    revision = store.apply(revision, remove_key(0.0)).expect("remove 0.0");
    revision = store.apply(revision, remove_key(0.5)).expect("remove 0.5");
    assert!(
        track(store.document(), "arm_slot").is_none(),
        "an empty color track is pruned"
    );
    let _ = revision;
}

#[test]
fn invalid_or_missing_targets_are_refused_atomically() {
    let mut store = store();
    let revision = store.revision();
    let snapshot = store.document().clone();

    let bad_color = Command::SetSlotColorKey {
        clip: "idle".into(),
        slot: "arm_slot".into(),
        layer: SlotTintLayer::Light,
        time_s: 0.5,
        color: SlotColor::new(2.0, 0.0, 0.0, 1.0),
        interpolation: Interpolation::Linear,
    };
    let error = store.apply(revision, bad_color).expect_err("range refused");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(*store.document(), snapshot);

    let non_finite = Command::SetSlotColorKey {
        clip: "idle".into(),
        slot: "arm_slot".into(),
        layer: SlotTintLayer::Light,
        time_s: 0.5,
        color: SlotColor::new(f64::NAN, 0.0, 0.0, 1.0),
        interpolation: Interpolation::Linear,
    };
    assert_eq!(
        store.apply(revision, non_finite).expect_err("nan refused").code,
        ErrorCode::InvalidArgument
    );

    let unknown_slot = Command::SetSlotTint {
        slot: "missing".into(),
        tint: SlotColor::TRANSPARENT,
    };
    assert_eq!(
        store.apply(revision, unknown_slot).expect_err("slot required").code,
        ErrorCode::UnknownId
    );

    let unknown_clip = Command::SetSlotColorKey {
        clip: "missing".into(),
        slot: "arm_slot".into(),
        layer: SlotTintLayer::Light,
        time_s: 0.5,
        color: SlotColor::WHITE,
        interpolation: Interpolation::Linear,
    };
    assert_eq!(
        store.apply(revision, unknown_clip).expect_err("clip required").code,
        ErrorCode::UnknownId
    );

    assert_eq!(store.revision(), revision, "no revision is consumed");
    assert_eq!(*store.document(), snapshot);
}

#[test]
fn removing_an_absent_key_is_unknown_id() {
    let mut store = store();
    let revision = store.revision();
    store
        .apply(revision, set_key(0.5, SlotColor::WHITE))
        .expect("key");
    let after = store.revision();
    assert_eq!(
        store.apply(after, remove_key(0.75)).expect_err("absent key").code,
        ErrorCode::UnknownId
    );
    assert_eq!(
        store.apply(after, remove_key(0.5)).expect("present key"),
        after + 1
    );
    let after_removal = store.revision();
    assert_eq!(
        store
            .apply(after_removal, remove_key(0.5))
            .expect_err("track was pruned")
            .code,
        ErrorCode::UnknownId
    );
}

#[test]
fn stale_revision_never_applies_a_tint() {
    let mut store = store();
    let snapshot = store.document().clone();
    assert_eq!(
        store
            .apply(store.revision() + 1, tin(SlotColor::TRANSPARENT))
            .expect_err("stale")
            .code,
        ErrorCode::StaleRevision
    );
    assert_eq!(*store.document(), snapshot);
}

#[test]
fn native_sample_reads_the_authored_color_key() {
    let mut store = store();
    let mut revision = store.revision();
    revision = store.apply(revision, tin(SlotColor::new(1.0, 1.0, 1.0, 0.5))).expect("tint");
    revision = store
        .apply(revision, set_key(0.0, SlotColor::WHITE))
        .expect("key 0");
    revision = store
        .apply(revision, set_key(0.5, SlotColor::TRANSPARENT))
        .expect("key 0.5");
    let _ = revision;

    let request = SampleRequest {
        clip: Some("idle".into()),
        pose: None,
        skin: "default".into(),
        time_s: 0.25,
    };
    let sample = sample(store.document(), &request).expect("sample");
    let arm = sample
        .slots
        .iter()
        .find(|slot| slot.id.as_str() == "arm_slot")
        .expect("slot");
    assert!((arm.tint.r - 0.5).abs() < 1e-9);
    assert!((arm.tint.a - 0.5).abs() < 1e-9);
    let body = sample
        .slots
        .iter()
        .find(|slot| slot.id.as_str() == "body_slot")
        .expect("slot");
    assert!((body.tint.a - 0.5).abs() < 1e-9, "static tint holds");
}
