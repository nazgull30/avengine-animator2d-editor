//! Per-slot blend modes propagate into sampled slots and drawables.
//!
//! The runtime carries the mode; it does not composite pixels. `normal` stays
//! omitted from the serialized sample so legacy samples keep their wire shape.

use avengine_animator_runtime::{Sample, SampleRequest, sample};
use avengine_animator_schema::{AnimDocument, BlendMode};

const FIXTURE_RON: &str = include_str!("../../schema/tests/fixtures/rig_v1.ron");

fn fixture() -> AnimDocument {
    let mut document = AnimDocument::from_ron(FIXTURE_RON).expect("fixture parses");
    for constraint in &mut document.constraints {
        constraint.enabled = false;
    }
    document.validate().expect("fixture validates");
    document
}

fn request() -> SampleRequest {
    SampleRequest {
        clip: Some("idle".into()),
        pose: None,
        skin: "default".into(),
        time_s: 0.0,
    }
}

fn sampled_slot<'a>(sample: &'a Sample, id: &str) -> &'a avengine_animator_runtime::SlotSample {
    sample
        .slots
        .iter()
        .find(|slot| slot.id.as_str() == id)
        .expect("slot present")
}

#[test]
fn omitted_modes_sample_as_normal_and_serialize_without_the_field() {
    let document = fixture();
    assert!(
        document
            .slots
            .iter()
            .all(|slot| slot.blend_mode == BlendMode::Normal)
    );
    let sample = sample(&document, &request()).expect("sample");
    assert!(
        sample
            .slots
            .iter()
            .all(|slot| slot.blend_mode == BlendMode::Normal)
    );
    assert!(
        sample
            .drawables
            .iter()
            .all(|drawable| drawable.blend_mode == BlendMode::Normal)
    );
    let json = serde_json::to_string(&sample).expect("sample JSON");
    assert!(!json.contains("blend_mode"));
}

#[test]
fn explicit_modes_reach_sampled_slots_and_drawables() {
    let mut document = fixture();
    document.slots[0].blend_mode = BlendMode::Additive;
    document.slots[1].blend_mode = BlendMode::Multiply;
    document.validate().expect("explicit modes validate");

    let sample = sample(&document, &request()).expect("sample");
    let first = sampled_slot(&sample, document.slots[0].id.as_str());
    let second = sampled_slot(&sample, document.slots[1].id.as_str());
    assert_eq!(first.blend_mode, BlendMode::Additive);
    assert_eq!(second.blend_mode, BlendMode::Multiply);
    assert!(first.visible && second.visible);

    let drawables: Vec<_> = sample
        .drawables
        .iter()
        .map(|drawable| (drawable.slot.as_str(), drawable.blend_mode))
        .collect();
    assert!(drawables.contains(&(document.slots[0].id.as_str(), BlendMode::Additive)));
    assert!(drawables.contains(&(document.slots[1].id.as_str(), BlendMode::Multiply)));
    assert!(
        sample
            .drawables
            .iter()
            .all(|drawable| drawable.blend_mode != BlendMode::Normal)
    );

    let json = serde_json::to_string(&sample).expect("sample JSON");
    assert!(json.contains("\"blend_mode\":\"additive\""));
    assert!(json.contains("\"blend_mode\":\"multiply\""));
}

#[test]
fn screen_mode_is_sampled_through_the_same_slot_path() {
    let mut document = fixture();
    document.slots[1].blend_mode = BlendMode::Screen;
    let sample = sample(&document, &request()).expect("sample");
    assert_eq!(
        sampled_slot(&sample, document.slots[1].id.as_str()).blend_mode,
        BlendMode::Screen
    );
    assert!(
        sample
            .drawables
            .iter()
            .any(|drawable| drawable.slot == document.slots[1].id
                && drawable.blend_mode == BlendMode::Screen)
    );
}
