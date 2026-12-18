//! Constraint solvers, pose/bind composition and independent inheritance.
//!
//! Every constraint solver resolves a node's local transform in parent space.
//! With `inherit_rotation` / `inherit_scale` opted out, that parent space is the
//! filtered frame from [`inherited_parent_frame`], not the raw parent world.
//! These tests pin the observable contract: a solved node lands where the
//! document-space target says it must, the bind/rest hierarchy agrees with the
//! sampled pose, the independent flags stay independent, and the default
//! (both flags true) keeps the legacy `parent_world * local` product.

use avengine_animator_runtime::{
    Affine2, Sample, SampleRequest, compose_world, inherited_parent_frame, sample, skin_mesh_slot,
};
use avengine_animator_schema::{
    AnimDocument, Constraint, ConstraintKind, NodeId, SCHEMA_VERSION_V2, Transform2d, Vec2,
};

const FIXTURE_RON: &str = include_str!("../../schema/tests/fixtures/rig_v1.ron");

const EPSILON: f64 = 1e-9;

fn fixture() -> AnimDocument {
    let mut doc = AnimDocument::from_ron(FIXTURE_RON).expect("fixture parses and validates");
    doc.constraints.clear();
    doc
}

fn trs(tx: f64, ty: f64, rotation: f64, sx: f64, sy: f64) -> Transform2d {
    Transform2d {
        translation: Vec2::new(tx, ty),
        rotation_rad: rotation,
        scale: Vec2::new(sx, sy),
        shear: Vec2::ZERO,
    }
}

fn req() -> SampleRequest {
    SampleRequest {
        clip: None,
        pose: None,
        skin: "default".into(),
        time_s: 0.0,
    }
}

fn node<'a>(sample: &'a Sample, id: &str) -> &'a avengine_animator_runtime::NodeSample {
    sample
        .nodes
        .iter()
        .find(|node| node.id.as_str() == id)
        .expect("node present")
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

fn world_linear_angle(world: Affine2) -> f64 {
    world.m21.atan2(world.m11)
}

/// Root at `(10, 0)` with a quarter turn and non-uniform `(2, 3)` scale, a
/// `body` child at local `(1, 0)`, an `arm` child of `body` and a free
/// document-space `ik_target` root at `(12, 1)`.
///
/// `body` carries the inheritance flags under test; `arm` and `ik_target` keep
/// the defaults so only the entry node is opted out.
fn flagged_rig(inherit_rotation: bool, inherit_scale: bool) -> AnimDocument {
    let mut doc = fixture();
    doc.schema_version = SCHEMA_VERSION_V2;
    let quarter = std::f64::consts::FRAC_PI_2;
    doc.skeleton.nodes[0].parent = None;
    doc.skeleton.nodes[0].rest = trs(10.0, 0.0, quarter, 2.0, 3.0);
    doc.skeleton.nodes[0].local = doc.skeleton.nodes[0].rest;
    doc.skeleton.nodes[0].length = None;

    doc.skeleton.nodes[1].parent = Some("root".into());
    doc.skeleton.nodes[1].rest = trs(1.0, 0.0, 0.0, 1.0, 1.0);
    doc.skeleton.nodes[1].local = doc.skeleton.nodes[1].rest;
    doc.skeleton.nodes[1].inherit_rotation = inherit_rotation;
    doc.skeleton.nodes[1].inherit_scale = inherit_scale;
    doc.skeleton.nodes[1].length = Some(1.0);

    doc.skeleton.nodes[2].parent = Some("body".into());
    doc.skeleton.nodes[2].rest = trs(1.0, 0.0, 0.0, 1.0, 1.0);
    doc.skeleton.nodes[2].local = doc.skeleton.nodes[2].rest;
    doc.skeleton.nodes[2].length = Some(1.0);

    // `ik_target` is a root child whose full-inheritance world is
    // `(11.5, 1)` with the root's `R(90) * S(2, 3)` linear part.
    doc.skeleton.nodes[3].parent = Some("root".into());
    doc.skeleton.nodes[3].rest = trs(0.5, -0.5, 0.0, 1.0, 1.0);
    doc.skeleton.nodes[3].local = doc.skeleton.nodes[3].rest;
    doc.skeleton.nodes[3].inherit_rotation = true;
    doc.skeleton.nodes[3].inherit_scale = true;
    doc.skeleton.nodes[3].length = None;

    doc.validate().expect("flagged rig validates");
    doc
}

fn push(doc: &mut AnimDocument, constraint: Constraint) {
    doc.constraints.push(constraint);
    doc.validate().expect("rig with constraint validates");
}

fn constraint(id: &str, kind: ConstraintKind) -> Constraint {
    Constraint {
        id: id.into(),
        name: String::new(),
        enabled: true,
        blend: 1.0,
        kind,
    }
}

/// Shared transform semantics: the frame a solver uses, bind resolution and the
/// sampler must all be the same function.
#[test]
fn solvers_bind_and_sampler_share_one_inherited_frame() {
    let parent_world = Affine2::from_transform(trs(10.0, 0.0, 0.9, 2.0, -3.0));
    let local = trs(1.5, -0.5, 0.3, 1.1, 0.7);
    for (inherit_rotation, inherit_scale) in
        [(true, true), (true, false), (false, true), (false, false)]
    {
        let mut doc = flagged_rig(inherit_rotation, inherit_scale);
        let node = &doc.skeleton.nodes[1];
        let frame = inherited_parent_frame(parent_world, node);

        // Default and legacy documents keep the exact parent product.
        if inherit_rotation && inherit_scale {
            assert_eq!(frame, parent_world);
        }

        // Pose composition is `frame * local` for every flag combination.
        assert_eq!(
            compose_world(Some(parent_world), node, local),
            frame.mul(Affine2::from_transform(local))
        );

        // Translation is always inherited; only the linear part is filtered.
        approx(frame.tx, parent_world.tx);
        approx(frame.ty, parent_world.ty);
        if !inherit_rotation {
            approx(world_linear_angle(frame), 0.0);
        }
        if !inherit_scale {
            approx(frame.m11.hypot(frame.m21), 1.0);
            approx(frame.m12.hypot(frame.m22), 1.0);
        }

        // The sampled world of the entry node is `frame * local`.
        doc.skeleton.nodes[1].local = local;
        doc.validate().unwrap();
        let sampled = sample(&doc, &req()).unwrap();
        let root_world = node_world(&sampled, "root");
        assert_eq!(
            node_world(&sampled, "body"),
            inherited_parent_frame(root_world, &doc.skeleton.nodes[1])
                .mul(Affine2::from_transform(local))
        );
    }
}

fn node_world(sample: &Sample, id: &str) -> Affine2 {
    node(sample, id).world
}

/// `look_at` aims the node in document space even when the node opts out of the
/// parent rotation and scale.
#[test]
fn look_at_respects_independent_inheritance_flags() {
    let target = Vec2::new(11.5, 1.0);
    for (inherit_rotation, inherit_scale) in [(false, false), (false, true), (true, false)] {
        let mut doc = flagged_rig(inherit_rotation, inherit_scale);
        push(
            &mut doc,
            constraint(
                "aim",
                ConstraintKind::LookAt {
                    node: "body".into(),
                    target,
                    offset_rad: 0.0,
                    max_angle_rad: None,
                },
            ),
        );
        let sampled = sample(&doc, &req()).unwrap();
        let body = node(&sampled, "body");
        let origin = world_origin_of(body.world);
        let aim = body.world.transform_point(Vec2::new(1.0, 0.0));
        let direction = Vec2::new(aim.x - origin.x, aim.y - origin.y);
        let length = direction.x.hypot(direction.y);
        let wanted = Vec2::new(target.x - origin.x, target.y - origin.y);
        let wanted_length = wanted.x.hypot(wanted.y);
        approx(direction.x / length, wanted.x / wanted_length);
        approx(direction.y / length, wanted.y / wanted_length);
        // Opting out of both the parent rotation and scale makes the solved
        // local rotation a document-space angle instead of one relative to the
        // parent. With scale still inherited the direction is solved in the
        // scaled frame, so only the world aim above is pinned.
        if !inherit_rotation && !inherit_scale {
            approx(body.local.rotation_rad, wanted.y.atan2(wanted.x));
        }
    }
}

fn world_origin_of(world: Affine2) -> Vec2 {
    Vec2::new(world.tx, world.ty)
}

/// `transform` cancels only the components the node actually inherited, so the
/// copied world rotation and scale land exactly on the target.
#[test]
fn transform_constraint_copies_into_the_filtered_parent_frame() {
    let mut doc = flagged_rig(false, false);
    push(
        &mut doc,
        constraint(
            "copy",
            ConstraintKind::Transform {
                node: "body".into(),
                target: "ik_target".into(),
                translation: false,
                rotation: true,
                scale: true,
                offset: Transform2d::IDENTITY,
            },
        ),
    );
    let sampled = sample(&doc, &req()).unwrap();
    let body = node(&sampled, "body");
    // The filtered parent frame has no rotation or scale, so the copied target
    // rotation/scale (`R(90) * S(2, 3)`) become the body's document-space local
    // values instead of being divided by the root's `(90 deg, 2x3)` again.
    let expected = Affine2::from_transform(trs(11.0, 0.0, std::f64::consts::FRAC_PI_2, 2.0, 3.0));
    approx(body.world.m11, expected.m11);
    approx(body.world.m12, expected.m12);
    approx(body.world.m21, expected.m21);
    approx(body.world.m22, expected.m22);
    approx(body.world.tx, expected.tx);
    approx(body.world.ty, expected.ty);
    approx(body.local.rotation_rad, std::f64::consts::FRAC_PI_2);
    approx(body.local.scale.x, 2.0);
    approx(body.local.scale.y, 3.0);
}

/// Analytic two-link IK reaches a document-space target through a node that
/// dropped the parent rotation and scale.
#[test]
fn two_link_ik_reaches_the_target_under_filtered_inheritance() {
    let target = Vec2::new(11.5, 1.0);
    for flags in [(false, false), (false, true)] {
        let mut doc = flagged_rig(flags.0, flags.1);
        push(
            &mut doc,
            constraint(
                "reach",
                ConstraintKind::Ik {
                    chain: vec![NodeId::from("body"), NodeId::from("arm")],
                    target: "ik_target".into(),
                    iterations: 32,
                    tolerance: 1e-9,
                    pole: None,
                },
            ),
        );
        let sampled = sample(&doc, &req()).unwrap();
        let arm = node(&sampled, "arm");
        let tip = arm.world.transform_point(Vec2::new(1.0, 0.0));
        approx_vec(tip, target);
    }
}

/// Default behaviour: both flags true is the legacy product, and the solved
/// pose matches a document that never mentions the flags.
#[test]
fn default_flags_keep_the_legacy_constraint_pose() {
    let mut legacy = flagged_rig(true, true);
    push(
        &mut legacy,
        constraint(
            "aim",
            ConstraintKind::LookAt {
                node: "body".into(),
                target: Vec2::new(11.5, 1.0),
                offset_rad: 0.0,
                max_angle_rad: None,
            },
        ),
    );
    let legacy_sample = sample(&legacy, &req()).unwrap();

    // Re-parse the serialized default document: the flags are omitted, so this
    // is exactly what a legacy document carries.
    let round_trip = AnimDocument::from_ron(&legacy.to_ron().unwrap()).expect("round trip");
    assert!(!legacy.to_ron().unwrap().contains("inherit_"));
    let round_trip_sample = sample(&round_trip, &req()).unwrap();
    for (left, right) in legacy_sample.nodes.iter().zip(&round_trip_sample.nodes) {
        assert_eq!(left.world, right.world, "node {:?}", left.id);
        assert_eq!(left.local, right.local, "node {:?}", left.id);
    }
}

const FLAGGED_BIND_RON: &str = r#"(
    schema_version: 2,
    name: "flagged_bind",
    units: (pixels_per_unit: 1.0),
    skeleton: (
        nodes: [
            (
                id: "root",
                name: "Root",
                parent: None,
                rest: (translation: (x: 10.0, y: 0.0), rotation_rad: 1.5707963267948966, scale: (x: 2.0, y: 3.0)),
                local: (translation: (x: 10.0, y: 0.0), rotation_rad: 1.5707963267948966, scale: (x: 2.0, y: 3.0)),
                inherit_rotation: true,
                inherit_scale: true,
                length: None,
            ),
            (
                id: "arm",
                name: "Arm",
                parent: Some("root"),
                rest: (translation: (x: 1.0, y: 0.0), rotation_rad: 0.25, scale: (x: 1.0, y: 2.0)),
                local: (translation: (x: 1.0, y: 0.0), rotation_rad: 0.25, scale: (x: 1.0, y: 2.0)),
                inherit_rotation: false,
                inherit_scale: false,
                length: Some(1.0),
            ),
        ],
    ),
    slots: [(
        id: "body",
        name: "Body",
        bone: "arm",
        layer: "base",
        default_attachment: Some("skin"),
        draw_order: 0,
    )],
    skins: [(
        id: "default",
        name: "Default",
        slots: [(
            slot: "body",
            attachments: [(
                id: "skin",
                name: "Skin",
                pivot: (offset: (x: 0.0, y: 0.0), rotation_rad: 0.0),
                kind: (
                    kind: "mesh",
                    asset: "hero",
                    region: None,
                    vertices: [(x: 0.0, y: 0.0), (x: 1.0, y: 0.0), (x: 0.0, y: 1.0)],
                    uvs: [(x: 0.0, y: 0.0), (x: 1.0, y: 0.0), (x: 0.0, y: 1.0)],
                    triangles: [[0, 1, 2]],
                    bone_influences: [(bone: "arm", weights: [1.0, 1.0, 1.0])],
                ),
            )],
        )],
    )],
    default_skin: "default",
    layers: [(
        id: "base",
        name: "Base",
        visible: true,
        locked: false,
        mask: None,
    )],
)"#;

/// Bind consistency: at the bind pose (`local == rest`) the skinned mesh keeps
/// its rest vertices, which pins the rest resolution to the same filtered frame
/// the sampler uses.
#[test]
fn bind_pose_keeps_rest_vertices_under_independent_flags() {
    let doc = AnimDocument::from_ron(FLAGGED_BIND_RON).expect("flagged bind rig validates");
    let arm = &doc.skeleton.nodes[1];
    let bind_world = compose_world(
        Some(compose_world(
            None,
            &doc.skeleton.nodes[0],
            doc.skeleton.nodes[0].rest,
        )),
        arm,
        arm.rest,
    );
    // Filtered parent: only the root translation survives, so the arm bind
    // world is T(10, 0) * T(1, 0) * R(0.25) * S(1, 2).
    approx(bind_world.tx, 11.0);
    approx(bind_world.ty, 0.0);
    approx(world_linear_angle(bind_world), 0.25);
    approx(bind_world.m11.hypot(bind_world.m21), 1.0);
    approx(bind_world.m12.hypot(bind_world.m22), 2.0);

    let bind_pose = sample(&doc, &req()).unwrap();
    assert_eq!(node_world(&bind_pose, "arm"), bind_world);
    let vertices = skin_mesh_slot(&doc, &bind_pose, &"body".into()).expect("mesh slot binds");
    let expected: Vec<Vec2> = [
        Vec2::new(0.0, 0.0),
        Vec2::new(1.0, 0.0),
        Vec2::new(0.0, 1.0),
    ]
    .iter()
    .map(|vertex| bind_world.transform_point(*vertex))
    .collect();
    assert_eq!(vertices.len(), expected.len());
    for (actual, expected) in vertices.iter().zip(&expected) {
        approx_vec(*actual, *expected);
    }
}
