//! Focused tests for the pose-driven corrective shape commands.
//!
//! Covered here: creating a named shape, replacing exactly that shape in place
//! while other shapes keep every field, removing one named shape, atomic
//! rejection of malformed ids, drivers, arcs and sparse offsets, undo/redo and
//! stale revisions, the JSON wire shape and the mesh-attachment contract.

use avengine_animator_document::{Command, DocumentStore, ErrorCode};
use avengine_animator_schema::{
    AnimDocument, AttachmentId, AttachmentKind, CorrectiveShapeId, MeshCorrectiveShape,
    MeshVertexOffset, Vec2,
};

const BASE_RON: &str = r#"(
    schema_version: 2,
    name: "mesh_corrective_commands",
    units: (pixels_per_unit: 1.0),
    skeleton: (
        nodes: [
            (
                id: "root",
                name: "Root",
                parent: None,
                rest: (
                    translation: (x: 0.0, y: 0.0),
                    rotation_rad: 0.0,
                    scale: (x: 1.0, y: 1.0),
                ),
                local: (
                    translation: (x: 0.0, y: 0.0),
                    rotation_rad: 0.0,
                    scale: (x: 1.0, y: 1.0),
                ),
                length: None,
            ),
            (
                id: "arm",
                name: "Arm",
                parent: Some("root"),
                rest: (
                    translation: (x: 1.0, y: 0.0),
                    rotation_rad: 0.0,
                    scale: (x: 1.0, y: 1.0),
                ),
                local: (
                    translation: (x: 1.0, y: 0.0),
                    rotation_rad: 0.0,
                    scale: (x: 1.0, y: 1.0),
                ),
                length: None,
            ),
        ],
    ),
    slots: [(
        id: "body",
        name: "Body",
        bone: "root",
        layer: "base",
        default_attachment: Some("skin"),
        draw_order: 0,
    )],
    skins: [(
        id: "default",
        name: "Default",
        slots: [(
            slot: "body",
            attachments: [
                (
                    id: "skin",
                    name: "Skin",
                    pivot: (
                        offset: (x: 0.0, y: 0.0),
                        rotation_rad: 0.0,
                    ),
                    kind: (
                        kind: "mesh",
                        asset: "hero",
                        region: None,
                        vertices: [
                            (x: 0.0, y: 0.0),
                            (x: 1.0, y: 0.0),
                            (x: 0.0, y: 1.0),
                            (x: 1.0, y: 1.0),
                        ],
                        uvs: [
                            (x: 0.0, y: 0.0),
                            (x: 1.0, y: 0.0),
                            (x: 0.0, y: 1.0),
                            (x: 1.0, y: 1.0),
                        ],
                        triangles: [[0, 1, 2], [1, 3, 2]],
                        bone_influences: [],
                        corrective_shapes: [],
                    ),
                ),
                (
                    id: "badge",
                    name: "Badge",
                    pivot: (
                        offset: (x: 0.0, y: 0.0),
                        rotation_rad: 0.0,
                    ),
                    kind: (kind: "rect", size: (x: 1.0, y: 1.0)),
                ),
            ],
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
    AnimDocument::from_ron(BASE_RON).expect("corrective fixture validates")
}

fn store() -> DocumentStore {
    DocumentStore::new(fixture()).expect("fixture store")
}

fn mesh() -> AttachmentId {
    "skin".into()
}

fn off(vertex: u16, x: f64, y: f64) -> MeshVertexOffset {
    MeshVertexOffset {
        vertex,
        offset: Vec2::new(x, y),
    }
}

fn shape(id: &str, driver: &str, offsets: Vec<MeshVertexOffset>) -> MeshCorrectiveShape {
    MeshCorrectiveShape {
        id: CorrectiveShapeId::from(id),
        name: format!("{id} shape"),
        driver: driver.into(),
        from_deg: 0.0,
        to_deg: 90.0,
        offsets,
    }
}

fn shapes(document: &AnimDocument) -> &[MeshCorrectiveShape] {
    let AttachmentKind::Mesh {
        corrective_shapes, ..
    } = &document.skins[0].slots[0].attachments[0].kind
    else {
        panic!("expected a mesh attachment");
    };
    corrective_shapes
}

fn set(attachment: AttachmentId, shape: MeshCorrectiveShape) -> Command {
    Command::SetMeshCorrectiveShape { attachment, shape }
}

#[test]
fn set_creates_and_updates_one_named_shape_in_place() {
    let mut store = store();
    let first = shape("bend", "arm", vec![off(1, 0.0, 0.2), off(3, 0.1, 0.0)]);
    let second = shape("smile", "root", vec![off(2, -0.1, 0.0)]);

    assert_eq!(
        store
            .apply(0, set(mesh(), first.clone()))
            .expect("a valid shape is created"),
        1
    );
    assert_eq!(
        store
            .apply(1, set(mesh(), second.clone()))
            .expect("a second shape is appended"),
        2
    );
    assert_eq!(shapes(store.document()), &[first.clone(), second.clone()]);

    // Replacing "bend" changes every supplied field, keeps the blend position
    // and never touches the other shape.
    let mut updated = first.clone();
    updated.name = "bend wider".to_owned();
    updated.to_deg = -120.0;
    updated.offsets = vec![off(0, 0.0, 0.3)];
    store
        .apply(2, set(mesh(), updated.clone()))
        .expect("the existing id updates in place");
    let document = store.document();
    document.validate().expect("the updated document validates");
    assert_eq!(shapes(document), &[updated.clone(), second]);
    assert_eq!(store.revision(), 3);

    // "smile" followed by "bend" keeps the authored order.
    let mut reordered = shape("smile", "root", Vec::new());
    reordered.from_deg = -30.0;
    reordered.to_deg = 30.0;
    store
        .apply(3, set(mesh(), reordered.clone()))
        .expect("updating the second shape keeps its position");
    assert_eq!(shapes(store.document()), &[updated, reordered]);
}

#[test]
fn malformed_shapes_are_rejected_atomically() {
    let cases: Vec<(&str, AttachmentId, MeshCorrectiveShape, ErrorCode)> = vec![
        (
            "invalid id",
            mesh(),
            shape("not valid", "arm", Vec::new()),
            ErrorCode::InvalidArgument,
        ),
        (
            "unknown driver",
            mesh(),
            shape("bend", "missing", Vec::new()),
            ErrorCode::UnknownId,
        ),
        (
            "non-finite arc",
            mesh(),
            MeshCorrectiveShape {
                from_deg: f64::NAN,
                ..shape("bend", "arm", Vec::new())
            },
            ErrorCode::InvalidArgument,
        ),
        (
            "arc out of range",
            mesh(),
            MeshCorrectiveShape {
                to_deg: 181.0,
                ..shape("bend", "arm", Vec::new())
            },
            ErrorCode::InvalidArgument,
        ),
        (
            "zero span arc",
            mesh(),
            MeshCorrectiveShape {
                from_deg: 45.0,
                to_deg: 45.0,
                ..shape("bend", "arm", Vec::new())
            },
            ErrorCode::InvalidArgument,
        ),
        (
            "vertex out of range",
            mesh(),
            shape("bend", "arm", vec![off(4, 0.0, 0.0)]),
            ErrorCode::InvalidArgument,
        ),
        (
            "non-finite offset",
            mesh(),
            shape("bend", "arm", vec![off(0, f64::INFINITY, 0.0)]),
            ErrorCode::InvalidArgument,
        ),
        (
            "unordered offsets",
            mesh(),
            shape("bend", "arm", vec![off(1, 0.0, 0.0), off(0, 0.0, 0.0)]),
            ErrorCode::InvalidArgument,
        ),
        (
            "duplicate offset",
            mesh(),
            shape("bend", "arm", vec![off(0, 0.0, 0.0), off(0, 0.1, 0.0)]),
            ErrorCode::InvalidArgument,
        ),
        (
            "not a mesh",
            "badge".into(),
            shape("bend", "arm", Vec::new()),
            ErrorCode::InvalidArgument,
        ),
        (
            "unknown attachment",
            "missing".into(),
            shape("bend", "arm", Vec::new()),
            ErrorCode::UnknownId,
        ),
    ];

    for (label, attachment, shape, code) in cases {
        let mut store = store();
        let before = store.snapshot();
        let error = store.apply(0, set(attachment, shape)).expect_err(label);
        assert_eq!(error.code, code, "{label}: {}", error.message);
        assert_eq!(store.revision(), 0, "{label} committed a revision");
        assert_eq!(store.snapshot(), before, "{label} changed the document");
    }

    // A rejected batch leaves the earlier accepted shape untouched.
    let mut store = store();
    let accepted = shape("bend", "arm", vec![off(1, 0.0, 0.2)]);
    store
        .apply(0, set(mesh(), accepted.clone()))
        .expect("the first shape is accepted");
    let before = store.snapshot();
    let batch = Command::Batch {
        commands: vec![
            set(mesh(), shape("smile", "root", Vec::new())),
            set(mesh(), shape("bad id", "root", Vec::new())),
        ],
    };
    let error = store.apply(1, batch).expect_err("the batch is rejected");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(store.revision(), 1);
    assert_eq!(store.snapshot(), before);
    assert_eq!(shapes(store.document()), &[accepted]);
}

#[test]
fn remove_drops_one_named_shape_and_reports_unknown_shapes() {
    let mut store = store();
    let bend = shape("bend", "arm", vec![off(1, 0.0, 0.2)]);
    let smile = shape("smile", "root", vec![off(2, -0.1, 0.0)]);
    store
        .apply(0, set(mesh(), bend.clone()))
        .expect("first shape");
    store
        .apply(1, set(mesh(), smile.clone()))
        .expect("second shape");

    assert_eq!(
        store
            .apply(
                2,
                Command::RemoveMeshCorrectiveShape {
                    attachment: mesh(),
                    shape: CorrectiveShapeId::from("smile"),
                },
            )
            .expect("a present shape is removed"),
        3
    );
    assert_eq!(shapes(store.document()), std::slice::from_ref(&bend));
    store
        .document()
        .validate()
        .expect("the reduced mesh validates");

    let before = store.snapshot();
    let error = store
        .apply(
            3,
            Command::RemoveMeshCorrectiveShape {
                attachment: mesh(),
                shape: CorrectiveShapeId::from("smile"),
            },
        )
        .expect_err("a missing shape is unknown");
    assert_eq!(error.code, ErrorCode::UnknownId);
    assert_eq!(store.snapshot(), before);

    let error = store
        .apply(
            3,
            Command::RemoveMeshCorrectiveShape {
                attachment: "badge".into(),
                shape: CorrectiveShapeId::from("bend"),
            },
        )
        .expect_err("a non-mesh attachment is rejected");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
}

#[test]
fn undo_redo_and_stale_revisions_cover_corrective_commands() {
    let mut store = store();
    let original = store.document().clone();
    let bend = shape("bend", "arm", vec![off(1, 0.0, 0.2)]);
    store.apply(0, set(mesh(), bend.clone())).expect("set");
    let with_bend = store.document().clone();

    // A stale base revision is rejected before the command is examined.
    let error = store
        .apply(0, set(mesh(), shape("smile", "root", Vec::new())))
        .expect_err("stale revision");
    assert_eq!(error.code, ErrorCode::StaleRevision);
    assert_eq!(error.expected, Some(0));
    assert_eq!(error.actual, Some(1));
    assert_eq!(store.document(), &with_bend);

    store.undo(1).expect("undo restores the empty list");
    assert_eq!(store.document(), &original);
    store.redo(2).expect("redo restores the shape");
    assert_eq!(store.document(), &with_bend);

    store
        .apply(
            3,
            Command::RemoveMeshCorrectiveShape {
                attachment: mesh(),
                shape: CorrectiveShapeId::from("bend"),
            },
        )
        .expect("remove");
    assert!(shapes(store.document()).is_empty());
    store.undo(4).expect("undo restores the removed shape");
    assert_eq!(shapes(store.document()), std::slice::from_ref(&bend));
    store.undo(5).expect("undo restores the created shape");
    assert_eq!(store.document(), &original);
}

#[test]
fn corrective_commands_round_trip_through_json() {
    let command = set(
        mesh(),
        shape("bend", "arm", vec![off(1, 0.0, 0.2), off(2, 0.1, 0.0)]),
    );
    let json = serde_json::to_string(&command).expect("command serializes");
    let value: serde_json::Value = serde_json::from_str(&json).expect("json parses");
    assert_eq!(value["type"], "set_mesh_corrective_shape");
    assert_eq!(value["attachment"], "skin");
    assert_eq!(value["shape"]["id"], "bend");
    assert_eq!(value["shape"]["driver"], "arm");
    assert_eq!(value["shape"]["from_deg"], 0.0);
    assert_eq!(value["shape"]["to_deg"], 90.0);
    assert_eq!(value["shape"]["offsets"][0]["vertex"], 1);
    assert_eq!(value["shape"]["offsets"][0]["offset"]["x"], 0.0);
    assert_eq!(value["shape"]["offsets"][0]["offset"]["y"], 0.2);
    let decoded: Command = serde_json::from_str(&json).expect("command parses");
    assert_eq!(decoded, command);

    let removal = Command::RemoveMeshCorrectiveShape {
        attachment: mesh(),
        shape: CorrectiveShapeId::from("bend"),
    };
    let json = serde_json::to_string(&removal).expect("removal serializes");
    let value: serde_json::Value = serde_json::from_str(&json).expect("json parses");
    assert_eq!(value["type"], "remove_mesh_corrective_shape");
    assert_eq!(value["shape"], "bend");

    let mut store = store();
    store
        .apply(0, command)
        .expect("a valid wire command applies");
    assert_eq!(
        shapes(store.document()),
        &[shape(
            "bend",
            "arm",
            vec![off(1, 0.0, 0.2), off(2, 0.1, 0.0)]
        )]
    );
}
