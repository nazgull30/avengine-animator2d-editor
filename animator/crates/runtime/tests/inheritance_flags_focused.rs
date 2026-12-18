//! Focused inheritance regressions for `spring_bone`, `foot_lock`, `bone_path`
//! and corrective mesh rest binding.
//!
//! Each case poses a parent hierarchy with a rotation and a non-uniform scale
//! and opts a node out of the parent rotation or scale. The solvers must keep
//! their documented document-space result instead of assuming the legacy
//! `parent_world * local` product.

use avengine_animator_runtime::{
    compose_world, sample, skin_mesh_slot, Affine2, Sample, SampleRequest,
};
use avengine_animator_schema::{
    AnimDocument, Constraint, ConstraintId, ConstraintKind, FootLockWindow, NodeId, PathSegment,
    PathSpec, SpringHistory, Transform2d, Vec2,
};

const FIXTURE_V2: &str = include_str!("../../schema/tests/fixtures/rig_v2.ron");

const EPSILON: f64 = 1e-9;

fn base() -> AnimDocument {
    let mut doc = AnimDocument::from_ron(FIXTURE_V2).expect("rig_v2 parses and validates");
    doc.constraints.clear();
    for clip in &mut doc.clips {
        clip.influence_tracks.clear();
    }
    doc.validate().expect("cleared rig validates");
    doc
}

fn req() -> SampleRequest {
    SampleRequest {
        clip: None,
        pose: None,
        skin: "default".into(),
        time_s: 0.0,
    }
}

fn timed_req(clip: &str, time_s: f64) -> SampleRequest {
    SampleRequest {
        clip: Some(clip.into()),
        pose: None,
        skin: "default".into(),
        time_s,
    }
}

fn trs(tx: f64, ty: f64, rotation: f64, sx: f64, sy: f64) -> Transform2d {
    Transform2d {
        translation: Vec2::new(tx, ty),
        rotation_rad: rotation,
        scale: Vec2::new(sx, sy),
        shear: Vec2::ZERO,
    }
}

fn node_mut<'a>(doc: &'a mut AnimDocument, id: &str) -> &'a mut avengine_animator_schema::Node {
    doc.skeleton
        .nodes
        .iter_mut()
        .find(|node| node.id.as_str() == id)
        .expect("node present")
}

fn node<'a>(sample: &'a Sample, id: &str) -> &'a avengine_animator_runtime::NodeSample {
    sample
        .nodes
        .iter()
        .find(|node| node.id.as_str() == id)
        .expect("node present")
}

fn world(sample: &Sample, id: &str) -> Affine2 {
    node(sample, id).world
}

fn origin(sample: &Sample, id: &str) -> Vec2 {
    let world = world(sample, id);
    Vec2::new(world.tx, world.ty)
}

fn approx(actual: f64, expected: f64) {
    assert!(
        (actual - expected).abs() <= EPSILON,
        "expected {expected}, got {actual}"
    );
}

fn approx_vec(actual: Vec2, expected: Vec2) {
    approx(actual.x, expected.x);
    approx(actual.y, expected.y);
}

fn push(doc: &mut AnimDocument, kind: ConstraintKind) {
    doc.constraints.push(Constraint {
        id: ConstraintId::new("under_test"),
        name: String::new(),
        enabled: true,
        blend: 1.0,
        kind,
    });
    doc.validate()
        .expect("flagged constraint document validates");
}

/// Rotate and non-uniformly scale the `root` so every flagged consumer has a
/// parent frame that differs from raw `parent_world * local`.
fn posed_root(doc: &mut AnimDocument) {
    let root = node_mut(doc, "root");
    let pose = trs(3.0, -1.0, 0.7, 2.0, 1.0);
    root.rest = pose;
    root.local = pose;
}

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

/// `bone_path` writes document-space origin and tangent, so a chain node that
/// dropped both parent components still lands on the authored path.
#[test]
fn bone_path_places_flagged_chain_on_the_path() {
    for (inherit_rotation, inherit_scale) in
        [(true, true), (true, false), (false, true), (false, false)]
    {
        let mut doc = base();
        posed_root(&mut doc);
        for id in ["body", "arm", "forearm"] {
            let node = node_mut(&mut doc, id);
            node.inherit_rotation = inherit_rotation;
            node.inherit_scale = inherit_scale;
        }
        push(
            &mut doc,
            ConstraintKind::BonePath {
                chain: vec![
                    NodeId::from("body"),
                    NodeId::from("arm"),
                    NodeId::from("forearm"),
                ],
                path: corner_path(),
                spacing: 1.0,
                start: 0.5,
                mode: Default::default(),
            },
        );
        let sampled = sample(&doc, &req()).expect("sample");

        // Joint `i` sits at arc length `start + i * spacing` on the `+X` leg.
        for (index, id) in ["body", "arm", "forearm"].iter().enumerate() {
            approx_vec(origin(&sampled, id), Vec2::new(0.5 + index as f64, 0.0));
        }
        // With both components dropped the local rotation is a document-space
        // angle, so every joint's world `+X` axis is the path tangent.
        if !inherit_rotation && !inherit_scale {
            for id in ["body", "arm", "forearm"] {
                let world = world(&sampled, id);
                approx(world.m21.atan2(world.m11), 0.0);
            }
        }
    }
}

/// A static spring drive settles in document space at `gravity / omega^2`
/// regardless of the filtered parent frame.
#[test]
fn spring_bone_settles_in_document_space_under_flagged_inheritance() {
    let mut expected = None;
    for (inherit_rotation, inherit_scale) in
        [(true, true), (true, false), (false, true), (false, false)]
    {
        let mut doc = base();
        posed_root(&mut doc);
        {
            let arm = node_mut(&mut doc, "arm");
            arm.inherit_rotation = inherit_rotation;
            arm.inherit_scale = inherit_scale;
        }
        push(
            &mut doc,
            ConstraintKind::SpringBone {
                node: NodeId::from("arm"),
                stiffness: 400.0,
                damping: 1.0,
                mass: 1.0,
                gravity: Vec2::new(0.0, -2.0),
                max_offset: 10.0,
                history: SpringHistory {
                    capacity: 256,
                    samples: Vec::new(),
                },
            },
        );
        let sampled = sample(&doc, &req()).expect("sample");
        let unconstrained = {
            let mut plain = doc.clone();
            plain.constraints.clear();
            plain.validate().unwrap();
            origin(&sample(&plain, &req()).unwrap(), "arm")
        };
        let lag = Vec2::new(
            origin(&sampled, "arm").x - unconstrained.x,
            origin(&sampled, "arm").y - unconstrained.y,
        );
        // Equilibrium is `mass * gravity / stiffness`, i.e. `(0, -0.005)`,
        // for every flag combination because gravity stays a document-space
        // vector.
        approx_vec(lag, Vec2::new(0.0, -0.005));
        if let Some(previous) = expected {
            approx_vec(lag, previous);
        }
        expected = Some(lag);
    }
}

fn foot_lock(anchor: Vec2) -> ConstraintKind {
    ConstraintKind::FootLock {
        node: NodeId::from("forearm"),
        anchor,
        windows: vec![FootLockWindow {
            start_s: 0.0,
            end_s: 1.0,
        }],
    }
}

/// `foot_lock` pins the foot origin on an anchor reachable in the frame the
/// flagged ancestors actually inherit.
#[test]
fn foot_lock_pins_under_flagged_parent_inheritance() {
    let mut doc = base();
    posed_root(&mut doc);
    {
        let arm = node_mut(&mut doc, "arm");
        arm.inherit_rotation = false;
        arm.inherit_scale = false;
    }
    // Without a foot lock the arm origin is fixed and the foot origin rides a
    // `|forearm.translation|` circle around it, so this anchor is reachable.
    let free = sample(&doc, &timed_req("aim_cycle", 0.1)).expect("sample");
    let arm_origin = origin(&free, "arm");
    let foot_origin = origin(&free, "forearm");
    let radius = (foot_origin.x - arm_origin.x).hypot(foot_origin.y - arm_origin.y);
    approx(radius, 1.2);
    let angle: f64 = 0.6;
    let anchor = Vec2::new(
        arm_origin.x + radius * angle.cos(),
        arm_origin.y + radius * angle.sin(),
    );
    push(&mut doc, foot_lock(anchor));
    let sampled = sample(&doc, &timed_req("aim_cycle", 0.1)).expect("sample");
    approx_vec(origin(&sampled, "forearm"), anchor);
}

/// Corrective shapes are attachment-local, so a flagged bind chain must keep
/// them additive on the rest vertices.
#[test]
fn corrective_mesh_rest_binding_survives_flagged_inheritance() {
    let mut doc = base();
    posed_root(&mut doc);
    for id in ["body", "arm"] {
        let node = node_mut(&mut doc, id);
        node.inherit_rotation = false;
        node.inherit_scale = false;
    }
    // Drive the shape from `arm` at 90 degrees; the arc runs 0..180 so the
    // smoothstep weight is exactly one half.
    {
        let arm = node_mut(&mut doc, "arm");
        arm.rest.rotation_rad = 90.0_f64.to_radians();
        arm.local = arm.rest;
    }
    let attachment = doc
        .skins
        .iter_mut()
        .flat_map(|skin| skin.slots.iter_mut())
        .flat_map(|slot| slot.attachments.iter_mut())
        .find(|attachment| attachment.id.as_str() == "arm_rect")
        .expect("attachment present");
    attachment.kind = avengine_animator_schema::AttachmentKind::Mesh {
        asset: "hero".into(),
        region: None,
        vertices: vec![Vec2::ZERO, Vec2::new(1.0, 0.0), Vec2::new(0.0, 1.0)],
        uvs: vec![Vec2::ZERO, Vec2::new(1.0, 0.0), Vec2::new(0.0, 1.0)],
        triangles: vec![[0, 1, 2]],
        bone_weight_locks: Vec::new(),
        bone_influences: vec![avengine_animator_schema::MeshBoneInfluence {
            bone: "arm".into(),
            weights: vec![1.0, 1.0, 1.0],
        }],
        corrective_shapes: vec![avengine_animator_schema::MeshCorrectiveShape {
            id: avengine_animator_schema::CorrectiveShapeId::new("bend"),
            name: String::new(),
            driver: "arm".into(),
            from_deg: 0.0,
            to_deg: 180.0,
            offsets: vec![avengine_animator_schema::MeshVertexOffset {
                vertex: 0,
                offset: Vec2::new(0.5, 0.0),
            }],
        }],
    };
    doc.validate().expect("corrective rig validates");
    let sampled = sample(&doc, &req()).expect("sample");

    // Recompute the expected bind world through the shared composition.
    let root_world = compose_world(None, &doc.skeleton.nodes[0], doc.skeleton.nodes[0].rest);
    let body = doc
        .skeleton
        .nodes
        .iter()
        .find(|node| node.id.as_str() == "body")
        .unwrap();
    let arm = doc
        .skeleton
        .nodes
        .iter()
        .find(|node| node.id.as_str() == "arm")
        .unwrap();
    let body_world = compose_world(Some(root_world), body, body.rest);
    let bind_world = compose_world(Some(body_world), arm, arm.rest);
    // The fixture pivot is `(0.2, 0)`; vertex 0 also moves by
    // `0.5 * (0.5, 0)` in attachment space before binding.
    let pivot = Vec2::new(0.2, 0.0);
    let expected = [
        Vec2::new(0.25 + pivot.x, pivot.y),
        Vec2::new(1.0 + pivot.x, pivot.y),
        Vec2::new(pivot.x, 1.0),
    ]
    .iter()
    .map(|vertex| bind_world.transform_point(*vertex))
    .collect::<Vec<_>>();
    let vertices = skin_mesh_slot(&doc, &sampled, &"arm_slot".into()).expect("mesh binds");
    assert_eq!(vertices.len(), expected.len());
    for (actual, expected) in vertices.iter().zip(&expected) {
        approx_vec(*actual, *expected);
    }
}
