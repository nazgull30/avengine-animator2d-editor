//! Native sampling of the optional two-color dark tint.
//!
//! The runtime resolves the dark end per slot and drawable without any
//! renderer, so these tests pin its defaults, seek interpolation, mask gating
//! and crossfade behavior while the light tint keeps its previous values.

use avengine_animator_runtime::{
    CrossfadeRequest, DiscreteTrackPolicy, Sample, SampleRequest, crossfade, sample,
};
use avengine_animator_schema::{
    AnimDocument, Interpolation, SCHEMA_VERSION_V7, SlotColor, SlotColorKey, SlotColorTrack,
    SlotTintLayer,
};

const FIXTURE_RON: &str = include_str!("../../schema/tests/fixtures/rig_v1.ron");

fn fixture() -> AnimDocument {
    let mut document = AnimDocument::from_ron(FIXTURE_RON).expect("fixture parses");
    document.schema_version = SCHEMA_VERSION_V7;
    for constraint in &mut document.constraints {
        constraint.enabled = false;
    }
    document.validate().expect("fixture validates");
    document
}

fn key(time_s: f64, color: SlotColor, interpolation: Interpolation) -> SlotColorKey {
    SlotColorKey {
        time_s,
        color,
        interpolation,
    }
}

fn linear(time_s: f64, color: SlotColor) -> SlotColorKey {
    key(time_s, color, Interpolation::Linear)
}

fn track(slot: &str, layer: SlotTintLayer, keys: Vec<SlotColorKey>) -> SlotColorTrack {
    SlotColorTrack {
        slot: slot.into(),
        layer,
        keys,
    }
}

fn sample_at(document: &AnimDocument, time_s: f64) -> Sample {
    sample(
        document,
        &SampleRequest {
            clip: Some("idle".into()),
            pose: None,
            skin: "default".into(),
            time_s,
        },
    )
    .expect("sample")
}

fn slot_dark(sample: &Sample, id: &str) -> Option<SlotColor> {
    sample
        .slots
        .iter()
        .find(|slot| slot.id.as_str() == id)
        .expect("slot present")
        .dark_tint
}

fn drawable_dark(sample: &Sample, id: &str) -> Option<SlotColor> {
    sample
        .drawables
        .iter()
        .find(|drawable| drawable.slot.as_str() == id)
        .expect("drawable present")
        .dark_tint
}

fn assert_color(actual: SlotColor, expected: SlotColor) {
    for (a, e) in [
        (actual.r, expected.r),
        (actual.g, expected.g),
        (actual.b, expected.b),
        (actual.a, expected.a),
    ] {
        assert!((a - e).abs() < 1e-9, "expected {expected:?}, got {actual:?}");
    }
}

#[test]
fn slots_without_a_dark_end_keep_their_legacy_samples() {
    let document = fixture();
    for time_s in [0.0, 0.25, 0.5, 1.0] {
        let sample = sample_at(&document, time_s);
        for slot in &sample.slots {
            assert!(slot.dark_tint.is_none(), "{:?} has no dark end", slot.id);
        }
        for drawable in &sample.drawables {
            assert!(drawable.dark_tint.is_none());
        }
        assert!(
            !serde_json::to_string(&sample)
                .expect("sample serializes")
                .contains("dark_tint"),
            "absent dark end stays out of the sample JSON"
        );
    }
}

#[test]
fn a_static_dark_end_reaches_every_sample_and_drawable() {
    let mut document = fixture();
    let dark = SlotColor::new(0.05, 0.1, 0.3, 0.6);
    document.slots[0].dark_tint = Some(dark);
    document.validate().expect("dark end validates");

    for time_s in [0.0, 0.25, 0.75, 1.0] {
        let sample = sample_at(&document, time_s);
        assert_color(slot_dark(&sample, "body_slot").expect("dark end"), dark);
        assert_color(drawable_dark(&sample, "body_slot").expect("dark end"), dark);
        // The light end is untouched, so a slot without keys samples as before.
        let body = sample
            .slots
            .iter()
            .find(|slot| slot.id.as_str() == "body_slot")
            .expect("slot present");
        assert_color(body.tint, SlotColor::WHITE);
        assert!(slot_dark(&sample, "arm_slot").is_none());
    }

    let json = serde_json::to_string(&sample_at(&document, 0.5)).expect("sample serializes");
    assert!(json.contains("dark_tint"));
}

#[test]
fn a_keyed_dark_end_seeks_like_the_light_end() {
    let mut document = fixture();
    let dark_mid = SlotColor::new(1.0, 0.0, 0.0, 0.5);
    document.clips[0].color_tracks = vec![track(
        "arm_slot",
        SlotTintLayer::Dark,
        vec![
            linear(0.0, SlotColor::TRANSPARENT),
            linear(0.5, dark_mid),
            linear(1.0, SlotColor::WHITE),
        ],
    )];
    document.validate().expect("dark track validates");

    assert_color(
        slot_dark(&sample_at(&document, 0.0), "arm_slot").expect("dark end"),
        SlotColor::TRANSPARENT,
    );
    assert_color(
        slot_dark(&sample_at(&document, 0.25), "arm_slot").expect("dark end"),
        SlotColor::TRANSPARENT.lerp(dark_mid, 0.5),
    );
    assert_color(
        slot_dark(&sample_at(&document, 0.5), "arm_slot").expect("dark end"),
        dark_mid,
    );
    assert_color(
        slot_dark(&sample_at(&document, 0.9), "arm_slot").expect("dark end"),
        dark_mid.lerp(SlotColor::WHITE, 0.8),
    );
    assert_color(
        slot_dark(&sample_at(&document, 0.999), "arm_slot").expect("dark end"),
        dark_mid.lerp(SlotColor::WHITE, 0.998),
    );
    for time_s in [0.1, 0.25, 0.5, 0.9] {
        let sample = sample_at(&document, time_s);
        assert_eq!(
            slot_dark(&sample, "arm_slot"),
            drawable_dark(&sample, "arm_slot"),
            "every drawable carries the sampled dark end at {time_s}"
        );
    }

    // A stepped left key holds the whole segment, exactly like scalar channels.
    let mut stepped = fixture();
    stepped.clips[0].color_tracks = vec![track(
        "arm_slot",
        SlotTintLayer::Dark,
        vec![
            key(0.0, SlotColor::TRANSPARENT, Interpolation::Stepped),
            linear(1.0, SlotColor::WHITE),
        ],
    )];
    stepped.validate().expect("stepped dark track validates");
    assert_color(
        slot_dark(&sample_at(&stepped, 0.99), "arm_slot").expect("dark end"),
        SlotColor::TRANSPARENT,
    );
}

#[test]
fn light_and_dark_tracks_are_independent_on_one_slot() {
    let mut document = fixture();
    document.slots[1].tint = SlotColor::WHITE;
    document.slots[1].dark_tint = Some(SlotColor::TRANSPARENT);
    document.clips[0].color_tracks = vec![
        track(
            "arm_slot",
            SlotTintLayer::Light,
            vec![linear(0.0, SlotColor::WHITE), linear(1.0, SlotColor::WHITE)],
        ),
        track(
            "arm_slot",
            SlotTintLayer::Dark,
            vec![
                linear(0.0, SlotColor::TRANSPARENT),
                linear(1.0, SlotColor::new(0.5, 0.5, 0.5, 1.0)),
            ],
        ),
    ];
    document.validate().expect("both layers validate");

    let sample = sample_at(&document, 0.5);
    let arm = sample
        .slots
        .iter()
        .find(|slot| slot.id.as_str() == "arm_slot")
        .expect("slot present");
    assert_color(arm.tint, SlotColor::WHITE);
    assert_color(
        arm.dark_tint.expect("dark end"),
        SlotColor::TRANSPARENT.lerp(SlotColor::new(0.5, 0.5, 0.5, 1.0), 0.5),
    );
}

#[test]
fn the_clip_mask_gates_dark_tracks() {
    let mut document = fixture();
    // The idle clip's mask only covers arm_slot, so a body_slot dark track must
    // not contribute; the static dark end holds instead.
    let static_dark = SlotColor::new(0.2, 0.2, 0.2, 1.0);
    document.slots[0].dark_tint = Some(static_dark);
    document.clips[0].color_tracks = vec![track(
        "body_slot",
        SlotTintLayer::Dark,
        vec![
            linear(0.0, SlotColor::TRANSPARENT),
            linear(1.0, SlotColor::TRANSPARENT),
        ],
    )];
    document.validate().expect("masked dark track validates");
    for time_s in [0.0, 0.5, 1.0] {
        assert_color(
            slot_dark(&sample_at(&document, time_s), "body_slot").expect("dark end"),
            static_dark,
        );
    }
}

#[test]
fn crossfade_blends_keyed_dark_ends_between_clips() {
    let mut document = fixture();
    document.clips[0].color_tracks = vec![track(
        "arm_slot",
        SlotTintLayer::Dark,
        vec![linear(0.0, SlotColor::new(1.0, 0.0, 0.0, 0.5))],
    )];
    let mut second = document.clips[0].clone();
    second.id = "second".into();
    second.mask = None;
    second.color_tracks = vec![track(
        "arm_slot",
        SlotTintLayer::Dark,
        vec![linear(0.0, SlotColor::new(0.0, 0.0, 1.0, 1.0))],
    )];
    document.clips.push(second);
    document.validate().expect("crossfade document validates");

    let request = CrossfadeRequest {
        from_clip: "idle".into(),
        from_time_s: 0.0,
        to_clip: "second".into(),
        to_time_s: 0.0,
        blend: 0.5,
        pose: None,
        skin: "default".into(),
        mask: None,
        discrete_policy: DiscreteTrackPolicy::TopmostActiveLayer,
    };
    let sample = crossfade(&document, &request).expect("crossfade");
    assert_color(
        slot_dark(&sample, "arm_slot").expect("dark end"),
        SlotColor::new(0.5, 0.0, 0.5, 0.75),
    );
}
