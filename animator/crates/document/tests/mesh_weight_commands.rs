//! Focused tests for the revisioned mesh weight edit commands: manual
//! assignment, automatic weights, normalization, smoothing, pruning, explicit
//! locks, exact preservation of unselected vertices, atomic rejection and
//! undo/redo.

use avengine_animator_document::{Command, DocumentStore, ErrorCode};
use avengine_animator_schema::{
    AnimDocument, AssetId, AttachmentKind, MeshBoneInfluence, Node, NodeId, SCHEMA_VERSION_V2,
    SlotId, Transform2d, Vec2,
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

fn node(id: &str, parent: Option<&str>, x: f64) -> Node {
    Node {
        id: NodeId::from(id),
        name: id.to_owned(),
        parent: parent.map(NodeId::from),
        rest: Transform2d {
            translation: Vec2::new(x, 0.0),
            ..Transform2d::IDENTITY
        },
        local: Transform2d::IDENTITY,
        length: None,
    }
}

fn influences(rows: &[(&str, &[f64])]) -> Vec<MeshBoneInfluence> {
    rows.iter()
        .map(|(bone, weights)| MeshBoneInfluence {
            bone: NodeId::from(*bone),
            weights: weights.to_vec(),
        })
        .collect()
}

fn document(bone_influences: Vec<MeshBoneInfluence>) -> AnimDocument {
    let mut doc = AnimDocument::from_ron(BASE_RON).expect("base document validates");
    doc.schema_version = SCHEMA_VERSION_V2;
    doc.skeleton.nodes.push(node("tip", Some("root"), 3.0));
    doc.skeleton.nodes.push(node("arm", Some("root"), -3.0));
    *attachment_kind_mut(&mut doc) = AttachmentKind::Mesh {
        asset: AssetId::new("hero_body"),
        region: Some([0, 0, 64, 64]),
        vertices: vec![
            Vec2::new(0.0, 0.0),
            Vec2::new(1.0, 0.0),
            Vec2::new(1.0, 1.0),
            Vec2::new(0.0, 1.0),
        ],
        uvs: vec![
            Vec2::new(0.0, 1.0),
            Vec2::new(1.0, 1.0),
            Vec2::new(1.0, 0.0),
            Vec2::new(0.0, 0.0),
        ],
        triangles: vec![[0, 1, 2], [0, 2, 3]],
        bone_influences,
    };
    doc
}

fn attachment_kind_mut(doc: &mut AnimDocument) -> &mut AttachmentKind {
    &mut doc.skins[0].slots[0].attachments[0].kind
}

fn store_with(weights: Vec<MeshBoneInfluence>) -> DocumentStore {
    DocumentStore::new(document(weights)).expect("mesh document validates")
}

fn current_weights(store: &DocumentStore) -> Vec<MeshBoneInfluence> {
    let AttachmentKind::Mesh {
        bone_influences, ..
    } = &store.document().skins[0].slots[0].attachments[0].kind
    else {
        panic!("fixture attachment is a mesh");
    };
    bone_influences.clone()
}

fn row<'a>(weights: &'a [MeshBoneInfluence], bone: &str) -> &'a [f64] {
    &weights
        .iter()
        .find(|influence| influence.bone.as_str() == bone)
        .unwrap_or_else(|| panic!("missing influence row {bone}"))
        .weights
}

fn slot() -> SlotId {
    SlotId::from("body")
}

fn manual(vertices: &[u32], rows: &[(&str, &[f64])]) -> Command {
    Command::SetMeshVertexWeights {
        slot: slot(),
        attachment: avengine_animator_schema::AttachmentId::from("body_mesh"),
        vertices: vertices.to_vec(),
        bone_influences: influences(rows),
    }
}

#[test]
fn manual_assignment_replaces_only_selected_vertices_and_is_undoable() {
    let mut store = store_with(influences(&[
        ("root", &[0.5, 0.5, 0.5, 0.5]),
        ("tip", &[0.5, 0.5, 0.5, 0.5]),
    ]));
    let original = store.snapshot().document;

    let revision = store
        .apply(
            0,
            manual(&[0, 2], &[("root", &[0.25, 0.75]), ("tip", &[0.75, 0.25])]),
        )
        .expect("manual assignment applies");
    assert_eq!(revision, 1);

    let weights = current_weights(&store);
    assert_eq!(row(&weights, "root"), &[0.25, 0.5, 0.75, 0.5]);
    assert_eq!(row(&weights, "tip"), &[0.75, 0.5, 0.25, 0.5]);
    // Unselected vertices keep their exact floating-point values.
    let original_weights = original_bone_influences(&original);
    for index in [1usize, 3] {
        for influence in &weights {
            let original_row = row(&original_weights, influence.bone.as_str());
            assert_eq!(
                influence.weights[index].to_bits(),
                original_row[index].to_bits()
            );
        }
    }

    assert_eq!(store.undo(1).expect("undo"), 2);
    assert_eq!(store.document(), &original);
    assert_eq!(store.redo(2).expect("redo"), 3);
    assert_eq!(
        row(&current_weights(&store), "root"),
        &[0.25, 0.5, 0.75, 0.5]
    );
}

fn original_bone_influences(doc: &AnimDocument) -> Vec<MeshBoneInfluence> {
    let AttachmentKind::Mesh {
        bone_influences, ..
    } = &doc.skins[0].slots[0].attachments[0].kind
    else {
        panic!("fixture attachment is a mesh");
    };
    bone_influences.clone()
}

#[test]
fn manual_assignment_can_add_a_bone_and_zero_replaced_bones() {
    let mut store = store_with(influences(&[
        ("root", &[0.5, 0.5, 0.5, 0.5]),
        ("tip", &[0.5, 0.5, 0.5, 0.5]),
    ]));
    store
        .apply(
            0,
            manual(&[1, 3], &[("root", &[0.5, 0.25]), ("arm", &[0.5, 0.75])]),
        )
        .expect("manual assignment adds a bone");

    let weights = current_weights(&store);
    assert_eq!(row(&weights, "root"), &[0.5, 0.5, 0.5, 0.25]);
    assert_eq!(row(&weights, "tip"), &[0.5, 0.0, 0.5, 0.0]);
    assert_eq!(row(&weights, "arm"), &[0.0, 0.5, 0.0, 0.75]);
}

#[test]
fn manual_assignment_rejects_invalid_batches_atomically() {
    let mut store = store_with(influences(&[
        ("root", &[0.5, 0.5, 0.5, 0.5]),
        ("tip", &[0.5, 0.5, 0.5, 0.5]),
    ]));
    let original = store.snapshot().document;

    let cases = vec![
        (
            manual(&[1, 1], &[("root", &[1.0, 1.0]), ("tip", &[0.0, 0.0])]),
            "repeated selection",
        ),
        (
            manual(&[4], &[("root", &[1.0]), ("tip", &[0.0])]),
            "out of range",
        ),
        (
            manual(&[0], &[("root", &[0.6]), ("tip", &[0.6])]),
            "sum outside tolerance",
        ),
        (
            manual(&[0], &[("root", &[1.5]), ("tip", &[-0.5])]),
            "weight outside 0..=1",
        ),
        (
            manual(&[0], &[("root", &[0.5]), ("root", &[0.5])]),
            "duplicate bone",
        ),
        (
            Command::NormalizeMeshWeights {
                slot: slot(),
                attachment: avengine_animator_schema::AttachmentId::from("body_mesh"),
                vertices: vec![0],
                locks: vec![vec![false]],
            },
            "lock row count",
        ),
    ];

    for (command, label) in cases {
        let error = store
            .apply(0, command)
            .expect_err("invalid mesh weight batch is rejected");
        assert_eq!(error.code, ErrorCode::InvalidArgument, "{label}");
        assert_eq!(store.revision(), 0, "{label}");
        assert_eq!(store.document(), &original, "{label}");
    }

    let stale = store
        .apply(7, manual(&[0], &[("root", &[1.0]), ("tip", &[0.0])]))
        .expect_err("stale revision rejected");
    assert_eq!(stale.code, ErrorCode::StaleRevision);
    assert_eq!(store.document(), &original);

    let unknown = store
        .apply(0, manual(&[0], &[("missing", &[1.0])]))
        .expect_err("unknown bone rejected");
    assert_eq!(unknown.code, ErrorCode::UnknownId);
    assert_eq!(store.document(), &original);
}

#[test]
fn automatic_assignment_honors_explicit_locks_and_preserves_unselected() {
    let mut store = store_with(influences(&[
        ("root", &[0.5, 0.5, 0.5, 0.5]),
        ("tip", &[0.5, 0.5, 0.5, 0.5]),
    ]));
    store
        .apply(
            0,
            Command::AssignAutomaticMeshWeights {
                slot: slot(),
                attachment: avengine_animator_schema::AttachmentId::from("body_mesh"),
                chain: vec![NodeId::from("root"), NodeId::from("tip")],
                vertices: vec![1],
                locks: vec![vec![None], vec![Some(0.4)]],
            },
        )
        .expect("automatic weights apply");

    let weights = current_weights(&store);
    // Vertex 1 has a locked tip weight; the root fills the remaining mass.
    assert_eq!(row(&weights, "tip")[1].to_bits(), 0.4_f64.to_bits());
    assert!((row(&weights, "root")[1] - 0.6).abs() <= 1e-12);
    // Unselected vertices keep the previous 0.5 distribution exactly.
    for index in [0usize, 2, 3] {
        assert_eq!(row(&weights, "root")[index].to_bits(), 0.5_f64.to_bits());
        assert_eq!(row(&weights, "tip")[index].to_bits(), 0.5_f64.to_bits());
    }
}

#[test]
fn automatic_assignment_can_introduce_a_new_chain_bone() {
    let mut store = store_with(influences(&[
        ("root", &[0.5, 0.5, 0.5, 0.5]),
        ("tip", &[0.5, 0.5, 0.5, 0.5]),
    ]));
    store
        .apply(
            0,
            Command::AssignAutomaticMeshWeights {
                slot: slot(),
                attachment: avengine_animator_schema::AttachmentId::from("body_mesh"),
                chain: vec![NodeId::from("arm")],
                vertices: vec![0, 2],
                locks: vec![vec![None, None]],
            },
        )
        .expect("automatic weights add a chain bone");

    let weights = current_weights(&store);
    assert_eq!(
        weights
            .iter()
            .map(|row| row.bone.as_str())
            .collect::<Vec<_>>(),
        vec!["root", "tip", "arm"]
    );
    assert_eq!(row(&weights, "arm"), &[1.0, 0.0, 1.0, 0.0]);
    assert_eq!(row(&weights, "root"), &[0.0, 0.5, 0.0, 0.5]);
    assert_eq!(row(&weights, "tip"), &[0.0, 0.5, 0.0, 0.5]);
}

#[test]
fn automatic_assignment_rejects_mismatched_locks_atomically() {
    let mut store = store_with(influences(&[
        ("root", &[0.5, 0.5, 0.5, 0.5]),
        ("tip", &[0.5, 0.5, 0.5, 0.5]),
    ]));
    let original = store.snapshot().document;
    let error = store
        .apply(
            0,
            Command::AssignAutomaticMeshWeights {
                slot: slot(),
                attachment: avengine_animator_schema::AttachmentId::from("body_mesh"),
                chain: vec![NodeId::from("root"), NodeId::from("tip")],
                vertices: vec![0, 1],
                locks: vec![vec![None, None]],
            },
        )
        .expect_err("mismatched locks rejected");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(store.document(), &original);
}

#[test]
fn normalization_keeps_selected_and_unselected_values_stable() {
    let mut store = store_with(influences(&[
        ("root", &[0.5, 0.25, 0.5, 0.75]),
        ("tip", &[0.5, 0.75, 0.5, 0.25]),
    ]));
    let original = store.snapshot().document;

    let revision = store
        .apply(
            0,
            Command::NormalizeMeshWeights {
                slot: slot(),
                attachment: avengine_animator_schema::AttachmentId::from("body_mesh"),
                vertices: vec![1, 3],
                locks: vec![vec![true, false], vec![false, true]],
            },
        )
        .expect("normalization applies as a revision");
    assert_eq!(revision, 1);
    let weights = current_weights(&store);
    assert_eq!(row(&weights, "root"), &[0.5, 0.25, 0.5, 0.75]);
    assert_eq!(row(&weights, "tip"), &[0.5, 0.75, 0.5, 0.25]);

    assert_eq!(store.undo(1).expect("undo"), 2);
    assert_eq!(store.document(), &original);
}

#[test]
fn smoothing_changes_only_selected_vertices() {
    let mut store = store_with(influences(&[
        ("root", &[0.9, 0.1, 0.9, 0.1]),
        ("tip", &[0.1, 0.9, 0.1, 0.9]),
    ]));
    let original = store.snapshot().document;

    store
        .apply(
            0,
            Command::SmoothMeshWeights {
                slot: slot(),
                attachment: avengine_animator_schema::AttachmentId::from("body_mesh"),
                vertices: vec![1],
                locks: vec![vec![false], vec![false]],
                iterations: 2,
                strength: 0.5,
                prune_threshold: 0.0,
            },
        )
        .expect("smoothing applies");

    let weights = current_weights(&store);
    assert!(row(&weights, "root")[1] > 0.1);
    assert!(row(&weights, "tip")[1] < 0.9);
    let original_weights = original_bone_influences(&original);
    for index in [0usize, 2, 3] {
        assert_eq!(
            row(&weights, "root")[index].to_bits(),
            row(&original_weights, "root")[index].to_bits()
        );
        assert_eq!(
            row(&weights, "tip")[index].to_bits(),
            row(&original_weights, "tip")[index].to_bits()
        );
    }
    let total: f64 = weights.iter().map(|row| row.weights[1]).sum();
    assert!((total - 1.0).abs() <= 1e-12);
}

#[test]
fn pruning_zeros_small_weights_on_selected_vertices_only() {
    let mut store = store_with(influences(&[
        ("root", &[0.2, 0.8, 0.5, 0.5]),
        ("tip", &[0.8, 0.2, 0.5, 0.5]),
    ]));
    store
        .apply(
            0,
            Command::PruneMeshWeights {
                slot: slot(),
                attachment: avengine_animator_schema::AttachmentId::from("body_mesh"),
                vertices: vec![0],
                locks: vec![vec![false], vec![false]],
                threshold: 0.5,
            },
        )
        .expect("pruning applies");

    let weights = current_weights(&store);
    assert_eq!(row(&weights, "root")[0], 0.0);
    assert_eq!(row(&weights, "tip")[0], 1.0);
    assert_eq!(row(&weights, "root"), &[0.0, 0.8, 0.5, 0.5]);
    assert_eq!(row(&weights, "tip"), &[1.0, 0.2, 0.5, 0.5]);
}

#[test]
fn batch_mesh_weight_edits_are_one_atomic_revision() {
    let mut store = store_with(influences(&[
        ("root", &[0.5, 0.5, 0.5, 0.5]),
        ("tip", &[0.5, 0.5, 0.5, 0.5]),
    ]));
    let original = store.snapshot().document;

    let valid = manual(&[0], &[("root", &[1.0]), ("tip", &[0.0])]);
    let invalid = manual(&[9], &[("root", &[1.0]), ("tip", &[0.0])]);
    let error = store
        .apply(
            0,
            Command::Batch {
                commands: vec![valid.clone(), invalid],
            },
        )
        .expect_err("invalid batch rejected");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(store.revision(), 0);
    assert_eq!(store.document(), &original);

    let revision = store
        .apply(
            0,
            Command::Batch {
                commands: vec![valid, manual(&[2], &[("root", &[0.0]), ("tip", &[1.0])])],
            },
        )
        .expect("valid batch commits once");
    assert_eq!(revision, 1);
    assert_eq!(row(&current_weights(&store), "root"), &[1.0, 0.5, 0.0, 0.5]);
    assert_eq!(row(&current_weights(&store), "tip"), &[0.0, 0.5, 1.0, 0.5]);
    assert_eq!(store.undo(1).expect("one undo restores the batch"), 2);
    assert_eq!(store.document(), &original);
}

#[test]
fn mesh_weight_commands_share_the_json_wire_contract() {
    let mut store = store_with(influences(&[
        ("root", &[0.5, 0.5, 0.5, 0.5]),
        ("tip", &[0.5, 0.5, 0.5, 0.5]),
    ]));
    let request = serde_json::json!({
        "base_revision": 0,
        "command": {
            "type": "set_mesh_vertex_weights",
            "slot": "body",
            "attachment": "body_mesh",
            "vertices": [1],
            "bone_influences": [
                {"bone": "root", "weights": [0.25]},
                {"bone": "tip", "weights": [0.75]},
            ],
        },
    });
    let response: serde_json::Value =
        serde_json::from_str(&store.apply_json(&request.to_string())).expect("envelope parses");
    assert_eq!(response["ok"], true);
    assert_eq!(response["revision"], 1);
    assert_eq!(row(&current_weights(&store), "root")[1], 0.25);
    assert_eq!(row(&current_weights(&store), "tip")[1], 0.75);

    let failure: serde_json::Value = serde_json::from_str(
        &store.apply_json(
            &serde_json::json!({
                "base_revision": 1,
                "command": {
                    "type": "prune_mesh_weights",
                    "slot": "body",
                    "attachment": "body_mesh",
                    "vertices": [9],
                    "locks": [[false]],
                    "threshold": 0.1,
                },
            })
            .to_string(),
        ),
    )
    .expect("failure envelope parses");
    assert_eq!(failure["ok"], false);
    assert_eq!(failure["revision"], 1);
    assert_eq!(failure["error"]["code"], "invalid_argument");
}
