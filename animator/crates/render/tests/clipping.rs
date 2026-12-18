//! Slot range clipping tests at the geometry level.
//!
//! Every claim here runs on the CPU through the public crate API: the shared
//! sampler, the shared mesh resolver, the draw list and the clip module. The
//! pixel half, with a real host target, lives in `clipping_capture.rs`.

mod common;

use avengine_animator_render::{
    ClipError, ClipRegion, DrawItem, DrawList, Frame, Geometry, Presentation, clipped_geometry,
};
use avengine_animator_schema::{AnimDocument, BlendMode, ClipMaskId, SlotColor, Vec2};

use common::clip_fixture;

fn frame_row(document: &AnimDocument) -> Frame {
    Frame::from_document(
        document,
        &clip_fixture::request(),
        clip_fixture::presentation(),
    )
    .expect("frame")
}

fn mesh_of(geometry: &Geometry) -> (&[[f32; 2]], &[[f32; 2]], &[u32]) {
    match geometry {
        Geometry::Mesh {
            positions_px,
            uvs,
            indices,
        } => (positions_px, uvs, indices),
        Geometry::Quad { .. } => panic!("clipped geometry must be a triangle list"),
    }
}

fn area_px(geometry: &Geometry) -> f32 {
    let (positions_px, _, indices) = mesh_of(geometry);
    indices
        .chunks_exact(3)
        .map(|triangle| {
            let a = positions_px[triangle[0] as usize];
            let b = positions_px[triangle[1] as usize];
            let c = positions_px[triangle[2] as usize];
            ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])).abs() * 0.5
        })
        .sum()
}

fn bounds_px(geometry: &Geometry) -> ([f32; 2], [f32; 2]) {
    geometry.bounds_px().expect("clipped geometry has bounds")
}

fn clipped_torso(frame: &Frame) -> Geometry {
    frame
        .list
        .items
        .iter()
        .find(|item| item.slot.as_str() == "torso_slot")
        .expect("torso item")
        .clipped_geometry(&frame.list)
        .expect("clip")
        .expect("geometry")
        .into_owned()
}

fn quad_item(clip: Option<&str>) -> DrawItem {
    DrawItem {
        slot: "slot".into(),
        attachment: "attachment".into(),
        layer: "layer".into(),
        draw_order: 0,
        blend: BlendMode::Normal,
        tint: SlotColor::WHITE,
        dark_tint: None,
        texture: None,
        clip: clip.map(ClipMaskId::from),
        geometry: Geometry::Quad {
            center_px: [16.0, 16.0],
            size_px: [16.0, 16.0],
            uv_rect: [0.25, 0.5, 0.75, 1.0],
        },
    }
}

fn square_region(id: &str, min: [f32; 2], max: [f32; 2], invert: bool) -> ClipRegion {
    ClipRegion {
        id: ClipMaskId::from(id),
        invert,
        polygon_px: vec![
            [min[0], min[1]],
            [max[0], min[1]],
            [max[0], max[1]],
            [min[0], max[1]],
        ],
    }
}

#[test]
fn the_inclusive_range_clips_its_slots_and_leaves_neighbours_alone() {
    let document = clip_fixture::rig();
    let frame = frame_row(&document);

    assert_eq!(frame.list.clips.len(), 1, "one resolved mask outline");
    let clipped = frame
        .list
        .items
        .iter()
        .map(|item| (item.slot.as_str(), item.clip.is_some()))
        .collect::<Vec<_>>();
    assert_eq!(
        clipped,
        vec![
            ("back_slot", false),
            ("torso_slot", true),
            ("arm_slot", true),
            ("front_slot", false),
        ],
        "the mask covers range.first..=range.last and nothing after it"
    );

    let region = &frame.list.clips[0];
    assert_eq!(region.id.as_str(), "clip_body");
    assert!(!region.invert);
    assert_eq!(
        region.polygon_px,
        vec![[8.0, 20.0], [24.0, 20.0], [24.0, 4.0], [8.0, 4.0]],
        "the bone-local outline is transformed into presentation pixels once"
    );

    // The torso rect is pixels 4..12 x 16..24 and the mask covers 8..24 x 4..20.
    let torso = frame
        .list
        .items
        .iter()
        .find(|item| item.slot.as_str() == "torso_slot")
        .expect("torso item");
    let clipped_torso = torso
        .clipped_geometry(&frame.list)
        .expect("clip")
        .expect("geometry");
    let (min, max) = bounds_px(&clipped_torso);
    assert_eq!(min, [8.0, 16.0]);
    assert_eq!(max, [12.0, 20.0]);
    assert_eq!(area_px(&clipped_torso), 16.0);

    // The arm circle keeps only the part above the mask's lower edge.
    let arm = frame
        .list
        .items
        .iter()
        .find(|item| item.slot.as_str() == "arm_slot")
        .expect("arm item");
    let clipped_arm = arm
        .clipped_geometry(&frame.list)
        .expect("clip")
        .expect("geometry");
    let (arm_min, arm_max) = bounds_px(&clipped_arm);
    assert!(
        arm_min[1] >= 16.0 && arm_max[1] <= 20.0,
        "{arm_min:?}..{arm_max:?}"
    );

    // An unclipped neighbour borrows its geometry untouched.
    let front = frame
        .list
        .items
        .iter()
        .find(|item| item.slot.as_str() == "front_slot")
        .expect("front item");
    let front_geometry = front
        .clipped_geometry(&frame.list)
        .expect("clip")
        .expect("geometry");
    assert_eq!(front_geometry.as_ref(), &front.geometry);
}

#[test]
fn a_rotated_mask_bone_moves_the_outline_with_its_polygon() {
    let mut document = clip_fixture::rig();
    let clip_bone = document
        .skeleton
        .nodes
        .iter_mut()
        .find(|node| node.id.as_str() == "clip_bone")
        .expect("clip bone");
    clip_bone.local.rotation_rad = std::f64::consts::FRAC_PI_2;
    let frame = frame_row(&document);

    // Rotating the bone-local 2x2 square a quarter turn puts it over world
    // x -2..0, y 1..3, so the torso keeps only its left half and the arm, which
    // sits at world x 0.5..1.5, loses every pixel.
    let torso = frame
        .list
        .items
        .iter()
        .find(|item| item.slot.as_str() == "torso_slot")
        .expect("torso item");
    let clipped_torso = torso
        .clipped_geometry(&frame.list)
        .expect("clip")
        .expect("geometry");
    let (min, max) = bounds_px(&clipped_torso);
    assert_eq!(min, [4.0, 16.0]);
    assert_eq!(max, [8.0, 20.0]);
    assert_eq!(area_px(&clipped_torso), 16.0);

    let arm = frame
        .list
        .items
        .iter()
        .find(|item| item.slot.as_str() == "arm_slot")
        .expect("arm item");
    assert_eq!(
        arm.clipped_geometry(&frame.list).expect("clip"),
        None,
        "a mask that misses the item removes its geometry, not its place in the list"
    );
}

#[test]
fn a_mirrored_presentation_mirrors_the_mask_with_the_geometry() {
    let document = clip_fixture::rig();
    let upright = frame_row(&document);
    let mirrored = Frame::from_document(
        &document,
        &clip_fixture::request(),
        clip_fixture::presentation().with_mirroring(true, false),
    )
    .expect("mirrored frame");

    let upright = clipped_torso(&upright);
    let mirrored = clipped_torso(&mirrored);

    let (min, max) = bounds_px(&upright);
    assert_eq!((min, max), ([8.0, 16.0], [12.0, 20.0]));
    let (mirrored_min, mirrored_max) = bounds_px(&mirrored);
    assert_eq!(
        (mirrored_min, mirrored_max),
        ([4.0, 16.0], [8.0, 20.0]),
        "the mirrored mask keeps the opposite half of the same quad"
    );
    assert_eq!(
        area_px(&mirrored),
        area_px(&upright),
        "mirroring moves coverage without changing its area"
    );
}

#[test]
fn a_clipped_quad_keeps_its_region_relative_uvs() {
    let region = square_region("clip_body", [12.0, 12.0], [20.0, 20.0], false);
    let item = quad_item(Some("clip_body"));
    let geometry = region
        .clip(&item.geometry)
        .expect("clip")
        .expect("geometry");

    let (positions_px, uvs, indices) = mesh_of(&geometry);
    assert_eq!(indices.len() % 3, 0);
    assert_eq!(positions_px.len(), uvs.len());
    for (position, uv) in positions_px.iter().zip(uvs) {
        // The source quad spans pixels 8..24 and the mask 12..20, so a clipped
        // vertex still names the same region-relative texel its unclipped quad
        // covered at that position.
        let expected = [
            0.25 + (position[0] - 8.0) / 16.0 * 0.5,
            0.5 + (position[1] - 8.0) / 16.0 * 0.5,
        ];
        assert!(
            (uv[0] - expected[0]).abs() < 1.0e-6 && (uv[1] - expected[1]).abs() < 1.0e-6,
            "uv {uv:?} does not interpolate for position {position:?}"
        );
    }
    assert_eq!(area_px(&geometry), 64.0);
    assert_eq!(bounds_px(&geometry), ([12.0, 12.0], [20.0, 20.0]));
    assert!(
        geometry
            .bounds_px()
            .is_some_and(|(min, max)| min[0] >= 12.0 && max[0] <= 20.0)
    );
}

#[test]
fn an_inverted_mask_keeps_the_complement_inside_the_item() {
    let region = square_region("clip_body", [12.0, 12.0], [20.0, 20.0], true);
    let item = quad_item(Some("clip_body"));
    let geometry = region
        .clip(&item.geometry)
        .expect("clip")
        .expect("geometry");

    // The item covers 256 px^2 and the mask 64 px^2 of it.
    assert!((area_px(&geometry) - 192.0).abs() < 1.0e-4);
    let (min, max) = bounds_px(&geometry);
    assert_eq!((min, max), ([8.0, 8.0], [24.0, 24.0]));
    for position in mesh_of(&geometry).0 {
        let inside_mask =
            position[0] > 12.0 && position[0] < 20.0 && position[1] > 12.0 && position[1] < 20.0;
        assert!(
            !inside_mask,
            "inverted clip kept {position:?} inside the mask"
        );
    }

    let disjoint = square_region("clip_body", [40.0, 40.0], [48.0, 48.0], true);
    let whole = disjoint
        .clip(&item.geometry)
        .expect("clip")
        .expect("geometry");
    assert!((area_px(&whole) - 256.0).abs() < 1.0e-4);

    let covering = square_region("clip_body", [0.0, 0.0], [32.0, 32.0], true);
    assert_eq!(
        covering.clip(&item.geometry).expect("clip"),
        None,
        "an inverted mask that covers the item removes it"
    );
}

#[test]
fn a_disjoint_mask_removes_the_item_and_a_covering_mask_keeps_it() {
    let item = quad_item(Some("clip_body"));
    let covering = square_region("clip_body", [0.0, 0.0], [32.0, 32.0], false);
    let kept = covering
        .clip(&item.geometry)
        .expect("clip")
        .expect("geometry");
    assert!((area_px(&kept) - 256.0).abs() < 1.0e-4);

    let disjoint = square_region("clip_body", [40.0, 40.0], [48.0, 48.0], false);
    assert_eq!(disjoint.clip(&item.geometry).expect("clip"), None);
}

#[test]
fn a_missing_mask_is_reported_instead_of_drawing_unclipped() {
    let list = DrawList {
        items: vec![quad_item(Some("clip_body"))],
        clips: Vec::new(),
    };
    assert_eq!(
        clipped_geometry(&list.items[0], &list),
        Err(ClipError::Missing {
            clip: ClipMaskId::from("clip_body")
        })
    );
}

#[test]
fn an_outline_that_is_not_a_simple_polygon_is_rejected() {
    let region = ClipRegion {
        id: ClipMaskId::from("clip_body"),
        invert: false,
        polygon_px: vec![[0.0, 0.0], [8.0, 8.0]],
    };
    let item = quad_item(Some("clip_body"));
    let list = DrawList {
        items: vec![item],
        clips: vec![region],
    };
    assert_eq!(
        clipped_geometry(&list.items[0], &list),
        Err(ClipError::InvalidOutline {
            clip: ClipMaskId::from("clip_body")
        })
    );
}

#[test]
fn a_resolved_mask_that_covers_no_drawable_is_harmless() {
    let mut document = clip_fixture::rig();
    document.slot_range_masks[0].range.first = "front_slot".into();
    document.slot_range_masks[0].range.last = "front_slot".into();
    document
        .slots
        .iter_mut()
        .find(|slot| slot.id.as_str() == "front_slot")
        .expect("front slot")
        .default_attachment = None;
    let frame = frame_row(&document);

    assert_eq!(frame.list.clips.len(), 1, "the mask still resolves");
    assert!(
        frame.list.items.iter().all(|item| item.clip.is_none()),
        "no drawable falls in the range, so nothing is clipped"
    );
    for item in &frame.list.items {
        let geometry = item
            .clipped_geometry(&frame.list)
            .expect("clip")
            .expect("geometry");
        assert_eq!(geometry.as_ref(), &item.geometry);
    }
}

#[test]
fn a_concave_outline_clips_the_same_area_as_its_convex_neighbours() {
    // An L shape that keeps the lower-left of the item.
    let region = ClipRegion {
        id: ClipMaskId::from("clip_body"),
        invert: false,
        polygon_px: vec![
            [8.0, 8.0],
            [16.0, 8.0],
            [16.0, 16.0],
            [24.0, 16.0],
            [24.0, 24.0],
            [8.0, 24.0],
        ],
    };
    let pieces = region
        .convex_pieces()
        .expect("simple L outline triangulates");
    assert!(pieces.len() >= 2, "the L needs more than one convex piece");
    let item = quad_item(Some("clip_body"));
    let geometry = region
        .clip_pieces(&pieces, &item.geometry)
        .expect("clip")
        .expect("geometry");
    // The L covers 8..24 x 16..24 (128 px^2) plus 8..16 x 8..16 (64 px^2).
    assert!((area_px(&geometry) - 192.0).abs() < 1.0e-4);
    assert_eq!(bounds_px(&geometry), ([8.0, 8.0], [24.0, 24.0]));
}

#[test]
fn clip_regions_are_only_built_from_finite_outlines() {
    let document = clip_fixture::rig();
    let mut sampled =
        avengine_animator_runtime::sample(&document, &clip_fixture::request()).expect("sample");
    sampled.slot_clips[0].polygon[1] = Vec2::new(f64::NAN, 0.0);
    let error = Frame::from_sample(&sampled, &[], Presentation::identity())
        .expect_err("non-finite clip outline");
    assert!(matches!(
        error,
        avengine_animator_render::BuildError::InvalidClip { .. }
    ));
}
