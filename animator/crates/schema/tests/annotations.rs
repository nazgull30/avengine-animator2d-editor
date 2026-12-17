//! Annotations: generic custom semantic roles and tags on arbitrary project
//! objects through stable typed references.
//!
//! The tests cover both encodings, every object kind, the label grammar, the
//! reference checks and the compatibility rule that a document without
//! annotations serializes exactly as before.
use avengine_animator_schema::{
    AnimDocument, MAX_ANNOTATION_LABEL_LEN, ObjectAnnotation, ObjectKind, ObjectRef,
    SCHEMA_VERSION_V2, ValidationError, is_valid_annotation_label,
};
type Kind = ObjectKind;

const FIXTURE_JSON: &str = include_str!("fixtures/rig_v1.json");

fn fixture() -> AnimDocument {
    AnimDocument::from_json(FIXTURE_JSON).expect("fixture should parse and validate")
}

fn annotation(target: ObjectRef, roles: &[&str], tags: &[&str]) -> ObjectAnnotation {
    ObjectAnnotation {
        target,
        roles: roles.iter().map(|role| (*role).to_owned()).collect(),
        tags: tags.iter().map(|tag| (*tag).to_owned()).collect(),
    }
}

/// One annotation per object kind the document exposes.
fn every_kind() -> Vec<ObjectAnnotation> {
    vec![
        annotation(
            ObjectRef::Node { node: "arm".into() },
            &["limb"],
            &["upper"],
        ),
        annotation(
            ObjectRef::Slot {
                slot: "arm_slot".into(),
            },
            &["socket"],
            &[],
        ),
        annotation(ObjectRef::Skin { skin: "alt".into() }, &[], &["variant"]),
        annotation(
            ObjectRef::Attachment {
                attachment: "hand_circle".into(),
            },
            &["grip"],
            &["round"],
        ),
        annotation(
            ObjectRef::Layer {
                layer: "base".into(),
            },
            &[],
            &["background"],
        ),
        annotation(
            ObjectRef::Mask {
                mask: "upper".into(),
            },
            &["upper_body"],
            &[],
        ),
        annotation(
            ObjectRef::Constraint {
                constraint: "upper_ik".into(),
            },
            &["solver"],
            &["two_bone"],
        ),
        annotation(
            ObjectRef::Clip {
                clip: "idle".into(),
            },
            &["loop"],
            &[],
        ),
        annotation(ObjectRef::Pose { pose: "aim".into() }, &["reference"], &[]),
        annotation(
            ObjectRef::Event {
                clip: "idle".into(),
                event: "footstep".into(),
            },
            &["contact"],
            &["left"],
        ),
        annotation(
            ObjectRef::Texture {
                asset: "body".into(),
            },
            &[],
            &["artist_a"],
        ),
    ]
}

/// Fixture plus one texture entry, so a texture reference can resolve.
fn fixture_with_texture() -> AnimDocument {
    let mut doc = fixture();
    doc.textures
        .insert("body".into(), "parts/body.png".to_owned());
    doc
}

#[test]
fn every_object_kind_annotates_and_validates() {
    let mut doc = fixture_with_texture();
    doc.annotations = every_kind();
    doc.validate().expect("every kind resolves");

    for entry in &doc.annotations {
        assert!(
            entry.target.resolves_in(&doc),
            "{} should resolve",
            entry.target.label()
        );
    }
    // The kinds are distinct types, not one untyped id namespace: the same
    // string is a valid node id but not a valid slot id.
    let wrong_kind = ObjectRef::Node {
        node: "arm_slot".into(),
    };
    assert!(!wrong_kind.resolves_in(&doc));
    assert_eq!(wrong_kind.kind(), ObjectKind::Node);
}

#[test]
fn annotations_round_trip_through_ron_and_json() {
    let mut doc = fixture_with_texture();
    doc.annotations = every_kind();
    doc.validate().expect("annotated fixture validates");

    let ron = doc.to_ron().expect("RON serialization");
    let from_ron = AnimDocument::from_ron(&ron).expect("RON roundtrip");
    assert_eq!(from_ron, doc);
    assert_eq!(from_ron.to_ron().expect("stable RON"), ron);

    let json = doc.to_json().expect("JSON serialization");
    let from_json = AnimDocument::from_json(&json).expect("JSON roundtrip");
    assert_eq!(from_json, doc);
    assert_eq!(from_json.to_json().expect("stable JSON"), json);

    // Cross-encoding: a RON document re-emitted as JSON parses to the same
    // value, so neither encoding owns extra information.
    assert_eq!(
        AnimDocument::from_json(&from_ron.to_json().expect("JSON from RON"))
            .expect("JSON from RON parses"),
        doc
    );
}

#[test]
fn json_shape_is_an_internally_tagged_typed_reference() {
    let mut doc = fixture();
    doc.annotations = vec![
        annotation(
            ObjectRef::Node { node: "arm".into() },
            &["limb"],
            &["upper"],
        ),
        annotation(
            ObjectRef::Event {
                clip: "idle".into(),
                event: "footstep".into(),
            },
            &["contact"],
            &[],
        ),
    ];
    let value: serde_json::Value =
        serde_json::from_str(&doc.to_json().expect("JSON serialization")).expect("JSON object");
    let annotations = value["annotations"].as_array().expect("annotations array");
    assert_eq!(annotations[0]["target"]["kind"], "node");
    assert_eq!(annotations[0]["target"]["node"], "arm");
    assert_eq!(annotations[0]["roles"][0], "limb");
    assert_eq!(annotations[0]["tags"][0], "upper");
    assert_eq!(annotations[1]["target"]["kind"], "event");
    assert_eq!(annotations[1]["target"]["clip"], "idle");
    assert_eq!(annotations[1]["target"]["event"], "footstep");
    // An empty list is omitted rather than emitted as `[]`.
    assert!(annotations[1].get("tags").is_none());
}

#[test]
fn documents_without_annotations_keep_their_bytes() {
    let doc = fixture();
    let ron = doc.to_ron().expect("RON serialization");
    let json = doc.to_json().expect("JSON serialization");
    assert!(!ron.contains("annotations"));
    assert!(!json.contains("annotations"));
    assert_eq!(AnimDocument::from_ron(&ron).expect("reparse"), doc);
    assert_eq!(AnimDocument::from_json(&json).expect("reparse"), doc);
}

#[test]
fn annotations_are_allowed_at_every_supported_version() {
    let mut v1 = fixture();
    v1.annotations = vec![annotation(
        ObjectRef::Node {
            node: "root".into(),
        },
        &["root"],
        &[],
    )];
    v1.validate().expect("v1 carries annotations");

    let mut v2 = v1.clone();
    v2.schema_version = SCHEMA_VERSION_V2;
    v2.validate().expect("v2 carries annotations");
}

#[test]
fn rejects_unknown_target() {
    let mut doc = fixture();
    doc.annotations = vec![annotation(
        ObjectRef::Node {
            node: "missing".into(),
        },
        &["limb"],
        &[],
    )];
    assert_eq!(
        doc.validate(),
        Err(ValidationError::UnknownReference {
            kind: "node",
            from: "annotations[0].target".to_owned(),
            target: "missing".to_owned(),
        })
    );
}

#[test]
fn rejects_event_of_another_clip() {
    let mut doc = fixture();
    doc.annotations = vec![annotation(
        ObjectRef::Event {
            clip: "missing_clip".into(),
            event: "footstep".into(),
        },
        &["contact"],
        &[],
    )];
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::UnknownReference { kind: "event", .. })
    ));
}

#[test]
fn rejects_duplicate_target() {
    let mut doc = fixture();
    doc.annotations = vec![
        annotation(ObjectRef::Node { node: "arm".into() }, &["limb"], &[]),
        annotation(ObjectRef::Node { node: "arm".into() }, &["other"], &[]),
    ];
    assert_eq!(
        doc.validate(),
        Err(ValidationError::DuplicateReference {
            kind: "annotation",
            path: "annotations".to_owned(),
            target: "node arm".to_owned(),
        })
    );
}

#[test]
fn rejects_invalid_labels() {
    let too_long = "a".repeat(MAX_ANNOTATION_LABEL_LEN + 1);
    for (label, field) in [
        ("", "roles"),
        (too_long.as_str(), "roles"),
        (" padded", "tags"),
        ("padded ", "tags"),
        ("tab\there", "tags"),
        ("line\nbreak", "roles"),
    ] {
        let mut doc = fixture();
        let roles: &[&str] = if field == "roles" { &[label] } else { &[] };
        let tags: &[&str] = if field == "tags" { &[label] } else { &[] };
        doc.annotations = vec![annotation(
            ObjectRef::Node { node: "arm".into() },
            roles,
            tags,
        )];
        assert!(
            matches!(doc.validate(), Err(ValidationError::InvalidValue { .. })),
            "{label:?} in {field} should be rejected"
        );
    }
}

#[test]
fn rejects_duplicate_label_but_accepts_case_variants() {
    let mut doc = fixture();
    doc.annotations = vec![annotation(
        ObjectRef::Node { node: "arm".into() },
        &["limb", "limb"],
        &[],
    )];
    assert_eq!(
        doc.validate(),
        Err(ValidationError::DuplicateReference {
            kind: "annotation label",
            path: "annotations[0].roles".to_owned(),
            target: "limb".to_owned(),
        })
    );

    doc.annotations[0].roles = vec!["limb".to_owned(), "Limb".to_owned()];
    doc.annotations[0].tags = vec!["limb".to_owned()];
    doc.validate().expect("labels are case-sensitive");
}

#[test]
fn label_grammar_is_shared_by_roles_and_tags() {
    assert!(is_valid_annotation_label("socket"));
    assert!(is_valid_annotation_label("root motion"));
    assert!(is_valid_annotation_label("phase_one"));
    assert!(is_valid_annotation_label(
        &"a".repeat(MAX_ANNOTATION_LABEL_LEN)
    ));
    assert!(!is_valid_annotation_label(""));
    assert!(!is_valid_annotation_label(" lead"));
    assert!(!is_valid_annotation_label("trail "));
    assert!(!is_valid_annotation_label(
        &"a".repeat(MAX_ANNOTATION_LABEL_LEN + 1)
    ));
    assert!(!is_valid_annotation_label("a\u{0}b"));
}

#[test]
fn annotation_helpers_query_roles_and_tags() {
    let entry = annotation(
        ObjectRef::Node { node: "arm".into() },
        &["limb"],
        &["upper"],
    );
    assert!(entry.has_role("limb"));
    assert!(entry.has_tag("upper"));
    assert!(!entry.has_role("upper"));
    assert!(!entry.is_empty());

    let empty = ObjectAnnotation::for_target(ObjectRef::Node { node: "arm".into() });
    assert!(empty.is_empty());
    assert_eq!(empty.target.label(), "node arm");
}

#[test]
fn kind_names_and_display_match_the_wire_encoding() {
    assert_eq!(
        Kind::Node.as_str(),
        serde_json::to_value(Kind::Node).unwrap()
    );
    assert_eq!(Kind::Attachment.to_string(), "attachment");
    assert_eq!(Kind::Texture.as_str(), "texture");
    let target = ObjectRef::Event {
        clip: "idle".into(),
        event: "footstep".into(),
    };
    assert_eq!(target.kind(), Kind::Event);
    assert_eq!(target.id(), "footstep");
    assert_eq!(target.owning_clip().map(|clip| clip.as_str()), Some("idle"));
    assert_eq!(target.to_string(), "event footstep");
    assert!(
        ObjectRef::Clip {
            clip: "idle".into()
        }
        .owning_clip()
        .is_none()
    );
}
