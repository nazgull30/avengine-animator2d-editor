//! Contract tests for the `bone_path` constraint (schema v2).

use avengine_animator_schema::{
    AnimDocument, Constraint, ConstraintId, ConstraintKind, PathMode, PathSegment, PathSpec,
    ValidationError, Vec2,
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

fn bone_path_kind() -> ConstraintKind {
    ConstraintKind::BonePath {
        chain: vec!["body".into(), "arm".into(), "forearm".into()],
        path: line_path(),
        spacing: 0.5,
        start: 0.0,
        mode: Default::default(),
    }
}

fn push(doc: &mut AnimDocument, id: &str, kind: ConstraintKind) {
    doc.constraints.push(Constraint {
        id: ConstraintId::new(id),
        name: String::new(),
        enabled: true,
        blend: 1.0,
        kind,
    });
}

fn with_bone_path(mutate: impl FnOnce(&mut ConstraintKind)) -> AnimDocument {
    let mut doc = fixture_v2();
    let mut kind = bone_path_kind();
    mutate(&mut kind);
    push(&mut doc, "chain_on_path", kind);
    doc
}

#[test]
fn valid_bone_path_validates_and_roundtrips() {
    let doc = with_bone_path(|_| {});
    doc.validate().expect("bone_path constraint is valid");

    let json = doc.to_json().expect("JSON serialization");
    let re_json = AnimDocument::from_json(&json).expect("JSON roundtrip");
    assert_eq!(doc, re_json);

    let ron = doc.to_ron().expect("RON serialization");
    let re_ron = AnimDocument::from_ron(&ron).expect("RON roundtrip");
    assert_eq!(doc, re_ron);

    assert!(json.contains("\"bone_path\""));
    assert!(json.contains("\"closed\": true") || json.contains("\"closed\": false"));
}

#[test]
fn v1_rejects_bone_path() {
    let mut doc = AnimDocument::from_ron(include_str!("fixtures/rig_v1.ron"))
        .expect("v1 fixture parses and validates");
    push(&mut doc, "chain_on_path", bone_path_kind());
    assert_eq!(
        doc.validate(),
        Err(ValidationError::VersionRestricted {
            path: format!("constraints[{}].kind", doc.constraints.len() - 1),
            feature: "bone_path constraint",
            minimum_version: 2,
            found_version: 1,
        })
    );
}

#[test]
fn rejects_empty_chain() {
    let doc = with_bone_path(|kind| {
        if let ConstraintKind::BonePath { chain, .. } = kind {
            chain.clear();
        }
    });
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::EmptyCollection { path }) if path.ends_with(".kind.chain")
    ));
}

#[test]
fn rejects_over_long_chain() {
    let doc = with_bone_path(|kind| {
        if let ConstraintKind::BonePath { chain, .. } = kind {
            *chain = vec!["body".into(); avengine_animator_schema::MAX_BONE_PATH_CHAIN + 1];
        }
    });
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::InvalidValue { path, .. }) if path.ends_with(".kind.chain")
    ));
}

#[test]
fn rejects_unknown_chain_node() {
    let doc = with_bone_path(|kind| {
        if let ConstraintKind::BonePath { chain, .. } = kind {
            chain[1] = "missing".into();
        }
    });
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::UnknownReference { kind: "node", .. })
    ));
}

#[test]
fn rejects_duplicate_chain_node() {
    let doc = with_bone_path(|kind| {
        if let ConstraintKind::BonePath { chain, .. } = kind {
            chain[2] = "arm".into();
        }
    });
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::DuplicateReference { kind: "node", .. })
    ));
}

#[test]
fn rejects_chain_that_is_not_contiguous() {
    let doc = with_bone_path(|kind| {
        if let ConstraintKind::BonePath { chain, .. } = kind {
            chain[2] = "ik_target".into();
        }
    });
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::InvalidValue { path, message })
            if path.ends_with(".kind.chain[2]") && message.contains("contiguous")
    ));
}

#[test]
fn rejects_non_positive_or_non_finite_spacing() {
    for spacing in [0.0, -0.5, f64::INFINITY, f64::NAN] {
        let doc = with_bone_path(|kind| {
            if let ConstraintKind::BonePath { spacing: field, .. } = kind {
                *field = spacing;
            }
        });
        assert!(
            doc.validate().is_err(),
            "spacing {spacing} must be rejected"
        );
    }
    for start in [f64::INFINITY, f64::NAN] {
        let doc = with_bone_path(|kind| {
            if let ConstraintKind::BonePath { start: field, .. } = kind {
                *field = start;
            }
        });
        assert!(doc.validate().is_err(), "start {start} must be rejected");
    }
    // A negative start is authored intent: an open path clamps it to the first
    // point and a closed path wraps it.
    let doc = with_bone_path(|kind| {
        if let ConstraintKind::BonePath { start: field, .. } = kind {
            *field = -2.5;
        }
    });
    doc.validate().expect("a negative start is legal");
}

#[test]
fn rejects_empty_and_non_finite_paths() {
    let doc = with_bone_path(|kind| {
        if let ConstraintKind::BonePath { path, .. } = kind {
            path.segments.clear();
        }
    });
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::EmptyCollection { path }) if path.ends_with(".kind.path.segments")
    ));

    let doc = with_bone_path(|kind| {
        if let ConstraintKind::BonePath { path, .. } = kind {
            path.start = Vec2::new(f64::NAN, 0.0);
        }
    });
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::InvalidNumber { path }) if path.ends_with(".kind.path.start.x")
    ));

    let doc = with_bone_path(|kind| {
        if let ConstraintKind::BonePath { path, .. } = kind {
            path.segments[1] = PathSegment::Line {
                to: Vec2::new(f64::INFINITY, 0.0),
            };
        }
    });
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::InvalidNumber { path }) if path.ends_with(".kind.path.segments[1]")
    ));
}

#[test]
fn rejects_path_that_collapses_to_a_point() {
    let doc = with_bone_path(|kind| {
        if let ConstraintKind::BonePath { path, .. } = kind {
            *path = PathSpec::new(
                Vec2::new(1.0, 2.0),
                vec![
                    PathSegment::Line {
                        to: Vec2::new(1.0, 2.0),
                    },
                    PathSegment::Cubic {
                        control1: Vec2::new(1.0, 2.0),
                        control2: Vec2::new(1.0, 2.0),
                        to: Vec2::new(1.0, 2.0),
                    },
                ],
                true,
            );
        }
    });
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::InvalidValue { path, message })
            if path.ends_with(".kind.path.segments") && message.contains("collapses")
    ));
}

#[test]
fn keeps_a_cubic_that_returns_to_its_start() {
    // Endpoints coincide but the control points do not, so the curve has a
    // real arc length and must stay valid.
    let doc = with_bone_path(|kind| {
        if let ConstraintKind::BonePath { path, .. } = kind {
            *path = PathSpec::new(
                Vec2::ZERO,
                vec![PathSegment::Cubic {
                    control1: Vec2::new(2.0, 3.0),
                    control2: Vec2::new(-2.0, 3.0),
                    to: Vec2::ZERO,
                }],
                true,
            );
        }
    });
    doc.validate()
        .expect("a bulging closed cubic is a valid path");
}

#[test]
fn path_spec_roundtrips_as_json() {
    let spec = PathSpec::new(
        Vec2::new(1.0, 2.0),
        vec![
            PathSegment::Line {
                to: Vec2::new(3.0, 2.0),
            },
            PathSegment::Cubic {
                control1: Vec2::new(4.0, 2.0),
                control2: Vec2::new(5.0, 3.0),
                to: Vec2::new(6.0, 3.0),
            },
        ],
        true,
    );
    let json = serde_json::to_string(&spec).expect("serialize");
    let parsed: PathSpec = serde_json::from_str(&json).expect("parse");
    assert_eq!(parsed, spec);
    assert!(json.contains("\"kind\":\"cubic\""), "{json}");
    assert!(parsed.moves());
}

#[test]
fn chain_scale_mode_is_opt_in_and_stays_on_v2() {
    let default = with_bone_path(|_| {});
    default.validate().expect("default mode validates");
    let default_json = default.to_json().expect("JSON serialization");
    assert!(!default_json.contains("chain_scale"), "{default_json}");
    assert!(
        !default_json.contains("\"mode\":\"tangent\""),
        "the default tangent mode must stay off the wire: {default_json}"
    );

    let scaled = with_bone_path(|kind| {
        if let ConstraintKind::BonePath { mode, .. } = kind {
            *mode = PathMode::ChainScale;
        }
    });
    scaled.validate().expect("chain-scale mode validates");
    assert_eq!(scaled.schema_version, 2, "the mode adds no schema version");
    let json = scaled.to_json().expect("JSON serialization");
    assert!(json.contains("chain_scale"), "{json}");
    assert_eq!(
        AnimDocument::from_json(&json).expect("JSON roundtrip"),
        scaled
    );
    let ron = scaled.to_ron().expect("RON serialization");
    assert!(ron.contains("chain_scale"), "{ron}");
    assert_eq!(
        AnimDocument::from_ron(&ron).expect("RON roundtrip"),
        scaled
    );
}
