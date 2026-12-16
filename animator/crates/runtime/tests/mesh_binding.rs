//! Rest-pose binding contract for weighted mesh attachments.
//!
//! `Node::rest` is the bind-pose local transform; `Node::local` is only the
//! default sampled pose. `runtime::sample` uses the latter (overridden by named
//! poses and clips), while the production `skin_mesh_slot` helper resolves the
//! bind pose from `Node::rest` and skins against the real sampled world
//! matrices. Expected coordinates below are computed independently from the
//! fixture's simple 90-degree transforms rather than from helper algebra.

use avengine_animator_runtime::{SampleRequest, sample, skin_mesh_slot};
use avengine_animator_schema::{
    AnimDocument, AttachmentKind, MeshBoneInfluence, Transform2d, Vec2,
};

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
                    translation: (x: 10.0, y: -4.0),
                    rotation_rad: 1.5707963267948966,
                    scale: (x: 2.0, y: 1.0),
                ),
                local: (
                    translation: (x: -2.0, y: 5.0),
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
                    translation: (x: 3.0, y: 1.0),
                    rotation_rad: -1.5707963267948966,
                    scale: (x: 1.0, y: 2.0),
                ),
                local: (
                    translation: (x: 1.0, y: 1.0),
                    rotation_rad: 0.0,
                    scale: (x: 2.0, y: 1.0),
                ),
                length: None,
            ),
        ],
    ),
    poses: [(
        id: "rest",
        name: "Rest",
        nodes: [
            (
                node: "root",
                transform: (
                    translation: (x: 10.0, y: -4.0),
                    rotation_rad: 1.5707963267948966,
                    scale: (x: 2.0, y: 1.0),
                ),
            ),
            (
                node: "arm",
                transform: (
                    translation: (x: 3.0, y: 1.0),
                    rotation_rad: -1.5707963267948966,
                    scale: (x: 1.0, y: 2.0),
                ),
            ),
        ],
    )],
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

// Rest document points: A_rest maps (x, y) to (10 - y, 4x - 6).
const REST_POINTS: [(f64, f64); 3] = [(10.0, -6.0), (10.0, -2.0), (9.0, -6.0)];

// Non-rest default local pose points, independently evaluated from the
// two weighted bone matrices and the 0.25/0.75, 0.5/0.5, 0.75/0.25 weights.
const LOCAL_POSE_POINTS: [(f64, f64); 3] = [(0.0, 4.25), (0.0, 5.0), (-2.5, 5.5)];

fn fixture() -> AnimDocument {
    AnimDocument::from_ron(TWO_BONE_MESH_RON).expect("weighted mesh fixture validates")
}

fn request(pose: Option<&str>) -> SampleRequest {
    SampleRequest {
        clip: None,
        pose: pose.map(Into::into),
        skin: "default".into(),
        time_s: 0.0,
    }
}

fn skin_vertices(doc: &AnimDocument, pose: Option<&str>) -> Vec<Vec2> {
    let sample = sample(doc, &request(pose)).expect("fixture samples");
    skin_mesh_slot(doc, &sample, &"body".into()).expect("mesh slot binds")
}

fn assert_points(actual: &[Vec2], expected: &[(f64, f64)]) {
    assert_eq!(actual.len(), expected.len());
    for (index, (actual, (x, y))) in actual.iter().zip(expected).enumerate() {
        assert!(
            (actual.x - x).abs() < 1e-9 && (actual.y - y).abs() < 1e-9,
            "vertex {index}: expected ({x}, {y}), got {actual:?}"
        );
    }
}

fn influences_mut(doc: &mut AnimDocument) -> &mut Vec<MeshBoneInfluence> {
    let AttachmentKind::Mesh {
        bone_influences, ..
    } = &mut doc.skins[0].slots[0].attachments[0].kind
    else {
        panic!("fixture attachment is a mesh");
    };
    bone_influences
}

#[test]
fn bind_pose_uses_node_rest_and_preserves_independently_known_points() {
    let doc = fixture();
    for node in &doc.skeleton.nodes {
        assert_ne!(
            node.local, node.rest,
            "fixture must distinguish default local from bind rest"
        );
    }

    // The named "rest" pose feeds Node::rest into real runtime::sample output.
    let vertices = skin_vertices(&doc, Some("rest"));
    assert_points(&vertices, &REST_POINTS);
}

#[test]
fn non_rest_control_detects_wrong_inverse_or_bone_selection() {
    let doc = fixture();
    let rest = skin_vertices(&doc, Some("rest"));
    let local = skin_vertices(&doc, None);

    assert_points(&rest, &REST_POINTS);
    assert_points(&local, &LOCAL_POSE_POINTS);
    assert_ne!(local, rest);
    // A swapped inverse (`W_rest * inverse(W_pose)`), an ignored bind inverse,
    // or selecting only one bone's matrix changes these non-rest coordinates.
}

#[test]
fn singular_binds_are_skipped_without_poisoning_vertices() {
    // Both bones become singular through the root bind scale.
    let mut all_singular = fixture();
    all_singular.skeleton.nodes[0].rest = Transform2d {
        translation: Vec2::new(10.0, -4.0),
        rotation_rad: 1.5707963267948966,
        scale: Vec2::new(0.0, 1.0),
    };
    let fallback = skin_vertices(&all_singular, Some("rest"));
    assert!(
        fallback.iter().all(|point| point.is_finite()),
        "singular binds must stay finite"
    );
    // A_rest maps to (10 - y, -4), and with no usable influence each vertex
    // falls back to its rest document point.
    assert_points(&fallback, &[(10.0, -4.0), (10.0, -4.0), (9.0, -4.0)]);

    // Only the arm bind is singular: the root influence still deforms, while
    // the arm influence is skipped instead of producing NaN.
    let mut arm_singular = fixture();
    arm_singular.skeleton.nodes[1].rest = Transform2d {
        translation: Vec2::new(3.0, 1.0),
        rotation_rad: -1.5707963267948966,
        scale: Vec2::new(0.0, 2.0),
    };
    let partial = skin_vertices(&arm_singular, Some("rest"));
    assert!(partial.iter().all(|point| point.is_finite()));
    assert_points(&partial, &[(2.25, -1.5), (4.5, -1.0), (6.75, -4.5)]);
}

#[test]
fn nonfinite_weights_are_skipped_and_fall_back_to_rest_points() {
    let mut doc = fixture();
    let influences = influences_mut(&mut doc);
    influences[0].weights[0] = f64::NAN;
    influences[1].weights[0] = f64::INFINITY;

    let vertices = skin_vertices(&doc, Some("rest"));
    assert!(vertices.iter().all(|point| point.is_finite()));
    assert_points(&vertices, &REST_POINTS);
}

#[test]
fn unweighted_mesh_keeps_rigid_sampled_attachment_transform() {
    let mut doc = fixture();
    influences_mut(&mut doc).clear();

    // A_pose for the local pose maps (x, y) to (1 - 2y, x + 4).
    let vertices = skin_vertices(&doc, None);
    assert_points(&vertices, &[(1.0, 4.0), (1.0, 5.0), (-1.0, 4.0)]);
}
