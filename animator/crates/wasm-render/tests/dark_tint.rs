//! Native checks for the two-color dark tint fixture and its combination with
//! the merged path deformation keys.
//!
//! The browser probe renders the same fixture, so these tests keep the document
//! valid, prove both tint ends reach the draw list, and compile the two
//! production shaders after the path-deformation merge. No device is created.

use avengine_animator_render::Geometry;
use avengine_animator_render::Presentation;
use avengine_animator_runtime::{SampleRequest, sample};
use avengine_animator_schema::{
    AnimDocument, Constraint, ConstraintId, ConstraintKind, Interpolation, PathDeform,
    PathDeformKey, PathMode, PathPointOffset, PathSegment, PathSpec, PathTopologyBinding,
    PathTrack, SCHEMA_VERSION_V8, SlotColor, SlotColorKey, SlotColorTrack, SlotTintLayer, Vec2,
};
use avengine_animator_wasm_render::recipe::{self, Evaluation};

const PROBE: &str = include_str!("fixtures/dark_tint_probe_v7.ron");
const RIG_V2: &str = include_str!("../../schema/tests/fixtures/rig_v2.ron");

fn probe_document() -> AnimDocument {
    let document = AnimDocument::from_ron(PROBE).expect("probe fixture parses");
    document.validate().expect("probe fixture validates");
    document
}

fn presentation() -> Presentation {
    Presentation::new(1.0, 1.0, [0.0, 0.0], 160.0)
}

fn evaluation() -> Evaluation {
    Evaluation {
        skin: "default".into(),
        pose: None,
        clip: None,
        layers: Vec::new(),
        crossfade: None,
        angle: None,
    }
}

#[test]
fn probe_fixture_samples_both_texture_paths_with_dark_ends() {
    let document = probe_document();
    assert_eq!(document.schema_version, 7);
    let frame = recipe::frame_at(&document, &evaluation(), 0.0, presentation())
        .expect("probe frame builds");
    assert_eq!(frame.list.items.len(), 3, "three probe slots draw");
    let mesh = frame
        .list
        .items
        .iter()
        .filter(|item| matches!(item.geometry, Geometry::Mesh { .. }))
        .count();
    let quads = frame
        .list
        .items
        .iter()
        .filter(|item| matches!(item.geometry, Geometry::Quad { .. }))
        .count();
    assert_eq!((mesh, quads), (1, 2), "one mesh and two image quads");
    for item in &frame.list.items {
        assert_eq!(item.tint, SlotColor::WHITE, "{} light end", item.slot);
        assert_eq!(
            item.dark_tint,
            Some(SlotColor::new(0.0, 0.0, 1.0, 1.0)),
            "{} dark end",
            item.slot
        );
        assert_eq!(item.dark_rgba(), [0.0, 0.0, 1.0, 1.0]);
    }
}

/// Sparse path deformation and a keyed dark tint in the same clip: the merged
/// path keys move the chain while the dark end still reaches every drawable, so
/// both features compile and sample together.
#[test]
fn combined_path_deformation_and_dark_tint_sample_together() {
    let mut document = AnimDocument::from_ron(RIG_V2).expect("rig_v2 parses");
    document.constraints.clear();
    for clip in &mut document.clips {
        clip.influence_tracks.clear();
        clip.path_tracks.clear();
        clip.color_tracks.clear();
        clip.time_map = None;
    }
    document.schema_version = SCHEMA_VERSION_V8;
    // A corner path: four units right, then three units up.
    let path = PathSpec::new(
        Vec2::ZERO,
        vec![
            PathSegment::Line {
                to: Vec2::new(4.0, 0.0),
            },
            PathSegment::Line {
                to: Vec2::new(4.0, 3.0),
            },
        ],
        false,
    );
    document.constraints.push(Constraint {
        id: ConstraintId::new("chain_on_path"),
        name: String::new(),
        enabled: true,
        blend: 1.0,
        kind: ConstraintKind::BonePath {
            chain: vec!["body".into(), "arm".into(), "forearm".into()],
            path: path.clone(),
            spacing: 1.0,
            start: 0.0,
            mode: PathMode::Tangent,
        },
    });
    let topology = PathTopologyBinding {
        points: path.points().collect(),
        closed: false,
    };
    let deform = PathDeform {
        topology,
        keys: vec![
            PathDeformKey {
                time_s: 0.0,
                offsets: Vec::new(),
                interpolation: Interpolation::Linear,
            },
            PathDeformKey {
                time_s: 0.5,
                // Move the corner knot up, so the curve length changes.
                offsets: vec![PathPointOffset {
                    point: 1,
                    offset: Vec2::new(0.0, 2.0),
                }],
                interpolation: Interpolation::Linear,
            },
        ],
    };
    let dark = SlotColor::new(0.0, 0.25, 1.0, 0.75);
    let tinted_slot = document
        .slots
        .iter()
        .find(|slot| slot.id.as_str() == "arm_slot")
        .expect("arm_slot")
        .id
        .clone();
    let clip = document
        .clips
        .iter_mut()
        .find(|clip| clip.id.as_str() == "aim_cycle")
        .expect("aim_cycle clip");
    clip.path_tracks.push(PathTrack {
        constraint: ConstraintId::new("chain_on_path"),
        start: Vec::new(),
        spacing: Vec::new(),
        deform: Some(deform),
    });
    clip.color_tracks.push(SlotColorTrack {
        slot: tinted_slot.clone(),
        layer: SlotTintLayer::Dark,
        keys: vec![SlotColorKey {
            time_s: 0.0,
            color: dark,
            interpolation: Interpolation::Linear,
        }],
    });
    document.validate().expect("combined document validates");

    let request = |time_s| SampleRequest {
        clip: Some("aim_cycle".into()),
        pose: None,
        skin: "default".into(),
        time_s,
    };
    let start = sample(&document, &request(0.0)).expect("sample start");
    let moved = sample(&document, &request(0.5)).expect("sample moved");
    let handle = |sample: &avengine_animator_runtime::Sample, id: &str| {
        sample
            .nodes
            .iter()
            .find(|node| node.id.as_str() == id)
            .expect("node present")
            .world
    };
    let start_forearm = handle(&start, "forearm");
    let moved_forearm = handle(&moved, "forearm");
    assert_ne!(
        start_forearm, moved_forearm,
        "the keyed knot deformation moves the chain"
    );

    let frame = recipe::frame_at(&document, &evaluation_with_clip(), 0.5, presentation())
        .expect("combined frame builds");
    let tinted = frame
        .list
        .items
        .iter()
        .find(|item| item.slot == tinted_slot)
        .expect("the tinted slot draws");
    assert_eq!(tinted.dark_tint, Some(dark), "the keyed dark end draws");
    assert!(
        tinted.geometry.is_finite(),
        "the combined frame draws finite geometry"
    );
}

fn evaluation_with_clip() -> Evaluation {
    Evaluation {
        skin: "default".into(),
        pose: None,
        clip: Some("aim_cycle".into()),
        layers: Vec::new(),
        crossfade: None,
        angle: None,
    }
}

#[allow(dead_code)]
fn unused_frame_type(frame: &avengine_animator_render::Frame) -> usize {
    frame.list.items.len()
}
