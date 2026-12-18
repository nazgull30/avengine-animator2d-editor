//! World evaluation of user-defined local contact and support points.
//!
//! Every case reads the point through the shared sampler, so the tests pin the
//! documented rule `world = node.world * local` under translation, rotation,
//! uniform and non-uniform scale, a mirrored (negative) scale, independently
//! inherited parent rotation/scale, clip animation and unknown node references.

use avengine_animator_runtime::{
    ContactPointError, SampleRequest, contact_point_world, contact_points_at, contact_points_in,
    sample, sample_skeleton,
};
use avengine_animator_schema::{
    AnimDocument, ContactPoint, ContactPointKind, NodeId, Transform2d, Vec2,
};

const EPSILON: f64 = 1e-9;

/// Two-node rig `root -> child` with one contact point on each node.
///
/// `clip` keys the child translation at 0.5 s, so an animated case can compare
/// a sampled point with the base pose without a second fixture.
const RON: &str = r#"(
    schema_version: 1,
    name: "contact points",
    units: (pixels_per_unit: 100.0),
    skeleton: (
        nodes: [
            (
                id: "root",
                name: "Root",
                parent: None,
                rest: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                local: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                length: None,
            ),
            (
                id: "child",
                name: "Child",
                parent: Some("root"),
                rest: (translation: (x: 1.0, y: 0.5), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                local: (translation: (x: 1.0, y: 0.5), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                length: Some(1.0),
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
            id: "shift",
            name: "Shift",
            duration_s: 1.0,
            looping: false,
            transform_tracks: [
                (
                    node: "child",
                    translation: [
                        (time_s: 0.0, value: (x: 1.0, y: 0.5), interpolation: (mode: "linear")),
                        (time_s: 1.0, value: (x: 2.0, y: 0.5), interpolation: (mode: "linear")),
                    ],
                    rotation: [],
                    scale: [],
                ),
            ],
        ),
    ],
)"#;

fn trs(tx: f64, ty: f64, rotation: f64, sx: f64, sy: f64) -> Transform2d {
    Transform2d {
        translation: Vec2::new(tx, ty),
        rotation_rad: rotation,
        scale: Vec2::new(sx, sy),
        shear: Vec2::ZERO,
    }
}

fn base() -> AnimDocument {
    AnimDocument::from_ron(RON).expect("rig parses and validates")
}

fn node_mut<'a>(
    document: &'a mut AnimDocument,
    id: &str,
) -> &'a mut avengine_animator_schema::Node {
    document
        .skeleton
        .nodes
        .iter_mut()
        .find(|node| node.id.as_str() == id)
        .expect("node present")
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

fn world_of(document: &AnimDocument, point: &str, clip: Option<&str>, time_s: f64) -> Vec2 {
    let clip = clip.map(avengine_animator_schema::ClipId::new);
    contact_points_at(document, clip.as_ref(), time_s)
        .expect("points resolve")
        .into_iter()
        .find(|entry| entry.id.as_str() == point)
        .expect("point present")
        .world
}

fn approx(actual: Vec2, expected: Vec2) {
    assert!(
        (actual.x - expected.x).abs() <= EPSILON && (actual.y - expected.y).abs() <= EPSILON,
        "expected {expected:?}, got {actual:?}"
    );
}

#[test]
fn a_point_is_the_node_world_applied_to_the_local_offset() {
    let mut document = base();
    add_point(
        &mut document,
        "heel",
        "child",
        ContactPointKind::Support,
        0.25,
        -0.75,
    );
    document.validate().expect("point validates");

    let nodes = sample_skeleton(&document, None, 0.0).expect("skeleton samples");
    let resolved = contact_points_in(&document, &nodes).expect("points resolve");
    assert_eq!(resolved.len(), 1);
    let point = &resolved[0];
    assert_eq!(point.kind, ContactPointKind::Support);
    assert!(point.is_support());
    assert_eq!(point.local, Vec2::new(0.25, -0.75));
    assert_eq!(point.node, NodeId::new("child"));

    let child_world = nodes
        .iter()
        .find(|node| node.id == NodeId::new("child"))
        .expect("child sampled")
        .world;
    approx(
        point.world,
        child_world.transform_point(Vec2::new(0.25, -0.75)),
    );
    approx(point.world, Vec2::new(1.25, -0.25));
    approx(
        contact_point_world(child_world, Vec2::new(0.25, -0.75)),
        point.world,
    );
}

#[test]
fn rotation_and_scale_carry_the_offset() {
    let mut document = base();
    node_mut(&mut document, "child").local = trs(1.0, 0.5, std::f64::consts::FRAC_PI_2, 2.0, 3.0);
    add_point(
        &mut document,
        "edge",
        "child",
        ContactPointKind::Contact,
        1.0,
        0.0,
    );
    document.validate().expect("posed rig validates");

    // Child world is T(1, 0.5) * R(90deg) * S(2, 3), so local (1, 0) maps to
    // the scaled +X axis, which the 90 degree rotation turns onto +Y.
    approx(world_of(&document, "edge", None, 0.0), Vec2::new(1.0, 2.5));
}

#[test]
fn a_mirrored_node_maps_the_offset_through_its_negative_axis() {
    let mut document = base();
    node_mut(&mut document, "child").local = trs(2.0, 1.0, 0.0, -1.0, 1.0);
    add_point(
        &mut document,
        "toe",
        "child",
        ContactPointKind::Support,
        0.5,
        0.25,
    );
    document.validate().expect("mirrored rig validates");

    approx(world_of(&document, "toe", None, 0.0), Vec2::new(1.5, 1.25));
}

#[test]
fn independently_inherited_parent_transform_reaches_the_point() {
    let mut posed = base();
    node_mut(&mut posed, "root").local = trs(3.0, -1.0, std::f64::consts::FRAC_PI_4, 2.0, 2.0);
    add_point(
        &mut posed,
        "tip",
        "child",
        ContactPointKind::Contact,
        0.5,
        0.0,
    );

    let mut independent = posed.clone();
    let child = node_mut(&mut independent, "child");
    child.inherit_rotation = false;
    child.inherit_scale = false;
    independent.validate().expect("flagged rig validates");
    posed.validate().expect("posed rig validates");

    let inherited = world_of(&posed, "tip", None, 0.0);
    let independent_world = world_of(&independent, "tip", None, 0.0);
    assert!(
        (inherited.x - independent_world.x).abs() > 0.1
            || (inherited.y - independent_world.y).abs() > 0.1,
        "flags must change the evaluated point"
    );

    let nodes = sample_skeleton(&independent, None, 0.0).expect("skeleton samples");
    let child_world = nodes
        .iter()
        .find(|node| node.id == NodeId::new("child"))
        .expect("child sampled")
        .world;
    approx(
        independent_world,
        child_world.transform_point(Vec2::new(0.5, 0.0)),
    );
}

#[test]
fn clip_animation_moves_the_point_and_poses_agree() {
    let mut document = base();
    add_point(
        &mut document,
        "tip",
        "child",
        ContactPointKind::Contact,
        0.5,
        0.0,
    );
    document.validate().expect("point validates");

    approx(world_of(&document, "tip", None, 0.0), Vec2::new(1.5, 0.5));
    approx(
        world_of(&document, "tip", Some("shift"), 0.0),
        Vec2::new(1.5, 0.5),
    );
    approx(
        world_of(&document, "tip", Some("shift"), 0.5),
        Vec2::new(2.0, 0.5),
    );
    approx(
        world_of(&document, "tip", Some("shift"), 1.0),
        Vec2::new(2.5, 0.5),
    );

    // The full sampler resolves the same worlds for a caller that already has a
    // constrained sample: the evaluation rule does not depend on the entry point.
    let request = SampleRequest::clip("shift", "default", 0.5);
    let full = sample(&document, &request).expect("document samples");
    let resolved = contact_points_in(&document, &full.nodes).expect("points resolve");
    assert_eq!(resolved.len(), 1);
    approx(resolved[0].world, Vec2::new(2.0, 0.5));
}

#[test]
fn unknown_node_references_are_reported_not_dropped() {
    let mut document = base();
    add_point(
        &mut document,
        "ghost",
        "ghost_node",
        ContactPointKind::Contact,
        0.0,
        0.0,
    );
    // A document built in memory, not through the validator, still fails loudly
    // when the point is evaluated against a node list that cannot contain it.
    let nodes = sample_skeleton(&base(), None, 0.0).expect("skeleton samples");
    match contact_points_in(&document, &nodes) {
        Err(ContactPointError::UnknownNode { point, node }) => {
            assert_eq!(point, "ghost".into());
            assert_eq!(node, NodeId::new("ghost_node"));
        }
        other => panic!("expected unknown node, got {other:?}"),
    }

    // The same reference is rejected by schema validation instead.
    assert!(document.validate().is_err());
    document.contact_points.clear();
    document.validate().expect("cleared document validates");
}

#[test]
fn sampler_errors_surface_as_contact_point_errors() {
    let document = base();
    let missing = avengine_animator_schema::ClipId::new("missing");
    let error = contact_points_at(&document, Some(&missing), 0.0).expect_err("unknown clip fails");
    assert!(matches!(error, ContactPointError::Sample(_)));
    assert!(error.to_string().contains("contact point sampling failed"));
}
