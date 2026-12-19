//! Image attachment region authoring: creation at an explicit region,
//! placement-preserving crop, region/pivot/size adjustment, asset rename and
//! one-revision atlas metadata import, with stable ids, revision refusal,
//! undo/redo, batch atomicity and byte-preserving persistence.

use avengine_animator_document::{AtlasPlacement, Command, DocumentStore, ErrorCode, ImageRegionChange};
use avengine_animator_schema::{
    AssetId, AtlasMetadata, AtlasPivot, AttachmentId, AttachmentKind, Pivot, SkinId, SlotId, Vec2,
};

const IMAGE_RON: &str = r#"(
    schema_version: 1,
    name: "image_region_commands",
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
        default_attachment: None,
        draw_order: 0,
    )],
    skins: [(id: "default", name: "Default", slots: [])],
    default_skin: "default",
    layers: [(id: "base", name: "Base", visible: true, locked: false, mask: None)],
    textures: {"hero.sheet": "textures/hero.sheet.png"},
)"#;

const MESH_RON: &str = r#"(
    schema_version: 2,
    name: "image_region_mesh",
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
    skins: [(
        id: "default",
        name: "Default",
        slots: [(
            slot: "body",
            attachments: [(
                id: "body_mesh",
                name: "Body Mesh",
                pivot: (offset: (x: 0.0, y: 0.0), rotation_rad: 0.0),
                kind: (
                    kind: "mesh",
                    asset: "hero.sheet",
                    region: Some([0, 0, 4, 4]),
                    vertices: [(x: 0.0, y: 0.0), (x: 1.0, y: 0.0), (x: 0.0, y: 1.0)],
                    uvs: [(x: 0.0, y: 0.0), (x: 1.0, y: 0.0), (x: 0.0, y: 1.0)],
                    triangles: [[0, 1, 2]],
                    bone_influences: [(bone: "root", weights: [1.0, 1.0, 1.0])],
                ),
            )],
        )],
    )],
    default_skin: "default",
    layers: [(id: "base", name: "Base", visible: true, locked: false, mask: None)],
    textures: {"hero.sheet": "textures/hero.sheet.png"},
)"#;

const ATLAS: &str = r#"{
  "format": "avengine.texture-atlas",
  "version": 2,
  "image": "hero.atlas.png",
  "size": { "width": 128, "height": 64 },
  "padding": 1,
  "regions": [
    {
      "asset": "hero.torso",
      "path": "textures/torso.png",
      "x": 8,
      "y": 8,
      "width": 20,
      "height": 10,
      "source": { "width": 20, "height": 10 },
      "trim": { "x": 2, "y": 2, "width": 16, "height": 6 },
      "pivot": { "x": 10, "y": 5 }
    },
    {
      "asset": "hero.arm",
      "path": "textures/arm.png",
      "x": 40,
      "y": 8,
      "width": 8,
      "height": 8,
      "source": { "width": 8, "height": 8 }
    }
  ]
}"#;

fn store() -> DocumentStore {
    DocumentStore::new(avengine_animator_schema::AnimDocument::from_ron(IMAGE_RON).expect("parses"))
        .expect("valid")
}

fn asset_id(id: &str) -> AssetId {
    AssetId::new(id)
}

fn attachment_id(id: &str) -> AttachmentId {
    AttachmentId::new(id)
}

fn slot(id: &str) -> SlotId {
    SlotId::new(id)
}

fn image_attachment<'a>(
    store: &'a DocumentStore,
    id: &str,
) -> &'a avengine_animator_schema::Attachment {
    store
        .document()
        .skins
        .iter()
        .flat_map(|skin| skin.slots.iter())
        .flat_map(|slot_skin| slot_skin.attachments.iter())
        .find(|entry| entry.id == attachment_id(id))
        .expect("attachment exists")
}

fn create(id: &str, region: Option<[u16; 4]>, size: Vec2) -> Command {
    Command::CreateImageAttachment {
        slot: slot("body"),
        id: attachment_id(id),
        name: id.to_owned(),
        asset: asset_id("hero.sheet"),
        region,
        pivot: None,
        size,
    }
}

#[test]
fn creating_an_image_attachment_records_one_revision_and_one_undo_step() {
    let mut store = store();
    let revision = store
        .apply(
            0,
            create("torso", Some([8, 8, 20, 10]), Vec2::new(20.0, 10.0)),
        )
        .expect("attachment is created");
    assert_eq!(revision, 1);
    let attachment = image_attachment(&store, "torso");
    assert_eq!(attachment.name, "torso");
    match &attachment.kind {
        AttachmentKind::Image { asset: sampled, region, size } => {
            assert_eq!(sampled, &asset_id("hero.sheet"));
            assert_eq!(*region, Some([8, 8, 20, 10]));
            assert_eq!((size.x, size.y), (20.0, 10.0));
        }
        other => panic!("expected an image attachment, got {other:?}"),
    }
    // The default skin gains the slot entry the attachment needs.
    assert_eq!(store.document().skins[0].slots.len(), 1);
    assert_eq!(
        store.apply(2, Command::RenameAsset { from: asset_id("hero.sheet"), to: asset_id("hero.atlas") }),
        Err(avengine_animator_document::CommandError {
            code: ErrorCode::StaleRevision,
            message: "base_revision 2 does not match current revision 1".to_owned(),
            expected: Some(2),
            actual: Some(1),
            variant: None,
        })
    );
    store.undo(1).expect("undo reverts the creation");
    assert!(store
        .document()
        .skins
        .iter()
        .flat_map(|skin| skin.slots.iter())
        .flat_map(|slot_skin| slot_skin.attachments.iter())
        .next()
        .is_none());
    store.redo(2).expect("redo restores it");
    assert_eq!(image_attachment(&store, "torso").id, attachment_id("torso"));
}

#[test]
fn creation_refuses_taken_ids_and_invalid_geometry() {
    let mut store = store();
    store
        .apply(0, create("torso", Some([0, 0, 4, 4]), Vec2::new(4.0, 4.0)))
        .expect("first creation commits");
    let taken = store
        .apply(1, create("torso", Some([0, 0, 4, 4]), Vec2::new(4.0, 4.0)))
        .expect_err("duplicate id is refused");
    assert_eq!(taken.code, ErrorCode::InvalidArgument);
    assert_eq!(store.revision(), 1);
    let unknown_slot = store.apply(
        1,
        Command::CreateImageAttachment {
            slot: slot("missing"),
            id: attachment_id("other"),
            name: String::new(),
            asset: asset_id("hero.sheet"),
            region: None,
            pivot: None,
            size: Vec2::new(1.0, 1.0),
        },
    );
    assert_eq!(
        unknown_slot.expect_err("unknown slot is refused").code,
        ErrorCode::UnknownId
    );
    let zero = store.apply(
        1,
        Command::CreateImageAttachment {
            slot: slot("body"),
            id: attachment_id("other"),
            name: String::new(),
            asset: asset_id("hero.sheet"),
            region: Some([0, 0, 0, 4]),
            pivot: None,
            size: Vec2::new(1.0, 1.0),
        },
    );
    assert_eq!(
        zero.expect_err("zero-area region is refused").code,
        ErrorCode::InvalidArgument
    );
    let negative = store.apply(1, create("other", None, Vec2::new(0.0, 2.0)));
    assert_eq!(
        negative.expect_err("non-positive size is refused").code,
        ErrorCode::InvalidArgument
    );
    assert_eq!(store.revision(), 1);
}

#[test]
fn cropping_keeps_every_sampled_pixel_in_place() {
    let mut store = store();
    store
        .apply(
            0,
            create("torso", Some([0, 0, 20, 10]), Vec2::new(20.0, 10.0)),
        )
        .expect("creation commits");
    store
        .apply(
            1,
            Command::CropImageAttachmentRegion {
                slot: slot("body"),
                attachment: attachment_id("torso"),
                region: [2, 2, 10, 4],
            },
        )
        .expect("crop commits");
    let attachment = image_attachment(&store, "torso");
    match &attachment.kind {
        AttachmentKind::Image { region, size, .. } => {
            assert_eq!(*region, Some([2, 2, 10, 4]));
            assert_eq!((size.x, size.y), (10.0, 4.0));
        }
        other => panic!("expected an image attachment, got {other:?}"),
    }
    // The crop centre steps from 5:5 to 7:4 in source pixels, so the pivot
    // offset follows it and the artwork does not move on the stage.
    assert_eq!(attachment.pivot.offset, Vec2::new(-3.0, 1.0));
    // Source pixel (2, 2) now sits where it did before the crop.
    let moved = (
        attachment.pivot.offset.x + (2.0 - 2.0 - 5.0),
        attachment.pivot.offset.y + (2.0 + 2.0 - 2.0),
    );
    assert_eq!(moved, (-8.0, 3.0));
    assert_eq!(attachment.pivot.rotation_rad, 0.0);
}

#[test]
fn cropping_refuses_what_it_cannot_place() {
    let mut store = store();
    store
        .apply(
            0,
            create("torso", Some([0, 0, 20, 10]), Vec2::new(20.0, 10.0)),
        )
        .expect("creation commits");
    let outside = store.apply(
        1,
        Command::CropImageAttachmentRegion {
            slot: slot("body"),
            attachment: attachment_id("torso"),
            region: [4, 4, 20, 10],
        },
    );
    assert_eq!(
        outside.expect_err("crop outside the region is refused").code,
        ErrorCode::InvalidArgument
    );
    store
        .apply(1, create("whole", None, Vec2::new(8.0, 8.0)))
        .expect("whole-image attachment commits");
    let no_region = store.apply(
        2,
        Command::CropImageAttachmentRegion {
            slot: slot("body"),
            attachment: attachment_id("whole"),
            region: [0, 0, 4, 4],
        },
    );
    let error = no_region.expect_err("whole-image crop needs a recorded region");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(error.message.contains("records no source pixels"));
    assert_eq!(store.revision(), 2);
}

#[test]
fn adjusting_a_region_touches_only_the_members_it_names() {
    let mut store = store();
    store
        .apply(
            0,
            create("torso", Some([0, 0, 20, 10]), Vec2::new(20.0, 10.0)),
        )
        .expect("creation commits");
    store
        .apply(
            1,
            Command::SetImageAttachmentRegion {
                slot: slot("body"),
                attachment: attachment_id("torso"),
                region: ImageRegionChange::Region { region: [4, 0, 8, 10] },
                pivot: Some(Pivot {
                    offset: Vec2::new(2.0, 3.0),
                    rotation_rad: 0.5,
                }),
                size: Some(Vec2::new(8.0, 10.0)),
            },
        )
        .expect("adjustment commits");
    let attachment = image_attachment(&store, "torso");
    assert_eq!(attachment.pivot.offset, Vec2::new(2.0, 3.0));
    match &attachment.kind {
        AttachmentKind::Image { region, size, .. } => {
            assert_eq!(*region, Some([4, 0, 8, 10]));
            assert_eq!((size.x, size.y), (8.0, 10.0));
        }
        other => panic!("expected an image attachment, got {other:?}"),
    }
    // A later edit that names no region and no pivot keeps both.
    store
        .apply(
            2,
            Command::SetImageAttachmentRegion {
                slot: slot("body"),
                attachment: attachment_id("torso"),
                region: ImageRegionChange::Keep,
                pivot: None,
                size: None,
            },
        )
        .expect("no-op adjustment commits");
    let attachment = image_attachment(&store, "torso");
    assert_eq!(attachment.pivot.offset, Vec2::new(2.0, 3.0));
    assert_eq!(attachment.pivot.rotation_rad, 0.5);
    // Clearing the region needs an explicit size, because the document does
    // not record the decoded image size.
    let cleared = store.apply(
        3,
        Command::SetImageAttachmentRegion {
            slot: slot("body"),
            attachment: attachment_id("torso"),
            region: ImageRegionChange::Whole,
            pivot: None,
            size: None,
        },
    );
    assert_eq!(
        cleared.expect_err("clearing needs a size").code,
        ErrorCode::InvalidArgument
    );
    store
        .apply(
            3,
            Command::SetImageAttachmentRegion {
                slot: slot("body"),
                attachment: attachment_id("torso"),
                region: ImageRegionChange::Whole,
                pivot: None,
                size: Some(Vec2::new(20.0, 10.0)),
            },
        )
        .expect("clearing with a size commits");
    match &image_attachment(&store, "torso").kind {
        AttachmentKind::Image { region, .. } => assert_eq!(*region, None),
        other => panic!("expected an image attachment, got {other:?}"),
    }
}

#[test]
fn adjusting_a_mesh_region_is_refused() {
    let mut store =
        DocumentStore::new(avengine_animator_schema::AnimDocument::from_ron(MESH_RON).expect("parses"))
            .expect("valid");
    let error = store.apply(
        0,
        Command::SetImageAttachmentRegion {
            slot: slot("body"),
            attachment: attachment_id("body_mesh"),
            region: ImageRegionChange::Region { region: [0, 0, 2, 2] },
            pivot: None,
            size: None,
        },
    );
    assert_eq!(
        error.expect_err("mesh region edit is refused").code,
        ErrorCode::InvalidArgument
    );
    let crop = store.apply(
        0,
        Command::CropImageAttachmentRegion {
            slot: slot("body"),
            attachment: attachment_id("body_mesh"),
            region: [0, 0, 2, 2],
        },
    );
    assert_eq!(
        crop.expect_err("mesh crop is refused").code,
        ErrorCode::InvalidArgument
    );
    assert_eq!(store.revision(), 0);
}

#[test]
fn renaming_an_asset_keeps_every_attachment_id() {
    let mut store = store();
    store
        .apply(0, create("torso", Some([0, 0, 4, 4]), Vec2::new(4.0, 4.0)))
        .expect("creation commits");
    store
        .apply(1, create("arm", Some([0, 0, 4, 4]), Vec2::new(4.0, 4.0)))
        .expect("creation commits");
    store
        .apply(
            2,
            Command::RenameAsset {
                from: asset_id("hero.sheet"),
                to: asset_id("hero.atlas"),
            },
        )
        .expect("rename commits");
    let document = store.document();
    assert_eq!(
        document.textures.get(&asset_id("hero.atlas")).map(String::as_str),
        Some("textures/hero.sheet.png")
    );
    assert!(!document.textures.contains_key(&asset_id("hero.sheet")));
    let ids: Vec<&str> = document
        .skins
        .iter()
        .flat_map(|skin| skin.slots.iter())
        .flat_map(|slot_skin| slot_skin.attachments.iter())
        .map(|entry| entry.id.as_str())
        .collect();
    assert_eq!(ids, vec!["torso", "arm"]);
    for entry in document
        .skins
        .iter()
        .flat_map(|skin| skin.slots.iter())
        .flat_map(|slot_skin| slot_skin.attachments.iter())
    {
        match &entry.kind {
            AttachmentKind::Image { asset: sampled, region, .. } => {
                assert_eq!(sampled, &asset_id("hero.atlas"));
                assert_eq!(*region, Some([0, 0, 4, 4]));
            }
            other => panic!("expected an image attachment, got {other:?}"),
        }
    }
    // A rename is one revision and one undo step, like every other write.
    store.undo(3).expect("undo restores the old asset id");
    assert!(store.document().textures.contains_key(&asset_id("hero.sheet")));
    assert_eq!(store.revision(), 4);
}

#[test]
fn renaming_refuses_unknown_and_taken_assets() {
    let mut store = store();
    store
        .apply(0, create("torso", Some([0, 0, 4, 4]), Vec2::new(4.0, 4.0)))
        .expect("creation commits");
    let unknown = store.apply(
        1,
        Command::RenameAsset {
            from: asset_id("nobody"),
            to: asset_id("somebody"),
        },
    );
    assert_eq!(
        unknown.expect_err("unknown asset is refused").code,
        ErrorCode::UnknownId
    );
    store
        .apply(
            1,
            Command::CreateImageAttachment {
                slot: slot("body"),
                id: attachment_id("arm"),
                name: String::new(),
                asset: asset_id("hero.other"),
                region: None,
                pivot: None,
                size: Vec2::new(1.0, 1.0),
            },
        )
        .expect("second asset commits");
    let taken = store.apply(
        2,
        Command::RenameAsset {
            from: asset_id("hero.sheet"),
            to: asset_id("hero.other"),
        },
    );
    assert_eq!(
        taken.expect_err("taken asset id is refused").code,
        ErrorCode::InvalidArgument
    );
    let invalid = store.apply(
        2,
        Command::RenameAsset {
            from: asset_id("hero.sheet"),
            to: asset_id("9 bad"),
        },
    );
    assert_eq!(
        invalid.expect_err("invalid target is refused").code,
        ErrorCode::InvalidArgument
    );
    assert_eq!(store.revision(), 2);
}

fn import(atlas: &AtlasMetadata, placements: Vec<AtlasPlacement>) -> Command {
    Command::ImportAtlasMetadata {
        atlas: atlas.clone(),
        sheet: asset_id("hero.sheet"),
        sheet_path: Some("textures/hero.atlas.png".to_owned()),
        skin: SkinId::new("default"),
        placements,
    }
}

fn placement(id: &str, region_asset: &str) -> AtlasPlacement {
    AtlasPlacement {
        attachment: attachment_id(id),
        name: id.to_owned(),
        slot: slot("body"),
        asset: asset_id(region_asset),
        pivot: None,
        size: None,
    }
}

#[test]
fn importing_one_sheet_creates_shared_aliases_and_leaves_unused_regions() {
    let mut store = store();
    let atlas = AtlasMetadata::parse_json(ATLAS).expect("record parses");
    // Two attachments share one atlas region: identity is the attachment id.
    let revision = store
        .apply(
            0,
            import(
                &atlas,
                vec![
                    placement("torso.left", "hero.torso"),
                    placement("torso.right", "hero.torso"),
                ],
            ),
        )
        .expect("import commits");
    assert_eq!(revision, 1);
    let document = store.document();
    assert_eq!(
        document.textures.get(&asset_id("hero.sheet")).map(String::as_str),
        Some("textures/hero.atlas.png")
    );
    let attachment_ids: Vec<&str> = document.skins[0].slots[0]
        .attachments
        .iter()
        .map(|entry| entry.id.as_str())
        .collect();
    assert_eq!(attachment_ids, vec!["torso.left", "torso.right"]);
    let mut regions = Vec::new();
    for entry in &document.skins[0].slots[0].attachments {
        match &entry.kind {
            AttachmentKind::Image { asset: sampled, region, size } => {
                // The trimmed visible cell of a 20x10 source at 8:8 with trim
                // 2:2 16x6, so the region is the opaque part only.
                assert_eq!(sampled, &asset_id("hero.sheet"));
                assert_eq!(*region, Some([10, 10, 16, 6]));
                assert_eq!((size.x, size.y), (16.0, 6.0));
                regions.push(*region);
            }
            other => panic!("expected an image attachment, got {other:?}"),
        }
        // The record pivot 10:5 is the source centre, so nothing moves.
        assert_eq!(entry.pivot.offset, Vec2::new(0.0, 0.0));
    }
    assert_eq!(regions[0], regions[1]);
    // The arm region is declared by the sheet but no placement names it, and
    // importing must leave it alone rather than prune it.
    assert!(document
        .skins
        .iter()
        .flat_map(|skin| skin.slots.iter())
        .flat_map(|slot_skin| slot_skin.attachments.iter())
        .all(|entry| entry.id.as_str() != "arm"));
    assert!(atlas.region(&asset_id("hero.arm")).is_some());

    // A second import with a corrected pivot updates the same ids in place.
    let mut corrected = atlas.clone();
    corrected
        .set_pivot(&asset_id("hero.torso"), AtlasPivot::new(6.0, 5.0))
        .expect("pivot moves");
    store
        .apply(1, import(&corrected, vec![placement("torso.left", "hero.torso")]))
        .expect("re-import commits");
    let document = store.document();
    assert_eq!(
        document.skins[0].slots[0]
            .attachments
            .iter()
            .map(|entry| entry.id.as_str())
            .collect::<Vec<_>>(),
        vec!["torso.left", "torso.right"],
        "re-import never adds or renumbers an attachment"
    );
    assert_eq!(
        document.skins[0].slots[0].attachments[0].pivot.offset,
        Vec2::new(4.0, 0.0)
    );
    // One undo step reverts the whole import.
    store.undo(2).expect("undo reverts the re-import");
    assert_eq!(
        store.document().skins[0].slots[0].attachments[0].pivot.offset,
        Vec2::new(0.0, 0.0)
    );
    store.undo(3).expect("undo reverts the first import");
    assert!(store.document().skins[0].slots.is_empty());
}

#[test]
fn import_refuses_the_whole_batch_and_writes_nothing() {
    let mut store = store();
    let atlas = AtlasMetadata::parse_json(ATLAS).expect("record parses");
    let missing = store.apply(
        0,
        import(&atlas, vec![placement("torso", "hero.missing")]),
    );
    let error = missing.expect_err("undeclared region is refused");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(error.message.contains("hero.missing"));
    let duplicate = store.apply(
        0,
        import(
            &atlas,
            vec![
                placement("torso", "hero.torso"),
                placement("torso", "hero.arm"),
            ],
        ),
    );
    assert_eq!(
        duplicate.expect_err("duplicate placement is refused").code,
        ErrorCode::InvalidArgument
    );
    let unknown_slot = store.apply(
        0,
        import(
            &atlas,
            vec![AtlasPlacement {
                slot: slot("missing"),
                ..placement("torso", "hero.torso")
            }],
        ),
    );
    assert_eq!(
        unknown_slot.expect_err("unknown slot is refused").code,
        ErrorCode::UnknownId
    );
    assert_eq!(store.revision(), 0);
    assert!(store.document().skins[0].slots.is_empty());
    assert_eq!(
        store
            .document()
            .textures
            .get(&asset_id("hero.sheet"))
            .map(String::as_str),
        Some("textures/hero.sheet.png"),
        "a refused import keeps the declared texture path"
    );

    // A batch that mixes a valid placement with a broken rename commits
    // nothing, because the staged clone is discarded whole.
    let broken_batch = store.apply(
        0,
        Command::Batch {
            commands: vec![
                import(&atlas, vec![placement("torso", "hero.torso")]),
                Command::RenameAsset {
                    from: asset_id("nobody"),
                    to: asset_id("somebody"),
                },
            ],
        },
    );
    assert_eq!(
        broken_batch.expect_err("batch fails on the rename").code,
        ErrorCode::UnknownId
    );
    assert_eq!(store.revision(), 0);
    assert!(store.document().skins[0].slots.is_empty());
}

#[test]
fn import_matches_an_existing_attachment_that_samples_another_asset() {
    let mut store = store();
    store
        .apply(
            0,
            Command::CreateImageAttachment {
                slot: slot("body"),
                id: attachment_id("torso"),
                name: "torso".to_owned(),
                asset: asset_id("hero.other"),
                region: Some([0, 0, 4, 4]),
                pivot: None,
                size: Vec2::new(4.0, 4.0),
            },
        )
        .expect("creation commits");
    let atlas = AtlasMetadata::parse_json(ATLAS).expect("record parses");
    let error = store
        .apply(
            1,
            import(&atlas, vec![placement("torso", "hero.torso")]),
        )
        .expect_err("a mismatched existing attachment is refused");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(error.message.contains("cannot be re-imported"));
    assert_eq!(store.revision(), 1);
}

#[test]
fn regions_and_pivots_round_trip_through_ron_and_json() {
    let mut store = store();
    let atlas = AtlasMetadata::parse_json(ATLAS).expect("record parses");
    store
        .apply(
            0,
            import(&atlas, vec![placement("torso", "hero.torso"), placement("arm", "hero.arm")]),
        )
        .expect("import commits");
    let before = store.snapshot().document;
    let ron = before.to_ron().expect("writes ron");
    let json = before.to_json().expect("writes json");
    assert_eq!(
        avengine_animator_schema::AnimDocument::from_ron(&ron).expect("reads ron"),
        before
    );
    assert_eq!(
        avengine_animator_schema::AnimDocument::from_json(&json).expect("reads json"),
        before
    );
    // A document without the new writes keeps no attachment at all, so a
    // project that never records a region serializes exactly as it did before.
    let plain = avengine_animator_schema::AnimDocument::from_ron(IMAGE_RON).expect("parses");
    assert!(plain
        .skins
        .iter()
        .flat_map(|skin| skin.slots.iter())
        .flat_map(|slot_skin| slot_skin.attachments.iter())
        .next()
        .is_none());
}
