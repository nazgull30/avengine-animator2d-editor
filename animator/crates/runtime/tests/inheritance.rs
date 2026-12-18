//! Independent parent rotation and scale inheritance.
//!
//! Each test samples a base pose through the public sampler and compares the
//! resulting world matrices with the documented composition rule:
//!
//! ```text
//! parent full  = parent_world
//! parent flags = T(parent.tx, parent.ty) * R(inherit_rotation ? parent.rotation : 0)
//!                                           * S(inherit_scale ? parent.scale : 1)
//! world(child) = parent_full * local(child)      when both flags are true
//! world(child) = parent_flags * local(child)     otherwise
//! ```
//!
//! Both flags default to true, which is the exact legacy `parent * local`
//! product. Translation is always inherited.

use avengine_animator_runtime::{Affine2, Sample, SampleRequest, sample};
use avengine_animator_schema::{AnimDocument, Transform2d, Vec2};

const FIXTURE_RON: &str = include_str!("../../schema/tests/fixtures/rig_v1.ron");

const EPSILON: f64 = 1e-12;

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

fn base_request() -> SampleRequest {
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

fn approx(left: f64, right: f64) {
    assert!(
        (left - right).abs() <= EPSILON,
        "expected {right} but got {left} (eps {EPSILON})"
    );
}

fn approx_matrix(actual: Affine2, expected: Affine2) {
    approx(actual.m11, expected.m11);
    approx(actual.m12, expected.m12);
    approx(actual.m21, expected.m21);
    approx(actual.m22, expected.m22);
    approx(actual.tx, expected.tx);
    approx(actual.ty, expected.ty);
}

/// Root with a quarter-turn rotation, non-uniform scale and an offset, and a
/// child translated along its local +X axis.
fn two_node_doc(inherit_rotation: bool, inherit_scale: bool) -> AnimDocument {
    let mut doc = fixture();
    doc.skeleton.nodes[0].local = trs(10.0, 0.0, std::f64::consts::FRAC_PI_2, 2.0, 3.0);
    doc.skeleton.nodes[1].parent = Some("root".into());
    doc.skeleton.nodes[1].local = trs(1.0, 0.0, 0.0, 1.0, 1.0);
    doc.skeleton.nodes[1].inherit_rotation = inherit_rotation;
    doc.skeleton.nodes[1].inherit_scale = inherit_scale;
    doc.validate().expect("rig validates");
    doc
}

fn local_child(tx: f64, ty: f64, rotation: f64, sx: f64, sy: f64) -> Affine2 {
    Affine2::from_transform(trs(tx, ty, rotation, sx, sy))
}

fn parent(tx: f64, ty: f64, rotation: f64, sx: f64, sy: f64) -> Affine2 {
    Affine2::from_transform(trs(tx, ty, rotation, sx, sy))
}

#[test]
fn all_four_inheritance_combinations_compose_predictably() {
    // Full inheritance: world = parent * local. Quarter turn maps local +X to
    // +Y, so the child origin is (10, 2) and the world rotation/scale are the
    // parent's (90 degrees, scale 2x3).
    let full = sample(&two_node_doc(true, true), &base_request()).unwrap();
    let child = node(&full, "body");
    approx_matrix(
        child.world,
        parent(10.0, 0.0, std::f64::consts::FRAC_PI_2, 2.0, 3.0)
            .mul(local_child(1.0, 0.0, 0.0, 1.0, 1.0)),
    );

    // Rotation inherited, scale ignored: the parent becomes T(10, 0) * R(90).
    let rotation_only = sample(&two_node_doc(true, false), &base_request()).unwrap();
    approx_matrix(
        node(&rotation_only, "body").world,
        parent(10.0, 0.0, std::f64::consts::FRAC_PI_2, 1.0, 1.0)
            .mul(local_child(1.0, 0.0, 0.0, 1.0, 1.0)),
    );

    // Scale inherited, rotation ignored: the parent becomes T(10, 0) * S(2, 3),
    // so the child origin moves along document +X to (12, 0) with no rotation.
    let scale_only = sample(&two_node_doc(false, true), &base_request()).unwrap();
    approx_matrix(
        node(&scale_only, "body").world,
        parent(10.0, 0.0, 0.0, 2.0, 3.0).mul(local_child(1.0, 0.0, 0.0, 1.0, 1.0)),
    );

    // Neither inherited: the parent's linear part is identity and only its
    // translation remains, so the child origin is (11, 0).
    let neither = sample(&two_node_doc(false, false), &base_request()).unwrap();
    approx_matrix(
        node(&neither, "body").world,
        parent(10.0, 0.0, 0.0, 1.0, 1.0).mul(local_child(1.0, 0.0, 0.0, 1.0, 1.0)),
    );

    // The node's own local rotation and scale still apply in every case.
    let mut with_local = two_node_doc(false, false);
    with_local.skeleton.nodes[1].local = trs(1.0, 0.0, 0.25, 4.0, 5.0);
    with_local.validate().unwrap();
    let sampled = sample(&with_local, &base_request()).unwrap();
    approx_matrix(
        node(&sampled, "body").world,
        parent(10.0, 0.0, 0.0, 1.0, 1.0).mul(local_child(1.0, 0.0, 0.25, 4.0, 5.0)),
    );
}

#[test]
fn nested_nodes_inherit_only_their_own_filtered_parent() {
    // root: uniform scale 2, then mid drops rotation inheritance but keeps
    // scale, and leaf inherits everything from the filtered mid world.
    let mut doc = fixture();
    doc.skeleton.nodes[0].local = trs(0.0, 0.0, 0.0, 2.0, 2.0);
    doc.skeleton.nodes[1].local = trs(1.0, 0.0, std::f64::consts::FRAC_PI_4, 1.0, 1.0);
    doc.skeleton.nodes[1].inherit_rotation = false;
    doc.skeleton.nodes[1].inherit_scale = true;
    doc.skeleton.nodes[2].parent = Some("body".into());
    doc.skeleton.nodes[2].local = trs(1.0, 0.0, 0.0, 1.0, 1.0);
    doc.validate().expect("three-level rig validates");

    let sampled = sample(&doc, &base_request()).unwrap();
    // mid = T(0,0) * S(2,2) * T(1,0) * R(45) => origin (2, 0), rotation 45.
    let mid_local = local_child(1.0, 0.0, std::f64::consts::FRAC_PI_4, 1.0, 1.0);
    let mid_world = parent(0.0, 0.0, 0.0, 2.0, 2.0).mul(mid_local);
    approx_matrix(node(&sampled, "body").world, mid_world);
    let mid = node(&sampled, "body");
    approx(mid.world.tx, 2.0);
    approx(mid.world.ty, 0.0);
    approx(
        mid.world.m21.atan2(mid.world.m11),
        std::f64::consts::FRAC_PI_4,
    );

    // leaf fully inherits mid: world = mid_world * T(1, 0).
    approx_matrix(
        node(&sampled, "arm").world,
        mid_world.mul(local_child(1.0, 0.0, 0.0, 1.0, 1.0)),
    );
}

#[test]
fn reflected_and_nonuniform_scale_follow_the_same_decomposition() {
    // Quarter turn with a reflected, non-uniform scale: determinant -6.
    let mut doc = fixture();
    doc.skeleton.nodes[0].local = trs(0.0, 0.0, std::f64::consts::FRAC_PI_2, 2.0, -3.0);
    doc.skeleton.nodes[1].parent = Some("root".into());
    doc.skeleton.nodes[1].local = trs(1.0, 0.0, 0.0, 1.0, 1.0);
    doc.validate().unwrap();

    // Full inheritance keeps the reflection.
    let full = sample(&doc, &base_request()).unwrap();
    let full_world = node(&full, "body").world;
    approx(
        full_world.m11 * full_world.m22 - full_world.m12 * full_world.m21,
        -6.0,
    );

    // Dropping rotation keeps the reflected scale on document axes.
    doc.skeleton.nodes[1].inherit_rotation = false;
    let no_rotation = sample(&doc, &base_request()).unwrap();
    let no_rotation_world = node(&no_rotation, "body").world;
    approx(
        no_rotation_world.m11 * no_rotation_world.m22
            - no_rotation_world.m12 * no_rotation_world.m21,
        -6.0,
    );
    approx(no_rotation_world.m11, 2.0);
    approx(no_rotation_world.m22, -3.0);
    approx(no_rotation_world.tx, 2.0);
    approx(no_rotation_world.ty, 0.0);

    // Dropping scale drops the reflection but keeps the quarter-turn rotation.
    doc.skeleton.nodes[1].inherit_rotation = true;
    doc.skeleton.nodes[1].inherit_scale = false;
    let no_scale = sample(&doc, &base_request()).unwrap();
    let no_scale_world = node(&no_scale, "body").world;
    approx(
        no_scale_world.m11 * no_scale_world.m22 - no_scale_world.m12 * no_scale_world.m21,
        1.0,
    );
    approx(no_scale_world.tx, 0.0);
    approx(no_scale_world.ty, 1.0);

    // Dropping both yields a pure translation.
    doc.skeleton.nodes[1].inherit_rotation = false;
    doc.skeleton.nodes[1].inherit_scale = false;
    let neither = sample(&doc, &base_request()).unwrap();
    approx_matrix(
        node(&neither, "body").world,
        local_child(1.0, 0.0, 0.0, 1.0, 1.0),
    );
}

#[test]
fn degenerate_zero_scale_parents_stay_finite() {
    for (inherit_rotation, inherit_scale) in
        [(true, true), (true, false), (false, true), (false, false)]
    {
        let mut doc = fixture();
        doc.skeleton.nodes[0].local = trs(3.0, -4.0, 0.7, 0.0, 0.0);
        doc.skeleton.nodes[1].parent = Some("root".into());
        doc.skeleton.nodes[1].local = trs(1.0, 2.0, 0.3, 1.5, 2.5);
        doc.skeleton.nodes[1].inherit_rotation = inherit_rotation;
        doc.skeleton.nodes[1].inherit_scale = inherit_scale;
        doc.validate().expect("zero-scale rig validates");

        let sampled = sample(&doc, &base_request()).unwrap();
        for node in &sampled.nodes {
            assert!(
                node.world.is_finite(),
                "world must stay finite for flags ({inherit_rotation}, {inherit_scale}): {:?}",
                node.world
            );
        }
        // The singular parent's linear part is zero, so a child that still
        // inherits the (zero) scale sits exactly on the parent origin; a child
        // that drops scale keeps only the parent translation and adds its own
        // local translation in document axes.
        let child = node(&sampled, "body");
        let expected_x = if inherit_scale { 3.0 } else { 4.0 };
        let expected_y = if inherit_scale { -4.0 } else { -2.0 };
        approx(child.world.tx, expected_x);
        approx(child.world.ty, expected_y);
    }
}

#[test]
fn legacy_documents_default_to_full_inheritance_and_round_trip() {
    let doc = AnimDocument::from_ron(FIXTURE_RON).expect("legacy fixture parses");
    for node in &doc.skeleton.nodes {
        assert!(node.inherit_rotation);
        assert!(node.inherit_scale);
    }
    // Defaults stay omitted from serialization so legacy documents round-trip
    // byte-compatibly.
    let ron = doc.to_ron().expect("RON serialization");
    assert!(!ron.contains("inherit_rotation"));
    assert!(!ron.contains("inherit_scale"));
    assert_eq!(AnimDocument::from_ron(&ron).unwrap(), doc);

    // Explicit opt-out survives both encodings.
    let mut opted_out = fixture();
    opted_out.skeleton.nodes[1].inherit_rotation = false;
    opted_out.skeleton.nodes[1].inherit_scale = false;
    opted_out.validate().unwrap();
    let ron = opted_out.to_ron().unwrap();
    assert!(ron.contains("inherit_rotation: false"));
    assert!(ron.contains("inherit_scale: false"));
    assert_eq!(AnimDocument::from_ron(&ron).unwrap(), opted_out);
    let json = opted_out.to_json().unwrap();
    assert!(json.contains("\"inherit_rotation\": false"));
    assert!(json.contains("\"inherit_scale\": false"));
    assert_eq!(AnimDocument::from_json(&json).unwrap(), opted_out);
}
