//! Focused tests for modifier-stack document commands: constraint add/update/
//! move/delete by stable id, per-clip influence keys, v1→v2 upgrade, atomic
//! rollback and the wire JSON shapes.

use avengine_animator_document::{Command, DocumentStore, ErrorCode, KeyValue, TransformChannel};
use avengine_animator_runtime::{SampleRequest, sample};
use avengine_animator_schema::{
    AnimDocument, ClipId, ConstraintId, ConstraintKind, DEFAULT_BLEND, Interpolation, NodeId,
    SCHEMA_VERSION, SCHEMA_VERSION_V2, Vec2,
};
use serde_json::{Value, json};

const ORBIT_JSON: &str = include_str!("../../../editor/demo/orbit.json");

fn orbit_document() -> AnimDocument {
    AnimDocument::from_json(ORBIT_JSON).expect("orbit fixture is valid")
}

/// Orbit fixture plus a second clip so cross-clip reference cleanup is visible.
fn two_clip_document() -> AnimDocument {
    let mut document = orbit_document();
    let mut second = document.clips[0].clone();
    second.id = ClipId::from("wave2");
    second.name = "Wave copy".to_owned();
    document.clips.push(second);
    document
}

fn look_at(target: Vec2) -> ConstraintKind {
    ConstraintKind::LookAt {
        node: NodeId::from("head"),
        target,
        offset_rad: 0.0,
        max_angle_rad: Some(0.5),
    }
}

fn rotation_limit() -> ConstraintKind {
    ConstraintKind::RotationLimit {
        node: NodeId::from("head"),
        min_rad: -0.5,
        max_rad: 0.5,
    }
}

fn add_constraint(id: &str, kind: ConstraintKind) -> Command {
    Command::AddConstraint {
        id: ConstraintId::from(id),
        name: id.to_owned(),
        enabled: true,
        blend: DEFAULT_BLEND,
        kind,
    }
}

fn set_influence(
    clip: &str,
    constraint: &str,
    time_s: f64,
    value: f64,
    interpolation: Interpolation,
) -> Command {
    Command::SetInfluenceKey {
        clip: ClipId::from(clip),
        constraint: ConstraintId::from(constraint),
        time_s,
        value,
        interpolation,
    }
}

fn constraint_ids(document: &AnimDocument) -> Vec<&str> {
    document
        .constraints
        .iter()
        .map(|entry| entry.id.as_str())
        .collect()
}

fn influence_times(document: &AnimDocument, clip: &str, constraint: &str) -> Vec<f64> {
    let clip = document
        .clips
        .iter()
        .find(|entry| entry.id.as_str() == clip)
        .expect("clip exists");
    let Some(track) = clip
        .influence_tracks
        .iter()
        .find(|track| track.constraint.as_str() == constraint)
    else {
        return Vec::new();
    };
    track.keys.iter().map(|key| key.time_s).collect()
}

#[test]
fn add_constraint_appends_v1_kind_without_upgrading() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    let ik = ConstraintKind::Ik {
        chain: vec![NodeId::from("upper_arm.L"), NodeId::from("forearm.L")],
        target: NodeId::from("forearm.L"),
        iterations: 8,
        tolerance: 0.01,
        pole: None,
    };
    assert_eq!(store.apply(0, add_constraint("arm", ik)).unwrap(), 1);
    assert_eq!(constraint_ids(store.document()), vec!["arm"]);
    assert_eq!(store.document().schema_version, SCHEMA_VERSION);
    assert_eq!(store.document().constraints[0].name, "arm");
    assert!(store.document().constraints[0].enabled);
    assert_eq!(store.document().constraints[0].blend, DEFAULT_BLEND);
}

#[test]
fn add_v2_kind_upgrades_atomically_and_undo_restores_v1() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    let before = store.snapshot();
    assert_eq!(store.document().schema_version, SCHEMA_VERSION);

    assert_eq!(
        store
            .apply(0, add_constraint("look", look_at(Vec2::new(0.0, 10.0))))
            .unwrap(),
        1
    );
    assert_eq!(store.document().schema_version, SCHEMA_VERSION_V2);
    assert_eq!(constraint_ids(store.document()), vec!["look"]);

    assert_eq!(store.undo(1).unwrap(), 2);
    assert_eq!(store.snapshot().document, before.document);
    assert_eq!(store.document().schema_version, SCHEMA_VERSION);
    assert!(store.document().constraints.is_empty());

    assert_eq!(store.redo(2).unwrap(), 3);
    assert_eq!(store.document().schema_version, SCHEMA_VERSION_V2);
    assert_eq!(constraint_ids(store.document()), vec!["look"]);
}

#[test]
fn update_constraint_patches_only_supplied_fields() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    let kind = rotation_limit();
    store
        .apply(0, add_constraint("limit", kind.clone()))
        .unwrap();

    assert_eq!(
        store
            .apply(
                1,
                Command::UpdateConstraint {
                    id: ConstraintId::from("limit"),
                    name: Some("Head clamp".to_owned()),
                    enabled: Some(false),
                    blend: None,
                    kind: None,
                },
            )
            .unwrap(),
        2
    );
    let updated = &store.document().constraints[0];
    assert_eq!(updated.name, "Head clamp");
    assert!(!updated.enabled);
    assert_eq!(updated.blend, DEFAULT_BLEND);
    assert_eq!(updated.kind, kind);

    assert_eq!(
        store
            .apply(
                2,
                Command::UpdateConstraint {
                    id: ConstraintId::from("limit"),
                    name: None,
                    enabled: None,
                    blend: Some(0.25),
                    kind: None,
                },
            )
            .unwrap(),
        3
    );
    let updated = &store.document().constraints[0];
    assert_eq!(updated.name, "Head clamp");
    assert!(!updated.enabled);
    assert_eq!(updated.blend, 0.25);
    assert_eq!(updated.kind, kind);
}

#[test]
fn update_constraint_to_v2_kind_upgrades_a_v1_document() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    let ik = ConstraintKind::Ik {
        chain: vec![NodeId::from("upper_arm.L"), NodeId::from("forearm.L")],
        target: NodeId::from("forearm.L"),
        iterations: 8,
        tolerance: 0.01,
        pole: None,
    };
    store.apply(0, add_constraint("arm", ik)).unwrap();
    assert_eq!(store.document().schema_version, SCHEMA_VERSION);

    store
        .apply(
            1,
            Command::UpdateConstraint {
                id: ConstraintId::from("arm"),
                name: None,
                enabled: None,
                blend: None,
                kind: Some(look_at(Vec2::new(1.0, 2.0))),
            },
        )
        .unwrap();
    assert_eq!(store.document().schema_version, SCHEMA_VERSION_V2);
    assert_eq!(store.document().constraints.len(), 1);

    // Returning to a v1 kind never downgrades the document version.
    store
        .apply(
            2,
            Command::UpdateConstraint {
                id: ConstraintId::from("arm"),
                name: None,
                enabled: Some(true),
                blend: None,
                kind: Some(rotation_limit()),
            },
        )
        .unwrap();
    assert_eq!(store.document().schema_version, SCHEMA_VERSION_V2);
}

#[test]
fn move_constraint_reorders_by_id_and_rejects_the_edges() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    store
        .apply(0, add_constraint("a", rotation_limit()))
        .unwrap();
    store
        .apply(1, add_constraint("b", rotation_limit()))
        .unwrap();
    store
        .apply(2, add_constraint("c", rotation_limit()))
        .unwrap();
    assert_eq!(constraint_ids(store.document()), vec!["a", "b", "c"]);

    store
        .apply(
            3,
            Command::MoveConstraint {
                id: ConstraintId::from("c"),
                direction: -1,
            },
        )
        .unwrap();
    assert_eq!(constraint_ids(store.document()), vec!["a", "c", "b"]);
    store
        .apply(
            4,
            Command::MoveConstraint {
                id: ConstraintId::from("c"),
                direction: -1,
            },
        )
        .unwrap();
    assert_eq!(constraint_ids(store.document()), vec!["c", "a", "b"]);
    store
        .apply(
            5,
            Command::MoveConstraint {
                id: ConstraintId::from("c"),
                direction: 1,
            },
        )
        .unwrap();
    assert_eq!(constraint_ids(store.document()), vec!["a", "c", "b"]);

    let before = store.snapshot();
    let error = store
        .apply(
            6,
            Command::MoveConstraint {
                id: ConstraintId::from("a"),
                direction: -1,
            },
        )
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    let error = store
        .apply(
            6,
            Command::MoveConstraint {
                id: ConstraintId::from("b"),
                direction: 1,
            },
        )
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    let error = store
        .apply(
            6,
            Command::MoveConstraint {
                id: ConstraintId::from("b"),
                direction: 2,
            },
        )
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    let error = store
        .apply(
            6,
            Command::MoveConstraint {
                id: ConstraintId::from("missing"),
                direction: 1,
            },
        )
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::UnknownId);
    assert_eq!(store.snapshot(), before);
}

fn head_rotation(document: &AnimDocument) -> f64 {
    let request = SampleRequest {
        clip: None,
        pose: None,
        skin: "orbit".into(),
        time_s: 0.0,
    };
    sample(document, &request)
        .expect("orbit samples")
        .nodes
        .iter()
        .find(|node| node.id.as_str() == "head")
        .expect("head present")
        .local
        .rotation_rad
}

#[test]
fn move_constraint_changes_persisted_sampling_and_undo_redo() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    // Noncommuting pair on one node: look_at aims the head, then the rotation
    // limit clamps it. Swapping the entries changes the sampled rotation.
    store
        .apply(
            0,
            add_constraint(
                "look",
                ConstraintKind::LookAt {
                    node: NodeId::from("head"),
                    target: Vec2::new(-10.0, 0.0),
                    offset_rad: 0.0,
                    max_angle_rad: None,
                },
            ),
        )
        .unwrap();
    store
        .apply(1, add_constraint("limit", rotation_limit()))
        .unwrap();
    assert_eq!(constraint_ids(store.document()), vec!["look", "limit"]);
    let aimed_then_clamped = head_rotation(store.document());
    assert!(aimed_then_clamped.abs() <= 0.5 + 1e-12);

    assert_eq!(
        store
            .apply(
                2,
                Command::MoveConstraint {
                    id: ConstraintId::from("limit"),
                    direction: -1,
                },
            )
            .unwrap(),
        3
    );
    assert_eq!(constraint_ids(store.document()), vec!["limit", "look"]);
    let clamped_then_aimed = head_rotation(store.document());
    assert!(
        (clamped_then_aimed - aimed_then_clamped).abs() > 0.5,
        "reordering noncommuting constraints must change the sampled pose"
    );
    assert!(
        clamped_then_aimed.abs() > 0.5,
        "the later look_at overrides the earlier clamp"
    );

    // Both saved encodings carry the array order, so reopening preserves both
    // the stack and the pose it samples.
    let reordered = store.document().clone();
    let ron = reordered.to_ron().unwrap();
    let from_ron = AnimDocument::from_ron(&ron).unwrap();
    let json = reordered.to_json().unwrap();
    let from_json = AnimDocument::from_json(&json).unwrap();
    for reopened in [&from_ron, &from_json] {
        assert_eq!(constraint_ids(reopened), vec!["limit", "look"]);
        assert_eq!(reopened, &reordered);
        assert_eq!(head_rotation(reopened), clamped_then_aimed);
    }

    assert_eq!(store.undo(3).unwrap(), 4);
    assert_eq!(constraint_ids(store.document()), vec!["look", "limit"]);
    assert_eq!(head_rotation(store.document()), aimed_then_clamped);
    assert_eq!(store.redo(4).unwrap(), 5);
    assert_eq!(constraint_ids(store.document()), vec!["limit", "look"]);
    assert_eq!(head_rotation(store.document()), clamped_then_aimed);
}

#[test]
fn set_influence_key_upserts_sorts_and_upgrades() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    store
        .apply(0, add_constraint("look", look_at(Vec2::new(0.0, 10.0))))
        .unwrap();
    assert_eq!(store.document().schema_version, SCHEMA_VERSION_V2);

    store
        .apply(
            1,
            set_influence(
                "wave",
                "look",
                1.0,
                0.5,
                Interpolation::CubicBezier {
                    control1: Vec2::new(0.25, 0.0),
                    control2: Vec2::new(0.75, 1.0),
                },
            ),
        )
        .unwrap();
    store
        .apply(
            2,
            set_influence("wave", "look", 0.5, 0.2, Interpolation::Linear),
        )
        .unwrap();
    store
        .apply(
            3,
            set_influence("wave", "look", 1.0, 0.9, Interpolation::Stepped),
        )
        .unwrap();

    let clip = store
        .document()
        .clips
        .iter()
        .find(|clip| clip.id.as_str() == "wave")
        .unwrap();
    assert_eq!(clip.influence_tracks.len(), 1);
    let track = &clip.influence_tracks[0];
    assert_eq!(track.constraint.as_str(), "look");
    assert_eq!(
        track.keys.iter().map(|key| key.time_s).collect::<Vec<_>>(),
        vec![0.5, 1.0]
    );
    assert_eq!(track.keys[1].value, 0.9);
    assert_eq!(track.keys[1].interpolation, Interpolation::Stepped);
}

#[test]
fn remove_influence_key_prunes_the_empty_track() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    store
        .apply(0, add_constraint("look", look_at(Vec2::new(0.0, 10.0))))
        .unwrap();
    store
        .apply(
            1,
            set_influence("wave", "look", 0.5, 0.25, Interpolation::Linear),
        )
        .unwrap();
    assert_eq!(influence_times(store.document(), "wave", "look"), vec![0.5]);

    let before = store.snapshot();
    let error = store
        .apply(
            2,
            Command::RemoveInfluenceKey {
                clip: ClipId::from("wave"),
                constraint: ConstraintId::from("look"),
                time_s: 0.75,
            },
        )
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::UnknownId);
    assert_eq!(store.snapshot(), before);

    store
        .apply(
            2,
            Command::RemoveInfluenceKey {
                clip: ClipId::from("wave"),
                constraint: ConstraintId::from("look"),
                time_s: 0.5,
            },
        )
        .unwrap();
    let clip = store
        .document()
        .clips
        .iter()
        .find(|clip| clip.id.as_str() == "wave")
        .unwrap();
    assert!(clip.influence_tracks.is_empty());
    // Removing the last v2 construct keeps the document at v2.
    assert_eq!(store.document().schema_version, SCHEMA_VERSION_V2);
    assert_eq!(constraint_ids(store.document()), vec!["look"]);

    let error = store
        .apply(
            3,
            Command::RemoveInfluenceKey {
                clip: ClipId::from("wave"),
                constraint: ConstraintId::from("look"),
                time_s: 0.5,
            },
        )
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::UnknownId);
}

#[test]
fn delete_constraint_cleans_every_clip_reference() {
    let mut store = DocumentStore::new(two_clip_document()).expect("valid store");
    store
        .apply(0, add_constraint("look", look_at(Vec2::new(0.0, 10.0))))
        .unwrap();
    store
        .apply(
            1,
            set_influence("wave", "look", 0.5, 0.25, Interpolation::Linear),
        )
        .unwrap();
    store
        .apply(
            2,
            set_influence("wave2", "look", 0.25, 0.75, Interpolation::Linear),
        )
        .unwrap();

    assert_eq!(
        store
            .apply(
                3,
                Command::DeleteConstraint {
                    id: ConstraintId::from("look"),
                },
            )
            .unwrap(),
        4
    );
    assert!(store.document().constraints.is_empty());
    for clip in &store.document().clips {
        assert!(
            clip.influence_tracks.is_empty(),
            "clip {} kept a dangling influence track",
            clip.id.as_str()
        );
    }
    assert_eq!(store.document().schema_version, SCHEMA_VERSION_V2);

    let error = store
        .apply(
            4,
            Command::DeleteConstraint {
                id: ConstraintId::from("look"),
            },
        )
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::UnknownId);
}

#[test]
fn invalid_modifier_edits_roll_back_the_whole_document() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    let before = store.snapshot();

    // Out-of-range blend is rejected by whole-document validation.
    let error = store
        .apply(
            0,
            Command::AddConstraint {
                id: ConstraintId::from("bad"),
                name: "bad".to_owned(),
                enabled: true,
                blend: 1.5,
                kind: rotation_limit(),
            },
        )
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::InvalidDocument);
    assert_eq!(error.variant.as_deref(), Some("InvalidValue"));
    assert_eq!(store.snapshot(), before);

    // Duplicate constraint ids are rejected.
    store
        .apply(0, add_constraint("a", rotation_limit()))
        .unwrap();
    let before = store.snapshot();
    let error = store
        .apply(1, add_constraint("a", rotation_limit()))
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::InvalidDocument);
    assert_eq!(error.variant.as_deref(), Some("DuplicateId"));
    assert_eq!(store.snapshot(), before);

    // Unknown ids are reported without touching the document.
    let error = store
        .apply(
            1,
            Command::UpdateConstraint {
                id: ConstraintId::from("missing"),
                name: Some("x".to_owned()),
                enabled: None,
                blend: None,
                kind: None,
            },
        )
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::UnknownId);
    let error = store
        .apply(
            1,
            set_influence("missing", "a", 0.5, 0.5, Interpolation::Linear),
        )
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::UnknownId);
    let error = store
        .apply(
            1,
            set_influence("wave", "missing", 0.5, 0.5, Interpolation::Linear),
        )
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::UnknownId);
    assert_eq!(store.snapshot(), before);

    // Out-of-range influence value and time are document validation failures.
    let error = store
        .apply(
            1,
            set_influence("wave", "a", 0.5, 1.5, Interpolation::Linear),
        )
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::InvalidDocument);
    let error = store
        .apply(
            1,
            set_influence("wave", "a", 9.0, 0.5, Interpolation::Linear),
        )
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::InvalidDocument);
    let error = store
        .apply(
            1,
            set_influence("wave", "a", f64::NAN, 0.5, Interpolation::Linear),
        )
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(store.snapshot(), before);

    // Stale revisions are rejected before staging.
    store
        .apply(1, add_constraint("b", rotation_limit()))
        .unwrap();
    let before = store.snapshot();
    let error = store
        .apply(1, add_constraint("c", rotation_limit()))
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::StaleRevision);
    assert_eq!(store.snapshot(), before);
}

#[test]
fn modifier_batch_is_one_revision_with_batch_undo_and_redo() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    let before = store.snapshot();

    let batch = Command::Batch {
        commands: vec![
            add_constraint("look", look_at(Vec2::new(0.0, 10.0))),
            set_influence("wave", "look", 0.0, 0.0, Interpolation::Stepped),
            set_influence("wave", "look", 2.0, 1.0, Interpolation::Stepped),
            Command::UpdateConstraint {
                id: ConstraintId::from("look"),
                name: None,
                enabled: Some(true),
                blend: Some(0.75),
                kind: None,
            },
            add_constraint("limit", rotation_limit()),
        ],
    };

    assert_eq!(store.apply(0, batch.clone()).unwrap(), 1);
    assert_eq!(
        constraint_ids(store.document()),
        vec!["look", "limit"],
        "constraints keep insertion order"
    );
    assert_eq!(store.document().schema_version, SCHEMA_VERSION_V2);
    assert_eq!(
        influence_times(store.document(), "wave", "look"),
        vec![0.0, 2.0]
    );
    assert_eq!(store.document().constraints[0].blend, 0.75);

    assert_eq!(store.undo(1).unwrap(), 2);
    assert_eq!(store.snapshot().document, before.document);
    assert_eq!(store.document().schema_version, SCHEMA_VERSION);

    assert_eq!(store.redo(2).unwrap(), 3);
    assert_eq!(store.document().schema_version, SCHEMA_VERSION_V2);
    assert_eq!(constraint_ids(store.document()), vec!["look", "limit"]);

    // A failing second batch leaves the committed modifier state untouched.
    let before = store.snapshot();
    let failing = Command::Batch {
        commands: vec![
            Command::UpdateConstraint {
                id: ConstraintId::from("look"),
                name: Some("renamed".to_owned()),
                enabled: None,
                blend: None,
                kind: None,
            },
            Command::DeleteConstraint {
                id: ConstraintId::from("missing"),
            },
        ],
    };
    let error = store.apply(3, failing).unwrap_err();
    assert_eq!(error.code, ErrorCode::UnknownId);
    assert_eq!(store.snapshot(), before);
}

#[test]
fn wire_json_examples_deserialize_and_round_trip() {
    let add: Command = serde_json::from_value(json!({
        "type": "add_constraint",
        "id": "look",
        "name": "Look",
        "enabled": true,
        "kind": {
            "kind": "look_at",
            "node": "head",
            "target": {"x": 0.0, "y": 10.0},
            "offset_rad": 0.0,
            "max_angle_rad": null
        }
    }))
    .unwrap();
    let Command::AddConstraint {
        id,
        name,
        enabled,
        blend,
        ..
    } = &add
    else {
        panic!("expected add_constraint");
    };
    assert_eq!(id.as_str(), "look");
    assert_eq!(name, "Look");
    assert!(enabled);
    assert_eq!(*blend, DEFAULT_BLEND, "blend defaults to 1.0");

    let update: Command = serde_json::from_value(json!({
        "type": "update_constraint",
        "id": "look",
        "enabled": false,
        "blend": 0.4
    }))
    .unwrap();
    let Command::UpdateConstraint {
        name,
        enabled,
        blend,
        kind,
        ..
    } = &update
    else {
        panic!("expected update_constraint");
    };
    assert!(name.is_none() && kind.is_none(), "omitted fields are None");
    assert_eq!(*enabled, Some(false));
    assert_eq!(*blend, Some(0.4));

    let move_command: Command = serde_json::from_value(json!({
        "type": "move_constraint",
        "id": "look",
        "direction": -1
    }))
    .unwrap();
    assert!(matches!(
        move_command,
        Command::MoveConstraint { direction: -1, .. }
    ));

    let delete: Command = serde_json::from_value(json!({
        "type": "delete_constraint",
        "id": "look"
    }))
    .unwrap();
    assert!(matches!(delete, Command::DeleteConstraint { .. }));

    let set_key: Command = serde_json::from_value(json!({
        "type": "set_influence_key",
        "clip": "wave",
        "constraint": "look",
        "time_s": 0.5,
        "value": 0.75,
        "interpolation": {"mode": "linear"}
    }))
    .unwrap();
    let Command::SetInfluenceKey {
        clip,
        constraint,
        time_s,
        value,
        interpolation,
    } = &set_key
    else {
        panic!("expected set_influence_key");
    };
    assert_eq!(clip.as_str(), "wave");
    assert_eq!(constraint.as_str(), "look");
    assert_eq!(*time_s, 0.5);
    assert_eq!(*value, 0.75);
    assert_eq!(*interpolation, Interpolation::Linear);

    let remove_key: Command = serde_json::from_value(json!({
        "type": "remove_influence_key",
        "clip": "wave",
        "constraint": "look",
        "time_s": 0.5
    }))
    .unwrap();
    assert!(matches!(remove_key, Command::RemoveInfluenceKey { .. }));

    for command in [add, update, move_command, delete, set_key, remove_key] {
        let encoded = serde_json::to_string(&command).unwrap();
        let decoded: Command = serde_json::from_str(&encoded).unwrap();
        assert_eq!(decoded, command, "wire round trip: {encoded}");
        let value: Value = serde_json::from_str(&encoded).unwrap();
        assert!(value.get("type").is_some(), "internally tagged: {value}");
    }

    // Interpolation defaults to linear and percentage-style influence values are
    // plain fractions, so the wire carries exactly what the schema stores.
    let defaulted: Command = serde_json::from_value(json!({
        "type": "set_influence_key",
        "clip": "wave",
        "constraint": "look",
        "time_s": 0.25,
        "value": 0.5
    }))
    .unwrap();
    assert!(matches!(
        defaulted,
        Command::SetInfluenceKey {
            interpolation: Interpolation::Linear,
            ..
        }
    ));
}

#[test]
fn clip_duplicate_rename_and_shortening_stay_coherent() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    store
        .apply(0, add_constraint("look", look_at(Vec2::new(0.0, 10.0))))
        .unwrap();
    store
        .apply(
            1,
            set_influence("wave", "look", 1.5, 0.5, Interpolation::Linear),
        )
        .unwrap();

    // Rename + duplicate are replace_document edits: ids stay stable, so the
    // influence track keeps resolving and the copy carries its own track.
    let mut edited = store.document().clone();
    let clip = edited
        .clips
        .iter_mut()
        .find(|clip| clip.id.as_str() == "wave")
        .unwrap();
    clip.name = "Wave renamed".to_owned();
    let mut copy = clip.clone();
    copy.id = ClipId::from("wave_copy");
    copy.name = "Wave copy".to_owned();
    // The copy keeps only the influence track so the shortening cases below
    // isolate influence-key pruning from transform-track bounds.
    copy.transform_tracks.clear();
    copy.attachment_tracks.clear();
    copy.draw_order_tracks.clear();
    copy.events.clear();
    edited.clips.push(copy);
    assert_eq!(edited.validate(), Ok(()));
    assert_eq!(
        store
            .apply(
                2,
                Command::ReplaceDocument {
                    document: edited.clone(),
                },
            )
            .unwrap(),
        3
    );
    assert_eq!(influence_times(store.document(), "wave", "look"), vec![1.5]);
    assert_eq!(
        influence_times(store.document(), "wave_copy", "look"),
        vec![1.5]
    );

    // Shortening below a keyed influence time is rejected atomically.
    let before = store.snapshot();
    let mut shortened = store.document().clone();
    shortened
        .clips
        .iter_mut()
        .find(|clip| clip.id.as_str() == "wave_copy")
        .unwrap()
        .duration_s = 1.0;
    let error = store
        .apply(
            3,
            Command::ReplaceDocument {
                document: shortened,
            },
        )
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::InvalidDocument);
    assert_eq!(store.snapshot(), before);

    // Removing the now out-of-range key first makes the shortening valid, and
    // one batch removes the key and applies the new duration as one revision.
    let mut pruned = before.document.clone();
    let clip = pruned
        .clips
        .iter_mut()
        .find(|clip| clip.id.as_str() == "wave_copy")
        .unwrap();
    clip.duration_s = 1.0;
    clip.influence_tracks.clear();
    assert_eq!(
        store
            .apply(
                3,
                Command::Batch {
                    commands: vec![
                        Command::RemoveInfluenceKey {
                            clip: ClipId::from("wave_copy"),
                            constraint: ConstraintId::from("look"),
                            time_s: 1.5,
                        },
                        Command::ReplaceDocument { document: pruned },
                    ],
                },
            )
            .unwrap(),
        4
    );
    let clip = store
        .document()
        .clips
        .iter()
        .find(|clip| clip.id.as_str() == "wave_copy")
        .unwrap();
    assert_eq!(clip.duration_s, 1.0);
    assert!(clip.influence_tracks.is_empty());
    // The renamed original clip keeps its independent track and duration.
    assert_eq!(influence_times(store.document(), "wave", "look"), vec![1.5]);

    // Transform-track keys still reject a shortening they would fall outside.
    store.apply(4, set_rotation_at("wave_copy", 0.9)).unwrap();
    let before = store.snapshot();
    let mut too_short = store.document().clone();
    too_short
        .clips
        .iter_mut()
        .find(|clip| clip.id.as_str() == "wave_copy")
        .unwrap()
        .duration_s = 0.5;
    let error = store
        .apply(
            5,
            Command::ReplaceDocument {
                document: too_short,
            },
        )
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::InvalidDocument);
    assert_eq!(store.snapshot(), before);
}

fn set_rotation_at(clip: &str, time_s: f64) -> Command {
    Command::SetKeyframe {
        clip: ClipId::from(clip),
        node: NodeId::from("upper_arm.L"),
        channel: TransformChannel::Rotation,
        time_s,
        value: KeyValue::Scalar(0.25),
        interpolation: Interpolation::Linear,
    }
}
