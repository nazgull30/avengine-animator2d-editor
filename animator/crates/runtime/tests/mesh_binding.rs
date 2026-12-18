//! Rest-pose binding contract for weighted mesh attachments.
//!
//! `Node::rest` is the bind-pose local transform; `Node::local` is only the
//! default sampled pose. `runtime::sample` uses the latter (overridden by named
//! poses and clips), while the production `skin_mesh_slot` helper resolves the
//! bind pose from `Node::rest` and skins against the real sampled world
//! matrices. Expected coordinates below are computed independently from the
//! fixture's simple 90-degree transforms rather than from helper algebra.

use avengine_animator_runtime::{
    MeshBindingError, SampleRequest, mesh_drawables, sample, skin_mesh_slot,
};
use avengine_animator_schema::{
    AnimDocument, AttachmentKind, Clip, Interpolation, MeshBoneInfluence, NodeTransformTrack,
    ScalarKey, Transform2d, Vec2, Vec2Key,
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

// Clip-driven two-bone points. The clip holds each bone's rest rotation and
// scale while linearly interpolating local translations from rest + delta at
// t=0 to rest + delta at t=1. With rest root linear mapping (x, y) -> (-y, 2x),
// root skin displacement is dr and arm skin displacement is dr + (-day, 2*dax).
// At t=0: root delta (2, -1), arm local delta (1, 3), giving arm world
// displacement (2 - 3, -1 + 2) = (-1, 1). Weighting by 0.25/0.75, 0.5/0.5 and
// 0.75/0.25 adds (-0.25, 0.5), (0.5, 0), (1.25, -0.5) to REST_POINTS.
const CLIP_START_POINTS: [(f64, f64); 3] = [(9.75, -5.5), (10.5, -2.0), (10.25, -6.5)];
// At t=0.5 linear keys give root delta (3, 0.5), arm local delta (-0.5, 2), so
// arm world displacement is (3 - 2, 0.5 - 1) = (1, -0.5). Weighted offsets are
// (1.5, -0.25), (2, 0), (2.5, 0.25).
const CLIP_MID_POINTS: [(f64, f64); 3] = [(11.5, -6.25), (12.0, -2.0), (11.5, -5.75)];
// At t=1: root delta (4, 2), arm local delta (-2, 1), giving arm world
// displacement (4 - 1, 2 - 4) = (3, -2). Weighted offsets are
// (3.25, -1), (3.5, 0), (3.75, 1).
const CLIP_END_POINTS: [(f64, f64); 3] = [(13.25, -7.0), (13.5, -2.0), (12.75, -5.0)];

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

fn clip_request(clip: &str, time_s: f64) -> SampleRequest {
    SampleRequest {
        clip: Some(clip.into()),
        pose: None,
        skin: "default".into(),
        time_s,
    }
}

fn scalar_keys(value: f64) -> Vec<ScalarKey> {
    vec![
        ScalarKey {
            time_s: 0.0,
            value,
            interpolation: Interpolation::Linear,
        },
        ScalarKey {
            time_s: 1.0,
            value,
            interpolation: Interpolation::Linear,
        },
    ]
}

fn vec2_keys(start: Vec2, end: Vec2) -> Vec<Vec2Key> {
    vec![
        Vec2Key {
            time_s: 0.0,
            value: start,
            interpolation: Interpolation::Linear,
        },
        Vec2Key {
            time_s: 1.0,
            value: end,
            interpolation: Interpolation::Linear,
        },
    ]
}

fn clip_fixture() -> AnimDocument {
    let mut doc = fixture();
    doc.clips.push(Clip {
        id: "sweep".into(),
        name: "Sweep".into(),
        duration_s: 1.0,
        looping: false,
        mask: None,
        time_map: None,
        transform_tracks: vec![
            NodeTransformTrack {
                node: "root".into(),
                // Rest translation (10, -4) plus (2, -1) -> (4, 2).
                translation: vec2_keys(Vec2::new(12.0, -5.0), Vec2::new(14.0, -2.0)),
                rotation: scalar_keys(std::f64::consts::FRAC_PI_2),
                scale: vec2_keys(Vec2::new(2.0, 1.0), Vec2::new(2.0, 1.0)),
                shear: Vec::new(),
            },
            NodeTransformTrack {
                node: "arm".into(),
                // Rest translation (3, 1) plus (1, 3) -> (-2, 1).
                translation: vec2_keys(Vec2::new(4.0, 4.0), Vec2::new(1.0, 2.0)),
                rotation: scalar_keys(-std::f64::consts::FRAC_PI_2),
                scale: vec2_keys(Vec2::new(1.0, 2.0), Vec2::new(1.0, 2.0)),
                shear: Vec::new(),
            },
        ],
        attachment_tracks: vec![],
        draw_order_tracks: vec![],
        influence_tracks: vec![],
        mesh_deform_tracks: vec![],
        events: vec![],
        color_tracks: Default::default(),
        path_tracks: Default::default(),
    });
    doc.validate().expect("clip fixture validates");
    doc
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
fn clip_drives_two_bone_poses_at_endpoints_and_midpoint() {
    let doc = clip_fixture();
    let cases = [
        (0.0, CLIP_START_POINTS),
        (0.5, CLIP_MID_POINTS),
        (1.0, CLIP_END_POINTS),
    ];
    for (time_s, expected) in cases {
        let sample = sample(&doc, &clip_request("sweep", time_s)).expect("clip samples");
        assert_eq!(sample.time_s, time_s);
        assert_eq!(sample.clip, Some("sweep".into()));
        let vertices = skin_mesh_slot(&doc, &sample, &"body".into()).expect("mesh slot binds");
        assert_points(&vertices, &expected);
    }
    // The clip endpoints and midpoint are all distinct from both the bind pose
    // and each other, so they exercise real sampled pose data.
    assert_ne!(CLIP_START_POINTS, CLIP_END_POINTS);
    assert_ne!(CLIP_START_POINTS, CLIP_MID_POINTS);
    assert_ne!(CLIP_MID_POINTS, CLIP_END_POINTS);
    assert_ne!(CLIP_START_POINTS, REST_POINTS);
}

#[test]
fn reports_slot_errors_and_missing_slot_bone() {
    let doc = fixture();
    let valid_sample = sample(&doc, &request(Some("rest"))).expect("fixture samples");

    assert_eq!(
        skin_mesh_slot(&doc, &valid_sample, &"missing".into()).unwrap_err(),
        MeshBindingError::UnknownSlot {
            slot: "missing".into()
        }
    );

    // A slot with no resolved attachment has no mesh or pivot.
    let mut hidden = fixture();
    hidden.slots[0].default_attachment = None;
    hidden.validate().expect("slot without a default validates");
    let hidden_sample = sample(&hidden, &request(Some("rest"))).expect("hidden slot samples");
    assert_eq!(
        skin_mesh_slot(&hidden, &hidden_sample, &"body".into()).unwrap_err(),
        MeshBindingError::MissingAttachment {
            slot: "body".into()
        }
    );

    // Resolved non-mesh attachments are rejected explicitly.
    let mut rect = fixture();
    rect.skins[0].slots[0].attachments[0].kind = AttachmentKind::Rect {
        size: Vec2::new(1.0, 1.0),
    };
    rect.validate().expect("rect attachment validates");
    let rect_sample = sample(&rect, &request(Some("rest"))).expect("rect slot samples");
    assert_eq!(
        skin_mesh_slot(&rect, &rect_sample, &"body".into()).unwrap_err(),
        MeshBindingError::NotMesh {
            slot: "body".into()
        }
    );

    // Schema validation rejects a missing slot bone, but the runtime helper
    // still reports MissingBone when the document skeleton lacks it.
    let mut missing_bone = doc;
    missing_bone
        .skeleton
        .nodes
        .retain(|node| node.id.as_str() != "arm");
    assert_eq!(
        skin_mesh_slot(&missing_bone, &valid_sample, &"body".into()).unwrap_err(),
        MeshBindingError::MissingBone { node: "arm".into() }
    );
}

#[test]
fn singular_binds_are_skipped_without_poisoning_vertices() {
    // Both bones become singular through the root bind scale.
    let mut all_singular = fixture();
    all_singular.skeleton.nodes[0].rest = Transform2d {
        translation: Vec2::new(10.0, -4.0),
        rotation_rad: 1.5707963267948966,
        scale: Vec2::new(0.0, 1.0),
        shear: Vec2::ZERO,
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
        shear: Vec2::ZERO,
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
    // At the named rest pose the rigid attachment matrix equals A_rest.
    let rest = skin_vertices(&doc, Some("rest"));
    assert_points(&rest, &REST_POINTS);
}

fn kind_mut(doc: &mut AnimDocument) -> &mut AttachmentKind {
    &mut doc.skins[0].slots[0].attachments[0].kind
}

#[test]
fn mesh_drawables_carries_uvs_indices_region_and_skinned_positions() {
    let mut doc = fixture();
    influences_mut(&mut doc).clear();
    // Region is metadata only for geometry, so setting one proves pass-through.
    if let AttachmentKind::Mesh { region, .. } = kind_mut(&mut doc) {
        *region = Some([4, 8, 16, 32]);
    }
    doc.validate().expect("region edit validates");

    let sampled = sample(&doc, &request(None)).expect("fixture samples");
    let draws = mesh_drawables(&doc, &sampled).expect("meshes resolve");
    assert_eq!(draws.len(), 1);
    let draw = &draws[0];
    assert_eq!(draw.slot.as_str(), "body");
    assert_eq!(draw.attachment.as_str(), "skin");
    assert_eq!(draw.layer.as_str(), "base");
    assert_eq!(draw.draw_order, 0);
    assert_eq!(draw.asset.as_str(), "hero");
    assert_eq!(draw.region, Some([4, 8, 16, 32]));
    assert_eq!(
        draw.uvs,
        vec![
            Vec2::new(0.0, 0.0),
            Vec2::new(1.0, 0.0),
            Vec2::new(0.0, 1.0)
        ]
    );
    assert_eq!(draw.indices, vec![0, 1, 2]);
    // Rigid vertices reuse skin_mesh_slot exactly.
    let rigid = skin_mesh_slot(&doc, &sampled, &"body".into()).expect("mesh slot binds");
    assert_eq!(draw.positions, rigid);
    assert_points(&draw.positions, &[(1.0, 4.0), (1.0, 5.0), (-1.0, 4.0)]);

    // The weighted variant of the same attachment reuses the same helper.
    let weighted = fixture();
    let sampled = sample(&weighted, &request(Some("rest"))).expect("fixture samples");
    let draws = mesh_drawables(&weighted, &sampled).expect("meshes resolve");
    assert_eq!(draws.len(), 1);
    assert_points(&draws[0].positions, &REST_POINTS);
    assert_eq!(draws[0].indices, vec![0, 1, 2]);
    assert_eq!(draws[0].region, None);
}

// A keyed X/Y shear on a bone must bend the weighted mesh through the normal
// skinning product, with no mesh deformation key authored at all. The expected
// points are evaluated independently: root and arm poses differ from their bind
// transforms by shear alone, so each skin matrix is `W_pose * inverse(W_rest)`
// and the rest points are weighted 0.25/0.75, 0.5/0.5 and 0.75/0.25.
fn shear_keys(x: f64, y: f64) -> Vec<Vec2Key> {
    vec![Vec2Key {
        time_s: 0.0,
        value: Vec2::new(x, y),
        interpolation: Interpolation::Linear,
    }]
}

fn sheared_clip() -> AnimDocument {
    let mut doc = fixture();
    doc.clips.push(Clip {
        id: "twist".into(),
        name: "Twist".into(),
        duration_s: 1.0,
        looping: false,
        mask: None,
        time_map: None,
        transform_tracks: vec![
            NodeTransformTrack {
                node: "root".into(),
                translation: vec2_keys(Vec2::new(10.0, -4.0), Vec2::new(10.0, -4.0)),
                rotation: scalar_keys(std::f64::consts::FRAC_PI_2),
                scale: vec2_keys(Vec2::new(2.0, 1.0), Vec2::new(2.0, 1.0)),
                shear: shear_keys(0.3, -0.2),
            },
            NodeTransformTrack {
                node: "arm".into(),
                translation: vec2_keys(Vec2::new(3.0, 1.0), Vec2::new(3.0, 1.0)),
                rotation: scalar_keys(-std::f64::consts::FRAC_PI_2),
                scale: vec2_keys(Vec2::new(1.0, 2.0), Vec2::new(1.0, 2.0)),
                shear: shear_keys(-0.15, 0.4),
            },
        ],
        attachment_tracks: vec![],
        draw_order_tracks: vec![],
        influence_tracks: vec![],
        mesh_deform_tracks: vec![],
        events: vec![],
        color_tracks: Default::default(),
        path_tracks: Default::default(),
    });
    doc.validate().expect("sheared clip fixture validates");
    doc
}

#[test]
fn keyed_bone_shear_bends_a_weighted_mesh_without_mesh_keys() {
    let doc = sheared_clip();
    assert!(
        doc.clips[0].mesh_deform_tracks.is_empty(),
        "the expressive turn must not need a mesh deformation key"
    );
    // Bind and default pose carry no shear, so only the clip can move the mesh.
    for node in &doc.skeleton.nodes {
        assert_eq!(node.rest.shear, Vec2::ZERO);
        assert_eq!(node.local.shear, Vec2::ZERO);
    }

    let sampled = sample(&doc, &clip_request("twist", 0.0)).expect("sheared clip samples");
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
    assert_eq!(root.local.shear, Vec2::new(0.3, -0.2));
    assert_eq!(arm.local.shear, Vec2::new(-0.15, 0.4));
    // The sheared world linear part is not a pure rotation: a shear survives
    // into both the parent and the child the mesh is bound to.
    assert!(root.world.m12 != 0.0 && root.world.m21 != 0.0);
    assert!(arm.world.m12 != 0.0 && arm.world.m21 != 0.0);

    let vertices = skin_mesh_slot(&doc, &sampled, &"body".into()).expect("mesh slot binds");
    assert_points(
        &vertices,
        &[(10.17, -5.535), (10.63, -1.645), (8.75, -5.745)],
    );

    let draws = mesh_drawables(&doc, &sampled).expect("meshes resolve");
    assert_eq!(draws.len(), 1);
    assert_eq!(draws[0].positions, vertices);
}
