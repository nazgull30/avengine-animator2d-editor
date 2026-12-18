//! Focused tests for flipping interior mesh diagonals: winding-preserving
//! retriangulation in place, preserved UVs, weights, locks and sparse deform
//! offsets, atomic rejection of boundary, degenerate, non-convex and
//! intersecting flips, undo/redo and the JSON wire contract.

use avengine_animator_document::{
    Command, DocumentStore, ErrorCode, MeshDiagonalEditError, flip_mesh_diagonal,
};
use avengine_animator_schema::{
    AnimDocument, AssetId, AttachmentId, AttachmentKind, Clip, ClipId, Interpolation,
    MeshBoneInfluence, MeshBoneWeightLock, MeshDeformKey, MeshDeformTrack, MeshGeometryBinding,
    MeshVertexOffset, NodeId, SCHEMA_VERSION_V2, SkinId, SlotId, Vec2,
};

const BASE_RON: &str = r#"(
    schema_version: 1,
    name: "mesh_diagonal_rig",
    units: (pixels_per_unit: 1.0),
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
                id: "spine",
                name: "Spine",
                parent: Some("root"),
                rest: (translation: (x: 0.0, y: 1.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                local: (translation: (x: 0.0, y: 1.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                length: None,
            ),
        ],
    ),
    slots: [(
        id: "body",
        name: "Body",
        bone: "root",
        layer: "base",
        default_attachment: Some("body_mesh"),
        draw_order: 0,
    )],
    skins: [(
        id: "default",
        name: "Default",
        slots: [(
            slot: "body",
            attachments: [(
                id: "body_mesh",
                name: "Body",
                pivot: (offset: (x: 0.0, y: 0.0), rotation_rad: 0.0),
                kind: (kind: "image", asset: "hero_body", region: None, size: (x: 1.0, y: 1.0)),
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

const SLOT: &str = "body";
const ATTACHMENT: &str = "body_mesh";

fn slot() -> SlotId {
    SlotId::from(SLOT)
}

fn attachment() -> AttachmentId {
    AttachmentId::from(ATTACHMENT)
}

/// Build a document whose single attachment is the supplied mesh. Every vertex
/// gets a real UV and a root/spine weight split so the tests can prove they
/// survive a flip byte-for-byte.
fn document(vertices: Vec<Vec2>, triangles: Vec<[u16; 3]>) -> AnimDocument {
    let mut document = AnimDocument::from_ron(BASE_RON).expect("base document validates");
    document.schema_version = SCHEMA_VERSION_V2;
    let count = vertices.len();
    let uvs = vertices
        .iter()
        .map(|point| Vec2::new((point.x + 10.0) / 40.0, (point.y + 10.0) / 40.0))
        .collect();
    let root_weights: Vec<f64> = (0..count).map(|index| (index as f64) / 10.0).collect();
    let spine_weights = root_weights.iter().map(|weight| 1.0 - weight).collect();
    document.skins[0].slots[0].attachments[0].kind = AttachmentKind::Mesh {
        asset: AssetId::new("hero_body"),
        region: None,
        vertices,
        uvs,
        triangles,
        bone_influences: vec![
            MeshBoneInfluence {
                bone: NodeId::from("root"),
                weights: root_weights,
            },
            MeshBoneInfluence {
                bone: NodeId::from("spine"),
                weights: spine_weights,
            },
        ],
        bone_weight_locks: Vec::new(),
        corrective_shapes: Vec::new(),
    };
    document
}

/// A 3x3 counter-clockwise grid of quads; vertex 4 is the interior point.
fn grid_triangles() -> Vec<[u16; 3]> {
    vec![
        [0, 1, 4],
        [0, 4, 3],
        [1, 2, 5],
        [1, 5, 4],
        [3, 4, 7],
        [3, 7, 6],
        [4, 5, 8],
        [4, 8, 7],
    ]
}

fn grid_vertices() -> Vec<Vec2> {
    let mut vertices = Vec::with_capacity(9);
    for y in 0..3 {
        for x in 0..3 {
            vertices.push(Vec2::new(f64::from(x), f64::from(y)));
        }
    }
    vertices
}

fn grid_document() -> AnimDocument {
    document(grid_vertices(), grid_triangles())
}

type MeshParts<'a> = (
    &'a [Vec2],
    &'a [Vec2],
    &'a [[u16; 3]],
    &'a [MeshBoneInfluence],
    &'a [MeshBoneWeightLock],
);

fn mesh_of(document: &AnimDocument) -> MeshParts<'_> {
    let AttachmentKind::Mesh {
        vertices,
        uvs,
        triangles,
        bone_influences,
        bone_weight_locks,
        ..
    } = &document.skins[0].slots[0].attachments[0].kind
    else {
        panic!("expected a mesh attachment");
    };
    (vertices, uvs, triangles, bone_influences, bone_weight_locks)
}

fn triangle_area(vertices: &[Vec2], triangle: [u16; 3]) -> f64 {
    let a = vertices[usize::from(triangle[0])];
    let b = vertices[usize::from(triangle[1])];
    let c = vertices[usize::from(triangle[2])];
    0.5 * ((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x))
}

fn total_area(vertices: &[Vec2], triangles: &[[u16; 3]]) -> f64 {
    triangles
        .iter()
        .map(|triangle| triangle_area(vertices, *triangle))
        .sum()
}

fn assert_valid_winding(vertices: &[Vec2], triangles: &[[u16; 3]]) {
    for (index, triangle) in triangles.iter().enumerate() {
        assert!(
            triangle_area(vertices, *triangle) > 0.0,
            "triangle {index} is not counter-clockwise"
        );
    }
}

fn with_locks(document: AnimDocument, rows: Vec<(&str, Vec<u32>)>) -> AnimDocument {
    let mut document = document;
    let AttachmentKind::Mesh {
        bone_weight_locks, ..
    } = &mut document.skins[0].slots[0].attachments[0].kind
    else {
        panic!("expected a mesh attachment");
    };
    *bone_weight_locks = rows
        .into_iter()
        .map(|(bone, vertices)| MeshBoneWeightLock {
            bone: NodeId::from(bone),
            vertices,
        })
        .collect();
    document
}

fn key(time_s: f64, offsets: Vec<MeshVertexOffset>) -> MeshDeformKey {
    MeshDeformKey {
        time_s,
        offsets,
        interpolation: Interpolation::Linear,
    }
}

fn offset(vertex: u16, x: f64, y: f64) -> MeshVertexOffset {
    MeshVertexOffset {
        vertex,
        offset: Vec2::new(x, y),
    }
}

fn bound_track(
    vertices: Vec<Vec2>,
    triangles: Vec<[u16; 3]>,
    keys: Vec<MeshDeformKey>,
) -> MeshDeformTrack {
    MeshDeformTrack {
        attachment: attachment(),
        geometry: MeshGeometryBinding {
            vertices,
            triangles,
        },
        keys,
    }
}

/// Grid document whose single clip carries the supplied deform tracks.
fn grid_document_with_tracks(tracks: Vec<MeshDeformTrack>) -> AnimDocument {
    let mut document = grid_document();
    document.clips.push(Clip {
        id: ClipId::from("deform"),
        name: "Deform".to_owned(),
        duration_s: 1.0,
        looping: true,
        mask: None,
        time_map: None,
        transform_tracks: Vec::new(),
        attachment_tracks: Vec::new(),
        draw_order_tracks: Vec::new(),
        influence_tracks: Vec::new(),
        mesh_deform_tracks: tracks,
        events: Vec::new(),
        color_tracks: Default::default(),
        path_tracks: Default::default(),
    });
    document
}

#[test]
fn flip_swaps_one_interior_diagonal_and_preserves_uvs_weights_and_locks() {
    let locked = with_locks(
        grid_document(),
        vec![("root", vec![4, 8]), ("spine", vec![5])],
    );
    let mut store = DocumentStore::new(locked).expect("locked mesh document validates");
    let before = store.document().clone();
    let revision = store
        .apply(
            0,
            Command::FlipMeshDiagonal {
                slot: slot(),
                attachment: attachment(),
                edge: [1, 4],
            },
        )
        .expect("one interior diagonal of the grid can be flipped");
    assert_eq!(revision, 1);
    let after = store.document();
    after.validate().expect("flipped mesh validates");

    let (before_vertices, before_uvs, before_triangles, before_weights, before_locks) =
        mesh_of(&before);
    let (vertices, uvs, triangles, weights, locks) = mesh_of(after);
    assert_eq!(vertices, before_vertices, "vertex order changed");
    assert_eq!(uvs, before_uvs, "UVs changed");
    assert_eq!(weights, before_weights, "weights changed");
    assert_eq!(locks, before_locks, "locks changed");
    assert_eq!(triangles.len(), before_triangles.len());
    // Only the two triangles that shared edge (1, 4) change, and they keep
    // their slots in the triangle array.
    assert_eq!(triangles[0], [0, 1, 5]);
    assert_eq!(triangles[3], [5, 4, 0]);
    for index in 0..triangles.len() {
        if index != 0 && index != 3 {
            assert_eq!(
                triangles[index], before_triangles[index],
                "triangle {index} changed"
            );
        }
    }
    assert_valid_winding(vertices, triangles);
    assert_eq!(
        total_area(vertices, triangles),
        total_area(before_vertices, before_triangles)
    );

    store.undo(1).expect("undo restores the original diagonal");
    assert_eq!(store.document(), &before);
    store.redo(2).expect("redo re-applies the flip");
    assert_eq!(mesh_of(store.document()).2[0], [0, 1, 5]);
}

#[test]
fn flip_rewrites_the_bound_deform_binding_and_keeps_sparse_offsets() {
    let track = bound_track(
        grid_vertices(),
        grid_triangles(),
        vec![
            key(0.0, vec![offset(3, 0.5, 0.0), offset(4, 0.0, 0.5)]),
            key(1.0, vec![offset(8, -0.25, 0.0)]),
        ],
    );
    let mut store = DocumentStore::new(grid_document_with_tracks(vec![track]))
        .expect("the tracked mesh validates");
    let before = store.document().clone();
    store
        .apply(
            0,
            Command::FlipMeshDiagonal {
                slot: slot(),
                attachment: attachment(),
                edge: [1, 4],
            },
        )
        .expect("a tracked mesh can be flipped");
    let after = store.document();
    after
        .validate()
        .expect("the flipped tracked document validates");
    let (vertices, _, triangles, _, _) = mesh_of(after);
    let geometry = &after.clips[0].mesh_deform_tracks[0].geometry;
    assert_eq!(geometry.vertices, vertices, "binding vertices drifted");
    assert_eq!(geometry.triangles, triangles, "binding triangles drifted");
    // A flip touches no vertex, so sparse offsets keep their exact indices.
    assert_eq!(
        after.clips[0].mesh_deform_tracks[0].keys, before.clips[0].mesh_deform_tracks[0].keys,
        "sparse deform keys changed"
    );
    let flipped = after.clips[0].mesh_deform_tracks[0]
        .geometry
        .triangles
        .clone();

    store.undo(1).expect("undo restores the bound diagonal");
    assert_eq!(store.document(), &before);
    store
        .redo(2)
        .expect("redo re-applies both the flip and its binding");
    assert_eq!(flipped, mesh_of(store.document()).2);
}

#[test]
fn flip_rejects_boundary_degenerate_and_unknown_edges_atomically() {
    let mut store = DocumentStore::new(grid_document()).expect("mesh document validates");
    let before = store.snapshot();
    for (edge, expected) in [
        ([0, 1], "borders the mesh"),
        ([4, 4], "distinct vertices"),
        ([4, 9], "out of range"),
    ] {
        let error = store
            .apply(
                0,
                Command::FlipMeshDiagonal {
                    slot: slot(),
                    attachment: attachment(),
                    edge,
                },
            )
            .expect_err("the invalid edge is rejected");
        assert_eq!(error.code, ErrorCode::InvalidArgument);
        assert!(error.message.contains(expected), "{}", error.message);
        assert_eq!(store.revision(), 0);
        assert_eq!(store.snapshot(), before);
    }
}

#[test]
fn flip_rejects_inconsistently_wound_pairs() {
    // Both triangles traverse edge (0, 1) in the same direction, so the region
    // between them is not a consistently wound quad.
    let mut doc = document(
        vec![
            Vec2::new(0.0, 0.0),
            Vec2::new(1.0, 0.0),
            Vec2::new(0.0, 1.0),
            Vec2::new(1.0, 1.0),
        ],
        vec![[0, 1, 2], [0, 1, 3]],
    );
    doc.validate()
        .expect("both same-direction triangles are CCW");
    let before = doc.clone();
    let error = flip_mesh_diagonal(&mut doc, &slot(), &attachment(), [0, 1])
        .expect_err("a same-direction pair is rejected");
    assert_eq!(
        error,
        MeshDiagonalEditError::NonManifoldEdge { edge: [0, 1] }
    );
    assert!(error.to_string().contains("exactly two oppositely wound"));
    assert_eq!(doc, before);
}

#[test]
fn flip_rejects_nonconvex_quads_atomically() {
    // Quad c=(0,0), a=(2,0), d=(2,2), b=(1,0.5) is simple but concave at b, so
    // the new diagonal puts triangle (d, b, c) outside and clockwise.
    let mut doc = document(
        vec![
            Vec2::new(2.0, 0.0),
            Vec2::new(1.0, 0.5),
            Vec2::new(0.0, 0.0),
            Vec2::new(2.0, 2.0),
        ],
        vec![[0, 1, 2], [1, 0, 3]],
    );
    doc.validate().expect("the concave source mesh validates");
    let before = doc.clone();
    let error = flip_mesh_diagonal(&mut doc, &slot(), &attachment(), [0, 1])
        .expect_err("a concave quad is rejected");
    assert_eq!(error, MeshDiagonalEditError::NonConvexQuad { edge: [0, 1] });
    assert_eq!(doc, before);

    let mut store = DocumentStore::new(before).expect("the concave source mesh validates");
    let snapshot = store.snapshot();
    let error = store
        .apply(
            0,
            Command::FlipMeshDiagonal {
                slot: slot(),
                attachment: attachment(),
                edge: [0, 1],
            },
        )
        .expect_err("the command is rejected too");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(store.revision(), 0);
    assert_eq!(store.snapshot(), snapshot);
}

#[test]
fn flip_rejects_intersecting_and_already_existing_diagonals() {
    // A convex quad whose new diagonal (2, 3) is crossed by the edge of a
    // retained triangle.
    let mut crossing = document(
        vec![
            Vec2::new(0.0, 0.0),
            Vec2::new(1.0, 0.0),
            Vec2::new(0.0, 1.0),
            Vec2::new(1.0, -1.0),
            Vec2::new(0.5, -2.0),
            Vec2::new(0.5, 2.0),
            Vec2::new(2.0, 2.0),
        ],
        vec![[0, 1, 2], [1, 0, 3], [5, 4, 6]],
    );
    crossing
        .validate()
        .expect("the crossing source mesh validates");
    let before = crossing.clone();
    let error = flip_mesh_diagonal(&mut crossing, &slot(), &attachment(), [0, 1])
        .expect_err("an intersecting flip is rejected");
    assert_eq!(
        error,
        MeshDiagonalEditError::IntersectingFlip { edge: [0, 1] }
    );
    assert_eq!(crossing, before);

    // The same quad, but the new diagonal already exists as another triangle's
    // edge, so the flip would create a duplicate edge.
    let mut existing = document(
        vec![
            Vec2::new(0.0, 0.0),
            Vec2::new(1.0, 0.0),
            Vec2::new(0.0, 1.0),
            Vec2::new(1.0, -1.0),
            Vec2::new(0.5, -2.0),
        ],
        vec![[0, 1, 2], [1, 0, 3], [3, 2, 4]],
    );
    existing
        .validate()
        .expect("the duplicate-edge source mesh validates");
    let before = existing.clone();
    let error = flip_mesh_diagonal(&mut existing, &slot(), &attachment(), [0, 1])
        .expect_err("an existing diagonal is rejected");
    assert_eq!(
        error,
        MeshDiagonalEditError::ExistingDiagonal { edge: [2, 3] }
    );
    assert_eq!(existing, before);
}

#[test]
fn flip_reports_unknown_ids_and_the_json_wire_contract() {
    let mut doc = grid_document();
    let before = doc.clone();
    let error = flip_mesh_diagonal(&mut doc, &SlotId::from("missing"), &attachment(), [1, 4])
        .expect_err("an unknown slot is reported");
    assert!(matches!(error, MeshDiagonalEditError::UnknownSlot { .. }));
    let error = flip_mesh_diagonal(&mut doc, &slot(), &AttachmentId::from("missing"), [1, 4])
        .expect_err("an unknown attachment is reported");
    assert!(matches!(
        error,
        MeshDiagonalEditError::UnknownAttachment { .. }
    ));
    assert_eq!(doc, before);

    let command = Command::FlipMeshDiagonal {
        slot: slot(),
        attachment: attachment(),
        edge: [1, 4],
    };
    let json = serde_json::to_string(&command).expect("command serializes");
    let parsed: Command = serde_json::from_str(&json).expect("command parses");
    assert_eq!(parsed, command);
    let request = serde_json::json!({
        "base_revision": 0,
        "command": {
            "type": "flip_mesh_diagonal",
            "slot": SLOT,
            "attachment": ATTACHMENT,
            "edge": [1, 4]
        }
    });
    let mut store = DocumentStore::new(grid_document()).expect("mesh document validates");
    let response = store.apply_json(&request.to_string());
    assert!(response.contains("\"ok\":true"), "{response}");
    assert_eq!(store.revision(), 1);
    assert_eq!(mesh_of(store.document()).2[0], [0, 1, 5]);
}

#[test]
fn a_link_is_rejected_in_favour_of_its_source_and_follows_a_source_flip() {
    // A link never stores geometry, so flipping it directly is an atomic
    // rejection that names the concrete source to edit instead.
    let mut store = DocumentStore::new(grid_document()).expect("mesh document validates");
    store
        .apply(
            0,
            Command::CreateLinkedMeshAttachment {
                source: attachment(),
                skin: SkinId::from("default"),
                id: AttachmentId::from("body_link"),
                name: "Body Link".to_owned(),
                asset: AssetId::from("hero_body_alt"),
                region: None,
                pivot: None,
            },
        )
        .expect("the link is created");

    let before = store.document().clone();
    let error = store
        .apply(
            1,
            Command::FlipMeshDiagonal {
                slot: slot(),
                attachment: AttachmentId::from("body_link"),
                edge: [1, 4],
            },
        )
        .expect_err("a linked mesh cannot be flipped directly");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(
        error.message.contains("body_mesh"),
        "the rejection names the source: {}",
        error.message
    );
    assert_eq!(store.revision(), 1);
    assert_eq!(store.document(), &before);

    // Flipping the source is accepted: the link keeps its own identity, texture
    // and pivot while borrowing the newly retriangulated source geometry.
    let link = before.skins[0].slots[0]
        .attachments
        .iter()
        .find(|entry| entry.id.as_str() == "body_link")
        .expect("the link is stored in the slot");
    assert_eq!(
        link.kind,
        AttachmentKind::LinkedMesh {
            source: attachment(),
            asset: AssetId::from("hero_body_alt"),
            region: None,
        }
    );
    let link_pivot = link.pivot;
    store
        .apply(
            1,
            Command::FlipMeshDiagonal {
                slot: slot(),
                attachment: attachment(),
                edge: [1, 4],
            },
        )
        .expect("the source flip is accepted");
    let triangles = mesh_of(store.document()).2;
    assert_eq!(triangles[0], [0, 1, 5]);
    let link = store.document().skins[0].slots[0]
        .attachments
        .iter()
        .find(|entry| entry.id.as_str() == "body_link")
        .expect("the link survives the source edit");
    assert_eq!(link.pivot, link_pivot);
    assert!(matches!(link.kind, AttachmentKind::LinkedMesh { .. }));
}
