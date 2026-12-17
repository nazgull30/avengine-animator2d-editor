//! Document-command tests for annotations: generic custom roles and tags on
//! arbitrary objects, canonical ordering, the label contract and the reference
//! lifecycle (an annotation never outlives the object it describes).
use avengine_animator_document::{
    Command, DocumentStore, ErrorCode, find_object_annotation, object_roles, object_tags,
    remove_object_annotation, set_object_annotation, targets_with_role, targets_with_tag,
};
use avengine_animator_schema::{
    AnimDocument, AttachmentId, ClipId, ClipMaskId, ConstraintId, ConstraintKind, LayerId, MaskId,
    NodeId, ObjectAnnotation, ObjectKind, ObjectRef, PoseId, SCHEMA_VERSION, SCHEMA_VERSION_V3,
    SCHEMA_VERSION_V4, SkinId, SlotId, ValidationError, Vec2,
};
use serde_json::{Value, json};

const ORBIT_JSON: &str = include_str!("../../../editor/demo/orbit.json");

fn orbit_document() -> AnimDocument {
    AnimDocument::from_json(ORBIT_JSON).expect("orbit fixture is valid")
}

fn node(id: &str) -> ObjectRef {
    ObjectRef::Node {
        node: NodeId::from(id),
    }
}

fn set_annotation(target: ObjectRef, roles: &[&str], tags: &[&str]) -> Command {
    Command::SetObjectAnnotation {
        target,
        roles: roles.iter().map(|role| (*role).to_owned()).collect(),
        tags: tags.iter().map(|tag| (*tag).to_owned()).collect(),
    }
}

fn entries(document: &AnimDocument) -> Vec<(String, Vec<String>, Vec<String>)> {
    document
        .annotations
        .iter()
        .map(|entry| {
            (
                entry.target.label(),
                entry.roles.clone(),
                entry.tags.clone(),
            )
        })
        .collect()
}

#[test]
fn set_and_remove_annotation_through_the_store() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    let revision = store
        .apply(
            0,
            set_annotation(node("chest"), &["socket"], &["upper_body"]),
        )
        .expect("annotation is accepted");
    assert_eq!(revision, 1);

    let annotation =
        find_object_annotation(store.document(), &node("chest")).expect("annotation is stored");
    assert_eq!(annotation.roles, vec!["socket".to_owned()]);
    assert_eq!(annotation.tags, vec!["upper_body".to_owned()]);
    assert_eq!(object_roles(store.document(), &node("chest")), ["socket"]);
    assert_eq!(
        object_roles(store.document(), &node("pelvis")),
        Vec::<String>::new()
    );
    assert_eq!(
        object_tags(store.document(), &node("chest")),
        ["upper_body"]
    );

    // Replacing keeps one entry per target instead of appending.
    let revision = store
        .apply(
            1,
            set_annotation(node("chest"), &["socket", "ik_root"], &[]),
        )
        .expect("annotation is replaced");
    assert_eq!(revision, 2);
    assert_eq!(store.document().annotations.len(), 1);
    assert_eq!(store.document().annotations[0].tags, Vec::<String>::new());

    let revision = store
        .apply(
            2,
            Command::RemoveObjectAnnotation {
                target: node("chest"),
            },
        )
        .expect("annotation is removed");
    assert_eq!(revision, 3);
    assert!(store.document().annotations.is_empty());
    // Removing an absent annotation is still an accepted no-op edit.
    let revision = store
        .apply(
            3,
            Command::RemoveObjectAnnotation {
                target: node("chest"),
            },
        )
        .expect("second removal is a no-op");
    assert_eq!(revision, 4);
}

#[test]
fn empty_roles_and_tags_remove_the_entry() {
    let mut document = orbit_document();
    assert!(
        set_object_annotation(
            &mut document,
            node("head"),
            vec!["socket".into()],
            Vec::new()
        )
        .expect("annotation stores")
    );
    assert_eq!(document.annotations.len(), 1);
    assert!(
        !set_object_annotation(&mut document, node("head"), Vec::new(), Vec::new())
            .expect("empty annotation clears")
    );
    assert!(document.annotations.is_empty());
    document.validate().expect("cleared document validates");
}

#[test]
fn annotations_keep_canonical_target_order() {
    let mut document = orbit_document();
    let slot = ObjectRef::Slot {
        slot: SlotId::from("slot.head"),
    };
    let clip = ObjectRef::Clip {
        clip: ClipId::from("wave"),
    };
    // Insertion order is deliberately not the reference order; the stored list
    // is ordered by ObjectRef so the same edits always serialize identically.
    for target in [slot.clone(), clip.clone(), node("root")] {
        set_object_annotation(&mut document, target, vec!["x".into()], Vec::new())
            .expect("annotation stores");
    }
    let labels: Vec<&str> = document
        .annotations
        .iter()
        .map(|entry| entry.target.kind().as_str())
        .collect();
    assert_eq!(labels, vec!["node", "slot", "clip"]);
    assert_eq!(
        document.annotations[0].target,
        node("root"),
        "targets are ordered by kind then id"
    );

    let ron = document.to_ron().expect("RON serialization");
    let reparsed = AnimDocument::from_ron(&ron).expect("RON round trip");
    assert_eq!(reparsed, document);
    let json = document.to_json().expect("JSON serialization");
    assert_eq!(
        AnimDocument::from_json(&json).expect("JSON round trip"),
        document
    );
}

#[test]
fn every_referenceable_kind_resolves_and_is_stored() {
    let mut document = orbit_document();
    let attachment = document.skins[0].slots[0].attachments[0].id.clone();
    let targets = [
        node("root"),
        ObjectRef::Slot {
            slot: SlotId::from("slot.head"),
        },
        ObjectRef::Skin {
            skin: SkinId::from("orbit"),
        },
        ObjectRef::Attachment { attachment },
        ObjectRef::Layer {
            layer: LayerId::from("body"),
        },
        ObjectRef::Clip {
            clip: ClipId::from("wave"),
        },
    ];
    for (index, target) in targets.iter().enumerate() {
        assert!(target.resolves_in(&document), "{} resolves", target.label());
        set_object_annotation(
            &mut document,
            target.clone(),
            vec![format!("role_{index}")],
            vec![format!("tag_{index}")],
        )
        .expect("annotation stores");
    }
    document.validate().expect("all annotations validate");
    assert_eq!(document.annotations.len(), targets.len());
    assert_eq!(
        targets_with_role(&document, "role_1"),
        vec![&targets[1]],
        "roles are queryable per target"
    );
    assert_eq!(targets_with_tag(&document, "tag_5"), vec![&targets[5]]);
}

#[test]
fn unknown_targets_are_rejected_without_a_commit() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    for target in [
        node("missing"),
        ObjectRef::Slot {
            slot: SlotId::from("slot.missing"),
        },
        ObjectRef::Attachment {
            attachment: AttachmentId::from("missing"),
        },
        ObjectRef::Constraint {
            constraint: ConstraintId::from("missing"),
        },
        ObjectRef::Mask {
            mask: MaskId::from("missing"),
        },
        ObjectRef::Pose {
            pose: PoseId::from("missing"),
        },
        ObjectRef::Event {
            clip: ClipId::from("wave"),
            event: "missing".into(),
        },
        ObjectRef::Event {
            clip: ClipId::from("missing"),
            event: "hit".into(),
        },
    ] {
        let error = store
            .apply(0, set_annotation(target.clone(), &["role"], &[]))
            .expect_err("dangling target is rejected");
        assert_eq!(error.code, ErrorCode::UnknownId, "{}", target.label());
        assert_eq!(store.revision(), 0);
        assert!(store.document().annotations.is_empty());
    }
}

#[test]
fn invalid_and_duplicate_labels_are_invalid_arguments() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    for command in [
        set_annotation(node("chest"), &[""], &[]),
        set_annotation(node("chest"), &[], &[" leading"]),
        set_annotation(node("chest"), &["role", "role"], &[]),
        set_annotation(node("chest"), &[], &["tag", "tag"]),
    ] {
        let error = store
            .apply(0, command)
            .expect_err("invalid label is rejected");
        assert_eq!(error.code, ErrorCode::InvalidArgument);
        assert_eq!(store.revision(), 0);
    }
}

#[test]
fn deleting_an_object_drops_its_annotation() {
    let document = orbit_document();
    let mut store = DocumentStore::new(document).expect("valid store");
    let revision = store
        .apply(
            0,
            Command::AddConstraint {
                id: ConstraintId::from("look"),
                name: "Look".to_owned(),
                enabled: true,
                blend: 1.0,
                kind: ConstraintKind::LookAt {
                    node: NodeId::from("head"),
                    target: Vec2::new(1.0, 0.0),
                    offset_rad: 0.0,
                    max_angle_rad: None,
                },
            },
        )
        .expect("constraint is added");
    let revision = store
        .apply(
            revision,
            set_annotation(
                ObjectRef::Constraint {
                    constraint: ConstraintId::from("look"),
                },
                &["solver"],
                &[],
            ),
        )
        .expect("annotation is accepted");
    assert_eq!(store.document().annotations.len(), 1);

    let revision = store
        .apply(
            revision,
            Command::DeleteConstraint {
                id: ConstraintId::from("look"),
            },
        )
        .expect("constraint is deleted");
    assert!(store.document().annotations.is_empty());
    assert_eq!(store.revision(), revision);
    store
        .document()
        .validate()
        .expect("deleted object leaves no dangling annotation");
}

#[test]
fn replacing_a_document_with_a_dangling_annotation_is_rejected() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    let mut replacement = orbit_document();
    replacement.annotations = vec![ObjectAnnotation::for_target(ObjectRef::Node {
        node: NodeId::from("missing"),
    })];
    replacement.annotations[0].roles = vec!["limb".to_owned()];
    let error = store
        .apply(
            0,
            Command::ReplaceDocument {
                document: replacement,
            },
        )
        .expect_err("dangling annotation rejects the replacement");
    assert_eq!(error.code, ErrorCode::InvalidDocument);
    assert_eq!(store.revision(), 0);
    assert!(store.document().annotations.is_empty());

    // A replacement that drops the annotated object entirely fails the same
    // way, so the store cannot silently keep a reference to a removed object.
    let mut replacement = orbit_document();
    replacement.annotations = vec![ObjectAnnotation::for_target(node("chest"))];
    replacement.annotations[0].tags = vec!["upper".to_owned()];
    let revision = store
        .apply(
            0,
            Command::ReplaceDocument {
                document: replacement,
            },
        )
        .expect("annotation with a live target is accepted");
    assert_eq!(store.document().annotations.len(), 1);
    assert_eq!(store.revision(), revision);

    let mut replacement = orbit_document();
    replacement
        .skeleton
        .nodes
        .retain(|entry| entry.id.as_str() != "chest");
    replacement.annotations = vec![ObjectAnnotation::for_target(node("chest"))];
    replacement.annotations[0].tags = vec!["upper".to_owned()];
    let error = store
        .apply(
            revision,
            Command::ReplaceDocument {
                document: replacement,
            },
        )
        .expect_err("annotation outliving its object is rejected");
    assert_eq!(error.code, ErrorCode::InvalidDocument);
    assert_eq!(error.variant.as_deref(), Some("UnknownReference"));
}

#[test]
fn undo_restores_previous_annotations() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    let revision = store
        .apply(0, set_annotation(node("chest"), &["socket"], &["upper"]))
        .expect("annotation is accepted");
    assert_eq!(store.document().annotations.len(), 1);
    let revision = store.undo(revision).expect("undo succeeds");
    assert!(store.document().annotations.is_empty());
    assert_eq!(store.revision(), revision);
    let revision = store.redo(revision).expect("redo succeeds");
    assert_eq!(store.document().annotations.len(), 1);
    assert_eq!(store.revision(), revision);
}

#[test]
fn annotation_wire_shape_is_a_tagged_command() {
    let command = set_annotation(
        ObjectRef::Attachment {
            attachment: AttachmentId::from("orbit.thigh.L"),
        },
        &["socket"],
        &["left"],
    );
    let value = serde_json::to_value(&command).expect("command serializes");
    assert_eq!(value["type"], "set_object_annotation");
    assert_eq!(value["target"]["kind"], "attachment");
    assert_eq!(value["target"]["attachment"], "orbit.thigh.L");
    assert_eq!(value["roles"], json!(["socket"]));
    assert_eq!(value["tags"], json!(["left"]));

    // Omitted label lists default to empty, so a removal-only edit can send just
    // the target.
    let parsed: Command = serde_json::from_value(json!({
        "type": "set_object_annotation",
        "target": { "kind": "node", "node": "chest" },
    }))
    .expect("partial command parses");
    assert_eq!(
        parsed,
        Command::SetObjectAnnotation {
            target: node("chest"),
            roles: Vec::new(),
            tags: Vec::new(),
        }
    );

    let removed: Command = serde_json::from_value(json!({
        "type": "remove_object_annotation",
        "target": { "kind": "clip", "clip": "wave" },
    }))
    .expect("removal command parses");
    assert_eq!(
        removed,
        Command::RemoveObjectAnnotation {
            target: ObjectRef::Clip {
                clip: ClipId::from("wave"),
            },
        }
    );
}

#[test]
fn annotation_kinds_are_distinct_reference_namespaces() {
    let mut document = orbit_document();
    // The slot id exists, but as a slot; a node reference with that spelling is
    // a different typed reference and must not resolve.
    let slot_id = document.slots[0].id.clone();
    let as_node = ObjectRef::Node {
        node: NodeId::from(slot_id.as_str()),
    };
    assert!(!as_node.resolves_in(&document));
    assert_eq!(as_node.kind(), ObjectKind::Node);
    assert!(!remove_object_annotation(&mut document, &as_node));

    let actual = ObjectRef::Slot { slot: slot_id };
    set_object_annotation(&mut document, actual, vec!["socket".into()], Vec::new())
        .expect("slot annotation stores");
    assert_eq!(entries(&document).len(), 1);
    assert_eq!(document.annotations[0].target.kind(), ObjectKind::Slot);
}

#[test]
fn document_version_is_untouched_by_annotations() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    let revision = store
        .apply(0, set_annotation(node("chest"), &["socket"], &[]))
        .expect("annotation is accepted");
    assert_eq!(store.document().schema_version, 1);
    assert!(store.document().schema_version != SCHEMA_VERSION_V3);
    assert_eq!(revision, 1);
    let value: Value =
        serde_json::from_str(&store.snapshot_json()).expect("snapshot is a JSON object");
    assert_eq!(value["document"]["annotations"][0]["roles"][0], "socket");
}

#[test]
fn annotation_reference_errors_are_reported_per_kind() {
    let mut document = orbit_document();
    document.annotations = vec![ObjectAnnotation::for_target(ObjectRef::Attachment {
        attachment: AttachmentId::from("nope"),
    })];
    document.annotations[0].roles = vec!["socket".to_owned()];
    assert_eq!(
        document.validate(),
        Err(ValidationError::UnknownReference {
            kind: "attachment",
            from: "annotations[0].target".to_owned(),
            target: "nope".to_owned(),
        })
    );
}

#[test]
fn annotations_survive_v4_mask_edits_and_format_round_trips() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    let targets = [
        node("chest"),
        ObjectRef::Slot {
            slot: SlotId::from("slot.head"),
        },
        ObjectRef::Clip {
            clip: ClipId::from("wave"),
        },
    ];
    for (revision, target) in targets.iter().enumerate() {
        store
            .apply(
                revision as u64,
                set_annotation(target.clone(), &["socket"], &["semantic"]),
            )
            .expect("annotation is accepted");
    }
    assert_eq!(store.document().schema_version, SCHEMA_VERSION);

    // Authoring a mask upgrades the same revision to v4 without disturbing the
    // annotations that were already stored.
    store
        .apply(
            3,
            Command::SetSlotRangeMask {
                id: ClipMaskId::from("clip_torso"),
                name: "Torso Clip".to_owned(),
                bone: NodeId::from("chest"),
                polygon: vec![
                    Vec2::new(-1.0, -1.0),
                    Vec2::new(1.0, -1.0),
                    Vec2::new(1.0, 1.0),
                ],
                first: SlotId::from("slot.shin.L"),
                last: SlotId::from("slot.shin.R"),
                invert: false,
            },
        )
        .expect("mask is authored");

    let check = |document: &AnimDocument| {
        assert_eq!(document.schema_version, SCHEMA_VERSION_V4);
        assert_eq!(document.slot_range_masks.len(), 1);
        assert_eq!(document.annotations.len(), targets.len());
        for target in &targets {
            let annotation = find_object_annotation(document, target)
                .unwrap_or_else(|| panic!("annotation for {} is kept", target.label()));
            assert_eq!(annotation.roles, vec!["socket".to_owned()]);
            assert_eq!(annotation.tags, vec!["semantic".to_owned()]);
        }
    };
    check(store.document());

    // The annotated v4 document persists through RON and JSON unchanged, so a
    // reload keeps both the mask and every annotation.
    let ron = store.document().to_ron().expect("v4 document serializes");
    assert!(ron.contains("annotations:"), "{ron}");
    assert!(ron.contains("slot_range_masks:"), "{ron}");
    let reparsed = AnimDocument::from_ron(&ron).expect("v4 RON round-trips");
    assert_eq!(&reparsed, store.document());
    let json = store.document().to_json().expect("v4 document serializes");
    let reparsed = AnimDocument::from_json(&json).expect("v4 JSON round-trips");
    assert_eq!(&reparsed, store.document());

    // Removing the mask leaves the document at v4 and keeps the annotations.
    store
        .apply(
            4,
            Command::RemoveSlotRangeMask {
                id: ClipMaskId::from("clip_torso"),
            },
        )
        .expect("mask is removed");
    assert!(store.document().slot_range_masks.is_empty());
    assert_eq!(store.document().schema_version, SCHEMA_VERSION_V4);
    assert_eq!(store.document().annotations.len(), targets.len());
    for target in &targets {
        assert!(find_object_annotation(store.document(), target).is_some());
    }

    // Undo and redo step over both constructs together, never losing one.
    store.undo(5).expect("undo restores the mask");
    check(store.document());
    store.redo(6).expect("redo removes the mask again");
    assert_eq!(store.document().annotations.len(), targets.len());
}
