//! Focused tests for converting an image attachment into a mesh attachment:
//! identity and placement preservation, pixel-to-local mapping, UV
//! orientation on an asymmetric region, winding, density, holes, empty masks,
//! round trips, schema version gating, atomic rejection and undo/redo.

use avengine_animator_document::{
    Command, CommandError, DocumentStore, ErrorCode, ImageAlphaInput, ImageMeshError,
    convert_image_attachment_to_mesh, image_alpha_mesh,
};
use avengine_animator_runtime::AlphaContourError;
use avengine_animator_schema::{
    AnimDocument, AssetId, AttachmentId, AttachmentKind, NodeId, SCHEMA_VERSION, SCHEMA_VERSION_V2,
    SlotId, Vec2,
};

const BASE_RON: &str = r#"(
    schema_version: 1,
    name: "image_rig",
    units: (pixels_per_unit: 1.0),
    skeleton: (
        nodes: [(
            id: "root",
            name: "Root",
            parent: None,
            rest: (translation: (x: 3.0, y: 4.0), rotation_rad: 0.25, scale: (x: 1.0, y: 1.0)),
            local: (translation: (x: 3.0, y: 4.0), rotation_rad: 0.25, scale: (x: 1.0, y: 1.0)),
            length: None,
        )],
    ),
    slots: [(
        id: "body",
        name: "Body",
        bone: "root",
        layer: "base",
        default_attachment: Some("body_image"),
        draw_order: 0,
    )],
    skins: [(
        id: "default",
        name: "Default",
        slots: [(
            slot: "body",
            attachments: [(
                id: "body_image",
                name: "Hero Body",
                pivot: (offset: (x: 0.25, y: -0.5), rotation_rad: 0.125),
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

fn document(region: Option<[u16; 4]>, size: Vec2) -> AnimDocument {
    let mut doc = AnimDocument::from_ron(BASE_RON).expect("base document validates");
    doc.skins[0].slots[0].attachments[0].kind = AttachmentKind::Image {
        asset: AssetId::new("hero_body"),
        region,
        size,
    };
    doc
}

fn command(alpha: ImageAlphaInput) -> Command {
    Command::ConvertImageAttachmentToMesh {
        slot: SlotId::from("body"),
        attachment: AttachmentId::from("body_image"),
        alpha,
    }
}

fn full(width: u32, height: u32) -> ImageAlphaInput {
    ImageAlphaInput::new(width, height, vec![1.0; (width * height) as usize])
}

fn triangle_area(a: Vec2, b: Vec2, c: Vec2) -> f64 {
    0.5 * ((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x))
}

fn total_area(vertices: &[Vec2], triangles: &[[u16; 3]]) -> f64 {
    triangles
        .iter()
        .map(|triangle| {
            triangle_area(
                vertices[triangle[0] as usize],
                vertices[triangle[1] as usize],
                vertices[triangle[2] as usize],
            )
        })
        .sum()
}

/// Index of the vertex whose local coordinates equal the expected point.
fn find_vertex(vertices: &[Vec2], expected: Vec2) -> usize {
    vertices
        .iter()
        .position(|vertex| {
            (vertex.x - expected.x).abs() <= 1e-12 && (vertex.y - expected.y).abs() <= 1e-12
        })
        .unwrap_or_else(|| panic!("no vertex at ({}, {})", expected.x, expected.y))
}

#[test]
fn conversion_preserves_identity_pivot_placement_and_size_mapping() {
    let region = Some([2, 3, 4, 2]);
    let size = Vec2::new(2.0, 1.0);
    let doc = document(region, size);
    let pivot = doc.skins[0].slots[0].attachments[0].pivot;
    let mut store = DocumentStore::new(doc).expect("store starts validated");

    let revision = store
        .apply(0, command(full(4, 2)))
        .expect("full alpha mask converts");
    assert_eq!(revision, 1);
    let doc = store.document();
    assert_eq!(doc.schema_version, SCHEMA_VERSION_V2);
    assert_eq!(doc.slots[0].bone, NodeId::from("root"));
    assert_eq!(
        doc.slots[0].default_attachment,
        Some(AttachmentId::from("body_image"))
    );
    assert_eq!(doc.skins[0].slots[0].slot, SlotId::from("body"));
    let attachment = &doc.skins[0].slots[0].attachments[0];
    assert_eq!(attachment.id, AttachmentId::from("body_image"));
    assert_eq!(attachment.name, "Hero Body");
    assert_eq!(attachment.pivot, pivot);
    let AttachmentKind::Mesh {
        asset,
        region: stored_region,
        vertices,
        uvs,
        triangles,
        bone_influences,
        bone_weight_locks,
        corrective_shapes: _,
    } = &attachment.kind
    else {
        panic!("expected a mesh attachment");
    };
    assert_eq!(asset, &AssetId::new("hero_body"));
    assert_eq!(*stored_region, region);
    assert!(bone_influences.is_empty());
    assert!(
        bone_weight_locks.is_empty(),
        "conversion clears weight locks"
    );

    // The displayed image rectangle maps onto attachment-local space with the
    // pivot at its centre and the pixel row 0 at local +y.
    assert_eq!(vertices.len(), 4);
    assert_eq!(triangles.len(), 2);
    assert_eq!(
        vertices[find_vertex(vertices, Vec2::new(-1.0, 0.5))],
        Vec2::new(-1.0, 0.5)
    );
    assert_eq!(
        vertices[find_vertex(vertices, Vec2::new(1.0, 0.5))],
        Vec2::new(1.0, 0.5)
    );
    assert_eq!(
        vertices[find_vertex(vertices, Vec2::new(-1.0, -0.5))],
        Vec2::new(-1.0, -0.5)
    );
    assert_eq!(
        vertices[find_vertex(vertices, Vec2::new(1.0, -0.5))],
        Vec2::new(1.0, -0.5)
    );
    for (expected, uv) in [
        (Vec2::new(-1.0, 0.5), Vec2::new(0.0, 0.0)),
        (Vec2::new(1.0, 0.5), Vec2::new(1.0, 0.0)),
        (Vec2::new(-1.0, -0.5), Vec2::new(0.0, 1.0)),
        (Vec2::new(1.0, -0.5), Vec2::new(1.0, 1.0)),
    ] {
        let index = find_vertex(vertices, expected);
        assert!((uvs[index].x - uv.x).abs() <= 1e-12);
        assert!((uvs[index].y - uv.y).abs() <= 1e-12);
    }
    // Every stored triangle is counter-clockwise in Y-up rig space and the
    // covered area is the displayed image rectangle.
    for triangle in triangles {
        let area = triangle_area(
            vertices[triangle[0] as usize],
            vertices[triangle[1] as usize],
            vertices[triangle[2] as usize],
        );
        assert!(area > 0.0, "triangle wound clockwise");
    }
    assert!((total_area(vertices, triangles) - 2.0).abs() <= 1e-12);
    store
        .document()
        .validate()
        .expect("converted document validates");
}

#[test]
fn asymmetric_region_uv_orientation_is_top_left_to_bottom_right() {
    let region = Some([1, 1, 4, 2]);
    let size = Vec2::new(2.0, 1.0);
    let geometry = image_alpha_mesh(region, size, &full(4, 2)).expect("full mask converts");
    assert_eq!(geometry.vertices.len(), 4);
    for (local, uv) in [
        (Vec2::new(-1.0, 0.5), Vec2::new(0.0, 0.0)),
        (Vec2::new(1.0, 0.5), Vec2::new(1.0, 0.0)),
        (Vec2::new(-1.0, -0.5), Vec2::new(0.0, 1.0)),
        (Vec2::new(1.0, -0.5), Vec2::new(1.0, 1.0)),
    ] {
        let index = find_vertex(&geometry.vertices, local);
        assert!((geometry.uvs[index].x - uv.x).abs() <= 1e-12);
        assert!((geometry.uvs[index].y - uv.y).abs() <= 1e-12);
    }
    // The pixel-to-local y flip keeps every triangle counter-clockwise.
    for triangle in &geometry.triangles {
        let area = triangle_area(
            geometry.vertices[triangle[0] as usize],
            geometry.vertices[triangle[1] as usize],
            geometry.vertices[triangle[2] as usize],
        );
        assert!(area > 0.0);
    }
}

#[test]
fn grid_density_adds_interior_vertices_and_keeps_the_area() {
    let boundary =
        image_alpha_mesh(None, Vec2::new(4.0, 4.0), &full(4, 4)).expect("boundary-only mesh");
    let dense = image_alpha_mesh(
        None,
        Vec2::new(4.0, 4.0),
        &full(4, 4).with_grid_step(Some(1)),
    )
    .expect("dense mesh");
    assert!(dense.vertices.len() > boundary.vertices.len());
    assert!(dense.triangles.len() > boundary.triangles.len());
    assert!((total_area(&dense.vertices, &dense.triangles) - 16.0).abs() <= 1e-12);
}

#[test]
fn hole_is_excluded_from_the_mesh() {
    let mut coverage = vec![1.0f32; 36];
    for y in 2..4 {
        for x in 2..4 {
            coverage[y * 6 + x] = 0.0;
        }
    }
    let doc = document(None, Vec2::new(6.0, 6.0));
    let mut store = DocumentStore::new(doc).expect("store starts validated");
    store
        .apply(0, command(ImageAlphaInput::new(6, 6, coverage)))
        .expect("holed mask converts");
    let doc = store.document();
    let AttachmentKind::Mesh {
        vertices,
        triangles,
        ..
    } = &doc.skins[0].slots[0].attachments[0].kind
    else {
        panic!("expected a mesh attachment");
    };
    // Local coordinates center on 3, so the hole covers (-1, 1) squared.
    for vertex in vertices {
        assert!(
            !(vertex.x > -1.0 && vertex.x < 1.0 && vertex.y > -1.0 && vertex.y < 1.0),
            "vertex ({}, {}) landed inside the hole",
            vertex.x,
            vertex.y
        );
    }
    assert!((total_area(vertices, triangles) - 32.0).abs() <= 1e-9);
    doc.validate().expect("holed mesh validates");
}

#[test]
fn empty_mask_rejects_without_touching_the_store() {
    let mut store = DocumentStore::new(document(None, Vec2::new(2.0, 2.0))).expect("store");
    let before = store.snapshot();
    let error = store
        .apply(0, command(ImageAlphaInput::new(2, 2, vec![0.0; 4])))
        .expect_err("empty mask must be rejected");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(error.message.contains("no solid pixel"));
    assert_eq!(store.revision(), 0);
    assert_eq!(store.snapshot(), before);
    assert_eq!(
        store.undo(0),
        Err(CommandError {
            code: ErrorCode::InvalidArgument,
            message: "nothing to undo".to_owned(),
            expected: None,
            actual: None,
            variant: None,
        })
    );
}

#[test]
fn round_trips_through_json_and_ron() {
    let mut store =
        DocumentStore::new(document(Some([0, 0, 2, 3]), Vec2::new(2.0, 3.0))).expect("store");
    store
        .apply(0, command(full(2, 3)))
        .expect("full alpha mask converts");
    let converted = store.document().clone();
    let json = converted.to_json().expect("serializes to JSON");
    let ron = converted.to_ron().expect("serializes to RON");
    let from_json = AnimDocument::from_json(&json).expect("JSON round trip validates");
    let from_ron = AnimDocument::from_ron(&ron).expect("RON round trip validates");
    assert_eq!(from_json, converted);
    assert_eq!(from_ron, converted);
    assert_eq!(from_json.schema_version, SCHEMA_VERSION_V2);
    assert_eq!(
        from_json.skins[0].slots[0].attachments[0].id,
        AttachmentId::from("body_image")
    );
}

#[test]
fn version_gating_and_undo_redo_restore_the_image() {
    let mut store = DocumentStore::new(document(None, Vec2::new(2.0, 2.0))).expect("store");
    assert_eq!(store.document().schema_version, SCHEMA_VERSION);
    store
        .apply(0, command(full(2, 2)))
        .expect("conversion upgrades to v2");
    assert_eq!(store.document().schema_version, SCHEMA_VERSION_V2);
    assert!(matches!(
        store.document().skins[0].slots[0].attachments[0].kind,
        AttachmentKind::Mesh { .. }
    ));

    store.undo(1).expect("undo restores the image attachment");
    assert_eq!(store.document().schema_version, SCHEMA_VERSION);
    assert!(matches!(
        store.document().skins[0].slots[0].attachments[0].kind,
        AttachmentKind::Image { .. }
    ));
    store.redo(2).expect("redo restores the mesh attachment");
    assert_eq!(store.document().schema_version, SCHEMA_VERSION_V2);
    assert!(matches!(
        store.document().skins[0].slots[0].attachments[0].kind,
        AttachmentKind::Mesh { .. }
    ));
}

#[test]
fn invalid_alpha_density_region_and_shape_are_rejected_atomically() {
    let mut store =
        DocumentStore::new(document(Some([0, 0, 4, 2]), Vec2::new(4.0, 2.0))).expect("store");
    let before = store.snapshot();

    let region_error = store
        .apply(0, command(full(2, 2)))
        .expect_err("region mismatch must be rejected");
    assert_eq!(region_error.code, ErrorCode::InvalidArgument);
    assert!(region_error.message.contains("source region"));

    let density_error = store
        .apply(0, command(full(4, 2).with_grid_step(Some(0))))
        .expect_err("zero grid step must be rejected");
    assert_eq!(density_error.code, ErrorCode::InvalidArgument);

    let length_error = store
        .apply(0, command(ImageAlphaInput::new(4, 2, vec![1.0; 3])))
        .expect_err("coverage length mismatch must be rejected");
    assert_eq!(length_error.code, ErrorCode::InvalidArgument);

    let threshold_error = store
        .apply(
            0,
            command(ImageAlphaInput {
                width: 4,
                height: 2,
                coverage: vec![1.0; 8],
                threshold: 1.5,
                grid_step: None,
            }),
        )
        .expect_err("out-of-range threshold must be rejected");
    assert_eq!(threshold_error.code, ErrorCode::InvalidArgument);

    assert_eq!(store.revision(), 0);
    assert_eq!(store.snapshot(), before);
}

#[test]
fn non_image_attachment_and_unknown_ids_are_rejected() {
    let mut store = DocumentStore::new(document(None, Vec2::new(1.0, 1.0))).expect("store");
    store.apply(0, command(full(1, 1))).expect("converts");
    let error = store
        .apply(1, command(full(1, 1)))
        .expect_err("already converted attachment is not an image");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(error.message.contains("not an image"));

    let mut store = DocumentStore::new(document(None, Vec2::new(1.0, 1.0))).expect("store");
    let unknown_attachment = store
        .apply(
            0,
            Command::ConvertImageAttachmentToMesh {
                slot: SlotId::from("body"),
                attachment: AttachmentId::from("missing"),
                alpha: full(1, 1),
            },
        )
        .expect_err("unknown attachment must be rejected");
    assert_eq!(unknown_attachment.code, ErrorCode::UnknownId);

    let unknown_slot = store
        .apply(
            0,
            Command::ConvertImageAttachmentToMesh {
                slot: SlotId::from("missing"),
                attachment: AttachmentId::from("body_image"),
                alpha: full(1, 1),
            },
        )
        .expect_err("unknown slot must be rejected");
    assert_eq!(unknown_slot.code, ErrorCode::UnknownId);
    assert_eq!(store.revision(), 0);
}

#[test]
fn wire_command_round_trips_through_json() {
    let mut store = DocumentStore::new(document(None, Vec2::new(2.0, 2.0))).expect("store");
    let request = serde_json::json!({
        "base_revision": 0,
        "command": {
            "type": "convert_image_attachment_to_mesh",
            "slot": "body",
            "attachment": "body_image",
            "alpha": {
                "width": 2,
                "height": 2,
                "coverage": [1.0, 1.0, 1.0, 1.0],
                "grid_step": 1
            }
        }
    });
    let response = store.apply_json(&request.to_string());
    assert!(response.contains("\"ok\":true"), "{response}");
    assert_eq!(store.revision(), 1);
    assert_eq!(store.document().schema_version, SCHEMA_VERSION_V2);
    assert!(matches!(
        store.document().skins[0].slots[0].attachments[0].kind,
        AttachmentKind::Mesh { .. }
    ));
    // The same command re-serializes to the same wire shape.
    let command_json = serde_json::to_string(&command(full(2, 2))).expect("command serializes");
    let parsed: Command = serde_json::from_str(&command_json).expect("command parses");
    assert_eq!(parsed, command(full(2, 2)));
}

#[test]
fn batch_rolls_back_when_one_conversion_fails() {
    let mut store = DocumentStore::new(document(None, Vec2::new(2.0, 2.0))).expect("store");
    let error = store
        .apply(
            0,
            Command::Batch {
                commands: vec![
                    command(full(2, 2)),
                    command(ImageAlphaInput::new(2, 2, vec![0.0; 4])),
                ],
            },
        )
        .expect_err("batch fails atomically");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(store.revision(), 0);
    assert!(matches!(
        store.document().skins[0].slots[0].attachments[0].kind,
        AttachmentKind::Image { .. }
    ));
}

#[test]
fn geometry_helpers_reject_invalid_size_and_coverage() {
    assert_eq!(
        image_alpha_mesh(None, Vec2::new(0.0, 1.0), &full(1, 1)),
        Err(ImageMeshError::InvalidSize {
            size: Vec2::new(0.0, 1.0)
        })
    );
    assert_eq!(
        image_alpha_mesh(
            None,
            Vec2::new(1.0, 1.0),
            &ImageAlphaInput::new(2, 2, vec![1.0; 3])
        ),
        Err(ImageMeshError::Alpha(
            AlphaContourError::CoverageLengthMismatch {
                expected: 4,
                actual: 3
            }
        ))
    );
    assert_eq!(
        image_alpha_mesh(Some([0, 0, 1, 1]), Vec2::new(1.0, 1.0), &full(2, 1)),
        Err(ImageMeshError::RegionMismatch {
            region_width: 1,
            region_height: 1,
            width: 2,
            height: 1
        })
    );
    assert!(matches!(
        image_alpha_mesh(
            None,
            Vec2::new(1.0, 1.0),
            &ImageAlphaInput::new(1, 1, vec![0.0])
        ),
        Err(ImageMeshError::EmptyMask)
    ));
    // The direct helper is atomic too: a rejected input never yields geometry.
    let mut doc = document(None, Vec2::new(1.0, 1.0));
    let error = convert_image_attachment_to_mesh(
        &mut doc,
        &SlotId::from("body"),
        &AttachmentId::from("body_image"),
        &ImageAlphaInput::new(1, 1, vec![0.0]),
    );
    assert_eq!(error, Err(ImageMeshError::EmptyMask));
    assert!(matches!(
        doc.skins[0].slots[0].attachments[0].kind,
        AttachmentKind::Image { .. }
    ));
    // A conversion failure leaves a schema-valid document unchanged.
    doc.validate()
        .expect("rejected conversion leaves a valid document");
}
