//! Per-clip playback-to-source time maps: encoding and validation contract.
//!
//! The map is version-gated and omitted while absent, so legacy documents keep
//! their exact bytes. Validation owns the finite, ordered, full-range rule; the
//! runtime tests cover how the map changes sampling and playback.
use avengine_animator_schema::{
    AnimDocument, ClipTimeMap, ClipTimePoint, ValidationError, MAX_CLIP_TIME_MAP_POINTS,
    SCHEMA_VERSION_V4, SCHEMA_VERSION_V5,
};

const FIXTURE_JSON: &str = include_str!("fixtures/rig_v1.json");

fn fixture() -> AnimDocument {
    AnimDocument::from_json(FIXTURE_JSON).expect("fixture should parse and validate")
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

/// A nonuniform but well-formed map over the fixture's one-second idle clip.
fn nonuniform() -> ClipTimeMap {
    map(vec![point(0.0, 0.0), point(0.25, 0.5), point(1.0, 1.0)])
}

fn with_map(document: &mut AnimDocument, map: ClipTimeMap) {
    document.schema_version = SCHEMA_VERSION_V5;
    document.clips[0].time_map = Some(map);
}

#[test]
fn documents_without_maps_keep_their_encodings() {
    let document = fixture();
    assert!(document.clips[0].time_map.is_none());
    let json = document.to_json().expect("fixture serializes to JSON");
    let ron = document.to_ron().expect("fixture serializes to RON");
    assert!(!json.contains("time_map"));
    assert!(!ron.contains("time_map"));
    assert_eq!(
        AnimDocument::from_json(&json).expect("JSON round trip"),
        document
    );
    assert_eq!(
        AnimDocument::from_ron(&ron).expect("RON round trip"),
        document
    );
}

#[test]
fn a_map_round_trips_in_both_encodings() {
    let mut document = fixture();
    with_map(&mut document, nonuniform());
    document.validate().expect("v5 map should validate");

    let json = document.to_json().expect("JSON serializes");
    let ron = document.to_ron().expect("RON serializes");
    assert!(json.contains("time_map"));
    assert!(ron.contains("time_map"));
    assert_eq!(
        AnimDocument::from_json(&json).expect("JSON round trip"),
        document
    );
    assert_eq!(
        AnimDocument::from_ron(&ron).expect("RON round trip"),
        document
    );
}

#[test]
fn an_older_document_may_not_carry_a_map() {
    let mut document = fixture();
    with_map(&mut document, nonuniform());
    document.schema_version = SCHEMA_VERSION_V4;
    assert!(matches!(
        document.validate(),
        Err(ValidationError::VersionRestricted {
            minimum_version: SCHEMA_VERSION_V5,
            ..
        })
    ));
}

#[test]
fn a_map_needs_two_finite_strictly_ordered_full_range_points() {
    let cases = [
        map(vec![]),
        map(vec![point(0.0, 0.0)]),
        map(vec![point(0.0, 0.0), point(1.0, 1.0), point(1.0, 2.0)]),
        map(vec![point(0.0, 0.0), point(0.5, 1.0), point(1.0, 2.0)]),
        map(vec![point(0.0, 0.0), point(0.5, 0.75), point(1.0, 0.5)]),
        map(vec![point(0.1, 0.0), point(1.0, 1.0)]),
        map(vec![point(0.0, 0.0), point(1.0, 0.9)]),
        map(vec![point(0.0, 0.2), point(1.0, 1.0)]),
        map(vec![point(f64::NAN, 0.0), point(1.0, 1.0)]),
    ];
    for candidate in cases {
        let mut document = fixture();
        with_map(&mut document, candidate.clone());
        assert!(
            matches!(
                document.validate(),
                Err(ValidationError::InvalidValue { .. })
            ),
            "{candidate:?} should be rejected"
        );
    }
}

#[test]
fn a_map_is_bounded_in_length() {
    let count = MAX_CLIP_TIME_MAP_POINTS + 1;
    let points = (0..count)
        .map(|index| {
            let fraction = index as f64 / (count - 1) as f64;
            point(fraction, fraction)
        })
        .collect();
    let mut document = fixture();
    with_map(&mut document, map(points));
    assert!(matches!(
        document.validate(),
        Err(ValidationError::InvalidValue { .. })
    ));

    let longest = MAX_CLIP_TIME_MAP_POINTS;
    let points = (0..longest)
        .map(|index| {
            let fraction = index as f64 / (longest - 1) as f64;
            point(fraction, fraction)
        })
        .collect();
    let mut document = fixture();
    with_map(&mut document, map(points));
    document.validate().expect("the longest map is valid");
}
