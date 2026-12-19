//! Frame construction and validation tests: hidden slots, sampling context,
//! degenerate geometry and clips that cannot be drawn safely.

use avengine_animator_render::{BuildError, Frame, Geometry, Presentation, TextureBinding};
use avengine_animator_runtime::{Affine2, SampleRequest, mesh_drawables, sample};
use avengine_animator_schema::{AnimDocument, AttachmentKind, SlotColor, Transform2d, Vec2};

const FIXTURE_V1: &str = include_str!("../../schema/tests/fixtures/rig_v1.ron");
const FIXTURE_V4: &str = include_str!("../../schema/tests/fixtures/slot_range_masks_v4.ron");

fn document() -> AnimDocument {
    AnimDocument::from_ron(FIXTURE_V1).expect("v1 fixture parses")
}

fn request() -> SampleRequest {
    SampleRequest::clip("idle", "default", 0.5)
}

fn presentation() -> Presentation {
    Presentation::new(10.0, 2.0, [5.0, -7.0], 100.0)
}

#[test]
fn hidden_layer_slots_never_reach_the_draw_list() {
    let mut document = document();
    let sampled = sample(&document, &request()).expect("fixture samples");
    let before = Frame::from_sample(
        &sampled,
        &mesh_drawables(&document, &sampled).expect("meshes"),
        presentation(),
    )
    .expect("frame");
    assert!(!before.list.items.is_empty());

    for layer in &mut document.layers {
        layer.visible = false;
    }
    let hidden = Frame::from_document(&document, &request(), presentation()).expect("frame");
    assert!(
        hidden.list.items.is_empty(),
        "a hidden layer must not produce drawables"
    );
}

#[test]
fn frame_keeps_the_sampling_context_and_texture_bindings() {
    let document = document();
    let request = request();
    let frame = Frame::from_document(&document, &request, presentation()).expect("frame");
    let sampled = sample(&document, &request).expect("sample");
    assert_eq!(frame.time_s, sampled.time_s);
    assert_eq!(frame.clip, Some("idle".into()));
    assert_eq!(frame.pose, None);
    assert_eq!(frame.skin, "default".into());

    let meshes = mesh_drawables(&document, &sampled).expect("meshes");
    for item in &frame.list.items {
        let slot = sampled
            .slots
            .iter()
            .find(|slot| slot.id == item.slot)
            .expect("item slot");
        assert_eq!(item.tint, slot.tint);
        assert_eq!(item.blend, slot.blend_mode);
        match slot.kind.as_ref().expect("visible slot kind") {
            AttachmentKind::Image { asset, region, .. } => {
                assert_eq!(
                    item.texture,
                    Some(TextureBinding {
                        asset: asset.clone(),
                        region: *region,
                    })
                );
            }
            AttachmentKind::Rect { .. }
            | AttachmentKind::Circle { .. }
            | AttachmentKind::Polygon { .. } => assert!(item.texture.is_none()),
            other => panic!("unexpected attachment kind {other:?} in the fixture"),
        }
    }
    assert_eq!(meshes.len(), 0, "the v1 fixture has no mesh drawables");
}

#[test]
fn non_finite_presentation_is_rejected_before_any_geometry() {
    let document = document();
    let sampled = sample(&document, &request()).expect("sample");
    let broken = Presentation::new(f64::NAN, 1.0, [0.0, 0.0], 100.0);
    let error = Frame::from_sample(&sampled, &[], broken).expect_err("NaN presentation");
    assert_eq!(error, BuildError::NonFinitePresentation);
    let infinite = Presentation::new(10.0, f64::INFINITY, [0.0, 0.0], 100.0);
    assert_eq!(
        Frame::from_sample(&sampled, &[], infinite).expect_err("infinite scale"),
        BuildError::NonFinitePresentation
    );
}

#[test]
fn degenerate_shapes_are_rejected_instead_of_drawn() {
    let document = document();
    let sampled = sample(&document, &request()).expect("sample");
    let index = sampled
        .drawables
        .iter()
        .position(|drawable| matches!(drawable.kind, AttachmentKind::Rect { .. }))
        .expect("fixture has a rect");

    let mut empty = sampled.clone();
    empty.drawables[index].kind = AttachmentKind::Rect { size: Vec2::ZERO };
    let error = Frame::from_sample(&empty, &[], presentation()).expect_err("zero size");
    assert!(
        matches!(error, BuildError::DegenerateGeometry { .. }),
        "unexpected error {error:?}"
    );

    let mut zero_radius = sampled.clone();
    let circle = zero_radius
        .drawables
        .iter()
        .position(|drawable| matches!(drawable.kind, AttachmentKind::Circle { .. }))
        .expect("fixture has a circle");
    zero_radius.drawables[circle].kind = AttachmentKind::Circle { radius: 0.0 };
    let error = Frame::from_sample(&zero_radius, &[], presentation()).expect_err("zero radius");
    assert!(
        matches!(error, BuildError::DegenerateGeometry { .. }),
        "unexpected error {error:?}"
    );

    let mut infinite = sampled.clone();
    infinite.drawables[index].kind = AttachmentKind::Rect {
        size: Vec2::new(f64::INFINITY, 1.0),
    };
    let error = Frame::from_sample(&infinite, &[], presentation()).expect_err("infinite size");
    assert!(
        matches!(error, BuildError::NonFiniteGeometry { .. }),
        "unexpected error {error:?}"
    );
}

#[test]
fn a_collapsed_drawable_is_skipped_instead_of_failing_the_frame() {
    let document = document();
    let mut sampled = sample(&document, &request()).expect("sample");
    let index = sampled
        .drawables
        .iter()
        .position(|drawable| matches!(drawable.kind, AttachmentKind::Rect { .. }))
        .expect("fixture has a rect");
    let meshes = mesh_drawables(&document, &sampled).expect("meshes");
    let before = Frame::from_sample(&sampled, &meshes, presentation()).expect("frame");
    assert!(
        before.list.items.len() > 1,
        "the fixture draws more than one item"
    );
    // A positive attachment projected through a bone scaled to zero: the
    // element is hidden, not malformed, so it must not stop the frame.
    sampled.drawables[index].kind = AttachmentKind::Rect {
        size: Vec2::new(4.0, 2.0),
    };
    sampled.drawables[index].attachment_world = Affine2::from_transform(Transform2d {
        translation: Vec2::new(30.0, 40.0),
        rotation_rad: 0.25,
        scale: Vec2::ZERO,
        shear: Vec2::ZERO,
    });
    let frame = Frame::from_sample(&sampled, &meshes, presentation())
        .expect("a collapsed drawable must not fail the frame");
    assert_eq!(
        frame.list.items.len(),
        before.list.items.len() - 1,
        "only the collapsed item is dropped"
    );
    assert!(
        frame
            .list
            .items
            .iter()
            .all(|item| item.attachment != sampled.drawables[index].attachment_id),
        "the collapsed attachment is absent"
    );
    let kept: Vec<_> = before
        .list
        .items
        .iter()
        .map(|item| item.attachment.clone())
        .filter(|attachment| *attachment != sampled.drawables[index].attachment_id)
        .collect();
    let drawn: Vec<_> = frame
        .list
        .items
        .iter()
        .map(|item| item.attachment.clone())
        .collect();
    assert_eq!(drawn, kept, "the remaining items keep their order");
}

#[test]
fn a_mirrored_rect_stays_a_positive_mesh() {
    let document = document();
    let mut sampled = sample(&document, &request()).expect("sample");
    let index = sampled
        .drawables
        .iter()
        .position(|drawable| matches!(drawable.kind, AttachmentKind::Rect { .. }))
        .expect("fixture has a rect");
    sampled.drawables[index].kind = AttachmentKind::Rect {
        size: Vec2::new(-4.0, 2.0),
    };
    let frame = Frame::from_sample(&sampled, &[], presentation()).expect("mirrored rect draws");
    let item = &frame.list.items[index];
    match &item.geometry {
        Geometry::Mesh {
            positions_px,
            indices,
            ..
        } => {
            assert_eq!(indices.len(), 6);
            let min_x = positions_px.iter().map(|p| p[0]).fold(f32::MAX, f32::min);
            let max_x = positions_px.iter().map(|p| p[0]).fold(f32::MIN, f32::max);
            assert!(max_x - min_x > 0.0, "a mirrored rect still has width");
            assert!(
                item.geometry.bounds_px().is_some(),
                "bounds exist for a mesh"
            );
        }
        Geometry::Quad { size_px, .. } => {
            panic!("a mirrored rect must not become a quad, size {size_px:?}");
        }
    }
}

#[test]
fn non_finite_tint_is_rejected() {
    let document = document();
    let mut sampled = sample(&document, &request()).expect("sample");
    sampled.drawables[0].tint = SlotColor::new(f64::NAN, 1.0, 1.0, 1.0);
    let error = Frame::from_sample(&sampled, &[], presentation()).expect_err("NaN tint");
    assert!(matches!(error, BuildError::NonFiniteGeometry { .. }));
}

#[test]
fn invalid_mesh_topology_is_rejected() {
    let document = document();
    let mut sampled = sample(&document, &request()).expect("sample");
    sampled.drawables[0].kind = AttachmentKind::Mesh {
        asset: "sheet".into(),
        region: None,
        vertices: vec![Vec2::ZERO, Vec2::new(1.0, 0.0), Vec2::new(0.0, 1.0)],
        uvs: vec![Vec2::ZERO, Vec2::ZERO, Vec2::ZERO],
        triangles: vec![[0, 1, 2]],
        bone_influences: Vec::new(),
        bone_weight_locks: Vec::new(),
        corrective_shapes: Vec::new(),
    };
    let error = Frame::from_sample(&sampled, &[], presentation())
        .expect_err("a mesh drawable without a resolved draw must fail");
    assert!(matches!(error, BuildError::MissingMesh { .. }));
}

#[test]
fn an_invalid_clip_outline_is_rejected() {
    let document = AnimDocument::from_ron(FIXTURE_V4).expect("v4 fixture parses");
    let mut sampled = sample(
        &document,
        &SampleRequest {
            clip: None,
            pose: None,
            skin: "default".into(),
            time_s: 0.0,
        },
    )
    .expect("v4 fixture samples");
    assert!(!sampled.slot_clips.is_empty(), "fixture has a clip mask");
    sampled.slot_clips[0].polygon.truncate(2);
    let error = Frame::from_sample(&sampled, &[], presentation()).expect_err("two point clip");
    assert!(matches!(error, BuildError::InvalidClip { .. }));

    let document = AnimDocument::from_ron(FIXTURE_V4).expect("v4 fixture parses");
    let mut sampled = sample(
        &document,
        &SampleRequest {
            clip: None,
            pose: None,
            skin: "default".into(),
            time_s: 0.0,
        },
    )
    .expect("v4 fixture samples");
    sampled.slot_clips[0].polygon[0].x = f64::NAN;
    let error = Frame::from_sample(&sampled, &[], presentation()).expect_err("NaN clip point");
    assert!(matches!(error, BuildError::InvalidClip { .. }));
}

#[test]
fn sampling_errors_surface_as_build_errors() {
    let document = document();
    let request = SampleRequest::clip("missing", "default", 0.0);
    let error = Frame::from_document(&document, &request, presentation())
        .expect_err("unknown clip must fail");
    assert!(
        matches!(error, BuildError::Sample(_)),
        "unexpected {error:?}"
    );
    assert!(error.to_string().contains("unknown clip"));
}

#[test]
fn presentation_inverse_round_trips_pixels() {
    let presentation = presentation();
    for point in [Vec2::ZERO, Vec2::new(-12.5, 7.25), Vec2::new(400.0, -300.0)] {
        let pixels = presentation.to_pixels(point);
        let restored = presentation.to_document(pixels).expect("invertible");
        assert!((restored.x - point.x).abs() < 1e-3);
        assert!((restored.y - point.y).abs() < 1e-3);
    }
    assert!(
        Presentation::new(0.0, 1.0, [0.0, 0.0], 0.0)
            .to_document([0.0, 0.0])
            .is_none()
    );
}
