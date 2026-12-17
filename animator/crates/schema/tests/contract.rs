use avengine_animator_schema::{
    AnimDocument, ContractError, Interpolation, SCHEMA_VERSION_V4, ValidationError,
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
    doc.schema_version = SCHEMA_VERSION_V4 + 1;
    assert_eq!(
        doc.validate(),
        Err(ValidationError::UnsupportedVersion {
            found: SCHEMA_VERSION_V4 + 1,
            supported: SCHEMA_VERSION_V4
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
