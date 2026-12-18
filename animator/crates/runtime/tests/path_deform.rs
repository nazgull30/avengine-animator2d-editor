//! Focused tests for sparse path knot and handle deformation keys.
//!
//! The cases build on the committed `rig_v2` fixture, clear its constraints so
//! `body -> arm -> forearm` is the contiguous chain under test, and sample the
//! `aim_cycle` clip through the ordinary sampler. They cover a keyed offset
//! moving the live curve before arc length, handle offsets changing the curve
//! length, chain-scale placement on the deformed curve, interpolation, holds and
//! direct seeking, looping, clip time-map retiming, and a weighted path whose
//! offset is added after the influence average.

use avengine_animator_runtime::{
    PathGeometry, Sample, SampleRequest, clip_path_deform_offsets, sample,
    sample_path_deform_offsets,
};
use avengine_animator_schema::{
    AnimDocument, ClipTimeMap, ClipTimePoint, Constraint, ConstraintId, ConstraintKind,
    Interpolation, Node, NodeId, PathDeform, PathDeformKey, PathMode, PathPointInfluence,
    PathPointOffset, PathSegment, PathSpec, PathTopologyBinding, PathTrack, Pose, PoseEntry,
    PoseId, SCHEMA_VERSION_V8, ScalarKey, Transform2d, Vec2, WeightedPathPoint,
    WeightedPathSegment, WeightedPathSpec,
};

const FIXTURE_V2: &str = include_str!("../../schema/tests/fixtures/rig_v2.ron");

const CONSTRAINT: &str = "chain_on_path";

fn document() -> AnimDocument {
    let mut doc = AnimDocument::from_ron(FIXTURE_V2).expect("rig_v2 parses and validates");
    doc.constraints.clear();
    for clip in &mut doc.clips {
        clip.influence_tracks.clear();
        clip.path_tracks.clear();
        clip.time_map = None;
    }
    doc.schema_version = SCHEMA_VERSION_V8;
    doc.validate().expect("cleared document validates");
    doc
}

fn push_path(doc: &mut AnimDocument, path: PathSpec, spacing: f64, start: f64, mode: PathMode) {
    doc.constraints.push(Constraint {
        id: ConstraintId::new(CONSTRAINT),
        name: String::new(),
        enabled: true,
        blend: 1.0,
        kind: ConstraintKind::BonePath {
            chain: vec!["body".into(), "arm".into(), "forearm".into()],
            path,
            spacing,
            start,
            mode,
        },
    });
}

/// Open path: 4 units along `+X`, then 3 units along `+Y`.
fn corner_path() -> PathSpec {
    PathSpec::new(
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
    )
}

/// Cubic arc from origin to `(8, 0)` bulging four units up.
fn arc_path() -> PathSpec {
    PathSpec::new(
        Vec2::ZERO,
        vec![PathSegment::Cubic {
            control1: Vec2::new(2.0, 4.0),
            control2: Vec2::new(6.0, 4.0),
            to: Vec2::new(8.0, 0.0),
        }],
        false,
    )
}

fn topology(spec: &PathSpec) -> PathTopologyBinding {
    PathTopologyBinding {
        points: spec.points().collect(),
        closed: spec.closed,
    }
}

fn deform_key(
    time_s: f64,
    offsets: Vec<(u16, Vec2)>,
    interpolation: Interpolation,
) -> PathDeformKey {
    PathDeformKey {
        time_s,
        offsets: offsets
            .into_iter()
            .map(|(point, offset)| PathPointOffset { point, offset })
            .collect(),
        interpolation,
    }
}

fn track(topology: PathTopologyBinding, keys: Vec<PathDeformKey>) -> PathTrack {
    PathTrack {
        constraint: ConstraintId::new(CONSTRAINT),
        start: Vec::new(),
        spacing: Vec::new(),
        deform: Some(PathDeform { topology, keys }),
    }
}

fn linear(time_s: f64, value: f64) -> ScalarKey {
    ScalarKey {
        time_s,
        value,
        interpolation: Interpolation::Linear,
    }
}

fn sample_at(document: &AnimDocument, time_s: f64) -> Sample {
    let request = SampleRequest {
        clip: Some("aim_cycle".into()),
        pose: None,
        skin: "default".into(),
        time_s,
    };
    sample(document, &request).expect("sample")
}

fn world_origin(sample: &Sample, id: &str) -> Vec2 {
    let world = sample
        .nodes
        .iter()
        .find(|node| node.id.as_str() == id)
        .expect("node present")
        .world;
    Vec2::new(world.tx, world.ty)
}

fn approx(actual: f64, expected: f64) {
    assert!(
        (actual - expected).abs() <= 1e-6,
        "expected {expected} but got {actual}"
    );
}

fn approx_point(actual: Vec2, expected: Vec2) {
    approx(actual.x, expected.x);
    approx(actual.y, expected.y);
}

fn distance(a: Vec2, b: Vec2) -> f64 {
    (a.x - b.x).hypot(a.y - b.y)
}

fn offsets_at(document: &AnimDocument, time_s: f64) -> Vec<Vec2> {
    clip_path_deform_offsets(
        &document.clips[0],
        &ConstraintId::new(CONSTRAINT),
        0,
        time_s,
    )
    .expect("the clip owns a deformation block")
}

#[test]
fn a_keyed_start_offset_moves_the_curve_before_arc_length() {
    let mut doc = document();
    push_path(&mut doc, corner_path(), 1.0, 0.0, PathMode::Tangent);
    doc.validate().expect("plain path validates");
    let plain = sample_at(&doc, 0.0);
    approx_point(world_origin(&plain, "body"), Vec2::ZERO);

    let path = corner_path();
    doc.clips[0].path_tracks = vec![track(
        topology(&path),
        vec![deform_key(
            0.0,
            vec![(0, Vec2::new(0.0, 1.0))],
            Interpolation::Linear,
        )],
    )];
    doc.validate().expect("deforming track validates");

    // The chain root sits on the moved start and the next joint is one arc
    // length along the new first chord, which proves the offset is applied
    // before the distance is sampled.
    let moved = sample_at(&doc, 0.0);
    approx_point(world_origin(&moved, "body"), Vec2::new(0.0, 1.0));
    let chord = 4.0_f64.hypot(1.0);
    approx_point(
        world_origin(&moved, "arm"),
        Vec2::new(4.0 / chord, 1.0 - 1.0 / chord),
    );
}

#[test]
fn offsets_interpolate_hold_and_seek_deterministically() {
    let mut doc = document();
    push_path(&mut doc, corner_path(), 1.0, 0.0, PathMode::Tangent);
    doc.clips[0].looping = false;
    doc.clips[0].path_tracks = vec![track(
        topology(&corner_path()),
        vec![
            deform_key(0.0, vec![(0, Vec2::new(0.0, 2.0))], Interpolation::Linear),
            deform_key(1.0, vec![(0, Vec2::new(0.0, -2.0))], Interpolation::Linear),
        ],
    )];
    doc.validate().expect("interpolating track validates");

    approx_point(offsets_at(&doc, 0.25)[0], Vec2::new(0.0, 1.0));
    approx_point(offsets_at(&doc, 0.75)[0], Vec2::new(0.0, -1.0));
    // Before the first key and after the last one the nearest key holds.
    approx_point(offsets_at(&doc, -1.0)[0], Vec2::new(0.0, 2.0));
    approx_point(offsets_at(&doc, 5.0)[0], Vec2::new(0.0, -2.0));

    // The clip-level reader reports the same state for out-of-band consumers.
    let samples = sample_path_deform_offsets(Some(&doc.clips[0]), 0.25);
    assert_eq!(samples.len(), 1);
    assert_eq!(samples[0].constraint.as_str(), CONSTRAINT);
    approx_point(samples[0].offsets[0], Vec2::new(0.0, 1.0));

    // Seeking backwards reads exactly the same state as a fresh evaluation.
    let later = sample_at(&doc, 1.0);
    let earlier = sample_at(&doc, 0.25);
    assert_eq!(
        world_origin(&later, "body"),
        world_origin(&sample_at(&doc, 1.0), "body")
    );
    approx_point(world_origin(&earlier, "body"), Vec2::new(0.0, 1.0));
}

#[test]
fn a_stepped_key_holds_the_left_state() {
    let mut doc = document();
    push_path(&mut doc, corner_path(), 1.0, 0.0, PathMode::Tangent);
    doc.clips[0].looping = false;
    doc.clips[0].path_tracks = vec![track(
        topology(&corner_path()),
        vec![
            deform_key(0.0, vec![(0, Vec2::new(0.0, 2.0))], Interpolation::Stepped),
            deform_key(1.0, vec![(0, Vec2::ZERO)], Interpolation::Linear),
        ],
    )];
    doc.validate().expect("stepped track validates");

    approx_point(offsets_at(&doc, 0.5)[0], Vec2::new(0.0, 2.0));
    approx_point(offsets_at(&doc, 1.0)[0], Vec2::ZERO);
}

#[test]
fn a_handle_offset_changes_the_curve_length_and_the_placement() {
    let mut plain = document();
    push_path(&mut plain, arc_path(), 0.5, 0.0, PathMode::Tangent);
    plain.validate().expect("plain arc validates");
    let plain_sample = sample_at(&plain, 0.0);
    let plain_length = PathGeometry::resolve(&arc_path())
        .expect("plain arc resolves")
        .length();

    let path = arc_path();
    let mut doc = document();
    push_path(&mut doc, path.clone(), 0.5, 0.0, PathMode::Tangent);
    doc.clips[0].path_tracks = vec![track(
        topology(&path),
        vec![deform_key(
            0.0,
            vec![(1, Vec2::new(0.0, 4.0))],
            Interpolation::Linear,
        )],
    )];
    doc.validate().expect("handle deformation validates");

    // The same authored handle, raised by the key, is a longer curve.
    let mut raised = path.clone();
    raised.segments = vec![PathSegment::Cubic {
        control1: Vec2::new(2.0, 8.0),
        control2: Vec2::new(6.0, 4.0),
        to: Vec2::new(8.0, 0.0),
    }];
    let raised_length = PathGeometry::resolve(&raised)
        .expect("raised arc resolves")
        .length();
    assert!(
        raised_length > plain_length + 0.25,
        "a raised handle grows the arc length: {plain_length} -> {raised_length}"
    );

    // Sampling one arc length unit along the deformed curve lands higher than on
    // the authored curve, so the offset is applied before arc length resolves.
    let deformed = sample_at(&doc, 0.0);
    approx_point(world_origin(&deformed, "body"), Vec2::ZERO);
    assert!(
        world_origin(&deformed, "forearm").y > world_origin(&plain_sample, "forearm").y + 0.05,
        "the chain follows the deformed arc"
    );
}

#[test]
fn chain_scale_placement_spans_the_deformed_curve() {
    let mut plain = document();
    push_path(&mut plain, corner_path(), 1.0, 0.0, PathMode::ChainScale);
    plain.validate().expect("plain chain-scale path validates");
    let plain_sample = sample_at(&plain, 0.0);

    let path = corner_path();
    let mut doc = document();
    push_path(&mut doc, path.clone(), 1.0, 0.0, PathMode::ChainScale);
    doc.clips[0].path_tracks = vec![track(
        topology(&path),
        vec![deform_key(
            0.0,
            vec![(1, Vec2::new(0.0, 2.0))],
            Interpolation::Linear,
        )],
    )];
    doc.validate().expect("chain-scale deformation validates");

    let deformed = sample_at(&doc, 0.0);
    approx_point(world_origin(&deformed, "body"), Vec2::ZERO);
    let plain_last = world_origin(&plain_sample, "forearm");
    let deformed_last = world_origin(&deformed, "forearm");
    assert!(
        (deformed_last.x - plain_last.x).abs() + (deformed_last.y - plain_last.y).abs() > 1e-3,
        "chain scale follows the deformed curve: {plain_last:?} -> {deformed_last:?}"
    );
}

#[test]
fn looping_clip_wraps_the_deformation_time() {
    let mut doc = document();
    push_path(&mut doc, corner_path(), 1.0, 0.0, PathMode::Tangent);
    doc.clips[0].path_tracks = vec![track(
        topology(&corner_path()),
        vec![
            deform_key(0.0, vec![(0, Vec2::new(0.0, 2.0))], Interpolation::Linear),
            deform_key(1.0, vec![(0, Vec2::ZERO)], Interpolation::Linear),
        ],
    )];
    doc.validate().expect("looping track validates");

    // `aim_cycle` loops every second, so 2.5 s samples exactly 0.5 s.
    approx_point(offsets_at(&doc, 2.5)[0], offsets_at(&doc, 0.5)[0]);
    approx_point(
        world_origin(&sample_at(&doc, 2.5), "body"),
        world_origin(&sample_at(&doc, 0.5), "body"),
    );
}

#[test]
fn a_clip_time_map_retimes_the_deformation() {
    let mut doc = document();
    push_path(&mut doc, corner_path(), 1.0, 0.0, PathMode::Tangent);
    doc.clips[0].looping = false;
    doc.clips[0].time_map = Some(ClipTimeMap {
        points: vec![
            ClipTimePoint {
                playback_s: 0.0,
                source_s: 0.0,
            },
            ClipTimePoint {
                playback_s: 0.5,
                source_s: 0.25,
            },
            ClipTimePoint {
                playback_s: 1.0,
                source_s: 1.0,
            },
        ],
    });
    doc.clips[0].path_tracks = vec![track(
        topology(&corner_path()),
        vec![
            deform_key(0.0, vec![(0, Vec2::new(0.0, 4.0))], Interpolation::Linear),
            deform_key(1.0, vec![(0, Vec2::ZERO)], Interpolation::Linear),
        ],
    )];
    doc.validate().expect("retimed track validates");

    // Playback 0.5 s reaches source 0.25 s, a quarter of the way to the last key.
    approx_point(offsets_at(&doc, 0.5)[0], Vec2::new(0.0, 3.0));
    approx_point(
        world_origin(&sample_at(&doc, 0.5), "body"),
        Vec2::new(0.0, 3.0),
    );
}

#[test]
fn a_path_track_without_deformation_keeps_the_rest_curve() {
    let mut plain = document();
    push_path(&mut plain, corner_path(), 1.0, 0.0, PathMode::Tangent);

    let mut placement_only = document();
    push_path(
        &mut placement_only,
        corner_path(),
        1.0,
        0.0,
        PathMode::Tangent,
    );
    placement_only.clips[0].path_tracks = vec![PathTrack {
        constraint: ConstraintId::new(CONSTRAINT),
        start: vec![linear(0.0, 0.0)],
        spacing: Vec::new(),
        deform: None,
    }];
    placement_only
        .validate()
        .expect("placement-only track validates");

    for id in ["body", "arm", "forearm"] {
        assert_eq!(
            world_origin(&sample_at(&plain, 0.25), id),
            world_origin(&sample_at(&placement_only, 0.25), id)
        );
    }
}

fn transform(x: f64, y: f64) -> Transform2d {
    Transform2d {
        translation: Vec2::new(x, y),
        rotation_rad: 0.0,
        scale: Vec2::ONE,
        shear: Vec2::ZERO,
    }
}

/// A weighted path whose start point is fully driven by one extra bone.
fn weighted_document(with_deform: bool) -> AnimDocument {
    let mut doc = document();
    doc.skeleton.nodes.push(Node {
        id: NodeId::new("driver"),
        name: "driver".to_owned(),
        parent: Some(NodeId::new("root")),
        rest: transform(0.0, 2.0),
        local: transform(0.0, 2.0),
        inherit_rotation: true,
        inherit_scale: true,
        length: Some(1.0),
    });
    doc.poses.push(Pose {
        id: PoseId::new("driven"),
        name: "Driven".to_owned(),
        nodes: vec![PoseEntry {
            node: NodeId::new("driver"),
            transform: transform(0.0, 3.0),
        }],
    });

    let path = WeightedPathSpec::new(
        WeightedPathPoint::bound(
            Vec2::ZERO,
            vec![PathPointInfluence::new(NodeId::new("driver"), 1.0)],
        ),
        vec![WeightedPathSegment::Line {
            to: WeightedPathPoint::free(Vec2::new(4.0, 0.0)),
        }],
        false,
    );
    doc.constraints.push(Constraint {
        id: ConstraintId::new(CONSTRAINT),
        name: String::new(),
        enabled: true,
        blend: 1.0,
        kind: ConstraintKind::WeightedPath {
            chain: vec!["body".into(), "arm".into(), "forearm".into()],
            path,
            spacing: 0.5,
            start: 0.0,
            mode: PathMode::default(),
        },
    });
    if with_deform {
        doc.clips[0].path_tracks = vec![track(
            PathTopologyBinding {
                points: vec![Vec2::ZERO, Vec2::new(4.0, 0.0)],
                closed: false,
            },
            vec![deform_key(
                0.0,
                vec![(0, Vec2::new(0.0, 1.0))],
                Interpolation::Linear,
            )],
        )];
    }
    doc.validate().expect("weighted path document validates");
    doc
}

#[test]
fn a_weighted_offset_is_added_after_the_influence_average() {
    let plain = weighted_document(false);
    let deformed = weighted_document(true);
    let request = |_doc: &AnimDocument| SampleRequest {
        clip: Some("aim_cycle".into()),
        pose: Some(PoseId::new("driven")),
        skin: "default".into(),
        time_s: 0.0,
    };
    let plain_sample = sample(&plain, &request(&plain)).expect("plain weighted sample");
    let deformed_sample = sample(&deformed, &request(&deformed)).expect("deformed weighted sample");

    // Driver rest `(0, 2)` posed to `(0, 3)` carries the authored start to
    // y = 1, and the document-space offset adds exactly one more unit on top of
    // that driven position: weight first, then the keyed displacement.
    let plain_body = world_origin(&plain_sample, "body");
    approx(plain_body.y, 1.0);
    approx_point(
        world_origin(&deformed_sample, "body"),
        Vec2::new(plain_body.x, plain_body.y + 1.0),
    );
    assert!(
        distance(
            world_origin(&deformed_sample, "forearm"),
            world_origin(&plain_sample, "forearm")
        ) > 1e-3,
        "the whole chain follows the moved live start"
    );
}
