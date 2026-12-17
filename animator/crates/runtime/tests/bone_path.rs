//! Focused tests for the `bone_path` constraint.
//!
//! The cases build on the committed `rig_v2` fixture and clear its constraints
//! first, so `body -> arm -> forearm` is the contiguous chain under test.

use avengine_animator_runtime::{sample, Sample, SampleError, SampleRequest};
use avengine_animator_schema::{
    AnimDocument, Constraint, ConstraintId, ConstraintKind, PathSegment, PathSpec, Vec2,
};

const FIXTURE_V2: &str = include_str!("../../schema/tests/fixtures/rig_v2.ron");

fn empty_v2() -> AnimDocument {
    let mut doc = AnimDocument::from_ron(FIXTURE_V2).expect("rig_v2 parses and validates");
    doc.constraints.clear();
    for clip in &mut doc.clips {
        clip.influence_tracks.clear();
    }
    doc.validate().expect("cleared v2 document validates");
    doc
}

fn request() -> SampleRequest {
    request_at(0.0)
}

fn request_at(time_s: f64) -> SampleRequest {
    SampleRequest {
        clip: None,
        pose: None,
        skin: "default".into(),
        time_s,
    }
}

fn push_path(doc: &mut AnimDocument, path: PathSpec, spacing: f64, start: f64) {
    doc.constraints.push(Constraint {
        id: ConstraintId::new("chain_on_path"),
        name: String::new(),
        enabled: true,
        blend: 1.0,
        kind: ConstraintKind::BonePath {
            chain: vec!["body".into(), "arm".into(), "forearm".into()],
            path,
            spacing,
            start,
            mode: Default::default(),
        },
    });
    doc.validate().expect("bone_path document validates");
}

/// Open path: 4 units along `+X`, then 3 units along `+Y`.
fn corner_path() -> PathSpec {
    PathSpec::new(
        Vec2::ZERO,
        vec![
            PathSegment::Line {
                to: Vec2::new(4.0, 0.0),
            },
            PathSegment::Line {
                to: Vec2::new(4.0, 3.0),
            },
        ],
        false,
    )
}

/// Closed square loop of side 4: `(0,0) -> (4,0) -> (4,4) -> (0,4) -> (0,0)`.
fn square_path() -> PathSpec {
    PathSpec::new(
        Vec2::ZERO,
        vec![
            PathSegment::Line {
                to: Vec2::new(4.0, 0.0),
            },
            PathSegment::Line {
                to: Vec2::new(4.0, 4.0),
            },
            PathSegment::Line {
                to: Vec2::new(0.0, 4.0),
            },
        ],
        true,
    )
}

fn world_origin(sample: &Sample, id: &str) -> Vec2 {
    let world = sample
        .nodes
        .iter()
        .find(|node| node.id.as_str() == id)
        .expect("node present")
        .world;
    Vec2::new(world.tx, world.ty)
}

/// Unit direction of one node's world `+X` axis.
fn world_axis(sample: &Sample, id: &str) -> Vec2 {
    let world = sample
        .nodes
        .iter()
        .find(|node| node.id.as_str() == id)
        .expect("node present")
        .world;
    let length = world.m11.hypot(world.m21);
    Vec2::new(world.m11 / length, world.m21 / length)
}

fn approx(left: f64, right: f64) {
    assert!(
        (left - right).abs() <= 1e-9,
        "expected {right} but got {left}"
    );
}

fn approx_point(actual: Vec2, expected: Vec2) {
    approx(actual.x, expected.x);
    approx(actual.y, expected.y);
}

fn approx_direction(actual: Vec2, expected: Vec2) {
    approx(actual.x, expected.x);
    approx(actual.y, expected.y);
}

#[test]
fn open_path_places_each_joint_at_its_spacing() {
    let mut doc = empty_v2();
    push_path(&mut doc, corner_path(), 0.5, 0.25);
    let sample = sample(&doc, &request()).expect("sample");

    approx_point(world_origin(&sample, "body"), Vec2::new(0.25, 0.0));
    approx_point(world_origin(&sample, "arm"), Vec2::new(0.75, 0.0));
    approx_point(world_origin(&sample, "forearm"), Vec2::new(1.25, 0.0));
    for id in ["body", "arm", "forearm"] {
        approx_direction(world_axis(&sample, id), Vec2::new(1.0, 0.0));
    }
}

#[test]
fn path_corner_switches_position_and_tangent() {
    let mut doc = empty_v2();
    // Joint distances are 0, 2 and 4: the third lands exactly on the join at
    // arc length 4, where the outgoing `+Y` leg supplies position and tangent.
    push_path(&mut doc, corner_path(), 2.0, 0.0);
    let sample = sample(&doc, &request()).expect("sample");

    approx_point(world_origin(&sample, "body"), Vec2::ZERO);
    approx_direction(world_axis(&sample, "body"), Vec2::new(1.0, 0.0));
    approx_point(world_origin(&sample, "arm"), Vec2::new(2.0, 0.0));
    approx_direction(world_axis(&sample, "arm"), Vec2::new(1.0, 0.0));
    approx_point(world_origin(&sample, "forearm"), Vec2::new(4.0, 0.0));
    approx_direction(world_axis(&sample, "forearm"), Vec2::new(0.0, 1.0));
}

#[test]
fn open_path_clamps_joints_past_the_end() {
    let mut doc = empty_v2();
    push_path(&mut doc, corner_path(), 0.5, 100.0);
    let clamped = sample(&doc, &request()).expect("sample");

    for id in ["body", "arm", "forearm"] {
        approx_point(world_origin(&clamped, id), Vec2::new(4.0, 3.0));
        approx_direction(world_axis(&clamped, id), Vec2::new(0.0, 1.0));
    }

    // A negative start clamps to the first point instead: -0.5 joins the path
    // at its start and the later joints keep their spacing.
    let mut doc = empty_v2();
    push_path(&mut doc, corner_path(), 1.0, -0.5);
    let sampled = sample(&doc, &request()).expect("sample");
    approx_point(world_origin(&sampled, "body"), Vec2::ZERO);
    approx_point(world_origin(&sampled, "arm"), Vec2::new(0.5, 0.0));
    approx_point(world_origin(&sampled, "forearm"), Vec2::new(1.5, 0.0));
}

#[test]
fn closed_path_wraps_each_joint() {
    let mut doc = empty_v2();
    // Perimeter 16: distances 14.0, 15.5 and 17.0 -> the last wraps to 1.0.
    push_path(&mut doc, square_path(), 1.5, 14.0);
    let sample = sample(&doc, &request()).expect("sample");

    approx_point(world_origin(&sample, "body"), Vec2::new(0.0, 2.0));
    approx_direction(world_axis(&sample, "body"), Vec2::new(0.0, -1.0));
    approx_point(world_origin(&sample, "arm"), Vec2::new(0.0, 0.5));
    approx_direction(world_axis(&sample, "arm"), Vec2::new(0.0, -1.0));
    approx_point(world_origin(&sample, "forearm"), Vec2::new(1.0, 0.0));
    approx_direction(world_axis(&sample, "forearm"), Vec2::new(1.0, 0.0));
}

#[test]
fn closed_path_samples_the_start_at_full_perimeter() {
    let mut doc = empty_v2();
    push_path(&mut doc, square_path(), 4.0, 16.0);
    let sample = sample(&doc, &request()).expect("sample");

    approx_point(world_origin(&sample, "body"), Vec2::ZERO);
    approx_direction(world_axis(&sample, "body"), Vec2::new(1.0, 0.0));
    approx_point(world_origin(&sample, "arm"), Vec2::new(4.0, 0.0));
    approx_direction(world_axis(&sample, "arm"), Vec2::new(0.0, 1.0));
}

#[test]
fn transformed_parent_keeps_path_positions_in_document_space() {
    let mut doc = empty_v2();
    push_path(&mut doc, corner_path(), 1.0, 0.5);
    if let Some(root) = doc
        .skeleton
        .nodes
        .iter_mut()
        .find(|node| node.id.as_str() == "root")
    {
        root.local.translation = Vec2::new(-3.0, 2.0);
        root.local.rotation_rad = 0.75;
        root.local.scale = Vec2::new(2.0, 2.0);
    }
    doc.validate().expect("transformed root validates");
    let sample = sample(&doc, &request()).expect("sample");

    approx_point(world_origin(&sample, "body"), Vec2::new(0.5, 0.0));
    approx_point(world_origin(&sample, "arm"), Vec2::new(1.5, 0.0));
    approx_point(world_origin(&sample, "forearm"), Vec2::new(2.5, 0.0));
    for id in ["body", "arm", "forearm"] {
        approx_direction(world_axis(&sample, id), Vec2::new(1.0, 0.0));
    }
}

#[test]
fn chain_keeps_local_scale_and_bone_length() {
    let mut doc = empty_v2();
    push_path(&mut doc, corner_path(), 1.0, 0.0);
    if let Some(arm) = doc
        .skeleton
        .nodes
        .iter_mut()
        .find(|node| node.id.as_str() == "arm")
    {
        arm.local.scale = Vec2::new(1.5, 2.0);
    }
    doc.validate().expect("scaled chain validates");
    let sample = sample(&doc, &request()).expect("sample");

    let arm = sample
        .nodes
        .iter()
        .find(|node| node.id.as_str() == "arm")
        .expect("arm sampled");
    assert_eq!(arm.local.scale, Vec2::new(1.5, 2.0));
    let length = doc
        .skeleton
        .nodes
        .iter()
        .find(|node| node.id.as_str() == "forearm")
        .and_then(|node| node.length)
        .expect("forearm length");
    approx(length, 0.9);
}

#[test]
fn sampling_is_deterministic() {
    let mut doc = empty_v2();
    push_path(&mut doc, square_path(), 1.25, 3.0);
    let first = sample(&doc, &request_at(0.0)).expect("first sample");
    let second = sample(&doc, &request_at(0.0)).expect("second sample");
    assert_eq!(first.nodes, second.nodes);
}

#[test]
fn influence_blends_from_the_incoming_pose() {
    let mut doc = empty_v2();
    push_path(&mut doc, corner_path(), 1.0, 1.0);
    let full = sample(&doc, &request()).expect("full sample");
    let pre = {
        let mut unconstrained = doc.clone();
        unconstrained.constraints.clear();
        sample(&unconstrained, &request()).expect("pre sample")
    };
    doc.constraints[0].blend = 0.5;
    let half = sample(&doc, &request()).expect("half sample");

    for id in ["body", "arm", "forearm"] {
        let start = world_origin(&pre, id);
        let end = world_origin(&full, id);
        let mixed = world_origin(&half, id);
        approx_point(
            mixed,
            Vec2::new((start.x + end.x) * 0.5, (start.y + end.y) * 0.5),
        );
    }
}

#[test]
fn disabled_constraint_leaves_the_pose_untouched() {
    let mut doc = empty_v2();
    push_path(&mut doc, corner_path(), 1.0, 0.0);
    let pre = {
        let mut unconstrained = doc.clone();
        unconstrained.constraints.clear();
        sample(&unconstrained, &request()).expect("pre sample")
    };
    doc.constraints[0].enabled = false;
    let sample = sample(&doc, &request()).expect("sample");
    assert_eq!(sample.nodes, pre.nodes);
}

#[test]
fn rejects_non_contiguous_chain() {
    let mut doc = empty_v2();
    doc.constraints.push(Constraint {
        id: ConstraintId::new("broken_chain"),
        name: String::new(),
        enabled: true,
        blend: 1.0,
        kind: ConstraintKind::BonePath {
            chain: vec!["body".into(), "forearm".into()],
            path: corner_path(),
            spacing: 1.0,
            start: 0.0,
            mode: Default::default(),
        },
    });
    let error = sample(&doc, &request()).expect_err("non-contiguous chain must fail");
    assert!(
        matches!(error, SampleError::InvalidConstraint { ref reason, .. } if reason.contains("contiguous")),
        "unexpected error {error:?}"
    );
}

#[test]
fn rejects_degenerate_path_at_runtime() {
    let mut doc = empty_v2();
    doc.constraints.push(Constraint {
        id: ConstraintId::new("flat_path"),
        name: String::new(),
        enabled: true,
        blend: 1.0,
        kind: ConstraintKind::BonePath {
            chain: vec!["body".into(), "arm".into()],
            path: PathSpec::new(
                Vec2::new(2.0, 2.0),
                vec![PathSegment::Line {
                    to: Vec2::new(2.0, 2.0),
                }],
                false,
            ),
            spacing: 1.0,
            start: 0.0,
            mode: Default::default(),
        },
    });
    let error = sample(&doc, &request()).expect_err("degenerate path must fail");
    assert!(
        matches!(error, SampleError::InvalidConstraint { ref reason, .. } if reason.contains("path is invalid")),
        "unexpected error {error:?}"
    );
}

#[test]
fn rejects_non_positive_spacing_at_runtime() {
    for spacing in [0.0, -1.0] {
        let mut doc = empty_v2();
        doc.constraints.push(Constraint {
            id: ConstraintId::new("flat_spacing"),
            name: String::new(),
            enabled: true,
            blend: 1.0,
            kind: ConstraintKind::BonePath {
                chain: vec!["body".into(), "arm".into()],
                path: corner_path(),
                spacing,
                start: 0.0,
                mode: Default::default(),
            },
        });
        let error = sample(&doc, &request()).expect_err("spacing must be positive");
        assert!(matches!(error, SampleError::InvalidConstraint { .. }));
    }
}
