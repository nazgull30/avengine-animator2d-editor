//! Minimal external consumer of `avengine-animator-render`.
//!
//! It is deliberately outside the animator Cargo workspace and proves that a
//! standalone host can depend on the renderer with its `wgpu` feature enabled,
//! build a draw list, validate it against a capability set, and read the
//! 64-byte quad layout. It creates no device, queue or pipeline.

use avengine_animator_render::{
    BlendSupport, Capabilities, DrawItem, DrawList, Geometry, Presentation, QuadInstance,
    blend_state, capabilities_from_limits, downlevel_limits,
};
use avengine_animator_schema::Vec2;
use avengine_animator_schema::{AssetId, AttachmentId, BlendMode, LayerId, SlotColor, SlotId};

fn main() {
    let presentation = Presentation::new(64.0, 1.0, [0.0, 0.0], 720.0);
    let origin = presentation.to_pixels(Vec2::new(0.0, 1.0));
    let item = DrawItem {
        slot: SlotId::from("torso_slot"),
        attachment: AttachmentId::from("torso_image"),
        layer: LayerId::from("body"),
        draw_order: 0,
        blend: BlendMode::Normal,
        tint: SlotColor::new(1.0, 0.8, 0.6, 1.0),
        dark_tint: None,
        texture: Some(avengine_animator_render::TextureBinding {
            asset: AssetId::from("torso"),
            region: Some([0, 0, 128, 128]),
        }),
        clip: None,
        geometry: Geometry::Quad {
            center_px: origin,
            size_px: [64.0, 96.0],
            uv_rect: [0.0, 0.0, 1.0, 1.0],
        },
    };
    let list = DrawList {
        items: vec![item],
        clips: Vec::new(),
    };
    let limits = wgpu::Limits {
        max_texture_dimension_2d: 8192,
        ..wgpu::Limits::downlevel_defaults()
    };
    let requested = downlevel_limits(&limits);
    let capabilities = capabilities_from_limits(&requested);
    list.validate(&capabilities)
        .expect("frame fits capabilities");

    let instance = QuadInstance::from_item(&list.items[0]).expect("quad instance");
    assert_eq!(instance.to_le_bytes().len(), 48);
    assert_eq!(list.batches().len(), 1);
    assert_eq!(blend_state(BlendMode::Normal).is_some(), true);
    assert_eq!(blend_state(BlendMode::Multiply).is_some(), true);
    assert_eq!(capabilities.blends, BlendSupport::ALL);
    assert_eq!(
        capabilities,
        Capabilities {
            blends: BlendSupport::ALL,
            max_texture_dimension_2d: requested.max_texture_dimension_2d,
        }
    );

    println!(
        "draw-list consumer: center {:?}, instance {} bytes, requested max_texture_dimension_2d {}",
        instance.center_px,
        instance.to_le_bytes().len(),
        requested.max_texture_dimension_2d
    );
}
