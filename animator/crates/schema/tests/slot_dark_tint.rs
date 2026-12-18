//! Optional two-color dark tint on slots and its keyed layer (schema v7).
//!
//! A slot without a dark end keeps the plain single tint, and the light layer
//! of a color track stays the serialized default, so every legacy document
//! keeps its exact RON and JSON bytes.

use avengine_animator_schema::{
    AnimDocument, ContractError, Interpolation, SCHEMA_VERSION, SCHEMA_VERSION_V2, SCHEMA_VERSION_V3,
    SCHEMA_VERSION_V4, SCHEMA_VERSION_V5, SCHEMA_VERSION_V6, SCHEMA_VERSION_V7, SlotColor,
    SlotColorKey, SlotColorTrack, SlotTintLayer, ValidationError,
};

const FIXTURE_RON: &str = include_str!("fixtures/rig_v1.ron");
const FIXTURE_JSON: &str = include_str!("fixtures/rig_v1.json");

fn fixture() -> AnimDocument {
    AnimDocument::from_ron(FIXTURE_RON).expect("legacy RON fixture parses")
}

fn v7() -> AnimDocument {
    let mut document = fixture();
    document.schema_version = SCHEMA_VERSION_V7;
    document
}

fn color(r: f64, g: f64, b: f64, a: f64) -> SlotColor {
    SlotColor::new(r, g, b, a)
}

fn key(time_s: f64, color: SlotColor) -> SlotColorKey {
    SlotColorKey {
        time_s,
        color,
        interpolation: Interpolation::Linear,
    }
}

fn track(slot: &str, layer: SlotTintLayer, keys: Vec<SlotColorKey>) -> SlotColorTrack {
    SlotColorTrack {
        slot: slot.into(),
        layer,
        keys,
    }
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
fn legacy_documents_have_no_dark_tint_and_keep_their_bytes() {
    let ron_document = fixture();
    let json_document = AnimDocument::from_json(FIXTURE_JSON).expect("legacy JSON fixture parses");
    assert!(
        ron_document
            .slots
            .iter()
            .all(|slot| slot.dark_tint.is_none())
    );
    for document in [&ron_document, &json_document] {
        let ron = document.to_ron().expect("RON serialization");
        let json = document.to_json().expect("JSON serialization");
        assert!(!ron.contains("dark_tint"), "absent dark end stays omitted");
        assert!(!json.contains("\"dark_tint\""));
        assert!(!ron.contains("layer: Light"));
        assert!(!ron.contains("layer: Dark"));
        assert!(!json.contains("\"layer\": \"Light\""));
        assert!(!json.contains("\"layer\": \"Dark\""));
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
fn dark_tint_roundtrips_through_ron_and_json() {
    let mut document = v7();
    document.slots[0].tint = color(1.0, 0.85, 0.6, 1.0);
    document.slots[0].dark_tint = Some(color(0.1, 0.05, 0.2, 0.5));
    document.slots[1].dark_tint = Some(SlotColor::TRANSPARENT);
    document.clips[0].color_tracks = vec![
        track(
            "body_slot",
            SlotTintLayer::Light,
            vec![key(0.0, SlotColor::WHITE), key(1.0, color(1.0, 0.5, 0.25, 1.0))],
        ),
        track(
            "body_slot",
            SlotTintLayer::Dark,
            vec![key(0.0, color(0.0, 0.0, 0.0, 1.0)), key(1.0, SlotColor::TRANSPARENT)],
        ),
    ];
    document.validate().expect("two-color tint validates");

    let ron = document.to_ron().expect("RON serialization");
    let json = document.to_json().expect("JSON serialization");
    assert!(ron.contains("dark_tint:"));
    assert!(json.contains("\"dark_tint\""));
    assert!(ron.contains("layer: Dark"));
    assert!(json.contains("\"layer\": \"Dark\""));
    assert_eq!(
        AnimDocument::from_ron(&ron).expect("RON round trip"),
        document
    );
    assert_eq!(
        AnimDocument::from_json(&json).expect("JSON round trip"),
        document
    );
}

#[test]
fn the_light_layer_stays_the_serialized_default() {
    let mut document = v7();
    document.clips[0].color_tracks = vec![track(
        "body_slot",
        SlotTintLayer::Light,
        vec![key(0.0, SlotColor::WHITE)],
    )];
    document.validate().expect("light track validates");
    let ron = document.to_ron().expect("RON serialization");
    let json = document.to_json().expect("JSON serialization");
    assert!(!ron.contains("layer: Light"), "light layer is stored by omission");
    assert!(!json.contains("\"layer\": \"Light\""));
    assert_eq!(
        AnimDocument::from_ron(&ron).expect("RON round trip"),
        document
    );

    let dark = SlotColorTrack {
        slot: "body_slot".into(),
        layer: SlotTintLayer::Dark,
        keys: vec![key(0.0, SlotColor::WHITE)],
    };
    assert_eq!(dark.layer, SlotTintLayer::Dark);
    assert!(!dark.layer.is_light());
}

#[test]
fn dark_tint_requires_schema_v7() {
    for version in [
        SCHEMA_VERSION,
        SCHEMA_VERSION_V2,
        SCHEMA_VERSION_V3,
        SCHEMA_VERSION_V4,
        SCHEMA_VERSION_V5,
        SCHEMA_VERSION_V6,
    ] {
        let mut static_end = fixture();
        static_end.schema_version = version;
        static_end.slots[0].dark_tint = Some(color(0.0, 0.0, 0.0, 1.0));
        assert!(
            matches!(
                static_end.validate(),
                Err(ValidationError::VersionRestricted { minimum_version, .. })
                    if minimum_version == SCHEMA_VERSION_V7
            ),
            "dark end must be rejected at v{version}"
        );

        let mut keyed_end = fixture();
        keyed_end.schema_version = version;
        keyed_end.clips[0].color_tracks = vec![track(
            "body_slot",
            SlotTintLayer::Dark,
            vec![key(0.0, SlotColor::TRANSPARENT)],
        )];
        assert!(
            matches!(
                keyed_end.validate(),
                Err(ValidationError::VersionRestricted { minimum_version, .. })
                    if minimum_version == SCHEMA_VERSION_V7
            ),
            "dark track must be rejected at v{version}"
        );
    }
}

#[test]
fn dark_tint_channels_must_be_finite_and_within_unit_range() {
    for bad in [
        color(-0.5, 0.0, 0.0, 1.0),
        color(0.0, 1.2, 0.0, 1.0),
        color(0.0, 0.0, f64::NAN, 1.0),
        color(0.0, 0.0, 0.0, f64::INFINITY),
    ] {
        let mut document = v7();
        document.slots[0].dark_tint = Some(bad);
        assert!(document.validate().is_err(), "dark {bad:?} is rejected");
    }

    let mut keyed_bad = v7();
    keyed_bad.clips[0].color_tracks = vec![track(
        "body_slot",
        SlotTintLayer::Dark,
        vec![key(0.0, color(0.0, 0.0, 2.0, 1.0))],
    )];
    assert!(matches!(
        keyed_bad.validate(),
        Err(ValidationError::InvalidValue { .. })
    ));

    let mut edges = v7();
    edges.slots[0].dark_tint = Some(SlotColor::TRANSPARENT);
    edges.slots[1].dark_tint = Some(SlotColor::WHITE);
    edges.validate().expect("black, white and transparent ends are valid");
}

#[test]
fn one_color_track_per_slot_and_layer() {
    let mut both_layers = v7();
    both_layers.clips[0].color_tracks = vec![
        track(
            "body_slot",
            SlotTintLayer::Light,
            vec![key(0.0, SlotColor::WHITE)],
        ),
        track(
            "body_slot",
            SlotTintLayer::Dark,
            vec![key(0.0, SlotColor::TRANSPARENT)],
        ),
    ];
    both_layers
        .validate()
        .expect("light and dark tracks coexist on one slot");

    let mut duplicate_dark = v7();
    duplicate_dark.clips[0].color_tracks = vec![
        track(
            "body_slot",
            SlotTintLayer::Dark,
            vec![key(0.0, SlotColor::TRANSPARENT)],
        ),
        track(
            "body_slot",
            SlotTintLayer::Dark,
            vec![key(0.5, SlotColor::WHITE)],
        ),
    ];
    assert!(matches!(
        duplicate_dark.validate(),
        Err(ValidationError::DuplicateReference { .. })
    ));
}

#[test]
fn unknown_dark_tint_fields_are_rejected() {
    let mut value: serde_json::Value =
        serde_json::from_str(FIXTURE_JSON).expect("fixture JSON parses");
    value["schema_version"] = serde_json::json!(SCHEMA_VERSION_V7);
    value["slots"][0]["dark_tint"] =
        serde_json::json!({ "r": 0.0, "g": 0.0, "b": 0.0, "a": 1.0, "x": 0.0 });
    assert!(matches!(
        AnimDocument::from_json(&value.to_string()),
        Err(ContractError::JsonParse(_))
    ));

    let mut value: serde_json::Value =
        serde_json::from_str(FIXTURE_JSON).expect("fixture JSON parses");
    value["schema_version"] = serde_json::json!(SCHEMA_VERSION_V7);
    value["clips"][0]["color_tracks"] = serde_json::json!([{
        "slot": "body_slot",
        "layer": "Mid",
        "keys": [{ "time_s": 0.0, "color": { "r": 1.0, "g": 1.0, "b": 1.0, "a": 1.0 } }],
    }]);
    assert!(matches!(
        AnimDocument::from_json(&value.to_string()),
        Err(ContractError::JsonParse(_))
    ));
}

#[test]
fn two_color_weights_black_gray_white_and_transparent() {
    let dark = SlotColor::TRANSPARENT;
    let light = SlotColor::WHITE;

    assert_color(
        SlotColor::two_color(dark, light, color(0.0, 0.0, 0.0, 1.0)),
        SlotColor::TRANSPARENT,
    );
    assert_color(
        SlotColor::two_color(dark, light, color(1.0, 1.0, 1.0, 1.0)),
        SlotColor::WHITE,
    );
    assert_color(
        SlotColor::two_color(dark, light, color(0.5, 0.5, 0.5, 1.0)),
        color(0.5, 0.5, 0.5, 0.5),
    );
    assert_color(
        SlotColor::two_color(dark, light, color(0.0, 1.0, 0.0, 1.0)),
        color(0.7152, 0.7152, 0.7152, 0.7152),
    );
    // A transparent source still has a luminance, so only its own alpha fades.
    assert_color(
        SlotColor::two_color(dark, light, color(1.0, 1.0, 1.0, 0.0)),
        SlotColor::WHITE,
    );
    assert_eq!(color(0.25, 0.5, 0.75, 0.4).luma(), 0.25 * 0.2126 + 0.5 * 0.7152 + 0.75 * 0.0722);
    // Equal ends reproduce the single tint exactly, which keeps legacy slots
    // independent of the two-color path.
    let single = color(0.2, 0.4, 0.6, 0.8);
    assert_color(
        SlotColor::two_color(single, single, color(1.0, 1.0, 1.0, 1.0)),
        single,
    );
}
