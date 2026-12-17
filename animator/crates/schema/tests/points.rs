//! Contact and support points in the schema: authored local offsets, stable
//! node references, canonical bytes for legacy documents and validation of
//! dangling or malformed entries.
use avengine_animator_schema::{
    AnimDocument, ContactPoint, ContactPointId, ContactPointKind, ObjectAnnotation, ObjectKind,
    ObjectRef, ValidationError, Vec2,
};

const FIXTURE_JSON: &str = include_str!("fixtures/rig_v1.json");

fn fixture() -> AnimDocument {
    AnimDocument::from_json(FIXTURE_JSON).expect("fixture parses and validates")
}

fn point(id: &str, node: &str, kind: ContactPointKind, x: f64, y: f64) -> ContactPoint {
    ContactPoint::new(id, node, kind, Vec2::new(x, y))
}

#[test]
fn documents_without_points_keep_their_exact_bytes() {
    let document = fixture();
    let json = document.to_json().expect("json");
    let ron = document.to_ron().expect("ron");
    assert!(!json.contains("contact_points"), "{json}");
    assert!(!ron.contains("contact_points"), "{ron}");
    assert!(document.contact_points.is_empty());

    let reparsed = AnimDocument::from_json(&json).expect("json round trip");
    assert_eq!(reparsed, document);
}

#[test]
fn contact_and_support_points_round_trip_through_both_encodings() {
    let mut document = fixture();
    document.contact_points = vec![
        point("hand_support", "arm", ContactPointKind::Support, 0.9, 0.0),
        point(
            "knee_contact",
            "body",
            ContactPointKind::Contact,
            -0.2,
            -0.7,
        ),
    ];
    document
        .validate()
        .expect("points on existing nodes validate");

    let ron = document.to_ron().expect("ron");
    let json = document.to_json().expect("json");
    assert!(ron.contains("contact_points"), "{ron}");
    assert!(json.contains("contact_points"), "{json}");
    assert_eq!(
        AnimDocument::from_ron(&ron).expect("ron round trip"),
        document
    );
    assert_eq!(
        AnimDocument::from_json(&json).expect("json round trip"),
        document
    );

    let parsed = AnimDocument::from_json(&json).expect("json parses");
    let support = parsed
        .contact_points
        .iter()
        .find(|entry| entry.id.as_str() == "hand_support")
        .expect("support point present");
    assert_eq!(support.node.as_str(), "arm");
    assert_eq!(support.kind, ContactPointKind::Support);
    assert!(support.is_support());
    assert_eq!(support.local, Vec2::new(0.9, 0.0));
    assert_eq!(support.name, "");
}

#[test]
fn point_names_are_optional_and_omitted_while_empty() {
    let mut document = fixture();
    let mut named = point("toe", "body", ContactPointKind::Contact, 0.0, -0.75);
    named.name = "Toe tip".to_owned();
    document.contact_points = vec![
        named,
        point("heel", "body", ContactPointKind::Contact, 0.0, -0.1),
    ];
    let json = document.to_json().expect("json");
    let value: serde_json::Value = serde_json::from_str(&json).expect("json parses");
    let points = value["contact_points"]
        .as_array()
        .expect("points serialized");
    assert_eq!(points[0]["name"], "Toe tip");
    assert!(points[1].get("name").is_none(), "{}", points[1]);
}

#[test]
fn unknown_node_reference_is_rejected() {
    let mut document = fixture();
    document.contact_points = vec![point(
        "ghost",
        "missing_node",
        ContactPointKind::Contact,
        0.0,
        0.0,
    )];
    match document.validate() {
        Err(ValidationError::UnknownReference { kind, from, target }) => {
            assert_eq!(kind, "node");
            assert_eq!(from, "contact_points[0].node");
            assert_eq!(target, "missing_node");
        }
        other => panic!("expected unknown reference, got {other:?}"),
    }
}

#[test]
fn duplicate_point_ids_are_rejected() {
    let mut document = fixture();
    document.contact_points = vec![
        point("dup", "body", ContactPointKind::Contact, 0.0, 0.0),
        point("dup", "arm", ContactPointKind::Support, 1.0, 0.0),
    ];
    assert_eq!(
        document.validate(),
        Err(ValidationError::DuplicateId {
            kind: "contact point",
            id: "dup".to_owned(),
        })
    );
}

#[test]
fn malformed_ids_and_non_finite_offsets_are_rejected() {
    let mut document = fixture();
    document.contact_points = vec![point("1bad", "body", ContactPointKind::Contact, 0.0, 0.0)];
    assert_eq!(
        document.validate(),
        Err(ValidationError::InvalidId {
            kind: "contact point",
            id: "1bad".to_owned(),
        })
    );

    document.contact_points = vec![point(
        "ok",
        "body",
        ContactPointKind::Contact,
        f64::NAN,
        0.0,
    )];
    assert_eq!(
        document.validate(),
        Err(ValidationError::InvalidNumber {
            path: "contact_points[0].local".to_owned(),
        })
    );
}

#[test]
fn points_are_annotatable_objects_and_a_dangling_annotation_fails() {
    let mut document = fixture();
    document.contact_points = vec![point(
        "foot_plant",
        "body",
        ContactPointKind::Support,
        0.0,
        -0.75,
    )];
    let target = ObjectRef::Point {
        point: ContactPointId::new("foot_plant"),
    };
    assert_eq!(target.kind(), ObjectKind::Point);
    assert!(target.resolves_in(&document));
    document.annotations = vec![ObjectAnnotation {
        target: target.clone(),
        roles: vec!["planted".to_owned()],
        tags: Vec::new(),
    }];
    document.validate().expect("point annotation validates");

    document.contact_points.clear();
    assert!(!target.resolves_in(&document));
    assert_eq!(
        document.validate(),
        Err(ValidationError::UnknownReference {
            kind: "point",
            from: "annotations[0].target".to_owned(),
            target: "foot_plant".to_owned(),
        })
    );
}

#[test]
fn points_are_version_neutral() {
    let mut document = fixture();
    document.contact_points = vec![point("heel", "body", ContactPointKind::Support, 0.0, -0.75)];
    for version in 1..=4 {
        document.schema_version = version;
        document
            .validate()
            .unwrap_or_else(|error| panic!("version {version} rejected a point: {error:?}"));
    }
}

#[test]
fn point_kind_wire_names_are_stable() {
    assert_eq!(ContactPointKind::Contact.as_str(), "contact");
    assert_eq!(ContactPointKind::Support.as_str(), "support");
    let json = serde_json::to_string(&ContactPointKind::Support).expect("kind serializes");
    assert_eq!(json, "\"support\"");
}
