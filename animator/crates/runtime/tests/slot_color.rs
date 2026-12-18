//! Native per-slot RGBA tint sampling and continuous color interpolation.
//!
//! The runtime evaluates the tint, so a native sample carries the effective
//! multiplier for every slot and drawable without any renderer. These tests
//! pin interpolation, fade-to-zero and restore, mask gating, blend-mode
//! coexistence and crossfade parity.

use avengine_animator_runtime::{Sample, SampleRequest, crossfade, sample};
use avengine_animator_schema::{
    AnimDocument, BlendMode, Interpolation, SCHEMA_VERSION_V7, SlotColor, SlotColorKey,
    SlotColorTrack, SlotTintLayer,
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

fn key(time_s: f64, color: SlotColor) -> SlotColorKey {
    SlotColorKey {
        time_s,
        color,
        interpolation: Interpolation::Linear,
    }
}

fn color_track(slot: &str, keys: Vec<SlotColorKey>) -> SlotColorTrack {
    SlotColorTrack {
        slot: slot.into(),
        layer: SlotTintLayer::Light,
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

fn slot_tint(sample: &Sample, id: &str) -> SlotColor {
    sample
        .slots
        .iter()
        .find(|slot| slot.id.as_str() == id)
        .expect("slot present")
        .tint
}

fn drawable_tint(sample: &Sample, id: &str) -> SlotColor {
    sample
        .drawables
        .iter()
        .find(|drawable| drawable.slot.as_str() == id)
        .expect("drawable present")
        .tint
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
fn unkeyed_slots_sample_the_static_tint_everywhere() {
    let mut document = fixture();
    document.slots[0].tint = SlotColor::new(0.5, 0.25, 1.0, 0.75);
    document.validate().expect("tint validates");
    for time_s in [0.0, 0.25, 0.5, 1.0] {
        let sample = sample_at(&document, time_s);
        assert_color(slot_tint(&sample, "body_slot"), document.slots[0].tint);
        assert_color(drawable_tint(&sample, "body_slot"), document.slots[0].tint);
    }
}

#[test]
fn keyed_tint_interpolates_channelwise_and_reaches_sampled_drawables() {
    let mut document = fixture();
    document.clips[0].color_tracks = vec![color_track(
        "arm_slot",
        vec![
            key(0.0, SlotColor::WHITE),
            key(
                0.5,
                SlotColor::new(1.0, 0.0, 0.0, 0.5),
            ),
            key(1.0, SlotColor::WHITE),
        ],
    )];
    document.validate().expect("color track validates");

    assert_color(slot_tint(&sample_at(&document, 0.0), "arm_slot"), SlotColor::WHITE);
    assert_color(
        slot_tint(&sample_at(&document, 0.25), "arm_slot"),
        SlotColor::new(1.0, 0.5, 0.5, 0.75),
    );
    assert_color(
        slot_tint(&sample_at(&document, 0.5), "arm_slot"),
        SlotColor::new(1.0, 0.0, 0.0, 0.5),
    );
    assert_color(
        slot_tint(&sample_at(&document, 0.75), "arm_slot"),
        SlotColor::new(1.0, 0.5, 0.5, 0.75),
    );

    // Every visible drawable carries the same evaluated multiplier.
    for time_s in [0.1, 0.25, 0.5, 0.9] {
        let sample = sample_at(&document, time_s);
        assert_color(
            drawable_tint(&sample, "arm_slot"),
            slot_tint(&sample, "arm_slot"),
        );
    }
}

#[test]
fn tint_fades_to_zero_and_restores() {
    let mut document = fixture();
    document.clips[0].color_tracks = vec![color_track(
        "arm_slot",
        vec![
            key(0.0, SlotColor::WHITE),
            key(0.5, SlotColor::TRANSPARENT),
            key(1.0, SlotColor::WHITE),
        ],
    )];
    document.validate().expect("color track validates");

    assert_eq!(slot_tint(&sample_at(&document, 0.5), "arm_slot").a, 0.0);
    assert_color(slot_tint(&sample_at(&document, 0.0), "arm_slot"), SlotColor::WHITE);
    assert_color(slot_tint(&sample_at(&document, 1.0), "arm_slot"), SlotColor::WHITE);

    let halfway = slot_tint(&sample_at(&document, 0.25), "arm_slot");
    assert!((halfway.a - 0.5).abs() < 1e-9);

    // A fully transparent drawable is still listed: opacity is compositing
    // state, not visibility, so layering and draw order are unchanged.
    let sample = sample_at(&document, 0.5);
    let tinted = sample
        .drawables
        .iter()
        .find(|drawable| drawable.slot.as_str() == "arm_slot")
        .expect("transparent drawable present");
    assert_eq!(tinted.blend_mode, BlendMode::Normal);
}

#[test]
fn clip_mask_and_layer_masks_gate_color_tracks() {
    let mut document = fixture();
    // The idle clip's mask only covers arm_slot, so a body_slot track must not
    // contribute; the static slot tint holds instead.
    document.slots[0].tint = SlotColor::new(0.8, 0.8, 0.8, 1.0);
    document.clips[0].color_tracks = vec![color_track(
        "body_slot",
        vec![key(0.0, SlotColor::TRANSPARENT), key(1.0, SlotColor::TRANSPARENT)],
    )];
    document.validate().expect("color track validates");
    for time_s in [0.0, 0.5, 1.0] {
        assert_color(slot_tint(&sample_at(&document, time_s), "body_slot"), document.slots[0].tint);
    }
}

#[test]
fn tint_coexists_with_per_slot_blend_modes() {
    let mut document = fixture();
    document.slots[1].blend_mode = BlendMode::Additive;
    document.slots[1].tint = SlotColor::new(0.5, 1.0, 1.0, 0.5);
    document.clips[0].color_tracks = vec![color_track(
        "arm_slot",
        vec![key(0.0, SlotColor::WHITE), key(1.0, SlotColor::new(0.0, 1.0, 0.0, 1.0))],
    )];
    document.validate().expect("tint and blend validate");

    let sample = sample_at(&document, 0.5);
    let slot = sample
        .slots
        .iter()
        .find(|slot| slot.id.as_str() == "arm_slot")
        .expect("slot present");
    assert_eq!(slot.blend_mode, BlendMode::Additive);
    assert_color(slot.tint, SlotColor::new(0.5, 1.0, 0.5, 1.0));
    // Draw order is untouched by the tint: both slots stay drawable.
    assert_eq!(sample.drawables.len(), 2);
}

#[test]
fn crossfade_interpolates_keyed_tints_between_clips() {
    let mut document = fixture();
    document.clips[0].color_tracks = vec![color_track(
        "arm_slot",
        vec![key(0.0, SlotColor::new(1.0, 0.0, 0.0, 0.5))],
    )];
    let mut second = document.clips[0].clone();
    second.id = "second".into();
    second.mask = None;
    second.color_tracks = vec![color_track(
        "arm_slot",
        vec![key(0.0, SlotColor::new(0.0, 0.0, 1.0, 1.0))],
    )];
    document.clips.push(second);
    document.validate().expect("crossfade document validates");

    let request = avengine_animator_runtime::CrossfadeRequest {
        from_clip: "idle".into(),
        from_time_s: 0.0,
        to_clip: "second".into(),
        to_time_s: 0.0,
        blend: 0.5,
        pose: None,
        skin: "default".into(),
        mask: None,
        discrete_policy: avengine_animator_runtime::DiscreteTrackPolicy::TopmostActiveLayer,
    };
    let sample = crossfade(&document, &request).expect("crossfade");
    assert_color(
        slot_tint(&sample, "arm_slot"),
        SlotColor::new(0.5, 0.0, 0.5, 0.75),
    );
}

#[test]
fn identity_tint_stays_out_of_the_sample_json() {
    let document = fixture();
    let sample = sample_at(&document, 0.25);
    let json = serde_json::to_string(&sample).expect("sample serializes");
    assert!(!json.contains("\"tint\""), "identity tint is omitted");

    let mut tinted = fixture();
    tinted.slots[0].tint = SlotColor::new(0.5, 0.5, 0.5, 0.5);
    tinted.validate().expect("tint validates");
    let json = serde_json::to_string(&sample_at(&tinted, 0.25)).expect("sample serializes");
    assert!(json.contains("\"tint\""));
}
