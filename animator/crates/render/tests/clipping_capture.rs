//! Slot range clipping pixel tests through the production renderer path.
//!
//! Each test samples the synthetic rig with the shared sampler, resolves its
//! meshes with the shared resolver, prepares the frame through
//! [`avengine_animator_render::PreparedFrame`] and records it into a host-owned
//! pass that builds the published sprite and mesh pipelines. Nothing here
//! reimplements clipping, tinting or blending in the test.

#![cfg(feature = "wgpu")]

mod common;

use avengine_animator_render::{DrawKind, Frame, TextureColorSpace, TextureImage};
use avengine_animator_schema::AnimDocument;
use common::capture::host::CaptureHost;
use common::clip_fixture;

const TARGET_PX: u32 = 32;

fn atlas() -> TextureImage {
    TextureImage::from_rgba8(
        "clip-atlas",
        1,
        1,
        TextureColorSpace::Srgb,
        vec![255, 255, 255, 255],
    )
    .expect("one white texel")
}

fn frame_of(document: &AnimDocument) -> Frame {
    Frame::from_document(
        document,
        &clip_fixture::request(),
        clip_fixture::presentation(),
    )
    .expect("frame")
}

fn shot(host: &mut CaptureHost, document: &AnimDocument) -> common::capture::CaptureImage {
    host.capture_image(&frame_of(document).list, &atlas(), wgpu::Color::TRANSPARENT)
}

#[test]
fn an_attached_mask_clips_a_sprite_and_a_mesh_on_the_host_target() {
    let Some(mut host) = CaptureHost::new([TARGET_PX, TARGET_PX]) else {
        println!("skipped: no wgpu adapter is available on this host");
        return;
    };
    println!("clipping capture adapter: {:?}", host.adapter().backend);
    let document = clip_fixture::rig();
    let image = shot(&mut host, &document);

    // back_slot is below range.first, so it draws its whole red rectangle.
    assert_eq!(
        image.pixel(8, 28),
        [255, 0, 0, 255],
        "a slot before the range keeps its tint and full coverage"
    );
    // The mask keeps pixels 8..24 x 4..20; the torso rectangle is 4..12 x 16..24.
    assert_eq!(
        image.pixel(10, 18),
        [0, 255, 0, 255],
        "the masked half of the clipped sprite is drawn"
    );
    assert_eq!(
        image.pixel(6, 18),
        [0, 0, 0, 0],
        "the uncovered half of the clipped sprite stays clear"
    );
    assert_eq!(
        image.pixel(10, 22),
        [0, 0, 0, 0],
        "the clipped sprite does not draw below the mask edge"
    );
    // The arm is a circle mesh centred at (16, 20) with a four pixel radius.
    assert_eq!(
        image.pixel(16, 18),
        [0, 0, 255, 255],
        "the masked half of the clipped mesh is drawn"
    );
    assert_eq!(
        image.pixel(16, 22),
        [0, 0, 0, 0],
        "the clipped mesh draws none of the mask's outside"
    );
    // front_slot is above range.last, so the mask does not touch it.
    assert_eq!(
        image.pixel(24, 28),
        [255, 255, 0, 255],
        "a slot after the range draws unclipped"
    );
    assert_eq!(
        image.pixel(30, 2),
        [0, 0, 0, 0],
        "the host clear survives everywhere the frame covers nothing"
    );

    let kinds = host
        .draws()
        .iter()
        .map(|(_, kind)| *kind)
        .collect::<Vec<_>>();
    assert!(
        kinds.contains(&DrawKind::InstancedQuads) && kinds.contains(&DrawKind::Triangles),
        "one frame mixes sprite and mesh draws: {kinds:?}"
    );

    // Recording is deterministic and the adapter never clears or owns the pass.
    let again = shot(&mut host, &document);
    assert_eq!(again, image, "the same frame records the same pixels");
}

#[test]
fn an_inverted_mask_keeps_the_complement_on_the_host_target() {
    let Some(mut host) = CaptureHost::new([TARGET_PX, TARGET_PX]) else {
        println!("skipped: no wgpu adapter is available on this host");
        return;
    };
    let mut document = clip_fixture::rig();
    document.slot_range_masks[0].invert = true;
    let image = shot(&mut host, &document);

    assert_eq!(
        image.pixel(6, 18),
        [0, 255, 0, 255],
        "the complement keeps the torso outside the mask"
    );
    assert_eq!(
        image.pixel(10, 18),
        [0, 0, 0, 0],
        "the mask itself is cut out of the torso"
    );
    assert_eq!(
        image.pixel(10, 22),
        [0, 255, 0, 255],
        "the complement keeps coverage below the mask edge"
    );
    assert_eq!(
        image.pixel(16, 22),
        [0, 0, 255, 255],
        "the inverted circle keeps its lower half"
    );
    assert_eq!(
        image.pixel(16, 18),
        [0, 0, 0, 0],
        "the inverted circle loses its upper half"
    );
    assert_eq!(
        image.pixel(8, 28),
        [255, 0, 0, 255],
        "an inverted mask still leaves out-of-range slots alone"
    );
}

#[test]
fn a_draw_order_change_decides_which_unclipped_slot_wins() {
    let Some(mut host) = CaptureHost::new([TARGET_PX, TARGET_PX]) else {
        println!("skipped: no wgpu adapter is available on this host");
        return;
    };
    let mut document = clip_fixture::rig();
    for attachment in document
        .skins
        .iter_mut()
        .flat_map(|skin| skin.slots.iter_mut())
        .flat_map(|slot| slot.attachments.iter_mut())
    {
        if attachment.id.as_str() == "front_rect" {
            attachment.pivot.offset = avengine_animator_schema::Vec2::ZERO;
        }
    }
    let over = shot(&mut host, &document);
    assert_eq!(
        over.pixel(8, 28),
        [255, 255, 0, 255],
        "the later front slot covers the earlier back slot"
    );

    // Moving the back slot after the front slot in draw order reverses the
    // overlap without touching the mask, the tints or the geometry.
    document
        .slots
        .iter_mut()
        .find(|slot| slot.id.as_str() == "back_slot")
        .expect("back slot")
        .draw_order = 4;
    let under = shot(&mut host, &document);
    assert_eq!(
        under.pixel(8, 28),
        [255, 0, 0, 255],
        "reordering decides the overlap, not the clip"
    );
    assert_eq!(
        under.pixel(10, 18),
        [0, 255, 0, 255],
        "the clipped torso keeps its masked half after the reorder"
    );
}

#[test]
fn a_fully_masked_slot_records_no_draw_and_leaves_the_host_clear() {
    let Some(mut host) = CaptureHost::new([TARGET_PX, TARGET_PX]) else {
        println!("skipped: no wgpu adapter is available on this host");
        return;
    };
    let mut document = clip_fixture::rig();
    document.slot_range_masks[0].range.first = "torso_slot".into();
    document.slot_range_masks[0].range.last = "torso_slot".into();
    // Moving the mask bone two units right leaves its square far from the torso.
    for node in &mut document.skeleton.nodes {
        if node.id.as_str() == "clip_bone" {
            node.local.translation = avengine_animator_schema::Vec2::new(8.0, 1.0);
        }
    }
    let image = shot(&mut host, &document);

    assert_eq!(
        image.pixel(8, 20),
        [0, 0, 0, 0],
        "a slot the mask covers completely draws nothing"
    );
    assert_eq!(
        image.pixel(8, 28),
        [255, 0, 0, 255],
        "the earlier slot still draws"
    );
    assert_eq!(
        image.pixel(16, 22),
        [0, 0, 255, 255],
        "the arm is outside the mask range now, so it draws fully"
    );
    assert_eq!(
        host.draws().len(),
        3,
        "the fully masked item contributes no draw: {:?}",
        host.draws()
    );
}
