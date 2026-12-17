//! Validation and wire compatibility for the schema v3 `parameter_driver`
//! constraint.
//!
//! Sampling is covered by the runtime suite; these tests own the version gate,
//! reference checks, the self-dependency rule, the single-writer rule and the
//! indirect-cycle rejection that keep the runtime evaluation total.

use avengine_animator_schema::{
    AnimDocument, Constraint, ConstraintId, ConstraintKind, NodeId, ParameterChannel,
    ValidationError,
};

/// Minimal v3 skeleton with three sibling nodes, ready for driver entries.
const V3_RON: &str = r#"(
    schema_version: 3,
    name: "parameter drivers",
    units: (pixels_per_unit: 1.0),
    skeleton: (
        nodes: [
            (
                id: "a",
                name: "A",
                parent: None,
                rest: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                local: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                length: None,
            ),
            (
                id: "b",
                name: "B",
                parent: Some("a"),
                rest: (translation: (x: 1.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                local: (translation: (x: 1.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                length: None,
            ),
            (
                id: "c",
                name: "C",
                parent: Some("b"),
                rest: (translation: (x: 1.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                local: (translation: (x: 1.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                length: None,
            ),
        ],
    ),
    slots: [],
    skins: [(id: "default", name: "Default", slots: [])],
    default_skin: "default",
    layers: [],
    masks: [],
    poses: [],
    clips: [],
    constraints: [],
)"#;

fn base() -> AnimDocument {
    AnimDocument::from_ron(V3_RON).expect("v3 driver fixture is valid")
}

fn driver(
    id: &str,
    driver: &str,
    driver_channel: ParameterChannel,
    target: &str,
    target_channel: ParameterChannel,
) -> Constraint {
    Constraint {
        id: ConstraintId::from(id),
        name: id.to_owned(),
        enabled: true,
        blend: 1.0,
        kind: ConstraintKind::ParameterDriver {
            driver: NodeId::from(driver),
            driver_channel,
            driver_from: 0.0,
            driver_to: 1.0,
            target: NodeId::from(target),
            target_channel,
            target_from: 0.0,
            target_to: 2.0,
        },
    }
}

fn invalid_value(error: &ValidationError) -> (&str, &str) {
    match error {
        ValidationError::InvalidValue { path, message } => (path, message),
        other => panic!("expected invalid_value, got {other:?}"),
    }
}

#[test]
fn a_driver_definition_round_trips_through_ron_and_json() {
    let mut document = base();
    document.constraints.push(driver(
        "turn",
        "a",
        ParameterChannel::Rotation,
        "b",
        ParameterChannel::TranslationX,
    ));
    document.validate().expect("driver document validates");

    let ron = document.to_ron().expect("serializes as RON");
    assert!(
        ron.contains("parameter_driver") && ron.contains("driver_channel: rotation"),
        "unexpected RON encoding: {ron}"
    );
    let reparsed = AnimDocument::from_ron(&ron).expect("RON round-trips");
    assert_eq!(reparsed, document);

    let json = document.to_json().expect("serializes as JSON");
    assert!(
        json.contains("\"kind\": \"parameter_driver\""),
        "unexpected JSON encoding: {json}"
    );
    let reparsed = AnimDocument::from_json(&json).expect("JSON round-trips");
    assert_eq!(reparsed, document);
}

#[test]
fn a_v2_document_cannot_carry_a_parameter_driver() {
    let mut document = base();
    document.schema_version = 2;
    document.constraints.push(driver(
        "turn",
        "a",
        ParameterChannel::Rotation,
        "b",
        ParameterChannel::TranslationX,
    ));
    match document.validate() {
        Err(ValidationError::VersionRestricted {
            path,
            feature,
            minimum_version,
            found_version,
        }) => {
            assert_eq!(path, "constraints[0].kind");
            assert_eq!(feature, "parameter_driver constraint");
            assert_eq!(minimum_version, 3);
            assert_eq!(found_version, 2);
        }
        other => panic!("expected version_restricted, got {other:?}"),
    }
}

#[test]
fn an_unknown_driver_or_target_node_is_rejected() {
    let mut document = base();
    document.constraints.push(driver(
        "turn",
        "missing",
        ParameterChannel::Rotation,
        "b",
        ParameterChannel::TranslationX,
    ));
    assert!(matches!(
        document.validate(),
        Err(ValidationError::UnknownReference {
            kind: "node",
            ref from,
            ..
        }) if from == "constraints[0].kind.driver"
    ));

    let mut document = base();
    document.constraints.push(driver(
        "turn",
        "a",
        ParameterChannel::Rotation,
        "missing",
        ParameterChannel::TranslationX,
    ));
    assert!(matches!(
        document.validate(),
        Err(ValidationError::UnknownReference {
            kind: "node",
            ref from,
            ..
        }) if from == "constraints[0].kind.target"
    ));
}

#[test]
fn a_parameter_cannot_drive_itself() {
    let mut document = base();
    document.constraints.push(driver(
        "turn",
        "a",
        ParameterChannel::Rotation,
        "a",
        ParameterChannel::Rotation,
    ));
    let error = document
        .validate()
        .expect_err("self dependency is rejected");
    let (path, message) = invalid_value(&error);
    assert_eq!(path, "constraints[0].kind.target_channel");
    assert!(
        message.contains("cannot drive itself") && message.contains("a.rotation"),
        "unexpected message: {message}"
    );
}

#[test]
fn an_indirect_cycle_names_every_parameter_in_the_loop() {
    let mut document = base();
    document.constraints.push(driver(
        "ab",
        "a",
        ParameterChannel::Rotation,
        "b",
        ParameterChannel::TranslationX,
    ));
    document.constraints.push(driver(
        "bc",
        "b",
        ParameterChannel::TranslationX,
        "c",
        ParameterChannel::Rotation,
    ));
    document.constraints.push(driver(
        "ca",
        "c",
        ParameterChannel::Rotation,
        "a",
        ParameterChannel::Rotation,
    ));
    let error = document.validate().expect_err("a cycle is rejected");
    let (path, message) = invalid_value(&error);
    assert_eq!(path, "constraints[0].kind.driver");
    assert!(
        message.contains("form a cycle"),
        "unexpected message: {message}"
    );
    for parameter in ["a.rotation", "b.translation_x", "c.rotation"] {
        assert!(
            message.contains(parameter),
            "cycle message must name {parameter}: {message}"
        );
    }
    assert!(
        message.contains("break the loop"),
        "cycle message must stay actionable: {message}"
    );
}

#[test]
fn a_second_writer_for_one_parameter_is_rejected() {
    let mut document = base();
    document.constraints.push(driver(
        "first",
        "a",
        ParameterChannel::Rotation,
        "b",
        ParameterChannel::TranslationX,
    ));
    document.constraints.push(driver(
        "second",
        "c",
        ParameterChannel::Rotation,
        "b",
        ParameterChannel::TranslationX,
    ));
    let error = document.validate().expect_err("two writers are rejected");
    let (path, message) = invalid_value(&error);
    assert_eq!(path, "constraints[1].kind.target_channel");
    assert!(
        message.contains("b.translation_x") && message.contains("constraints[0]"),
        "unexpected message: {message}"
    );
}

#[test]
fn a_driver_range_with_no_span_is_rejected() {
    let mut document = base();
    document.constraints.push(driver(
        "turn",
        "a",
        ParameterChannel::Rotation,
        "b",
        ParameterChannel::TranslationX,
    ));
    if let ConstraintKind::ParameterDriver { driver_to, .. } = &mut document.constraints[0].kind {
        *driver_to = 0.0;
    }
    let error = document.validate().expect_err("empty range is rejected");
    let (path, message) = invalid_value(&error);
    assert_eq!(path, "constraints[0].kind.driver_to");
    assert!(
        message.contains("must differ"),
        "unexpected message: {message}"
    );
}

#[test]
fn a_non_finite_bound_is_rejected() {
    let mut document = base();
    document.constraints.push(driver(
        "turn",
        "a",
        ParameterChannel::Rotation,
        "b",
        ParameterChannel::TranslationX,
    ));
    if let ConstraintKind::ParameterDriver { target_to, .. } = &mut document.constraints[0].kind {
        *target_to = f64::INFINITY;
    }
    assert!(matches!(
        document.validate(),
        Err(ValidationError::InvalidNumber { ref path }) if path == "constraints[0].kind.target_to"
    ));
}

#[test]
fn one_node_may_drive_a_different_channel_of_itself() {
    let mut document = base();
    document.constraints.push(driver(
        "squash",
        "a",
        ParameterChannel::ScaleX,
        "a",
        ParameterChannel::Rotation,
    ));
    document
        .validate()
        .expect("a node driving another of its own channels is not self-dependency");
}
