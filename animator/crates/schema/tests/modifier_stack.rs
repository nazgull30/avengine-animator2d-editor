//! Contract tests for the v1-preserving modifier-stack extensions (schema v2).

use avengine_animator_schema::{
    AnimDocument, Constraint, ConstraintId, ConstraintKind, ContractError, CopyCoefficients,
    FootLockWindow, InfluenceTrack, Interpolation, PathSegment, PathSpec, SCHEMA_VERSION_V7,
    ScalarKey, SpringHistory,
    SpringSample, Vec2, ValidationError,
};

const FIXTURE_V1_RON: &str = include_str!("fixtures/rig_v1.ron");
const FIXTURE_V2_RON: &str = include_str!("fixtures/rig_v2.ron");
const FIXTURE_V2_JSON: &str = include_str!("fixtures/rig_v2.json");

fn fixture_v1() -> AnimDocument {
    AnimDocument::from_ron(FIXTURE_V1_RON).expect("v1 fixture parses and validates")
}

fn fixture_v2() -> AnimDocument {
    AnimDocument::from_ron(FIXTURE_V2_RON).expect("v2 fixture parses and validates")
}

fn scalar(time_s: f64, value: f64) -> ScalarKey {
    ScalarKey {
        time_s,
        value,
        interpolation: Interpolation::Linear,
    }
}

fn v2_kind_samples() -> Vec<(&'static str, ConstraintKind)> {
    vec![
        (
            "look_at constraint",
            ConstraintKind::LookAt {
                node: "arm".into(),
                target: Vec2::new(1.5, 0.5),
                offset_rad: 0.0,
                max_angle_rad: None,
            },
        ),
        (
            "rotation_limit constraint",
            ConstraintKind::RotationLimit {
                node: "arm".into(),
                min_rad: -1.0,
                max_rad: 1.0,
            },
        ),
        (
            "spring_bone constraint",
            ConstraintKind::SpringBone {
                node: "forearm".into(),
                stiffness: 10.0,
                damping: 0.5,
                mass: 1.0,
                gravity: Vec2::new(0.0, -9.8),
                max_offset: 0.5,
                history: SpringHistory {
                    capacity: 2,
                    samples: Vec::new(),
                },
            },
        ),
        (
            "foot_lock constraint",
            ConstraintKind::FootLock {
                node: "forearm".into(),
                anchor: Vec2::new(1.2, 0.0),
                windows: vec![FootLockWindow {
                    start_s: 0.0,
                    end_s: 0.5,
                }],
            },
        ),
        (
            "two_bone_ik constraint",
            ConstraintKind::TwoBoneIk {
                root: "body".into(),
                mid: "arm".into(),
                tip: "forearm".into(),
                target: "ik_target".into(),
                pole: None,
                stretch_limit: None,
                squash_limit: None,
            },
        ),
        (
            "copy_transform constraint",
            ConstraintKind::CopyTransform {
                source: "body".into(),
                target: "ik_target".into(),
                coefficients: CopyCoefficients::default(),
            },
        ),
        (
            "bone_path constraint",
            ConstraintKind::BonePath {
                chain: vec!["body".into(), "arm".into(), "forearm".into()],
                path: PathSpec::new(
                    Vec2::ZERO,
                    vec![PathSegment::Line {
                        to: Vec2::new(3.0, 0.0),
                    }],
                    false,
                ),
                spacing: 0.5,
                start: 0.0,
                mode: Default::default(),
            },
        ),
    ]
}

fn push_v2_constraint(doc: &mut AnimDocument, id: &str, kind: ConstraintKind) {
    doc.constraints.push(Constraint {
        id: ConstraintId::new(id),
        name: String::new(),
        enabled: true,
        blend: 1.0,
        kind,
    });
}

#[test]
fn v2_fixture_roundtrips_ron_and_json() {
    let doc = fixture_v2();
    assert_eq!(doc.schema_version, 2);
    assert_eq!(doc.name, "modifier_stack_v2");

    doc.validate().expect("v2 fixture validates");

    let ron = doc.to_ron().expect("RON serialization");
    let re_ron = AnimDocument::from_ron(&ron).expect("RON roundtrip");
    assert_eq!(doc, re_ron);

    let json = doc.to_json().expect("JSON serialization");
    let re_json = AnimDocument::from_json(&json).expect("JSON roundtrip");
    assert_eq!(doc, re_json);

    let json_from_ron = AnimDocument::from_json(&doc.to_json().expect("json"))
        .expect("json roundtrip of RON fixture");
    assert_eq!(doc, json_from_ron);
}

#[test]
fn v2_json_fixture_matches_ron_fixture_and_is_stable() {
    let from_json = AnimDocument::from_json(FIXTURE_V2_JSON).expect("v2 JSON fixture validates");
    assert_eq!(from_json, fixture_v2());
    assert_eq!(
        from_json
            .to_json()
            .expect("stable JSON serialization")
            .trim_end(),
        FIXTURE_V2_JSON.trim_end(),
        "the committed v2 JSON fixture must stay the canonical emission"
    );
}

#[test]
fn v2_json_fixture_covers_every_extension_kind() {
    for tag in [
        "\"look_at\"",
        "\"rotation_limit\"",
        "\"spring_bone\"",
        "\"foot_lock\"",
        "\"two_bone_ik\"",
        "\"copy_transform\"",
        "\"influence_tracks\"",
    ] {
        assert!(
            FIXTURE_V2_JSON.contains(tag),
            "v2 JSON fixture must exercise {tag}"
        );
    }
}

#[test]
fn v2_fixture_keeps_legacy_kinds_and_ordered_stack() {
    let doc = fixture_v2();
    let ids: Vec<&str> = doc.constraints.iter().map(|c| c.id.as_str()).collect();
    assert_eq!(
        ids,
        vec![
            "upper_ik",
            "target_follow",
            "aim",
            "arm_limit",
            "arm_spring",
            "foot_pin",
            "arm_two_bone",
            "body_copy"
        ],
        "constraint array order is the evaluation order"
    );
    assert!(matches!(doc.constraints[0].kind, ConstraintKind::Ik { .. }));
    assert!(matches!(
        doc.constraints[1].kind,
        ConstraintKind::Transform { .. }
    ));
}

#[test]
fn blend_defaults_to_one_when_omitted() {
    let without_blend = FIXTURE_V1_RON.replace("            blend: 1.0,\n", "");
    assert_ne!(without_blend, FIXTURE_V1_RON, "fixture must contain blend");
    let doc = AnimDocument::from_ron(&without_blend).expect("blend is optional");
    assert_eq!(doc.constraints[0].blend, 1.0);
    assert_eq!(
        doc.constraints[1].blend, 0.5,
        "explicit blend values are preserved"
    );
}

#[test]
fn blend_is_always_emitted() {
    let doc = fixture_v1();
    let ron = doc.to_ron().expect("RON serialization");
    assert!(ron.contains("blend:"));
    let json = doc.to_json().expect("JSON serialization");
    assert!(json.contains("\"blend\""));
}

#[test]
fn v1_serialization_omits_v2_fields() {
    let doc = fixture_v1();
    let json = doc.to_json().expect("JSON serialization");
    for tag in [
        "\"influence_tracks\"",
        "\"look_at\"",
        "\"rotation_limit\"",
        "\"spring_bone\"",
        "\"foot_lock\"",
        "\"two_bone_ik\"",
        "\"copy_transform\"",
    ] {
        assert!(
            !json.contains(tag),
            "v1 output must not gain {tag} when unused"
        );
    }
    let ron = doc.to_ron().expect("RON serialization");
    assert!(!ron.contains("influence_tracks"));
    assert!(
        !ron.contains("spring_bone"),
        "v1 output must stay free of extension kinds"
    );
}

#[test]
fn v1_rejects_every_v2_constraint_kind() {
    for (feature, kind) in v2_kind_samples() {
        let mut doc = fixture_v1();
        push_v2_constraint(&mut doc, "extension", kind);
        assert_eq!(
            doc.validate(),
            Err(ValidationError::VersionRestricted {
                path: "constraints[2].kind".to_owned(),
                feature,
                minimum_version: 2,
                found_version: 1,
            }),
            "{feature} must require schema_version 2"
        );
    }
}

#[test]
fn v1_rejects_influence_tracks() {
    let mut doc = fixture_v1();
    doc.clips[0].influence_tracks.push(InfluenceTrack {
        constraint: ConstraintId::new("upper_ik"),
        keys: vec![scalar(0.0, 1.0)],
    });
    let error = doc
        .validate()
        .expect_err("v1 cannot carry influence tracks");
    assert!(
        matches!(
            error,
            ValidationError::VersionRestricted {
                feature: "clip influence_tracks",
                minimum_version: 2,
                found_version: 1,
                ..
            }
        ),
        "unexpected error {error:?}"
    );
}

#[test]
fn version_restriction_message_names_the_required_version() {
    let mut doc = fixture_v1();
    push_v2_constraint(
        &mut doc,
        "extension",
        ConstraintKind::RotationLimit {
            node: "arm".into(),
            min_rad: -1.0,
            max_rad: 1.0,
        },
    );
    let error = doc.validate().expect_err("v1 rejects rotation_limit");
    let message = error.to_string();
    assert!(message.contains("requires schema_version 2"), "{message}");
    assert!(message.contains("document declares 1"), "{message}");
}

#[test]
fn rejects_an_unknown_schema_version() {
    let mut doc = fixture_v2();
    doc.schema_version = SCHEMA_VERSION_V7 + 1;
    assert_eq!(
        doc.validate(),
        Err(ValidationError::UnsupportedVersion {
            found: SCHEMA_VERSION_V7 + 1,
            supported: SCHEMA_VERSION_V7
        })
    );
}

#[test]
fn v2_rejects_duplicate_constraint_ids() {
    let mut doc = fixture_v2();
    doc.constraints[2].id = ConstraintId::new("arm_limit");
    assert_eq!(
        doc.validate(),
        Err(ValidationError::DuplicateId {
            kind: "constraint",
            id: "arm_limit".to_owned()
        })
    );
}

#[test]
fn rejects_unknown_look_at_node() {
    let mut doc = fixture_v2();
    doc.constraints[2].kind = ConstraintKind::LookAt {
        node: "missing".into(),
        target: Vec2::new(0.0, 0.0),
        offset_rad: 0.0,
        max_angle_rad: None,
    };
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::UnknownReference { kind: "node", .. })
    ));
}

#[test]
fn rejects_inverted_rotation_limit() {
    let mut doc = fixture_v2();
    doc.constraints[3].kind = ConstraintKind::RotationLimit {
        node: "arm".into(),
        min_rad: 1.0,
        max_rad: -1.0,
    };
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::InvalidValue { path, .. }) if path.ends_with(".min_rad")
    ));
}

#[test]
fn rejects_rotation_limit_wider_than_a_turn() {
    let mut doc = fixture_v2();
    doc.constraints[3].kind = ConstraintKind::RotationLimit {
        node: "arm".into(),
        min_rad: -4.0,
        max_rad: 4.0,
    };
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::InvalidValue { path, .. }) if path.ends_with(".max_rad")
    ));
}

#[test]
fn rejects_spring_history_over_capacity() {
    let mut doc = fixture_v2();
    doc.constraints[4].kind = ConstraintKind::SpringBone {
        node: "forearm".into(),
        stiffness: 10.0,
        damping: 0.5,
        mass: 1.0,
        gravity: Vec2::new(0.0, -9.8),
        max_offset: 0.5,
        history: SpringHistory {
            capacity: 1,
            samples: vec![
                SpringSample {
                    time_s: 0.0,
                    offset: Vec2::ZERO,
                    velocity: Vec2::ZERO,
                },
                SpringSample {
                    time_s: 0.5,
                    offset: Vec2::ZERO,
                    velocity: Vec2::ZERO,
                },
            ],
        },
    };
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::InvalidValue { path, .. }) if path.ends_with(".samples")
    ));
}

#[test]
fn rejects_unbounded_spring_history_capacity() {
    for capacity in [0, 257] {
        let mut doc = fixture_v2();
        if let ConstraintKind::SpringBone { history, .. } = &mut doc.constraints[4].kind {
            history.capacity = capacity;
        }
        assert!(
            matches!(
                doc.validate(),
                Err(ValidationError::InvalidValue { ref path, .. }) if path.ends_with(".capacity")
            ),
            "capacity {capacity} must be rejected"
        );
    }
}

#[test]
fn rejects_unsorted_spring_samples() {
    let mut doc = fixture_v2();
    if let ConstraintKind::SpringBone { history, .. } = &mut doc.constraints[4].kind {
        history.samples[1].time_s = 0.0;
    }
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::InvalidKeys { path, .. }) if path.ends_with(".samples[1]")
    ));
}

#[test]
fn rejects_non_positive_or_non_finite_spring_mass() {
    for mass in [0.0, -1.0, f64::NAN, f64::INFINITY] {
        let mut doc = fixture_v2();
        if let ConstraintKind::SpringBone { mass: value, .. } = &mut doc.constraints[4].kind {
            *value = mass;
        }
        assert!(
            matches!(
                doc.validate(),
                Err(ValidationError::InvalidValue { ref path, .. })
                    | Err(ValidationError::InvalidNumber { ref path })
                    if path.ends_with(".mass")
            ),
            "mass {mass} must be rejected"
        );
    }
}

#[test]
fn legacy_spring_documents_default_to_unit_mass_and_round_trip() {
    // The committed v2 fixture predates the `mass` field, so every consumer
    // that parses it already exercises the legacy shape.
    let doc = fixture_v2();
    let Some(ConstraintKind::SpringBone { mass, .. }) = doc
        .constraints
        .iter()
        .map(|constraint| &constraint.kind)
        .find(|kind| matches!(kind, ConstraintKind::SpringBone { .. }))
    else {
        panic!("v2 fixture keeps its spring_bone constraint");
    };
    assert_eq!(*mass, 1.0);

    // A unit mass is omitted on the wire, so the canonical fixture emission is
    // unchanged and a reparse still yields the same document.
    let json = doc.to_json().expect("serialize");
    assert!(!json.contains("\"mass\""));
    assert_eq!(AnimDocument::from_json(&json).expect("reparse"), doc);
    let ron = doc.to_ron().expect("serialize");
    assert_eq!(AnimDocument::from_ron(&ron).expect("reparse"), doc);
}

#[test]
fn non_unit_spring_mass_is_emitted_and_round_trips() {
    let mut doc = fixture_v2();
    if let ConstraintKind::SpringBone { mass, .. } = &mut doc.constraints[4].kind {
        *mass = 2.5;
    }
    doc.validate().expect("positive mass validates");

    let json = doc.to_json().expect("serialize");
    assert!(json.contains("\"mass\""));
    assert_eq!(AnimDocument::from_json(&json).expect("reparse"), doc);
    let ron = doc.to_ron().expect("serialize");
    assert_eq!(AnimDocument::from_ron(&ron).expect("reparse"), doc);
}

#[test]
fn rejects_empty_foot_lock_windows() {
    let mut doc = fixture_v2();
    doc.constraints[5].kind = ConstraintKind::FootLock {
        node: "forearm".into(),
        anchor: Vec2::new(1.2, 0.0),
        windows: Vec::new(),
    };
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::EmptyCollection { path }) if path.ends_with(".windows")
    ));
}

#[test]
fn rejects_overlapping_foot_lock_windows() {
    let mut doc = fixture_v2();
    doc.constraints[5].kind = ConstraintKind::FootLock {
        node: "forearm".into(),
        anchor: Vec2::new(1.2, 0.0),
        windows: vec![
            FootLockWindow {
                start_s: 0.0,
                end_s: 0.6,
            },
            FootLockWindow {
                start_s: 0.5,
                end_s: 0.9,
            },
        ],
    };
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::InvalidKeys { path, .. }) if path.ends_with(".windows[1].start_s")
    ));
}

#[test]
fn rejects_foot_lock_window_past_the_longest_clip() {
    let mut doc = fixture_v2();
    doc.constraints[5].kind = ConstraintKind::FootLock {
        node: "forearm".into(),
        anchor: Vec2::new(1.2, 0.0),
        windows: vec![FootLockWindow {
            start_s: 0.0,
            end_s: 1.5,
        }],
    };
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::InvalidValue { path, .. }) if path.ends_with(".windows[0].end_s")
    ));
}

#[test]
fn rejects_two_bone_chain_that_is_not_contiguous() {
    let mut doc = fixture_v2();
    doc.constraints[6].kind = ConstraintKind::TwoBoneIk {
        root: "body".into(),
        mid: "arm".into(),
        tip: "ik_target".into(),
        target: "root".into(),
        pole: None,
        stretch_limit: None,
        squash_limit: None,
    };
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::InvalidValue { path, .. }) if path.ends_with(".kind.tip")
    ));
}

#[test]
fn rejects_two_bone_target_inside_the_chain() {
    let mut doc = fixture_v2();
    doc.constraints[6].kind = ConstraintKind::TwoBoneIk {
        root: "body".into(),
        mid: "arm".into(),
        tip: "forearm".into(),
        target: "arm".into(),
        pole: None,
        stretch_limit: None,
        squash_limit: None,
    };
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::InvalidValue { path, .. }) if path.ends_with(".kind.target")
    ));
}

#[test]
fn rejects_negative_two_bone_stretch_limit() {
    let mut doc = fixture_v2();
    if let ConstraintKind::TwoBoneIk { stretch_limit, .. } = &mut doc.constraints[6].kind {
        *stretch_limit = Some(-0.1);
    }
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::InvalidValue { path, .. }) if path.ends_with(".kind.stretch_limit")
    ));
}

#[test]
fn rejects_two_bone_squash_limit_out_of_range() {
    for value in [1.0, -0.1, f64::NAN] {
        let mut doc = fixture_v2();
        if let ConstraintKind::TwoBoneIk { squash_limit, .. } = &mut doc.constraints[6].kind {
            *squash_limit = Some(value);
        }
        assert!(
            doc.validate().is_err(),
            "squash_limit {value} must be rejected"
        );
    }
}

#[test]
fn rejects_copy_transform_onto_its_source() {
    let mut doc = fixture_v2();
    doc.constraints[7].kind = ConstraintKind::CopyTransform {
        source: "body".into(),
        target: "body".into(),
        coefficients: CopyCoefficients::default(),
    };
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::InvalidValue { path, .. }) if path.ends_with(".kind.target")
    ));
}

#[test]
fn rejects_copy_coefficient_out_of_range() {
    let mut doc = fixture_v2();
    if let ConstraintKind::CopyTransform { coefficients, .. } = &mut doc.constraints[7].kind {
        coefficients.translation_y = 1.5;
    }
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::InvalidValue { path, .. }) if path.ends_with(".translation_y")
    ));
}

#[test]
fn rejects_influence_track_for_unknown_constraint() {
    let mut doc = fixture_v2();
    doc.clips[0].influence_tracks[0].constraint = ConstraintId::new("missing");
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::UnknownReference {
            kind: "constraint",
            ..
        })
    ));
}

#[test]
fn rejects_duplicate_influence_track_for_one_constraint() {
    let mut doc = fixture_v2();
    let duplicate = doc.clips[0].influence_tracks[0].clone();
    doc.clips[0].influence_tracks.push(duplicate);
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::DuplicateReference {
            kind: "constraint",
            ..
        })
    ));
}

#[test]
fn rejects_influence_value_outside_zero_one() {
    let mut doc = fixture_v2();
    doc.clips[0].influence_tracks[0].keys[1].value = 1.5;
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::InvalidValue { path, .. }) if path.ends_with(".keys[1].value")
    ));
}

#[test]
fn rejects_influence_key_past_clip_duration() {
    let mut doc = fixture_v2();
    doc.clips[0].influence_tracks[0].keys[2].time_s = 1.5;
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::InvalidValue { path, .. }) if path.ends_with(".keys[2].time_s")
    ));
}

#[test]
fn rejects_unsorted_influence_keys() {
    let mut doc = fixture_v2();
    doc.clips[0].influence_tracks[0].keys[2].time_s = 0.25;
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::InvalidKeys { path, .. }) if path.ends_with(".keys[2]")
    ));
}

#[test]
fn rejects_empty_influence_track_keys() {
    let mut doc = fixture_v2();
    doc.clips[0].influence_tracks[0].keys.clear();
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::EmptyCollection { path }) if path.ends_with(".keys")
    ));
}

#[test]
fn rejects_v2_extension_at_parse_time_when_declared_v1() {
    let mut doc = fixture_v2();
    doc.schema_version = 1;
    let ron = doc.to_ron().expect("serialize");
    assert!(matches!(
        AnimDocument::from_ron(&ron),
        Err(ContractError::Validation(
            ValidationError::VersionRestricted { .. }
        ))
    ));
    let json = doc.to_json().expect("serialize");
    assert!(matches!(
        AnimDocument::from_json(&json),
        Err(ContractError::Validation(
            ValidationError::VersionRestricted { .. }
        ))
    ));
}

#[test]
fn spring_history_is_bounded_random_access() {
    let doc = fixture_v2();
    let ConstraintKind::SpringBone { history, .. } = &doc.constraints[4].kind else {
        panic!("fixture must carry a spring_bone constraint");
    };
    assert_eq!(history.samples.len(), 2);
    assert_eq!(history.sample(0).map(|s| s.time_s), Some(0.0));
    assert_eq!(history.sample(1).map(|s| s.time_s), Some(0.5));
    assert!(history.sample(2).is_none());
    assert!(history.samples.len() <= history.capacity as usize);
}

#[test]
fn v2_allows_zero_coefficients_and_optional_look_at_clamp() {
    let mut doc = fixture_v2();
    doc.constraints[2].kind = ConstraintKind::LookAt {
        node: "arm".into(),
        target: Vec2::new(0.0, 1.0),
        offset_rad: -0.5,
        max_angle_rad: None,
    };
    doc.constraints[7].kind = ConstraintKind::CopyTransform {
        source: "body".into(),
        target: "ik_target".into(),
        coefficients: CopyCoefficients {
            translation_x: 0.0,
            translation_y: 0.0,
            rotation: 0.0,
            scale_x: 0.0,
            scale_y: 0.0,
        },
    };
    doc.validate()
        .expect("zero coefficients and absent clamp are valid");
}
