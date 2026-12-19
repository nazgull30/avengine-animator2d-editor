//! Shared slot-binding and image-placement commands: source-space placement
//! from trimmed and turned atlas regions keeps the visible artwork in place,
//! slot reassignment preserves the attachment record and its references, slot
//! draw order rewrites only the stacked order, every refusal is atomic, and the
//! existing attachment lock still guards the staged clone.

use avengine_animator_document::{Command, DocumentStore, ErrorCode};
use avengine_animator_schema::{
    AnimDocument, AssetId, AtlasMetadata, Attachment, AttachmentId, AttachmentKind, SlotId, Vec2,
};

const RON: &str = r#"(
    schema_version: 1,
    name: "assembly_commands",
    units: (pixels_per_unit: 1.0),
    skeleton: (nodes: [(
        id: "root",
        name: "Root",
        parent: None,
        rest: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
        local: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
        length: None,
    )]),
    slots: [
        (id: "back", name: "Back", bone: "root", layer: "base", default_attachment: None, draw_order: 0),
        (id: "body", name: "Body", bone: "root", layer: "base", default_attachment: None, draw_order: 1),
        (id: "head", name: "Head", bone: "root", layer: "base", default_attachment: None, draw_order: 2),
    ],
    skins: [(
        id: "default",
        name: "Default",
        slots: [(
            slot: "body",
            attachments: [
                (
                    id: "body.skin",
                    name: "Body Skin",
                    pivot: (offset: (x: 0.0, y: 0.0), rotation_rad: 0.0),
                    kind: (kind: "image", asset: "hero.sheet", region: Some([0, 0, 20, 10]), size: (x: 20.0, y: 10.0)),
                ),
                (id: "body.badge", name: "Badge", pivot: (offset: (x: 0.0, y: 0.0), rotation_rad: 0.0), kind: (kind: "rect", size: (x: 4.0, y: 4.0))),
            ],
        )],
    )],
    default_skin: "default",
    layers: [(id: "base", name: "Base", visible: true, locked: false, mask: None)],
    textures: {"hero.sheet": "textures/hero.sheet.png"},
    clips: [(
        id: "wave",
        name: "Wave",
        duration_s: 1.0,
        looping: true,
        mask: None,
        transform_tracks: [(node: "root", translation: [], rotation: [], scale: [], shear: [])],
        attachment_tracks: [(slot: "body", keys: [(time_s: 0.0, attachment: Some("body.skin"))])],
        draw_order_tracks: [(slot: "body", keys: [(time_s: 0.0, draw_order: 1)])],
    )],
)"#;

/// One trimmed region packed with a quarter turn, plus its untrimmed twin.
const ATLAS: &str = r#"{
  "format": "avengine.texture-atlas",
  "version": 2,
  "image": "hero.atlas.png",
  "size": { "width": 128, "height": 64 },
  "padding": 1,
  "regions": [
    {
      "asset": "hero.turned",
      "x": 8,
      "y": 8,
      "width": 10,
      "height": 20,
      "source": { "width": 20, "height": 10 },
      "trim": { "x": 2, "y": 2, "width": 16, "height": 6 },
      "rotated": 90
    }
  ]
}"#;

fn store() -> DocumentStore {
    DocumentStore::new(AnimDocument::from_ron(RON).expect("fixture parses")).expect("valid")
}

fn store_with_default() -> DocumentStore {
    let mut document = AnimDocument::from_ron(RON).expect("fixture parses");
    document
        .slots
        .iter_mut()
        .find(|entry| entry.id == slot("body"))
        .expect("body slot")
        .default_attachment = Some(attachment_id("body.skin"));
    document.validate().expect("fixture with a default validates");
    DocumentStore::new(document).expect("valid")
}

fn slot(id: &str) -> SlotId {
    SlotId::new(id)
}

fn attachment_id(id: &str) -> AttachmentId {
    AttachmentId::new(id)
}

fn asset_id(id: &str) -> AssetId {
    AssetId::new(id)
}

fn attachment<'a>(store: &'a DocumentStore, id: &str) -> &'a Attachment {
    store
        .document()
        .skins
        .iter()
        .flat_map(|skin| skin.slots.iter())
        .flat_map(|slot_skin| slot_skin.attachments.iter())
        .find(|entry| entry.id == attachment_id(id))
        .expect("attachment exists")
}

fn owner_slot(store: &DocumentStore, id: &str) -> SlotId {
    store
        .document()
        .skins
        .iter()
        .flat_map(|skin| skin.slots.iter())
        .find(|slot_skin| slot_skin.attachments.iter().any(|entry| entry.id == attachment_id(id)))
        .map(|slot_skin| slot_skin.slot.clone())
        .expect("attachment has an owning slot")
}

/// Axis-aligned world rectangle of the quad one attachment draws.
fn world_rect(attachment: &Attachment) -> [f64; 4] {
    let AttachmentKind::Image { size, .. } = &attachment.kind else {
        panic!("expected an image attachment");
    };
    let turns = (attachment.pivot.rotation_rad / std::f64::consts::FRAC_PI_2).round();
    let (half_x, half_y) = if (turns as i64) % 2 == 0 {
        (size.x * 0.5, size.y * 0.5)
    } else {
        (size.y * 0.5, size.x * 0.5)
    };
    [
        attachment.pivot.offset.x - half_x,
        attachment.pivot.offset.y - half_y,
        half_x * 2.0,
        half_y * 2.0,
    ]
}

fn placement(
    slot: &str,
    attachment: &str,
    region: Option<[u16; 4]>,
    source: [u32; 2],
    pivot: [f64; 2],
    turns: u16,
) -> Command {
    Command::SetImageAttachmentPlacement {
        slot: self::slot(slot),
        attachment: attachment_id(attachment),
        region,
        source,
        pivot,
        turns,
        scale: None,
    }
}

#[test]
fn a_trimmed_turned_placement_matches_the_atlas_record_and_keeps_the_visible_rect() {
    let mut store = store();
    // 20x10 source, opaque 16x6 at source pixel (2, 2), pivot at the source
    // centre. The untrimmed drawing occupies [-10, -5, 20, 10] around the slot.
    let record = AtlasMetadata::parse_json(ATLAS).expect("record parses");
    let region = record.region(&asset_id("hero.turned")).expect("region exists");
    let cell = region.visible_cell();
    let source = region.source_size();
    let pivot = region.source_pivot();
    let turns = region.quarter_turns();
    assert_eq!(turns, 90, "the fixture packs the region with one quarter turn");
    store
        .apply(
            0,
            placement(
                "body",
                "body.skin",
                Some([cell.x as u16, cell.y as u16, cell.width as u16, cell.height as u16]),
                [source.width, source.height],
                [pivot.0, pivot.1],
                turns,
            ),
        )
        .expect("placement commits");

    let placed = attachment(&store, "body.skin");
    // The visible 16x6 artwork keeps its place: x from -8 to 8, y from -3 to 3
    // in slot units, whatever the trim and the packing turn did to the cell.
    assert_eq!(world_rect(placed), [-8.0, -3.0, 16.0, 6.0]);
    // The recorded placement is the one the atlas record resolves to.
    let expected = record.placement(&asset_id("hero.turned")).expect("placement resolves");
    assert_eq!(placed.pivot.offset, Vec2::new(expected.offset_px[0], expected.offset_px[1]));
    assert_eq!(placed.pivot.rotation_rad, expected.rotation_rad);
    match &placed.kind {
        AttachmentKind::Image { region: sampled, size, .. } => {
            assert_eq!(*sampled, Some(expected.region));
            assert_eq!((size.x, size.y), (expected.size_px[0], expected.size_px[1]));
        }
        other => panic!("expected an image attachment, got {other:?}"),
    }
    // A second turn to 270 degrees samples the same cell and keeps the rect.
    store
        .apply(
            1,
            placement(
                "body",
                "body.skin",
                Some([cell.x as u16, cell.y as u16, cell.width as u16, cell.height as u16]),
                [source.width, source.height],
                [pivot.0, pivot.1],
                270,
            ),
        )
        .expect("the opposite turn commits");
    let turned = attachment(&store, "body.skin");
    assert_eq!(world_rect(turned), [-8.0, -3.0, 16.0, 6.0]);
    store.undo(2).expect("one undo reverts the second placement");
    assert_eq!(attachment(&store, "body.skin").pivot.rotation_rad, expected.rotation_rad);
}

#[test]
fn placement_refusals_leave_the_document_untouched() {
    let mut store = store();
    let before = store.snapshot();
    let refusals = [
        (
            placement("missing", "body.skin", None, [20, 10], [10.0, 5.0], 0),
            ErrorCode::UnknownId,
        ),
        (
            placement("body", "missing", None, [20, 10], [10.0, 5.0], 0),
            ErrorCode::UnknownId,
        ),
        (
            placement("body", "body.badge", None, [20, 10], [10.0, 5.0], 0),
            ErrorCode::InvalidArgument,
        ),
        (
            placement("body", "body.skin", None, [0, 10], [10.0, 5.0], 0),
            ErrorCode::InvalidArgument,
        ),
        (
            placement("body", "body.skin", None, [20, 10], [f64::NAN, 5.0], 0),
            ErrorCode::InvalidArgument,
        ),
        (
            placement("body", "body.skin", None, [20, 10], [10.0, 5.0], 45),
            ErrorCode::InvalidArgument,
        ),
        (
            placement("body", "body.skin", Some([0, 0, 21, 10]), [20, 10], [10.0, 5.0], 0),
            ErrorCode::InvalidArgument,
        ),
        // A quarter turn swaps the extents, so a 21-wide cell cannot be cut
        // from a 10-wide source.
        (
            placement("body", "body.skin", Some([0, 0, 21, 10]), [20, 10], [10.0, 5.0], 90),
            ErrorCode::InvalidArgument,
        ),
        (
            placement("body", "body.skin", Some([0, 0, 0, 10]), [20, 10], [10.0, 5.0], 0),
            ErrorCode::InvalidArgument,
        ),
    ];
    for (command, code) in refusals {
        let error = store.apply(0, command).expect_err("the placement is refused");
        assert_eq!(error.code, code, "{}", error.message);
        assert_eq!(store.revision(), 0);
        assert_eq!(store.snapshot(), before);
    }
    let mut non_positive_scale = placement("body", "body.skin", None, [20, 10], [10.0, 5.0], 0);
    if let Command::SetImageAttachmentPlacement { scale, .. } = &mut non_positive_scale {
        *scale = Some(0.0);
    }
    assert_eq!(
        store
            .apply(0, non_positive_scale)
            .expect_err("a zero scale is refused")
            .code,
        ErrorCode::InvalidArgument
    );
    assert_eq!(store.revision(), 0);
}

#[test]
fn reassigning_a_slot_keeps_the_attachment_and_its_references() {
    let mut store = store();
    let before = store.snapshot();
    let record = attachment(&store, "body.skin").clone();
    assert_eq!(owner_slot(&store, "body.skin"), slot("body"));
    let revision = store
        .apply(
            0,
            Command::SetAttachmentSlot {
                slot: slot("body"),
                attachment: attachment_id("body.skin"),
                target_slot: slot("head"),
            },
        )
        .expect("reassignment commits");
    assert_eq!(revision, 1);
    // Identity, geometry and the record bytes are untouched.
    assert_eq!(owner_slot(&store, "body.skin"), slot("head"));
    assert_eq!(attachment(&store, "body.skin"), &record);
    // The clip still names the same attachment id and the same slot tracks.
    assert_eq!(
        store.document().clips,
        before.document.clips,
        "animation references stay byte-identical"
    );
    // The source slot entry survives and keeps its other attachment.
    let body_slot = store
        .document()
        .skins
        .iter()
        .flat_map(|skin| skin.slots.iter())
        .find(|slot_skin| slot_skin.slot == slot("body"))
        .expect("the source slot entry survives");
    assert_eq!(body_slot.attachments.len(), 1);
    assert_eq!(body_slot.attachments[0].id, attachment_id("body.badge"));
    store.undo(1).expect("one undo reverts the move");
    assert_eq!(store.document(), &before.document);
    store.redo(2).expect("redo restores the move");
    assert_eq!(owner_slot(&store, "body.skin"), slot("head"));
}

#[test]
fn reassignment_refuses_unknown_occupied_and_defaulted_targets() {
    let mut store = store();
    let before = store.snapshot();
    let cases = [
        (
            Command::SetAttachmentSlot {
                slot: slot("body"),
                attachment: attachment_id("body.skin"),
                target_slot: slot("missing"),
            },
            ErrorCode::UnknownId,
        ),
        (
            Command::SetAttachmentSlot {
                slot: slot("body"),
                attachment: attachment_id("missing"),
                target_slot: slot("head"),
            },
            ErrorCode::UnknownId,
        ),
        (
            Command::SetAttachmentSlot {
                slot: slot("head"),
                attachment: attachment_id("body.skin"),
                target_slot: slot("back"),
            },
            ErrorCode::InvalidArgument,
        ),
        (
            Command::SetAttachmentSlot {
                slot: slot("body"),
                attachment: attachment_id("body.skin"),
                target_slot: slot("body"),
            },
            ErrorCode::InvalidArgument,
        ),
    ];
    for (command, code) in cases {
        let error = store.apply(0, command).expect_err("the move is refused");
        assert_eq!(error.code, code, "{}", error.message);
        assert_eq!(store.revision(), 0);
        assert_eq!(store.snapshot(), before);
    }
    let mut defaulted = store_with_default();
    let error = defaulted
        .apply(
            0,
            Command::SetAttachmentSlot {
                slot: slot("body"),
                attachment: attachment_id("body.skin"),
                target_slot: slot("head"),
            },
        )
        .expect_err("a defaulted attachment cannot be moved");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(error.message.contains("defaults to attachment"));
    assert_eq!(defaulted.revision(), 0);
}

#[test]
fn slot_draw_order_rewrites_only_the_stacked_order() {
    let mut store = store();
    let before = store.snapshot();
    store
        .apply(
            0,
            Command::SetSlotDrawOrder {
                order: vec![slot("head"), slot("back"), slot("body")],
            },
        )
        .expect("draw order commits");
    let orders: Vec<(&str, i32)> = store
        .document()
        .slots
        .iter()
        .map(|slot| (slot.id.as_str(), slot.draw_order))
        .collect();
    assert_eq!(orders, [("back", 1), ("body", 2), ("head", 0)]);
    // Nothing else moved: attachments, skins, clips and the document slot list
    // (which slot range masks index) keep their exact bytes.
    let after = store.document();
    assert_eq!(after.skins, before.document.skins);
    assert_eq!(after.clips, before.document.clips);
    assert_eq!(after.slots.len(), before.document.slots.len());
    for (staged, original) in after.slots.iter().zip(before.document.slots.iter()) {
        assert_eq!(staged.id, original.id);
        assert_eq!(staged.bone, original.bone);
    }
    let refused = [
        (
            Command::SetSlotDrawOrder {
                order: vec![slot("head"), slot("body"), slot("missing")],
            },
            ErrorCode::UnknownId,
        ),
        (
            Command::SetSlotDrawOrder {
                order: vec![slot("head"), slot("head"), slot("back")],
            },
            ErrorCode::InvalidArgument,
        ),
        (
            Command::SetSlotDrawOrder {
                order: vec![slot("head"), slot("body")],
            },
            ErrorCode::InvalidArgument,
        ),
    ];
    let current = store.snapshot();
    for (command, code) in refused {
        let error = store.apply(1, command).expect_err("the order is refused");
        assert_eq!(error.code, code, "{}", error.message);
        assert_eq!(store.revision(), 1);
        assert_eq!(store.snapshot(), current);
    }
    store.undo(1).expect("one undo reverts the order");
    assert_eq!(store.document(), &before.document);
}

#[test]
fn a_locked_attachment_refuses_placement_and_reassignment_but_not_draw_order() {
    let mut store = store();
    let before_lock = store.snapshot();
    store
        .apply(
            0,
            Command::SetLockedAttachments {
                attachments: vec![attachment_id("body.skin")],
            },
        )
        .expect("lock commits");
    let locked = store.snapshot();
    let placement_error = store
        .apply(1, placement("body", "body.skin", None, [20, 10], [10.0, 5.0], 0))
        .expect_err("a locked attachment refuses a placement");
    assert_eq!(placement_error.code, ErrorCode::InvalidArgument);
    assert!(placement_error.message.contains("locked"));
    let move_error = store
        .apply(
            1,
            Command::SetAttachmentSlot {
                slot: slot("body"),
                attachment: attachment_id("body.skin"),
                target_slot: slot("head"),
            },
        )
        .expect_err("a locked attachment refuses a move between slots");
    assert_eq!(move_error.code, ErrorCode::InvalidArgument);
    assert!(move_error.message.contains("locked"));
    assert_eq!(store.revision(), 1);
    assert_eq!(store.snapshot(), locked);
    // Draw order touches no attachment, so the lock does not block it.
    store
        .apply(
            1,
            Command::SetSlotDrawOrder {
                order: vec![slot("back"), slot("body"), slot("head")],
            },
        )
        .expect("draw order ignores attachment locks");
    store.undo(2).expect("undo reverts the draw order");
    store.undo(3).expect("undo reverts the lock");
    assert_eq!(store.document(), &before_lock.document);
    // With the lock gone the same placement commits as one revision.
    store
        .apply(4, placement("body", "body.skin", None, [20, 10], [10.0, 5.0], 0))
        .expect("an unlocked placement commits");
    assert_eq!(store.revision(), 5);
}

#[test]
fn a_locked_asset_refuses_placement_and_reassignment() {
    let mut store = store();
    store
        .apply(
            0,
            Command::SetLockedAssets {
                assets: vec![asset_id("hero.sheet")],
            },
        )
        .expect("asset lock commits");
    let locked = store.snapshot();
    let placement_error = store
        .apply(1, placement("body", "body.skin", None, [20, 10], [10.0, 5.0], 0))
        .expect_err("a locked sheet refuses a placement of its artwork");
    assert_eq!(placement_error.code, ErrorCode::InvalidArgument);
    assert!(placement_error.message.contains("locked"));
    let move_error = store
        .apply(
            1,
            Command::SetAttachmentSlot {
                slot: slot("body"),
                attachment: attachment_id("body.skin"),
                target_slot: slot("head"),
            },
        )
        .expect_err("a locked sheet refuses moving its attachment");
    assert_eq!(move_error.code, ErrorCode::InvalidArgument);
    assert!(move_error.message.contains("locked"));
    assert_eq!(store.revision(), 1);
    assert_eq!(store.snapshot(), locked);
    // The lock names one asset, so the unlocked rect attachment still moves.
    store
        .apply(
            1,
            Command::SetAttachmentSlot {
                slot: slot("body"),
                attachment: attachment_id("body.badge"),
                target_slot: slot("head"),
            },
        )
        .expect("an unrelated attachment is not blocked by the asset lock");
    assert_eq!(owner_slot(&store, "body.badge"), slot("head"));
}
