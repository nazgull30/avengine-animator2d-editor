use avengine_animator_schema::{
    AnimDocument, AttachmentKind, ConstraintKind, ContractError, Interpolation, Transform2d,
    ValidationError, Vec2, SCHEMA_VERSION_V5, SCHEMA_VERSION_V6, SUPPORTED_SCHEMA_VERSIONS,
};

const FIXTURE_RON: &str = include_str!("fixtures/rig_v1.ron");
const FIXTURE_JSON: &str = include_str!("fixtures/rig_v1.json");

fn fixture() -> AnimDocument {
    AnimDocument::from_ron(FIXTURE_RON).expect("RON fixture should parse and validate")
}

#[test]
fn ron_fixture_parses_validates_and_roundtrips() {
    let doc = fixture();
    assert_eq!(doc.schema_version, 1);
    assert_eq!(doc.name, "geometric_rig_v1");
    assert_eq!(doc.skeleton.nodes.len(), 4);
    assert_eq!(doc.clips.len(), 1);
    assert_eq!(doc.clips[0].events.len(), 2);
    assert_eq!(doc.poses.len(), 2);
    doc.validate().expect("fixture validates");

    let ron = doc.to_ron().expect("RON serialization");
    let reparsed = AnimDocument::from_ron(&ron).expect("RON roundtrip parses");
    assert_eq!(doc, reparsed);

    let json_from_ron = doc.to_json().expect("JSON serialization");
    let reparsed_json = AnimDocument::from_json(&json_from_ron).expect("JSON roundtrip parses");
    assert_eq!(doc, reparsed_json);
}

#[test]
fn json_fixture_roundtrips_and_matches_ron_fixture() {
    let doc =
        AnimDocument::from_json(FIXTURE_JSON).expect("JSON fixture should parse and validate");
    assert_eq!(doc, fixture());

    let json = doc.to_json().expect("JSON serialization");
    let reparsed = AnimDocument::from_json(&json).expect("JSON roundtrip parses");
    assert_eq!(doc, reparsed);

    let ron = doc.to_ron().expect("RON serialization");
    let reparsed_ron = AnimDocument::from_ron(&ron).expect("RON roundtrip parses");
    assert_eq!(doc, reparsed_ron);
}

#[test]
fn fixture_covers_interpolation_and_discrete_tracks() {
    let doc = fixture();
    let clip = &doc.clips[0];
    let arm = clip
        .transform_tracks
        .iter()
        .find(|track| track.node.as_str() == "arm")
        .expect("arm transform track");
    assert!(matches!(
        arm.rotation[0].interpolation,
        Interpolation::Stepped
    ));
    assert!(matches!(
        arm.rotation[1].interpolation,
        Interpolation::Linear
    ));
    assert!(matches!(
        arm.rotation[2].interpolation,
        Interpolation::CubicBezier { .. }
    ));
    assert_eq!(clip.attachment_tracks[0].keys.len(), 3);
    assert_eq!(clip.draw_order_tracks[0].keys.len(), 2);
}

#[test]
fn rejects_unknown_parent() {
    let mut doc = fixture();
    doc.skeleton.nodes[1].parent = Some("missing".into());
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::UnknownReference {
            kind: "node parent",
            ..
        })
    ));
}

#[test]
fn rejects_self_parent() {
    let mut doc = fixture();
    doc.skeleton.nodes[0].parent = Some("root".into());
    assert_eq!(
        doc.validate(),
        Err(ValidationError::SelfParent {
            node: "root".to_owned()
        })
    );
}

#[test]
fn rejects_hierarchy_cycle() {
    let mut doc = fixture();
    // root -> body -> arm, then make root a child of arm.
    doc.skeleton.nodes[0].parent = Some("arm".into());
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::HierarchyCycle { .. })
    ));
}

#[test]
fn rejects_multiple_roots() {
    let mut doc = fixture();
    doc.skeleton.nodes[1].parent = None;
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::MultipleRoots { roots }) if roots.len() >= 2
    ));
}

#[test]
fn rejects_duplicate_node_id() {
    let mut doc = fixture();
    doc.skeleton.nodes[2].id = "body".into();
    assert_eq!(
        doc.validate(),
        Err(ValidationError::DuplicateId {
            kind: "node",
            id: "body".to_owned()
        })
    );
}

#[test]
fn parser_rejects_invalid_hierarchy_and_unsupported_version() {
    let mut doc = fixture();
    doc.skeleton.nodes[1].parent = Some("missing".into());
    let bad_ron = doc.to_ron().expect("serialize mutated fixture");
    assert!(matches!(
        AnimDocument::from_ron(&bad_ron),
        Err(ContractError::Validation(
            ValidationError::UnknownReference { .. }
        ))
    ));

    let mut doc = fixture();
    doc.schema_version = SCHEMA_VERSION_V6 + 1;
    assert_eq!(
        doc.validate(),
        Err(ValidationError::UnsupportedVersion {
            found: SCHEMA_VERSION_V6 + 1,
            supported: SCHEMA_VERSION_V6
        })
    );
}

#[test]
fn rejects_unsorted_keys_and_invalid_bezier() {
    let mut doc = fixture();
    doc.clips[0].events[0].time_s = 1.5;
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::InvalidValue { .. })
    ));

    let mut doc = fixture();
    if let Interpolation::CubicBezier { control1, .. } =
        &mut doc.clips[0].transform_tracks[1].rotation[2].interpolation
    {
        control1.x = 1.5;
    }
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::InvalidValue { .. })
    ));
}

/// Smallest legacy document: every optional field is omitted.
const MINIMAL_JSON: &str = r#"
{
  "schema_version": 1,
  "units": {"pixels_per_unit": 1.0},
  "skeleton": {
    "nodes": [
      {
        "id": "root",
        "parent": null,
        "rest": {"translation": {"x": 0.0, "y": 0.0}, "rotation_rad": 0.0, "scale": {"x": 1.0, "y": 1.0}},
        "local": {"translation": {"x": 0.0, "y": 0.0}, "rotation_rad": 0.0, "scale": {"x": 1.0, "y": 1.0}},
        "length": null
      }
    ]
  },
  "slots": [],
  "skins": [{"id": "default", "slots": []}],
  "default_skin": "default"
}
"#;

const MINIMAL_RON: &str = r#"
(
    schema_version: 1,
    units: (pixels_per_unit: 1.0),
    skeleton: (
        nodes: [
            (
                id: "root",
                parent: None,
                rest: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                local: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                length: None,
            ),
        ],
    ),
    slots: [],
    skins: [(id: "default", slots: [])],
    default_skin: "default",
)
"#;

fn assert_legacy_defaults(doc: &AnimDocument) {
    assert_eq!(doc.schema_version, 1);
    assert_eq!(doc.name, "", "name defaults to empty");
    assert!(doc.constraints.is_empty());
    assert!(doc.layers.is_empty());
    assert!(doc.masks.is_empty());
    assert!(doc.slot_range_masks.is_empty());
    assert!(doc.clips.is_empty());
    assert!(doc.poses.is_empty());
    assert!(doc.textures.is_empty());
    assert!(doc.annotations.is_empty());
    assert!(doc.symmetric_pairs.is_empty());
    assert!(doc.contact_points.is_empty());
    assert!(doc.segment_masses.is_empty());
    assert!(doc.locked_bones.is_empty());
    assert!(doc.locked_tracks.is_empty());
    assert!(doc.locked_keys.is_empty());
    assert!(doc.locked_time_ranges.is_empty());
    assert!(doc.clip_notes.is_empty());

    let node = &doc.skeleton.nodes[0];
    assert_eq!(node.name, "", "node name defaults to empty");
    assert!(node.inherit_rotation, "rotation inheritance defaults to true");
    assert!(node.inherit_scale, "scale inheritance defaults to true");
    assert_eq!(node.length, None);

    let optional_keys = [
        "slot_range_masks",
        "textures",
        "annotations",
        "symmetric_pairs",
        "contact_points",
        "segment_masses",
        "locked_bones",
        "locked_tracks",
        "locked_keys",
        "locked_time_ranges",
        "clip_notes",
        "blend_mode",
        "inherit_rotation",
        "inherit_scale",
    ];
    let json = doc.to_json().expect("minimal document serializes to JSON");
    let ron = doc.to_ron().expect("minimal document serializes to RON");
    assert!(json.contains("\"name\": \"\""));
    assert!(json.contains("\"constraints\": []"));
    assert!(json.contains("\"clips\": []"));
    for key in optional_keys {
        assert!(!json.contains(key), "minimal JSON output must not gain {key}");
        assert!(!ron.contains(key), "minimal RON output must not gain {key}");
    }
}

#[test]
fn minimal_legacy_document_parses_with_documented_defaults() {
    let from_json = AnimDocument::from_json(MINIMAL_JSON).expect("minimal JSON parses");
    let from_ron = AnimDocument::from_ron(MINIMAL_RON).expect("minimal RON parses");
    assert_eq!(from_json, from_ron, "both encodings share one defaulted shape");
    assert_legacy_defaults(&from_json);
}

#[test]
fn legacy_fixture_reference_data_is_stable() {
    let doc = fixture();
    assert_eq!(doc.units.pixels_per_unit, 1.0);

    let nodes: Vec<(&str, Option<&str>, Vec2, Vec2, Option<f64>)> = doc
        .skeleton
        .nodes
        .iter()
        .map(|node| {
            (
                node.id.as_str(),
                node.parent.as_ref().map(|parent| parent.as_str()),
                node.rest.translation,
                node.local.translation,
                node.length,
            )
        })
        .collect();
    assert_eq!(
        nodes,
        vec![
            ("root", None, Vec2::new(0.0, 0.0), Vec2::new(0.0, 0.0), None),
            ("body", Some("root"), Vec2::new(0.0, 1.5), Vec2::new(0.0, 1.5), Some(1.5)),
            ("arm", Some("body"), Vec2::new(0.75, 0.25), Vec2::new(0.75, 0.25), Some(1.2)),
            ("ik_target", Some("root"), Vec2::new(1.5, 0.5), Vec2::new(1.5, 0.5), None),
        ]
    );

    let slots: Vec<(&str, &str, &str, Option<&str>, i32)> = doc
        .slots
        .iter()
        .map(|slot| {
            (
                slot.id.as_str(),
                slot.bone.as_str(),
                slot.layer.as_str(),
                slot.default_attachment
                    .as_ref()
                    .map(|attachment| attachment.as_str()),
                slot.draw_order,
            )
        })
        .collect();
    assert_eq!(
        slots,
        vec![
            ("body_slot", "body", "base", Some("body_rect"), 0),
            ("arm_slot", "arm", "base", Some("arm_rect"), 1),
        ]
    );
    assert_eq!(doc.default_skin.as_str(), "default");

    let skins: Vec<(&str, Vec<(&str, Vec<&str>)>)> = doc
        .skins
        .iter()
        .map(|skin| {
            (
                skin.id.as_str(),
                skin.slots
                    .iter()
                    .map(|slot| {
                        (
                            slot.slot.as_str(),
                            slot.attachments
                                .iter()
                                .map(|attachment| attachment.id.as_str())
                                .collect(),
                        )
                    })
                    .collect(),
            )
        })
        .collect();
    assert_eq!(
        skins,
        vec![
            (
                "default",
                vec![
                    ("body_slot", vec!["body_rect"]),
                    ("arm_slot", vec!["arm_rect", "hand_circle"]),
                ],
            ),
            ("alt", vec![("body_slot", vec!["body_triangle"])]),
        ]
    );

    let body_rect = &doc.skins[0].slots[0].attachments[0];
    assert_eq!(body_rect.name, "Body Rect");
    assert_eq!(body_rect.pivot.offset, Vec2::new(0.0, 0.0));
    assert_eq!(
        body_rect.kind,
        AttachmentKind::Rect {
            size: Vec2::new(1.2, 1.5)
        }
    );
    let hand_circle = &doc.skins[0].slots[1].attachments[1];
    assert_eq!(hand_circle.pivot.offset, Vec2::new(0.9, 0.0));
    assert_eq!(hand_circle.pivot.rotation_rad, 0.25);
    assert_eq!(
        hand_circle.kind,
        AttachmentKind::Circle { radius: 0.3 }
    );

    assert_eq!(doc.constraints.len(), 2);
    assert_eq!(doc.constraints[0].id.as_str(), "upper_ik");
    assert!(doc.constraints[0].enabled);
    assert_eq!(doc.constraints[0].blend, 1.0);
    assert_eq!(
        doc.constraints[0].kind,
        ConstraintKind::Ik {
            chain: vec!["body".into(), "arm".into()],
            target: "ik_target".into(),
            iterations: 8,
            tolerance: 0.001,
            pole: Some(Vec2::new(0.5, 2.0)),
        }
    );
    assert_eq!(doc.constraints[1].id.as_str(), "target_follow");
    assert!(!doc.constraints[1].enabled);
    assert_eq!(doc.constraints[1].blend, 0.5);
    assert_eq!(
        doc.constraints[1].kind,
        ConstraintKind::Transform {
            node: "ik_target".into(),
            target: "root".into(),
            translation: true,
            rotation: false,
            scale: false,
            offset: Transform2d::IDENTITY,
        }
    );

    assert_eq!(doc.layers.len(), 1);
    assert_eq!(doc.layers[0].id.as_str(), "base");
    assert!(doc.layers[0].visible);
    assert!(!doc.layers[0].locked);
    assert_eq!(doc.layers[0].mask, None);
    assert_eq!(doc.masks.len(), 1);
    assert_eq!(doc.masks[0].nodes.len(), 2);
    assert_eq!(doc.masks[0].slots[0].as_str(), "arm_slot");
    assert!(!doc.masks[0].invert);

    let clip = &doc.clips[0];
    assert_eq!(clip.id.as_str(), "idle");
    assert_eq!(clip.duration_s, 1.0);
    assert!(clip.looping);
    assert_eq!(
        clip.mask.as_ref().map(|mask| mask.as_str()),
        Some("upper")
    );
    assert_eq!(clip.transform_tracks[0].translation.len(), 2);
    assert_eq!(clip.transform_tracks[0].translation[1].value.x, 0.05);
    assert_eq!(clip.transform_tracks[1].rotation[2].value, -0.15);
    assert_eq!(clip.transform_tracks[1].scale[1].value, Vec2::new(1.1, 1.1));
    let attachments: Vec<&str> = clip.attachment_tracks[0]
        .keys
        .iter()
        .map(|key| key.attachment.as_ref().expect("key names an attachment").as_str())
        .collect();
    assert_eq!(attachments, vec!["arm_rect", "hand_circle", "arm_rect"]);
    let draw_orders: Vec<i32> = clip.draw_order_tracks[0]
        .keys
        .iter()
        .map(|key| key.draw_order)
        .collect();
    assert_eq!(draw_orders, vec![1, 3]);
    let events: Vec<(f64, &str)> = clip
        .events
        .iter()
        .map(|event| (event.time_s, event.id.as_str()))
        .collect();
    assert_eq!(events, vec![(0.25, "footstep"), (0.75, "release")]);
    assert_eq!(
        clip.events[0].payload.get("surface").map(String::as_str),
        Some("grass")
    );
    assert!(clip.events[1].payload.is_empty());

    let poses: Vec<(&str, f64)> = doc
        .poses
        .iter()
        .map(|pose| (pose.id.as_str(), pose.nodes[0].transform.rotation_rad))
        .collect();
    assert_eq!(poses, vec![("rest", 0.0), ("aim", 0.5)]);
}

#[test]
fn legacy_json_fixture_stays_the_canonical_emission() {
    let doc = fixture();
    // The RON fixture is hand-formatted for review, so JSON is the canonical
    // emission to pin, matching the v2 fixture's golden check.
    assert_eq!(
        doc.to_json().expect("JSON emission").trim_end(),
        FIXTURE_JSON.trim_end(),
        "the committed v1 JSON fixture must stay the canonical emission"
    );

    let json = doc.to_json().expect("JSON emission");
    let ron = doc.to_ron().expect("RON emission");
    for field in [
        "slot_range_masks",
        "textures",
        "annotations",
        "symmetric_pairs",
        "contact_points",
        "segment_masses",
        "locked_bones",
        "locked_tracks",
        "locked_keys",
        "locked_time_ranges",
        "clip_notes",
        "blend_mode",
        "time_map",
        "inherit_rotation",
        "inherit_scale",
    ] {
        assert!(!ron.contains(field), "legacy RON output must not gain {field}");
        assert!(
            !json.contains(field),
            "legacy JSON output must not gain {field}"
        );
    }
}

#[test]
fn legacy_document_validates_unchanged_at_every_supported_version() {
    for version in SUPPORTED_SCHEMA_VERSIONS {
        let mut doc = fixture();
        doc.schema_version = version;
        doc.validate()
            .unwrap_or_else(|error| panic!("v{version} legacy document validates: {error:?}"));
        let json = doc.to_json().expect("JSON serialization");
        let json_reparsed = AnimDocument::from_json(&json).expect("JSON roundtrip parses");
        assert_eq!(json_reparsed, doc);
        assert_eq!(json_reparsed.schema_version, version);
        let ron = doc.to_ron().expect("RON serialization");
        let ron_reparsed = AnimDocument::from_ron(&ron).expect("RON roundtrip parses");
        assert_eq!(ron_reparsed, doc);
    }
}
