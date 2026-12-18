//! Native checks for the recipe the browser host renders.
//!
//! The browser harness only sees integer counts from the same shared frame
//! builder, so this test asserts those counts against the real example project
//! on the host without a device, a browser or a serialized mesh.

use std::path::Path;

use avengine_animator_render::{Frame, Geometry};
use avengine_animator_schema::AnimDocument;
use avengine_animator_wasm_render::recipe::{
    self, CLEAR, CLEAR_RGBA8, INSTANCE_SCALE, INSTANCES, TARGET_HEIGHT, TARGET_WIDTH,
};

fn fabric_document() -> AnimDocument {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../examples/fabric")
        .join("animator.ron");
    let source = std::fs::read_to_string(&path).expect("read examples/fabric/animator.ron");
    let document = AnimDocument::from_ron(&source).expect("parse examples/fabric/animator.ron");
    document.validate().expect("validate the fabric document");
    document
}

/// The recipe targets the same two-halves frame the native host receipt uses.
#[test]
fn recipe_matches_the_native_host_frame() {
    assert_eq!((TARGET_WIDTH, TARGET_HEIGHT), (320, 160));
    assert_eq!(CLEAR_RGBA8, [10, 13, 18, 255]);
    assert!((CLEAR[0] - 10.0 / 255.0).abs() < f64::EPSILON);
    assert_eq!(INSTANCE_SCALE, 0.4);
    assert_eq!(INSTANCES[0].clip, "breeze");
    assert_eq!(INSTANCES[1].clip, "gust");
    assert_eq!(INSTANCES[0].origin_px, [80.0, 100.0]);
    assert_eq!(INSTANCES[1].origin_px, [240.0, 100.0]);
}

/// Each recipe instance draws one untextured quad and one textured triangle mesh.
#[test]
fn recipe_frames_draw_one_quad_and_one_mesh_each() {
    let document = fabric_document();
    let mut total = recipe::GeometryCounts::default();
    for instance in INSTANCES {
        let frame: Frame = recipe::frame(&document, instance).expect("frame for the fabric clip");
        let counts = recipe::geometry_counts(&frame.list);
        assert_eq!(counts.items, 2, "{} items", instance.clip);
        assert_eq!(counts.quads, 1, "{} quads", instance.clip);
        assert_eq!(counts.meshes, 1, "{} meshes", instance.clip);
        assert!(counts.mesh_vertices > 0, "{} vertices", instance.clip);
        assert!(
            counts.mesh_indices.is_multiple_of(3),
            "{} triangles",
            instance.clip
        );
        assert_eq!(
            counts.mesh_indices,
            frame
                .list
                .items
                .iter()
                .filter_map(|item| match &item.geometry {
                    Geometry::Mesh { indices, .. } => Some(indices.len() as u32),
                    Geometry::Quad { .. } => None,
                })
                .sum::<u32>(),
            "{} index count",
            instance.clip
        );
        total.items += counts.items;
        total.quads += counts.quads;
        total.meshes += counts.meshes;
        total.mesh_vertices += counts.mesh_vertices;
        total.mesh_indices += counts.mesh_indices;
    }
    assert_eq!(total.items, 4);
    assert_eq!(total.quads, 2);
    assert_eq!(total.meshes, 2);
    assert!(total.mesh_vertices > 0);
    assert!(total.mesh_indices > 0);
}

/// The two clips differ, so the two halves cannot be the same pixels.
#[test]
fn recipe_clips_are_different_frames() {
    let document = fabric_document();
    let left = recipe::frame(&document, INSTANCES[0]).expect("breeze frame");
    let right = recipe::frame(&document, INSTANCES[1]).expect("gust frame");
    let left_mesh = recipe::geometry_counts(&left.list).mesh_vertices;
    let right_mesh = recipe::geometry_counts(&right.list).mesh_vertices;
    assert!(left_mesh > 0 && right_mesh > 0);
    assert!(
        left.list.items != right.list.items || left_mesh != right_mesh,
        "the two sampled clips produce different draw lists"
    );
}

/// A document without a skin is reported, never silently drawn empty.
#[test]
fn recipe_reports_a_document_without_a_skin() {
    let document = fabric_document();
    let mut bare = document;
    bare.skins.clear();
    let error = recipe::frame(&bare, INSTANCES[0]).expect_err("no skin is an error");
    assert_eq!(error, "the project has no skin");
}
