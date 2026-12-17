//! Runtime contract for per-clip playback-to-source time maps.
//!
//! A map is applied once after the clip's looping wrap or non-looping clamp, so
//! sampling reads source key times without rewriting them and playback events
//! still fire on the absolute playback clock. An absent or malformed map keeps
//! the legacy identity behavior.
use avengine_animator_runtime::{
    advance_events, map_playback_to_source, map_source_to_playback, sample_skeleton, start_events,
};
use avengine_animator_schema::{
    AnimDocument, ClipTimeMap, ClipTimePoint, EventKey, SCHEMA_VERSION_V5,
};

const FIXTURE_RON: &str = include_str!("../../schema/tests/fixtures/rig_v1.ron");

fn fixture() -> AnimDocument {
    let mut document = AnimDocument::from_ron(FIXTURE_RON).expect("fixture parses and validates");
    for constraint in &mut document.constraints {
        constraint.enabled = false;
    }
    document.validate().expect("disabled constraints validate");
    document
}

fn point(playback_s: f64, source_s: f64) -> ClipTimePoint {
    ClipTimePoint {
        playback_s,
        source_s,
    }
}

fn map(points: Vec<ClipTimePoint>) -> ClipTimeMap {
    ClipTimeMap { points }
}

/// Playback `0.2` samples source `0.4`, where the fixture keys an arm rotation.
fn to_source_04() -> ClipTimeMap {
    map(vec![point(0.0, 0.0), point(0.2, 0.4), point(1.0, 1.0)])
}

fn with_map(document: &mut AnimDocument, time_map: ClipTimeMap) {
    document.schema_version = SCHEMA_VERSION_V5;
    document.clips[0].time_map = Some(time_map);
    document.validate().expect("map validates");
}

fn sample(document: &AnimDocument, time_s: f64) -> Vec<avengine_animator_runtime::NodeSample> {
    sample_skeleton(document, Some(&"idle".into()), time_s).expect("known clip samples")
}

fn event(time_s: f64, id: &str) -> EventKey {
    EventKey {
        time_s,
        id: id.into(),
        payload: Default::default(),
    }
}

#[test]
fn the_map_interpolates_nonuniform_segments() {
    let map = map(vec![point(0.0, 0.0), point(0.25, 0.5), point(1.0, 1.0)]);
    assert_eq!(map_playback_to_source(&map, 1.0, 0.0), 0.0);
    assert_eq!(map_playback_to_source(&map, 1.0, 0.25), 0.5);
    assert_eq!(map_playback_to_source(&map, 1.0, 1.0), 1.0);
    let quarter = map_playback_to_source(&map, 1.0, 0.125);
    assert!((quarter - 0.25).abs() < 1e-12, "got {quarter}");
    let interior = map_playback_to_source(&map, 1.0, 0.625);
    assert!((interior - 0.75).abs() < 1e-12, "got {interior}");
    // Deterministic: the same input always produces the same bits.
    assert_eq!(
        interior.to_bits(),
        map_playback_to_source(&map, 1.0, 0.625).to_bits()
    );

    assert_eq!(map_source_to_playback(&map, 1.0, 0.0), 0.0);
    assert_eq!(map_source_to_playback(&map, 1.0, 0.5), 0.25);
    assert_eq!(map_source_to_playback(&map, 1.0, 1.0), 1.0);
    let inverse = map_source_to_playback(&map, 1.0, 0.75);
    assert!((inverse - 0.625).abs() < 1e-12, "got {inverse}");
}

#[test]
fn the_map_clamps_outside_its_endpoints_and_ignores_malformed_points() {
    let remap = map(vec![point(0.0, 0.0), point(0.25, 0.5), point(1.0, 1.0)]);
    assert_eq!(map_playback_to_source(&remap, 1.0, -2.0), 0.0);
    assert_eq!(map_playback_to_source(&remap, 1.0, 2.0), 1.0);
    assert_eq!(map_source_to_playback(&remap, 1.0, -2.0), 0.0);
    assert_eq!(map_source_to_playback(&remap, 1.0, 2.0), 1.0);

    let malformed = map(vec![point(0.0, 0.0), point(0.5, 0.75), point(1.0, 0.5)]);
    assert_eq!(map_playback_to_source(&malformed, 1.0, 0.4), 0.4);
    assert_eq!(map_source_to_playback(&malformed, 1.0, 0.4), 0.4);
    assert!(map_playback_to_source(&malformed, 1.0, f64::NAN).is_nan());
}

#[test]
fn sampling_reads_the_mapped_source_time() {
    let mut mapped = fixture();
    with_map(&mut mapped, to_source_04());
    let plain = fixture();

    assert_eq!(sample(&mapped, 0.2), sample(&plain, 0.4));
    // Looping wraps the playback clock first, then maps.
    assert_eq!(sample(&mapped, 2.0), sample(&mapped, 0.0));
    // A looping clip exposes playback 0.0 at its duration seam.
    assert_eq!(sample(&mapped, 1.0), sample(&mapped, 0.0));
    // Seeking is deterministic.
    assert_eq!(sample(&mapped, 0.2), sample(&mapped, 0.2));
}

#[test]
fn a_non_looping_map_clamps_playback_at_the_endpoints() {
    let mut document = fixture();
    document.clips[0].looping = false;
    with_map(&mut document, to_source_04());
    let mut plain = fixture();
    plain.clips[0].looping = false;

    assert_eq!(sample(&document, 0.2), sample(&plain, 0.4));
    assert_eq!(sample(&document, 0.0), sample(&plain, 0.0));
    assert_eq!(sample(&document, 1.0), sample(&plain, 1.0));
    assert_eq!(sample(&document, 5.0), sample(&plain, 1.0));
}

#[test]
fn events_fire_on_the_playback_clock() {
    let mut document = fixture();
    document.clips[0].events = vec![event(0.0, "zero"), event(0.4, "mapped")];
    with_map(&mut document, to_source_04());

    let start = start_events(&document, &"idle".into()).expect("start");
    assert_eq!(start.events.len(), 1);
    assert_eq!(start.events[0].id.as_str(), "zero");
    assert_eq!(start.events[0].occurrence_s, 0.0);

    let batch = advance_events(&document, &"idle".into(), 0.0, 0.3).expect("advance");
    assert_eq!(batch.events.len(), 1);
    assert_eq!(batch.events[0].id.as_str(), "mapped");
    assert_eq!(batch.events[0].occurrence_s, 0.2);
    assert_eq!(batch.events[0].clip_time_s, 0.4);

    let wrapped = advance_events(&document, &"idle".into(), 0.0, 1.3).expect("multi-wrap");
    let occurrences: Vec<f64> = wrapped.events.iter().map(|e| e.occurrence_s).collect();
    assert_eq!(occurrences, vec![0.2, 1.0, 1.2]);
}

#[test]
fn a_non_looping_event_is_never_shifted_past_the_clip() {
    let mut document = fixture();
    document.clips[0].looping = false;
    document.clips[0].events = vec![event(0.4, "mapped"), event(1.0, "end")];
    with_map(&mut document, to_source_04());

    let batch = advance_events(&document, &"idle".into(), 0.0, 1.0).expect("advance");
    let ids: Vec<&str> = batch.events.iter().map(|e| e.id.as_str()).collect();
    assert_eq!(ids, vec!["mapped", "end"]);
    let occurrences: Vec<f64> = batch.events.iter().map(|e| e.occurrence_s).collect();
    assert_eq!(occurrences, vec![0.2, 1.0]);
}

#[test]
fn a_saved_and_reopened_map_samples_and_plays_identically() {
    let mut document = fixture();
    document.clips[0].events = vec![event(0.4, "mapped")];
    with_map(&mut document, to_source_04());

    for reopened in [
        AnimDocument::from_json(&document.to_json().expect("JSON")).expect("JSON reopen"),
        AnimDocument::from_ron(&document.to_ron().expect("RON")).expect("RON reopen"),
    ] {
        assert_eq!(reopened, document);
        assert_eq!(sample(&reopened, 0.2), sample(&document, 0.2));
        let batch = advance_events(&reopened, &"idle".into(), 0.0, 0.3).expect("advance");
        assert_eq!(batch.events.len(), 1);
        assert_eq!(batch.events[0].occurrence_s, 0.2);
    }
}

#[test]
fn an_invalid_map_keeps_the_legacy_behavior() {
    let mut document = fixture();
    let malformed = map(vec![point(0.0, 0.0), point(0.5, 0.75), point(1.0, 0.5)]);
    document.schema_version = SCHEMA_VERSION_V5;
    document.clips[0].time_map = Some(malformed);
    // Deliberately not validated: sampling and playback must stay total.
    document.clips[0].events = vec![event(0.5, "legacy")];

    let plain = fixture();
    assert_eq!(sample(&document, 0.5), sample(&plain, 0.5));
    let batch = advance_events(&document, &"idle".into(), 0.0, 0.6).expect("advance");
    assert_eq!(batch.events.len(), 1);
    assert_eq!(batch.events[0].occurrence_s, 0.5);
}

/// A nonuniform playback-to-source map is applied on every call, so a
/// sequential playback and a direct seek at the same `f64` agree bit for
/// bit, including the loop seam and a nonmonotone repeat.
#[test]
fn mapped_playback_matches_direct_seeks_at_identical_times() {
    let mut document = fixture();
    with_map(&mut document, to_source_04());
    let before = document.clone();

    let playback: Vec<_> = (0..=120)
        .map(|frame| sample(&document, frame as f64 * 0.01))
        .collect();
    // The map changes the sampled pose, so the comparison is not degenerate.
    assert_ne!(playback[20], sample(&fixture(), 0.2));

    let script = [0usize, 20, 20, 60, 1, 119, 59, 120, 2, 45, 45, 90, 0, 30];
    for &frame in &script {
        assert_eq!(
            sample(&document, frame as f64 * 0.01),
            playback[frame],
            "direct seek differs from sequential playback at frame {frame}"
        );
    }
    for frame in (0..=120).rev() {
        assert_eq!(
            sample(&document, frame as f64 * 0.01),
            playback[frame],
            "reverse frame {frame}"
        );
    }

    assert_eq!(sample(&document, 1.0), sample(&document, 0.0));
    assert_eq!(document, before);
}
