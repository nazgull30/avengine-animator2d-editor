//! Document commands for the opt-in chain-scale path mode.
//!
//! The mode is a serde-default field on the existing `bone_path` (v2) and
//! `weighted_path` (v6) kinds, so authoring it through the generic constraint
//! commands upgrades no schema version, undoes like any other patch and
//! survives a JSON or RON reopen.

use avengine_animator_document::{Command, DocumentStore};
use avengine_animator_schema::{
    AnimDocument, ConstraintId, ConstraintKind, NodeId, PathMode, PathSegment, PathPointInfluence,
    PathSpec, Vec2, WeightedPathPoint, WeightedPathSegment, WeightedPathSpec,
};

const FIXTURE_V2: &str = include_str!("../../schema/tests/fixtures/rig_v2.ron");

fn store() -> DocumentStore {
    let document = AnimDocument::from_ron(FIXTURE_V2).expect("rig_v2 fixture is valid");
    DocumentStore::new(document).expect("store")
}

fn bone_path_kind(mode: PathMode) -> ConstraintKind {
    ConstraintKind::BonePath {
        chain: vec![NodeId::from("body"), NodeId::from("arm")],
        path: PathSpec::new(
            Vec2::ZERO,
            vec![PathSegment::Line {
                to: Vec2::new(3.0, 0.0),
            }],
            false,
        ),
        spacing: 1.0,
        start: 0.0,
        mode,
    }
}

fn weighted_path_kind(mode: PathMode) -> ConstraintKind {
    let bound = |x: f64, y: f64| {
        WeightedPathPoint::bound(
            Vec2::new(x, y),
            vec![PathPointInfluence::new(NodeId::from("root"), 1.0)],
        )
    };
    ConstraintKind::WeightedPath {
        chain: vec![NodeId::from("body"), NodeId::from("arm")],
        path: WeightedPathSpec::new(
            bound(0.0, 0.0),
            vec![WeightedPathSegment::Line {
                to: bound(3.0, 0.0),
            }],
            false,
        ),
        spacing: 1.0,
        start: 0.0,
        mode,
    }
}

fn mode_of(document: &AnimDocument, id: &str) -> PathMode {
    let constraint = document
        .constraints
        .iter()
        .find(|constraint| constraint.id.as_str() == id)
        .expect("constraint present");
    match constraint.kind {
        ConstraintKind::BonePath { mode, .. } | ConstraintKind::WeightedPath { mode, .. } => mode,
        _ => panic!("expected a path constraint"),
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
fn bone_path_chain_scale_keeps_v2_and_reopens() {
    let mut store = store();
    store
        .apply(0, add("chain_on_path", bone_path_kind(PathMode::ChainScale)))
        .expect("bone_path applies");
    assert_eq!(store.document().schema_version, 2);

    let json = store.document().to_json().expect("json");
    assert!(json.contains("chain_scale"), "{json}");
    let reopened =
        DocumentStore::new(AnimDocument::from_json(&json).expect("json reopens")).expect("store");
    assert_eq!(
        mode_of(reopened.document(), "chain_on_path"),
        PathMode::ChainScale
    );
}

#[test]
fn weighted_path_chain_scale_keeps_v6_undoes_and_reopens() {
    let mut store = store();
    store
        .apply(
            0,
            add("chain_on_weighted_path", weighted_path_kind(PathMode::ChainScale)),
        )
        .expect("weighted_path applies");
    assert_eq!(store.document().schema_version, 6);

    let updated = Command::UpdateConstraint {
        id: ConstraintId::from("chain_on_weighted_path"),
        name: None,
        enabled: None,
        blend: None,
        kind: Some(weighted_path_kind(PathMode::Tangent)),
    };
    store.apply(1, updated).expect("mode patch applies");
    assert_eq!(
        mode_of(store.document(), "chain_on_weighted_path"),
        PathMode::Tangent
    );

    store.undo(2).expect("undo restores chain scale");
    assert_eq!(
        mode_of(store.document(), "chain_on_weighted_path"),
        PathMode::ChainScale
    );

    let ron = store.document().to_ron().expect("ron");
    assert!(ron.contains("chain_scale"), "{ron}");
    let reopened =
        DocumentStore::new(AnimDocument::from_ron(&ron).expect("ron reopens")).expect("store");
    assert_eq!(
        mode_of(reopened.document(), "chain_on_weighted_path"),
        PathMode::ChainScale
    );
}
