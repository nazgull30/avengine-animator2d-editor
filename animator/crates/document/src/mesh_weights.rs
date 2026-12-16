//! Deterministic, atomic normalization for the existing mesh bone influence
//! format.
//!
//! The input is the same `Vec<MeshBoneInfluence>` stored on
//! `AttachmentKind::Mesh`: one weight per vertex for each bone. Locks are
//! supplied explicitly as a matrix parallel to the influences and their weight
//! arrays (`locks[bone][vertex]`), where `true` pins that weight exactly.
//!
//! Normalization never adds, removes or reorders bones or vertices and never
//! changes a document field. It computes every vertex first and only writes the
//! weights back once every vertex has been accepted, so a rejected call leaves
//! the input untouched.

use std::fmt;

use avengine_animator_schema::{MESH_BONE_INFLUENCE_SUM_TOLERANCE, MeshBoneInfluence, is_valid_id};

/// Stable failure reasons for [`normalize_mesh_weights`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum MeshWeightNormalizationError {
    /// The lock matrix does not have exactly one row per influence.
    LockRowCountMismatch {
        /// Number of influences supplied.
        expected: usize,
        /// Number of lock rows supplied.
        actual: usize,
    },
    /// One lock row does not have exactly one flag per vertex.
    LockColumnCountMismatch {
        /// Influence index whose lock row has the wrong width.
        influence: usize,
        /// Number of vertices expected.
        expected: usize,
        /// Number of lock flags supplied for this influence.
        actual: usize,
    },
    /// A non-empty influence list carries no vertex weights.
    EmptyWeights {
        /// Influence index whose weight array is empty.
        influence: usize,
    },
    /// Two influences refer to the same bone.
    DuplicateBone {
        /// Influence index that repeats an earlier bone.
        influence: usize,
    },
    /// A bone id is not a valid schema id.
    InvalidBone {
        /// Influence index carrying the invalid id.
        influence: usize,
    },
    /// One influence does not carry exactly one weight per vertex.
    WeightCountMismatch {
        /// Influence index with the wrong weight count.
        influence: usize,
        /// Number of vertices expected.
        expected: usize,
        /// Number of weights supplied.
        actual: usize,
    },
    /// A weight is non-finite or outside the schema's `0..=1` range.
    InvalidWeight {
        /// Influence index carrying the invalid weight.
        influence: usize,
        /// Vertex index carrying the invalid weight.
        vertex: usize,
    },
    /// Explicit locks make this vertex impossible to normalize: locked weights
    /// sum above `1 + MESH_BONE_INFLUENCE_SUM_TOLERANCE`, or every weight is
    /// locked and the total is outside `1 +/- MESH_BONE_INFLUENCE_SUM_TOLERANCE`.
    /// A locked sum below `1` is allowed whenever at least one unlocked
    /// influence exists, because unlocked weights fill the remaining mass.
    ImpossibleLocks {
        /// Vertex whose locks cannot be satisfied.
        vertex: usize,
    },
}

impl fmt::Display for MeshWeightNormalizationError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::LockRowCountMismatch { expected, actual } => write!(
                f,
                "mesh weight locks need one row per influence: expected {expected}, got {actual}"
            ),
            Self::LockColumnCountMismatch {
                influence,
                expected,
                actual,
            } => write!(
                f,
                "mesh weight lock row {influence} needs one flag per vertex: expected {expected}, got {actual}"
            ),
            Self::EmptyWeights { influence } => {
                write!(
                    f,
                    "mesh bone influence {influence} needs at least one vertex weight"
                )
            }
            Self::DuplicateBone { influence } => {
                write!(f, "mesh bone influence {influence} repeats an earlier bone")
            }
            Self::InvalidBone { influence } => {
                write!(f, "mesh bone influence {influence} has an invalid bone id")
            }
            Self::WeightCountMismatch {
                influence,
                expected,
                actual,
            } => write!(
                f,
                "mesh bone influence {influence} needs one weight per vertex: expected {expected}, got {actual}"
            ),
            Self::InvalidWeight { influence, vertex } => write!(
                f,
                "mesh bone influence {influence} weight at vertex {vertex} must be finite and within 0..=1"
            ),
            Self::ImpossibleLocks { vertex } => write!(
                f,
                "locked mesh weights at vertex {vertex} cannot sum to 1 within {MESH_BONE_INFLUENCE_SUM_TOLERANCE}"
            ),
        }
    }
}

impl std::error::Error for MeshWeightNormalizationError {}

/// Normalize mesh bone influence weights for every vertex, preserving locked
/// weights exactly.
///
/// `locks` must be parallel to `influences` and each influence's `weights`:
/// `locks[bone][vertex] == true` pins that weight. Passing a lock matrix full of
/// `false` is the explicit unlocked case.
///
/// Per vertex, independently and in influence array order:
///
/// 1. Every weight is validated first: finite, within `0..=1`, with consistent
///    counts, valid distinct bone ids and parallel lock rows.
/// 2. If the vertex total is already within
///    [`MESH_BONE_INFLUENCE_SUM_TOLERANCE`], every weight is left unchanged.
///    This also covers the all-locked case: an all-locked vertex is accepted
///    when its sum is within tolerance and rejected with
///    [`MeshWeightNormalizationError::ImpossibleLocks`] otherwise.
/// 3. If locked weights sum above `1 + tolerance`, or every influence is locked
///    and the total is outside tolerance, the vertex is impossible. A locked
///    sum below `1` is valid while unlocked influences exist: they receive the
///    remaining mass. Otherwise unlocked weights are scaled by the single
///    factor that makes the total `1`, keeping locked values bit-for-bit
///    unchanged.
/// 4. Zero-sum policy: when the target mass for unlocked bones is positive but
///    all unlocked weights are zero, that target is split equally across the
///    unlocked bones (`target / unlocked_count`) in influence array order. If
///    locked weights already sum to 1, every unlocked weight becomes `0`.
///
/// Returning `Ok(())` guarantees the resulting weights satisfy the schema's
/// per-weight range and per-vertex sum tolerance. Bone existence in a skeleton
/// remains the whole-document validator's responsibility. On any error, the
/// input slice is left completely unchanged.
pub fn normalize_mesh_weights(
    influences: &mut [MeshBoneInfluence],
    locks: &[Vec<bool>],
) -> Result<(), MeshWeightNormalizationError> {
    if locks.len() != influences.len() {
        return Err(MeshWeightNormalizationError::LockRowCountMismatch {
            expected: influences.len(),
            actual: locks.len(),
        });
    }
    if influences.is_empty() {
        return Ok(());
    }

    let vertex_count = influences[0].weights.len();
    if vertex_count == 0 {
        return Err(MeshWeightNormalizationError::EmptyWeights { influence: 0 });
    }

    let mut seen_bones = std::collections::HashSet::with_capacity(influences.len());
    for (influence_index, influence) in influences.iter().enumerate() {
        if !is_valid_id(influence.bone.as_str()) {
            return Err(MeshWeightNormalizationError::InvalidBone {
                influence: influence_index,
            });
        }
        if !seen_bones.insert(influence.bone.as_str()) {
            return Err(MeshWeightNormalizationError::DuplicateBone {
                influence: influence_index,
            });
        }
        if influence.weights.len() != vertex_count {
            return Err(MeshWeightNormalizationError::WeightCountMismatch {
                influence: influence_index,
                expected: vertex_count,
                actual: influence.weights.len(),
            });
        }
        if locks[influence_index].len() != vertex_count {
            return Err(MeshWeightNormalizationError::LockColumnCountMismatch {
                influence: influence_index,
                expected: vertex_count,
                actual: locks[influence_index].len(),
            });
        }
        for (vertex, weight) in influence.weights.iter().enumerate() {
            if !weight.is_finite() || !(0.0..=1.0).contains(weight) {
                return Err(MeshWeightNormalizationError::InvalidWeight {
                    influence: influence_index,
                    vertex,
                });
            }
        }
    }

    let mut normalized: Vec<Vec<f64>> = influences
        .iter()
        .map(|influence| influence.weights.clone())
        .collect();
    let tolerance = MESH_BONE_INFLUENCE_SUM_TOLERANCE;
    for vertex in 0..vertex_count {
        let mut total = 0.0;
        let mut locked_sum = 0.0;
        let mut unlocked_sum = 0.0;
        let mut unlocked_count = 0usize;
        for (influence_index, influence) in influences.iter().enumerate() {
            let weight = influence.weights[vertex];
            total += weight;
            if locks[influence_index][vertex] {
                locked_sum += weight;
            } else {
                unlocked_sum += weight;
                unlocked_count += 1;
            }
        }

        if (total - 1.0).abs() <= tolerance {
            continue;
        }
        if unlocked_count == 0 {
            return Err(MeshWeightNormalizationError::ImpossibleLocks { vertex });
        }
        if locked_sum > 1.0 + tolerance {
            return Err(MeshWeightNormalizationError::ImpossibleLocks { vertex });
        }

        let target = 1.0 - locked_sum;
        if target <= 0.0 {
            for influence_index in 0..influences.len() {
                if !locks[influence_index][vertex] {
                    normalized[influence_index][vertex] = 0.0;
                }
            }
        } else if unlocked_sum > 0.0 {
            for influence_index in 0..influences.len() {
                if !locks[influence_index][vertex] {
                    let scaled =
                        target * (influences[influence_index].weights[vertex] / unlocked_sum);
                    normalized[influence_index][vertex] = scaled.clamp(0.0, 1.0);
                }
            }
        } else {
            let share = target / unlocked_count as f64;
            for influence_index in 0..influences.len() {
                if !locks[influence_index][vertex] {
                    normalized[influence_index][vertex] = share.clamp(0.0, 1.0);
                }
            }
        }
    }

    for (influence, weights) in influences.iter_mut().zip(normalized) {
        influence.weights = weights;
    }
    Ok(())
}
