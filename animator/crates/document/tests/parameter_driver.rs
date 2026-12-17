//! Document commands for the schema v3 `parameter_driver` constraint.
//!
//! The command surface is generic (`add_constraint { kind }`), so these tests
//! cover only what a driver changes: the schema-version upgrade it forces and
//! the atomic rejection of a graph validation refuses.

use avengine_animator_document::{Command, DocumentStore, ErrorCode};
use avengine_animator_schema::{
    AnimDocument, ConstraintId, ConstraintKind, NodeId, ParameterChannel, SCHEMA_VERSION,
    SCHEMA_VERSION_V3,
};

const ORBIT_JSON: &str = include_str!("../../../editor/demo/orbit.json");

fn orbit_store() -> DocumentStore {
    let document = AnimDocument::from_json(ORBIT_JSON).expect("orbit fixture is valid");
    assert_eq!(document.schema_version, SCHEMA_VERSION);
    DocumentStore::new(document).expect("store")
}

fn driver(driver: &str, target: &str) -> ConstraintKind {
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

fn add(id: &str, kind: ConstraintKind) -> Command {
    Command::AddConstraint {
        id: ConstraintId::from(id),
        name: id.to_owned(),
        enabled: true,
        blend: 1.0,
        kind,
    }
}

#[test]
fn adding_a_driver_upgrades_a_v1_document_to_v3() {
    let mut store = orbit_store();
    let revision = store
        .apply(0, add("head_drive", driver("head", "chest")))
        .expect("driver command applies");

    assert_eq!(revision, 1);
    let document = store.document();
    assert_eq!(document.schema_version, SCHEMA_VERSION_V3);
    let entry = document
        .constraints
        .iter()
        .find(|constraint| constraint.id.as_str() == "head_drive")
        .expect("entry present");
    assert!(matches!(
        entry.kind,
        ConstraintKind::ParameterDriver {
            driver_channel: ParameterChannel::Rotation,
            target_channel: ParameterChannel::TranslationY,
            ..
        }
    ));
    assert_eq!(
        document
            .to_json()
            .expect("json")
            .contains("parameter_driver"),
        true
    );
}

#[test]
fn a_driver_that_closes_a_cycle_is_rejected_atomically() {
    let mut store = orbit_store();
    store
        .apply(0, add("first", driver("head", "chest")))
        .expect("first driver applies");
    // `chest.translation_y` drives `head.rotation`, closing a loop with `first`.
    let mut closing = driver("chest", "head");
    if let ConstraintKind::ParameterDriver {
        driver_channel,
        target_channel,
        ..
    } = &mut closing
    {
        *driver_channel = ParameterChannel::TranslationY;
        *target_channel = ParameterChannel::Rotation;
    }

    let error = store
        .apply(1, add("second", closing))
        .expect_err("cycle is rejected");
    assert_eq!(error.code, ErrorCode::InvalidDocument);
    assert!(
        error
            .message
            .contains("parameter_driver dependencies form a cycle"),
        "unexpected message: {}",
        error.message
    );
    // The failed command leaves the document, its version and history untouched.
    assert_eq!(store.revision(), 1);
    assert_eq!(store.document().schema_version, SCHEMA_VERSION_V3);
    assert_eq!(store.document().constraints.len(), 1);
}
