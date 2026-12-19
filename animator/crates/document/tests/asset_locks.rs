//! Asset-wide authoring lock: one stable asset id protects its declared
//! `textures` path, every attachment that samples it and therefore every region
//! those attachments record, so a shared asset rename, a bulk atlas import, a
//! region edit on a sampling attachment and a whole-document replacement cannot
//! reach it. An asset no attachment samples stays protected as unused data, and
//! an unlocked asset of the same slot or sheet stays editable.

use avengine_animator_document::{
    AtlasPlacement, Command, DocumentStore, ErrorCode, ImageRegionChange,
};
use avengine_animator_schema::{AnimDocument, AssetId, AtlasMetadata, AttachmentId, AttachmentKind, SkinId, SlotId, Vec2};

const DOCUMENT: &str = r#"(
    schema_version: 1,
    name: "asset_locks",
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
                (
                    id: "arm",
                    name: "Arm",
                    pivot: (offset: (x: 0.0, y: 0.0), rotation_rad: 0.0),
                    kind: (kind: "image", asset: "arm.sheet", region: Some([0, 0, 8, 8]), size: (x: 8.0, y: 8.0)),
                ),
            ],
        )],
    )],
    default_skin: "default",
    layers: [(id: "base", name: "Base", visible: true, locked: false, mask: None)],
    textures: {
        "hero.sheet": "textures/hero.sheet.png",
        "arm.sheet": "textures/arm.sheet.png",
        "unused.sheet": "textures/unused.png",
    },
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
    },
    { "asset": "hero.arm", "x": 40, "y": 8, "width": 8, "height": 8 }
  ]
}"#;

fn store() -> DocumentStore {
    DocumentStore::new(AnimDocument::from_ron(DOCUMENT).expect("fixture parses")).expect("valid")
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
    Command::SetLockedAssets {
        assets: ids.iter().map(|id| asset(id)).collect(),
    }
}

fn rename(from: &str, to: &str) -> Command {
    Command::RenameAsset {
        from: asset(from),
        to: asset(to),
    }
}

fn import(sheet: &str, sheet_path: Option<&str>, placements: Vec<AtlasPlacement>) -> Command {
    Command::ImportAtlasMetadata {
        atlas: AtlasMetadata::parse_json(ATLAS).expect("record parses"),
        sheet: asset(sheet),
        sheet_path: sheet_path.map(str::to_owned),
        skin: SkinId::new("default"),
        placements,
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
fn the_asset_lock_list_names_known_assets_once_and_unlocks_when_empty() {
    let mut store = store();
    let unknown = store.apply(0, lock(&["missing.sheet"]));
    let error = unknown.expect_err("an unknown asset is refused");
    assert_eq!(error.code, ErrorCode::UnknownId);
    let repeated = store.apply(0, lock(&["hero.sheet", "hero.sheet"]));
    assert_eq!(
        repeated.expect_err("a repeated asset is refused").code,
        ErrorCode::InvalidArgument
    );
    assert_eq!(store.revision(), 0);
    let locked = store
        .apply(0, lock(&["unused.sheet", "hero.sheet"]))
        .expect("locking commits, and an unused sheet is a valid target");
    assert_eq!(
        store
            .document()
            .locked_assets
            .iter()
            .map(|id| id.as_str())
            .collect::<Vec<_>>(),
        vec!["unused.sheet", "hero.sheet"],
        "supplied order is kept so the list round-trips exactly"
    );
    let unlocked = store.apply(locked, lock(&[])).expect("an empty list unlocks");
    assert!(store.document().locked_assets.is_empty());
    assert_eq!(unlocked, locked + 1);
}

#[test]
fn a_locked_asset_refuses_rename_import_and_sampling_region_edits() {
    let mut store = store();
    let locked = store
        .apply(0, lock(&["hero.sheet"]))
        .expect("lock commits");
    let before = store.snapshot().document;
    // A whole-document replacement that changes the declared path is a change
    // to the locked asset. One that changes only an unrelated asset is allowed.
    let mut changed = before.clone();
    changed
        .textures
        .insert(asset("hero.sheet"), "textures/other.png".to_owned());
    let mut unrelated = before.clone();
    unrelated
        .textures
        .insert(asset("arm.sheet"), "textures/arm.v2.png".to_owned());
    for command in [
        // A shared asset rename of the locked asset.
        rename("hero.sheet", "hero.other"),
        // A bulk import that would regrant the locked sheet's path entry and
        // place a region on the same asset.
        import("hero.sheet", Some("textures/hero.atlas.png"), vec![]),
        // A bulk import that would place regions on the locked asset.
        import("hero.sheet", None, vec![placement("torso.new", "hero.torso")]),
        // Region edits on either attachment that samples the locked asset, even
        // though neither attachment is individually locked.
        Command::CropImageAttachmentRegion {
            slot: slot("body"),
            attachment: attachment("torso.left"),
            region: [10, 10, 16, 6],
        },
        Command::SetImageAttachmentRegion {
            slot: slot("body"),
            attachment: attachment("torso.right"),
            region: ImageRegionChange::Region {
                region: [9, 9, 18, 8],
            },
            pivot: None,
            size: Some(Vec2::new(18.0, 8.0)),
        },
        Command::ReplaceDocument { document: changed },
    ] {
        let error = store
            .apply(locked, command)
            .expect_err("a locked asset refuses the write");
        assert_eq!(error.code, ErrorCode::InvalidArgument);
        assert!(
            error.message.contains("set_locked_assets"),
            "{}",
            error.message
        );
        assert_eq!(store.revision(), locked);
        assert_eq!(store.snapshot().document, before);
    }
    // An unlocked asset of the same slot is untouched by the asset-wide gate.
    store
        .apply(
            locked,
            Command::ReplaceDocument {
                document: unrelated,
            },
        )
        .expect("an unrelated asset stays editable");
}

#[test]
fn unused_declared_data_is_protected_by_its_asset_lock() {
    // `unused.sheet` is declared in `textures` and sampled by nothing: before
    // the lock it can be renamed freely, and the sheet's regions stay unused.
    let mut free = store();
    let revision = free
        .apply(0, rename("unused.sheet", "unused.other"))
        .expect("an unlocked unused sheet renames");
    assert_eq!(revision, 1);
    assert_eq!(
        free.document()
            .textures
            .get(&asset("unused.other"))
            .map(String::as_str),
        Some("textures/unused.png")
    );

    let mut locked = store();
    let after_lock = locked
        .apply(0, lock(&["unused.sheet"]))
        .expect("lock commits");
    let error = locked
        .apply(after_lock, rename("unused.sheet", "unused.other"))
        .expect_err("a locked unused sheet cannot be renamed");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    // An import that would grant the locked unused sheet a path entry is refused
    // too, even though no attachment samples it and no region is placed.
    let error = locked
        .apply(
            after_lock,
            import("unused.sheet", Some("textures/unused.atlas.png"), vec![]),
        )
        .expect_err("a locked unused sheet cannot be granted a path");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(
        locked
            .document()
            .textures
            .get(&asset("unused.sheet"))
            .map(String::as_str),
        Some("textures/unused.png"),
        "the declared path is unchanged"
    );
    assert_eq!(locked.revision(), after_lock);
}

#[test]
fn an_unlocked_asset_still_renames_and_imports_with_its_locked_sibling() {
    let mut store = store();
    let locked = store
        .apply(0, lock(&["hero.sheet"]))
        .expect("lock commits");
    // A different sheet imports into the same slot and creates attachments
    // without touching the locked asset.
    let revision = store
        .apply(
            locked,
            import("arm.sheet", Some("textures/arm.atlas.png"), vec![placement("arm.new", "hero.arm")]),
        )
        .expect("an unlocked sheet imports");
    assert_eq!(revision, locked + 1);
    assert_eq!(image_region(&store, "arm.new"), Some([40, 8, 8, 8]));
    assert_eq!(
        store
            .document()
            .textures
            .get(&asset("arm.sheet"))
            .map(String::as_str),
        Some("textures/arm.atlas.png")
    );
    // The locked asset's own attachments and path are untouched.
    assert_eq!(image_region(&store, "torso.left"), Some([8, 8, 20, 10]));
    assert_eq!(
        store
            .document()
            .textures
            .get(&asset("hero.sheet"))
            .map(String::as_str),
        Some("textures/hero.sheet.png")
    );
}

#[test]
fn unlocking_renaming_and_relocking_is_one_atomic_batch() {
    let mut store = store();
    let locked = store
        .apply(0, lock(&["hero.sheet"]))
        .expect("lock commits");
    let revision = store
        .apply(
            locked,
            Command::Batch {
                commands: vec![
                    lock(&[]),
                    rename("hero.sheet", "hero.atlas"),
                    lock(&["hero.atlas"]),
                ],
            },
        )
        .expect("unlock, rename and re-lock commit together");
    assert_eq!(revision, locked + 1);
    assert_eq!(
        store.document().locked_assets,
        vec![asset("hero.atlas")],
        "the re-lock names the renamed asset"
    );
    // A batch that edits a still-locked asset commits nothing at all.
    let before = store.snapshot().document;
    let refused = store.apply(
        revision,
        Command::Batch {
            commands: vec![
                Command::CropImageAttachmentRegion {
                    slot: slot("body"),
                    attachment: attachment("arm"),
                    region: [1, 1, 4, 4],
                },
                rename("hero.atlas", "hero.sheet"),
            ],
        },
    );
    assert_eq!(
        refused.expect_err("the locked step refuses the batch").code,
        ErrorCode::InvalidArgument
    );
    assert_eq!(store.snapshot().document, before);
    assert_eq!(image_region(&store, "arm"), Some([0, 0, 8, 8]));
}

#[test]
fn asset_locks_persist_through_save_reopen_and_undo() {
    let mut store = store();
    let locked = store
        .apply(0, lock(&["hero.sheet", "unused.sheet"]))
        .expect("lock commits");
    let revision = store
        .apply(locked, rename("arm.sheet", "arm.atlas"))
        .expect("the unlocked asset renames");
    assert_eq!(revision, locked + 1);
    let saved = store.snapshot().document;
    let ron = saved.to_ron().expect("writes ron");
    let json = saved.to_json().expect("writes json");
    let from_ron = AnimDocument::from_ron(&ron).expect("reads ron");
    let from_json = AnimDocument::from_json(&json).expect("reads json");
    assert_eq!(from_ron, saved);
    assert_eq!(from_json, saved);
    assert_eq!(
        from_ron.locked_assets,
        vec![asset("hero.sheet"), asset("unused.sheet")],
        "both locks survive the reopen, including the unused sheet"
    );
    // Undo restores the pre-rename texture map, and the lock list stays.
    store.undo(revision).expect("undo reverts the rename");
    assert_eq!(
        store
            .document()
            .textures
            .get(&asset("arm.sheet"))
            .map(String::as_str),
        Some("textures/arm.sheet.png")
    );
    assert_eq!(
        store.document().locked_assets,
        vec![asset("hero.sheet"), asset("unused.sheet")]
    );
}
