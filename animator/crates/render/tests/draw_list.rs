//! Draw-list contract tests: ordering, geometry, clipping, batching, limits.

use avengine_animator_render::{
    BatchKey, BlendSupport, BuildError, Capabilities, CapabilityError, DrawItem, DrawList,
    Geometry, Presentation, QuadInstance, TextureBinding, triangulate_polygon,
};
use avengine_animator_runtime::{SampleRequest, mesh_drawables, sample};
use avengine_animator_schema::{
    AnimDocument, AttachmentId, BlendMode, ClipMaskId, LayerId, SlotColor, SlotId, Vec2,
};

const FIXTURE_V1: &str = include_str!("../../schema/tests/fixtures/rig_v1.ron");
const FIXTURE_V4: &str = include_str!("../../schema/tests/fixtures/slot_range_masks_v4.ron");

fn sample_v1() -> avengine_animator_runtime::Sample {
    let document = AnimDocument::from_ron(FIXTURE_V1).expect("v1 fixture parses");
    let request = SampleRequest::clip("idle", "default", 0.5);
    sample(&document, &request).expect("fixture samples")
}

#[test]
fn draw_list_keeps_sample_order_and_folds_the_y_flip_once() {
    let document = AnimDocument::from_ron(FIXTURE_V1).expect("v1 fixture parses");
    let sampled = sample_v1();
    let meshes = mesh_drawables(&document, &sampled).expect("no mesh drawables");
    let presentation = Presentation::new(10.0, 2.0, [0.0, 0.0], 100.0);
    let list = DrawList::from_sample(&sampled, &meshes, presentation).expect("draw list");

    let slots: Vec<&str> = list.items.iter().map(|item| item.slot.as_str()).collect();
    let expected: Vec<&str> = sampled
        .drawables
        .iter()
        .map(|drawable| drawable.slot.as_str())
        .collect();
    assert_eq!(slots, expected, "item order must equal sample order");

    // `body_rect` is centred on its pivot, so its quad centre is the pivot's
    // document point scaled by `pixels_per_unit * scale` and flipped once.
    let body = sampled
        .drawables
        .iter()
        .find(|drawable| drawable.attachment_id.as_str() == "body_rect")
        .expect("body_rect is visible");
    let item = list
        .items
        .iter()
        .find(|item| item.attachment.as_str() == "body_rect")
        .expect("body_rect item");
    let expected_center = presentation.to_pixels(body.attachment_world.transform_point(Vec2::ZERO));
    match &item.geometry {
        Geometry::Quad {
            center_px, size_px, ..
        } => {
            assert_eq!(*center_px, expected_center);
            assert!((f64::from(size_px[0]) - 1.2 * 20.0).abs() < 1e-3);
            assert!((f64::from(size_px[1]) - 1.5 * 20.0).abs() < 1e-3);
        }
        Geometry::Mesh { positions_px, .. } => {
            // A posed rect is emitted as four corners; its bounding-box centre
            // is still the presentation-space pivot point.
            assert_eq!(positions_px.len(), 4);
            let min_x = positions_px.iter().map(|p| p[0]).fold(f32::MAX, f32::min);
            let max_x = positions_px.iter().map(|p| p[0]).fold(f32::MIN, f32::max);
            let min_y = positions_px.iter().map(|p| p[1]).fold(f32::MAX, f32::min);
            let max_y = positions_px.iter().map(|p| p[1]).fold(f32::MIN, f32::max);
            assert!(((min_x + max_x) * 0.5 - expected_center[0]).abs() < 1e-3);
            assert!(((min_y + max_y) * 0.5 - expected_center[1]).abs() < 1e-3);
        }
    }
    assert_eq!(list.items.len(), sampled.drawables.len());
}

#[test]
fn clip_outlines_are_transformed_to_pixels_once() {
    let document = AnimDocument::from_ron(FIXTURE_V4).expect("v4 fixture parses");
    let request = SampleRequest {
        clip: None,
        pose: None,
        skin: "default".into(),
        time_s: 0.0,
    };
    let sampled = sample(&document, &request).expect("fixture samples");
    let list = DrawList::from_sample(
        &sampled,
        &[],
        Presentation::new(4.0, 1.0, [8.0, 6.0], 200.0),
    )
    .expect("draw list");
    assert_eq!(list.clips.len(), 1);
    let clip = &list.clips[0];
    assert_eq!(clip.id.as_str(), "clip_body");
    assert_eq!(clip.polygon_px.len(), sampled.slot_clips[0].polygon.len());
    let first =
        Presentation::new(4.0, 1.0, [8.0, 6.0], 200.0).to_pixels(sampled.slot_clips[0].polygon[0]);
    assert_eq!(clip.polygon_px[0], first);
    // Clipped slots keep their drawables; only the covered area changes.
    assert!(list.items.iter().any(|item| item.clip.is_some()));
}

#[test]
fn rotated_rect_and_circle_become_triangles() {
    let world = avengine_animator_runtime::Affine2 {
        m11: 0.0,
        m12: -1.0,
        m21: 1.0,
        m22: 0.0,
        tx: 0.0,
        ty: 0.0,
    };
    let rect = DrawItem {
        slot: "slot".into(),
        attachment: "rect".into(),
        layer: "layer".into(),
        draw_order: 0,
        blend: BlendMode::Normal,
        tint: SlotColor::WHITE,
        dark_tint: None,
        texture: None,
        clip: None,
        geometry: Geometry::Quad {
            center_px: [0.0, 0.0],
            size_px: [1.0, 1.0],
            uv_rect: [0.0, 0.0, 1.0, 1.0],
        },
    };
    let list = DrawList {
        items: vec![rect],
        clips: Vec::new(),
    };
    assert!(QuadInstance::from_item(&list.items[0]).is_some());
    assert_eq!(
        QuadInstance::from_item(&list.items[0])
            .expect("quad")
            .to_le_bytes()
            .len(),
        QuadInstance::BYTE_SIZE
    );
    assert_eq!(std::mem::size_of::<QuadInstance>(), QuadInstance::BYTE_SIZE);
    // The world matrix above is a rotation, not an axis-aligned scale, so the
    // builder must not emit a quad for it.
    let document = AnimDocument::from_ron(FIXTURE_V1).expect("v1 fixture parses");
    let sampled = sample_v1();
    let mut rotated = sampled.clone();
    for drawable in &mut rotated.drawables {
        drawable.attachment_world = world;
    }
    let meshes = mesh_drawables(&document, &sampled).expect("no mesh drawables");
    let built = DrawList::from_sample(&rotated, &meshes, Presentation::identity())
        .expect("rotated draw list");
    assert!(
        built
            .items
            .iter()
            .all(|item| matches!(item.geometry, Geometry::Mesh { .. })),
        "rotated rect, circle and polygon must be triangle meshes"
    );
}

#[test]
fn polygon_triangulation_handles_a_concave_outline() {
    let concave = [
        Vec2::new(0.0, 0.0),
        Vec2::new(4.0, 0.0),
        Vec2::new(4.0, 1.0),
        Vec2::new(1.0, 1.0),
        Vec2::new(1.0, 4.0),
        Vec2::new(0.0, 4.0),
    ];
    let indices = triangulate_polygon(&concave).expect("concave polygon triangulates");
    assert_eq!(indices.len(), (concave.len() - 2) * 3);
    assert!(indices.iter().all(|index| *index < concave.len() as u32));
    // Winding order of the input must not change the covered area.
    let reversed: Vec<Vec2> = concave.iter().rev().copied().collect();
    assert_eq!(
        triangulate_polygon(&reversed)
            .expect("reversed polygon triangulates")
            .len(),
        indices.len()
    );
    assert!(triangulate_polygon(&[Vec2::ZERO, Vec2::new(1.0, 0.0)]).is_none());
}

#[test]
fn only_adjacent_items_with_the_same_key_batch() {
    let item = |slot: &str, asset: Option<&str>, blend: BlendMode, clip: Option<&str>| DrawItem {
        slot: SlotId::from(slot),
        attachment: AttachmentId::from(slot),
        layer: LayerId::from("layer"),
        draw_order: 0,
        blend,
        tint: SlotColor::WHITE,
        dark_tint: None,
        texture: asset.map(|asset| TextureBinding {
            asset: asset.into(),
            region: None,
        }),
        clip: clip.map(ClipMaskId::from),
        geometry: Geometry::Quad {
            center_px: [0.0, 0.0],
            size_px: [1.0, 1.0],
            uv_rect: [0.0, 0.0, 1.0, 1.0],
        },
    };
    let list = DrawList {
        items: vec![
            item("a", Some("t1"), BlendMode::Normal, None),
            item("b", Some("t1"), BlendMode::Normal, None),
            item("c", Some("t2"), BlendMode::Normal, None),
            item("d", Some("t1"), BlendMode::Normal, None),
            item("e", Some("t1"), BlendMode::Additive, None),
            item("f", Some("t1"), BlendMode::Additive, Some("clip_body")),
        ],
        clips: Vec::new(),
    };
    let batches = list.batches();
    let ranges: Vec<_> = batches.iter().map(|batch| batch.range.clone()).collect();
    assert_eq!(ranges, vec![0..2, 2..3, 3..4, 4..5, 5..6]);
    assert_eq!(
        batches[0].key,
        BatchKey {
            texture: Some("t1".into()),
            region: None,
            blend: BlendMode::Normal,
            clip: None
        }
    );
}

#[test]
fn capability_validation_rejects_unimplemented_blend_and_large_textures() {
    let item = |blend: BlendMode, region: Option<[u16; 4]>| DrawItem {
        slot: "slot".into(),
        attachment: "attachment".into(),
        layer: "layer".into(),
        draw_order: 0,
        blend,
        tint: SlotColor::WHITE,
        dark_tint: None,
        texture: Some(TextureBinding {
            asset: "sheet".into(),
            region,
        }),
        clip: None,
        geometry: Geometry::Quad {
            center_px: [0.0, 0.0],
            size_px: [1.0, 1.0],
            uv_rect: [0.0, 0.0, 1.0, 1.0],
        },
    };
    let base = Capabilities::BASE;
    assert_eq!(base.blends, BlendSupport::NORMAL_ADDITIVE);
    assert!(!BlendSupport::NORMAL_ADDITIVE.supports(BlendMode::Multiply));

    let normal = DrawList {
        items: vec![item(BlendMode::Normal, Some([0, 0, 2048, 1024]))],
        clips: Vec::new(),
    };
    assert!(normal.validate(&base).is_ok());

    let additive = DrawList {
        items: vec![item(BlendMode::Additive, None)],
        clips: Vec::new(),
    };
    assert!(additive.validate(&base).is_ok());

    let screen = DrawList {
        items: vec![item(BlendMode::Screen, None)],
        clips: Vec::new(),
    };
    assert!(matches!(
        screen.validate(&base),
        Err(CapabilityError::UnsupportedBlend { index: 0, .. })
    ));
    assert!(
        screen
            .validate(&Capabilities {
                blends: BlendSupport::ALL,
                ..base
            })
            .is_ok()
    );

    let oversized = DrawList {
        items: vec![item(BlendMode::Normal, Some([0, 0, 3000, 512]))],
        clips: Vec::new(),
    };
    assert!(matches!(
        oversized.validate(&base),
        Err(CapabilityError::TextureTooLarge { width: 3000, .. })
    ));
}

#[test]
fn missing_mesh_topology_is_reported_instead_of_drawn() {
    let sampled = sample_v1();
    let mut drawable = sampled.drawables[0].clone();
    drawable.kind = avengine_animator_schema::AttachmentKind::Mesh {
        asset: "sheet".into(),
        region: None,
        vertices: vec![Vec2::ZERO],
        uvs: vec![Vec2::ZERO],
        triangles: Vec::new(),
        bone_influences: Vec::new(),
        bone_weight_locks: Vec::new(),
        corrective_shapes: Vec::new(),
    };
    let broken = avengine_animator_runtime::Sample {
        drawables: vec![drawable.clone()],
        ..sampled
    };
    let error = DrawList::from_sample(&broken, &[], Presentation::identity())
        .expect_err("a mesh without a resolved draw must fail");
    assert!(matches!(error, BuildError::MissingMesh { .. }));
}
