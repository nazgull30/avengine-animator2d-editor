//! Narrow authoring lock for attachments: one stable id protects the whole
//! attachment record, so a crop, a region or pivot edit, a shared asset rename,
//! a bulk atlas import and a whole-document replacement cannot reach it, while
//! an unlocked attachment of the same slot, asset or sheet stays editable and an
//! empty list unlocks every attachment.

use avengine_animator_document::{
    AtlasPlacement, Command, DocumentStore, ErrorCode, ImageRegionChange,
};
use avengine_animator_schema::{
    AnimDocument, AssetId, AtlasMetadata, AttachmentId, AttachmentKind, MeshBoneWeightLock, NodeId,
    Pivot, SkinId, SlotId, Vec2,
};

const DOCUMENT: &str = r#"(
    schema_version: 1,
    name: "attachment_locks",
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
    skins: [(
        id: "default",
        name: "Default",
        slots: [(
            slot: "body",
            attachments: [
                (
                    id: "torso.left",
                    name: "Torso Left",
                    pivot: (offset: (x: 0.0, y: 0.0), rotation_rad: 0.0),
                    kind: (kind: "image", asset: "hero.sheet", region: Some([8, 8, 20, 10]), size: (x: 20.0, y: 10.0)),
                ),
                (
                    id: "torso.right",
                    name: "Torso Right",
                    pivot: (offset: (x: 0.0, y: 0.0), rotation_rad: 0.0),
                    kind: (kind: "image", asset: "hero.sheet", region: Some([8, 8, 20, 10]), size: (x: 20.0, y: 10.0)),
                ),
            ],
        )],
    )],
    default_skin: "default",
    layers: [(id: "base", name: "Base", visible: true, locked: false, mask: None)],
    textures: {"hero.sheet": "textures/hero.sheet.png"},
)"#;

const MESH_RON: &str = r#"(
    schema_version: 2,
    name: "attachment_locks_mesh",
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
      "x": 8,
      "y": 8,
      "width": 20,
      "height": 10,
      "source": { "width": 20, "height": 10 },
      "trim": { "x": 2, "y": 2, "width": 16, "height": 6 },
      "pivot": { "x": 10, "y": 5 }
    }
  ]
}"#;

fn store() -> DocumentStore {
    DocumentStore::new(AnimDocument::from_ron(DOCUMENT).expect("fixture parses")).expect("valid")
}

fn mesh_store() -> DocumentStore {
    DocumentStore::new(AnimDocument::from_ron(MESH_RON).expect("fixture parses")).expect("valid")
}

fn asset(id: &str) -> AssetId {
    AssetId::new(id)
}

fn attachment(id: &str) -> AttachmentId {
    AttachmentId::new(id)
}

fn slot(id: &str) -> SlotId {
    SlotId::new(id)
}

fn lock(ids: &[&str]) -> Command {
    Command::SetLockedAttachments {
        attachments: ids.iter().map(|id| attachment(id)).collect(),
    }
}

fn crop(id: &str, region: [u16; 4]) -> Command {
    Command::CropImageAttachmentRegion {
        slot: slot("body"),
        attachment: attachment(id),
        region,
    }
}

fn placement(id: &str, region_asset: &str) -> AtlasPlacement {
    AtlasPlacement {
        attachment: attachment(id),
        name: id.to_owned(),
        slot: slot("body"),
        asset: asset(region_asset),
        pivot: None,
        size: None,
    }
}

fn import(placements: Vec<AtlasPlacement>) -> Command {
    Command::ImportAtlasMetadata {
        atlas: AtlasMetadata::parse_json(ATLAS).expect("record parses"),
        sheet: asset("hero.sheet"),
        sheet_path: None,
        skin: SkinId::new("default"),
        placements,
    }
}

fn image_region(store: &DocumentStore, id: &str) -> Option<[u16; 4]> {
    store
        .document()
        .skins
        .iter()
        .flat_map(|skin| skin.slots.iter())
        .flat_map(|slot_skin| slot_skin.attachments.iter())
        .find(|entry| entry.id == attachment(id))
        .map(|entry| match &entry.kind {
            AttachmentKind::Image { region, .. } => *region,
            other => panic!("expected an image attachment, got {other:?}"),
        })
        .expect("attachment exists")
}

#[test]
fn the_lock_list_names_existing_attachments_once_and_unlocks_when_empty() {
    let mut store = store();
    let unknown = store.apply(0, lock(&["missing"]));
    let error = unknown.expect_err("an unknown attachment is refused");
    assert_eq!(error.code, ErrorCode::UnknownId);
    assert!(error.message.contains("missing"));
    let repeated = store.apply(0, lock(&["torso.left", "torso.left"]));
    assert_eq!(
        repeated.expect_err("a repeated id is refused").code,
        ErrorCode::InvalidArgument
    );
    assert_eq!(store.revision(), 0);
    let locked = store
        .apply(0, lock(&["torso.right", "torso.left"]))
        .expect("locking commits");
    assert_eq!(
        store
            .document()
            .locked_attachments
            .iter()
            .map(|id| id.as_str())
            .collect::<Vec<_>>(),
        vec!["torso.right", "torso.left"],
        "supplied order is kept so the list round-trips exactly"
    );
    let unlocked = store.apply(locked, lock(&[])).expect("an empty list unlocks");
    assert!(store.document().locked_attachments.is_empty());
    assert_eq!(unlocked, locked + 1);
    // The lock list is version-neutral and survives a save and reopen.
    let revision = store
        .apply(unlocked, lock(&["torso.left"]))
        .expect("locking again commits");
    assert_eq!(revision, unlocked + 1);
    let reopened =
        AnimDocument::from_json(&store.snapshot().document.to_json().expect("writes json"))
            .expect("reads json");
    assert_eq!(reopened.locked_attachments, vec![attachment("torso.left")]);
}

#[test]
fn a_locked_attachment_refuses_every_image_side_write() {
    let mut store = store();
    let locked = store.apply(0, lock(&["torso.left"])).expect("lock commits");
    let before = store.snapshot().document;
    // A whole-document replacement that leaves the locked record alone is legal;
    // one that changes its region is not.
    let mut changed = before.clone();
    for slot_skin in &mut changed.skins[0].slots {
        for entry in &mut slot_skin.attachments {
            if entry.id.as_str() == "torso.left" {
                if let AttachmentKind::Image { region, .. } = &mut entry.kind {
                    *region = Some([9, 9, 18, 8]);
                }
            }
        }
    }
    for command in [
        crop("torso.left", [10, 10, 16, 6]),
        Command::SetImageAttachmentRegion {
            slot: slot("body"),
            attachment: attachment("torso.left"),
            region: ImageRegionChange::Region {
                region: [9, 9, 18, 8],
            },
            pivot: Some(Pivot {
                offset: Vec2::new(1.0, 1.0),
                rotation_rad: 0.0,
            }),
            size: Some(Vec2::new(18.0, 8.0)),
        },
        Command::RenameAsset {
            from: asset("hero.sheet"),
            to: asset("hero.atlas"),
        },
        import(vec![placement("torso.left", "hero.torso")]),
        Command::ReplaceDocument {
            document: changed.clone(),
        },
    ] {
        let error = store
            .apply(locked, command)
            .expect_err("a locked attachment refuses the write");
        assert_eq!(error.code, ErrorCode::InvalidArgument);
        assert!(
            error.message.contains("set_locked_attachments"),
            "{}",
            error.message
        );
        assert_eq!(store.revision(), locked);
        assert_eq!(store.snapshot().document, before);
    }
    assert_eq!(image_region(&store, "torso.left"), Some([8, 8, 20, 10]));
}

#[test]
fn the_lock_stays_narrow_to_the_named_attachment() {
    let mut store = store();
    let locked = store.apply(0, lock(&["torso.left"])).expect("lock commits");
    // The same slot, the same asset and the same sheet region all stay editable
    // through an unlocked id: this is not a slot, asset or clip lock.
    store
        .apply(locked, crop("torso.right", [10, 10, 16, 6]))
        .expect("an unlocked sibling is crop-able");
    assert_eq!(image_region(&store, "torso.right"), Some([10, 10, 16, 6]));
    store
        .apply(locked + 1, import(vec![placement("torso.new", "hero.torso")]))
        .expect("a new attachment on the same sheet is created");
    assert_eq!(image_region(&store, "torso.new"), Some([10, 10, 16, 6]));
    // Renaming an asset nothing locked samples stays possible.
    store
        .apply(locked + 2, lock(&[]))
        .expect("unlocking commits");
    store
        .apply(
            locked + 3,
            Command::SetLockedAttachments {
                attachments: vec![attachment("torso.new")],
            },
        )
        .expect("lock moves to the imported attachment");
    let refused = store.apply(
        locked + 4,
        Command::RenameAsset {
            from: asset("hero.sheet"),
            to: asset("hero.atlas"),
        },
    );
    assert_eq!(
        refused
            .expect_err("the locked import still protects its own asset reference")
            .code,
        ErrorCode::InvalidArgument
    );
}

#[test]
fn unlocking_editing_and_relocking_is_one_atomic_batch() {
    let mut store = store();
    let locked = store.apply(0, lock(&["torso.left"])).expect("lock commits");
    // Unlock, crop and re-lock in one batch succeeds as one revision.
    let revision = store
        .apply(
            locked,
            Command::Batch {
                commands: vec![
                    lock(&[]),
                    crop("torso.left", [10, 10, 16, 6]),
                    lock(&["torso.left"]),
                ],
            },
        )
        .expect("unlock, edit and re-lock commit together");
    assert_eq!(image_region(&store, "torso.left"), Some([10, 10, 16, 6]));
    assert_eq!(
        store.document().locked_attachments,
        vec![attachment("torso.left")]
    );
    // A batch that edits a still-locked attachment commits nothing at all.
    let before = store.snapshot().document;
    let refused = store.apply(
        revision,
        Command::Batch {
            commands: vec![
                crop("torso.right", [11, 11, 12, 6]),
                Command::CropImageAttachmentRegion {
                    slot: slot("body"),
                    attachment: attachment("torso.left"),
                    region: [12, 12, 8, 4],
                },
            ],
        },
    );
    assert_eq!(
        refused.expect_err("the locked step refuses the batch").code,
        ErrorCode::InvalidArgument
    );
    assert_eq!(store.snapshot().document, before);
    assert_eq!(image_region(&store, "torso.right"), Some([8, 8, 20, 10]));
}

#[test]
fn a_locked_mesh_refuses_geometry_and_weight_writes() {
    let mut store = mesh_store();
    let locked = store
        .apply(0, lock(&["body_mesh"]))
        .expect("mesh lock commits");
    let before = store.snapshot().document;
    // A whole-document replacement that leaves the locked record alone is legal;
    // one that changes its region is not.
    let mut changed = before.clone();
    for slot_skin in &mut changed.skins[0].slots {
        for entry in &mut slot_skin.attachments {
            if entry.id.as_str() == "torso.left" {
                if let AttachmentKind::Image { region, .. } = &mut entry.kind {
                    *region = Some([9, 9, 18, 8]);
                }
            }
        }
    }
    for command in [
        Command::SetMeshWeightLocks {
            slot: slot("body"),
            attachment: attachment("body_mesh"),
            locks: vec![MeshBoneWeightLock {
                bone: NodeId::new("root"),
                vertices: vec![0],
            }],
        },
        Command::MoveMeshVertex {
            slot: slot("body"),
            attachment: attachment("body_mesh"),
            vertex: 0,
            position: Vec2::new(0.5, 0.5),
        },
        Command::RenameAsset {
            from: asset("hero.sheet"),
            to: asset("hero.atlas"),
        },
    ] {
        assert_eq!(
            store
                .apply(locked, command)
                .expect_err("a locked mesh refuses the write")
                .code,
            ErrorCode::InvalidArgument
        );
        assert_eq!(store.snapshot().document, before);
    }
    assert_eq!(store.revision(), locked);
    // Unlocking restores the same edits.
    store
        .apply(locked, lock(&[]))
        .expect("mesh unlock commits");
    store
        .apply(
            locked + 1,
            Command::SetMeshWeightLocks {
                slot: slot("body"),
                attachment: attachment("body_mesh"),
                locks: vec![MeshBoneWeightLock {
                    bone: NodeId::new("root"),
                    vertices: vec![0],
                }],
            },
        )
        .expect("weights commit once unlocked");
}
