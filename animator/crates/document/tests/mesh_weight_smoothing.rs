//! Focused tests for deterministic triangle-adjacency mesh weight smoothing:
//! adjacency deduplication, threshold pruning, exact locks, isolated vertices,
//! malformed input atomicity, all-locked vertices and repeatability.

use avengine_animator_document::{
    MeshWeightNormalizationError, MeshWeightSmoothingError, smooth_mesh_weights,
};
use avengine_animator_schema::{MESH_BONE_INFLUENCE_SUM_TOLERANCE, MeshBoneInfluence, NodeId};

fn influences(rows: &[(&str, &[f64])]) -> Vec<MeshBoneInfluence> {
    rows.iter()
        .map(|(bone, weights)| MeshBoneInfluence {
            bone: NodeId::from(*bone),
            weights: weights.to_vec(),
        })
        .collect()
}

fn no_locks(bones: usize, vertices: usize) -> Vec<Vec<bool>> {
    vec![vec![false; vertices]; bones]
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

#[test]
fn smooths_over_unique_triangle_neighbors_deterministically() {
    // Two triangles share the diagonal 0-2. Vertex 2's neighbors are {0, 1, 3};
    // the shared vertex 0 must not be counted twice in its average.
    let triangles = [[0, 1, 2], [0, 2, 3]];
    let source = influences(&[
        ("root", &[1.0, 0.0, 0.0, 0.0]),
        ("tip", &[0.0, 1.0, 1.0, 1.0]),
    ]);
    let mut first = source.clone();
    let mut second = source.clone();
    smooth_mesh_weights(&mut first, &triangles, &no_locks(2, 4), 1, 1.0, 0.0).expect("smooths");
    smooth_mesh_weights(&mut second, &triangles, &no_locks(2, 4), 1, 1.0, 0.0).expect("smooths");
    assert_eq!(first, second, "same input yields identical bits");

    let expected_root = [0.0, 0.5, 1.0 / 3.0, 0.5];
    for (vertex, expected) in expected_root.into_iter().enumerate() {
        assert!(
            (first[0].weights[vertex] - expected).abs() < 1e-12,
            "vertex {vertex} root weight {} != {expected}",
            first[0].weights[vertex]
        );
        assert!((first[0].weights[vertex] + first[1].weights[vertex] - 1.0).abs() < 1e-12);
    }
    assert_normalized(&first, 4);
}

#[test]
fn locks_stay_bit_exact_while_unlocked_neighbors_smooth_and_normalize() {
    let locked_value = 0.25_f64;
    let mut weights = influences(&[
        ("root", &[locked_value, 0.8, 0.8]),
        ("tip", &[0.75, 0.2, 0.2]),
    ]);
    let triangle = [[0, 1, 2]];
    let mut lock_rows = no_locks(2, 3);
    lock_rows[0][0] = true;
    smooth_mesh_weights(&mut weights, &triangle, &lock_rows, 3, 0.5, 0.0).expect("smooths");
    assert_eq!(weights[0].weights[0].to_bits(), locked_value.to_bits());
    assert_normalized(&weights, 3);
}

#[test]
fn pruning_zeros_small_unlocked_weights_and_avoids_zero_totals() {
    // No triangles: vertices are isolated, so only pruning and normalization act.
    let mut weights = influences(&[("root", &[0.999, 0.3, 0.5]), ("tip", &[0.001, 0.7, 0.5])]);
    smooth_mesh_weights(&mut weights, &[], &no_locks(2, 3), 1, 0.0, 0.9).expect("prunes");
    assert_eq!(weights[0].weights[0], 1.0);
    assert_eq!(weights[1].weights[0], 0.0);
    // Vertex 1: both unlocked values are below 0.9; only the largest survives
    // and normalizes to 1.
    assert_eq!(weights[0].weights[1], 0.0);
    assert_eq!(weights[1].weights[1], 1.0);
    // Vertex 2: an exact tie keeps the earlier influence in array order.
    assert_eq!(weights[0].weights[2], 1.0);
    assert_eq!(weights[1].weights[2], 0.0);
    assert_normalized(&weights, 3);

    // All-zero input still normalizes through the zero-sum equal split.
    let mut zero = influences(&[("root", &[0.0]), ("tip", &[0.0])]);
    smooth_mesh_weights(&mut zero, &[], &no_locks(2, 1), 1, 0.0, 0.0)
        .expect("zero total normalizes");
    assert_eq!(zero[0].weights[0], 0.5);
    assert_eq!(zero[1].weights[0], 0.5);
    assert_normalized(&zero, 1);
}

#[test]
fn isolated_vertices_keep_their_normalized_weights_when_not_pruned() {
    let mut weights = influences(&[("root", &[0.6, 0.6]), ("tip", &[0.4, 0.4])]);
    let original = weights.clone();
    // Vertex 1 is not referenced by any triangle.
    smooth_mesh_weights(&mut weights, &[[0, 1, 2]], &no_locks(2, 3), 4, 1.0, 0.0)
        .expect_err("triangle 0 references missing vertex 2");
    assert_eq!(weights, original);

    let mut weights = original.clone();
    smooth_mesh_weights(&mut weights, &[], &no_locks(2, 2), 4, 1.0, 0.0)
        .expect("isolated vertices need no neighbors");
    assert_eq!(weights, original);
    assert_normalized(&weights, 2);
}

#[test]
fn all_locked_vertices_are_unchanged_and_impossible_locks_fail_atomically() {
    let mut weights = influences(&[("root", &[0.5000004, 0.5]), ("tip", &[0.5, 0.4999995])]);
    let original = weights.clone();
    let all_locked = vec![vec![true, true]; 2];
    smooth_mesh_weights(&mut weights, &[[0, 1, 2]], &all_locked, 1, 0.5, 0.9)
        .expect_err("out-of-range triangle is rejected");
    assert_eq!(weights, original);

    smooth_mesh_weights(&mut weights, &[], &all_locked, 2, 1.0, 0.9)
        .expect("all-locked within tolerance is untouched");
    assert_eq!(weights, original);

    let mut impossible = influences(&[("root", &[0.8]), ("tip", &[0.7])]);
    let impossible_original = impossible.clone();
    let error = smooth_mesh_weights(&mut impossible, &[], &vec![vec![true]; 2], 1, 1.0, 0.0)
        .expect_err("all-locked sum outside tolerance");
    assert_eq!(
        error,
        MeshWeightSmoothingError::Normalization(MeshWeightNormalizationError::ImpossibleLocks {
            vertex: 0
        })
    );
    assert_eq!(impossible, impossible_original);
}

#[test]
fn malformed_inputs_are_rejected_atomically() {
    let valid = influences(&[("root", &[0.5, 0.5, 0.5]), ("tip", &[0.5, 0.5, 0.5])]);
    let locks = no_locks(2, 3);

    let mut weights = valid.clone();
    let error =
        smooth_mesh_weights(&mut weights, &[], &locks, 1, f64::NAN, 0.0).expect_err("NaN strength");
    assert!(matches!(
        error,
        MeshWeightSmoothingError::InvalidStrength { strength } if strength.is_nan()
    ));
    assert_eq!(weights, valid);

    let mut weights = valid.clone();
    let error = smooth_mesh_weights(&mut weights, &[], &locks, 1, 0.5, 1.5)
        .expect_err("threshold out of range");
    assert_eq!(
        error,
        MeshWeightSmoothingError::InvalidPruneThreshold { threshold: 1.5 }
    );
    assert_eq!(weights, valid);

    let mut weights = valid.clone();
    let error = smooth_mesh_weights(&mut weights, &[[0, 1, 3]], &locks, 0, 0.5, 0.0)
        .expect_err("triangle index out of range");
    assert_eq!(
        error,
        MeshWeightSmoothingError::TriangleIndexOutOfRange {
            triangle: 0,
            index: 3,
            vertex_count: 3,
        }
    );
    assert_eq!(weights, valid);

    let mut weights = valid.clone();
    let error = smooth_mesh_weights(&mut weights, &[[0, 2, 2]], &locks, 0, 0.5, 0.0)
        .expect_err("repeated triangle vertex");
    assert_eq!(
        error,
        MeshWeightSmoothingError::InvalidTriangle { triangle: 0 }
    );
    assert_eq!(weights, valid);

    let mut weights = valid.clone();
    let error = smooth_mesh_weights(&mut weights, &[], &no_locks(1, 3), 1, 0.5, 0.0)
        .expect_err("lock row count mismatch");
    assert_eq!(
        error,
        MeshWeightSmoothingError::Normalization(
            MeshWeightNormalizationError::LockRowCountMismatch {
                expected: 2,
                actual: 1,
            }
        )
    );
    assert_eq!(weights, valid);

    let mut weights = influences(&[("root", &[0.5, 0.5])]);
    let original = weights.clone();
    weights[0].weights[1] = f64::NAN;
    let malformed = weights.clone();
    let error = smooth_mesh_weights(&mut weights, &[], &no_locks(1, 2), 0, 0.5, 0.0)
        .expect_err("non-finite weight");
    assert_eq!(
        error,
        MeshWeightSmoothingError::Normalization(MeshWeightNormalizationError::InvalidWeight {
            influence: 0,
            vertex: 1,
        })
    );
    assert_eq!(weights[0].bone, malformed[0].bone);
    assert_eq!(
        weights[0].weights[0].to_bits(),
        malformed[0].weights[0].to_bits()
    );
    assert!(weights[0].weights[1].is_nan());
    assert_ne!(original, malformed);
}

#[test]
fn zero_iterations_normalizes_without_smoothing_or_pruning() {
    let mut weights = influences(&[("root", &[0.6, 0.999]), ("tip", &[0.6, 0.001])]);
    smooth_mesh_weights(&mut weights, &[[0, 1, 2]], &no_locks(2, 2), 0, 1.0, 0.5)
        .expect_err("triangle references missing vertex");
    smooth_mesh_weights(&mut weights, &[], &no_locks(2, 2), 0, 1.0, 0.5).expect("normalizes");
    assert!((weights[0].weights[0] - 0.5).abs() < 1e-12);
    assert!((weights[1].weights[0] - 0.5).abs() < 1e-12);
    assert_eq!(
        weights[1].weights[1], 0.001,
        "zero iterations does not prune"
    );
    assert_normalized(&weights, 2);
}
