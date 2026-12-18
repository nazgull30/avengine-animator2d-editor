//! Sheared affine geometry in the shared draw list.
//!
//! The browser WebGPU/WebGL2 hosts, the native render host and the editor's
//! exporter all present one `DrawList` built from a runtime `Sample`. A joint
//! with authored X/Y shear maps its children, its sprite attachments and its
//! weighted mesh vertices through a matrix whose linear part is not a pure
//! rotation-plus-scale, so these checks compare the emitted presentation pixels
//! with independently evaluated affine coordinates rather than with a
//! bounding-box approximation.
//!
//! Expected document points are evaluated from `T * R * Sh * S` by hand: the
//! root rest is `(x, y) -> (10 - y, 2x - 4)`, the arm adds its own local
//! transform, and the weighted vertices are the 0.25/0.75 and 0.75/0.25 weighted
//! skin of `W_pose * inverse(W_rest)`.

use avengine_animator_render::{DrawList, Geometry, Presentation};
use avengine_animator_runtime::{Affine2, SampleRequest, mesh_drawables, sample, skin_mesh_slot};
use avengine_animator_schema::{AnimDocument, Vec2};

const SHEARED_RON: &str = r#"(
    schema_version: 2,
    name: "shear_render",
    units: (pixels_per_unit: 1.0),
    skeleton: (
        nodes: [
            (
                id: "root",
                name: "Root",
                parent: None,
                rest: (
                    translation: (x: 10.0, y: -4.0),
                    rotation_rad: 1.5707963267948966,
                    scale: (x: 2.0, y: 1.0),
                ),
                local: (
                    translation: (x: 10.0, y: -4.0),
                    rotation_rad: 1.5707963267948966,
                    scale: (x: 2.0, y: 1.0),
                    shear: (x: 0.3, y: -0.2),
                ),
                length: None,
            ),
            (
                id: "arm",
                name: "Arm",
                parent: Some("root"),
                rest: (
                    translation: (x: 3.0, y: 1.0),
                    rotation_rad: -1.5707963267948966,
                    scale: (x: 1.0, y: 2.0),
                ),
                local: (
                    translation: (x: 3.0, y: 1.0),
                    rotation_rad: -1.5707963267948966,
                    scale: (x: 1.0, y: 2.0),
                    shear: (x: -0.15, y: 0.4),
                ),
                length: None,
            ),
        ],
    ),
    slots: [
        (
            id: "body",
            name: "Body",
            bone: "arm",
            layer: "base",
            default_attachment: Some("skin"),
            draw_order: 0,
        ),
        (
            id: "banner",
            name: "Banner",
            bone: "arm",
            layer: "base",
            default_attachment: Some("banner_rect"),
            draw_order: 1,
        ),
    ],
    skins: [(
        id: "default",
        name: "Default",
        slots: [
            (
                slot: "body",
                attachments: [(
                    id: "skin",
                    name: "Skin",
                    pivot: (
                        offset: (x: 1.0, y: -2.0),
                        rotation_rad: 1.5707963267948966,
                    ),
                    kind: (
                        kind: "mesh",
                        asset: "hero",
                        region: None,
                        vertices: [
                            (x: 0.0, y: 0.0),
                            (x: 1.0, y: 0.0),
                            (x: 0.0, y: 1.0),
                        ],
                        uvs: [
                            (x: 0.0, y: 0.0),
                            (x: 1.0, y: 0.0),
                            (x: 0.0, y: 1.0),
                        ],
                        triangles: [[0, 1, 2]],
                        bone_influences: [
                            (bone: "root", weights: [0.25, 0.5, 0.75]),
                            (bone: "arm", weights: [0.75, 0.5, 0.25]),
                        ],
                    ),
                )],
            ),
            (
                slot: "banner",
                attachments: [(
                    id: "banner_rect",
                    name: "Banner Rect",
                    pivot: (
                        offset: (x: 1.0, y: 0.0),
                        rotation_rad: 0.0,
                    ),
                    kind: (kind: "rect", size: (x: 4.0, y: 2.0)),
                )],
            ),
        ],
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

// Skinned document points under the sheared pose, from `W_pose * inverse(W_rest)`.
const SHEARED_MESH_POINTS: [(f64, f64); 3] = [(10.17, -5.535), (10.63, -1.645), (8.75, -5.745)];
// Unsheared control still binds at the rest points `(10 - y, 4x - 6)`.
const REST_MESH_POINTS: [(f64, f64); 3] = [(10.0, -6.0), (10.0, -2.0), (9.0, -6.0)];
// Banner corners `(±2, ±1)` under the sheared arm attachment matrix.
const SHEARED_CORNERS: [(f64, f64); 4] = [
    (8.54, -2.29),
    (13.18, -0.29),
    (14.18, 7.89),
    (9.54, 5.89),
];

fn presentation() -> Presentation {
    Presentation::new(1.0, 3.0, [40.0, 20.0], 240.0)
}

fn document() -> AnimDocument {
    AnimDocument::from_ron(SHEARED_RON).expect("sheared fixture validates")
}

fn unsheared() -> AnimDocument {
    let mut doc = document();
    for node in &mut doc.skeleton.nodes {
        node.local.shear = Vec2::ZERO;
    }
    doc.validate().expect("unsheared control validates");
    doc
}

/// A control with no rotation either, so its linear part is exactly diagonal.
/// A 90-degree rotation leaves ~1e-16 off-diagonal residue, which is real
/// floating point but not what the axis-aligned quad fast path is about.
fn axis_aligned() -> AnimDocument {
    let mut doc = unsheared();
    for node in &mut doc.skeleton.nodes {
        node.rest.rotation_rad = 0.0;
        node.local.rotation_rad = 0.0;
    }
    doc.validate().expect("axis-aligned control validates");
    doc
}

fn sampled(doc: &AnimDocument) -> avengine_animator_runtime::Sample {
    sample(
        doc,
        &SampleRequest {
            clip: None,
            pose: None,
            skin: "default".into(),
            time_s: 0.0,
        },
    )
    .expect("fixture samples")
}

fn list(doc: &AnimDocument) -> DrawList {
    let sampled = sampled(doc);
    let meshes = mesh_drawables(doc, &sampled).expect("meshes resolve");
    DrawList::from_sample(&sampled, &meshes, presentation()).expect("draw list builds")
}

fn close(actual: f64, expected: f64, message: &str) {
    assert!(
        (actual - expected).abs() < 1e-4,
        "{message}: expected {expected}, got {actual}"
    );
}

fn assert_points(actual: &[Vec2], expected: &[(f64, f64)]) {
    assert_eq!(actual.len(), expected.len());
    for (index, (point, (x, y))) in actual.iter().zip(expected).enumerate() {
        assert!(
            (point.x - x).abs() < 1e-9 && (point.y - y).abs() < 1e-9,
            "mesh vertex {index}: expected ({x}, {y}), got {point:?}"
        );
    }
}

#[test]
fn sheared_rect_becomes_a_skewed_triangle_mesh_at_affine_corners() {
    let doc = document();
    let sampled = sampled(&doc);
    let banner = sampled
        .drawables
        .iter()
        .find(|drawable| drawable.attachment_id.as_str() == "banner_rect")
        .expect("banner is drawn");
    let item = list(&doc)
        .items
        .into_iter()
        .find(|item| item.attachment.as_str() == "banner_rect")
        .expect("banner item");

    // A sheared attachment cannot be an axis-aligned quad: it becomes the four
    // transformed corners, so the sprite keeps its slant on every backend.
    let Geometry::Mesh { positions_px, .. } = &item.geometry else {
        panic!("a sheared rect must become a triangle mesh, got {:?}", item.geometry);
    };
    assert_eq!(positions_px.len(), 4);
    let half = Vec2::new(2.0, 1.0);
    let corners = [
        Vec2::new(-half.x, -half.y),
        Vec2::new(half.x, -half.y),
        Vec2::new(half.x, half.y),
        Vec2::new(-half.x, half.y),
    ];
    for (index, ((x, y), corner)) in SHEARED_CORNERS.iter().zip(corners).enumerate() {
        let expected = presentation().to_pixels(banner.attachment_world.transform_point(corner));
        close(f64::from(positions_px[index][0]), f64::from(expected[0]), "corner x");
        close(f64::from(positions_px[index][1]), f64::from(expected[1]), "corner y");
        // The independent hand evaluation agrees with the sampled matrix.
        let independent = presentation().to_pixels(Vec2::new(*x, *y));
        close(f64::from(positions_px[index][0]), f64::from(independent[0]), "independent x");
        close(f64::from(positions_px[index][1]), f64::from(independent[1]), "independent y");
    }
    // Bottom and top edges are not horizontal, unlike an unsheared quad.
    assert!(positions_px[1][1] != positions_px[0][1]);
}

#[test]
fn axis_aligned_control_keeps_a_positive_quad() {
    let doc = axis_aligned();
    let sampled = sampled(&doc);
    let banner = sampled
        .drawables
        .iter()
        .find(|drawable| drawable.attachment_id.as_str() == "banner_rect")
        .expect("banner is drawn");
    let item = list(&doc)
        .items
        .into_iter()
        .find(|item| item.attachment.as_str() == "banner_rect")
        .expect("banner item");
    let Geometry::Quad {
        center_px, size_px, ..
    } = &item.geometry
    else {
        panic!(
            "an unsheared rect stays a quad, got {:?} for {:?}",
            item.geometry, banner.attachment_world
        );
    };
    let expected = presentation().to_pixels(banner.attachment_world.transform_point(Vec2::ZERO));
    close(f64::from(center_px[0]), f64::from(expected[0]), "quad centre x");
    close(f64::from(center_px[1]), f64::from(expected[1]), "quad centre y");
    // Without rotation or shear the arm world linear part is `(x: 2, y: 2)`,
    // so a 4x2 rect is `4 * 2 * 3` by `2 * 2 * 3` presentation pixels.
    close(f64::from(size_px[0]), 4.0 * 2.0 * 3.0, "quad width");
    close(f64::from(size_px[1]), 2.0 * 2.0 * 3.0, "quad height");
}

#[test]
fn children_inherit_exact_shear_and_the_weighted_mesh_follows_it() {
    let doc = document();
    let sampled = sampled(&doc);
    let root = sampled
        .nodes
        .iter()
        .find(|node| node.id.as_str() == "root")
        .expect("root sampled");
    let arm = sampled
        .nodes
        .iter()
        .find(|node| node.id.as_str() == "arm")
        .expect("arm sampled");
    let mut expected = Affine2 {
        m11: 0.0,
        m12: -1.0,
        m21: 2.0,
        m22: 0.0,
        tx: 10.0,
        ty: -4.0,
    };
    // `T * R * Sh * S` for the root pose, evaluated by hand.
    expected.m11 = 0.4;
    expected.m12 = -1.0;
    expected.m21 = 2.0;
    expected.m22 = 0.3;
    for (name, actual, wanted) in [
        ("m11", root.world.m11, expected.m11),
        ("m12", root.world.m12, expected.m12),
        ("m21", root.world.m21, expected.m21),
        ("m22", root.world.m22, expected.m22),
    ] {
        close(actual, wanted, name);
    }
    // The child composes the full parent matrix rather than a TRS rebuild.
    let arm_local = Affine2 {
        m11: 0.4,
        m12: 2.0,
        m21: -1.0,
        m22: 0.3,
        tx: 3.0,
        ty: 1.0,
    };
    let composed = expected.mul(arm_local);
    for (name, actual, wanted) in [
        ("m11", arm.world.m11, composed.m11),
        ("m12", arm.world.m12, composed.m12),
        ("m21", arm.world.m21, composed.m21),
        ("m22", arm.world.m22, composed.m22),
        ("tx", arm.world.tx, composed.tx),
        ("ty", arm.world.ty, composed.ty),
    ] {
        close(actual, wanted, &format!("child {name}"));
    }

    // The weighted mesh binds through the sheared world matrices, so its
    // vertices are the exact skin of the rest points.
    let skin = skin_mesh_slot(&doc, &sampled, &"body".into()).expect("mesh slot binds");
    assert_points(&skin, &SHEARED_MESH_POINTS);

    // Both attachment worlds share the sheared linear part, so a sprite and a
    // weighted mesh child draw under the same affine coordinates.
    let banner = sampled
        .drawables
        .iter()
        .find(|drawable| drawable.attachment_id.as_str() == "banner_rect")
        .expect("banner is drawn");
    assert_eq!(
        [banner.attachment_world.m11, banner.attachment_world.m21],
        [arm.world.m11, arm.world.m21],
        "pivot does not change the inherited X axis"
    );

    let item = list(&doc)
        .items
        .into_iter()
        .find(|item| item.attachment.as_str() == "skin")
        .expect("mesh item");
    let Geometry::Mesh { positions_px, .. } = &item.geometry else {
        panic!("a weighted mesh is a triangle mesh");
    };
    for (index, point) in skin.iter().enumerate() {
        let expected = presentation().to_pixels(*point);
        close(f64::from(positions_px[index][0]), f64::from(expected[0]), "mesh px x");
        close(f64::from(positions_px[index][1]), f64::from(expected[1]), "mesh px y");
    }

    // Control: without shear the same mesh binds at the rest points.
    let flat = unsheared();
    let flat_sample = crate::sampled(&flat);
    let flat_skin = skin_mesh_slot(&flat, &flat_sample, &"body".into()).expect("mesh binds");
    assert_points(&flat_skin, &REST_MESH_POINTS);
}
