//! Audit tests for the document-layer schema migration.
//!
//! The store never rewrites a document proactively: it keeps the version the
//! document was loaded with until one command needs more, then commits the
//! highest version that command requires in the same revision. These tests pin
//! the three properties that policy promises on real fixtures:
//!
//! - a migration chain reaches exactly the highest required version and keeps
//!   every earlier upgrade,
//! - repeating a migration is idempotent, and a v1-only or already-satisfied
//!   command never downgrades the document,
//! - a document declaring an unsupported version is refused with the original
//!   document, revision and both history stacks preserved.

use avengine_animator_document::{Command, DocumentStore, ErrorCode};
use avengine_animator_schema::{
    AnimDocument, ClipId, ClipMaskId, ConstraintId, ConstraintKind, Interpolation, NodeId,
    ParameterChannel, SCHEMA_VERSION, SCHEMA_VERSION_V2, SCHEMA_VERSION_V3, SCHEMA_VERSION_V4,
    SCHEMA_VERSION_V5, SCHEMA_VERSION_V6, SCHEMA_VERSION_V7, SlotId, ValidationError, Vec2,
};

const LEGACY_RON: &str = include_str!("../../schema/tests/fixtures/rig_v1.ron");
const MODIFIER_STACK_RON: &str = include_str!("../../schema/tests/fixtures/rig_v2.ron");

fn legacy_document() -> AnimDocument {
    AnimDocument::from_ron(LEGACY_RON).expect("v1 fixture is valid")
}

fn modifier_stack_document() -> AnimDocument {
    AnimDocument::from_ron(MODIFIER_STACK_RON).expect("v2 fixture is valid")
}

fn square() -> Vec<Vec2> {
    vec![
        Vec2::new(-1.0, -1.0),
        Vec2::new(1.0, -1.0),
        Vec2::new(1.0, 1.0),
        Vec2::new(-1.0, 1.0),
    ]
}

fn rotation_limit(node: &str) -> ConstraintKind {
    ConstraintKind::RotationLimit {
        node: NodeId::from(node),
        min_rad: -0.5,
        max_rad: 0.5,
    }
}

/// A v3 parameter driver that writes one parameter no other constraint writes.
fn parameter_driver(driver: &str, target: &str) -> ConstraintKind {
    ConstraintKind::ParameterDriver {
        driver: NodeId::from(driver),
        driver_channel: ParameterChannel::Rotation,
        driver_from: -0.5,
        driver_to: 0.5,
        target: NodeId::from(target),
        target_channel: ParameterChannel::TranslationY,
        target_from: 0.0,
        target_to: 0.25,
    }
}

fn add_constraint(id: &str, kind: ConstraintKind) -> Command {
    Command::AddConstraint {
        id: ConstraintId::from(id),
        name: id.to_owned(),
        enabled: true,
        blend: 1.0,
        kind,
    }
}

fn set_mask(first: &str, last: &str) -> Command {
    Command::SetSlotRangeMask {
        id: ClipMaskId::from("clip_body"),
        name: "Body Clip".to_owned(),
        bone: NodeId::from("body"),
        polygon: square(),
        first: SlotId::from(first),
        last: SlotId::from(last),
        invert: false,
    }
}

fn set_key(clip: &str, node: &str, time_s: f64, value: f64) -> Command {
    Command::SetKeyframe {
        clip: ClipId::from(clip),
        node: NodeId::from(node),
        channel: avengine_animator_schema::TransformChannel::Rotation,
        time_s,
        value: avengine_animator_document::KeyValue::Scalar(value),
        interpolation: Interpolation::Linear,
    }
}

fn influence_tracks(document: &AnimDocument) -> usize {
    document
        .clips
        .iter()
        .map(|clip| clip.influence_tracks.len())
        .sum()
}

#[test]
fn upgrade_chain_reaches_the_highest_required_version_and_keeps_every_upgrade() {
    let legacy = legacy_document();
    assert_eq!(legacy.schema_version, SCHEMA_VERSION);
    assert!(legacy.slot_range_masks.is_empty());
    let legacy_constraints = legacy.constraints.len();

    let mut store = DocumentStore::new(legacy).expect("v1 fixture opens a store");

    assert_eq!(
        store
            .apply(0, add_constraint("limit", rotation_limit("arm")))
            .unwrap(),
        1
    );
    assert_eq!(store.document().schema_version, SCHEMA_VERSION_V2);

    assert_eq!(
        store
            .apply(1, add_constraint("drive", parameter_driver("arm", "body")))
            .unwrap(),
        2
    );
    assert_eq!(store.document().schema_version, SCHEMA_VERSION_V3);

    assert_eq!(
        store.apply(2, set_mask("body_slot", "arm_slot")).unwrap(),
        3
    );
    let document = store.document();
    assert_eq!(document.schema_version, SCHEMA_VERSION_V4);

    // Every earlier upgrade survives: the committed document keeps both added
    // constraints and the v4 mask, so the chain never loses a step.
    assert_eq!(document.constraints.len(), legacy_constraints + 2);
    assert!(
        document
            .constraints
            .iter()
            .any(|entry| entry.id.as_str() == "limit")
    );
    assert!(document.constraints.iter().any(|entry| matches!(
        entry.kind,
        ConstraintKind::ParameterDriver {
            target_channel: ParameterChannel::TranslationY,
            ..
        }
    )));
    assert_eq!(document.slot_range_masks.len(), 1);
    assert_eq!(document.slot_range_masks[0].id.as_str(), "clip_body");

    // The migrated document reopens at the version it reached, in both
    // encodings, without gaining or losing a construct.
    let json = document.to_json().expect("json");
    let from_json = AnimDocument::from_json(&json).expect("json reopens");
    assert_eq!(&from_json, document);
    assert_eq!(from_json.schema_version, SCHEMA_VERSION_V4);
    let ron = document.to_ron().expect("ron");
    let from_ron = AnimDocument::from_ron(&ron).expect("ron reopens");
    assert_eq!(&from_ron, document);
}

#[test]
fn repeating_a_migration_is_idempotent_and_never_downgrades() {
    let legacy = legacy_document();
    let mut store = DocumentStore::new(legacy.clone()).expect("v1 fixture opens a store");

    let migration = [
        add_constraint("limit", rotation_limit("arm")),
        // A second equivalent upgrade cannot raise the version past v2 again.
        add_constraint("limit_2", rotation_limit("body")),
        set_key("idle", "arm", 0.9, 0.3),
        set_mask("body_slot", "arm_slot"),
        // Authoring the same mask twice upserts in place.
        set_mask("body_slot", "arm_slot"),
    ];
    for (index, command) in migration.iter().enumerate() {
        store
            .apply(index as u64, command.clone())
            .unwrap_or_else(|error| panic!("step {index} applies: {error}"));
    }
    let migrated = store.document().clone();
    assert_eq!(migrated.schema_version, SCHEMA_VERSION_V4);
    assert_eq!(
        migrated.slot_range_masks.len(),
        1,
        "a repeated upsert is one mask"
    );

    // Undo restores the loaded v1 document byte for byte, version included.
    let mut revision = migration.len() as u64;
    for _ in 0..migration.len() {
        revision = store.undo(revision).expect("undo the migration");
    }
    assert_eq!(revision, 10);
    assert_eq!(store.document(), &legacy);
    assert_eq!(
        store.document().to_ron().expect("ron"),
        legacy.to_ron().expect("ron")
    );
    assert_eq!(store.document().schema_version, SCHEMA_VERSION);

    // Redo replays exactly the document the migration committed.
    for _ in 0..migration.len() {
        revision = store.redo(revision).expect("redo the migration");
    }
    assert_eq!(revision, 15);
    assert_eq!(store.document(), &migrated);

    // A v1-only edit on the migrated document keeps v4.
    assert_eq!(
        store.apply(15, set_key("idle", "arm", 0.95, 0.1)).unwrap(),
        16
    );
    assert_eq!(store.document().schema_version, SCHEMA_VERSION_V4);

    // Repeating the whole migration from the same source is deterministic.
    let mut replay = DocumentStore::new(legacy).expect("fresh store");
    for (index, command) in migration.iter().enumerate() {
        replay.apply(index as u64, command.clone()).unwrap();
    }
    let after_repeat = replay.document().schema_version;
    replay
        .apply(5, set_key("idle", "arm", 0.95, 0.1))
        .expect("same trailing edit");
    assert_eq!(after_repeat, SCHEMA_VERSION_V4);
    assert_eq!(replay.document(), store.document());
}

#[test]
fn unsupported_version_replacement_preserves_the_document_and_history() {
    let legacy = legacy_document();
    let mut store = DocumentStore::new(legacy.clone()).expect("v1 fixture opens a store");
    store
        .apply(0, set_key("idle", "arm", 0.9, 0.3))
        .expect("first edit");
    let before = store.snapshot();
    let before_ron = store.document().to_ron().expect("ron");

    let mut unsupported = store.document().clone();
    unsupported.schema_version = SCHEMA_VERSION_V7 + 1;
    let error = store
        .apply(
            1,
            Command::ReplaceDocument {
                document: unsupported.clone(),
            },
        )
        .expect_err("an unknown version is refused");
    assert_eq!(error.code, ErrorCode::UnsupportedSchemaVersion);
    assert_eq!(error.variant.as_deref(), Some("UnsupportedVersion"));

    // The live document, its revision and its bytes are untouched.
    assert_eq!(store.revision(), 1);
    assert_eq!(store.snapshot(), before);
    assert_eq!(store.document().to_ron().expect("ron"), before_ron);

    // The caller's rejected copy is preserved rather than half-migrated.
    assert_eq!(unsupported.schema_version, SCHEMA_VERSION_V7 + 1);
    assert!(matches!(
        unsupported.validate(),
        Err(ValidationError::UnsupportedVersion { found, supported })
            if found == SCHEMA_VERSION_V7 + 1 && supported == SCHEMA_VERSION_V7
    ));

    // Both history stacks survive the refusal: undo still reaches the loaded
    // v1 document and redo still replays the accepted edit.
    assert_eq!(store.undo(1).expect("undo after refusal"), 2);
    assert_eq!(store.document(), &legacy);
    assert_eq!(store.document().schema_version, SCHEMA_VERSION);
    assert_eq!(store.redo(2).expect("redo after refusal"), 3);
    assert_eq!(store.document(), &before.document);
}

#[test]
fn a_store_refuses_an_unsupported_version_and_keeps_the_source_openable() {
    let mut unsupported = legacy_document();
    unsupported.schema_version = SCHEMA_VERSION_V7 + 1;

    let error = DocumentStore::new(unsupported.clone()).expect_err("unknown version rejected");
    assert!(matches!(
        error,
        ValidationError::UnsupportedVersion { found, .. } if found == SCHEMA_VERSION_V7 + 1
    ));

    // The source document is still the same document; correcting only the
    // declared version opens it unchanged.
    let mut corrected = unsupported;
    assert_eq!(corrected.schema_version, SCHEMA_VERSION_V7 + 1);
    corrected.schema_version = SCHEMA_VERSION_V7;
    corrected.validate().expect("v1 content is valid at v7");
    let store = DocumentStore::new(corrected.clone()).expect("corrected version opens");
    assert_eq!(store.document(), &corrected);
    assert_eq!(store.document().schema_version, SCHEMA_VERSION_V7);
}

#[test]
fn migrating_the_v2_fixture_keeps_its_extension_content() {
    let loaded = modifier_stack_document();
    assert_eq!(loaded.schema_version, SCHEMA_VERSION_V2);
    let constraints = loaded.constraints.len();
    let influences = influence_tracks(&loaded);
    assert!(influences > 0, "the v2 fixture carries influence tracks");

    let mut store = DocumentStore::new(loaded).expect("v2 fixture opens a store");

    // A v1-only edit keeps the loaded v2 version and its v2 content.
    store
        .apply(0, set_key("aim_cycle", "arm", 0.5, 0.25))
        .expect("v1-only edit applies to a v2 document");
    assert_eq!(store.document().schema_version, SCHEMA_VERSION_V2);
    assert_eq!(store.document().constraints.len(), constraints);
    assert_eq!(influence_tracks(store.document()), influences);

    // The v4 upgrade keeps every v2 construct the document already carried.
    store
        .apply(1, set_mask("body_slot", "arm_slot"))
        .expect("mask upgrades v2 to v4");
    assert_eq!(store.document().schema_version, SCHEMA_VERSION_V4);
    assert_eq!(store.document().constraints.len(), constraints);
    assert_eq!(influence_tracks(store.document()), influences);
    assert_eq!(store.document().slot_range_masks.len(), 1);

    let ron = store.document().to_ron().expect("ron");
    let reopened = AnimDocument::from_ron(&ron).expect("migrated fixture reopens");
    assert_eq!(&reopened, store.document());
    assert_eq!(reopened.schema_version, SCHEMA_VERSION_V4);

    // Removing the last v2-only construct does not downgrade the document.
    store
        .apply(
            2,
            Command::DeleteConstraint {
                id: ConstraintId::from("arm_limit"),
            },
        )
        .expect("v2 constraint is deleted");
    assert_eq!(store.document().schema_version, SCHEMA_VERSION_V4);
    assert_eq!(store.document().constraints.len(), constraints - 1);
}
