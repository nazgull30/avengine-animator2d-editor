//! Pose-driven corrective mesh shapes: encoding, compatibility and malformed
//! input.
//!
//! `AttachmentKind::Mesh::corrective_shapes` is optional v2 content on a mesh
//! already gated by v2. These tests cover wire compatibility for meshes without
//! correctives and the validation of driver, angle-arc and sparse-offset
//! references; sampling and blending are covered by the runtime suite.

use avengine_animator_schema::{
    AnimDocument, AttachmentKind, CorrectiveShapeId, MeshCorrectiveShape, MeshVertexOffset, NodeId,
    ValidationError, Vec2,
};

/// v2 quad mesh on `root` with a second, unused `arm` bone available as a
/// driver. No mesh carries correctives, so this is exactly the wire shape a
/// project written before the feature has.
const V2_RON: &str = r#"(
    schema_version: 2,
    name: "correctives",
    units: (pixels_per_unit: 1.0),
    skeleton: (
        nodes: [
            (
                id: "root",
                name: "Root",
                parent: None,
                rest: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                local: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                length: None,
            ),
            (
                id: "arm",
                name: "Arm",
                parent: Some("root"),
                rest: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                local: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                length: None,
            ),
        ],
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
                kind: (
                    kind: "mesh",
                    asset: "hero_body",
                    region: None,
                    vertices: [
                        (x: 0.0, y: 0.0),
                        (x: 1.0, y: 0.0),
                        (x: 1.0, y: 1.0),
                        (x: 0.0, y: 1.0),
                    ],
                    uvs: [
                        (x: 0.0, y: 1.0),
                        (x: 1.0, y: 1.0),
                        (x: 1.0, y: 0.0),
                        (x: 0.0, y: 0.0),
                    ],
                    triangles: [[0, 1, 2], [0, 2, 3]],
                ),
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

fn fixture() -> AnimDocument {
    AnimDocument::from_ron(V2_RON).expect("corrective fixture validates")
}

fn mesh_kind_mut(doc: &mut AnimDocument) -> &mut AttachmentKind {
    &mut doc.skins[0].slots[0].attachments[0].kind
}

fn set_shapes(doc: &mut AnimDocument, shapes: Vec<MeshCorrectiveShape>) {
    match mesh_kind_mut(doc) {
        AttachmentKind::Mesh {
            corrective_shapes, ..
        } => *corrective_shapes = shapes,
        other => panic!("fixture attachment is a mesh, got {other:?}"),
    }
}

fn offset(vertex: u16, x: f64, y: f64) -> MeshVertexOffset {
    MeshVertexOffset {
        vertex,
        offset: Vec2::new(x, y),
    }
}

fn shape(
    id: &str,
    driver: &str,
    from_deg: f64,
    to_deg: f64,
    offsets: Vec<MeshVertexOffset>,
) -> MeshCorrectiveShape {
    MeshCorrectiveShape {
        id: CorrectiveShapeId::new(id),
        name: id.to_owned(),
        driver: NodeId::from(driver),
        from_deg,
        to_deg,
        offsets,
    }
}

fn document_with(shapes: Vec<MeshCorrectiveShape>) -> AnimDocument {
    let mut doc = fixture();
    set_shapes(&mut doc, shapes);
    doc
}

// ------------------------------------------------------------ compatibility

#[test]
fn a_mesh_without_correctives_serializes_exactly_as_before() {
    let doc = fixture();
    let ron = doc.to_ron().expect("fixture emits RON");
    let json = doc.to_json().expect("fixture emits JSON");
    assert!(!ron.contains("corrective_shapes"), "{ron}");
    assert!(!json.contains("corrective_shapes"), "{json}");
    assert_eq!(
        AnimDocument::from_ron(&ron).expect("round trip RON"),
        doc,
        "RON round trip must keep the document identical"
    );
    assert_eq!(
        AnimDocument::from_json(&json).expect("round trip JSON"),
        doc,
        "JSON round trip must keep the document identical"
    );
}

#[test]
fn corrective_shapes_round_trip_through_ron_and_json() {
    let doc = document_with(vec![
        shape(
            "elbow",
            "arm",
            0.0,
            90.0,
            vec![offset(0, 0.5, 0.0), offset(3, 0.0, -0.5)],
        ),
        shape("wrap", "arm", 170.0, -170.0, vec![offset(1, 0.25, 0.25)]),
    ]);
    doc.validate().expect("corrective document validates");

    let ron = doc.to_ron().expect("correctives emit RON");
    let json = doc.to_json().expect("correctives emit JSON");
    assert!(ron.contains("corrective_shapes"), "{ron}");
    assert_eq!(AnimDocument::from_ron(&ron).expect("RON parses"), doc);
    assert_eq!(AnimDocument::from_json(&json).expect("JSON parses"), doc);
}

// -------------------------------------------------------------- bad drivers

#[test]
fn an_unknown_driver_node_is_rejected() {
    let doc = document_with(vec![shape(
        "elbow",
        "missing_bone",
        0.0,
        90.0,
        vec![offset(0, 1.0, 0.0)],
    )]);
    let error = doc.validate().expect_err("unknown driver");
    match error {
        ValidationError::UnknownReference { from, target, .. } => {
            assert_eq!(
                from,
                "skins[0].slots[0].attachments[0].kind.corrective_shapes[0].driver"
            );
            assert_eq!(target, "missing_bone");
        }
        other => panic!("unexpected error: {other:?}"),
    }
}

// -------------------------------------------------------------- bad angles

#[test]
fn an_empty_angle_arc_is_rejected() {
    let doc = document_with(vec![shape("elbow", "arm", 45.0, 45.0, Vec::new())]);
    let error = doc.validate().expect_err("zero-span arc");
    assert!(matches!(
        error,
        ValidationError::InvalidValue { ref path, ref message }
            if path == "skins[0].slots[0].attachments[0].kind.corrective_shapes[0].to_deg"
                && message.contains("non-zero")
    ));
}

#[test]
fn angle_bounds_must_stay_inside_one_turn() {
    for (from_deg, to_deg) in [(181.0, 0.0), (0.0, -181.0), (f64::NAN, 0.0)] {
        let doc = document_with(vec![shape("elbow", "arm", from_deg, to_deg, Vec::new())]);
        let error = doc.validate().expect_err("angle outside -180..=180");
        assert!(
            matches!(error, ValidationError::InvalidValue { .. })
                || matches!(error, ValidationError::InvalidNumber { .. }),
            "{from_deg}..{to_deg} produced {error:?}"
        );
    }
}

// -------------------------------------------------------------- bad offsets

#[test]
fn offset_vertex_indices_must_be_in_range() {
    let doc = document_with(vec![shape(
        "elbow",
        "arm",
        0.0,
        90.0,
        vec![offset(4, 1.0, 0.0)],
    )]);
    let error = doc.validate().expect_err("index past the quad");
    assert!(matches!(
        error,
        ValidationError::InvalidValue { ref path, ref message }
            if path == "skins[0].slots[0].attachments[0].kind.corrective_shapes[0].offsets[0].vertex"
                && message.contains("outside")
    ));
}

#[test]
fn offset_vertex_indices_must_be_ordered_and_unique() {
    for offsets in [
        vec![offset(2, 0.0, 0.0), offset(1, 0.0, 0.0)],
        vec![offset(1, 0.0, 0.0), offset(1, 0.5, 0.0)],
    ] {
        let doc = document_with(vec![shape("elbow", "arm", 0.0, 90.0, offsets)]);
        let error = doc.validate().expect_err("unordered or repeated index");
        assert!(
            matches!(error, ValidationError::InvalidKeys { .. }),
            "unexpected error: {error:?}"
        );
    }
}

#[test]
fn a_non_finite_offset_is_rejected() {
    let doc = document_with(vec![shape(
        "elbow",
        "arm",
        0.0,
        90.0,
        vec![offset(0, f64::INFINITY, 0.0)],
    )]);
    assert!(matches!(
        doc.validate().expect_err("non-finite offset"),
        ValidationError::InvalidNumber { .. }
    ));
}

// ---------------------------------------------------------------- bad ids

#[test]
fn shape_ids_must_be_valid_and_unique_within_one_mesh() {
    let doc = document_with(vec![
        shape("elbow", "arm", 0.0, 90.0, Vec::new()),
        shape("elbow", "arm", 90.0, 180.0, Vec::new()),
    ]);
    let error = doc.validate().expect_err("duplicate shape id");
    assert!(matches!(
        error,
        ValidationError::DuplicateReference { ref path, .. }
            if path == "skins[0].slots[0].attachments[0].kind.corrective_shapes[1].id"
    ));

    let doc = document_with(vec![shape("1 bad id", "arm", 0.0, 90.0, Vec::new())]);
    assert!(matches!(
        doc.validate().expect_err("invalid id"),
        ValidationError::InvalidId { .. }
    ));
}
