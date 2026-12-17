//! Contract tests for the `weighted_path` constraint (schema v6).

use avengine_animator_schema::{
    AnimDocument, Constraint, ConstraintId, ConstraintKind, PathMode, PathPointInfluence,
    ValidationError, Vec2, WeightedPathPoint, WeightedPathSegment, WeightedPathSpec,
};

const FIXTURE_V2_RON: &str = include_str!("fixtures/rig_v2.ron");

fn fixture_v6() -> AnimDocument {
    let mut doc = AnimDocument::from_ron(FIXTURE_V2_RON).expect("v2 fixture parses and validates");
    doc.schema_version = 6;
    doc
}

fn bound(point: (f64, f64), influences: Vec<(&str, f64)>) -> WeightedPathPoint {
    WeightedPathPoint::bound(
        Vec2::new(point.0, point.1),
        influences
            .into_iter()
            .map(|(node, weight)| PathPointInfluence::new(node.into(), weight))
            .collect(),
    )
}

fn free(point: (f64, f64)) -> WeightedPathPoint {
    WeightedPathPoint::free(Vec2::new(point.0, point.1))
}

fn weighted_path() -> WeightedPathSpec {
    WeightedPathSpec::new(
        bound((0.0, 0.0), vec![("body", 0.5), ("root", 0.5)]),
        vec![
            WeightedPathSegment::Line {
                to: free((4.0, 0.0)),
            },
            WeightedPathSegment::Cubic {
                control1: free((4.0, 1.0)),
                control2: bound((3.0, 2.0), vec![("ik_target", 1.0)]),
                to: free((4.0, 3.0)),
            },
        ],
        false,
    )
}

fn weighted_kind() -> ConstraintKind {
    ConstraintKind::WeightedPath {
        chain: vec!["arm".into(), "forearm".into()],
        path: weighted_path(),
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

fn with_weighted_path(mutate: impl FnOnce(&mut ConstraintKind)) -> AnimDocument {
    let mut doc = fixture_v6();
    let mut kind = weighted_kind();
    mutate(&mut kind);
    push(&mut doc, "chain_on_weighted_path", kind);
    doc
}

fn set_point_influences(kind: &mut ConstraintKind, influences: Vec<(&str, f64)>) {
    let ConstraintKind::WeightedPath { path, .. } = kind else {
        panic!("expected weighted_path kind");
    };
    path.start = bound((0.0, 0.0), influences);
}

#[test]
fn valid_weighted_path_validates_and_roundtrips() {
    let doc = with_weighted_path(|_| {});
    doc.validate().expect("weighted_path constraint is valid");

    let json = doc.to_json().expect("JSON serialization");
    let re_json = AnimDocument::from_json(&json).expect("JSON roundtrip");
    assert_eq!(doc, re_json);
    assert!(json.contains("\"weighted_path\""));
    assert!(json.contains("\"influences\""));

    let ron = doc.to_ron().expect("RON serialization");
    let re_ron = AnimDocument::from_ron(&ron).expect("RON roundtrip");
    assert_eq!(doc, re_ron);
}

#[test]
fn older_versions_reject_weighted_path() {
    for version in 3..=5 {
        let mut doc = with_weighted_path(|_| {});
        doc.schema_version = version;
        match doc.validate() {
            Err(ValidationError::VersionRestricted {
                minimum_version,
                found_version,
                ..
            }) => {
                assert_eq!(minimum_version, 6);
                assert_eq!(found_version, version);
            }
            other => panic!("v{version} must reject weighted_path, got {other:?}"),
        }
    }
}

#[test]
fn unknown_driver_reference_is_rejected() {
    let doc = with_weighted_path(|kind| {
        set_point_influences(kind, vec![("ghost", 0.5), ("root", 0.5)]);
    });
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::UnknownReference { .. })
    ));
}

#[test]
fn duplicate_driver_reference_is_rejected() {
    let doc = with_weighted_path(|kind| {
        set_point_influences(kind, vec![("root", 0.5), ("root", 0.5)]);
    });
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::DuplicateReference { .. })
    ));
}

#[test]
fn unnormalized_weights_are_rejected() {
    let doc = with_weighted_path(|kind| {
        set_point_influences(kind, vec![("root", 0.6), ("body", 0.6)]);
    });
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::InvalidValue { .. })
    ));
}

#[test]
fn non_positive_weight_is_rejected() {
    let doc = with_weighted_path(|kind| {
        set_point_influences(kind, vec![("root", 0.0), ("body", 1.0)]);
    });
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::InvalidValue { .. })
    ));
}

#[test]
fn driver_inside_chain_is_rejected_as_a_cycle() {
    let doc = with_weighted_path(|kind| {
        set_point_influences(kind, vec![("forearm", 0.5), ("root", 0.5)]);
    });
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::InvalidValue { .. })
    ));
}

#[test]
fn driver_descended_from_chain_is_rejected_as_a_cycle() {
    let mut doc = fixture_v6();
    let mut kind = weighted_kind();
    if let ConstraintKind::WeightedPath { chain, .. } = &mut kind {
        *chain = vec!["body".into()];
    }
    set_point_influences(&mut kind, vec![("forearm", 0.5), ("root", 0.5)]);
    push(&mut doc, "chain_on_weighted_path", kind);
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::InvalidValue { .. })
    ));
}

#[test]
fn non_contiguous_chain_is_rejected() {
    let doc = with_weighted_path(|kind| {
        let ConstraintKind::WeightedPath { chain, .. } = kind else {
            panic!("expected weighted_path kind");
        };
        *chain = vec!["body".into(), "forearm".into()];
    });
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::InvalidValue { .. })
    ));
}

#[test]
fn chain_scale_mode_is_opt_in_and_stays_on_v6() {
    let default = with_weighted_path(|_| {});
    default.validate().expect("default mode validates");
    let default_json = default.to_json().expect("JSON serialization");
    assert!(!default_json.contains("chain_scale"), "{default_json}");

    let scaled = with_weighted_path(|kind| {
        if let ConstraintKind::WeightedPath { mode, .. } = kind {
            *mode = PathMode::ChainScale;
        }
    });
    scaled.validate().expect("chain-scale mode validates");
    assert_eq!(scaled.schema_version, 6, "the mode adds no schema version");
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
