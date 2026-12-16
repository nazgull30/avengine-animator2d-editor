//! Revisioned linked mesh commands: creation in another skin of the source's
//! slot, one-hop sharing, detaching into an independent concrete mesh, v1/v2 to
//! v3 upgrades only when needed, dangling-link protection, JSON/RON round trips
//! and undo/redo.

use avengine_animator_document::{Command, DocumentStore, ErrorCode, ImageAlphaInput};
use avengine_animator_runtime::{SampleRequest, mesh_drawables, sample};
use avengine_animator_schema::{
    AnimDocument, AssetId, AttachmentId, AttachmentKey, AttachmentKind, AttachmentTrack, Clip,
    ClipId, Pivot, SCHEMA_VERSION, SCHEMA_VERSION_V2, SCHEMA_VERSION_V3, SkinId, SlotId, Vec2,
};

const MESH_RON: &str = r#"(
    schema_version: 2,
    name: "linked_mesh_commands",
    units: (pixels_per_unit: 1.0),
    skeleton: (nodes: [(
        id: "root",
        name: "Root",
        parent: None,
        rest: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
        local: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
        length: None,
    )]),
    slots: [(
        id: "body",
        name: "Body",
        bone: "root",
        layer: "base",
        default_attachment: Some("body_mesh"),
        draw_order: 0,
    )],
    skins: [
        (
            id: "default",
            name: "Default",
            slots: [(
                slot: "body",
                attachments: [(
                    id: "body_mesh",
                    name: "Body Mesh",
                    pivot: (offset: (x: 1.0, y: 2.0), rotation_rad: 0.0),
                    kind: (
                        kind: "mesh",
                        asset: "hero_body",
                        region: Some([0, 0, 4, 4]),
                        vertices: [(x: 0.0, y: 0.0), (x: 1.0, y: 0.0), (x: 0.0, y: 1.0)],
                        uvs: [(x: 0.0, y: 0.0), (x: 1.0, y: 0.0), (x: 0.0, y: 1.0)],
                        triangles: [[0, 1, 2]],
                        bone_influences: [(bone: "root", weights: [1.0, 1.0, 1.0])],
                    ),
                )],
            )],
        ),
        (id: "alt", name: "Alt", slots: []),
    ],
    default_skin: "default",
    layers: [(id: "base", name: "Base", visible: true, locked: false, mask: None)],
)"#;

const IMAGE_RON: &str = r#"(
    schema_version: 1,
    name: "image_to_link",
    units: (pixels_per_unit: 1.0),
    skeleton: (nodes: [(
        id: "root",
        name: "Root",
        parent: None,
        rest: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
        local: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
        length: None,
    )]),
    slots: [(
        id: "body",
        name: "Body",
        bone: "root",
        layer: "base",
        default_attachment: Some("body_image"),
        draw_order: 0,
    )],
    skins: [
        (
            id: "default",
            name: "Default",
            slots: [(
                slot: "body",
                attachments: [(
                    id: "body_image",
                    name: "Body Image",
                    pivot: (offset: (x: 2.0, y: 0.0), rotation_rad: 0.0),
                    kind: (kind: "image", asset: "hero_body", region: None, size: (x: 1.0, y: 1.0)),
                )],
            )],
        ),
        (id: "alt", name: "Alt", slots: []),
    ],
    default_skin: "default",
    layers: [(id: "base", name: "Base", visible: true, locked: false, mask: None)],
)"#;

fn mesh_store() -> DocumentStore {
    DocumentStore::new(AnimDocument::from_ron(MESH_RON).expect("mesh fixture validates"))
        .expect("store")
}

fn image_store() -> DocumentStore {
    DocumentStore::new(AnimDocument::from_ron(IMAGE_RON).expect("image fixture validates"))
        .expect("store")
}

fn create_command(source: &str, skin: &str, id: &str) -> Command {
    Command::CreateLinkedMeshAttachment {
        source: AttachmentId::from(source),
        skin: SkinId::from(skin),
        id: AttachmentId::from(id),
        name: "Body Link".to_owned(),
        asset: AssetId::from("hero_body_alt"),
        region: Some([4, 8, 16, 16]),
        pivot: None,
    }
}

fn attachment<'a>(
    doc: &'a AnimDocument,
    skin: usize,
    slot: usize,
    index: usize,
) -> &'a AttachmentKind {
    &doc.skins[skin].slots[slot].attachments[index].kind
}

fn mesh_parts(kind: &AttachmentKind) -> (&[Vec2], &[Vec2], &[[u16; 3]]) {
    match kind {
        AttachmentKind::Mesh {
            vertices,
            uvs,
            triangles,
            ..
        } => (vertices, uvs, triangles),
        other => panic!("expected a concrete mesh, got {other:?}"),
    }
}

/// Add the skin-switching clip that selects the link in the `alt` skin.
fn with_switch_clip(document: &AnimDocument) -> AnimDocument {
    let mut next = document.clone();
    next.clips.push(Clip {
        id: ClipId::from("switch_alt"),
        name: "Switch to Alt".to_owned(),
        duration_s: 1.0,
        looping: false,
        mask: None,
        transform_tracks: vec![],
        attachment_tracks: vec![AttachmentTrack {
            slot: SlotId::from("body"),
            keys: vec![AttachmentKey {
                time_s: 0.0,
                attachment: Some(AttachmentId::from("body_link")),
            }],
        }],
        draw_order_tracks: vec![],
        influence_tracks: vec![],
        events: vec![],
    });
    next.validate().expect("switch clip fixture validates");
    next
}

fn request(skin: &str, clip: Option<&str>) -> SampleRequest {
    SampleRequest {
        clip: clip.map(Into::into),
        pose: None,
        skin: skin.into(),
        time_s: 0.0,
    }
}

fn points(draw: &avengine_animator_runtime::MeshDraw) -> Vec<(f64, f64)> {
    draw.positions
        .iter()
        .map(|point| (point.x, point.y))
        .collect()
}

#[test]
fn create_inserts_a_link_into_another_skin_without_copying_geometry() {
    let mut store = mesh_store();
    let before = store.snapshot();
    assert_eq!(store.document().schema_version, SCHEMA_VERSION_V2);

    let revision = store
        .apply(0, create_command("body_mesh", "alt", "body_link"))
        .expect("link creation upgrades to v3");
    assert_eq!(store.revision(), revision);
    assert_eq!(store.document().schema_version, SCHEMA_VERSION_V3);

    let document = store.document();
    // The `alt` skin had no slot entry; creation adds one for the same slot.
    assert_eq!(document.skins[1].slots.len(), 1);
    assert_eq!(document.skins[1].slots[0].slot, SlotId::from("body"));
    let link = &document.skins[1].slots[0].attachments[0];
    assert_eq!(link.id, AttachmentId::from("body_link"));
    assert_eq!(link.name, "Body Link");
    // The pivot defaults to the source attachment's pivot.
    assert_eq!(
        link.pivot,
        Pivot {
            offset: Vec2::new(1.0, 2.0),
            rotation_rad: 0.0
        }
    );
    match &link.kind {
        AttachmentKind::LinkedMesh {
            source,
            asset,
            region,
        } => {
            assert_eq!(source, &AttachmentId::from("body_mesh"));
            assert_eq!(asset.as_str(), "hero_body_alt");
            assert_eq!(*region, Some([4, 8, 16, 16]));
        }
        other => panic!("expected a linked mesh, got {other:?}"),
    }
    // The link copied no geometry: the source still owns the only vertices.
    let json = document.to_json().expect("serializes as JSON");
    assert!(json.contains("\"kind\": \"linked_mesh\""));
    let ron = document.to_ron().expect("serializes as RON");
    assert_eq!(
        AnimDocument::from_json(&json).expect("JSON round trip validates"),
        *document
    );
    assert_eq!(
        AnimDocument::from_ron(&ron).expect("RON round trip validates"),
        *document
    );

    // Undo restores the v2 document byte for byte; redo restores the link.
    store.undo(1).expect("undo removes the link");
    assert_eq!(store.document().schema_version, SCHEMA_VERSION_V2);
    assert_eq!(store.snapshot().document, before.document);
    store.redo(2).expect("redo restores the link");
    assert_eq!(store.document().schema_version, SCHEMA_VERSION_V3);
    assert!(matches!(
        attachment(store.document(), 1, 0, 0),
        AttachmentKind::LinkedMesh { .. }
    ));
}

#[test]
fn create_honours_an_explicit_pivot_and_region() {
    let mut store = mesh_store();
    store
        .apply(
            0,
            Command::CreateLinkedMeshAttachment {
                source: AttachmentId::from("body_mesh"),
                skin: SkinId::from("alt"),
                id: AttachmentId::from("body_link"),
                name: String::new(),
                asset: AssetId::from("hero_body_alt"),
                region: None,
                pivot: Some(Pivot {
                    offset: Vec2::new(-3.0, 0.5),
                    rotation_rad: 0.25,
                }),
            },
        )
        .expect("explicit pivot and region");
    let link = &store.document().skins[1].slots[0].attachments[0];
    assert_eq!(
        link.pivot,
        Pivot {
            offset: Vec2::new(-3.0, 0.5),
            rotation_rad: 0.25
        }
    );
    match &link.kind {
        AttachmentKind::LinkedMesh { region, .. } => assert_eq!(*region, None),
        other => panic!("expected a linked mesh, got {other:?}"),
    }
}

#[test]
fn create_rejects_invalid_sources_skins_and_duplicate_ids_atomically() {
    let mut store = mesh_store();
    let before = store.snapshot();

    let missing_source = store
        .apply(0, create_command("missing", "alt", "body_link"))
        .expect_err("unknown source");
    assert_eq!(missing_source.code, ErrorCode::UnknownId);

    let missing_skin = store
        .apply(0, create_command("body_mesh", "missing", "body_link"))
        .expect_err("unknown skin");
    assert_eq!(missing_skin.code, ErrorCode::UnknownId);

    let duplicate = store
        .apply(0, create_command("body_mesh", "default", "body_mesh"))
        .expect_err("duplicate attachment id");
    assert_eq!(duplicate.code, ErrorCode::InvalidArgument);
    assert!(duplicate.message.contains("already exists"));

    // A target in the source's own skin is allowed but still needs a free id.
    let non_mesh = {
        let mut image = image_store();
        image
            .apply(0, create_command("body_image", "alt", "body_link"))
            .expect_err("image sources are not concrete meshes")
    };
    assert_eq!(non_mesh.code, ErrorCode::InvalidArgument);

    assert_eq!(store.revision(), 0);
    assert_eq!(store.snapshot(), before);
}

#[test]
fn two_skin_switching_shares_geometry_until_detach() {
    let mut store = mesh_store();
    store
        .apply(0, create_command("body_mesh", "alt", "body_link"))
        .expect("link creation");
    store
        .apply(
            1,
            Command::ReplaceDocument {
                document: with_switch_clip(store.document()),
            },
        )
        .expect("switch clip");

    let document = store.document();
    let default_sample = sample(document, &request("default", None)).expect("default sample");
    let alt_sample = sample(document, &request("alt", Some("switch_alt"))).expect("alt sample");
    let default_draws = mesh_drawables(document, &default_sample).expect("default draws");
    let alt_draws = mesh_drawables(document, &alt_sample).expect("alt draws");
    let source_draw = &default_draws[0];
    let link_draw = &alt_draws[0];

    // Two skins, one target slot, distinct textures over the same geometry.
    assert_eq!(source_draw.attachment, AttachmentId::from("body_mesh"));
    assert_eq!(link_draw.attachment, AttachmentId::from("body_link"));
    assert_eq!(link_draw.source_attachment, AttachmentId::from("body_mesh"));
    assert_eq!(link_draw.asset.as_str(), "hero_body_alt");
    assert_eq!(link_draw.region, Some([4, 8, 16, 16]));
    // Creation defaulted the pivot to the source pivot, so positions coincide.
    assert_eq!(link_draw.positions, source_draw.positions);
    assert_eq!(link_draw.uvs, source_draw.uvs);
    assert_eq!(link_draw.indices, source_draw.indices);

    // A source geometry edit is reflected by the link while it is shared.
    let mut edited = store.document().clone();
    match &mut edited.skins[0].slots[0].attachments[0].kind {
        AttachmentKind::Mesh { vertices, .. } => {
            vertices[1] = Vec2::new(2.0, 0.0);
            vertices[2] = Vec2::new(0.0, 2.0);
        }
        other => panic!("expected a concrete mesh, got {other:?}"),
    }
    edited.validate().expect("edited source validates");
    store
        .apply(2, Command::ReplaceDocument { document: edited })
        .expect("source edit commits");
    let edited_sample =
        sample(store.document(), &request("alt", Some("switch_alt"))).expect("edited alt sample");
    let edited_link = mesh_drawables(store.document(), &edited_sample)
        .expect("edited alt draws")
        .remove(0);
    assert_ne!(edited_link.positions, link_draw.positions);
    assert_eq!(
        points(&edited_link),
        vec![(1.0, 2.0), (3.0, 2.0), (1.0, 4.0)]
    );

    // Detaching copies the currently shared geometry and weights.
    let source_before = attachment(store.document(), 0, 0, 0).clone();
    store
        .apply(
            3,
            Command::DetachLinkedMeshAttachment {
                slot: SlotId::from("body"),
                attachment: AttachmentId::from("body_link"),
            },
        )
        .expect("detach");
    assert_eq!(store.document().schema_version, SCHEMA_VERSION_V3);
    let detached = &store.document().skins[1].slots[0].attachments[0];
    assert_eq!(detached.id, AttachmentId::from("body_link"));
    assert_eq!(detached.name, "Body Link");
    assert_eq!(
        detached.pivot,
        store.document().skins[0].slots[0].attachments[0].pivot
    );

    let (expected_vertices, expected_uvs, expected_triangles) = mesh_parts(&source_before);
    let (vertices, uvs, triangles) = mesh_parts(&detached.kind);
    assert_eq!(vertices, expected_vertices);
    assert_eq!(uvs, expected_uvs);
    assert_eq!(triangles, expected_triangles);
    match &detached.kind {
        AttachmentKind::Mesh {
            asset,
            region,
            bone_influences,
            ..
        } => {
            // The link's own texture and region survive detaching.
            assert_eq!(asset.as_str(), "hero_body_alt");
            assert_eq!(*region, Some([4, 8, 16, 16]));
            assert_eq!(bone_influences.len(), 1);
            assert_eq!(bone_influences[0].weights, vec![1.0, 1.0, 1.0]);
        }
        other => panic!("expected a concrete mesh, got {other:?}"),
    }

    // A later source edit no longer moves the detached attachment.
    let detached_before = detached.kind.clone();
    let mut edited_again = store.document().clone();
    match &mut edited_again.skins[0].slots[0].attachments[0].kind {
        AttachmentKind::Mesh { vertices, .. } => {
            vertices[1] = Vec2::new(4.0, 0.0);
        }
        other => panic!("expected a concrete mesh, got {other:?}"),
    }
    edited_again.validate().expect("second edit validates");
    store
        .apply(
            4,
            Command::ReplaceDocument {
                document: edited_again,
            },
        )
        .expect("second source edit commits");
    assert_eq!(
        store.document().skins[1].slots[0].attachments[0].kind,
        detached_before
    );
    let later_sample =
        sample(store.document(), &request("alt", Some("switch_alt"))).expect("later alt sample");
    let later_link = mesh_drawables(store.document(), &later_sample)
        .expect("later alt draws")
        .remove(0);
    assert_eq!(points(&later_link), points(&edited_link));

    // The detached mesh is now an independent concrete attachment.
    let json = store.document().to_json().expect("serializes");
    let reparsed = AnimDocument::from_json(&json).expect("JSON round trip validates");
    assert_eq!(reparsed, *store.document());
    assert_eq!(
        AnimDocument::from_ron(&store.document().to_ron().expect("RON")).expect("RON"),
        *store.document()
    );
}

#[test]
fn detach_rejects_non_links_and_unknown_ids_atomically() {
    let mut store = mesh_store();
    store
        .apply(0, create_command("body_mesh", "alt", "body_link"))
        .expect("link creation");
    let before = store.snapshot();

    let concrete = store
        .apply(
            1,
            Command::DetachLinkedMeshAttachment {
                slot: SlotId::from("body"),
                attachment: AttachmentId::from("body_mesh"),
            },
        )
        .expect_err("a concrete mesh is not a link");
    assert_eq!(concrete.code, ErrorCode::InvalidArgument);
    assert!(concrete.message.contains("not a linked mesh"));

    let unknown_slot = store
        .apply(
            1,
            Command::DetachLinkedMeshAttachment {
                slot: SlotId::from("missing"),
                attachment: AttachmentId::from("body_link"),
            },
        )
        .expect_err("unknown slot");
    assert_eq!(unknown_slot.code, ErrorCode::UnknownId);

    let unknown_attachment = store
        .apply(
            1,
            Command::DetachLinkedMeshAttachment {
                slot: SlotId::from("body"),
                attachment: AttachmentId::from("missing"),
            },
        )
        .expect_err("unknown attachment");
    assert_eq!(unknown_attachment.code, ErrorCode::UnknownId);

    assert_eq!(store.snapshot(), before);
}

#[test]
fn a_batch_upgrades_a_v1_document_to_v3_only_when_a_link_is_created() {
    let mut store = image_store();
    assert_eq!(store.document().schema_version, SCHEMA_VERSION);

    // Conversion alone only needs v2.
    let mut conversion_only = image_store();
    conversion_only
        .apply(
            0,
            Command::ConvertImageAttachmentToMesh {
                slot: SlotId::from("body"),
                attachment: AttachmentId::from("body_image"),
                alpha: ImageAlphaInput::new(1, 1, vec![1.0]),
            },
        )
        .expect("conversion");
    assert_eq!(conversion_only.document().schema_version, SCHEMA_VERSION_V2);

    store
        .apply(
            0,
            Command::Batch {
                commands: vec![
                    Command::ConvertImageAttachmentToMesh {
                        slot: SlotId::from("body"),
                        attachment: AttachmentId::from("body_image"),
                        alpha: ImageAlphaInput::new(1, 1, vec![1.0]),
                    },
                    create_command("body_image", "alt", "body_link"),
                ],
            },
        )
        .expect("the batch creates a link from the converted mesh");
    assert_eq!(store.document().schema_version, SCHEMA_VERSION_V3);
    assert!(matches!(
        attachment(store.document(), 1, 0, 0),
        AttachmentKind::LinkedMesh { .. }
    ));

    store.undo(1).expect("undo the batch");
    assert_eq!(store.document().schema_version, SCHEMA_VERSION);
    assert!(matches!(
        attachment(store.document(), 0, 0, 0),
        AttachmentKind::Image { .. }
    ));
    store.redo(2).expect("redo the batch");
    assert_eq!(store.document().schema_version, SCHEMA_VERSION_V3);
}

#[test]
fn replacing_the_source_document_cannot_leave_a_dangling_link() {
    let mut store = mesh_store();
    store
        .apply(0, create_command("body_mesh", "alt", "body_link"))
        .expect("link creation");
    let before = store.snapshot();

    // Deleting the source is rejected as an invalid document.
    let mut deleted = store.document().clone();
    deleted.skins[0].slots[0].attachments.clear();
    let delete_error = store
        .apply(1, Command::ReplaceDocument { document: deleted })
        .expect_err("a missing source is rejected");
    assert_eq!(delete_error.code, ErrorCode::InvalidDocument);
    assert_eq!(store.snapshot(), before);

    // Replacing the source with a non-mesh attachment is rejected too.
    let mut replaced = store.document().clone();
    replaced.skins[0].slots[0].attachments[0].kind = AttachmentKind::Image {
        asset: AssetId::from("hero_body"),
        region: None,
        size: Vec2::new(1.0, 1.0),
    };
    let replace_error = store
        .apply(1, Command::ReplaceDocument { document: replaced })
        .expect_err("a non-mesh source is rejected");
    assert_eq!(replace_error.code, ErrorCode::InvalidDocument);
    assert_eq!(store.snapshot(), before);
}
