//! Focused tests for the opt-in chain-scale path mode.
//!
//! The cases reuse the committed `rig_v2` fixture with its constraints cleared,
//! so `body -> arm -> forearm` is the contiguous chain under test. Tangent mode
//! must stay bit-identical, while chain scale makes each bone span the next
//! sampled point without compounding the inherited parent scale.

use avengine_animator_runtime::{sample, Sample, SampleRequest};
use avengine_animator_schema::{
    AnimDocument, Constraint, ConstraintId, ConstraintKind, NodeId, PathMode, PathPointInfluence,
    PathSegment, PathSpec, Pose, PoseEntry, PoseId, Transform2d, Vec2, WeightedPathPoint,
    WeightedPathSegment, WeightedPathSpec,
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

fn request(pose: Option<&str>) -> SampleRequest {
    SampleRequest {
        clip: None,
        pose: pose.map(PoseId::new),
        skin: "default".into(),
        time_s: 0.0,
    }
}

fn push_path(doc: &mut AnimDocument, path: PathSpec, spacing: f64, start: f64, mode: PathMode) {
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
            mode,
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

fn node<'a>(sampled: &'a Sample, id: &str) -> &'a avengine_animator_runtime::NodeSample {
    sampled
        .nodes
        .iter()
        .find(|entry| entry.id.as_str() == id)
        .expect("sampled node")
}

fn world_origin(sampled: &Sample, id: &str) -> Vec2 {
    let world = node(sampled, id).world;
    Vec2::new(world.tx, world.ty)
}

/// Unit direction of one node's world `+X` axis.
fn world_axis(sampled: &Sample, id: &str) -> Vec2 {
    let world = node(sampled, id).world;
    let length = world.m11.hypot(world.m21);
    Vec2::new(world.m11 / length, world.m21 / length)
}

fn length(vector: Vec2) -> f64 {
    vector.x.hypot(vector.y)
}

fn approx(actual: f64, expected: f64) {
    assert!(
        (actual - expected).abs() <= 1e-9,
        "expected {expected} but got {actual}"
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
fn tangent_mode_stays_identical_when_the_mode_is_omitted() {
    let mut explicit = empty_v2();
    push_path(&mut explicit, corner_path(), 0.5, 0.25, PathMode::Tangent);
    let emitted = explicit.to_ron().expect("document serializes");
    assert!(
        !emitted.contains("chain_scale"),
        "the default tangent mode must stay off the wire"
    );
    let mut implicit = AnimDocument::from_ron(&emitted).expect("legacy document parses");
    // Move the two documents apart so the comparison cannot pass by identity.
    implicit.constraints[0].name = "reopened".to_owned();

    let sampled = sample(&explicit, &request(None)).expect("sample");
    let again = sample(&implicit, &request(None)).expect("sample");
    for id in ["body", "arm", "forearm"] {
        approx_point(world_origin(&sampled, id), world_origin(&again, id));
        approx_direction(world_axis(&sampled, id), world_axis(&again, id));
        approx_point(node(&sampled, id).local.scale, node(&again, id).local.scale);
    }
    // Tangent mode leaves every local scale at the sampled value.
    for id in ["body", "arm", "forearm"] {
        approx_point(node(&sampled, id).local.scale, Vec2::ONE);
    }
}

#[test]
fn chain_scale_spans_each_sampled_point() {
    let mut doc = empty_v2();
    // Samples at 0.5, 3.0 and 5.5: the second bone crosses the corner, so its
    // direction differs from the tangent at its own joint.
    push_path(&mut doc, corner_path(), 2.5, 0.5, PathMode::ChainScale);
    let sampled = sample(&doc, &request(None)).expect("sample");

    approx_point(world_origin(&sampled, "body"), Vec2::new(0.5, 0.0));
    approx_point(world_origin(&sampled, "arm"), Vec2::new(3.0, 0.0));
    approx_point(world_origin(&sampled, "forearm"), Vec2::new(4.0, 1.5));

    // Bone 1 aims at the sample past the corner, so its local +X axis follows
    // that chord instead of the tangent at its own joint.
    let across = Vec2::new(1.0, 1.5);
    approx_direction(
        world_axis(&sampled, "arm"),
        Vec2::new(across.x / length(across), across.y / length(across)),
    );
    // Each bone's tip lands exactly on the next sample.
    let body_tip = world_origin(&sampled, "arm");
    let arm_tip = world_origin(&sampled, "forearm");
    approx(length(Vec2::new(body_tip.x - 0.5, body_tip.y)), 2.5);
    approx(
        length(Vec2::new(arm_tip.x - 3.0, arm_tip.y)),
        length(Vec2::new(1.0, 1.5)),
    );
    // The terminal bone keeps its sampled scale and follows the +Y tangent.
    approx_point(node(&sampled, "forearm").local.scale, Vec2::ONE);
    approx_direction(world_axis(&sampled, "forearm"), Vec2::new(0.0, 1.0));
}

#[test]
fn chain_scale_does_not_compound_parent_scale() {
    let mut doc = empty_v2();
    let root = doc
        .skeleton
        .nodes
        .iter_mut()
        .find(|entry| entry.id.as_str() == "root")
        .expect("root node");
    root.local.scale = Vec2::new(2.0, 2.0);
    root.rest.scale = Vec2::new(2.0, 2.0);
    push_path(&mut doc, corner_path(), 0.5, 0.0, PathMode::ChainScale);
    let sampled = sample(&doc, &request(None)).expect("sample");

    // The doubled parent scale is divided out of the local length factor, so
    // the world bone still spans exactly one spacing.
    approx_point(world_origin(&sampled, "body"), Vec2::ZERO);
    approx_point(world_origin(&sampled, "arm"), Vec2::new(0.5, 0.0));
    approx_point(world_origin(&sampled, "forearm"), Vec2::new(1.0, 0.0));
    let scaled = node(&sampled, "body").local.scale.x;
    let rest = (0.75_f64 * 0.75 + 0.25 * 0.25).sqrt();
    approx(scaled, 0.25 / rest);
    approx_point(node(&sampled, "forearm").local.scale, Vec2::ONE);
}

#[test]
fn chain_scale_keeps_a_mirrored_scale_sign() {
    let mut doc = empty_v2();
    for id in ["body", "arm"] {
        let entry = doc
            .skeleton
            .nodes
            .iter_mut()
            .find(|node| node.id.as_str() == id)
            .expect("chain node");
        entry.local.scale = Vec2::new(-1.0, 1.0);
        entry.rest.scale = Vec2::new(-1.0, 1.0);
    }
    push_path(&mut doc, corner_path(), 0.5, 0.0, PathMode::ChainScale);
    let sampled = sample(&doc, &request(None)).expect("sample");

    assert!(node(&sampled, "body").local.scale.x < 0.0);
    assert!(node(&sampled, "arm").local.scale.x < 0.0);
    approx_point(world_origin(&sampled, "arm"), Vec2::new(0.5, 0.0));
    approx_point(world_origin(&sampled, "forearm"), Vec2::new(1.0, 0.0));
}

#[test]
fn coincident_samples_keep_the_sampled_transform() {
    let mut doc = empty_v2();
    // The closed square has perimeter 16, so this spacing stacks every joint on
    // the same point and no bone has a direction to span.
    push_path(&mut doc, square_path(), 16.0, 0.0, PathMode::ChainScale);
    let sampled = sample(&doc, &request(None)).expect("sample");

    for id in ["body", "arm", "forearm"] {
        let entry = node(&sampled, id);
        assert!(entry.local.translation.is_finite());
        assert!(entry.local.rotation_rad.is_finite());
        assert!(entry.local.scale.is_finite());
    }
    // The root's next sample coincides with its own, so it keeps its authored
    // length; the next bone then spans back to the stacked point instead of
    // dividing by a zero direction.
    approx_point(world_origin(&sampled, "body"), Vec2::ZERO);
    approx_point(node(&sampled, "body").local.scale, Vec2::ONE);
    approx_point(world_origin(&sampled, "arm"), Vec2::new(0.75, 0.25));
    approx_point(world_origin(&sampled, "forearm"), Vec2::ZERO);
    approx_point(node(&sampled, "forearm").local.scale, Vec2::ONE);
}

fn weighted_fixture(mode: PathMode) -> AnimDocument {
    let mut doc = empty_v2();
    doc.schema_version = 6;
    let driver = NodeId::new("ik_target");
    let point = |x: f64, y: f64| {
        WeightedPathPoint::bound(
            Vec2::new(x, y),
            vec![PathPointInfluence::new(driver.clone(), 1.0)],
        )
    };
    let path = WeightedPathSpec::new(
        point(1.0, 0.0),
        vec![WeightedPathSegment::Line {
            to: point(3.0, 0.0),
        }],
        false,
    );
    doc.constraints.push(Constraint {
        id: ConstraintId::new("chain_on_weighted_path"),
        name: String::new(),
        enabled: true,
        blend: 1.0,
        kind: ConstraintKind::WeightedPath {
            chain: vec!["body".into(), "arm".into(), "forearm".into()],
            path,
            spacing: 1.0,
            start: 0.0,
            mode,
        },
    });
    doc.poses.push(Pose {
        id: PoseId::new("lifted"),
        name: "Lifted".to_owned(),
        nodes: vec![PoseEntry {
            node: driver,
            transform: Transform2d {
                translation: Vec2::new(1.5, 2.5),
                rotation_rad: 0.0,
                scale: Vec2::ONE,
                shear: Vec2::ZERO,
            },
        }],
    });
    doc.validate().expect("weighted path document validates");
    doc
}

#[test]
fn chain_scale_follows_a_changing_weighted_curve() {
    let doc = weighted_fixture(PathMode::ChainScale);
    let bind = sample(&doc, &request(None)).expect("bind pose samples");
    approx_point(world_origin(&bind, "body"), Vec2::new(1.0, 0.0));
    approx_point(world_origin(&bind, "arm"), Vec2::new(2.0, 0.0));
    approx_point(world_origin(&bind, "forearm"), Vec2::new(3.0, 0.0));
    assert!(node(&bind, "body").local.scale.x > 1.0);

    // The driver lifts the live curve by two units; the chain spans it again
    // and the terminal bone is still at the sampled scale.
    let lifted = sample(&doc, &request(Some("lifted"))).expect("driven pose samples");
    approx_point(world_origin(&lifted, "body"), Vec2::new(1.0, 2.0));
    approx_point(world_origin(&lifted, "arm"), Vec2::new(2.0, 2.0));
    approx_point(world_origin(&lifted, "forearm"), Vec2::new(3.0, 2.0));
    approx_point(node(&lifted, "forearm").local.scale, Vec2::ONE);
}
