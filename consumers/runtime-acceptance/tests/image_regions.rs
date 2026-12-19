//! Equivalent individual images and packed regions.
//!
//! Both documents use the same skeleton, pivots, displayed sizes and draw
//! order. Only the image source differs: separate assets versus rectangles in
//! one packed sheet. Runtime sampling must produce the same host-visible
//! placement and ordering, leaving the region to the renderer's source lookup.

use avengine_animator_runtime::{Drawable, Sample, SampleRequest};
use avengine_animator_runtime_acceptance::{image_document, region_document};
use avengine_animator_schema::{AnimDocument, AttachmentKind};

fn sample(document: &AnimDocument, time_s: f64) -> Sample {
    avengine_animator_runtime::sample(document, &SampleRequest::clip("pose", "default", time_s))
        .expect("sample succeeds")
}

fn drawable<'a>(sample: &'a Sample, slot: &str) -> &'a Drawable {
    sample
        .drawables
        .iter()
        .find(|drawable| drawable.slot.as_str() == slot)
        .expect("drawable present")
}

fn image(attachment: &AttachmentKind) -> (&str, Option<[u16; 4]>, f64, f64) {
    match attachment {
        AttachmentKind::Image {
            asset,
            region,
            size,
        } => (asset.as_str(), *region, size.x, size.y),
        other => panic!("expected image attachment, got {other:?}"),
    }
}

#[test]
fn individual_and_packed_images_share_pivots_and_draw_order() {
    let individual = image_document();
    let packed = region_document();

    for time_s in [0.0, 0.25, 0.5, 0.75, 1.0] {
        let left = sample(&individual, time_s);
        let right = sample(&packed, time_s);

        // Draw order comes from slot draw_order, not slot array order.
        let left_order = left
            .drawables
            .iter()
            .map(|drawable| drawable.slot.as_str())
            .collect::<Vec<_>>();
        let right_order = right
            .drawables
            .iter()
            .map(|drawable| drawable.slot.as_str())
            .collect::<Vec<_>>();
        assert_eq!(left_order, vec!["arm_slot", "torso_slot"]);
        assert_eq!(right_order, left_order);

        for slot in ["arm_slot", "torso_slot"] {
            let left_drawable = drawable(&left, slot);
            let right_drawable = drawable(&right, slot);
            assert_eq!(left_drawable.attachment_id, right_drawable.attachment_id);
            assert_eq!(left_drawable.layer, right_drawable.layer);
            assert_eq!(left_drawable.draw_order, right_drawable.draw_order);
            assert_eq!(left_drawable.pivot, right_drawable.pivot);
            assert_eq!(
                left_drawable.attachment_world,
                right_drawable.attachment_world
            );

            let (left_asset, left_region, left_w, left_h) = image(&left_drawable.kind);
            let (right_asset, right_region, right_w, right_h) = image(&right_drawable.kind);
            assert_eq!(left_w, right_w);
            assert_eq!(left_h, right_h);
            let expected_asset = if slot == "arm_slot" {
                "art.arm"
            } else {
                "art.torso"
            };
            assert_eq!(left_asset, expected_asset);
            assert_eq!(right_asset, "art.sheet");
            // Individual images address the whole file; packed images address
            // one rectangle. The runtime exposes the choice but never applies
            // a source offset to the pivot or attachment world matrix.
            assert_eq!(left_region, None);
            assert!(right_region.is_some());
        }

        let left_arm = drawable(&left, "arm_slot");
        let right_arm = drawable(&right, "arm_slot");
        assert_eq!(right_arm.attachment_world, left_arm.attachment_world);
        assert_eq!(right_arm.pivot, left_arm.pivot);
    }
}

#[test]
fn packed_regions_preserve_displayed_size_and_aspect_ratio() {
    let individual = image_document();
    let packed = region_document();
    let left = sample(&individual, 0.5);
    let right = sample(&packed, 0.5);

    for (slot, expected_ratio) in [("torso_slot", 1.2 / 1.5), ("arm_slot", 1.4 / 0.35)] {
        let left_kind = &drawable(&left, slot).kind;
        let right_kind = &drawable(&right, slot).kind;
        let (_, _, left_w, left_h) = image(left_kind);
        let (_, region, right_w, right_h) = image(right_kind);
        assert_eq!(left_w, right_w);
        assert_eq!(left_h, right_h);
        assert!((left_w / left_h - expected_ratio).abs() < 1e-12);

        let region = region.expect("packed attachment carries a region");
        assert!(
            (f64::from(region[2]) / f64::from(region[3]) - expected_ratio).abs() < 1e-12,
            "packed source rectangle matches the displayed aspect ratio"
        );
    }
}

#[test]
fn packed_regions_do_not_change_world_transforms_or_slot_assignment() {
    let individual = image_document();
    let packed = region_document();
    for time_s in [0.0, 0.5, 1.0] {
        let left = sample(&individual, time_s);
        let right = sample(&packed, time_s);
        assert_eq!(left.nodes.len(), right.nodes.len());
        for (left_node, right_node) in left.nodes.iter().zip(&right.nodes) {
            assert_eq!(left_node.id, right_node.id);
            assert_eq!(left_node.world, right_node.world);
        }
        assert_eq!(left.slots.len(), right.slots.len());
        for (left_slot, right_slot) in left.slots.iter().zip(&right.slots) {
            assert_eq!(left_slot.id, right_slot.id);
            assert_eq!(left_slot.bone, right_slot.bone);
            assert_eq!(left_slot.attachment_id, right_slot.attachment_id);
            assert_eq!(left_slot.draw_order, right_slot.draw_order);
            assert_eq!(left_slot.visible, right_slot.visible);
        }
    }
}
