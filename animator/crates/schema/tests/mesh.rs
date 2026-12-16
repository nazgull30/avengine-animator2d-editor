//! Version-gated mesh attachments: parsing, validation and round trips.
//!
//! A `mesh` attachment is a v2-only, additive attachment kind. It carries its
//! own attachment-local vertices, one normalized UV per vertex, triangle vertex
//! indices and a source image reference. The schema never loads image bytes, so
//! these tests exercise encoding and validation only.

use avengine_animator_schema::{
    AnimDocument, AssetId, AttachmentKind, ContractError, MAX_MESH_VERTICES, SCHEMA_VERSION,
    SCHEMA_VERSION_V2, ValidationError, Vec2,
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
    };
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
        } => {
            assert_eq!(asset.as_str(), "hero_body");
            assert_eq!(*region, Some([0, 0, 64, 64]));
            assert_eq!(vertices, &quad_vertices());
            assert_eq!(uvs, &quad_uvs());
            assert_eq!(triangles, &quad_triangles());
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
fn image_region_validation_is_unchanged() {
    let mut doc = base_document();
    if let AttachmentKind::Image { region, .. } = attachment_kind_mut(&mut doc) {
        *region = Some([0, 0, 8, 0]);
    }
    assert_invalid(&doc, &format!("{KIND_PATH}.region"));
}
