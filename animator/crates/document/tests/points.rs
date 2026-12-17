//! Contact and support point mutations through the shared document API:
//! canonical ordering, replacement, removal, node-existence errors and the
//! untouched document bytes of rigs that never author a point.
use avengine_animator_document::{
    Command, DocumentStore, ErrorCode, PointEditError, contact_points_of_node, find_contact_point,
    remove_contact_point, set_contact_point,
};
use avengine_animator_schema::{
    AnimDocument, ContactPoint, ContactPointId, ContactPointKind, NodeId, Vec2,
};

const ORBIT_JSON: &str = include_str!("../../../editor/demo/orbit.json");

fn orbit_document() -> AnimDocument {
    AnimDocument::from_json(ORBIT_JSON).expect("orbit fixture is valid")
}

fn point(id: &str, node: &str, kind: ContactPointKind, x: f64, y: f64) -> ContactPoint {
    ContactPoint::new(id, node, kind, Vec2::new(x, y))
}

fn ids(document: &AnimDocument) -> Vec<String> {
    document
        .contact_points
        .iter()
        .map(|entry| entry.id.as_str().to_owned())
        .collect()
}

#[test]
fn set_contact_point_keeps_canonical_id_order() {
    let mut document = orbit_document();
    let version = document.schema_version;
    assert!(
        set_contact_point(
            &mut document,
            point("toe.R", "shin.R", ContactPointKind::Contact, 0.0, -0.5)
        )
        .expect("point is accepted")
    );
    assert!(
        set_contact_point(
            &mut document,
            point("heel.R", "shin.R", ContactPointKind::Support, 0.0, -0.1)
        )
        .expect("point is accepted")
    );
    assert!(
        set_contact_point(
            &mut document,
            point("palm.L", "forearm.L", ContactPointKind::Support, 0.4, 0.0)
        )
        .expect("point is accepted")
    );
    assert_eq!(ids(&document), vec!["heel.R", "palm.L", "toe.R"]);
    assert_eq!(document.schema_version, version);
    document.validate().expect("edited document validates");

    let on_foot = contact_points_of_node(&document, &NodeId::new("shin.R"));
    assert_eq!(on_foot.len(), 2);
    assert!(
        on_foot
            .iter()
            .all(|entry| entry.node == NodeId::new("shin.R"))
    );
}

#[test]
fn set_contact_point_replaces_in_place_and_removal_reports_presence() {
    let mut document = orbit_document();
    set_contact_point(
        &mut document,
        point("toe.R", "shin.R", ContactPointKind::Contact, 0.0, -0.5),
    )
    .expect("first insert");
    assert!(
        !set_contact_point(
            &mut document,
            point("toe.R", "shin.R", ContactPointKind::Support, 0.1, -0.6),
        )
        .expect("replacement")
    );
    let stored =
        find_contact_point(&document, &ContactPointId::new("toe.R")).expect("point present");
    assert_eq!(stored.kind, ContactPointKind::Support);
    assert_eq!(stored.local, Vec2::new(0.1, -0.6));

    assert!(remove_contact_point(
        &mut document,
        &ContactPointId::new("toe.R")
    ));
    assert!(!remove_contact_point(
        &mut document,
        &ContactPointId::new("toe.R")
    ));
    assert!(document.contact_points.is_empty());
}

#[test]
fn set_contact_point_rejects_dangling_and_malformed_edits() {
    let mut document = orbit_document();
    assert_eq!(
        set_contact_point(
            &mut document,
            point("ghost", "missing_node", ContactPointKind::Contact, 0.0, 0.0),
        ),
        Err(PointEditError::UnknownNode(NodeId::new("missing_node")))
    );
    assert_eq!(
        set_contact_point(
            &mut document,
            point("9bad", "shin.R", ContactPointKind::Contact, 0.0, 0.0),
        ),
        Err(PointEditError::InvalidId("9bad".to_owned()))
    );
    assert_eq!(
        set_contact_point(
            &mut document,
            point(
                "toe.R",
                "shin.R",
                ContactPointKind::Contact,
                f64::INFINITY,
                0.0
            ),
        ),
        Err(PointEditError::NonFiniteLocal(ContactPointId::new("toe.R")))
    );
    assert!(document.contact_points.is_empty());
}

fn contact_command(
    id: &str,
    name: &str,
    node: &str,
    kind: ContactPointKind,
    x: f64,
    y: f64,
) -> Command {
    Command::SetContactPoint {
        id: ContactPointId::new(id),
        name: name.to_owned(),
        node: NodeId::new(node),
        kind,
        local: Vec2::new(x, y),
    }
}

#[test]
fn point_commands_are_revisioned_undoable_and_atomic() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    let version = store.document().schema_version;
    let revision = store
        .apply(
            0,
            contact_command(
                "toe.R",
                "Toe",
                "shin.R",
                ContactPointKind::Contact,
                0.0,
                -0.5,
            ),
        )
        .expect("point is created");
    assert_eq!(revision, 1);
    let revision = store
        .apply(
            1,
            contact_command("heel.R", "", "shin.R", ContactPointKind::Support, 0.0, -0.1),
        )
        .expect("second point is created");
    assert_eq!(revision, 2);
    assert_eq!(ids(store.document()), vec!["heel.R", "toe.R"]);
    assert_eq!(store.document().schema_version, version);

    // Replacing by id keeps one entry and updates the fields in place.
    let revision = store
        .apply(
            2,
            contact_command(
                "toe.R",
                "Toe tip",
                "shin.R",
                ContactPointKind::Support,
                0.1,
                -0.6,
            ),
        )
        .expect("point is replaced");
    assert_eq!(revision, 3);
    assert_eq!(ids(store.document()), vec!["heel.R", "toe.R"]);
    let toe =
        find_contact_point(store.document(), &ContactPointId::new("toe.R")).expect("point present");
    assert_eq!(toe.name, "Toe tip");
    assert_eq!(toe.kind, ContactPointKind::Support);

    // A batch that fails on its last command leaves document, revision and
    // the staged redo stack untouched.
    let undone = store.undo(3).expect("undo replacement");
    assert_eq!(undone, 4);
    let staged_redo = store.redo(4).expect("stage redo");
    assert_eq!(staged_redo, 5);
    let undone_again = store.undo(5).expect("undo again");
    assert_eq!(undone_again, 6);
    let error = store
        .apply(
            6,
            Command::Batch {
                commands: vec![
                    contact_command(
                        "palm.L",
                        "",
                        "forearm.L",
                        ContactPointKind::Support,
                        0.4,
                        0.0,
                    ),
                    Command::RemoveContactPoint {
                        id: ContactPointId::new("missing"),
                    },
                ],
            },
        )
        .expect_err("unknown point fails the batch");
    assert_eq!(error.code, ErrorCode::UnknownId);
    assert_eq!(store.revision(), 6);
    assert_eq!(ids(store.document()), vec!["heel.R", "toe.R"]);
    assert_eq!(store.redo(6).expect("staged redo survives"), 7);

    // Stale revision and invalid edits are refused without a new revision.
    let stale = store
        .apply(
            1,
            Command::RemoveContactPoint {
                id: ContactPointId::new("heel.R"),
            },
        )
        .expect_err("stale base is refused");
    assert_eq!(stale.code, ErrorCode::StaleRevision);
    let unknown_node = store
        .apply(
            7,
            contact_command(
                "ghost",
                "",
                "missing_node",
                ContactPointKind::Contact,
                0.0,
                0.0,
            ),
        )
        .expect_err("dangling point is refused");
    assert_eq!(unknown_node.code, ErrorCode::UnknownId);
    assert_eq!(store.revision(), 7);
    let removed = store
        .apply(
            7,
            Command::RemoveContactPoint {
                id: ContactPointId::new("heel.R"),
            },
        )
        .expect("point is removed");
    assert_eq!(removed, 8);
    assert_eq!(ids(store.document()), vec!["toe.R"]);
    let missing = store
        .apply(
            8,
            Command::RemoveContactPoint {
                id: ContactPointId::new("heel.R"),
            },
        )
        .expect_err("second removal is unknown");
    assert_eq!(missing.code, ErrorCode::UnknownId);
}

#[test]
fn point_command_json_round_trips_and_rejects_malformed_fields() {
    let command: Command = serde_json::from_str(
        r#"{"type":"set_contact_point","id":"toe.R","node":"shin.R","kind":"contact","local":{"x":0.0,"y":-0.5}}"#,
    )
    .expect("command parses");
    assert!(matches!(
        command,
        Command::SetContactPoint { ref name, .. } if name.is_empty()
    ));
    let remove: Command = serde_json::from_str(r#"{"type":"remove_contact_point","id":"toe.R"}"#)
        .expect("remove parses");
    assert!(matches!(remove, Command::RemoveContactPoint { .. }));
    assert!(serde_json::from_str::<Command>(
        r#"{"type":"set_contact_point","id":"toe.R","node":"shin.R","kind":"pin","local":{"x":0.0,"y":0.0}}"#
    )
    .is_err());
    assert!(serde_json::from_str::<Command>(
        r#"{"type":"set_contact_point","id":"toe.R","node":"shin.R","kind":"contact","local":{"x":1.0}}"#
    )
    .is_err());
}

#[test]
fn point_edits_round_trip_through_json() {
    let mut document = orbit_document();
    set_contact_point(
        &mut document,
        point("palm.L", "forearm.L", ContactPointKind::Support, 0.4, 0.0),
    )
    .expect("point is accepted");
    let json = document.to_json().expect("json");
    let reparsed = AnimDocument::from_json(&json).expect("json round trip");
    assert_eq!(reparsed, document);
    assert_eq!(ids(&reparsed), vec!["palm.L"]);
}
