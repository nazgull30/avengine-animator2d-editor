//! Center-of-mass evaluation for assigned rig segments, including an
//! asymmetric rig checked against a hand calculation.

use avengine_animator_runtime::{evaluate_center_of_mass, rest_skeleton, CenterOfMassError};
use avengine_animator_schema::{AnimDocument, NodeId, SegmentMass, Vec2};

const FIXTURE_JSON: &str = include_str!("../../schema/tests/fixtures/rig_v1.json");

fn fixture() -> AnimDocument {
    AnimDocument::from_json(FIXTURE_JSON).expect("fixture is valid")
}

fn approx(actual: f64, expected: f64) {
    assert!(
        (actual - expected).abs() < 1e-12,
        "expected {expected}, got {actual}"
    );
}

fn assign(document: &mut AnimDocument, assignments: &[(&str, f64)]) {
    document.segment_masses = assignments
        .iter()
        .map(|(node, mass)| SegmentMass::new(NodeId::from(*node), *mass))
        .collect();
    document.validate().expect("assignments validate");
}

// Rest-pose geometry for the four-node fixture rig:
// - root: at (0, 0), no length -> point mass at (0, 0)
// - body: origin (0, 1.5), length 1.5 along local +X -> midpoint (0.75, 1.5)
// - arm: body origin + (0.75, 0.25) = (0.75, 1.75), length 1.2 -> midpoint (1.35, 1.75)
// Masses are deliberately unequal and the arm is offset from the body axis.
// Hand calculation:
//   total = 2 + 3 + 1 = 6
//   x = (2*0 + 3*0.75 + 1*1.35) / 6 = 3.6 / 6 = 0.6
//   y = (2*0 + 3*1.5 + 1*1.75) / 6 = 6.25 / 6 = 25/24
#[test]
fn matches_manual_asymmetric_rig_center_of_mass() {
    let mut doc = fixture();
    assign(&mut doc, &[("root", 2.0), ("body", 3.0), ("arm", 1.0)]);
    let skeleton = rest_skeleton(&doc);
    let result = evaluate_center_of_mass(&doc, &skeleton).expect("COM evaluates");
    approx(result.total_mass, 6.0);
    approx(result.center.x, 0.6);
    approx(result.center.y, 25.0 / 24.0);
    assert_eq!(result.segments.len(), 3);
    assert_eq!(result.segments[0].node.as_str(), "root");
    assert_eq!(result.segments[0].center, Vec2::new(0.0, 0.0));
    assert_eq!(result.segments[1].node.as_str(), "body");
    assert_eq!(result.segments[1].center, Vec2::new(0.75, 1.5));
    assert_eq!(result.segments[2].node.as_str(), "arm");
    assert_eq!(result.segments[2].center, Vec2::new(1.35, 1.75));
}

#[test]
fn repeated_evaluation_is_bit_identical() {
    let mut doc = fixture();
    assign(&mut doc, &[("body", 2.5), ("arm", 0.75)]);
    let skeleton = rest_skeleton(&doc);
    let first = evaluate_center_of_mass(&doc, &skeleton).unwrap();
    let second = evaluate_center_of_mass(&doc, &skeleton).unwrap();
    assert_eq!(first, second);
}

#[test]
fn missing_assignments_are_reported() {
    let doc = fixture();
    let skeleton = rest_skeleton(&doc);
    assert_eq!(
        evaluate_center_of_mass(&doc, &skeleton),
        Err(CenterOfMassError::NoSegmentMasses)
    );
}

#[test]
fn missing_sampled_node_is_reported() {
    let mut doc = fixture();
    assign(&mut doc, &[("arm", 1.0)]);
    let skeleton: Vec<_> = rest_skeleton(&doc)
        .into_iter()
        .filter(|node| node.id.as_str() != "arm")
        .collect();
    assert_eq!(
        evaluate_center_of_mass(&doc, &skeleton),
        Err(CenterOfMassError::MissingNode {
            node: NodeId::from("arm")
        })
    );
}

#[test]
fn hand_built_invalid_data_is_rejected_deterministically() {
    let skeleton = rest_skeleton(&fixture());

    let mut invalid_mass = fixture();
    invalid_mass.segment_masses = vec![SegmentMass::new(NodeId::from("body"), 0.0)];
    assert_eq!(
        evaluate_center_of_mass(&invalid_mass, &skeleton),
        Err(CenterOfMassError::InvalidMass {
            node: Some(NodeId::from("body")),
            mass: 0.0
        })
    );

    let mut duplicate = fixture();
    duplicate.segment_masses = vec![
        SegmentMass::new(NodeId::from("body"), 1.0),
        SegmentMass::new(NodeId::from("body"), 2.0),
    ];
    assert_eq!(
        evaluate_center_of_mass(&duplicate, &skeleton),
        Err(CenterOfMassError::DuplicateNode {
            node: NodeId::from("body")
        })
    );

    let mut bad_length = fixture();
    assign(&mut bad_length, &[("body", 1.0)]);
    bad_length.skeleton.nodes[1].length = Some(0.0);
    assert_eq!(
        evaluate_center_of_mass(&bad_length, &skeleton),
        Err(CenterOfMassError::InvalidLength {
            node: NodeId::from("body"),
            length: 0.0
        })
    );

    let mut bad_world = skeleton;
    bad_world[1].world.tx = f64::NAN;
    assert_eq!(
        evaluate_center_of_mass(&doc_with_mass(), &bad_world),
        Err(CenterOfMassError::NonFiniteTransform {
            node: NodeId::from("body")
        })
    );
}

fn doc_with_mass() -> AnimDocument {
    let mut doc = fixture();
    assign(&mut doc, &[("body", 1.0)]);
    doc
}
