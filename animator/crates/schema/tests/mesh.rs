//! Version-gated mesh attachments: parsing, validation and round trips.
//!
//! A `mesh` attachment is a v2-only, additive attachment kind. It carries its
//! own attachment-local vertices, one normalized UV per vertex, triangle vertex
//! indices and a source image reference. The schema never loads image bytes, so
//! these tests exercise encoding and validation only.

use avengine_animator_schema::{
    AnimDocument, AssetId, AttachmentKind, ContractError, MAX_MESH_VERTICES, MeshBoneInfluence,
    MeshBoneWeightLock, Node, NodeId, SCHEMA_VERSION, SCHEMA_VERSION_V2, Transform2d,
    ValidationError, Vec2,
};

const BASE_RON: &str = r#"(
    schema_version: 1,
    name: "mesh_rig",
    units: (pixels_per_unit: 1.0),
    skeleton: (
        nodes: [(
            id: "root",
            name: "Root",
            parent: None,
            rest: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
            local: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
            length: None,
        )],
    ),
    slots: [(
        id: "body",
        name: "Body",
        bone: "root",
        layer: "base",
        default_attachment: Some("body_mesh"),
        draw_order: 0,
    )],
    skins: [(
        id: "default",
        name: "Default",
        slots: [(
            slot: "body",
            attachments: [(
                id: "body_mesh",
                name: "Body",
                pivot: (offset: (x: 0.0, y: 0.0), rotation_rad: 0.0),
                kind: (kind: "image", asset: "hero_body", region: None, size: (x: 1.0, y: 1.0)),
            )],
        )],
    )],
    default_skin: "default",
    layers: [(
        id: "base",
        name: "Base",
        visible: true,
        locked: false,
        mask: None,
    )],
)"#;

/// Attachment path used by every assertion in this file.
const KIND_PATH: &str = "skins[0].slots[0].attachments[0].kind";

fn quad_vertices() -> Vec<Vec2> {
    vec![
        Vec2::new(0.0, 0.0),
        Vec2::new(1.0, 0.0),
        Vec2::new(1.0, 1.0),
        Vec2::new(0.0, 1.0),
    ]
}

fn quad_uvs() -> Vec<Vec2> {
    vec![
        Vec2::new(0.0, 1.0),
        Vec2::new(1.0, 1.0),
        Vec2::new(1.0, 0.0),
        Vec2::new(0.0, 0.0),
    ]
}

fn quad_triangles() -> Vec<[u16; 3]> {
    vec![[0, 1, 2], [0, 2, 3]]
}

fn base_document() -> AnimDocument {
    AnimDocument::from_ron(BASE_RON).expect("base document validates")
}

fn attachment_kind_mut(doc: &mut AnimDocument) -> &mut AttachmentKind {
    &mut doc.skins[0].slots[0].attachments[0].kind
}

/// Base document upgraded to v2 carrying the given mesh payload.
fn mesh_document(
    vertices: Vec<Vec2>,
    uvs: Vec<Vec2>,
    triangles: Vec<[u16; 3]>,
    region: Option<[u16; 4]>,
) -> AnimDocument {
    let mut doc = base_document();
    doc.schema_version = SCHEMA_VERSION_V2;
    *attachment_kind_mut(&mut doc) = AttachmentKind::Mesh {
        asset: AssetId::new("hero_body"),
        region,
        vertices,
        uvs,
        triangles,
        bone_influences: Vec::new(),
        bone_weight_locks: Vec::new(),
        corrective_shapes: Vec::new(),
    };
    doc
}

/// Valid quad mesh with two transformed skeleton bones and normalized weights.
fn weighted_quad_document() -> AnimDocument {
    let mut doc = quad_document();
    doc.skeleton.nodes.push(Node {
        id: NodeId::from("tip"),
        name: "Tip".to_owned(),
        parent: Some(NodeId::from("root")),
        rest: Transform2d {
            translation: Vec2::new(2.0, 1.0),
            rotation_rad: 0.5,
            scale: Vec2::ONE,
            shear: Vec2::ZERO,
        },
        local: Transform2d::IDENTITY,
        inherit_rotation: true,
        inherit_scale: true,
        length: None,
    });
    if let AttachmentKind::Mesh {
        bone_influences, ..
    } = attachment_kind_mut(&mut doc)
    {
        *bone_influences = vec![
            MeshBoneInfluence {
                bone: NodeId::from("root"),
                weights: vec![0.75; 4],
            },
            MeshBoneInfluence {
                bone: NodeId::from("tip"),
                weights: vec![0.25; 4],
            },
        ];
    }
    doc
}

/// The valid quad mesh used as the baseline for mutation tests.
fn quad_document() -> AnimDocument {
    mesh_document(
        quad_vertices(),
        quad_uvs(),
        quad_triangles(),
        Some([0, 0, 64, 64]),
    )
}

fn assert_invalid(doc: &AnimDocument, expected_path: &str) {
    match doc.validate() {
        Err(ValidationError::InvalidValue { path, .. }) => assert_eq!(path, expected_path),
        other => panic!("expected InvalidValue at {expected_path}, got {other:?}"),
    }
}

#[test]
fn mesh_roundtrips_through_ron_and_json() {
    let doc = quad_document();
    doc.validate().expect("mesh document validates");

    let ron = doc.to_ron().expect("RON serialization");
    assert!(ron.contains("kind: \"mesh\""), "RON carries the kind tag");
    let from_ron = AnimDocument::from_ron(&ron).expect("RON roundtrip parses");
    assert_eq!(doc, from_ron);

    let json = doc.to_json().expect("JSON serialization");
    assert!(
        json.contains("\"kind\": \"mesh\""),
        "JSON carries the kind tag"
    );
    let from_json = AnimDocument::from_json(&json).expect("JSON roundtrip parses");
    assert_eq!(doc, from_json);

    match &from_json.skins[0].slots[0].attachments[0].kind {
        AttachmentKind::Mesh {
            asset,
            region,
            vertices,
            uvs,
            triangles,
            bone_influences,
            bone_weight_locks,
            corrective_shapes: _,
        } => {
            assert_eq!(asset.as_str(), "hero_body");
            assert_eq!(*region, Some([0, 0, 64, 64]));
            assert_eq!(vertices, &quad_vertices());
            assert_eq!(uvs, &quad_uvs());
            assert_eq!(triangles, &quad_triangles());
            assert!(bone_influences.is_empty());
            assert!(bone_weight_locks.is_empty());
        }
        other => panic!("expected mesh attachment, got {other:?}"),
    }
}

#[test]
fn mesh_without_region_roundtrips() {
    let doc = mesh_document(quad_vertices(), quad_uvs(), quad_triangles(), None);
    doc.validate().expect("mesh without region validates");
    let json = doc.to_json().expect("JSON serialization");
    let from_json = AnimDocument::from_json(&json).expect("JSON roundtrip parses");
    assert_eq!(doc, from_json);
}

#[test]
fn v1_document_rejects_mesh_but_keeps_image_attachments() {
    let mut doc = quad_document();
    doc.schema_version = SCHEMA_VERSION;
    assert_eq!(
        doc.validate(),
        Err(ValidationError::VersionRestricted {
            path: KIND_PATH.to_owned(),
            feature: "mesh attachment",
            minimum_version: SCHEMA_VERSION_V2,
            found_version: SCHEMA_VERSION,
        })
    );

    // v1 without a mesh is untouched by the gate.
    let base = base_document();
    base.validate().expect("v1 image document still validates");
    let ron = base.to_ron().expect("v1 serialization");
    assert!(!ron.contains("kind: \"mesh\""));
}

#[test]
fn v1_document_with_mesh_fails_parse() {
    let mut doc = quad_document();
    doc.schema_version = SCHEMA_VERSION;
    let ron = doc
        .to_ron()
        .expect("serialize unvalidated v1 mesh document");
    assert!(matches!(
        AnimDocument::from_ron(&ron),
        Err(ContractError::Validation(
            ValidationError::VersionRestricted { .. }
        ))
    ));
}

#[test]
fn rejects_malformed_meshes() {
    // Fewer than three vertices cannot form a triangle.
    assert_invalid(
        &mesh_document(
            vec![Vec2::new(0.0, 0.0), Vec2::new(1.0, 0.0)],
            vec![Vec2::new(0.0, 0.0), Vec2::new(1.0, 0.0)],
            Vec::new(),
            None,
        ),
        &format!("{KIND_PATH}.vertices"),
    );

    // One UV per vertex is required.
    let mut uvs = quad_uvs();
    uvs.pop();
    assert_invalid(
        &mesh_document(quad_vertices(), uvs, quad_triangles(), None),
        &format!("{KIND_PATH}.uvs"),
    );

    // UVs are normalized to 0..=1.
    let mut uvs = quad_uvs();
    uvs[2] = Vec2::new(1.5, 0.5);
    assert_invalid(
        &mesh_document(quad_vertices(), uvs, quad_triangles(), None),
        &format!("{KIND_PATH}.uvs[2]"),
    );

    // Triangle indices must resolve to known vertices.
    let mut triangles = quad_triangles();
    triangles[1] = [0, 2, 9];
    assert_invalid(
        &mesh_document(quad_vertices(), quad_uvs(), triangles, None),
        &format!("{KIND_PATH}.triangles[1]"),
    );

    // Degenerate triangles are rejected.
    let mut triangles = quad_triangles();
    triangles[0] = [1, 1, 2];
    assert_invalid(
        &mesh_document(quad_vertices(), quad_uvs(), triangles, None),
        &format!("{KIND_PATH}.triangles[0]"),
    );

    // At least one triangle is required.
    assert_invalid(
        &mesh_document(quad_vertices(), quad_uvs(), Vec::new(), None),
        &format!("{KIND_PATH}.triangles"),
    );

    // A zero-area source region is rejected, exactly like an image region.
    assert_invalid(
        &mesh_document(
            quad_vertices(),
            quad_uvs(),
            quad_triangles(),
            Some([0, 0, 0, 32]),
        ),
        &format!("{KIND_PATH}.region"),
    );

    // Non-finite local vertex coordinates are rejected.
    let mut vertices = quad_vertices();
    vertices[1] = Vec2::new(f64::INFINITY, 0.0);
    assert!(matches!(
        mesh_document(vertices, quad_uvs(), quad_triangles(), None).validate(),
        Err(ValidationError::InvalidNumber { .. })
    ));

    // UV components must be finite, including NaN.
    for (uv, component) in [
        (Vec2::new(f64::NAN, 0.5), "x"),
        (Vec2::new(0.5, f64::NAN), "y"),
    ] {
        let mut uvs = quad_uvs();
        uvs[1] = uv;
        assert_eq!(
            mesh_document(quad_vertices(), uvs, quad_triangles(), None).validate(),
            Err(ValidationError::InvalidNumber {
                path: format!("{KIND_PATH}.uvs[1].{component}"),
            })
        );
    }

    // The image asset reference keeps the identifier grammar.
    let mut doc = quad_document();
    if let AttachmentKind::Mesh { asset, .. } = attachment_kind_mut(&mut doc) {
        *asset = AssetId::new("9bad asset");
    }
    assert!(matches!(
        doc.validate(),
        Err(ValidationError::InvalidId { kind: "asset", .. })
    ));
}

#[test]
fn rejects_clockwise_collinear_and_coincident_triangles() {
    // Clockwise winding has negative signed area.
    let mut triangles = quad_triangles();
    triangles[0] = [0, 2, 1];
    assert_invalid(
        &mesh_document(quad_vertices(), quad_uvs(), triangles, None),
        &format!("{KIND_PATH}.triangles[0]"),
    );

    // Three distinct collinear vertices have zero signed area.
    let collinear = vec![
        Vec2::new(0.0, 0.0),
        Vec2::new(1.0, 0.0),
        Vec2::new(2.0, 0.0),
    ];
    assert_invalid(
        &mesh_document(
            collinear,
            vec![Vec2::ZERO, Vec2::ZERO, Vec2::ZERO],
            vec![[0, 1, 2]],
            None,
        ),
        &format!("{KIND_PATH}.triangles[0]"),
    );

    // Distinct indices may still point at coincident vertices.
    let coincident = vec![
        Vec2::new(0.0, 0.0),
        Vec2::new(1.0, 0.0),
        Vec2::new(1.0, 0.0),
    ];
    assert_invalid(
        &mesh_document(
            coincident,
            vec![Vec2::ZERO, Vec2::ZERO, Vec2::ZERO],
            vec![[0, 1, 2]],
            None,
        ),
        &format!("{KIND_PATH}.triangles[0]"),
    );

    // Finite coordinates whose signed area overflows are rejected.
    let huge = vec![
        Vec2::new(-1.0e308, 0.0),
        Vec2::new(1.0e308, 0.0),
        Vec2::new(0.0, 1.0e308),
    ];
    assert_invalid(
        &mesh_document(
            huge,
            vec![Vec2::ZERO, Vec2::ZERO, Vec2::ZERO],
            vec![[0, 1, 2]],
            None,
        ),
        &format!("{KIND_PATH}.triangles[0]"),
    );

    // The area is translation-stable at large coordinates.
    let offset = 1.0e12;
    let shifted = vec![
        Vec2::new(offset, offset),
        Vec2::new(offset + 1.0, offset),
        Vec2::new(offset, offset + 1.0),
    ];
    mesh_document(
        shifted,
        vec![Vec2::ZERO, Vec2::ZERO, Vec2::ZERO],
        vec![[0, 1, 2]],
        None,
    )
    .validate()
    .expect("a CCW triangle at large coordinates validates");
}

#[test]
fn accepts_a_full_u16_index_space_and_rejects_more() {
    // 65_536 vertices still fit u16 indices 0..=65535.
    let mut vertices = quad_vertices();
    vertices.resize(MAX_MESH_VERTICES, Vec2::ZERO);
    let mut uvs = quad_uvs();
    uvs.resize(MAX_MESH_VERTICES, Vec2::ZERO);
    mesh_document(vertices, uvs, quad_triangles(), None)
        .validate()
        .expect("65536-vertex mesh validates");

    let mut vertices = quad_vertices();
    vertices.resize(MAX_MESH_VERTICES + 1, Vec2::ZERO);
    let mut uvs = quad_uvs();
    uvs.resize(MAX_MESH_VERTICES + 1, Vec2::ZERO);
    assert_invalid(
        &mesh_document(vertices, uvs, quad_triangles(), None),
        &format!("{KIND_PATH}.vertices"),
    );
}

#[test]
fn unweighted_mesh_omits_bone_influences_when_serialized() {
    let doc = quad_document();
    let ron = doc.to_ron().expect("RON serialization");
    let json = doc.to_json().expect("JSON serialization");
    assert!(!ron.contains("bone_influences"), "RON omits empty field");
    assert!(!json.contains("bone_influences"), "JSON omits empty field");
    assert_eq!(AnimDocument::from_ron(&ron).expect("RON parses"), doc);
    assert_eq!(AnimDocument::from_json(&json).expect("JSON parses"), doc);
}

#[test]
fn weighted_mesh_roundtrips_through_ron_and_json() {
    let doc = weighted_quad_document();
    doc.validate().expect("weighted mesh validates");

    let ron = doc.to_ron().expect("RON serialization");
    assert!(
        ron.contains("bone_influences"),
        "RON carries bone influences"
    );
    assert_eq!(AnimDocument::from_ron(&ron).expect("RON parses"), doc);

    let json = doc.to_json().expect("JSON serialization");
    assert!(
        json.contains("bone_influences"),
        "JSON carries bone influences"
    );
    let from_json = AnimDocument::from_json(&json).expect("JSON parses");
    assert_eq!(from_json, doc);

    let AttachmentKind::Mesh {
        bone_influences, ..
    } = &from_json.skins[0].slots[0].attachments[0].kind
    else {
        panic!("expected mesh attachment");
    };
    assert_eq!(bone_influences.len(), 2);
    assert_eq!(bone_influences[0].bone.as_str(), "root");
    assert_eq!(bone_influences[0].weights, vec![0.75; 4]);
    assert_eq!(bone_influences[1].bone.as_str(), "tip");
    assert_eq!(bone_influences[1].weights, vec![0.25; 4]);
}

#[test]
fn documented_bone_influence_aliases_parse_and_serialize_canonically() {
    let doc = weighted_quad_document();

    let json = doc.to_json().expect("JSON serialization");
    let alias_json = json
        .replace("\"bone_influences\"", "\"influences\"")
        .replace("\"weights\"", "\"vertex_weights\"");
    assert_ne!(alias_json, json);
    assert_eq!(
        AnimDocument::from_json(&alias_json).expect("JSON aliases parse"),
        doc
    );
    let canonical_json = doc.to_json().expect("canonical JSON serialization");
    assert!(canonical_json.contains("\"bone_influences\""));
    assert!(canonical_json.contains("\"weights\""));
    assert!(!canonical_json.contains("\"influences\""));
    assert!(!canonical_json.contains("\"vertex_weights\""));

    let ron = doc.to_ron().expect("RON serialization");
    let alias_ron = ron
        .replace("bone_influences", "influences")
        .replace("weights:", "vertex_weights:");
    assert_ne!(alias_ron, ron);
    assert_eq!(
        AnimDocument::from_ron(&alias_ron).expect("RON aliases parse"),
        doc
    );
    assert!(
        !ron.replace("bone_influences", "")
            .contains("vertex_weights")
    );
}

#[test]
fn rejects_malformed_mesh_bone_influences() {
    let influences_path = format!("{KIND_PATH}.bone_influences");

    // Unknown bone references are rejected by name.
    let mut doc = weighted_quad_document();
    if let AttachmentKind::Mesh {
        bone_influences, ..
    } = attachment_kind_mut(&mut doc)
    {
        bone_influences[1].bone = NodeId::from("missing");
    }
    assert_eq!(
        doc.validate(),
        Err(ValidationError::UnknownReference {
            kind: "node",
            from: format!("{influences_path}[1].bone"),
            target: "missing".to_owned(),
        })
    );

    // The same bone cannot appear twice.
    let mut doc = weighted_quad_document();
    if let AttachmentKind::Mesh {
        bone_influences, ..
    } = attachment_kind_mut(&mut doc)
    {
        bone_influences[1].bone = NodeId::from("root");
    }
    assert_eq!(
        doc.validate(),
        Err(ValidationError::DuplicateReference {
            kind: "node",
            path: format!("{influences_path}[1].bone"),
            target: "root".to_owned(),
        })
    );

    // One weight per vertex is required per bone.
    let mut doc = weighted_quad_document();
    if let AttachmentKind::Mesh {
        bone_influences, ..
    } = attachment_kind_mut(&mut doc)
    {
        bone_influences[0].weights.pop();
    }
    assert_invalid(&doc, &format!("{influences_path}[0].weights"));

    // Weights stay finite and within 0..=1.
    for (index, weight) in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY]
        .into_iter()
        .enumerate()
    {
        let mut doc = weighted_quad_document();
        if let AttachmentKind::Mesh {
            bone_influences, ..
        } = attachment_kind_mut(&mut doc)
        {
            bone_influences[0].weights[0] = weight;
        }
        assert_eq!(
            doc.validate(),
            Err(ValidationError::InvalidNumber {
                path: format!("{influences_path}[0].weights[0]"),
            }),
            "non-finite weight case {index} is rejected"
        );
    }

    let mut doc = weighted_quad_document();
    if let AttachmentKind::Mesh {
        bone_influences, ..
    } = attachment_kind_mut(&mut doc)
    {
        bone_influences[0].weights[1] = 1.5;
    }
    assert_invalid(&doc, &format!("{influences_path}[0].weights[1]"));

    let mut doc = weighted_quad_document();
    if let AttachmentKind::Mesh {
        bone_influences, ..
    } = attachment_kind_mut(&mut doc)
    {
        bone_influences[0].weights[2] = -0.25;
    }
    assert_invalid(&doc, &format!("{influences_path}[0].weights[2]"));

    // Every vertex's weights across bones sum to 1.
    let mut doc = weighted_quad_document();
    if let AttachmentKind::Mesh {
        bone_influences, ..
    } = attachment_kind_mut(&mut doc)
    {
        bone_influences[0].weights[3] = 0.5;
        bone_influences[1].weights[3] = 0.25;
    }
    assert_invalid(&doc, &influences_path);
}

#[test]
fn image_region_validation_is_unchanged() {
    let mut doc = base_document();
    if let AttachmentKind::Image { region, .. } = attachment_kind_mut(&mut doc) {
        *region = Some([0, 0, 8, 0]);
    }
    assert_invalid(&doc, &format!("{KIND_PATH}.region"));
}

fn lock_path(index: usize, member: &str) -> String {
    format!("{KIND_PATH}.bone_weight_locks[{index}].{member}")
}

fn locked_quad_document() -> AnimDocument {
    let mut doc = weighted_quad_document();
    if let AttachmentKind::Mesh {
        bone_weight_locks, ..
    } = attachment_kind_mut(&mut doc)
    {
        *bone_weight_locks = vec![
            MeshBoneWeightLock {
                bone: NodeId::from("tip"),
                vertices: vec![0, 2, 3],
            },
            MeshBoneWeightLock {
                bone: NodeId::from("root"),
                vertices: vec![1],
            },
        ];
    }
    doc
}

#[test]
fn mesh_without_weight_locks_omits_the_field() {
    let doc = weighted_quad_document();
    let ron = doc.to_ron().expect("RON serialization");
    let json = doc.to_json().expect("JSON serialization");
    assert!(!ron.contains("bone_weight_locks"), "RON omits empty locks");
    assert!(
        !json.contains("bone_weight_locks"),
        "JSON omits empty locks"
    );
    assert_eq!(AnimDocument::from_ron(&ron).expect("RON parses"), doc);
    assert_eq!(AnimDocument::from_json(&json).expect("JSON parses"), doc);
}

#[test]
fn mesh_weight_locks_roundtrip_through_ron_and_json() {
    let doc = locked_quad_document();
    doc.validate().expect("locked mesh validates");

    let ron = doc.to_ron().expect("RON serialization");
    assert!(ron.contains("bone_weight_locks"), "RON carries locks");
    assert_eq!(AnimDocument::from_ron(&ron).expect("RON parses"), doc);

    let json = doc.to_json().expect("JSON serialization");
    assert!(json.contains("bone_weight_locks"), "JSON carries locks");
    let from_json = AnimDocument::from_json(&json).expect("JSON parses");
    assert_eq!(from_json, doc);
    let AttachmentKind::Mesh {
        bone_weight_locks, ..
    } = &from_json.skins[0].slots[0].attachments[0].kind
    else {
        panic!("expected mesh attachment");
    };
    assert_eq!(bone_weight_locks.len(), 2);
    assert_eq!(bone_weight_locks[0].bone.as_str(), "tip");
    assert_eq!(bone_weight_locks[0].vertices, vec![0, 2, 3]);
    assert_eq!(bone_weight_locks[1].bone.as_str(), "root");
    assert_eq!(bone_weight_locks[1].vertices, vec![1]);
}

#[test]
fn documented_weight_lock_aliases_parse_and_serialize_canonically() {
    let doc = locked_quad_document();
    let json = doc.to_json().expect("JSON serialization");
    let mut value: serde_json::Value = serde_json::from_str(&json).expect("JSON parses");
    let kind = &mut value["skins"][0]["slots"][0]["attachments"][0]["kind"];
    let locks = kind["bone_weight_locks"]
        .as_array_mut()
        .expect("locks array");
    for lock in locks.iter_mut() {
        let object = lock.as_object_mut().expect("lock object");
        let vertices = object.remove("vertices").expect("lock vertices");
        object.insert("vertex_locks".to_owned(), vertices);
    }
    let aliased_locks = kind
        .as_object_mut()
        .expect("kind object")
        .remove("bone_weight_locks")
        .expect("locks field");
    kind.as_object_mut()
        .expect("kind object")
        .insert("weight_locks".to_owned(), aliased_locks);
    assert_eq!(
        AnimDocument::from_json(&value.to_string()).expect("JSON aliases parse"),
        doc
    );

    let canonical = doc.to_json().expect("canonical JSON");
    assert!(canonical.contains("bone_weight_locks"));
    assert!(!canonical.contains("\"weight_locks\""));
    assert!(!canonical.contains("vertex_locks"));
}

#[test]
fn rejects_malformed_mesh_weight_locks() {
    // Unknown bone references are rejected by name.
    let mut doc = locked_quad_document();
    if let AttachmentKind::Mesh {
        bone_weight_locks, ..
    } = attachment_kind_mut(&mut doc)
    {
        bone_weight_locks[0].bone = NodeId::from("missing");
    }
    assert_eq!(
        doc.validate(),
        Err(ValidationError::UnknownReference {
            kind: "node",
            from: lock_path(0, "bone"),
            target: "missing".to_owned(),
        })
    );

    // A lock bone without an influence row has no value to protect.
    let mut doc = locked_quad_document();
    doc.skeleton.nodes.push(Node {
        id: NodeId::from("extra"),
        name: "Extra".to_owned(),
        parent: Some(NodeId::from("root")),
        rest: Transform2d::IDENTITY,
        local: Transform2d::IDENTITY,
        inherit_rotation: true,
        inherit_scale: true,
        length: None,
    });
    if let AttachmentKind::Mesh {
        bone_weight_locks, ..
    } = attachment_kind_mut(&mut doc)
    {
        bone_weight_locks[0].bone = NodeId::from("extra");
    }
    match doc.validate() {
        Err(ValidationError::InvalidValue { path, .. }) => assert_eq!(path, lock_path(0, "bone")),
        other => panic!("expected InvalidValue for a lock without a row, got {other:?}"),
    }

    // A bone may appear in at most one lock row.
    let mut doc = locked_quad_document();
    if let AttachmentKind::Mesh {
        bone_weight_locks, ..
    } = attachment_kind_mut(&mut doc)
    {
        bone_weight_locks[1].bone = NodeId::from("tip");
    }
    assert_eq!(
        doc.validate(),
        Err(ValidationError::DuplicateReference {
            kind: "node",
            path: lock_path(1, "bone"),
            target: "tip".to_owned(),
        })
    );

    // A lock needs at least one vertex.
    let mut doc = locked_quad_document();
    if let AttachmentKind::Mesh {
        bone_weight_locks, ..
    } = attachment_kind_mut(&mut doc)
    {
        bone_weight_locks[0].vertices.clear();
    }
    assert_invalid(&doc, &lock_path(0, "vertices"));

    // Lock vertices stay in range.
    let mut doc = locked_quad_document();
    if let AttachmentKind::Mesh {
        bone_weight_locks, ..
    } = attachment_kind_mut(&mut doc)
    {
        bone_weight_locks[0].vertices = vec![0, 4];
    }
    assert_invalid(
        &doc,
        &format!("{KIND_PATH}.bone_weight_locks[0].vertices[1]"),
    );

    // Lock vertices are unique and sorted.
    for vertices in [vec![1, 1], vec![2, 1]] {
        let mut doc = locked_quad_document();
        if let AttachmentKind::Mesh {
            bone_weight_locks, ..
        } = attachment_kind_mut(&mut doc)
        {
            bone_weight_locks[0].vertices = vertices;
        }
        assert_invalid(
            &doc,
            &format!("{KIND_PATH}.bone_weight_locks[0].vertices[1]"),
        );
    }
}
