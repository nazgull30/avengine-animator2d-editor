//! Focused tests for reusable mesh weight normalization: schema tolerance,
//! explicit locks, zero-sum policy, impossible locks, invalid inputs,
//! atomicity, idempotence and compatibility with whole-mesh validation.

use avengine_animator_document::{MeshWeightNormalizationError, normalize_mesh_weights};
use avengine_animator_schema::{
    AnimDocument, AssetId, AttachmentKind, MESH_BONE_INFLUENCE_SUM_TOLERANCE, MeshBoneInfluence,
    Node, NodeId, SCHEMA_VERSION_V2, Transform2d, Vec2,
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

fn influences(rows: &[(&str, &[f64])]) -> Vec<MeshBoneInfluence> {
    rows.iter()
        .map(|(bone, weights)| MeshBoneInfluence {
            bone: NodeId::from(*bone),
            weights: weights.to_vec(),
        })
        .collect()
}

fn locks(rows: &[&[bool]]) -> Vec<Vec<bool>> {
    rows.iter().map(|row| row.to_vec()).collect()
}

fn assert_normalized(influences: &[MeshBoneInfluence], vertices: usize) {
    for vertex in 0..vertices {
        let total: f64 = influences
            .iter()
            .map(|influence| influence.weights[vertex])
            .sum();
        assert!(
            (total - 1.0).abs() <= MESH_BONE_INFLUENCE_SUM_TOLERANCE,
            "vertex {vertex} sums to {total}"
        );
        for influence in influences {
            let weight = influence.weights[vertex];
            assert!(
                (0.0..=1.0).contains(&weight),
                "weight {weight} out of range"
            );
        }
    }
}

fn mesh_document(bone_influences: Vec<MeshBoneInfluence>) -> AnimDocument {
    let mut doc = AnimDocument::from_ron(BASE_RON).expect("base document validates");
    doc.schema_version = SCHEMA_VERSION_V2;
    doc.skeleton.nodes.push(Node {
        id: NodeId::from("tip"),
        name: "Tip".to_owned(),
        parent: Some(NodeId::from("root")),
        rest: Transform2d::IDENTITY,
        local: Transform2d::IDENTITY,
        inherit_rotation: true,
        inherit_scale: true,
        length: None,
    });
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
        bone_weight_locks: Vec::new(),
        corrective_shapes: Vec::new(),
    };
    doc
}

fn attachment_kind_mut(doc: &mut AnimDocument) -> &mut AttachmentKind {
    &mut doc.skins[0].slots[0].attachments[0].kind
}

#[test]
fn normalizes_unlocked_sums_and_accepts_values_already_within_tolerance() {
    let mut weights = influences(&[("root", &[0.6, 0.5000004]), ("tip", &[0.8, 0.5])]);
    let no_locks = locks(&[&[false, false], &[false, false]]);
    normalize_mesh_weights(&mut weights, &no_locks).expect("normalizes");
    assert!((weights[0].weights[0] - 3.0 / 7.0).abs() < 1e-12);
    assert!((weights[1].weights[0] - 4.0 / 7.0).abs() < 1e-12);
    // Vertex 1 was already within schema tolerance, so nothing moved.
    assert_eq!(weights[0].weights[1], 0.5000004);
    assert_eq!(weights[1].weights[1], 0.5);
    assert_normalized(&weights, 2);

    // A sum just past tolerance is renormalized into tolerance.
    let mut weights = influences(&[("root", &[0.500001]), ("tip", &[0.5])]);
    let no_locks = locks(&[&[false], &[false]]);
    normalize_mesh_weights(&mut weights, &no_locks).expect("normalizes");
    assert!((weights[0].weights[0] + weights[1].weights[0] - 1.0).abs() <= 1e-12);
    assert_normalized(&weights, 1);
}

#[test]
fn locked_values_are_preserved_exactly_while_unlocked_values_rescale() {
    let locked_value = 0.2_f64;
    let mut weights = influences(&[("root", &[locked_value, 0.8]), ("tip", &[0.6, 0.1])]);
    let lock_matrix = locks(&[&[true, true], &[false, false]]);
    normalize_mesh_weights(&mut weights, &lock_matrix).expect("normalizes around locks");
    assert_eq!(weights[0].weights[0].to_bits(), locked_value.to_bits());
    assert_eq!(weights[0].weights[1].to_bits(), 0.8_f64.to_bits());
    assert!((weights[1].weights[0] - 0.8).abs() <= 1e-12);
    assert!((weights[1].weights[1] - 0.2).abs() <= 1e-12);
    assert_normalized(&weights, 2);
}

#[test]
fn all_locked_vertices_use_schema_tolerance_only() {
    let mut weights = influences(&[
        ("root", &[0.5000004, 0.5, 1.0]),
        ("tip", &[0.5, 0.4999995, 0.0]),
    ]);
    let original = weights.clone();
    let lock_matrix = locks(&[&[true, true, true], &[true, true, true]]);
    normalize_mesh_weights(&mut weights, &lock_matrix).expect("all-locked within tolerance");
    assert_eq!(weights, original);
    assert_normalized(&weights, 3);

    let mut weights = influences(&[("root", &[0.5, 0.6]), ("tip", &[0.5, 0.2])]);
    let original = weights.clone();
    let lock_matrix = locks(&[&[true, true], &[true, true]]);
    let error = normalize_mesh_weights(&mut weights, &lock_matrix)
        .expect_err("all-locked vertex outside tolerance is impossible");
    assert_eq!(
        error,
        MeshWeightNormalizationError::ImpossibleLocks { vertex: 1 }
    );
    assert_eq!(weights, original, "a rejected call changes nothing");
}

#[test]
fn zero_sum_policy_splits_mass_equally_across_unlocked_bones() {
    let mut weights = influences(&[
        ("root", &[0.0, 0.2, 0.0]),
        ("tip", &[0.0, 0.0, 0.0]),
        ("hand", &[0.0, 0.0, 0.0]),
    ]);
    let lock_matrix = locks(&[
        &[false, true, false],
        &[false, false, false],
        &[false, false, false],
    ]);
    normalize_mesh_weights(&mut weights, &lock_matrix).expect("zero sums normalize");
    // Vertex 0: all three unlocked and all zero -> one third each.
    for influence in &weights {
        assert!((influence.weights[0] - 1.0 / 3.0).abs() <= 1e-12);
    }
    // Vertex 1: locked 0.2, remaining 0.8 split equally across two unlocked.
    assert_eq!(weights[0].weights[1], 0.2);
    assert_eq!(weights[1].weights[1], 0.4);
    assert_eq!(weights[2].weights[1], 0.4);

    // Vertex 2: locked-root target case with all unlocked zero becomes equal.
    let mut weights = influences(&[("root", &[1.0]), ("tip", &[0.0])]);
    let lock_matrix = locks(&[&[true], &[false]]);
    normalize_mesh_weights(&mut weights, &lock_matrix).expect("locked sum at 1 is possible");
    assert_eq!(weights[0].weights[0], 1.0);
    assert_eq!(weights[1].weights[0], 0.0);
    assert_normalized(&weights, 1);
}

#[test]
fn impossible_locks_are_rejected_atomically() {
    let mut weights = influences(&[("root", &[0.2, 0.7]), ("tip", &[0.6, 0.5])]);
    let original = weights.clone();
    let lock_matrix = locks(&[&[false, true], &[false, true]]);
    let error = normalize_mesh_weights(&mut weights, &lock_matrix)
        .expect_err("locked 1.2 cannot normalize");
    assert_eq!(
        error,
        MeshWeightNormalizationError::ImpossibleLocks { vertex: 1 }
    );
    assert_eq!(weights, original);
}

#[test]
fn invalid_inputs_are_rejected_atomically() {
    let valid = influences(&[("root", &[0.5, 0.5]), ("tip", &[0.5, 0.5])]);
    let valid_locks = locks(&[&[false, false], &[false, false]]);

    let mut weights = valid.clone();
    let error = normalize_mesh_weights(&mut weights, &locks(&[&[false, false]]))
        .expect_err("row count mismatch");
    assert_eq!(
        error,
        MeshWeightNormalizationError::LockRowCountMismatch {
            expected: 2,
            actual: 1,
        }
    );
    assert_eq!(weights, valid);

    let mut weights = valid.clone();
    let error = normalize_mesh_weights(&mut weights, &locks(&[&[false], &[false, false]]))
        .expect_err("column count mismatch");
    assert_eq!(
        error,
        MeshWeightNormalizationError::LockColumnCountMismatch {
            influence: 0,
            expected: 2,
            actual: 1,
        }
    );
    assert_eq!(weights, valid);

    let mut weights = influences(&[("root", &[0.5]), ("tip", &[0.5, 0.5])]);
    let original = weights.clone();
    let error = normalize_mesh_weights(&mut weights, &locks(&[&[false], &[false, false]]))
        .expect_err("weight count mismatch");
    assert_eq!(
        error,
        MeshWeightNormalizationError::WeightCountMismatch {
            influence: 1,
            expected: 1,
            actual: 2,
        }
    );
    assert_eq!(weights, original);

    let mut weights = influences(&[("root", &[]), ("tip", &[])]);
    let error = normalize_mesh_weights(&mut weights, &locks(&[&[], &[]]))
        .expect_err("no vertices is invalid");
    assert_eq!(
        error,
        MeshWeightNormalizationError::EmptyWeights { influence: 0 }
    );

    let mut weights = influences(&[("root", &[0.5]), ("root", &[0.5])]);
    let original = weights.clone();
    let error = normalize_mesh_weights(&mut weights, &locks(&[&[false], &[false]]))
        .expect_err("duplicate bones are invalid");
    assert_eq!(
        error,
        MeshWeightNormalizationError::DuplicateBone { influence: 1 }
    );
    assert_eq!(weights, original);

    let mut weights = influences(&[("bad id", &[0.5]), ("tip", &[0.5])]);
    let original = weights.clone();
    let error = normalize_mesh_weights(&mut weights, &locks(&[&[false], &[false]]))
        .expect_err("invalid bone id");
    assert_eq!(
        error,
        MeshWeightNormalizationError::InvalidBone { influence: 0 }
    );
    assert_eq!(weights, original);

    for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, -0.1, 1.1] {
        let mut weights = influences(&[("root", &[bad, 0.5]), ("tip", &[0.5, 0.5])]);
        let error = normalize_mesh_weights(&mut weights, &valid_locks)
            .expect_err("invalid weight is rejected");
        assert_eq!(
            error,
            MeshWeightNormalizationError::InvalidWeight {
                influence: 0,
                vertex: 0,
            }
        );
        assert_eq!(weights[0].weights[0].to_bits(), bad.to_bits());
        assert_eq!(weights[0].weights[1], 0.5);
        assert_eq!(weights[1].weights[0], 0.5);
        assert_eq!(weights[1].weights[1], 0.5);
    }
}

#[test]
fn normalization_is_idempotent_for_scaled_zero_locked_and_all_locked_inputs() {
    let cases = [
        (
            influences(&[("root", &[0.6, 0.0, 0.2]), ("tip", &[0.8, 0.0, 0.6])]),
            locks(&[&[false, false, true], &[false, false, false]]),
        ),
        (
            influences(&[("root", &[0.1]), ("tip", &[0.2])]),
            locks(&[&[true], &[false]]),
        ),
        (
            influences(&[("root", &[0.5000004]), ("tip", &[0.5])]),
            locks(&[&[true], &[true]]),
        ),
        (
            influences(&[("root", &[0.0]), ("tip", &[0.0]), ("hand", &[0.0])]),
            locks(&[&[false], &[false], &[false]]),
        ),
    ];
    for (mut weights, lock_matrix) in cases {
        normalize_mesh_weights(&mut weights, &lock_matrix).expect("first pass");
        let once = weights.clone();
        normalize_mesh_weights(&mut weights, &lock_matrix).expect("second pass");
        assert_eq!(weights, once, "second normalization must not change bits");
    }
}

#[test]
fn normalized_influences_satisfy_whole_mesh_validation() {
    let raw = influences(&[
        ("root", &[0.6, 0.0, 0.0, 0.2]),
        ("tip", &[0.8, 0.0, 0.0, 0.6]),
    ]);
    let doc = mesh_document(raw.clone());
    assert!(
        doc.validate().is_err(),
        "unnormalized influences must fail mesh validation"
    );

    let mut weights = raw;
    let lock_matrix = locks(&[&[true, false, false, true], &[false, false, false, false]]);
    normalize_mesh_weights(&mut weights, &lock_matrix).expect("normalizes");
    let normalized = mesh_document(weights);
    normalized
        .validate()
        .expect("normalized mesh influences validate");
    assert!(
        normalized
            .to_json()
            .expect("serializes")
            .contains("bone_influences")
    );
}
