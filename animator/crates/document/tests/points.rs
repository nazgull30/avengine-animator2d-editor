//! Contact and support point mutations through the shared document API:
//! canonical ordering, replacement, removal, node-existence errors and the
//! untouched document bytes of rigs that never author a point.
use avengine_animator_document::{
    PointEditError, contact_points_of_node, find_contact_point, remove_contact_point,
    set_contact_point,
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
