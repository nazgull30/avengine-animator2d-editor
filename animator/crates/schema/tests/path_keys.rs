//! Keyed path placement tracks (schema v8).
//!
//! A path track keys the `start` position and the `spacing` of a `bone_path` or
//! `weighted_path` constraint. Both channels are optional and the whole track is
//! skipped while absent, so every legacy document keeps its exact RON and JSON
//! bytes. Only a v8 document may carry a track.

use avengine_animator_schema::{
    AnimDocument, Constraint, ConstraintId, ConstraintKind, ContractError, Interpolation,
    PathMode, PathSegment, PathSpec, PathTrack, SCHEMA_VERSION, SCHEMA_VERSION_V2,
    SCHEMA_VERSION_V3, SCHEMA_VERSION_V4, SCHEMA_VERSION_V5, SCHEMA_VERSION_V6,
    SCHEMA_VERSION_V7, SCHEMA_VERSION_V8, ScalarKey, ValidationError, Vec2,
};

const FIXTURE_V2_RON: &str = include_str!("fixtures/rig_v2.ron");

fn fixture_v2() -> AnimDocument {
    AnimDocument::from_ron(FIXTURE_V2_RON).expect("v2 fixture parses and validates")
}

fn line_path() -> PathSpec {
    PathSpec::new(
        Vec2::new(0.0, 0.0),
        vec![
            PathSegment::Line {
                to: Vec2::new(4.0, 0.0),
            },
            PathSegment::Line {
                to: Vec2::new(4.0, 3.0),
            },
        ],
        false,
    )
}

fn with_path_track(mutate: impl FnOnce(&mut AnimDocument)) -> AnimDocument {
    let mut doc = fixture_v2();
    doc.schema_version = SCHEMA_VERSION_V8;
    doc.constraints.push(Constraint {
        id: ConstraintId::new("chain_on_path"),
        name: String::new(),
        enabled: true,
        blend: 1.0,
        kind: ConstraintKind::BonePath {
            chain: vec!["body".into(), "arm".into(), "forearm".into()],
            path: line_path(),
            spacing: 0.5,
            start: 0.0,
            mode: PathMode::default(),
        },
    });
    mutate(&mut doc);
    doc
}

fn key(time_s: f64, value: f64) -> ScalarKey {
    ScalarKey {
        time_s,
        value,
        interpolation: Interpolation::Linear,
    }
}

#[test]
fn legacy_documents_omit_path_tracks() {
    let document = fixture_v2();
    assert!(document.clips.iter().all(|clip| clip.path_tracks.is_empty()));
    let ron = document.to_ron().expect("RON serialization");
    let json = document.to_json().expect("JSON serialization");
    assert!(!ron.contains("path_tracks"), "absent tracks stay omitted");
    assert!(!json.contains("\"path_tracks\""));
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
fn v8_path_track_roundtrips_through_ron_and_json() {
    let document = with_path_track(|doc| {
        doc.clips[0].path_tracks = vec![PathTrack {
            constraint: "chain_on_path".into(),
            start: vec![key(0.0, 0.0), key(1.0, 2.5)],
            spacing: vec![ScalarKey {
                time_s: 0.0,
                value: 0.5,
                interpolation: Interpolation::Stepped,
            }],
            deform: None,
        }];
    });
    document.validate().expect("v8 path track validates");

    let ron = document.to_ron().expect("RON serialization");
    let json = document.to_json().expect("JSON serialization");
    assert!(ron.contains("path_tracks:"));
    assert!(json.contains("\"path_tracks\""));
    assert!(json.contains("\"start\""));
    assert!(json.contains("\"spacing\""));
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
fn path_tracks_require_schema_v8() {
    for version in [
        SCHEMA_VERSION_V2,
        SCHEMA_VERSION_V3,
        SCHEMA_VERSION_V4,
        SCHEMA_VERSION_V5,
        SCHEMA_VERSION_V6,
        SCHEMA_VERSION_V7,
    ] {
        let mut document = with_path_track(|doc| {
            doc.clips[0].path_tracks = vec![PathTrack {
                constraint: "chain_on_path".into(),
                start: vec![key(0.0, 0.0)],
                spacing: Vec::new(),
                deform: None,
            }];
        });
        document.schema_version = version;
        assert!(
            matches!(
                document.validate(),
                Err(ValidationError::VersionRestricted { minimum_version, .. })
                    if minimum_version == SCHEMA_VERSION_V8
            ),
            "path tracks must be rejected at v{version}"
        );
    }

    let mut v1 = with_path_track(|doc| {
        doc.clips[0].path_tracks = vec![PathTrack {
            constraint: "chain_on_path".into(),
            start: vec![key(0.0, 0.0)],
            spacing: Vec::new(),
            deform: None,
        }];
    });
    v1.schema_version = SCHEMA_VERSION;
    assert!(
        matches!(
            v1.validate(),
            Err(ValidationError::VersionRestricted { .. })
        ),
        "a v1 document rejects a v2 constraint before its path track"
    );
}

#[test]
fn path_track_channels_are_independently_optional() {
    for track in [
        PathTrack {
            constraint: "chain_on_path".into(),
            start: vec![key(0.0, 1.0)],
            spacing: Vec::new(),
            deform: None,
        },
        PathTrack {
            constraint: "chain_on_path".into(),
            start: Vec::new(),
            spacing: vec![key(0.0, 1.0)],
            deform: None,
        },
    ] {
        let document = with_path_track(|doc| doc.clips[0].path_tracks = vec![track]);
        document
            .validate()
            .expect("a single keyed channel is a valid track");
    }
}

#[test]
fn empty_path_tracks_and_duplicates_are_rejected() {
    let empty = with_path_track(|doc| {
        doc.clips[0].path_tracks = vec![PathTrack {
            constraint: "chain_on_path".into(),
            start: Vec::new(),
            spacing: Vec::new(),
            deform: None,
        }];
    });
    assert!(matches!(
        empty.validate(),
        Err(ValidationError::EmptyCollection { .. })
    ));

    let duplicate = with_path_track(|doc| {
        doc.clips[0].path_tracks = vec![
            PathTrack {
                constraint: "chain_on_path".into(),
                start: vec![key(0.0, 0.0)],
                spacing: Vec::new(),
                deform: None,
            },
            PathTrack {
                constraint: "chain_on_path".into(),
                start: vec![key(0.0, 0.0)],
                spacing: Vec::new(),
                deform: None,
            },
        ];
    });
    assert!(matches!(
        duplicate.validate(),
        Err(ValidationError::DuplicateReference { .. })
    ));

    let unknown = with_path_track(|doc| {
        doc.clips[0].path_tracks = vec![PathTrack {
            constraint: "missing".into(),
            start: vec![key(0.0, 0.0)],
            spacing: Vec::new(),
            deform: None,
        }];
    });
    assert!(matches!(
        unknown.validate(),
        Err(ValidationError::UnknownReference { .. })
    ));

    let not_a_path = with_path_track(|doc| {
        doc.constraints.push(Constraint {
            id: ConstraintId::new("look"),
            name: String::new(),
            enabled: true,
            blend: 1.0,
            kind: ConstraintKind::LookAt {
                node: "body".into(),
                target: Vec2::new(1.0, 0.0),
                offset_rad: 0.0,
                max_angle_rad: Some(0.5),
            },
        });
    });
    let mut not_a_path = not_a_path;
    not_a_path.clips[0].path_tracks = vec![PathTrack {
        constraint: "look".into(),
        start: vec![key(0.0, 0.0)],
        spacing: Vec::new(),
        deform: None,
    }];
    assert!(matches!(
        not_a_path.validate(),
        Err(ValidationError::InvalidValue { .. })
    ));
}

#[test]
fn path_key_times_and_spacing_are_validated() {
    let unordered = with_path_track(|doc| {
        doc.clips[0].path_tracks = vec![PathTrack {
            constraint: "chain_on_path".into(),
            start: vec![key(0.5, 0.0), key(0.25, 1.0)],
            spacing: Vec::new(),
            deform: None,
        }];
    });
    assert!(matches!(
        unordered.validate(),
        Err(ValidationError::InvalidKeys { .. })
    ));

    let outside = with_path_track(|doc| {
        doc.clips[0].path_tracks = vec![PathTrack {
            constraint: "chain_on_path".into(),
            start: Vec::new(),
            spacing: vec![key(1.5, 0.5)],
            deform: None,
        }];
    });
    assert!(matches!(
        outside.validate(),
        Err(ValidationError::InvalidValue { .. })
    ));

    for bad in [0.0, -0.5, f64::NAN, f64::INFINITY] {
        let document = with_path_track(|doc| {
            doc.clips[0].path_tracks = vec![PathTrack {
                constraint: "chain_on_path".into(),
                start: Vec::new(),
                spacing: vec![key(0.0, bad)],
                deform: None,
            }];
        });
        assert!(
            document.validate().is_err(),
            "spacing key {bad} must be rejected"
        );
    }

    let negative_start = with_path_track(|doc| {
        doc.clips[0].path_tracks = vec![PathTrack {
            constraint: "chain_on_path".into(),
            start: vec![key(0.0, -3.0)],
            spacing: Vec::new(),
            deform: None,
        }];
    });
    negative_start
        .validate()
        .expect("a negative start is a valid arc length");
}

#[test]
fn unknown_path_track_fields_are_rejected() {
    let document = with_path_track(|doc| {
        doc.clips[0].path_tracks = vec![PathTrack {
            constraint: "chain_on_path".into(),
            start: vec![key(0.0, 0.0)],
            spacing: Vec::new(),
            deform: None,
        }];
    });
    let json = document.to_json().expect("JSON serialization");
    let broken = json.replace("\"spacing\": []", "\"spacing\": [], \"position\": []");
    assert_ne!(broken, json);
    assert!(matches!(
        AnimDocument::from_json(&broken),
        Err(ContractError::JsonParse(_))
    ));
}
