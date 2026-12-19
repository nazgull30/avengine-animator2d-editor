//! Runtime tests for animated slot range masks sampled through layered mixes.
use avengine_animator_runtime::{
    CrossfadeRequest, DiscreteTrackPolicy, MixLayer, MixLayerMode, MixRequest, Sample, SampleRequest,
    crossfade, mix, sample,
};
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

/// One animated document with the `reveal` clip keyed on the fixture mask.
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

fn sample_at(doc: &AnimDocument, clip_id: &str, time_s: f64) -> Sample {
    sample(
        doc,
        &SampleRequest {
            clip: Some(clip_id.into()),
            pose: None,
            skin: "default".into(),
            time_s,
        },
    )
    .expect("animated document samples")
}

fn mix_request(layers: Vec<MixLayer>) -> MixRequest {
    MixRequest {
        pose: None,
        skin: "default".into(),
        layers,
        discrete_policy: DiscreteTrackPolicy::TopmostActiveLayer,
    }
}

fn layer(clip_id: &str, time_s: f64, weight: f64) -> MixLayer {
    MixLayer {
        clip: clip_id.into(),
        time_s,
        weight,
        mode: MixLayerMode::Override,
        enabled: true,
        mask: None,
    }
}

fn approx(point: Vec2, expected: Vec2) {
    const EPSILON: f64 = 1e-9;
    assert!(
        (point.x - expected.x).abs() <= EPSILON && (point.y - expected.y).abs() <= EPSILON,
        "expected {expected:?} but got {point:?}"
    );
}

#[test]
fn single_full_weight_layer_matches_ordinary_sampling() {
    let doc = animated_document(vec![
        key(0.0, true, vec![Vec2::ZERO; 4]),
        key(1.0, false, vec![Vec2::new(1.0, 1.0); 4]),
    ]);

    for time_s in [0.0, 0.25, 0.5, 0.999, 1.0, 1.5] {
        let sampled = sample_at(&doc, "reveal", time_s);
        let mixed = mix(&doc, &mix_request(vec![layer("reveal", time_s, 1.0)]))
            .expect("single layer mixes");
        assert_eq!(mixed.slot_clips, sampled.slot_clips, "at {time_s}");
        assert_eq!(mixed.drawables, sampled.drawables, "at {time_s}");
    }
}

#[test]
fn stepped_activation_survives_a_mix_and_never_leaks() {
    let doc = animated_document(vec![
        key(0.0, true, Vec::new()),
        key(1.0, false, Vec::new()),
    ]);

    let active = mix(&doc, &mix_request(vec![layer("reveal", 0.5, 1.0)])).expect("active mix");
    assert_eq!(active.slot_clips.len(), 1);
    let clipped: Vec<&str> = active
        .drawables
        .iter()
        .filter(|drawable| drawable.clip_mask.is_some())
        .map(|drawable| drawable.slot.as_str())
        .collect();
    assert_eq!(clipped, vec!["torso_slot", "arm_slot"]);

    let inactive = mix(&doc, &mix_request(vec![layer("reveal", 1.5, 1.0)])).expect("inactive mix");
    assert!(inactive.slot_clips.is_empty());
    assert!(inactive
        .drawables
        .iter()
        .all(|drawable| drawable.clip_mask.is_none()));

    // Sampling a different layer time is a pure function of the request, so it
    // never inherits the mask activation of an earlier evaluation.
    let active_again =
        mix(&doc, &mix_request(vec![layer("reveal", 0.5, 1.0)])).expect("repeated active mix");
    assert_eq!(active, active_again);
    assert_eq!(
        inactive.slot_clips,
        sample_at(&doc, "reveal", 1.5).slot_clips
    );
}

#[test]
fn each_layer_offsets_its_own_mask_outline() {
    let mut doc = animated_document(vec![
        key(0.0, true, vec![Vec2::ZERO; 4]),
        key(1.0, true, vec![Vec2::new(1.0, 1.0); 4]),
    ]);
    doc.clips.push(clip("late", 2.0));
    doc.slot_range_masks[0].clip_tracks.push(MaskClipTrack {
        clip: "late".into(),
        keys: vec![
            key(0.0, true, vec![Vec2::ZERO; 4]),
            key(1.0, true, vec![Vec2::new(2.0, 2.0); 4]),
        ],
    });
    doc.validate().expect("two-track document validates");

    // Topmost wins: the `late` layer samples its own clip time, so its offsets
    // interpolate to half its endpoint shift instead of the lower layer's.
    let topmost = mix(
        &doc,
        &mix_request(vec![layer("reveal", 0.5, 1.0), layer("late", 0.5, 1.0)]),
    )
    .expect("topmost mix");
    approx(topmost.slot_clips[0].polygon[0], Vec2::new(3.0, 1.0));

    let mut bottommost = mix_request(vec![layer("reveal", 0.5, 1.0), layer("late", 0.5, 1.0)]);
    bottommost.discrete_policy = DiscreteTrackPolicy::BottommostActiveLayer;
    let bottommost = mix(&doc, &bottommost).expect("bottommost mix");
    approx(bottommost.slot_clips[0].polygon[0], Vec2::new(2.5, 0.5));

    // A weight-zero layer is inert, so the lower layer keeps the mask.
    let faded = mix(
        &doc,
        &mix_request(vec![layer("reveal", 0.5, 1.0), layer("late", 0.5, 0.0)]),
    )
    .expect("faded mix");
    approx(faded.slot_clips[0].polygon[0], Vec2::new(2.5, 0.5));
}

#[test]
fn crossfade_endpoints_select_one_clip_and_the_midpoint_is_deterministic() {
    let mut doc = animated_document(vec![
        key(0.0, true, vec![Vec2::ZERO; 4]),
        key(1.0, true, vec![Vec2::new(1.0, 1.0); 4]),
    ]);
    doc.clips.push(clip("late", 2.0));
    doc.slot_range_masks[0].clip_tracks.push(MaskClipTrack {
        clip: "late".into(),
        keys: vec![
            key(0.0, true, vec![Vec2::ZERO; 4]),
            key(1.0, true, vec![Vec2::new(2.0, 2.0); 4]),
        ],
    });
    doc.validate().expect("two-track document validates");

    let request = |blend: f64| CrossfadeRequest {
        from_clip: "reveal".into(),
        from_time_s: 0.5,
        to_clip: "late".into(),
        to_time_s: 0.5,
        blend,
        mask: None,
        pose: None,
        skin: "default".into(),
        discrete_policy: DiscreteTrackPolicy::TopmostActiveLayer,
    };

    let from = crossfade(&doc, &request(0.0)).expect("from endpoint");
    assert_eq!(from.slot_clips, sample_at(&doc, "reveal", 0.5).slot_clips);

    let to = crossfade(&doc, &request(1.0)).expect("to endpoint");
    assert_eq!(to.slot_clips, sample_at(&doc, "late", 0.5).slot_clips);

    let mid = crossfade(&doc, &request(0.5)).expect("midpoint");
    approx(mid.slot_clips[0].polygon[0], Vec2::new(3.0, 1.0));
    assert_eq!(
        mid.slot_clips,
        crossfade(&doc, &request(0.5)).unwrap().slot_clips
    );
}

#[test]
fn a_clip_without_mask_keys_keeps_the_static_mask() {
    let mut doc = animated_document(vec![key(0.0, false, Vec::new())]);
    doc.clips.push(clip("static", 2.0));
    doc.validate()
        .expect("document with a static clip validates");

    let static_mix =
        mix(&doc, &mix_request(vec![layer("static", 0.0, 1.0)])).expect("static clip mixes");
    assert_eq!(
        static_mix.slot_clips,
        sample_at(&doc, "static", 0.0).slot_clips
    );
    assert_eq!(static_mix.slot_clips.len(), 1);
    approx(static_mix.slot_clips[0].polygon[0], Vec2::new(2.0, 0.0));
}

#[test]
fn a_mix_without_an_active_layer_does_not_run_a_clip_driven_mask() {
    let doc = animated_document(vec![key(0.0, true, Vec::new())]);
    let silent = mix(&doc, &mix_request(Vec::new())).expect("empty mix");
    assert!(silent.slot_clips.is_empty());

    // A weight-zero or disabled layer is inert, so it drives no mask either.
    let mut zero = layer("reveal", 0.0, 1.0);
    zero.weight = 0.0;
    assert!(mix(&doc, &mix_request(vec![zero])).expect("zero mix").slot_clips.is_empty());
    let mut disabled = layer("reveal", 0.0, 1.0);
    disabled.enabled = false;
    assert!(
        mix(&doc, &mix_request(vec![disabled]))
            .expect("disabled mix")
            .slot_clips
            .is_empty()
    );

    // Sampling the clip itself still applies the mask.
    assert_eq!(sample_at(&doc, "reveal", 0.0).slot_clips.len(), 1);

    // A mask without clip tracks is static and still applies to an empty mix.
    let static_mix = mix(&fixture_v4(), &mix_request(Vec::new())).expect("static empty mix");
    assert_eq!(static_mix.slot_clips.len(), 1);
}
