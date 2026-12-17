//! Per-slot blend mode: legacy defaults, additive modes and wire round trips.
//!
//! The field is optional and defaults to `normal` source-over. A document or
//! sample that omits it serializes exactly as before, so these tests also pin
//! the legacy JSON and RON encodings.

use avengine_animator_schema::{AnimDocument, BlendMode, ContractError};

const FIXTURE_RON: &str = include_str!("fixtures/rig_v1.ron");
const FIXTURE_JSON: &str = include_str!("fixtures/rig_v1.json");

fn fixture() -> AnimDocument {
    AnimDocument::from_ron(FIXTURE_RON).expect("legacy RON fixture parses")
}

#[test]
fn legacy_ron_and_json_default_to_normal_and_omit_the_field() {
    let ron_document = fixture();
    let json_document = AnimDocument::from_json(FIXTURE_JSON).expect("legacy JSON fixture parses");
    assert_eq!(ron_document, json_document);
    assert!(!ron_document.slots.is_empty());
    assert!(
        ron_document
            .slots
            .iter()
            .all(|slot| slot.blend_mode == BlendMode::Normal),
        "omitted blend modes default to normal"
    );

    for document in [&ron_document, &json_document] {
        let ron = document.to_ron().expect("RON serialization");
        let json = document.to_json().expect("JSON serialization");
        assert!(!ron.contains("blend_mode"), "normal stays omitted in RON");
        assert!(!json.contains("blend_mode"), "normal stays omitted in JSON");
        assert_eq!(
            AnimDocument::from_ron(&ron).expect("RON round trip"),
            *document
        );
        assert_eq!(
            AnimDocument::from_json(&json).expect("JSON round trip"),
            *document
        );
    }
}

#[test]
fn explicit_modes_roundtrip_through_ron_and_json() {
    for mode in [
        BlendMode::Normal,
        BlendMode::Additive,
        BlendMode::Multiply,
        BlendMode::Screen,
    ] {
        let mut document = fixture();
        document.slots[0].blend_mode = mode;
        document.validate().expect("explicit mode still validates");

        let ron = document.to_ron().expect("RON serialization");
        let json = document.to_json().expect("JSON serialization");
        if mode.is_normal() {
            assert!(!ron.contains("blend_mode"));
            assert!(!json.contains("blend_mode"));
        } else {
            assert!(
                ron.contains("blend_mode"),
                "non-normal RON carries the field"
            );
            assert!(
                json.contains("\"blend_mode\""),
                "non-normal JSON carries the field"
            );
        }
        assert_eq!(
            AnimDocument::from_ron(&ron).expect("RON round trip"),
            document
        );
        assert_eq!(
            AnimDocument::from_json(&json).expect("JSON round trip"),
            document
        );
    }
}

#[test]
fn explicit_additive_multiply_and_screen_parse_from_both_encodings() {
    let document = fixture();
    for (mode, wire) in [
        (BlendMode::Additive, "additive"),
        (BlendMode::Multiply, "multiply"),
        (BlendMode::Screen, "screen"),
    ] {
        let json = document.to_json().expect("JSON serialization");
        let mut value: serde_json::Value = serde_json::from_str(&json).expect("JSON object");
        value["slots"][0]["blend_mode"] = serde_json::json!(wire);
        let parsed = AnimDocument::from_json(&serde_json::to_string(&value).expect("JSON"))
            .expect("explicit JSON mode parses");
        assert_eq!(parsed.slots[0].blend_mode, mode);

        let ron = document.to_ron().expect("RON serialization");
        let ron = ron.replacen(
            "draw_order:",
            &format!("blend_mode: {wire}, draw_order:"),
            1,
        );
        let parsed = AnimDocument::from_ron(&ron).expect("explicit RON mode parses");
        assert_eq!(parsed.slots[0].blend_mode, mode);
    }
}

#[test]
fn unknown_blend_modes_are_rejected() {
    let document = fixture();
    let json = document.to_json().expect("JSON serialization");
    let mut value: serde_json::Value = serde_json::from_str(&json).expect("JSON object");
    value["slots"][0]["blend_mode"] = serde_json::json!("overlay");
    let error = AnimDocument::from_json(&serde_json::to_string(&value).expect("JSON"))
        .expect_err("unknown mode must be rejected");
    assert!(
        matches!(error, ContractError::JsonParse(ref message) if message.contains("unknown variant")),
        "unexpected error: {error:?}"
    );

    let ron = document.to_ron().expect("RON serialization");
    let ron = ron.replacen("draw_order:", "blend_mode: overlay, draw_order:", 1);
    let error = AnimDocument::from_ron(&ron).expect_err("unknown RON mode must be rejected");
    assert!(
        matches!(error, ContractError::RonParse(ref message)
            if message.contains("overlay") && message.contains("BlendMode")),
        "unexpected error: {error:?}"
    );
}
