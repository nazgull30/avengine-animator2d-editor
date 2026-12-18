//! Document commands for the schema v6 `weighted_path` constraint.
//!
//! Authoring is the generic `add_constraint { kind }` surface, so these tests
//! cover the schema-version upgrade it forces, its undoability and the atomic
//! rejection of a driver that would close a cycle through the seated chain.

use avengine_animator_document::{Command, DocumentStore, ErrorCode};
use avengine_animator_schema::{
    AnimDocument, ConstraintId, ConstraintKind, NodeId, PathPointInfluence, SCHEMA_VERSION_V6, Vec2,
    WeightedPathPoint, WeightedPathSegment, WeightedPathSpec,
};

const FIXTURE_V2: &str = include_str!("../../schema/tests/fixtures/rig_v2.ron");

fn store() -> DocumentStore {
    let document = AnimDocument::from_ron(FIXTURE_V2).expect("rig_v2 fixture is valid");
    DocumentStore::new(document).expect("store")
}

fn bound(node: &str) -> WeightedPathPoint {
    WeightedPathPoint::bound(
        Vec2::ZERO,
        vec![PathPointInfluence::new(NodeId::from(node), 1.0)],
    )
}

fn path(driver: &str) -> WeightedPathSpec {
    WeightedPathSpec::new(
        bound(driver),
        vec![WeightedPathSegment::Line {
            to: WeightedPathPoint::free(Vec2::new(3.0, 0.0)),
        }],
        false,
    )
}

fn kind(driver: &str) -> ConstraintKind {
    ConstraintKind::WeightedPath {
        chain: vec![NodeId::from("body"), NodeId::from("arm")],
        path: path(driver),
        spacing: 1.0,
        start: 0.0,
        mode: Default::default(),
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
fn adding_a_weighted_path_upgrades_the_document_to_v6_and_undoes() {
    let mut store = store();
    let revision = store
        .apply(0, add("chain_on_weighted_path", kind("root")))
        .expect("weighted path applies");

    assert_eq!(revision, 1);
    assert_eq!(store.document().schema_version, SCHEMA_VERSION_V6);
    let entry = store
        .document()
        .constraints
        .iter()
        .find(|constraint| constraint.id.as_str() == "chain_on_weighted_path")
        .expect("entry present");
    assert!(matches!(entry.kind, ConstraintKind::WeightedPath { .. }));
    assert!(
        store
            .document()
            .to_json()
            .expect("json")
            .contains("weighted_path")
    );

    store.undo(1).expect("undo removes the constraint and restores v2");
    assert_eq!(store.document().schema_version, 2);
    assert!(!store
        .document()
        .constraints
        .iter()
        .any(|constraint| matches!(constraint.kind, ConstraintKind::WeightedPath { .. })));
}

#[test]
fn a_driver_inside_the_chain_is_rejected_atomically() {
    let mut store = store();
    let before = store.document().clone();
    let error = store
        .apply(0, add("bad", kind("arm")))
        .expect_err("self-referential driver is rejected");

    assert_eq!(error.code, ErrorCode::InvalidDocument);
    assert!(
        error.message.contains("chain member or descendant"),
        "unexpected message: {}",
        error.message
    );
    assert_eq!(store.revision(), 0);
    assert_eq!(store.document(), &before);
}

#[test]
fn unnormalized_influences_are_rejected_atomically() {
    let mut store = store();
    let mut bad = path("root");
    bad.start = WeightedPathPoint::bound(
        Vec2::ZERO,
        vec![
            PathPointInfluence::new(NodeId::from("root"), 0.6),
            PathPointInfluence::new(NodeId::from("ik_target"), 0.6),
        ],
    );
    let error = store
        .apply(
            0,
            add("bad", ConstraintKind::WeightedPath {
                chain: vec![NodeId::from("body"), NodeId::from("arm")],
                path: bad,
                spacing: 1.0,
                start: 0.0,
                mode: Default::default(),
            }),
        )
        .expect_err("unnormalized weights are rejected");

    assert_eq!(error.code, ErrorCode::InvalidDocument);
    assert!(error.message.contains("sum to 1"), "unexpected message: {}", error.message);
    assert_eq!(store.revision(), 0);
}
