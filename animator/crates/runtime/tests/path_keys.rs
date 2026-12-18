//! Focused tests for keyed path placement tracks (schema v8).
//!
//! The cases build on the committed `rig_v2` fixture, clear its constraints so
//! `body -> arm -> forearm` is the contiguous chain under test, and sample the
//! `aim_cycle` clip through the ordinary sampler. They cover interpolation
//! before the path is solved, direct seeking, looping, clip time-map retiming,
//! the clamp and wrap distance rules and spacing that never overshoots.

use avengine_animator_runtime::{sample, Sample, SampleRequest};
use avengine_animator_schema::{
    AnimDocument, ClipTimeMap, ClipTimePoint, Constraint, ConstraintId, ConstraintKind,
    Interpolation, PathKeyChannel, PathSegment, PathSpec, PathTrack, SCHEMA_VERSION_V8, ScalarKey,
    Vec2,
};

const FIXTURE_V2: &str = include_str!("../../schema/tests/fixtures/rig_v2.ron");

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

fn push_path(doc: &mut AnimDocument, path: PathSpec, spacing: f64, start: f64) {
    doc.constraints.push(Constraint {
        id: ConstraintId::new("chain_on_path"),
        name: String::new(),
        enabled: true,
        blend: 1.0,
        kind: ConstraintKind::BonePath {
            chain: vec!["body".into(), "arm".into(), "forearm".into()],
            path,
            spacing,
            start,
            mode: Default::default(),
        },
    });
}

/// Open path: 4 units along `+X`, then 3 units along `+Y`, length 7.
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

/// Closed square loop of side 4, length 16.
fn square_path() -> PathSpec {
    PathSpec::new(
        Vec2::ZERO,
        vec![
            PathSegment::Line {
                to: Vec2::new(4.0, 0.0),
            },
            PathSegment::Line {
                to: Vec2::new(4.0, 4.0),
            },
            PathSegment::Line {
                to: Vec2::new(0.0, 4.0),
            },
        ],
        true,
    )
}

fn key(time_s: f64, value: f64, interpolation: Interpolation) -> ScalarKey {
    ScalarKey {
        time_s,
        value,
        interpolation,
    }
}

fn linear(time_s: f64, value: f64) -> ScalarKey {
    key(time_s, value, Interpolation::Linear)
}

fn keyed_track(start: Vec<ScalarKey>, spacing: Vec<ScalarKey>) -> PathTrack {
    PathTrack {
        constraint: "chain_on_path".into(),
        start,
        spacing,
        deform: None,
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

#[test]
fn keyed_start_and_spacing_interpolate_before_the_path_is_solved() {
    let mut doc = document();
    push_path(&mut doc, corner_path(), 1.0, 0.0);
    doc.clips[0].path_tracks = vec![keyed_track(
        vec![linear(0.0, 0.0), linear(1.0, 4.0)],
        vec![linear(0.0, 1.0), linear(1.0, 2.0)],
    )];
    doc.validate().expect("keyed path track validates");

    // At 0.5 s the chain root sits 2 units along the path and the joints are
    // 1.5 units apart: 2, 3.5 and then 5, which wraps the corner.
    let half = sample_at(&doc, 0.5);
    approx_point(world_origin(&half, "body"), Vec2::new(2.0, 0.0));
    approx_point(world_origin(&half, "arm"), Vec2::new(3.5, 0.0));
    approx_point(world_origin(&half, "forearm"), Vec2::new(4.0, 1.0));

    // Direct seeking reads the same interpolation at an arbitrary time.
    let quarter = sample_at(&doc, 0.25);
    approx_point(world_origin(&quarter, "body"), Vec2::new(1.0, 0.0));
    approx_point(world_origin(&quarter, "arm"), Vec2::new(2.25, 0.0));
    approx_point(world_origin(&quarter, "forearm"), Vec2::new(3.5, 0.0));

    // The authored constants still apply with no track at all.
    let mut constant = document();
    push_path(&mut constant, corner_path(), 1.0, 0.0);
    constant.validate().expect("constant path validates");
    let plain = sample_at(&constant, 0.25);
    approx_point(world_origin(&plain, "body"), Vec2::ZERO);
    approx_point(world_origin(&plain, "arm"), Vec2::new(1.0, 0.0));
}

#[test]
fn an_unkeyed_channel_keeps_the_authored_constant() {
    let mut doc = document();
    push_path(&mut doc, corner_path(), 1.0, 0.0);
    doc.clips[0].path_tracks = vec![keyed_track(vec![linear(0.0, 2.0)], Vec::new())];
    doc.validate().expect("one keyed channel validates");

    let sample = sample_at(&doc, 0.5);
    approx_point(world_origin(&sample, "body"), Vec2::new(2.0, 0.0));
    approx_point(world_origin(&sample, "arm"), Vec2::new(3.0, 0.0));
    approx_point(world_origin(&sample, "forearm"), Vec2::new(4.0, 0.0));
}

#[test]
fn an_open_path_clamps_and_a_closed_path_wraps_a_keyed_distance() {
    let mut open = document();
    push_path(&mut open, corner_path(), 1.0, 0.0);
    open.clips[0].path_tracks = vec![keyed_track(vec![linear(0.0, 100.0)], Vec::new())];
    open.validate().expect("clamping track validates");
    let clamped = sample_at(&open, 0.0);
    approx_point(world_origin(&clamped, "body"), Vec2::new(4.0, 3.0));

    let mut closed = document();
    push_path(&mut closed, square_path(), 1.0, 0.0);
    closed.clips[0].path_tracks = vec![keyed_track(vec![linear(0.0, 17.0)], Vec::new())];
    closed.validate().expect("wrapping track validates");
    let wrapped = sample_at(&closed, 0.0);
    approx_point(world_origin(&wrapped, "body"), Vec2::new(1.0, 0.0));

    let mut negative = document();
    push_path(&mut negative, square_path(), 1.0, 0.0);
    negative.clips[0].path_tracks = vec![keyed_track(vec![linear(0.0, -1.0)], Vec::new())];
    negative.validate().expect("negative track validates");
    let backwards = sample_at(&negative, 0.0);
    approx_point(world_origin(&backwards, "body"), Vec2::new(0.0, 1.0));
}

#[test]
fn a_looping_clip_wraps_the_keyed_track_time() {
    let mut doc = document();
    push_path(&mut doc, corner_path(), 1.0, 0.0);
    doc.clips[0].path_tracks = vec![keyed_track(
        vec![linear(0.0, 0.0), linear(1.0, 4.0)],
        Vec::new(),
    )];
    doc.validate().expect("looping track validates");

    let start = sample_at(&doc, 0.0);
    let wrapped_end = sample_at(&doc, 1.0);
    approx_point(world_origin(&wrapped_end, "body"), world_origin(&start, "body"));
    approx_point(world_origin(&wrapped_end, "body"), Vec2::ZERO);

    // Past the end the playback clock keeps wrapping, so 2.5 s is 0.5 s.
    let later = sample_at(&doc, 2.5);
    let half = sample_at(&doc, 0.5);
    approx_point(world_origin(&later, "body"), world_origin(&half, "body"));
    approx_point(world_origin(&later, "body"), Vec2::new(2.0, 0.0));
}

#[test]
fn a_clip_time_map_retimes_the_keyed_track() {
    let mut doc = document();
    push_path(&mut doc, corner_path(), 1.0, 0.0);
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
    doc.clips[0].path_tracks = vec![keyed_track(
        vec![linear(0.0, 0.0), linear(0.5, 2.0), linear(1.0, 4.0)],
        Vec::new(),
    )];
    doc.validate().expect("retimed track validates");

    // Playback 0.5 s reaches source 0.25 s, halfway to the source key at 0.5 s.
    let retimed = sample_at(&doc, 0.5);
    approx_point(world_origin(&retimed, "body"), Vec2::new(1.0, 0.0));
    // Playback 0.0 s still reads the first source key.
    let start = sample_at(&doc, 0.0);
    approx_point(world_origin(&start, "body"), Vec2::ZERO);
    // Playback 1.0 s reaches the last source key.
    let end = sample_at(&doc, 1.0);
    approx_point(world_origin(&end, "body"), Vec2::new(4.0, 0.0));
}

#[test]
fn keyed_spacing_never_overshoots_between_two_keys() {
    let mut doc = document();
    push_path(&mut doc, corner_path(), 1.0, 0.0);
    doc.clips[0].path_tracks = vec![keyed_track(
        Vec::new(),
        vec![
            key(
                0.0,
                1.0,
                Interpolation::CubicBezier {
                    control1: Vec2::new(0.5, 4.0),
                    control2: Vec2::new(0.5, 4.0),
                },
            ),
            linear(1.0, 4.0),
        ],
    )];
    doc.validate().expect("eased spacing validates");

    for step in 0..=10 {
        let time_s = step as f64 / 10.0;
        let sample = sample_at(&doc, time_s);
        let body = world_origin(&sample, "body");
        let arm = world_origin(&sample, "arm");
        let spacing = (arm.x - body.x).hypot(arm.y - body.y);
        assert!(
            spacing > 0.99 && spacing <= 4.0 + 1e-9,
            "eased spacing at {time_s} s stayed inside 1..=4, got {spacing}"
        );
    }
}

#[test]
fn a_weighted_path_uses_the_keyed_placement() {
    let mut doc = document();
    let weighted = avengine_animator_schema::WeightedPathSpec::new(
        avengine_animator_schema::WeightedPathPoint::free(Vec2::ZERO),
        vec![avengine_animator_schema::WeightedPathSegment::Line {
            to: avengine_animator_schema::WeightedPathPoint::free(Vec2::new(4.0, 0.0)),
        }],
        false,
    );
    doc.constraints.push(Constraint {
        id: ConstraintId::new("chain_on_path"),
        name: String::new(),
        enabled: true,
        blend: 1.0,
        kind: ConstraintKind::WeightedPath {
            chain: vec!["body".into(), "arm".into(), "forearm".into()],
            path: weighted,
            spacing: 1.0,
            start: 0.0,
            mode: Default::default(),
        },
    });
    doc.clips[0].path_tracks = vec![keyed_track(
        vec![linear(0.0, 0.0), linear(1.0, 1.0)],
        vec![linear(0.0, 1.0), linear(1.0, 0.5)],
    )];
    doc.validate().expect("keyed weighted path validates");

    let half = sample_at(&doc, 0.5);
    approx_point(world_origin(&half, "body"), Vec2::new(0.5, 0.0));
    approx_point(world_origin(&half, "arm"), Vec2::new(1.25, 0.0));
    approx_point(world_origin(&half, "forearm"), Vec2::new(2.0, 0.0));
}

#[test]
fn a_channel_without_keys_ignores_the_path_channel_selector() {
    // The selector maps to the authored channel, so a reader can report which
    // channel carries keys without re-implementing the mapping.
    let track = keyed_track(vec![linear(0.0, 1.0)], Vec::new());
    assert_eq!(PathKeyChannel::Start.keys(&track).len(), 1);
    assert_eq!(PathKeyChannel::Spacing.keys(&track).len(), 0);
    assert_eq!(PathKeyChannel::Start.as_str(), "start");
    assert_eq!(PathKeyChannel::Spacing.as_str(), "spacing");
}
