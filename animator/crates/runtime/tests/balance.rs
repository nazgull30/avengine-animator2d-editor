//! Deterministic projected center-of-mass versus support-region checks.
//!
//! The fixture keeps segment masses and support points independent so each case
//! exercises the shared world evaluation: inside, boundary, outside, transformed
//! and clip poses, a single support point, collinear supports and missing data.

use avengine_animator_runtime::{
    BalanceError, BalanceRelation, CenterOfMassError, ContactPointError, evaluate_balance,
    evaluate_balance_at, rest_skeleton, sample_skeleton,
};
use avengine_animator_schema::{
    AnimDocument, ContactPoint, ContactPointId, ContactPointKind, NodeId, SegmentMass, Transform2d,
    Vec2,
};

const RON: &str = r#"(
    schema_version: 1,
    name: "balance",
    units: (pixels_per_unit: 100.0),
    skeleton: (
        nodes: [
            (
                id: "root",
                name: "Root",
                parent: None,
                rest: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                local: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                length: Some(2.0),
            ),
            (
                id: "child",
                name: "Child",
                parent: Some("root"),
                rest: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                local: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                length: Some(2.0),
            ),
            (
                id: "props",
                name: "Props",
                parent: Some("root"),
                rest: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                local: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                length: None,
            ),
        ],
    ),
    slots: [],
    skins: [ (id: "default", name: "Default", slots: []) ],
    default_skin: "default",
    layers: [],
    masks: [],
    clips: [
        (
            id: "slide",
            name: "Slide",
            duration_s: 1.0,
            looping: false,
            transform_tracks: [
                (
                    node: "child",
                    translation: [
                        (time_s: 0.0, value: (x: 0.0, y: 0.0), interpolation: (mode: "linear")),
                        (time_s: 1.0, value: (x: 4.0, y: 0.0), interpolation: (mode: "linear")),
                    ],
                    rotation: [],
                    scale: [],
                ),
            ],
        ),
    ],
)"#;

fn base() -> AnimDocument {
    AnimDocument::from_ron(RON).expect("rig parses and validates")
}

fn with_child_mass() -> AnimDocument {
    let mut document = base();
    document.segment_masses = vec![SegmentMass::new(NodeId::from("child"), 2.0)];
    document
}

fn add_point(
    document: &mut AnimDocument,
    id: &str,
    node: &str,
    kind: ContactPointKind,
    x: f64,
    y: f64,
) {
    document
        .contact_points
        .push(ContactPoint::new(id, node, kind, Vec2::new(x, y)));
}

fn add_support(document: &mut AnimDocument, id: &str, x: f64, y: f64) {
    add_point(document, id, "root", ContactPointKind::Support, x, y);
}

fn add_square(document: &mut AnimDocument, min_x: f64, max_x: f64, min_y: f64, max_y: f64) {
    add_support(document, "bottom_left", min_x, min_y);
    add_support(document, "bottom_right", max_x, min_y);
    add_support(document, "top_right", max_x, max_y);
    add_support(document, "top_left", min_x, max_y);
}

fn approx(actual: f64, expected: f64) {
    assert!(
        (actual - expected).abs() <= 1e-9,
        "expected {expected}, got {actual}"
    );
}

fn approx_point(actual: Vec2, expected: Vec2) {
    assert!(
        (actual.x - expected.x).abs() <= 1e-9 && (actual.y - expected.y).abs() <= 1e-9,
        "expected {expected:?}, got {actual:?}"
    );
}

#[test]
fn inside_comparison_uses_center_of_mass_and_ignores_contact_points() {
    let mut document = with_child_mass();
    // Child origin stays at (0, 0) with length 2 along +X, so its COM is (1, 0).
    add_square(&mut document, -1.0, 3.0, -1.0, 1.0);
    add_point(
        &mut document,
        "touch",
        "root",
        ContactPointKind::Contact,
        100.0,
        100.0,
    );
    document.validate().expect("fixture validates");

    let nodes = sample_skeleton(&document, None, 0.0).expect("skeleton samples");
    let report = evaluate_balance(&document, &nodes).expect("balance evaluates");
    approx_point(report.center_of_mass.center, Vec2::new(1.0, 0.0));
    assert_eq!(report.support_points.len(), 4);
    assert!(report.support_points.iter().all(|point| point.is_support()));
    assert_eq!(report.support_region.len(), 4);
    assert_eq!(report.relation, BalanceRelation::Inside);
    approx(report.signed_distance, 1.0);

    let repeated = evaluate_balance(&document, &nodes).expect("repeat succeeds");
    assert_eq!(report, repeated);
}

#[test]
fn boundary_center_is_reported_separately_from_inside() {
    let mut document = with_child_mass();
    // COM is (1, 0), exactly on the right edge x = 1.
    add_square(&mut document, -1.0, 1.0, -1.0, 1.0);
    document.validate().expect("fixture validates");

    let nodes = rest_skeleton(&document);
    let report = evaluate_balance(&document, &nodes).expect("balance evaluates");
    approx_point(report.center_of_mass.center, Vec2::new(1.0, 0.0));
    assert_eq!(report.relation, BalanceRelation::Boundary);
    approx(report.signed_distance, 0.0);
}

#[test]
fn outside_center_reports_negative_distance() {
    let mut document = with_child_mass();
    add_square(&mut document, -0.5, 0.5, -1.0, 1.0);
    document.validate().expect("fixture validates");

    let nodes = rest_skeleton(&document);
    let report = evaluate_balance(&document, &nodes).expect("balance evaluates");
    assert_eq!(report.relation, BalanceRelation::Outside);
    approx(report.signed_distance, -0.5);
}

#[test]
fn transformed_pose_moves_mass_and_support_through_the_same_world_evaluation() {
    let mut document = with_child_mass();
    add_square(&mut document, -1.0, 3.0, -1.0, 1.0);
    let root = document
        .skeleton
        .nodes
        .iter_mut()
        .find(|node| node.id.as_str() == "root")
        .expect("root exists");
    root.local = Transform2d {
        translation: Vec2::new(5.0, 2.0),
        rotation_rad: std::f64::consts::FRAC_PI_2,
        scale: Vec2::new(2.0, 3.0),
        shear: Vec2::ZERO,
    };
    document.validate().expect("posed fixture validates");

    let nodes = sample_skeleton(&document, None, 0.0).expect("skeleton samples");
    let report = evaluate_balance(&document, &nodes).expect("balance evaluates");
    // Local child midpoint (1, 0) scales to (2, 0), rotates to (0, 2), then
    // translates to (5, 4).
    approx_point(report.center_of_mass.center, Vec2::new(5.0, 4.0));
    assert!(
        report
            .support_points
            .iter()
            .any(|point| (point.world.x - 2.0).abs() <= 1e-9 && (point.world.y - 8.0).abs() <= 1e-9),
        "local (3, 1) maps to world (2, 8)"
    );
    assert_eq!(report.relation, BalanceRelation::Inside);
}

#[test]
fn clip_pose_shows_inside_boundary_and_outside_deterministically() {
    let mut document = with_child_mass();
    add_square(&mut document, -1.0, 3.0, -1.0, 1.0);
    document.validate().expect("fixture validates");
    let clip = avengine_animator_schema::ClipId::new("slide");

    let start = evaluate_balance_at(&document, Some(&clip), 0.0).expect("start evaluates");
    approx_point(start.center_of_mass.center, Vec2::new(1.0, 0.0));
    assert_eq!(start.relation, BalanceRelation::Inside);

    let middle = evaluate_balance_at(&document, Some(&clip), 0.5).expect("middle evaluates");
    approx_point(middle.center_of_mass.center, Vec2::new(3.0, 0.0));
    assert_eq!(middle.relation, BalanceRelation::Boundary);
    approx(middle.signed_distance, 0.0);

    let end = evaluate_balance_at(&document, Some(&clip), 1.0).expect("end evaluates");
    approx_point(end.center_of_mass.center, Vec2::new(5.0, 0.0));
    assert_eq!(end.relation, BalanceRelation::Outside);
    approx(end.signed_distance, -2.0);

    let repeated = evaluate_balance_at(&document, Some(&clip), 1.0).expect("repeat succeeds");
    assert_eq!(end, repeated);
}

#[test]
fn single_and_collinear_supports_are_boundary_only_on_the_region() {
    let mut document = with_child_mass();
    add_support(&mut document, "only", 1.0, 0.0);
    document.validate().expect("fixture validates");
    let nodes = rest_skeleton(&document);
    let on_point = evaluate_balance(&document, &nodes).expect("balance evaluates");
    assert_eq!(on_point.support_region, vec![Vec2::new(1.0, 0.0)]);
    assert_eq!(on_point.relation, BalanceRelation::Boundary);
    approx(on_point.signed_distance, 0.0);

    let mut away_document = with_child_mass();
    add_support(&mut away_document, "only", 0.0, 0.0);
    away_document.validate().expect("fixture validates");
    let away = evaluate_balance(&away_document, &rest_skeleton(&away_document))
        .expect("balance evaluates");
    assert_eq!(away.relation, BalanceRelation::Outside);
    approx(away.signed_distance, -1.0);

    let mut segment_document = with_child_mass();
    add_support(&mut segment_document, "left", 0.0, 0.0);
    add_support(&mut segment_document, "right", 2.0, 0.0);
    segment_document.validate().expect("fixture validates");
    let on_segment = evaluate_balance(&segment_document, &rest_skeleton(&segment_document))
        .expect("balance evaluates");
    assert_eq!(on_segment.support_region.len(), 2);
    assert_eq!(on_segment.relation, BalanceRelation::Boundary);

    let mut off_document = with_child_mass();
    add_support(&mut off_document, "left", 0.0, 2.0);
    add_support(&mut off_document, "right", 2.0, 2.0);
    off_document.validate().expect("fixture validates");
    let off =
        evaluate_balance(&off_document, &rest_skeleton(&off_document)).expect("balance evaluates");
    assert_eq!(off.relation, BalanceRelation::Outside);
    approx(off.signed_distance, -2.0);
}

fn with_projected_mass(center: Vec2) -> AnimDocument {
    let mut document = base();
    document.segment_masses = vec![SegmentMass::new(NodeId::from("props"), 1.0)];
    let props = document
        .skeleton
        .nodes
        .iter_mut()
        .find(|node| node.id.as_str() == "props")
        .expect("props exists");
    props.local.translation = center;
    document
        .contact_points
        .push(ContactPoint::new(
            "left_foot",
            "root",
            ContactPointKind::Support,
            Vec2::new(-1.0, 0.0),
        ));
    document
        .contact_points
        .push(ContactPoint::new(
            "right_foot",
            "root",
            ContactPointKind::Support,
            Vec2::new(1.0, 0.0),
        ));
    document.validate().expect("fixture validates");
    document
}

#[test]
fn projected_center_of_mass_compares_horizontally_under_vertical_gravity() {
    let cases = [
        (Vec2::new(0.0, 3.0), BalanceRelation::Inside, 1.0),
        (Vec2::new(2.0, 3.0), BalanceRelation::Outside, -1.0),
        (Vec2::new(1.0, 3.0), BalanceRelation::Boundary, 0.0),
        (Vec2::new(-2.0, 3.0), BalanceRelation::Outside, -1.0),
        (Vec2::new(0.0, -1.0), BalanceRelation::Outside, -1.0),
    ];
    for (center, relation, signed_distance) in cases {
        let document = with_projected_mass(center);
        let nodes = sample_skeleton(&document, None, 0.0).expect("skeleton samples");
        let report = evaluate_balance(&document, &nodes).expect("balance evaluates");
        approx_point(report.center_of_mass.center, center);
        assert_eq!(report.support_region.len(), 2);
        assert_eq!(report.relation, relation, "center {center:?}");
        approx(report.signed_distance, signed_distance);
    }
}

#[test]
fn missing_and_invalid_inputs_are_reported() {
    let mut no_mass = base();
    add_support(&mut no_mass, "only", 1.0, 0.0);
    no_mass.validate().expect("fixture validates");
    assert_eq!(
        evaluate_balance(&no_mass, &rest_skeleton(&no_mass)),
        Err(BalanceError::CenterOfMass(
            CenterOfMassError::NoSegmentMasses
        ))
    );

    let mut no_support = with_child_mass();
    add_point(
        &mut no_support,
        "touch",
        "root",
        ContactPointKind::Contact,
        1.0,
        0.0,
    );
    no_support.validate().expect("fixture validates");
    assert_eq!(
        evaluate_balance(&no_support, &rest_skeleton(&no_support)),
        Err(BalanceError::NoSupportPoints)
    );

    let mut missing_mass_node = with_child_mass();
    add_support(&mut missing_mass_node, "only", 1.0, 0.0);
    let nodes_without_child: Vec<_> = rest_skeleton(&missing_mass_node)
        .into_iter()
        .filter(|node| node.id.as_str() != "child")
        .collect();
    assert_eq!(
        evaluate_balance(&missing_mass_node, &nodes_without_child),
        Err(BalanceError::CenterOfMass(CenterOfMassError::MissingNode {
            node: NodeId::from("child")
        }))
    );

    let mut unknown_support_node = with_child_mass();
    add_point(
        &mut unknown_support_node,
        "ghost_support",
        "ghost",
        ContactPointKind::Support,
        0.0,
        0.0,
    );
    assert_eq!(
        evaluate_balance(&unknown_support_node, &rest_skeleton(&unknown_support_node)),
        Err(BalanceError::ContactPoint(ContactPointError::UnknownNode {
            point: ContactPointId::from("ghost_support"),
            node: NodeId::from("ghost")
        }))
    );

    let mut non_finite_support = with_child_mass();
    add_point(
        &mut non_finite_support,
        "bad_support",
        "props",
        ContactPointKind::Support,
        0.0,
        0.0,
    );
    non_finite_support.validate().expect("fixture validates");
    let mut nodes = rest_skeleton(&non_finite_support);
    nodes
        .iter_mut()
        .find(|node| node.id.as_str() == "props")
        .expect("props sampled")
        .world
        .tx = f64::NAN;
    assert_eq!(
        evaluate_balance(&non_finite_support, &nodes),
        Err(BalanceError::NonFiniteSupportPoint {
            point: ContactPointId::from("bad_support")
        })
    );

    let missing_clip = avengine_animator_schema::ClipId::from("missing");
    assert!(matches!(
        evaluate_balance_at(&with_child_mass(), Some(&missing_clip), 0.0),
        Err(BalanceError::Sample(_))
    ));
}
