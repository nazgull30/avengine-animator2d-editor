//! Retargeting must carry a clip's playback-to-source time map into the
//! target clip instead of silently dropping it. An unchanged duration keeps the
//! authored points; a speed change scales both axes with the duration; a
//! conversion that no longer forms a valid map is rejected explicitly.

use std::collections::BTreeMap;

use avengine_animator_runtime::{
    advance_events, map_source_to_playback, required_schema_version, retarget_clip, sample,
    RetargetError, RetargetRequest, SampleRequest,
};
use avengine_animator_schema::{
    AnimDocument, AttachmentId, ClipId, ClipTimeMap, ClipTimePoint, NodeId, SlotId, Vec2,
    SCHEMA_VERSION_V4, SCHEMA_VERSION_V5,
};

const FIXTURE_RON: &str = include_str!("../../schema/tests/fixtures/rig_v1.ron");

fn fixture() -> AnimDocument {
    let mut doc = AnimDocument::from_ron(FIXTURE_RON).expect("fixture parses and validates");
    for constraint in &mut doc.constraints {
        constraint.enabled = false;
    }
    doc.validate().expect("disabled constraints validate");
    doc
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

/// Playback `0.25` samples authored source `0.4`; playback `1.0` stays `1.0`.
fn authored_map() -> ClipTimeMap {
    map(vec![point(0.0, 0.0), point(0.25, 0.4), point(1.0, 1.0)])
}

fn with_map(document: &mut AnimDocument, time_map: ClipTimeMap) {
    document.schema_version = SCHEMA_VERSION_V5;
    let clip = document
        .clips
        .iter_mut()
        .find(|clip| clip.id.as_str() == "idle")
        .expect("idle clip");
    clip.time_map = Some(time_map);
    document.validate().expect("time map validates");
}

fn base_request() -> RetargetRequest {
    let node_map: BTreeMap<NodeId, NodeId> = ["root", "body", "arm", "ik_target"]
        .into_iter()
        .map(|id| (NodeId::from(id), NodeId::from(id)))
        .collect();
    let slot_map: BTreeMap<SlotId, SlotId> = [("arm_slot", "arm_slot")]
        .into_iter()
        .map(|(a, b)| (SlotId::from(a), SlotId::from(b)))
        .collect();
    let attachment_map: BTreeMap<AttachmentId, AttachmentId> =
        [("arm_rect", "arm_rect"), ("hand_circle", "hand_circle")]
            .into_iter()
            .map(|(a, b)| (AttachmentId::from(a), AttachmentId::from(b)))
            .collect();
    RetargetRequest {
        source_clip: ClipId::from("idle"),
        target_clip: ClipId::from("idle_copy"),
        node_map,
        translation_scale: Vec2::new(1.0, 1.0),
        slot_map,
        attachment_map,
        mask_map: BTreeMap::new(),
        speed: 1.0,
        amplitude: 1.0,
        mirror: false,
        included_nodes: None,
        target_stack: None,
    }
}

fn insert(document: &mut AnimDocument, clip: avengine_animator_schema::Clip) {
    document.schema_version = document.schema_version.max(SCHEMA_VERSION_V5);
    document.clips.push(clip);
    document.validate().expect("inserted clip validates");
}

fn sample_at(
    document: &AnimDocument,
    clip: &str,
    time_s: f64,
) -> Vec<avengine_animator_runtime::NodeSample> {
    sample(
        document,
        &SampleRequest {
            clip: Some(clip.into()),
            pose: None,
            skin: "default".into(),
            time_s,
        },
    )
    .unwrap()
    .nodes
}

fn occurrences(document: &AnimDocument, clip: &str, from_s: f64, to_s: f64) -> Vec<(String, f64)> {
    advance_events(document, &clip.into(), from_s, to_s)
        .expect("events advance")
        .events
        .iter()
        .map(|event| (event.id.to_string(), event.occurrence_s))
        .collect()
}

#[test]
fn unchanged_duration_preserves_the_time_map_playback_and_event_timing() {
    let mut source = fixture();
    with_map(&mut source, authored_map());
    let mut target = fixture();
    let map_before = source.clips[0].time_map.clone();

    let clip = retarget_clip(&source, &target, &base_request()).expect("retarget succeeds");
    assert_eq!(clip.time_map, map_before);
    // A time map is schema v5 content, reported even for a legacy target.
    assert_eq!(required_schema_version(&target, &clip), SCHEMA_VERSION_V5);
    assert_eq!(
        target.schema_version, 1,
        "retarget never mutates the target"
    );
    let map = clip.time_map.clone().expect("map preserved");

    insert(&mut target, clip);
    // Mapped playback samples the authored source key: playback 0.25 reads the
    // plain source at 0.4.
    assert_eq!(
        sample_at(&target, "idle_copy", 0.25),
        sample_at(&fixture(), "idle", 0.4)
    );
    // Events stay on the playback clock, so their authored source time is
    // inverted through the preserved map.
    let events = occurrences(&target, "idle_copy", 0.0, 0.7);
    assert_eq!(events.len(), 2);
    assert_eq!(events[0].0, "footstep");
    assert!((events[0].1 - map_source_to_playback(&map, 1.0, 0.25)).abs() < 1e-12);
    assert_eq!(events[1].0, "release");
    assert!((events[1].1 - map_source_to_playback(&map, 1.0, 0.75)).abs() < 1e-12);

    // A save and reopen keeps both the map and the mapped behavior.
    for reopened in [
        AnimDocument::from_json(&target.to_json().expect("JSON")).expect("JSON reopen"),
        AnimDocument::from_ron(&target.to_ron().expect("RON")).expect("RON reopen"),
    ] {
        assert_eq!(reopened, target);
        assert_eq!(
            sample_at(&reopened, "idle_copy", 0.25),
            sample_at(&target, "idle_copy", 0.25)
        );
        assert_eq!(
            occurrences(&reopened, "idle_copy", 0.0, 0.7),
            occurrences(&target, "idle_copy", 0.0, 0.7)
        );
    }
}

#[test]
fn speed_scales_the_time_map_on_both_axes_with_the_duration() {
    let mut source = fixture();
    with_map(&mut source, authored_map());
    let mut target = fixture();

    let mut request = base_request();
    request.speed = 2.0;
    let clip = retarget_clip(&source, &target, &request).expect("retarget succeeds");
    let map = clip.time_map.clone().expect("map preserved");
    assert!((clip.duration_s - 0.5).abs() < 1e-12);
    assert_eq!(
        map.points,
        vec![point(0.0, 0.0), point(0.125, 0.2), point(0.5, 0.5)]
    );

    insert(&mut target, clip);
    // The scaled clip at playback 0.25 samples the same authored source time
    // as a plain clip at playback 0.5.
    assert_eq!(
        sample_at(&target, "idle_copy", 0.25),
        sample_at(&fixture(), "idle", 0.6)
    );

    // Both the event key and its map are halved, so the occurrence is halved.
    let source_events = occurrences(&source, "idle", 0.0, 0.7);
    let events = occurrences(&target, "idle_copy", 0.0, 0.4);
    assert_eq!(events.len(), source_events.len());
    for (scaled, original) in events.iter().zip(&source_events) {
        assert_eq!(scaled.0, original.0);
        assert!((scaled.1 - original.1 / 2.0).abs() < 1e-12);
    }
}

#[test]
fn a_time_map_that_cannot_be_scaled_is_rejected_explicitly() {
    let mut source = fixture();
    // A finite duration whose speed-scaled counterpart overflows to infinity
    // cannot be represented as a valid map.
    source.clips[0].duration_s = 1e308;
    source.clips[0].time_map = Some(map(vec![point(0.0, 0.0), point(1e308, 1e308)]));
    source.schema_version = SCHEMA_VERSION_V5;
    source.validate().expect("huge duration validates");
    let target = fixture();

    let mut request = base_request();
    request.speed = 0.1;
    match retarget_clip(&source, &target, &request) {
        Err(RetargetError::UnsupportedTimeMap { .. }) => {}
        other => panic!("expected UnsupportedTimeMap, got {other:?}"),
    }
}

#[test]
fn a_clip_without_a_time_map_keeps_the_legacy_target_version() {
    let source = fixture();
    let mut target = fixture();
    target.schema_version = SCHEMA_VERSION_V4;
    let clip = retarget_clip(&source, &target, &base_request()).expect("retarget succeeds");
    assert_eq!(clip.time_map, None);
    assert_eq!(required_schema_version(&target, &clip), SCHEMA_VERSION_V4);
}
