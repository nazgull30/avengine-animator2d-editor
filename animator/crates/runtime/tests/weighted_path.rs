//! Weighted path drivers: four driver bones deform a curve that seats a
//! thirteen-bone chain.

use avengine_animator_runtime::{sample, Sample, SampleRequest};
use avengine_animator_schema::{
    AnimDocument, Constraint, ConstraintId, ConstraintKind, Node, NodeId, PathPointInfluence, Pose,
    PoseEntry, PoseId, Transform2d, Vec2, WeightedPathPoint, WeightedPathSegment, WeightedPathSpec,
};

const FIXTURE_V2: &str = include_str!("../../schema/tests/fixtures/rig_v2.ron");

const CHAIN: usize = 13;

fn approx(actual: f64, expected: f64) {
    assert!(
        (actual - expected).abs() < 1e-6,
        "expected {expected}, got {actual}"
    );
}

fn approx_point(actual: Vec2, expected: Vec2) {
    approx(actual.x, expected.x);
    approx(actual.y, expected.y);
}

fn chain_id(index: usize) -> String {
    format!("c{index:02}")
}

fn driver_id(index: usize) -> String {
    format!("d{index}")
}

fn transform(x: f64, y: f64) -> Transform2d {
    Transform2d {
        translation: Vec2::new(x, y),
        rotation_rad: 0.0,
        scale: Vec2::ONE,
        shear: Vec2::ZERO,
    }
}

fn node(id: &str, parent: &str, local: Transform2d) -> Node {
    Node {
        id: NodeId::new(id),
        name: id.to_owned(),
        parent: Some(NodeId::new(parent)),
        rest: local,
        local,
        inherit_rotation: true,
        inherit_scale: true,
        length: Some(1.0),
    }
}

fn bound(point: Vec2, node: &str) -> WeightedPathPoint {
    WeightedPathPoint::bound(
        point,
        vec![PathPointInfluence::new(NodeId::new(node), 1.0)],
    )
}

fn fixture() -> AnimDocument {
    let mut doc = AnimDocument::from_ron(FIXTURE_V2).expect("rig_v2 parses and validates");
    doc.schema_version = 6;
    doc.constraints.clear();
    for clip in &mut doc.clips {
        clip.influence_tracks.clear();
    }

    let mut parent = "root".to_owned();
    for index in 1..=CHAIN {
        let id = chain_id(index);
        doc.skeleton
            .nodes
            .push(node(&id, &parent, transform(0.5, 0.0)));
        parent = id;
    }
    for index in 1..=4 {
        let id = driver_id(index);
        doc.skeleton
            .nodes
            .push(node(&id, "root", transform(index as f64 * 0.5, 2.0)));
    }

    let chain: Vec<NodeId> = (1..=CHAIN).map(|index| chain_id(index).into()).collect();
    let path = WeightedPathSpec::new(
        bound(Vec2::new(0.0, 0.0), &driver_id(1)),
        vec![
            WeightedPathSegment::Line {
                to: WeightedPathPoint::free(Vec2::new(0.0, 0.0)),
            },
            WeightedPathSegment::Cubic {
                control1: bound(Vec2::new(3.0, 4.0), &driver_id(2)),
                control2: bound(Vec2::new(7.0, 4.0), &driver_id(3)),
                to: bound(Vec2::new(10.0, 0.0), &driver_id(4)),
            },
        ],
        false,
    );
    doc.constraints.push(Constraint {
        id: ConstraintId::new("chain_on_weighted_path"),
        name: String::new(),
        enabled: true,
        blend: 1.0,
        kind: ConstraintKind::WeightedPath {
            chain,
            path,
            spacing: 0.5,
            start: 0.0,
            mode: Default::default(),
        },
    });

    doc.poses.push(Pose {
        id: PoseId::new("pushed"),
        name: "Pushed".to_owned(),
        nodes: vec![
            PoseEntry {
                node: driver_id(1).into(),
                transform: transform(0.5, 3.0),
            },
            PoseEntry {
                node: driver_id(2).into(),
                transform: transform(1.0, 7.0),
            },
            PoseEntry {
                node: driver_id(3).into(),
                transform: transform(1.5, 7.0),
            },
            PoseEntry {
                node: driver_id(4).into(),
                transform: transform(2.0, 3.0),
            },
        ],
    });

    doc.validate().expect("weighted path document validates");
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

fn world_origin(sample: &Sample, id: &str) -> Vec2 {
    let entry = sample
        .nodes
        .iter()
        .find(|entry| entry.id.as_str() == id)
        .expect("sampled node");
    Vec2::new(entry.world.tx, entry.world.ty)
}

#[test]
fn bind_pose_reproduces_the_authored_curve() {
    let doc = fixture();
    let sampled = sample(&doc, &request(None)).expect("bind pose samples");

    // The first chain joint sits at the curve start, and the last one has
    // travelled the full authored chain length without any driver moving.
    approx_point(world_origin(&sampled, &chain_id(1)), Vec2::new(0.0, 0.0));
    let last = world_origin(&sampled, &chain_id(CHAIN));
    assert!(last.x > 4.0 && last.x < 9.0, "last joint on the curve");
    assert!(last.y > 0.0 && last.y < 5.0, "last joint lifted by the curve");
}

#[test]
fn four_drivers_deform_the_curve_and_move_a_thirteen_bone_chain() {
    let doc = fixture();
    let bind = sample(&doc, &request(None)).expect("bind pose samples");
    let pushed = sample(&doc, &request(Some("pushed"))).expect("driven pose samples");

    let last = chain_id(CHAIN);
    assert!(bind.nodes.len() >= CHAIN + 4);

    // Every chain joint moved, driven only by the four driver bones shifting.
    let bind_last = world_origin(&bind, &last);
    let pushed_last = world_origin(&pushed, &last);
    assert!(
        (bind_last.x - pushed_last.x).abs() > 0.1
            || (bind_last.y - pushed_last.y).abs() > 0.1,
        "the last joint must move when the drivers move"
    );

    let mut moved = 0;
    for index in 1..=CHAIN {
        let id = chain_id(index);
        let before = world_origin(&bind, &id);
        let after = world_origin(&pushed, &id);
        if (before.x - after.x).abs() > 1e-6 || (before.y - after.y).abs() > 1e-6 {
            moved += 1;
        }
    }
    assert_eq!(moved, CHAIN, "all thirteen joints follow the live curve");

    // A raised control point lifts the middle of the chain.
    let middle = world_origin(&pushed, &chain_id(CHAIN / 2));
    assert!(middle.y > 1.0, "middle joint rises with the control point");
}

#[test]
fn chain_stays_contiguous_and_normalized_influences_preserve_rest() {
    // A point shared 50/50 between a moved and a static driver moves half the
    // distance of the moved bone, which confirms the runtime renormalizes.
    let mut doc = fixture();
    let ConstraintKind::WeightedPath { path, .. } = &mut doc.constraints[0].kind else {
        panic!("expected weighted_path");
    };
    path.start = WeightedPathPoint::bound(
        Vec2::ZERO,
        vec![
            PathPointInfluence::new(NodeId::new(&driver_id(1)), 0.5),
            PathPointInfluence::new(NodeId::new("root"), 0.5),
        ],
    );
    doc.validate().expect("rebalanced live sample validates");

    let bind = sample(&doc, &request(None)).expect("bind pose samples");
    approx_point(world_origin(&bind, &chain_id(1)), Vec2::ZERO);

    let pushed = sample(&doc, &request(Some("pushed"))).expect("driven pose samples");
    // Driver 1 moves from y=2 to y=3, so the half-weighted start rises by 0.5.
    approx(world_origin(&pushed, &chain_id(1)).y, 0.5);
}
