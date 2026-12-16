//! Rest-pose binding contract for weighted mesh attachments.
//!
//! The schema stores only rest-pose data. Skinning later computes each bone's
//! matrix as `W_pose(bone) * inverse(W_rest(bone))`. This test fixes the
//! contract at rest: even with two non-identity rest-bone transforms and
//! non-unit weights, every per-bone matrix is identity and a weighted vertex
//! stays exactly at its rest document point.

use avengine_animator_runtime::Affine2;
use avengine_animator_schema::{AnimDocument, AttachmentKind, Vec2};

const TWO_BONE_MESH_RON: &str = r#"(
    schema_version: 2,
    name: "mesh_binding",
    units: (pixels_per_unit: 1.0),
    skeleton: (
        nodes: [
            (
                id: "root",
                name: "Root",
                parent: None,
                rest: (
                    translation: (x: 4.0, y: -2.0),
                    rotation_rad: 0.35,
                    scale: (x: 1.5, y: 0.75),
                ),
                local: (
                    translation: (x: 0.0, y: 0.0),
                    rotation_rad: 0.0,
                    scale: (x: 1.0, y: 1.0),
                ),
                length: None,
            ),
            (
                id: "arm",
                name: "Arm",
                parent: Some("root"),
                rest: (
                    translation: (x: 2.0, y: 1.0),
                    rotation_rad: -0.4,
                    scale: (x: 1.25, y: 2.0),
                ),
                local: (
                    translation: (x: 0.0, y: 0.0),
                    rotation_rad: 0.0,
                    scale: (x: 1.0, y: 1.0),
                ),
                length: None,
            ),
        ],
    ),
    slots: [(
        id: "body",
        name: "Body",
        bone: "root",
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
                pivot: (
                    offset: (x: 1.0, y: -1.0),
                    rotation_rad: 0.2,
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

fn rest_world(doc: &AnimDocument, node_id: &str) -> Affine2 {
    let index = doc
        .skeleton
        .nodes
        .iter()
        .position(|node| node.id.as_str() == node_id)
        .expect("skeleton node exists");
    let node = &doc.skeleton.nodes[index];
    let local = Affine2::from_transform(node.rest);
    match &node.parent {
        Some(parent) => rest_world(doc, parent.as_str()).mul(local),
        None => local,
    }
}

fn inverse(matrix: Affine2) -> Affine2 {
    let determinant = matrix.m11 * matrix.m22 - matrix.m12 * matrix.m21;
    assert!(determinant.is_finite() && determinant != 0.0);
    let scale = 1.0 / determinant;
    Affine2 {
        m11: matrix.m22 * scale,
        m12: -matrix.m12 * scale,
        m21: -matrix.m21 * scale,
        m22: matrix.m11 * scale,
        tx: (matrix.m12 * matrix.ty - matrix.m22 * matrix.tx) * scale,
        ty: (matrix.m21 * matrix.tx - matrix.m11 * matrix.ty) * scale,
    }
}

fn assert_close(actual: Vec2, expected: Vec2) {
    assert!(
        (actual.x - expected.x).abs() < 1e-9 && (actual.y - expected.y).abs() < 1e-9,
        "expected {expected:?}, got {actual:?}"
    );
}

#[test]
fn rest_pose_leaves_a_two_bone_weighted_vertex_stationary() {
    let doc = AnimDocument::from_ron(TWO_BONE_MESH_RON).expect("weighted mesh document validates");
    let slot = &doc.slots[0];
    let attachment = &doc.skins[0].slots[0].attachments[0];
    let AttachmentKind::Mesh {
        vertices,
        bone_influences,
        ..
    } = &attachment.kind
    else {
        panic!("expected a mesh attachment");
    };
    assert_eq!(bone_influences.len(), 2);

    let root_rest = rest_world(&doc, slot.bone.as_str());
    let arm_rest = rest_world(&doc, "arm");
    assert_ne!(root_rest, Affine2::IDENTITY);
    assert_ne!(arm_rest, Affine2::IDENTITY);

    let attachment_rest = root_rest.mul(Affine2::from_pivot(attachment.pivot));
    let mut rest_points = Vec::new();
    for (vertex_index, vertex) in vertices.iter().enumerate() {
        let rest_point = attachment_rest.transform_point(*vertex);
        assert_ne!(
            rest_point, *vertex,
            "vertex must actually move into document space"
        );

        // Rest pose means W_pose == W_rest, so each skin matrix is identity.
        let mut skinned = Vec2::ZERO;
        for influence in bone_influences {
            let bone_rest = rest_world(&doc, influence.bone.as_str());
            let skin = bone_rest.mul(inverse(bone_rest));
            let moved = skin.transform_point(rest_point);
            assert_close(moved, rest_point);
            let weight = influence.weights[vertex_index];
            skinned.x += weight * moved.x;
            skinned.y += weight * moved.y;
        }
        assert_close(skinned, rest_point);
        rest_points.push(rest_point);
    }

    // Every vertex is genuinely blended across both bones.
    assert_eq!(rest_points.len(), 3);
    for vertex_index in 0..vertices.len() {
        let total: f64 = bone_influences
            .iter()
            .map(|influence| influence.weights[vertex_index])
            .sum();
        assert!((total - 1.0).abs() < 1e-12);
    }
}
