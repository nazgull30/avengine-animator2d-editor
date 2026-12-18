//! Sparse path knot and handle deformation keys (schema v8).
//!
//! A path track may carry an optional `deform` block that displaces individual
//! authored points of the curve. The block is part of the v8 keyed path track:
//! it is skipped while absent, so every document without one keeps its exact RON
//! and JSON bytes, and validation pins the sparse point indices to the exact
//! topology they were authored against.

use avengine_animator_schema::{
    AnimDocument, Constraint, ConstraintId, ConstraintKind, ContractError, Interpolation,
    PathDeform, PathDeformKey, PathMode, PathPointOffset, PathSegment, PathSpec,
    PathTopologyBinding, PathTrack, SCHEMA_VERSION_V2, SCHEMA_VERSION_V3, SCHEMA_VERSION_V4,
    SCHEMA_VERSION_V5, SCHEMA_VERSION_V6, SCHEMA_VERSION_V7, SCHEMA_VERSION_V8, ScalarKey,
    ValidationError, Vec2, WeightedPathPoint, WeightedPathSegment, WeightedPathSpec,
};

const FIXTURE_V2_RON: &str = include_str!("fixtures/rig_v2.ron");

fn fixture_v2() -> AnimDocument {
    AnimDocument::from_ron(FIXTURE_V2_RON).expect("v2 fixture parses and validates")
}

fn corner_path() -> PathSpec {
    PathSpec::new(
        Vec2::ZERO,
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

fn weighted_line() -> WeightedPathSpec {
    WeightedPathSpec::new(
        WeightedPathPoint::free(Vec2::ZERO),
        vec![WeightedPathSegment::Line {
            to: WeightedPathPoint::free(Vec2::new(4.0, 0.0)),
        }],
        false,
    )
}

fn topology(points: Vec<Vec2>, closed: bool) -> PathTopologyBinding {
    PathTopologyBinding { points, closed }
}

fn deform_key(time_s: f64, offsets: Vec<(u16, Vec2)>) -> PathDeformKey {
    PathDeformKey {
        time_s,
        offsets: offsets
            .into_iter()
            .map(|(point, offset)| PathPointOffset { point, offset })
            .collect(),
        interpolation: Interpolation::Linear,
    }
}

fn track(constraint: &str, deform: Option<PathDeform>) -> PathTrack {
    PathTrack {
        constraint: ConstraintId::new(constraint),
        start: Vec::new(),
        spacing: Vec::new(),
        deform,
    }
}

/// Fixture with one `bone_path` constraint over the corner path.
fn with_bone_path(mutate: impl FnOnce(&mut AnimDocument)) -> AnimDocument {
    let mut document = fixture_v2();
    document.schema_version = SCHEMA_VERSION_V8;
    document.constraints.push(Constraint {
        id: ConstraintId::new("chain_on_path"),
        name: String::new(),
        enabled: true,
        blend: 1.0,
        kind: ConstraintKind::BonePath {
            chain: vec!["body".into(), "arm".into(), "forearm".into()],
            path: corner_path(),
            spacing: 0.5,
            start: 0.0,
            mode: PathMode::default(),
        },
    });
    mutate(&mut document);
    document
}

/// Fixture with one `weighted_path` constraint over a single line.
fn with_weighted_path(mutate: impl FnOnce(&mut AnimDocument)) -> AnimDocument {
    let mut document = fixture_v2();
    document.schema_version = SCHEMA_VERSION_V8;
    document.constraints.push(Constraint {
        id: ConstraintId::new("chain_on_weighted_path"),
        name: String::new(),
        enabled: true,
        blend: 1.0,
        kind: ConstraintKind::WeightedPath {
            chain: vec!["body".into(), "arm".into(), "forearm".into()],
            path: weighted_line(),
            spacing: 0.5,
            start: 0.0,
            mode: PathMode::default(),
        },
    });
    mutate(&mut document);
    document
}

fn corner_deform() -> PathDeform {
    PathDeform {
        topology: topology(
            vec![Vec2::ZERO, Vec2::new(4.0, 0.0), Vec2::new(4.0, 3.0)],
            false,
        ),
        keys: vec![
            deform_key(0.0, vec![(1, Vec2::new(0.0, 2.0))]),
            deform_key(1.0, vec![(1, Vec2::ZERO)]),
        ],
    }
}

#[test]
fn legacy_documents_omit_path_deformation() {
    let document = fixture_v2();
    let ron = document.to_ron().expect("RON serialization");
    let json = document.to_json().expect("JSON serialization");
    assert!(!ron.contains("deform"), "absent deformation stays omitted");
    assert!(!json.contains("\"deform\""));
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
fn path_deformation_roundtrips_through_ron_and_json() {
    for document in [
        with_bone_path(|doc| {
            doc.clips[0].path_tracks = vec![track("chain_on_path", Some(corner_deform()))];
        }),
        with_weighted_path(|doc| {
            doc.clips[0].path_tracks = vec![track(
                "chain_on_weighted_path",
                Some(PathDeform {
                    topology: topology(vec![Vec2::ZERO, Vec2::new(4.0, 0.0)], false),
                    keys: vec![deform_key(0.0, vec![(0, Vec2::new(0.0, 1.0))])],
                }),
            )];
        }),
    ] {
        document
            .validate()
            .expect("a keyed deformation track validates");
        let ron = document.to_ron().expect("RON serialization");
        let json = document.to_json().expect("JSON serialization");
        assert!(ron.contains("deform:"));
        assert!(json.contains("\"deform\""));
        assert!(json.contains("\"topology\""));
        assert!(json.contains("\"offsets\""));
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
fn path_deformation_is_rejected_before_v8() {
    let mut document = with_bone_path(|doc| {
        doc.clips[0].path_tracks = vec![track("chain_on_path", Some(corner_deform()))];
    });
    assert!(document.validate().is_ok());

    for version in [
        SCHEMA_VERSION_V2,
        SCHEMA_VERSION_V3,
        SCHEMA_VERSION_V4,
        SCHEMA_VERSION_V5,
        SCHEMA_VERSION_V6,
        SCHEMA_VERSION_V7,
    ] {
        document.schema_version = version;
        assert!(
            matches!(
                document.validate(),
                Err(ValidationError::VersionRestricted { minimum_version, .. })
                    if minimum_version == SCHEMA_VERSION_V8
            ),
            "a v{version} document rejects a keyed path track"
        );
    }
}

#[test]
fn deformation_topology_must_match_the_authored_path() {
    let cases: Vec<PathTopologyBinding> = vec![
        // A reordered pair of points is a different topology claim.
        topology(
            vec![Vec2::new(4.0, 0.0), Vec2::ZERO, Vec2::new(4.0, 3.0)],
            false,
        ),
        // A moved knot invalidates the sparse indices too.
        topology(
            vec![Vec2::ZERO, Vec2::new(4.0, 1.0), Vec2::new(4.0, 3.0)],
            false,
        ),
        // One point fewer.
        topology(vec![Vec2::ZERO, Vec2::new(4.0, 0.0)], false),
        // The authored curve is open.
        topology(
            vec![Vec2::ZERO, Vec2::new(4.0, 0.0), Vec2::new(4.0, 3.0)],
            true,
        ),
    ];
    for binding in cases {
        let document = with_bone_path(|doc| {
            doc.clips[0].path_tracks = vec![track(
                "chain_on_path",
                Some(PathDeform {
                    topology: binding.clone(),
                    keys: vec![deform_key(0.0, vec![(0, Vec2::ONE)])],
                }),
            )];
        });
        assert!(
            matches!(
                document.validate(),
                Err(ValidationError::InvalidValue { .. })
            ),
            "binding {binding:?} must not validate against the authored path"
        );
    }

    let unbound = with_bone_path(|doc| {
        doc.clips[0].path_tracks = vec![track(
            "chain_on_path",
            Some(PathDeform {
                topology: topology(vec![Vec2::ZERO], false),
                keys: vec![deform_key(0.0, vec![(0, Vec2::ZERO)])],
            }),
        )];
    });
    assert!(matches!(
        unbound.validate(),
        Err(ValidationError::InvalidValue { .. })
    ));
}

#[test]
fn sparse_offsets_are_canonical_and_in_range() {
    for offsets in [
        // Duplicate point index.
        vec![(0, Vec2::ONE), (0, Vec2::ZERO)],
        // Decreasing point index.
        vec![(2, Vec2::ONE), (1, Vec2::ZERO)],
        // Index past the last authored point.
        vec![(3, Vec2::ONE)],
        // Non-finite displacement.
        vec![(0, Vec2::new(f64::NAN, 0.0))],
    ] {
        let document = with_bone_path(|doc| {
            doc.clips[0].path_tracks = vec![track(
                "chain_on_path",
                Some(PathDeform {
                    topology: corner_deform().topology,
                    keys: vec![deform_key(0.0, offsets.clone())],
                }),
            )];
        });
        assert!(
            document.validate().is_err(),
            "offsets {offsets:?} must be rejected"
        );
    }

    let empty_key = with_bone_path(|doc| {
        doc.clips[0].path_tracks = vec![track(
            "chain_on_path",
            Some(PathDeform {
                topology: corner_deform().topology,
                keys: Vec::new(),
            }),
        )];
    });
    assert!(matches!(
        empty_key.validate(),
        Err(ValidationError::EmptyCollection { .. })
    ));
}

#[test]
fn deformation_key_times_and_interpolation_are_validated() {
    for keys in [
        vec![deform_key(0.5, Vec::new()), deform_key(0.25, Vec::new())],
        vec![deform_key(1.5, Vec::new())],
        vec![deform_key(f64::NAN, Vec::new())],
        vec![PathDeformKey {
            time_s: 0.0,
            offsets: Vec::new(),
            interpolation: Interpolation::CubicBezier {
                control1: Vec2::new(1.5, 0.0),
                control2: Vec2::new(0.5, 1.0),
            },
        }],
    ] {
        let document = with_bone_path(|doc| {
            doc.clips[0].path_tracks = vec![track(
                "chain_on_path",
                Some(PathDeform {
                    topology: corner_deform().topology,
                    keys: keys.clone(),
                }),
            )];
        });
        assert!(
            document.validate().is_err(),
            "keys {keys:?} must be rejected"
        );
    }
}

#[test]
fn deformation_requires_a_path_constraint() {
    let mut document = with_bone_path(|doc| {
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
    document.clips[0].path_tracks = vec![track(
        "look",
        Some(PathDeform {
            topology: topology(vec![Vec2::ZERO], false),
            keys: vec![deform_key(0.0, Vec::new())],
        }),
    )];
    assert!(matches!(
        document.validate(),
        Err(ValidationError::InvalidValue { .. })
    ));
}

#[test]
fn unknown_deformation_fields_are_rejected() {
    let document = with_bone_path(|doc| {
        doc.clips[0].path_tracks = vec![track(
            "chain_on_path",
            Some(PathDeform {
                topology: corner_deform().topology,
                keys: vec![deform_key(0.0, vec![(0, Vec2::ONE)])],
            }),
        )];
    });
    let json = document.to_json().expect("JSON serialization");
    let broken = json.replacen(
        "\"closed\": false",
        "\"closed\": false,\n              \"scale\": 1.0",
        1,
    );
    assert_ne!(broken, json);
    assert!(matches!(
        AnimDocument::from_json(&broken),
        Err(ContractError::JsonParse(_))
    ));
}

#[test]
fn a_track_carrying_only_deformation_is_not_empty() {
    let document = with_bone_path(|doc| {
        doc.clips[0].path_tracks = vec![track("chain_on_path", Some(corner_deform()))];
    });
    let track = &document.clips[0].path_tracks[0];
    assert!(track.start.is_empty() && track.spacing.is_empty());
    assert!(!track.is_empty());
    assert!(matches!(document.validate(), Ok(())));

    let mut placement_only = track.clone();
    placement_only.deform = None;
    assert!(placement_only.is_empty());
    placement_only.spacing = vec![ScalarKey {
        time_s: 0.0,
        value: 0.5,
        interpolation: Interpolation::Linear,
    }];
    assert!(!placement_only.is_empty());
}
