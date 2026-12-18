//! Synthetic slot range clipping rig shared by the clipping tests.
//!
//! The rig is the committed schema v4 fixture with four intentional edits, so
//! every expectation below names a real document, the shared sampler and the
//! shared mesh resolver instead of a hand-built draw list:
//!
//! - the clip bone moves one unit up, so its bone-local `2x2` square covers
//!   world `x 0..2`, `y 1..3`;
//! - each slot gets a distinct tint, so a pixel names the slot that drew it;
//! - the arm becomes a circle, so one frame mixes quad and mesh geometry;
//! - the front slot's pivot moves two units right, so the out-of-range slot
//!   after the mask lands beside the masked run instead of under it.
//!
//! With `Presentation::new(8.0, 1.0, [8.0, 4.0], 32.0)` the four slots land in
//! a 32x32 target as `back` and `front` bottom-left/bottom-right rectangles,
//! the torso rectangle at `x 4..12, y 16..24` and the arm circle centred at
//! `(16, 20)` with radius four pixels.

use avengine_animator_render::Presentation;
use avengine_animator_runtime::SampleRequest;
use avengine_animator_schema::{AnimDocument, AttachmentKind, SlotColor, Vec2};

/// Committed schema v4 fixture whose one mask clips `torso_slot..arm_slot`.
pub const FIXTURE_V4: &str = include_str!("../../../schema/tests/fixtures/slot_range_masks_v4.ron");

/// 32x32 pixel target, eight pixels per rig unit, one Y flip.
#[must_use]
pub fn presentation() -> Presentation {
    Presentation::new(8.0, 1.0, [8.0, 4.0], 32.0)
}

/// Base-pose sample request for the fixture's only skin.
#[must_use]
pub fn request() -> SampleRequest {
    SampleRequest {
        clip: None,
        pose: None,
        skin: "default".into(),
        time_s: 0.0,
    }
}

/// The clipping rig described in the module documentation.
#[must_use]
pub fn rig() -> AnimDocument {
    let mut document = AnimDocument::from_ron(FIXTURE_V4).expect("v4 fixture parses");
    let clip_bone = document
        .skeleton
        .nodes
        .iter_mut()
        .find(|node| node.id.as_str() == "clip_bone")
        .expect("fixture has the clip bone");
    clip_bone.local.translation = Vec2::new(0.0, 1.0);
    for slot in &mut document.slots {
        slot.tint = match slot.id.as_str() {
            "back_slot" => SlotColor::new(1.0, 0.0, 0.0, 1.0),
            "torso_slot" => SlotColor::new(0.0, 1.0, 0.0, 1.0),
            "arm_slot" => SlotColor::new(0.0, 0.0, 1.0, 1.0),
            "front_slot" => SlotColor::new(1.0, 1.0, 0.0, 1.0),
            _ => slot.tint,
        };
    }
    for attachment in document
        .skins
        .iter_mut()
        .flat_map(|skin| skin.slots.iter_mut())
        .flat_map(|slot| slot.attachments.iter_mut())
    {
        match attachment.id.as_str() {
            "arm_rect" => attachment.kind = AttachmentKind::Circle { radius: 0.5 },
            "front_rect" => attachment.pivot.offset = Vec2::new(2.0, 0.0),
            _ => {}
        }
    }
    document
}
