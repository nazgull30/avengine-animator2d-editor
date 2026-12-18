//! Focused tests for interactive mesh vertex editing: moving without changing
//! UVs or weights, inserting with barycentric interpolation and stable indices,
//! removing with local retriangulation and explicit remapping, winding
//! protection, unsupported-topology rejection, atomicity, batch rollback,
//! undo/redo and the JSON wire contract.

use avengine_animator_document::{
    Command, DocumentStore, ErrorCode, MeshVertexEditError, insert_mesh_vertex, remove_mesh_vertex,
};
use avengine_animator_schema::{
    AnimDocument, AssetId, AttachmentId, AttachmentKind, Clip, ClipId, CorrectiveShapeId,
    Interpolation, MeshBoneInfluence, MeshBoneWeightLock, MeshCorrectiveShape, MeshDeformKey,
    MeshDeformTrack, MeshGeometryBinding, MeshVertexOffset, NodeId, SCHEMA_VERSION_V2, SkinId,
    SlotId, Vec2,
};

const BASE_RON: &str = r#"(
    schema_version: 1,
    name: "mesh_vertex_rig",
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

/// Build a document whose single attachment is the given mesh. `root_weights`
/// holds the "root" influence per vertex; "spine" takes the remainder.
fn document(vertices: Vec<Vec2>, uvs: Vec<Vec2>, triangles: Vec<[u16; 3]>) -> AnimDocument {
    document_with_root_weights(
        vertices.iter().map(|_| 0.5).collect(),
        vertices,
        uvs,
        triangles,
    )
}

fn document_with_root_weights(
    root_weights: Vec<f64>,
    vertices: Vec<Vec2>,
    uvs: Vec<Vec2>,
    triangles: Vec<[u16; 3]>,
) -> AnimDocument {
    let mut document = AnimDocument::from_ron(BASE_RON).expect("base document validates");
    document.schema_version = SCHEMA_VERSION_V2;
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

/// A 3x3 counter-clockwise grid of quads: center vertex 4 is interior and the
/// eight outer vertices lie on the mesh boundary.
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

fn grid_document() -> AnimDocument {
    let mut vertices = Vec::with_capacity(9);
    let mut uvs = Vec::with_capacity(9);
    let mut root_weights = Vec::with_capacity(9);
    for y in 0..3 {
        for x in 0..3 {
            vertices.push(Vec2::new(f64::from(x), f64::from(y)));
            uvs.push(Vec2::new(f64::from(x) / 2.0, f64::from(y) / 2.0));
            root_weights.push(f64::from(x + y) / 4.0);
        }
    }
    document_with_root_weights(root_weights, vertices, uvs, grid_triangles())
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

fn assert_weights_normalized(influences: &[MeshBoneInfluence]) {
    for vertex in 0..influences[0].weights.len() {
        let total: f64 = influences
            .iter()
            .map(|influence| influence.weights[vertex])
            .sum();
        assert!(
            (total - 1.0).abs() <= 1e-6,
            "vertex {vertex} sums to {total}"
        );
    }
}

fn slot() -> SlotId {
    SlotId::from(SLOT)
}

fn attachment() -> AttachmentId {
    AttachmentId::from(ATTACHMENT)
}

#[test]
fn move_keeps_uvs_weights_triangles_and_other_vertices() {
    let mut store = DocumentStore::new(grid_document()).expect("mesh document validates");
    let before = store.document().clone();
    let revision = store
        .apply(
            0,
            Command::MoveMeshVertex {
                slot: slot(),
                attachment: attachment(),
                vertex: 4,
                position: Vec2::new(1.25, 1.0),
            },
        )
        .expect("moving an interior vertex inward keeps the winding");
    assert_eq!(revision, 1);
    let after = store.document();
    after.validate().expect("moved mesh validates");

    let (before_vertices, before_uvs, before_triangles, before_weights, _) = mesh_of(&before);
    let (vertices, uvs, triangles, weights, _) = mesh_of(after);
    assert_eq!(vertices.len(), before_vertices.len());
    for index in 0..vertices.len() {
        if index == 4 {
            assert_eq!(vertices[index], Vec2::new(1.25, 1.0));
        } else {
            assert_eq!(
                vertices[index], before_vertices[index],
                "vertex {index} moved"
            );
        }
    }
    assert_eq!(uvs, before_uvs, "UVs changed");
    assert_eq!(triangles, before_triangles, "triangles changed");
    assert_eq!(weights, before_weights, "weights changed");
    assert_valid_winding(vertices, triangles);
    assert_eq!(
        total_area(vertices, triangles),
        total_area(before_vertices, before_triangles)
    );

    store.undo(1).expect("undo restores the moved vertex");
    assert_eq!(store.document(), &before);
    store.redo(2).expect("redo re-applies the move");
    assert_eq!(mesh_of(store.document()).0[4], Vec2::new(1.25, 1.0));
}

#[test]
fn move_rejects_winding_flip_and_non_finite_positions_atomically() {
    let mut store = DocumentStore::new(grid_document()).expect("mesh document validates");
    let before = store.snapshot();
    // Triangle [4, 8, 7] is (1,1), (2,2), (1,2); moving vertex 4 to (1,3)
    // reverses it.
    let error = store
        .apply(
            0,
            Command::MoveMeshVertex {
                slot: slot(),
                attachment: attachment(),
                vertex: 4,
                position: Vec2::new(1.0, 3.0),
            },
        )
        .expect_err("a winding flip is rejected");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(error.message.contains("reverse"), "{}", error.message);
    assert_eq!(store.revision(), 0);
    assert_eq!(store.snapshot(), before);

    let error = store
        .apply(
            0,
            Command::MoveMeshVertex {
                slot: slot(),
                attachment: attachment(),
                vertex: 4,
                position: Vec2::new(f64::NAN, 1.0),
            },
        )
        .expect_err("a non-finite position is rejected");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(error.message.contains("finite"));
    assert_eq!(store.snapshot(), before);
}

#[test]
fn insert_into_rigid_mesh_keeps_influences_empty() {
    let mut doc = grid_document();
    let AttachmentKind::Mesh {
        bone_influences, ..
    } = &mut doc.skins[0].slots[0].attachments[0].kind
    else {
        panic!("expected a mesh attachment");
    };
    bone_influences.clear();
    insert_mesh_vertex(&mut doc, &slot(), &attachment(), 0, Vec2::new(0.6, 0.3))
        .expect("a rigid mesh has no weights to normalize");
    doc.validate().expect("rigid mesh validates");
    let (vertices, _, _, weights, _) = mesh_of(&doc);
    assert_eq!(vertices.len(), 10);
    assert!(weights.is_empty());
}

#[test]
fn insert_splits_one_triangle_with_interpolated_uvs_and_weights() {
    let mut store = DocumentStore::new(grid_document()).expect("mesh document validates");
    let before = store.document().clone();
    let revision = store
        .apply(
            0,
            Command::InsertMeshVertex {
                slot: slot(),
                attachment: attachment(),
                triangle: 0,
                position: Vec2::new(2.0 / 3.0, 1.0 / 3.0),
            },
        )
        .expect("the centroid of triangle 0 is strictly inside it");
    assert_eq!(revision, 1);
    let after = store.document();
    after.validate().expect("inserted mesh validates");

    let (before_vertices, before_uvs, before_triangles, before_weights, _) = mesh_of(&before);
    let (vertices, uvs, triangles, weights, _) = mesh_of(after);
    assert_eq!(vertices.len(), 10);
    assert_eq!(triangles.len(), 10);
    // Every existing index and payload is preserved; the new vertex is appended.
    for index in 0..9 {
        assert_eq!(vertices[index], before_vertices[index]);
        assert_eq!(uvs[index], before_uvs[index]);
        for bone in 0..2 {
            assert_eq!(
                weights[bone].weights[index],
                before_weights[bone].weights[index]
            );
        }
    }
    assert_eq!(vertices[9], Vec2::new(2.0 / 3.0, 1.0 / 3.0));
    // Triangle 0 corners are 0 (0,0), 1 (1,0) and 4 (1,1), so the centroid has
    // UV (1/3, 1/6).
    assert!((uvs[9].x - 1.0 / 3.0).abs() <= 1e-12);
    assert!((uvs[9].y - 1.0 / 6.0).abs() <= 1e-12);
    // Root weight at those corners is 0.0, 0.25 and 0.5.
    assert!((weights[0].weights[9] - 0.25).abs() <= 1e-12);
    assert!((weights[1].weights[9] - 0.75).abs() <= 1e-12);
    assert_weights_normalized(weights);

    assert_eq!(triangles[0], [0, 1, 9]);
    assert_eq!(triangles[8], [1, 4, 9]);
    assert_eq!(triangles[9], [4, 0, 9]);
    assert_eq!(
        &triangles[1..8],
        &before_triangles[1..],
        "other triangles changed"
    );
    assert_valid_winding(vertices, triangles);
    assert!((total_area(vertices, triangles) - 4.0).abs() <= 1e-12);

    let summary = {
        let mut document = store.document().clone();
        insert_mesh_vertex(
            &mut document,
            &slot(),
            &attachment(),
            0,
            Vec2::new(0.5, 0.1),
        )
        .expect("direct helper accepts an interior point")
    };
    assert_eq!(summary.vertex_remap, (0..10).map(Some).collect::<Vec<_>>());
}

#[test]
fn insert_rejects_edges_outside_points_unknown_triangles_and_the_vertex_limit() {
    let mut store = DocumentStore::new(grid_document()).expect("mesh document validates");
    let before = store.snapshot();
    for position in [
        Vec2::new(0.5, 0.0), // on the 0-1 edge
        Vec2::new(0.0, 0.0), // on a corner
        Vec2::new(2.0, 2.0), // outside
        Vec2::new(f64::INFINITY, 0.0),
    ] {
        let error = store
            .apply(
                0,
                Command::InsertMeshVertex {
                    slot: slot(),
                    attachment: attachment(),
                    triangle: 0,
                    position,
                },
            )
            .expect_err("a point outside the open triangle is rejected");
        assert_eq!(error.code, ErrorCode::InvalidArgument, "{error}");
    }
    assert_eq!(store.snapshot(), before);

    let error = store
        .apply(
            0,
            Command::InsertMeshVertex {
                slot: slot(),
                attachment: attachment(),
                triangle: 99,
                position: Vec2::new(0.5, 0.5),
            },
        )
        .expect_err("an unknown triangle is rejected");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(error.message.contains("out of range"));

    // The schema vertex cap cannot be exceeded: 65 536 vertices, one triangle.
    let count = avengine_animator_schema::MAX_MESH_VERTICES;
    let mut document = document(
        vec![Vec2::new(0.0, 0.0); count],
        vec![Vec2::new(0.0, 0.0); count],
        vec![[0, 1, 2]],
    );
    // Give the three referenced vertices a valid counter-clockwise triangle.
    if let AttachmentKind::Mesh { vertices, .. } =
        &mut document.skins[0].slots[0].attachments[0].kind
    {
        vertices[1] = Vec2::new(1.0, 0.0);
        vertices[2] = Vec2::new(0.0, 1.0);
    }
    let error = insert_mesh_vertex(
        &mut document,
        &slot(),
        &attachment(),
        0,
        Vec2::new(0.25, 0.25),
    )
    .expect_err("the vertex limit is rejected");
    assert!(
        matches!(error, MeshVertexEditError::VertexLimit { .. }),
        "{error:?}"
    );
}

#[test]
fn remove_interior_vertex_retriangulates_the_hole_and_remaps_indices() {
    let mut store = DocumentStore::new(grid_document()).expect("mesh document validates");
    let before = store.document().clone();
    let (before_vertices, before_uvs, _before_triangles, before_weights, _) = mesh_of(&before);
    let revision = store
        .apply(
            0,
            Command::RemoveMeshVertex {
                slot: slot(),
                attachment: attachment(),
                vertex: 4,
            },
        )
        .expect("the interior fan is retriangulated locally");
    assert_eq!(revision, 1);
    let after = store.document();
    after.validate().expect("removed mesh validates");
    let (vertices, uvs, triangles, weights, _) = mesh_of(after);

    assert_eq!(vertices.len(), 8);
    assert_eq!(triangles.len(), 6);
    // Unaffected triangles keep their data with explicit index shifts; the four
    // hole triangles are appended.
    assert_eq!(triangles[0], [1, 2, 4]);
    assert_eq!(triangles[1], [3, 6, 5]);
    // Remaining vertex data keeps its relative order with index 4 removed.
    for (new_index, old_index) in [
        (0, 0),
        (1, 1),
        (2, 2),
        (3, 3),
        (4, 5),
        (5, 6),
        (6, 7),
        (7, 8),
    ] {
        assert_eq!(vertices[new_index], before_vertices[old_index]);
        assert_eq!(uvs[new_index], before_uvs[old_index]);
        for bone in 0..2 {
            assert_eq!(
                weights[bone].weights[new_index],
                before_weights[bone].weights[old_index]
            );
        }
    }
    assert_weights_normalized(weights);
    assert_valid_winding(vertices, triangles);
    assert!((total_area(vertices, triangles) - 4.0).abs() <= 1e-12);

    let mut probe = grid_document();
    let summary = remove_mesh_vertex(&mut probe, &slot(), &attachment(), 4)
        .expect("the direct helper returns the explicit remap");
    assert_eq!(summary.vertex_remap[4], None);
    assert_eq!(summary.vertex_remap[5], Some(4));
    assert_eq!(summary.vertex_remap.last(), Some(&Some(7)));

    store
        .undo(1)
        .expect("undo restores the removed vertex and triangles");
    assert_eq!(store.document(), &before);
    store.redo(2).expect("redo removes it again");
    assert_eq!(mesh_of(store.document()).0.len(), 8);
}

#[test]
fn remove_boundary_vertex_fills_the_open_fan() {
    let mut store = DocumentStore::new(grid_document()).expect("mesh document validates");
    let before = store.document().clone();
    let (before_vertices, _, before_triangles, _, _) = mesh_of(&before);
    store
        .apply(
            0,
            Command::RemoveMeshVertex {
                slot: slot(),
                attachment: attachment(),
                vertex: 0,
            },
        )
        .expect("the boundary fan is filled by its ring polygon");
    let (vertices, _, triangles, weights, _) = mesh_of(store.document());
    assert_eq!(vertices.len(), 8);
    assert_eq!(triangles.len(), 7);
    assert_weights_normalized(weights);
    assert_valid_winding(vertices, triangles);
    assert!((total_area(vertices, triangles) - 3.5).abs() <= 1e-12);
    assert_eq!(total_area(before_vertices, before_triangles), 4.0);
}

#[test]
fn remove_rejects_unsupported_topology() {
    // An unreferenced vertex has no hole to retriangulate.
    let mut vertices: Vec<Vec2> = Vec::new();
    for y in 0..3 {
        for x in 0..3 {
            vertices.push(Vec2::new(f64::from(x), f64::from(y)));
        }
    }
    vertices.push(Vec2::new(5.0, 5.0));
    let uvs = vec![Vec2::ZERO; vertices.len()];
    let mut mesh = document(vertices, uvs, grid_triangles());
    assert_eq!(
        remove_mesh_vertex(&mut mesh, &slot(), &attachment(), 9),
        Err(MeshVertexEditError::UnreferencedVertex { vertex: 9 })
    );

    // Two triangles that only share vertex 4 form two fans, not one ring.
    let mut mesh = document(
        vec![
            Vec2::new(0.0, 0.0),
            Vec2::new(1.0, 0.0),
            Vec2::new(1.2, 1.0),
            Vec2::new(2.2, 1.0),
            Vec2::new(0.5, 0.5),
        ],
        vec![Vec2::ZERO; 5],
        vec![[4, 0, 1], [4, 3, 2], [0, 1, 2]],
    );
    assert_eq!(
        remove_mesh_vertex(&mut mesh, &slot(), &attachment(), 4),
        Err(MeshVertexEditError::NonManifoldRing { vertex: 4 })
    );

    // A single triangle cannot lose a vertex.
    let mut mesh = document(
        vec![
            Vec2::new(0.0, 0.0),
            Vec2::new(1.0, 0.0),
            Vec2::new(0.0, 1.0),
        ],
        vec![Vec2::ZERO; 3],
        vec![[0, 1, 2]],
    );
    assert_eq!(
        remove_mesh_vertex(&mut mesh, &slot(), &attachment(), 0),
        Err(MeshVertexEditError::TooFewVertices { remaining: 2 })
    );

    // A 1025-neighbour fan exceeds the local retriangulation ring bound.
    let count = 1025usize;
    let mut vertices = Vec::with_capacity(count + 1);
    vertices.push(Vec2::new(0.0, 0.0));
    for index in 0..count {
        let angle = std::f64::consts::TAU * (index as f64) / (count as f64);
        vertices.push(Vec2::new(angle.cos(), angle.sin()));
    }
    let triangles: Vec<[u16; 3]> = (0..count)
        .map(|index| {
            let current = u16::try_from(index + 1).expect("ring index fits u16");
            let next = u16::try_from((index + 1) % count + 1).expect("ring index fits u16");
            [0, current, next]
        })
        .chain(std::iter::once([1, 2, 3]))
        .collect();
    let mut mesh = document(vertices, vec![Vec2::ZERO; count + 1], triangles);
    assert!(matches!(
        remove_mesh_vertex(&mut mesh, &slot(), &attachment(), 0),
        Err(MeshVertexEditError::RingTooLarge { limit: 1024, .. })
    ));
}

#[test]
fn batch_rolls_back_a_partially_applied_sequence() {
    let mut store = DocumentStore::new(grid_document()).expect("mesh document validates");
    let before = store.snapshot();
    let error = store
        .apply(
            0,
            Command::Batch {
                commands: vec![
                    Command::MoveMeshVertex {
                        slot: slot(),
                        attachment: attachment(),
                        vertex: 4,
                        position: Vec2::new(1.1, 1.1),
                    },
                    Command::InsertMeshVertex {
                        slot: slot(),
                        attachment: attachment(),
                        triangle: 0,
                        position: Vec2::new(2.0, 2.0),
                    },
                ],
            },
        )
        .expect_err("the second command rejects the batch");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(store.revision(), 0);
    assert_eq!(store.snapshot(), before);
}

#[test]
fn unknown_ids_and_non_mesh_attachments_are_reported() {
    let mut store = DocumentStore::new(grid_document()).expect("mesh document validates");
    let unknown_slot = store
        .apply(
            0,
            Command::MoveMeshVertex {
                slot: SlotId::from("missing"),
                attachment: attachment(),
                vertex: 0,
                position: Vec2::new(0.0, 0.0),
            },
        )
        .expect_err("unknown slot");
    assert_eq!(unknown_slot.code, ErrorCode::UnknownId);

    let unknown_attachment = store
        .apply(
            0,
            Command::RemoveMeshVertex {
                slot: slot(),
                attachment: AttachmentId::from("missing"),
                vertex: 0,
            },
        )
        .expect_err("unknown attachment");
    assert_eq!(unknown_attachment.code, ErrorCode::UnknownId);

    let unknown_vertex = store
        .apply(
            0,
            Command::RemoveMeshVertex {
                slot: slot(),
                attachment: attachment(),
                vertex: 99,
            },
        )
        .expect_err("unknown vertex index");
    assert_eq!(unknown_vertex.code, ErrorCode::InvalidArgument);
    assert!(unknown_vertex.message.contains("out of range"));

    // An image attachment is not a mesh.
    let mut document = AnimDocument::from_ron(BASE_RON).expect("base document validates");
    document.schema_version = SCHEMA_VERSION_V2;
    let mut store = DocumentStore::new(document).expect("store");
    let error = store
        .apply(
            0,
            Command::MoveMeshVertex {
                slot: slot(),
                attachment: attachment(),
                vertex: 0,
                position: Vec2::new(0.0, 0.0),
            },
        )
        .expect_err("an image attachment is not editable as a mesh");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(error.message.contains("not a mesh"));
    assert_eq!(store.revision(), 0);
}

#[test]
fn linked_attachments_reject_direct_edits_and_follow_source_topology() {
    let mut store = DocumentStore::new(grid_document()).expect("grid document validates");
    store
        .apply(
            0,
            Command::CreateLinkedMeshAttachment {
                source: attachment(),
                skin: SkinId::from("default"),
                id: AttachmentId::from("body_link"),
                name: String::from("Body Link"),
                asset: AssetId::from("hero_body"),
                region: None,
                pivot: None,
            },
        )
        .expect("link is created");

    // A direct edit on the link is rejected and names the source to edit.
    let error = store
        .apply(
            1,
            Command::MoveMeshVertex {
                slot: slot(),
                attachment: AttachmentId::from("body_link"),
                vertex: 4,
                position: Vec2::new(1.0, 1.25),
            },
        )
        .expect_err("a linked attachment is not editable directly");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(error.message.contains("linked mesh"), "{}", error.message);
    assert!(error.message.contains("body_mesh"), "{}", error.message);
    assert_eq!(store.revision(), 1);

    // Editing the source keeps the link valid, so the change propagates to
    // every skin that resolves it at sample time.
    store
        .apply(
            1,
            Command::MoveMeshVertex {
                slot: slot(),
                attachment: attachment(),
                vertex: 4,
                position: Vec2::new(1.0, 1.25),
            },
        )
        .expect("the source stays editable while links reference it");
    let document = store.document();
    let link = document.skins[0].slots[0]
        .attachments
        .iter()
        .find(|entry| entry.id.as_str() == "body_link")
        .expect("link survives the source edit");
    assert!(matches!(
        link.kind,
        AttachmentKind::LinkedMesh { .. }
    ));
    let (vertices, ..) = mesh_of(document);
    assert_eq!(vertices[4], Vec2::new(1.0, 1.25));
}

#[test]
fn wire_commands_round_trip_through_json() {
    let commands = [
        Command::MoveMeshVertex {
            slot: slot(),
            attachment: attachment(),
            vertex: 4,
            position: Vec2::new(1.25, 1.0),
        },
        Command::InsertMeshVertex {
            slot: slot(),
            attachment: attachment(),
            triangle: 2,
            position: Vec2::new(1.5, 0.25),
        },
        Command::RemoveMeshVertex {
            slot: slot(),
            attachment: attachment(),
            vertex: 1,
        },
    ];
    for command in &commands {
        let json = serde_json::to_string(command).expect("command serializes");
        let parsed: Command = serde_json::from_str(&json).expect("command parses");
        assert_eq!(&parsed, command);
    }

    let mut store = DocumentStore::new(grid_document()).expect("mesh document validates");
    let request = serde_json::json!({
        "base_revision": 0,
        "command": {
            "type": "remove_mesh_vertex",
            "slot": SLOT,
            "attachment": ATTACHMENT,
            "vertex": 4
        }
    });
    let response = store.apply_json(&request.to_string());
    assert!(response.contains("\"ok\":true"), "{response}");
    assert_eq!(store.revision(), 1);
    let (vertices, _, _, _, _) = mesh_of(store.document());
    assert_eq!(vertices.len(), 8);
}

/// Replace the mesh's persistent weight locks with `(bone, vertices)` rows.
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

#[test]
fn remove_rejects_locked_vertices_and_rolls_back_the_batch() {
    let locked = with_locks(
        grid_document(),
        vec![("root", vec![4]), ("spine", vec![5, 7])],
    );
    let mut store = DocumentStore::new(locked).expect("locked mesh document validates");
    let before = store.snapshot();

    let error = store
        .apply(
            0,
            Command::RemoveMeshVertex {
                slot: slot(),
                attachment: attachment(),
                vertex: 4,
            },
        )
        .expect_err("a locked vertex cannot be removed");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(error.message.contains("weight lock"), "{}", error.message);
    assert_eq!(store.revision(), 0);
    assert_eq!(store.snapshot(), before);

    let mut probe = with_locks(grid_document(), vec![("root", vec![4])]);
    assert_eq!(
        remove_mesh_vertex(&mut probe, &slot(), &attachment(), 4),
        Err(MeshVertexEditError::LockedVertex { vertex: 4 })
    );

    // The whole enclosing batch rolls back, so the appended vertex and its
    // weights do not survive the rejected removal.
    let error = store
        .apply(
            0,
            Command::Batch {
                commands: vec![
                    Command::InsertMeshVertex {
                        slot: slot(),
                        attachment: attachment(),
                        triangle: 0,
                        position: Vec2::new(0.25, 0.25),
                    },
                    Command::RemoveMeshVertex {
                        slot: slot(),
                        attachment: attachment(),
                        vertex: 4,
                    },
                ],
            },
        )
        .expect_err("the locked removal rejects the batch");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(store.revision(), 0);
    assert_eq!(store.snapshot(), before);
}

#[test]
fn remove_remaps_surviving_locks_and_drops_emptied_rows() {
    let locked = with_locks(
        grid_document(),
        vec![("root", vec![5]), ("spine", vec![3, 5, 7])],
    );
    let mut store = DocumentStore::new(locked).expect("locked mesh document validates");
    let before = store.document().clone();
    let (_, _, _, before_weights, _) = mesh_of(&before);
    let locked_values: Vec<f64> = before_weights
        .iter()
        .map(|influence| influence.weights[5])
        .collect();

    store
        .apply(
            0,
            Command::RemoveMeshVertex {
                slot: slot(),
                attachment: attachment(),
                vertex: 4,
            },
        )
        .expect("an unlocked interior vertex is still removable");
    let after = store.document();
    after.validate().expect("the remapped locks validate");
    let (_, _, _, weights, locks) = mesh_of(after);

    // Lock index sets follow the same shift as the weights, keep the bone
    // identity and stay strictly increasing.
    assert_eq!(locks.len(), 2);
    assert_eq!(locks[0].bone, NodeId::from("root"));
    assert_eq!(locks[0].vertices, vec![4]);
    assert_eq!(locks[1].bone, NodeId::from("spine"));
    assert_eq!(locks[1].vertices, vec![3, 4, 6]);

    // Old vertex 5 is new vertex 4 and still carries the exact locked value.
    for (bone, value) in weights.iter().zip(&locked_values) {
        assert_eq!(bone.weights[4].to_bits(), value.to_bits());
    }
    assert_weights_normalized(weights);
}

#[test]
fn insert_keeps_locks_and_normalizes_the_new_weights() {
    let locked = with_locks(grid_document(), vec![("root", vec![0, 4])]);
    let mut store = DocumentStore::new(locked).expect("locked mesh document validates");
    let before = store.document().clone();
    let (_, _, _, before_weights, _) = mesh_of(&before);
    let locked_bits: Vec<u64> = before_weights
        .iter()
        .map(|influence| influence.weights[4].to_bits())
        .collect();

    store
        .apply(
            0,
            Command::InsertMeshVertex {
                slot: slot(),
                attachment: attachment(),
                triangle: 0,
                position: Vec2::new(0.6, 0.2),
            },
        )
        .expect("the split keeps every existing index");
    let after = store.document();
    after.validate().expect("the inserted weights validate");
    let (vertices, uvs, _, weights, locks) = mesh_of(after);
    assert_eq!(vertices.len(), 10);
    assert_eq!(uvs.len(), 10);
    assert_eq!(locks.len(), 1);
    assert_eq!(locks[0].vertices, vec![0, 4]);
    for (bone, bits) in weights.iter().zip(&locked_bits) {
        assert_eq!(bone.weights[4].to_bits(), *bits);
        assert_eq!(bone.weights.len(), 10);
    }
    assert_weights_normalized(weights);

    // An unnormalized column cannot reach the document, but the helper repairs
    // the interpolation instead of committing weights that fail validation.
    let mut raw = document_with_root_weights(
        vec![1.5; 4],
        vec![
            Vec2::new(0.0, 0.0),
            Vec2::new(1.0, 0.0),
            Vec2::new(0.0, 1.0),
            Vec2::new(5.0, 5.0),
        ],
        vec![Vec2::ZERO; 4],
        vec![[0, 1, 2]],
    );
    insert_mesh_vertex(&mut raw, &slot(), &attachment(), 0, Vec2::new(0.2, 0.2))
        .expect("clamped interpolation is renormalized");
    let (_, _, _, weights, _) = mesh_of(&raw);
    let total: f64 = weights.iter().map(|influence| influence.weights[4]).sum();
    assert!(
        (total - 1.0).abs() <= 1e-12,
        "inserted weights sum to {total}"
    );
    for influence in weights {
        assert!((0.0..=1.0).contains(&influence.weights[4]));
    }
}

#[test]
fn ambiguous_attachments_and_offset_rings_are_handled() {
    // The same attachment id contributed by two skins cannot be addressed
    // unambiguously, so the edit is rejected instead of picking one.
    let mut ambiguous = grid_document();
    let mut second = ambiguous.skins[0].clone();
    second.id = SkinId::from("alternate");
    ambiguous.skins.push(second);
    assert_eq!(
        remove_mesh_vertex(&mut ambiguous, &slot(), &attachment(), 4),
        Err(MeshVertexEditError::AmbiguousAttachment {
            slot: slot(),
            attachment: attachment(),
        })
    );

    // A far-offset mesh still retriangulates: the ring area is computed from
    // translated, scaled coordinates instead of cancelling huge products.
    let offset = 1.0e9;
    let mut vertices = Vec::new();
    for y in 0..3 {
        for x in 0..3 {
            vertices.push(Vec2::new(offset + f64::from(x), offset + f64::from(y)));
        }
    }
    let shifted = document_with_root_weights(
        vec![0.5; 9],
        vertices,
        vec![Vec2::ZERO; 9],
        grid_triangles(),
    );
    let mut store = DocumentStore::new(shifted).expect("the shifted mesh validates");
    store
        .apply(
            0,
            Command::RemoveMeshVertex {
                slot: slot(),
                attachment: attachment(),
                vertex: 4,
            },
        )
        .expect("the translated ring is retriangulated");
    let (vertices, _, triangles, _, _) = mesh_of(store.document());
    assert_eq!(vertices.len(), 8);
    assert_valid_winding(vertices, triangles);
    assert!((total_area(vertices, triangles) - 4.0).abs() <= 1e-6);
}

// ------------------------------------------------ bound mesh deform tracks

fn grid_vertices() -> Vec<Vec2> {
    let mut vertices = Vec::with_capacity(9);
    for y in 0..3 {
        for x in 0..3 {
            vertices.push(Vec2::new(f64::from(x), f64::from(y)));
        }
    }
    vertices
}

fn grid_binding() -> MeshGeometryBinding {
    MeshGeometryBinding {
        vertices: grid_vertices(),
        triangles: grid_triangles(),
    }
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

fn bound_track(keys: Vec<MeshDeformKey>) -> MeshDeformTrack {
    MeshDeformTrack {
        attachment: attachment(),
        geometry: grid_binding(),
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

fn tracked_mesh<'a>(document: &'a AnimDocument, track: usize) -> &'a MeshDeformTrack {
    &document.clips[0].mesh_deform_tracks[track]
}

fn assert_binding_matches_mesh(document: &AnimDocument) {
    let (vertices, _, triangles, _, _) = mesh_of(document);
    let geometry = &tracked_mesh(document, 0).geometry;
    assert_eq!(geometry.vertices, vertices, "binding vertices drifted");
    assert_eq!(geometry.triangles, triangles, "binding triangles drifted");
}

#[test]
fn move_updates_the_bound_deform_geometry_and_keeps_offsets() {
    let track = bound_track(vec![
        key(0.0, Vec::new()),
        key(1.0, vec![offset(4, 0.25, -0.5)]),
    ]);
    let mut store = DocumentStore::new(grid_document_with_tracks(vec![track]))
        .expect("the tracked mesh validates");
    let before = store.document().clone();
    store
        .apply(
            0,
            Command::MoveMeshVertex {
                slot: slot(),
                attachment: attachment(),
                vertex: 4,
                position: Vec2::new(1.25, 1.0),
            },
        )
        .expect("the tracked move keeps the winding");
    let after = store.document();
    after
        .validate()
        .expect("the moved tracked document validates");
    assert_binding_matches_mesh(after);
    let moved = tracked_mesh(after, 0);
    assert_eq!(moved.geometry.vertices[4], Vec2::new(1.25, 1.0));
    assert_eq!(moved.keys, tracked_mesh(&before, 0).keys, "offsets changed");
    assert_eq!(moved.geometry.triangles, grid_triangles());

    store.undo(1).expect("undo restores the track binding");
    assert_eq!(store.document(), &before);
    store.redo(2).expect("redo re-applies the binding update");
    assert_eq!(
        tracked_mesh(store.document(), 0).geometry.vertices[4],
        Vec2::new(1.25, 1.0)
    );
}

#[test]
fn insert_interpolates_offsets_into_bound_deform_keys() {
    let track = bound_track(vec![
        key(
            0.0,
            vec![
                offset(0, 0.3, 0.0),
                offset(1, 0.0, 0.3),
                offset(4, 0.3, 0.3),
            ],
        ),
        key(1.0, Vec::new()),
    ]);
    let mut store = DocumentStore::new(grid_document_with_tracks(vec![track]))
        .expect("the tracked mesh validates");
    let before = store.document().clone();
    store
        .apply(
            0,
            Command::InsertMeshVertex {
                slot: slot(),
                attachment: attachment(),
                triangle: 0,
                position: Vec2::new(2.0 / 3.0, 1.0 / 3.0),
            },
        )
        .expect("the centroid of triangle 0 is strictly inside it");
    let after = store.document();
    after
        .validate()
        .expect("the inserted tracked document validates");
    assert_binding_matches_mesh(after);
    let track = tracked_mesh(after, 0);
    assert_eq!(track.geometry.vertices.len(), 10);
    assert_eq!(track.geometry.vertices[9], Vec2::new(2.0 / 3.0, 1.0 / 3.0));
    assert_eq!(track.geometry.triangles[0], [0, 1, 9]);
    assert_eq!(track.geometry.triangles[8], [1, 4, 9]);
    assert_eq!(track.geometry.triangles[9], [4, 0, 9]);
    // Equal thirds of (0.3, 0), (0, 0.3) and (0.3, 0.3).
    let offsets = &track.keys[0].offsets;
    assert_eq!(offsets.len(), 4);
    assert_eq!(offsets[3].vertex, 9);
    assert!(
        (offsets[3].offset.x - 0.2).abs() <= 1e-9,
        "{:?}",
        offsets[3]
    );
    assert!(
        (offsets[3].offset.y - 0.2).abs() <= 1e-9,
        "{:?}",
        offsets[3]
    );
    // A key whose corner offsets are all zero stays sparse: an absent vertex
    // already means a zero offset.
    assert!(track.keys[1].offsets.is_empty());
    let offsets: Vec<u16> = offsets.iter().map(|entry| entry.vertex).collect();
    assert_eq!(offsets, vec![0, 1, 4, 9], "offsets must stay ordered");

    store
        .undo(1)
        .expect("undo restores the inserted vertex binding");
    assert_eq!(store.document(), &before);
}

#[test]
fn remove_remaps_bound_offsets_and_rejects_keyed_vertices() {
    let track = bound_track(vec![key(
        0.0,
        vec![offset(3, 0.5, 0.0), offset(6, 0.0, 0.5)],
    )]);
    let mut store = DocumentStore::new(grid_document_with_tracks(vec![track]))
        .expect("the tracked mesh validates");
    store
        .apply(
            0,
            Command::RemoveMeshVertex {
                slot: slot(),
                attachment: attachment(),
                vertex: 0,
            },
        )
        .expect("the boundary corner is retriangulated");
    let after = store.document();
    after
        .validate()
        .expect("the reduced tracked document validates");
    assert_binding_matches_mesh(after);
    let offsets = &tracked_mesh(after, 0).keys[0].offsets;
    let vertices: Vec<u16> = offsets.iter().map(|entry| entry.vertex).collect();
    assert_eq!(vertices, vec![2, 5], "surviving offsets follow the remap");
    assert_eq!(offsets[0].offset, Vec2::new(0.5, 0.0));
    assert_eq!(offsets[1].offset, Vec2::new(0.0, 0.5));

    // Vertex 8 is keyed, so removal is rejected before any retriangulation.
    let keyed = bound_track(vec![key(0.0, vec![offset(8, 0.1, 0.0)])]);
    let mut store = DocumentStore::new(grid_document_with_tracks(vec![keyed]))
        .expect("the keyed mesh validates");
    let before = store.snapshot();
    let error = store
        .apply(
            0,
            Command::RemoveMeshVertex {
                slot: slot(),
                attachment: attachment(),
                vertex: 8,
            },
        )
        .expect_err("a keyed vertex is rejected");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(
        error.message.contains("animated by a mesh deform track"),
        "{}",
        error.message
    );
    assert_eq!(store.revision(), 0);
    assert_eq!(store.snapshot(), before);
}

#[test]
fn locks_and_deform_tracks_remap_together_with_undo_and_redo() {
    let mut document =
        grid_document_with_tracks(vec![bound_track(vec![key(0.0, vec![offset(3, 0.5, 0.0)])])]);
    let AttachmentKind::Mesh {
        bone_weight_locks, ..
    } = &mut document.skins[0].slots[0].attachments[0].kind
    else {
        panic!("expected a mesh attachment");
    };
    bone_weight_locks.push(MeshBoneWeightLock {
        bone: NodeId::from("root"),
        vertices: vec![6],
    });
    let mut store = DocumentStore::new(document).expect("the locked tracked mesh validates");
    let before = store.document().clone();
    store
        .apply(
            0,
            Command::RemoveMeshVertex {
                slot: slot(),
                attachment: attachment(),
                vertex: 0,
            },
        )
        .expect("a lock on a surviving vertex does not block the removal");
    let after = store.document();
    after
        .validate()
        .expect("the reduced locked document validates");
    let (_, _, _, _, locks) = mesh_of(after);
    assert_eq!(locks.len(), 1);
    assert_eq!(locks[0].vertices, vec![5], "the lock follows the remap");
    let offsets = &tracked_mesh(after, 0).keys[0].offsets;
    assert_eq!(offsets.len(), 1);
    assert_eq!(offsets[0].vertex, 2);
    assert_eq!(offsets[0].offset, Vec2::new(0.5, 0.0));

    store
        .undo(1)
        .expect("undo restores the lock and the offset");
    assert_eq!(store.document(), &before);
    store.redo(2).expect("redo re-applies both remaps");
    let (_, _, _, _, locks) = mesh_of(store.document());
    assert_eq!(locks[0].vertices, vec![5]);
    assert_eq!(
        tracked_mesh(store.document(), 0).keys[0].offsets[0].vertex,
        2
    );
}

fn corrective_shapes_of(document: &AnimDocument) -> &[MeshCorrectiveShape] {
    let AttachmentKind::Mesh {
        corrective_shapes, ..
    } = &document.skins[0].slots[0].attachments[0].kind
    else {
        panic!("expected a mesh attachment");
    };
    corrective_shapes
}

fn corrective(id: &str, offsets: Vec<MeshVertexOffset>) -> Command {
    Command::SetMeshCorrectiveShape {
        attachment: attachment(),
        shape: MeshCorrectiveShape {
            id: CorrectiveShapeId::from(id),
            name: id.to_owned(),
            driver: NodeId::from("root"),
            from_deg: 0.0,
            to_deg: 90.0,
            offsets,
        },
    }
}

#[test]
fn insert_interpolates_corrective_offsets_for_the_new_vertex() {
    let mut store = DocumentStore::new(grid_document()).expect("mesh document validates");
    store
        .apply(
            0,
            corrective(
                "bend",
                vec![
                    offset(0, 0.3, 0.0),
                    offset(1, 0.0, 0.3),
                    offset(4, 0.3, 0.3),
                ],
            ),
        )
        .expect("a corrective shape is created");
    store
        .apply(1, corrective("flat", Vec::new()))
        .expect("a shape without offsets is created");
    let before_insert = store.document().clone();
    store
        .apply(
            2,
            Command::InsertMeshVertex {
                slot: slot(),
                attachment: attachment(),
                triangle: 0,
                position: Vec2::new(2.0 / 3.0, 1.0 / 3.0),
            },
        )
        .expect("the centroid of triangle 0 is strictly inside it");
    let after = store.document();
    after
        .validate()
        .expect("the inserted corrected mesh validates");
    let shapes = corrective_shapes_of(after);
    assert_eq!(shapes.len(), 2);
    assert_eq!(shapes[0].id, CorrectiveShapeId::from("bend"));
    let vertices: Vec<u16> = shapes[0].offsets.iter().map(|entry| entry.vertex).collect();
    assert_eq!(vertices, vec![0, 1, 4, 9], "offsets must stay ordered");
    // Equal thirds of (0.3, 0), (0, 0.3) and (0.3, 0.3).
    let inserted = shapes[0].offsets[3].offset;
    assert!((inserted.x - 0.2).abs() <= 1e-9, "{inserted:?}");
    assert!((inserted.y - 0.2).abs() <= 1e-9, "{inserted:?}");
    // Authored offsets keep their exact values and the untouched shape stays
    // sparse, because an absent vertex already means a zero offset.
    assert_eq!(shapes[0].offsets[0].offset, Vec2::new(0.3, 0.0));
    assert!(shapes[1].offsets.is_empty());

    store.undo(3).expect("undo restores the pre-insert shape");
    assert_eq!(store.document(), &before_insert);
}

#[test]
fn remove_rejects_corrected_vertices_and_remaps_surviving_offsets() {
    let mut store = DocumentStore::new(grid_document()).expect("mesh document validates");
    store
        .apply(
            0,
            corrective(
                "bend",
                vec![
                    offset(3, 0.5, 0.0),
                    offset(6, 0.0, 0.5),
                    offset(8, 0.1, 0.1),
                ],
            ),
        )
        .expect("a corrective shape is created");
    let created = store.document().clone();
    store
        .apply(
            1,
            Command::RemoveMeshVertex {
                slot: slot(),
                attachment: attachment(),
                vertex: 0,
            },
        )
        .expect("vertex 0 is uncorrected and retriangulates");
    let after = store.document();
    after
        .validate()
        .expect("the reduced corrected mesh validates");
    let offsets = &corrective_shapes_of(after)[0].offsets;
    let vertices: Vec<u16> = offsets.iter().map(|entry| entry.vertex).collect();
    assert_eq!(vertices, vec![2, 5, 7], "offsets follow the index remap");
    assert_eq!(offsets[0].offset, Vec2::new(0.5, 0.0));
    assert_eq!(offsets[1].offset, Vec2::new(0.0, 0.5));
    assert_eq!(offsets[2].offset, Vec2::new(0.1, 0.1));

    // Vertex 7 is the remapped corrective vertex 8, so removing it is rejected
    // before any retriangulation and the document stays at revision 2.
    let before = store.snapshot();
    let error = store
        .apply(
            2,
            Command::RemoveMeshVertex {
                slot: slot(),
                attachment: attachment(),
                vertex: 7,
            },
        )
        .expect_err("a corrected vertex is rejected");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(
        error
            .message
            .contains("corrected by a pose corrective shape"),
        "{}",
        error.message
    );
    assert_eq!(store.revision(), 2);
    assert_eq!(store.snapshot(), before);

    store.undo(2).expect("undo restores the original offsets");
    assert_eq!(store.document(), &created);
    store.redo(3).expect("redo re-applies the corrective remap");
    assert_eq!(
        corrective_shapes_of(store.document())[0]
            .offsets
            .iter()
            .map(|entry| entry.vertex)
            .collect::<Vec<u16>>(),
        vec![2, 5, 7]
    );
}
