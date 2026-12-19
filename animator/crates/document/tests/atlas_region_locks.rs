//! Lock coverage for atlas region authoring: the bone, track, key and time range
//! locks protect state those commands never touch, so they neither block nor are
//! disturbed by an image-side write, while the dedicated attachment lock is
//! covered in `attachment_locks.rs`. A locked edit inside the same batch still
//! rolls the whole import back, and every lock list, mesh weight lock and unused
//! texture survives a save and reopen unchanged.

use avengine_animator_document::{
    AtlasPlacement, Command, DocumentStore, ErrorCode, ImageRegionChange, KeyValue, TransformChannel,
};
use avengine_animator_schema::{
    AnimDocument, AssetId, AtlasMetadata, AttachmentId, AttachmentKind, ClipId, Interpolation,
    LockedKey, LockedTimeRange, LockedTrack, MeshBoneWeightLock, NodeId, Pivot, SkinId, SlotId, Vec2,
};

const ORBIT_JSON: &str = include_str!("../../../editor/demo/orbit.json");
const CLIP: &str = "wave";
/// A bone, track, key time and time range the orbit fixture really carries.
const LOCKED_NODE: &str = "root";
const LOCKED_KEY_TIME: f64 = 0.0;

const MESH_RON: &str = r#"(
    schema_version: 2,
    name: "lock_coverage",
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
    textures: {"hero.sheet": "textures/hero.sheet.png", "hero.unused": "textures/unused.png"},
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
    { "asset": "hero.arm", "x": 40, "y": 8, "width": 8, "height": 8 },
    { "asset": "hero.unused", "x": 60, "y": 8, "width": 4, "height": 4 }
  ]
}"#;

fn orbit_store() -> DocumentStore {
    DocumentStore::new(AnimDocument::from_json(ORBIT_JSON).expect("orbit fixture is valid"))
        .expect("valid")
}

fn asset(id: &str) -> AssetId {
    AssetId::new(id)
}

fn attachment_id(id: &str) -> AttachmentId {
    AttachmentId::new(id)
}

fn clip(id: &str) -> ClipId {
    ClipId::new(id)
}

fn node(id: &str) -> NodeId {
    NodeId::new(id)
}

fn slot(id: &str) -> SlotId {
    SlotId::new(id)
}

/// Lock one bone, its track and one key of that track, plus a time range, so all
/// four authoring-lock kinds are active at once.
fn lock_everything(store: &mut DocumentStore, base: u64) -> u64 {
    let mut revision = base;
    for command in [
        Command::SetLockedBones {
            nodes: vec![node(LOCKED_NODE)],
        },
        Command::SetLockedTracks {
            tracks: vec![LockedTrack {
                clip: clip(CLIP),
                node: node(LOCKED_NODE),
            }],
        },
        Command::SetLockedKeys {
            keys: vec![LockedKey {
                clip: clip(CLIP),
                node: node(LOCKED_NODE),
                channel: TransformChannel::Rotation,
                time_s: LOCKED_KEY_TIME,
            }],
        },
        Command::SetLockedTimeRanges {
            ranges: vec![LockedTimeRange {
                clip: clip(CLIP),
                start_s: 0.0,
                end_s: 0.5,
            }],
        },
    ] {
        revision = store.apply(revision, command).expect("lock commits");
    }
    revision
}

fn locked_state(store: &DocumentStore) -> (usize, usize, usize, usize) {
    let document = store.document();
    (
        document.locked_bones.len(),
        document.locked_tracks.len(),
        document.locked_keys.len(),
        document.locked_time_ranges.len(),
    )
}

fn placement(id: &str, region_asset: &str) -> AtlasPlacement {
    AtlasPlacement {
        attachment: attachment_id(id),
        name: id.to_owned(),
        slot: slot("slot.chest"),
        asset: asset(region_asset),
        pivot: None,
        size: None,
    }
}

fn image_attachment<'a>(store: &'a DocumentStore, id: &str) -> &'a avengine_animator_schema::Attachment {
    store
        .document()
        .skins
        .iter()
        .flat_map(|skin| skin.slots.iter())
        .flat_map(|slot_skin| slot_skin.attachments.iter())
        .find(|entry| entry.id == attachment_id(id))
        .expect("attachment exists")
}

#[test]
fn bone_track_key_and_range_locks_neither_block_nor_lose_an_image_write() {
    let mut store = orbit_store();
    let after_locks = lock_everything(&mut store, 0);
    let locks = locked_state(&store);
    assert_eq!(locks, (1, 1, 1, 1));

    // The protected bone carries no attachment state, so an image-side write is
    // accepted while every one of those locks stays exactly as the author left
    // it. These four lists protect bones, tracks, keys and time ranges; the
    // narrow protection for an image record is `set_locked_attachments`, which
    // `attachment_locks.rs` measures.
    let created = store
        .apply(
            after_locks,
            Command::CreateImageAttachment {
                slot: slot("slot.chest"),
                id: attachment_id("atlas.chest"),
                name: "Atlas Chest".to_owned(),
                asset: asset("orbit.atlas"),
                region: Some([8, 8, 20, 10]),
                pivot: None,
                size: Vec2::new(20.0, 10.0),
            },
        )
        .expect("creation is accepted while a bone is locked");
    assert_eq!(created, after_locks + 1);
    assert_eq!(locked_state(&store), locks);

    let cropped = store
        .apply(
            created,
            Command::CropImageAttachmentRegion {
                slot: slot("slot.chest"),
                attachment: attachment_id("atlas.chest"),
                region: [10, 10, 16, 6],
            },
        )
        .expect("crop is accepted while a key is locked");
    assert_eq!(locked_state(&store), locks);

    let adjusted = store
        .apply(
            cropped,
            Command::SetImageAttachmentRegion {
                slot: slot("slot.chest"),
                attachment: attachment_id("atlas.chest"),
                region: ImageRegionChange::Region {
                    region: [12, 12, 8, 4],
                },
                pivot: Some(Pivot {
                    offset: Vec2::new(1.0, 2.0),
                    rotation_rad: 0.25,
                }),
                size: Some(Vec2::new(8.0, 4.0)),
            },
        )
        .expect("adjustment is accepted while a time range is locked");
    assert_eq!(locked_state(&store), locks);

    let renamed = store
        .apply(
            adjusted,
            Command::RenameAsset {
                from: asset("orbit.atlas"),
                to: asset("orbit.sheet"),
            },
        )
        .expect("a shared asset rename is accepted while a track is locked");
    assert_eq!(renamed, adjusted + 1);
    assert_eq!(locked_state(&store), locks);
    assert_eq!(
        store
            .document()
            .textures
            .keys()
            .map(|key| key.as_str())
            .filter(|key| key.starts_with("orbit.sheet"))
            .count(),
        0,
        "the renamed asset had no declared texture entry"
    );
    match &image_attachment(&store, "atlas.chest").kind {
        AttachmentKind::Image { asset: sampled, region, .. } => {
            assert_eq!(sampled, &asset("orbit.sheet"));
            assert_eq!(*region, Some([12, 12, 8, 4]));
        }
        other => panic!("expected an image attachment, got {other:?}"),
    }
    // The locked key and its value are untouched by all five writes.
    let document = store.document();
    let track = document
        .clips
        .iter()
        .find(|entry| entry.id.as_str() == CLIP)
        .expect("clip exists")
        .transform_tracks
        .iter()
        .find(|entry| entry.node.as_str() == LOCKED_NODE)
        .expect("locked track exists");
    assert!(track.rotation.iter().any(|key| key.time_s == LOCKED_KEY_TIME));
    assert_eq!(
        document.locked_bones,
        vec![node(LOCKED_NODE)],
        "the lock list survives the writes"
    );
}

#[test]
fn a_locked_edit_in_the_same_batch_rolls_the_import_back() {
    let mut store = orbit_store();
    let after_locks = lock_everything(&mut store, 0);
    let atlas = AtlasMetadata::parse_json(ATLAS).expect("record parses");
    let textures_before = store.document().textures.clone();
    let refused = store.apply(
        after_locks,
        Command::Batch {
            commands: vec![
                Command::ImportAtlasMetadata {
                    atlas: atlas.clone(),
                    sheet: asset("hero.sheet"),
                    sheet_path: Some("textures/hero.atlas.png".to_owned()),
                    skin: SkinId::new("orbit"),
                    placements: vec![placement("torso", "hero.torso")],
                },
                // A write to the locked key: the batch must not keep the import
                // that already ran on the staged clone.
                Command::SetKeyframe {
                    clip: clip(CLIP),
                    node: node(LOCKED_NODE),
                    channel: TransformChannel::Rotation,
                    time_s: LOCKED_KEY_TIME,
                    value: KeyValue::Scalar(9.0),
                    interpolation: Interpolation::Linear,
                },
            ],
        },
    );
    let error = refused.expect_err("the locked key refuses the whole batch");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(store.revision(), after_locks);
    assert_eq!(store.document().textures, textures_before);
    assert!(store
        .document()
        .skins
        .iter()
        .flat_map(|skin| skin.slots.iter())
        .flat_map(|slot_skin| slot_skin.attachments.iter())
        .all(|entry| entry.id != attachment_id("torso")));
    assert_eq!(locked_state(&store), (1, 1, 1, 1));
}

#[test]
fn an_import_and_a_shared_rename_commit_as_one_revision_even_when_locked() {
    let mut store = orbit_store();
    let after_locks = lock_everything(&mut store, 0);
    let atlas = AtlasMetadata::parse_json(ATLAS).expect("record parses");
    let revision = store
        .apply(
            after_locks,
            Command::Batch {
                commands: vec![
                    Command::RenameAsset {
                        from: asset("orbit.chest"),
                        to: asset("orbit.torso"),
                    },
                    Command::ImportAtlasMetadata {
                        atlas,
                        sheet: asset("orbit.torso"),
                        sheet_path: Some("parts/orbit.torso.png".to_owned()),
                        skin: SkinId::new("orbit"),
                        placements: vec![
                            placement("torso.left", "hero.torso"),
                            placement("torso.right", "hero.torso"),
                        ],
                    },
                ],
            },
        )
        .expect("both commands commit while every lock is active");
    assert_eq!(revision, after_locks + 1);
    assert_eq!(locked_state(&store), (1, 1, 1, 1));
    // The rename moved the declared texture and the shared region is one cell
    // sampled by two attachments with distinct ids.
    let document = store.document();
    assert_eq!(
        document.textures.get(&asset("orbit.torso")).map(String::as_str),
        Some("parts/orbit.torso.png")
    );
    let mut regions = Vec::new();
    for id in ["torso.left", "torso.right"] {
        match &image_attachment(&store, id).kind {
            AttachmentKind::Image { asset: sampled, region, .. } => {
                assert_eq!(sampled, &asset("orbit.torso"));
                regions.push(*region);
            }
            other => panic!("expected an image attachment, got {other:?}"),
        }
    }
    assert_eq!(regions[0], regions[1]);
    store.undo(revision).expect("one undo reverts the batch");
    assert_eq!(
        store.document().textures.get(&asset("orbit.chest")).map(String::as_str),
        Some("parts/orbit.chest.png"),
        "undo restores the pre-batch texture map"
    );
    assert_eq!(locked_state(&store), (1, 1, 1, 1));
}

#[test]
fn a_shared_rename_keeps_mesh_weight_locks_and_unused_textures() {
    let mut store = DocumentStore::new(AnimDocument::from_ron(MESH_RON).expect("fixture parses"))
        .expect("valid");
    let locks = store
        .apply(
            0,
            Command::SetMeshWeightLocks {
                slot: slot("body"),
                attachment: attachment_id("body_mesh"),
                locks: vec![MeshBoneWeightLock {
                    bone: node("root"),
                    vertices: vec![0, 2],
                }],
            },
        )
        .expect("weight locks commit");
    let before = store.document().clone();
    let before_vertices = match &before.skins[0].slots[0].attachments[0].kind {
        AttachmentKind::Mesh { vertices, .. } => vertices.clone(),
        other => panic!("expected a mesh attachment, got {other:?}"),
    };
    store
        .apply(
            locks,
            Command::RenameAsset {
                from: asset("hero.sheet"),
                to: asset("hero.atlas"),
            },
        )
        .expect("rename commits");
    let document = store.document();
    let AttachmentKind::Mesh {
        bone_weight_locks,
        asset: sampled,
        region,
        vertices,
        ..
    } = &image_attachment(&store, "body_mesh").kind
    else {
        panic!("expected a mesh attachment");
    };
    assert_eq!(sampled, &asset("hero.atlas"));
    assert_eq!(*region, Some([0, 0, 4, 4]));
    assert_eq!(vertices, &before_vertices, "a rename never moves geometry");
    assert_eq!(bone_weight_locks.len(), 1);
    assert_eq!(bone_weight_locks[0].vertices, vec![0, 2]);
    // A texture no attachment samples is untouched by the rename.
    assert_eq!(
        document.textures.get(&asset("hero.unused")).map(String::as_str),
        Some("textures/unused.png")
    );
}

#[test]
fn locks_regions_and_unused_metadata_survive_save_and_reopen() {
    let mut store = orbit_store();
    let after_locks = lock_everything(&mut store, 0);
    let atlas = AtlasMetadata::parse_json(ATLAS).expect("record parses");
    let revision = store
        .apply(
            after_locks,
            Command::ImportAtlasMetadata {
                atlas: atlas.clone(),
                sheet: asset("hero.sheet"),
                sheet_path: Some("textures/hero.atlas.png".to_owned()),
                skin: SkinId::new("orbit"),
                // One of three declared regions is placed, so the other two stay
                // unused metadata the document never references.
                placements: vec![placement("torso", "hero.torso")],
            },
        )
        .expect("import commits");
    let revision = store
        .apply(
            revision,
            Command::SetLockedAttachments {
                attachments: vec![attachment_id("torso")],
            },
        )
        .expect("the imported attachment is locked");
    // A host drops and re-adopts the document, so the reopened value is what a
    // project file really carries.
    let saved = store.snapshot().document;
    assert_eq!(revision, after_locks + 2);
    let ron = saved.to_ron().expect("writes ron");
    let json = saved.to_json().expect("writes json");
    let from_ron = AnimDocument::from_ron(&ron).expect("reads ron");
    let from_json = AnimDocument::from_json(&json).expect("reads json");
    assert_eq!(from_ron, saved);
    assert_eq!(from_json, saved);
    assert_eq!(locked_state(&store), (1, 1, 1, 1));
    assert_eq!(from_ron.locked_bones, vec![node(LOCKED_NODE)]);
    assert_eq!(from_ron.locked_tracks.len(), 1);
    assert_eq!(from_ron.locked_keys.len(), 1);
    assert_eq!(from_ron.locked_time_ranges.len(), 1);
    assert_eq!(
        from_ron.locked_attachments,
        vec![attachment_id("torso")],
        "the attachment lock survives the reopen"
    );
    assert_eq!(from_json.locked_attachments, from_ron.locked_attachments);
    // Every pre-existing texture entry and the sheet entry survive the reopen,
    // including entries no attachment samples.
    assert_eq!(from_json.textures.len(), saved.textures.len());
    assert_eq!(
        from_json.textures.get(&asset("hero.sheet")).map(String::as_str),
        Some("textures/hero.atlas.png")
    );
    assert_eq!(
        from_json
            .textures
            .get(&asset("orbit.head"))
            .map(String::as_str),
        Some("parts/orbit.head.png")
    );
    // The record itself keeps the regions the import did not place, because a
    // record is external metadata and importing never rewrites it.
    assert!(atlas.region(&asset("hero.arm")).is_some());
    assert!(atlas.region(&asset("hero.unused")).is_some());
    let reopened = DocumentStore::new(from_ron).expect("reopened document is valid");
    validate_reopened(&reopened);
}

/// The reopened document still holds the region the import wrote.
fn validate_reopened(store: &DocumentStore) {
    match &image_attachment(store, "torso").kind {
        AttachmentKind::Image { region, size, .. } => {
            assert_eq!(*region, Some([10, 10, 16, 6]));
            assert_eq!((size.x, size.y), (16.0, 6.0));
        }
        other => panic!("expected an image attachment, got {other:?}"),
    }
}
