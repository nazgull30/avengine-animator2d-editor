//! Runtime tests for schema v9 animated slot range masks.
use avengine_animator_runtime::{Sample, SampleRequest, sample};
use avengine_animator_schema::{
    AnimDocument, Clip, MaskClipKey, MaskClipTrack, SCHEMA_VERSION_V9, Vec2,
};

const FIXTURE_V4_RON: &str = include_str!("../../schema/tests/fixtures/slot_range_masks_v4.ron");

fn fixture_v4() -> AnimDocument {
    AnimDocument::from_ron(FIXTURE_V4_RON).expect("v4 slot range fixture parses")
}

fn clip(id: &str, duration_s: f64) -> Clip {
    Clip {
        id: id.into(),
        name: String::new(),
        duration_s,
        looping: true,
        mask: None,
        transform_tracks: Vec::new(),
        attachment_tracks: Vec::new(),
        draw_order_tracks: Vec::new(),
        influence_tracks: Vec::new(),
        mesh_deform_tracks: Vec::new(),
        color_tracks: Vec::new(),
        path_tracks: Vec::new(),
        events: Vec::new(),
        time_map: None,
    }
}

fn key(time_s: f64, active: bool, offsets: Vec<Vec2>) -> MaskClipKey {
    MaskClipKey {
        time_s,
        active,
        offsets,
    }
}

fn animated_document(keys: Vec<MaskClipKey>) -> AnimDocument {
    let mut doc = fixture_v4();
    doc.schema_version = SCHEMA_VERSION_V9;
    doc.clips.push(clip("reveal", 2.0));
    doc.slot_range_masks[0].clip_tracks.push(MaskClipTrack {
        clip: "reveal".into(),
        keys,
    });
    doc.validate().expect("animated fixture validates");
    doc
}

fn sample_at(doc: &AnimDocument, clip: &str, time_s: f64) -> Sample {
    sample(
        doc,
        &SampleRequest {
            clip: Some(clip.into()),
            pose: None,
            skin: "default".into(),
            time_s,
        },
    )
    .expect("animated document samples")
}

fn drawable<'a>(sample: &'a Sample, slot: &str) -> &'a avengine_animator_runtime::Drawable {
    sample
        .drawables
        .iter()
        .find(|drawable| drawable.slot.as_str() == slot)
        .expect("drawable present")
}

fn approx(point: Vec2, expected: Vec2) {
    const EPSILON: f64 = 1e-9;
    assert!(
        (point.x - expected.x).abs() <= EPSILON && (point.y - expected.y).abs() <= EPSILON,
        "expected {expected:?} but got {point:?}"
    );
}

#[test]
fn activation_is_stepped_and_inactive_masks_stop_clipping() {
    let doc = animated_document(vec![key(0.0, true, Vec::new()), key(1.0, false, Vec::new())]);

    for active_time in [0.0, 0.999] {
        let sampled = sample_at(&doc, "reveal", active_time);
        assert_eq!(sampled.slot_clips.len(), 1, "at {active_time}");
        assert_eq!(
            drawable(&sampled, "torso_slot")
                .clip_mask
                .as_ref()
                .map(|id| id.as_str()),
            Some("clip_body")
        );
    }

    for inactive_time in [1.0, 1.5] {
        let sampled = sample_at(&doc, "reveal", inactive_time);
        assert!(sampled.slot_clips.is_empty(), "at {inactive_time}");
        assert!(sampled.slots.iter().all(|slot| slot.visible));
        assert!(
            sampled
                .drawables
                .iter()
                .all(|drawable| drawable.clip_mask.is_none()),
            "at {inactive_time}"
        );
    }

    // A looping clip wraps the sample time, so the first key holds again.
    assert_eq!(sample_at(&doc, "reveal", 2.0), sample_at(&doc, "reveal", 0.0));
}

#[test]
fn vertex_offsets_interpolate_between_keys() {
    let shifted = vec![Vec2::new(1.0, 1.0); 4];
    let doc = animated_document(vec![
        key(0.0, true, vec![Vec2::ZERO; 4]),
        key(1.0, true, shifted),
    ]);

    let sampled = sample_at(&doc, "reveal", 0.5);
    let polygon = &sampled.slot_clips[0].polygon;
    approx(polygon[0], Vec2::new(2.5, 0.5));
    approx(polygon[1], Vec2::new(4.5, 0.5));
    approx(polygon[2], Vec2::new(4.5, 2.5));
    approx(polygon[3], Vec2::new(2.5, 2.5));

    // Before the first key and after the last key the endpoint value holds.
    let before = sample_at(&doc, "reveal", 0.0);
    approx(before.slot_clips[0].polygon[0], Vec2::new(2.0, 0.0));
    let after = sample_at(&doc, "reveal", 1.75);
    approx(after.slot_clips[0].polygon[0], Vec2::new(3.0, 1.0));
}

#[test]
fn seeking_and_clip_changes_do_not_leak_mask_state() {
    let doc = animated_document(vec![key(0.0, true, Vec::new()), key(1.0, false, Vec::new())]);
    let mut with_static = doc.clone();
    with_static.clips.push(clip("static", 2.0));
    with_static
        .validate()
        .expect("document with a static clip validates");

    let inactive = sample_at(&doc, "reveal", 1.5);
    let active = sample_at(&doc, "reveal", 0.25);
    let inactive_again = sample_at(&doc, "reveal", 1.5);
    assert_eq!(inactive, inactive_again);
    assert_eq!(active, sample_at(&doc, "reveal", 0.25));
    assert!(inactive.slot_clips.is_empty());
    assert_eq!(active.slot_clips.len(), 1);

    // A clip without mask keys keeps the static mask and its range.
    let static_clip = sample_at(&with_static, "static", 1.5);
    assert_eq!(static_clip.slot_clips.len(), 1);
    assert_eq!(static_clip.slot_clips[0].polygon.len(), 4);
}

#[test]
fn degenerate_animated_outlines_fall_back_to_the_static_polygon() {
    let collapsed = vec![Vec2::new(0.0, 0.0); 4];
    let doc = animated_document(vec![
        key(0.0, true, vec![Vec2::ZERO; 4]),
        key(1.0, true, collapsed),
    ]);

    let sampled = sample_at(&doc, "reveal", 1.0);
    let polygon = &sampled.slot_clips[0].polygon;
    approx(polygon[0], Vec2::new(2.0, 0.0));
    approx(polygon[1], Vec2::new(4.0, 0.0));
    approx(polygon[2], Vec2::new(4.0, 2.0));
    approx(polygon[3], Vec2::new(2.0, 2.0));
}

#[test]
fn static_masks_sample_exactly_as_before() {
    let legacy = fixture_v4();
    let baseline = sample(
        &legacy,
        &SampleRequest {
            clip: None,
            pose: None,
            skin: "default".into(),
            time_s: 0.0,
        },
    )
    .expect("v4 fixture samples");
    assert_eq!(baseline.slot_clips.len(), 1);

    // A v9 document that keys another clip leaves this clip's static mask
    // unchanged.
    let mut doc = animated_document(vec![key(0.0, false, Vec::new())]);
    doc.clips.push(clip("other", 2.0));
    doc.validate().expect("document with a static clip validates");
    let sampled = sample_at(&doc, "other", 0.0);
    assert_eq!(sampled.slot_clips, baseline.slot_clips);
}

#[test]
fn rest_pose_does_not_run_a_clip_driven_mask() {
    let doc = animated_document(vec![key(0.0, true, Vec::new())]);
    let rest = sample(
        &doc,
        &SampleRequest {
            clip: None,
            pose: None,
            skin: "default".into(),
            time_s: 0.0,
        },
    )
    .expect("rest pose samples");
    assert!(rest.slot_clips.is_empty(), "no clip drives the aperture");
    assert!(
        rest.drawables
            .iter()
            .all(|drawable| drawable.clip_mask.is_none()),
        "the bind pose draws unclipped"
    );

    // The static mask in the fixture has no clip tracks, so it still applies
    // to the same rest pose.
    let legacy = sample(
        &fixture_v4(),
        &SampleRequest {
            clip: None,
            pose: None,
            skin: "default".into(),
            time_s: 0.0,
        },
    )
    .expect("v4 fixture samples");
    assert_eq!(legacy.slot_clips.len(), 1);
}
