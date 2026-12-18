//! Local X and Y shear in setup transforms and animated transform tracks.
//!
//! Shear is the third component of the shared local transform composition
//! `T * R * Sh * S`. Both components are the identity zero by default and are
//! omitted from serialization while zero, so every legacy document keeps its
//! exact RON and JSON bytes and only an authored shear adds the field.

use avengine_animator_schema::{
    AnimDocument, Interpolation, SCHEMA_VERSION, Transform2d, ValidationError, Vec2, Vec2Key,
};

const FIXTURE_RON: &str = include_str!("fixtures/rig_v1.ron");
const FIXTURE_JSON: &str = include_str!("fixtures/rig_v1.json");

fn fixture() -> AnimDocument {
    AnimDocument::from_ron(FIXTURE_RON).expect("legacy RON fixture parses")
}

fn shear(x: f64, y: f64) -> Vec2 {
    Vec2::new(x, y)
}

#[test]
fn legacy_documents_default_to_zero_shear_and_omit_it() {
    let ron_document = fixture();
    let json_document = AnimDocument::from_json(FIXTURE_JSON).expect("legacy JSON fixture parses");

    for document in [&ron_document, &json_document] {
        assert_eq!(document.schema_version, SCHEMA_VERSION);
        for node in &document.skeleton.nodes {
            assert_eq!(node.rest.shear, Vec2::ZERO);
            assert_eq!(node.local.shear, Vec2::ZERO);
        }
        for clip in &document.clips {
            for track in &clip.transform_tracks {
                assert!(track.shear.is_empty());
            }
        }

        let ron = document.to_ron().expect("RON serialization");
        let json = document.to_json().expect("JSON serialization");
        assert!(!ron.contains("shear"), "zero shear stays omitted in RON");
        assert!(!json.contains("\"shear\""), "zero shear stays omitted in JSON");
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
fn setup_shear_is_version_neutral_and_round_trips() {
    let mut document = fixture();
    document.skeleton.nodes[1].local.shear = shear(0.25, -0.5);
    document.skeleton.nodes[2].rest.shear = shear(-0.75, 0.125);
    document.validate().expect("sheared setup validates at schema v1");

    let ron = document.to_ron().expect("RON serialization");
    let json = document.to_json().expect("JSON serialization");
    assert!(ron.contains("shear:"), "authored shear is serialized in RON");
    assert!(json.contains("\"shear\""), "authored shear is serialized in JSON");

    let from_ron = AnimDocument::from_ron(&ron).expect("RON round trip");
    let from_json = AnimDocument::from_json(&json).expect("JSON round trip");
    for round_tripped in [&from_ron, &from_json] {
        assert_eq!(round_tripped, &document);
        assert_eq!(round_tripped.skeleton.nodes[1].local.shear, shear(0.25, -0.5));
        assert_eq!(round_tripped.skeleton.nodes[2].rest.shear, shear(-0.75, 0.125));
    }
}

#[test]
fn non_finite_shear_is_rejected() {
    for invalid in [f64::NAN, f64::INFINITY] {
        let mut document = fixture();
        document.skeleton.nodes[0].local.shear = Vec2::new(invalid, 0.0);
        let error = document.validate().expect_err("non-finite shear is invalid");
        assert!(
            matches!(
                error,
                ValidationError::InvalidNumber { ref path } if path == "skeleton.nodes[0].local.shear.x"
            ),
            "unexpected error: {error:?}"
        );

        let mut document = fixture();
        document.skeleton.nodes[0].rest.shear = Vec2::new(0.0, invalid);
        let error = document.validate().expect_err("non-finite shear is invalid");
        assert!(
            matches!(
                error,
                ValidationError::InvalidNumber { ref path } if path == "skeleton.nodes[0].rest.shear.y"
            ),
            "unexpected error: {error:?}"
        );
    }
}

fn keyed_document() -> AnimDocument {
    let mut document = fixture();
    let body = document
        .clips
        .iter_mut()
        .find(|clip| clip.id.as_str() == "idle")
        .and_then(|clip| {
            clip.transform_tracks
                .iter_mut()
                .find(|track| track.node.as_str() == "body")
        })
        .expect("fixture body track");
    body.shear = vec![
        Vec2Key {
            time_s: 0.0,
            value: shear(0.0, 0.0),
            interpolation: Interpolation::Linear,
        },
        Vec2Key {
            time_s: 1.0,
            value: shear(0.5, -0.25),
            interpolation: Interpolation::Linear,
        },
    ];
    document
}

#[test]
fn keyed_shear_is_version_neutral_and_round_trips() {
    let document = keyed_document();
    document.validate().expect("keyed shear validates");

    let ron = document.to_ron().expect("RON serialization");
    let json = document.to_json().expect("JSON serialization");
    assert!(ron.contains("shear: ["));
    assert!(json.contains("\"shear\""));

    let from_ron = AnimDocument::from_ron(&ron).expect("RON round trip");
    let from_json = AnimDocument::from_json(&json).expect("JSON round trip");
    assert_eq!(from_ron, document);
    assert_eq!(from_json, document);
    let track = &from_ron.clips[0].transform_tracks[0];
    assert_eq!(track.shear.len(), 2);
    assert_eq!(track.shear[1].value, shear(0.5, -0.25));
}

#[test]
fn empty_shear_keys_are_omitted_from_every_track() {
    let document = fixture();
    let ron = document.to_ron().expect("RON serialization");
    assert!(!ron.contains("shear"));
}

#[test]
fn invalid_shear_keys_are_rejected() {
    let mut unsorted = keyed_document();
    unsorted.clips[0].transform_tracks[0].shear.reverse();
    assert!(matches!(
        unsorted.validate(),
        Err(ValidationError::InvalidKeys { .. })
    ));

    let mut out_of_range = keyed_document();
    out_of_range.clips[0].transform_tracks[0].shear[1].time_s = 2.0;
    assert!(matches!(
        out_of_range.validate(),
        Err(ValidationError::InvalidValue { .. })
    ));

    let mut non_finite = keyed_document();
    non_finite.clips[0].transform_tracks[0].shear[0].value = Vec2::new(f64::NAN, 0.0);
    assert!(matches!(
        non_finite.validate(),
        Err(ValidationError::InvalidNumber { .. })
    ));
}

#[test]
fn identity_transform_stays_the_empty_composition() {
    let identity = Transform2d::IDENTITY;
    assert_eq!(identity.shear, Vec2::ZERO);
    assert_eq!(Transform2d::default(), identity);
    assert!(identity.is_finite());
    assert!(Vec2::ZERO.is_zero());
    assert!(!Vec2::new(1e-300, 0.0).is_zero());
    assert!(!Vec2::new(f64::NAN, 0.0).is_zero());
}
