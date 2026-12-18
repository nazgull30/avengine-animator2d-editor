//! Linked mesh attachments: version gating, link rules and round trips.
//!
//! A `linked_mesh` attachment is the v3 additive attachment kind. It carries a
//! stable `source` attachment id, its own `asset` and `region`, and no geometry:
//! vertices, UVs, triangles and bone weights are borrowed from a concrete
//! `mesh` attachment of the same slot at sample time. These tests exercise
//! encoding and validation only; the schema never resolves or draws anything.

use avengine_animator_schema::{
    AnimDocument, Attachment, AttachmentId, AttachmentKind, ContractError, Pivot,
    SCHEMA_VERSION_V2, SCHEMA_VERSION_V3, SCHEMA_VERSION_V9, Slot, SlotId, SlotSkin,
    ValidationError, Vec2,
};

const LINKED_RON: &str = r#"(
    schema_version: 3,
    name: "linked_mesh",
    units: (pixels_per_unit: 1.0),
    skeleton: (nodes: [(
        id: "root",
        name: "Root",
        parent: None,
        rest: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
        local: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
        length: None,
    )]),
    slots: [(
        id: "body",
        name: "Body",
        bone: "root",
        layer: "base",
        default_attachment: Some("body_mesh"),
        draw_order: 0,
    )],
    skins: [
        (
            id: "default",
            name: "Default",
            slots: [(
                slot: "body",
                attachments: [(
                    id: "body_mesh",
                    name: "Body",
                    pivot: (offset: (x: 0.0, y: 0.0), rotation_rad: 0.0),
                    kind: (
                        kind: "mesh",
                        asset: "hero_body",
                        region: None,
                        vertices: [(x: 0.0, y: 0.0), (x: 1.0, y: 0.0), (x: 0.0, y: 1.0)],
                        uvs: [(x: 0.0, y: 0.0), (x: 1.0, y: 0.0), (x: 0.0, y: 1.0)],
                        triangles: [[0, 1, 2]],
                        bone_influences: [(bone: "root", weights: [1.0, 1.0, 1.0])],
                    ),
                )],
            )],
        ),
        (
            id: "alt",
            name: "Alt",
            slots: [(
                slot: "body",
                attachments: [(
                    id: "body_mesh_alt",
                    name: "Body Alt",
                    pivot: (offset: (x: 2.0, y: -1.0), rotation_rad: 0.0),
                    kind: (
                        kind: "linked_mesh",
                        source: "body_mesh",
                        asset: "hero_body_alt",
                        region: Some([4, 8, 16, 16]),
                    ),
                )],
            )],
        ),
    ],
    default_skin: "default",
    layers: [(id: "base", name: "Base", visible: true, locked: false, mask: None)],
)"#;

const LINK_PATH: &str = "skins[1].slots[0].attachments[0].kind.source";

fn fixture() -> AnimDocument {
    AnimDocument::from_ron(LINKED_RON).expect("linked mesh fixture validates")
}

fn linked_kind_mut(doc: &mut AnimDocument) -> &mut AttachmentKind {
    &mut doc.skins[1].slots[0].attachments[0].kind
}

fn linked_attachment(source: &str, asset: &str) -> Attachment {
    Attachment {
        id: "extra_link".into(),
        name: String::new(),
        pivot: Pivot::ZERO,
        kind: AttachmentKind::LinkedMesh {
            source: AttachmentId::from(source),
            asset: asset.into(),
            region: None,
        },
    }
}

fn assert_invalid(doc: &AnimDocument, expected: &ValidationError) {
    match doc.validate() {
        Err(error) => assert_eq!(&error, expected, "unexpected validation error"),
        Ok(()) => panic!("expected {expected:?}, but the document validated"),
    }
}

#[test]
fn linked_mesh_roundtrips_through_ron_and_json() {
    let doc = fixture();
    let ron = doc.to_ron().expect("fixture serializes as RON");
    let json = doc.to_json().expect("fixture serializes as JSON");

    assert_eq!(AnimDocument::from_ron(&ron).expect("RON re-parses"), doc);
    assert_eq!(AnimDocument::from_json(&json).expect("JSON re-parses"), doc);

    let reparsed = AnimDocument::from_json(&json).expect("JSON re-parses");
    let AttachmentKind::LinkedMesh {
        source,
        asset,
        region,
    } = &reparsed.skins[1].slots[0].attachments[0].kind
    else {
        panic!("link stays a linked mesh");
    };
    assert_eq!(source, &AttachmentId::from("body_mesh"));
    assert_eq!(asset.as_str(), "hero_body_alt");
    assert_eq!(*region, Some([4, 8, 16, 16]));

    // The link carries its own asset and region but never duplicates the
    // source geometry, UVs or weights in the document.
    assert!(json.contains("\"kind\": \"linked_mesh\""));
    let link_json = json_linked_kind(&json);
    for absent in ["vertices", "uvs", "triangles", "bone_influences"] {
        assert!(
            !link_json.contains(absent),
            "linked mesh must not duplicate {absent}: {link_json}"
        );
    }
}

/// Extract the serialized `kind` object of the linked attachment.
fn json_linked_kind(json: &str) -> String {
    let value: serde_json::Value = serde_json::from_str(json).expect("valid JSON");
    value["skins"][1]["slots"][0]["attachments"][0]["kind"]
        .to_string()
}

#[test]
fn linked_mesh_without_region_roundtrips() {
    let mut doc = fixture();
    *linked_kind_mut(&mut doc) = AttachmentKind::LinkedMesh {
        source: "body_mesh".into(),
        asset: "hero_body_alt".into(),
        region: None,
    };
    doc.validate().expect("region is optional for a link");
    let json = doc.to_json().expect("serializes");
    assert!(json_linked_kind(&json).contains("\"region\":null"));
    assert_eq!(AnimDocument::from_json(&json).expect("re-parses"), doc);
    assert_eq!(AnimDocument::from_ron(&doc.to_ron().unwrap()).unwrap(), doc);
}

#[test]
fn versions_below_three_reject_linked_mesh() {
    let v2 = LINKED_RON.replacen("schema_version: 3", "schema_version: 2", 1);
    match AnimDocument::from_ron(&v2) {
        Err(ContractError::Validation(ValidationError::VersionRestricted {
            path,
            feature,
            minimum_version,
            found_version,
        })) => {
            assert_eq!(path, "skins[1].slots[0].attachments[0].kind");
            assert_eq!(feature, "linked mesh attachment");
            assert_eq!(minimum_version, SCHEMA_VERSION_V3);
            assert_eq!(found_version, SCHEMA_VERSION_V2);
        }
        other => panic!("v2 must reject a linked mesh, got {other:?}"),
    }

    let unknown = LINKED_RON.replacen("schema_version: 3", "schema_version: 10", 1);
    match AnimDocument::from_ron(&unknown) {
        Err(ContractError::Validation(ValidationError::UnsupportedVersion {
            found,
            supported,
        })) => {
            assert_eq!((found, supported), (10, SCHEMA_VERSION_V9));
        }
        other => panic!("unknown versions must be rejected, got {other:?}"),
    }
}

#[test]
fn missing_source_is_rejected() {
    let mut doc = fixture();
    *linked_kind_mut(&mut doc) = AttachmentKind::LinkedMesh {
        source: "absent".into(),
        asset: "hero_body_alt".into(),
        region: None,
    };
    assert_invalid(
        &doc,
        &ValidationError::UnknownReference {
            kind: "mesh attachment",
            from: LINK_PATH.to_owned(),
            target: "absent".to_owned(),
        },
    );
}

#[test]
fn recursive_link_is_rejected() {
    let mut doc = fixture();
    doc.skins[1].slots[0]
        .attachments
        .push(linked_attachment("body_mesh_alt", "hero_body_alt"));
    assert_invalid(
        &doc,
        &ValidationError::InvalidValue {
            path: "skins[1].slots[0].attachments[1].kind.source".to_owned(),
            message: "linked mesh source must be a concrete mesh attachment".to_owned(),
        },
    );
}

#[test]
fn non_mesh_source_is_rejected() {
    let mut doc = fixture();
    doc.skins[0].slots[0].attachments.push(Attachment {
        id: "body_image".into(),
        name: String::new(),
        pivot: Pivot::ZERO,
        kind: AttachmentKind::Image {
            asset: "hero_body".into(),
            region: None,
            size: Vec2::new(1.0, 1.0),
        },
    });
    *linked_kind_mut(&mut doc) = AttachmentKind::LinkedMesh {
        source: "body_image".into(),
        asset: "hero_body_alt".into(),
        region: None,
    };
    assert_invalid(
        &doc,
        &ValidationError::InvalidValue {
            path: LINK_PATH.to_owned(),
            message: "linked mesh source must be a concrete mesh attachment".to_owned(),
        },
    );
}

#[test]
fn cross_slot_link_is_rejected() {
    let mut doc = fixture();
    doc.slots.push(Slot {
        id: SlotId::from("cape"),
        name: String::new(),
        bone: "root".into(),
        layer: "base".into(),
        default_attachment: None,
        draw_order: 1,
        blend_mode: avengine_animator_schema::BlendMode::Normal,
        tint: Default::default(),
        dark_tint: None,
    });
    doc.skins[1].slots.push(SlotSkin {
        slot: SlotId::from("cape"),
        attachments: vec![linked_attachment("body_mesh", "hero_body_alt")],
    });
    assert_invalid(
        &doc,
        &ValidationError::InvalidValue {
            path: "skins[1].slots[1].attachments[0].kind.source".to_owned(),
            message: "linked mesh source must belong to the same slot".to_owned(),
        },
    );
}

#[test]
fn linked_mesh_targets_may_live_in_different_skins_of_one_slot() {
    // The default skin holds the concrete mesh, the alt skin links to it. That
    // is the intended skin-switching shape and must validate.
    let doc = fixture();
    doc.validate().expect("cross-skin, same-slot link is valid");
    assert_eq!(doc.schema_version, SCHEMA_VERSION_V3);
}

#[test]
fn concrete_mesh_source_is_unchanged_by_the_link() {
    let doc = fixture();
    let link_asset = match &doc.skins[1].slots[0].attachments[0].kind {
        AttachmentKind::LinkedMesh { asset, .. } => asset,
        other => panic!("fixture link is a linked mesh, got {other:?}"),
    };
    let AttachmentKind::Mesh { asset, .. } = &doc.skins[0].slots[0].attachments[0].kind else {
        panic!("fixture source is a concrete mesh");
    };
    assert_ne!(asset, link_asset, "the link carries its own texture");
}
