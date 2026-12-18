//! Per-slot RGBA tint and continuous color tracks (schema v6).
//!
//! The tint is the identity white by default and both the slot field and the
//! clip track are skipped while absent, so every legacy document keeps its
//! exact RON and JSON bytes. Only a v6 document may carry either construct.

use avengine_animator_schema::{
    AnimDocument, ContractError, Interpolation, SCHEMA_VERSION, SCHEMA_VERSION_V2, SCHEMA_VERSION_V3,
    SCHEMA_VERSION_V4, SCHEMA_VERSION_V5, SCHEMA_VERSION_V6, SCHEMA_VERSION_V7, SlotColor,
    SlotColorKey, SlotColorTrack, SlotTintLayer,
    ValidationError,
};

const FIXTURE_RON: &str = include_str!("fixtures/rig_v1.ron");
const FIXTURE_JSON: &str = include_str!("fixtures/rig_v1.json");

fn fixture() -> AnimDocument {
    AnimDocument::from_ron(FIXTURE_RON).expect("legacy RON fixture parses")
}

fn v6() -> AnimDocument {
    let mut document = fixture();
    document.schema_version = SCHEMA_VERSION_V7;
    document
}

fn color(r: f64, g: f64, b: f64, a: f64) -> SlotColor {
    SlotColor::new(r, g, b, a)
}

fn track(slot: &str, keys: Vec<SlotColorKey>) -> SlotColorTrack {
    SlotColorTrack {
        slot: slot.into(),
        layer: SlotTintLayer::Light,
        keys,
    }
}

fn key(time_s: f64, color: SlotColor) -> SlotColorKey {
    SlotColorKey {
        time_s,
        color,
        interpolation: Interpolation::Linear,
    }
}

#[test]
fn legacy_documents_default_to_white_and_omit_both_fields() {
    let ron_document = fixture();
    let json_document = AnimDocument::from_json(FIXTURE_JSON).expect("legacy JSON fixture parses");
    assert!(
        ron_document
            .slots
            .iter()
            .all(|slot| slot.tint == SlotColor::WHITE)
    );
    assert!(
        ron_document
            .clips
            .iter()
            .all(|clip| clip.color_tracks.is_empty())
    );

    for document in [&ron_document, &json_document] {
        let ron = document.to_ron().expect("RON serialization");
        let json = document.to_json().expect("JSON serialization");
        assert!(!ron.contains("tint"), "white stays omitted in RON");
        assert!(!json.contains("\"tint\""), "white stays omitted in JSON");
        assert!(!ron.contains("color_tracks"));
        assert!(!json.contains("\"color_tracks\""));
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
fn v6_tint_and_color_track_roundtrip_through_ron_and_json() {
    let mut document = v6();
    document.slots[0].tint = color(0.25, 0.5, 0.75, 0.5);
    document.clips[0].color_tracks = vec![track(
        "body_slot",
        vec![
            key(0.0, SlotColor::WHITE),
            key(0.5, color(1.0, 0.0, 0.0, 0.0)),
            SlotColorKey {
                time_s: 1.0,
                color: SlotColor::WHITE,
                interpolation: Interpolation::Stepped,
            },
        ],
    )];
    document.validate().expect("v6 color validates");

    let ron = document.to_ron().expect("RON serialization");
    let json = document.to_json().expect("JSON serialization");
    assert!(ron.contains("tint:"));
    assert!(ron.contains("color_tracks:"));
    assert!(json.contains("\"tint\""));
    assert!(json.contains("\"color_tracks\""));
    let reparsed = AnimDocument::from_ron(&ron).expect("RON round trip");
    assert_eq!(reparsed, document);
    assert_eq!(
        AnimDocument::from_json(&json).expect("JSON round trip"),
        document
    );
}

#[test]
fn tint_and_color_tracks_require_schema_v6() {
    for version in [
        SCHEMA_VERSION,
        SCHEMA_VERSION_V2,
        SCHEMA_VERSION_V3,
        SCHEMA_VERSION_V4,
        SCHEMA_VERSION_V5,
        SCHEMA_VERSION_V6,
    ] {
        let mut tinted = fixture();
        tinted.schema_version = version;
        tinted.slots[0].tint = color(0.5, 1.0, 1.0, 1.0);
        assert!(
            matches!(
                tinted.validate(),
                Err(ValidationError::VersionRestricted { minimum_version, .. })
                    if minimum_version == SCHEMA_VERSION_V7
            ),
            "tint must be rejected at v{version}"
        );

        let mut keyed = fixture();
        keyed.schema_version = version;
        keyed.clips[0].color_tracks = vec![track(
            "body_slot",
            vec![key(0.0, color(1.0, 1.0, 1.0, 0.5))],
        )];
        assert!(
            matches!(
                keyed.validate(),
                Err(ValidationError::VersionRestricted { minimum_version, .. })
                    if minimum_version == SCHEMA_VERSION_V7
            ),
            "color tracks must be rejected at v{version}"
        );
    }
}

#[test]
fn tint_channels_must_be_finite_and_within_unit_range() {
    for bad in [
        color(1.5, 1.0, 1.0, 1.0),
        color(1.0, -0.1, 1.0, 1.0),
        color(1.0, 1.0, f64::NAN, 1.0),
        color(1.0, 1.0, 1.0, f64::INFINITY),
    ] {
        let mut document = v6();
        document.slots[0].tint = bad;
        assert!(
            document.validate().is_err(),
            "tint {bad:?} must be rejected"
        );
    }

    let mut document = v6();
    document.slots[0].tint = SlotColor::TRANSPARENT;
    document.validate().expect("transparent tint is valid");
}

#[test]
fn color_keys_must_be_ordered_inside_the_clip_and_unit_range() {
    let mut unordered = v6();
    unordered.clips[0].color_tracks = vec![track(
        "body_slot",
        vec![
            key(0.5, SlotColor::WHITE),
            key(0.25, SlotColor::WHITE),
        ],
    )];
    assert!(matches!(
        unordered.validate(),
        Err(ValidationError::InvalidKeys { .. })
    ));

    let mut out_of_clip = v6();
    out_of_clip.clips[0].color_tracks =
        vec![track("body_slot", vec![key(1.5, SlotColor::WHITE)])];
    assert!(out_of_clip.validate().is_err());

    let mut empty = v6();
    empty.clips[0].color_tracks = vec![track("body_slot", Vec::new())];
    assert!(matches!(
        empty.validate(),
        Err(ValidationError::EmptyCollection { .. })
    ));

    let mut duplicate = v6();
    duplicate.clips[0].color_tracks = vec![
        track("body_slot", vec![key(0.0, SlotColor::WHITE)]),
        track("body_slot", vec![key(0.5, SlotColor::WHITE)]),
    ];
    assert!(matches!(
        duplicate.validate(),
        Err(ValidationError::DuplicateReference { .. })
    ));

    let mut unknown = v6();
    unknown.clips[0].color_tracks =
        vec![track("missing_slot", vec![key(0.0, SlotColor::WHITE)])];
    assert!(matches!(
        unknown.validate(),
        Err(ValidationError::UnknownReference { .. })
    ));

    let mut bad_color = v6();
    bad_color.clips[0].color_tracks = vec![track(
        "body_slot",
        vec![key(0.0, color(2.0, 1.0, 1.0, 1.0))],
    )];
    assert!(matches!(
        bad_color.validate(),
        Err(ValidationError::InvalidValue { .. })
    ));
}

#[test]
fn unknown_tint_fields_are_rejected() {
    let mut value: serde_json::Value =
        serde_json::from_str(FIXTURE_JSON).expect("fixture JSON parses");
    value["schema_version"] = serde_json::json!(SCHEMA_VERSION_V7);
    value["slots"][0]["tint"] = serde_json::json!({ "r": 1.0, "g": 1.0, "b": 1.0, "a": 1.0, "x": 0.0 });
    assert!(matches!(
        AnimDocument::from_json(&value.to_string()),
        Err(ContractError::JsonParse(_))
    ));

    let mut document = v6();
    document.clips[0].color_tracks = vec![track(
        "body_slot",
        vec![SlotColorKey {
            time_s: 0.0,
            color: SlotColor::WHITE,
            interpolation: Interpolation::CubicBezier {
                control1: avengine_animator_schema::Vec2::new(1.5, 0.0),
                control2: avengine_animator_schema::Vec2::new(1.0, 1.0),
            },
        }],
    )];
    assert!(document.validate().is_err(), "bezier x must stay in 0..=1");
}
