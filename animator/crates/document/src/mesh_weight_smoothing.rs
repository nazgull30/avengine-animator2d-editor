//! Deterministic Laplacian smoothing of existing mesh bone weights.
//!
//! Smoothing operates on the same `Vec<MeshBoneInfluence>` stored on
//! `AttachmentKind::Mesh` and reuses [`normalize_mesh_weights`] for validation,
//! lock preservation and final normalization. It adds no document fields and
//! never reorders bones or vertices.

use std::fmt;

use avengine_animator_schema::{MESH_BONE_INFLUENCE_SUM_TOLERANCE, MeshBoneInfluence};

use crate::mesh_weights::{MeshWeightNormalizationError, normalize_mesh_weights};

/// Stable failure reasons for [`smooth_mesh_weights`].
#[derive(Clone, Debug, PartialEq)]
pub enum MeshWeightSmoothingError {
    /// The smoothing strength is not finite or outside `0..=1`.
    InvalidStrength {
        /// The rejected strength.
        strength: f64,
    },
    /// The pruning threshold is not finite or outside `0..=1`.
    InvalidPruneThreshold {
        /// The rejected threshold.
        threshold: f64,
    },
    /// A triangle index does not refer to an existing vertex.
    TriangleIndexOutOfRange {
        /// Triangle carrying the invalid index.
        triangle: usize,
        /// The out-of-range vertex index.
        index: u16,
        /// Number of vertices in the mesh.
        vertex_count: usize,
    },
    /// A triangle repeats a vertex index.
    InvalidTriangle {
        /// Triangle repeating an index.
        triangle: usize,
    },
    /// The influences, locks or normalization rules were rejected.
    Normalization(MeshWeightNormalizationError),
}

impl fmt::Display for MeshWeightSmoothingError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidStrength { strength } => {
                write!(
                    f,
                    "mesh weight smoothing strength must be finite and within 0..=1, got {strength}"
                )
            }
            Self::InvalidPruneThreshold { threshold } => write!(
                f,
                "mesh weight pruning threshold must be finite and within 0..=1, got {threshold}"
            ),
            Self::TriangleIndexOutOfRange {
                triangle,
                index,
                vertex_count,
            } => write!(
                f,
                "mesh triangle {triangle} references vertex {index}, but the mesh has {vertex_count} vertices"
            ),
            Self::InvalidTriangle { triangle } => {
                write!(
                    f,
                    "mesh triangle {triangle} must reference three distinct vertices"
                )
            }
            Self::Normalization(error) => error.fmt(f),
        }
    }
}

impl std::error::Error for MeshWeightSmoothingError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Normalization(error) => Some(error),
            _ => None,
        }
    }
}

impl From<MeshWeightNormalizationError> for MeshWeightSmoothingError {
    fn from(error: MeshWeightNormalizationError) -> Self {
        Self::Normalization(error)
    }
}

/// Smooth mesh bone influence weights over triangle adjacency, prune small
/// unlocked weights and normalize every vertex.
///
/// `triangles` index the same vertices as each influence's `weights`; every
/// triangle must reference three distinct in-range vertices. `locks` is the
/// same explicit matrix as [`normalize_mesh_weights`]: `locks[bone][vertex] ==
/// true` pins that weight bit-for-bit.
///
/// The operation is deterministic and atomic. Each of `iterations` passes:
///
/// 1. Visits vertices and influences in array order, using the previous pass's
///    values. An unlocked weight becomes
///    `(1 - strength) * own + strength * neighbor_average`, where the neighbors
///    are the unique adjacent vertices from the triangles in ascending order.
///    Locked weights are never written. Isolated vertices have no neighbors and
///    stay unchanged by the smoothing step.
/// 2. Zeros unlocked weights strictly below `prune_threshold`. If pruning would
///    leave a vertex without any positive weight while its locked mass is below
///    `1 - MESH_BONE_INFLUENCE_SUM_TOLERANCE`, the largest unlocked value before
///    pruning is kept so normalization does not receive an avoidable zero total.
/// 3. Normalizes with [`normalize_mesh_weights`], which preserves locked bits,
///    rejects impossible locks and splits an all-zero positive target equally.
///
/// Zero iterations validates, normalizes and returns without smoothing or
/// pruning. Inputs are validated before the final write; on any error the
/// influence slice is left completely unchanged.
pub fn smooth_mesh_weights(
    influences: &mut [MeshBoneInfluence],
    triangles: &[[u16; 3]],
    locks: &[Vec<bool>],
    iterations: u32,
    strength: f64,
    prune_threshold: f64,
) -> Result<(), MeshWeightSmoothingError> {
    if !strength.is_finite() || !(0.0..=1.0).contains(&strength) {
        return Err(MeshWeightSmoothingError::InvalidStrength { strength });
    }
    if !prune_threshold.is_finite() || !(0.0..=1.0).contains(&prune_threshold) {
        return Err(MeshWeightSmoothingError::InvalidPruneThreshold {
            threshold: prune_threshold,
        });
    }

    // Validate weights, bone ids, dimensions and locks through the shared
    // normalization helper, and apply the initial normalization on a clone so
    // the caller's slice stays untouched until every input and triangle passes.
    let mut working = influences.to_vec();
    normalize_mesh_weights(&mut working, locks)?;

    let vertex_count = working
        .first()
        .map_or(0, |influence| influence.weights.len());
    for (triangle_index, triangle) in triangles.iter().enumerate() {
        if triangle[0] == triangle[1] || triangle[0] == triangle[2] || triangle[1] == triangle[2] {
            return Err(MeshWeightSmoothingError::InvalidTriangle {
                triangle: triangle_index,
            });
        }
        for index in triangle {
            if usize::from(*index) >= vertex_count {
                return Err(MeshWeightSmoothingError::TriangleIndexOutOfRange {
                    triangle: triangle_index,
                    index: *index,
                    vertex_count,
                });
            }
        }
    }

    let mut neighbors = vec![Vec::new(); vertex_count];
    for triangle in triangles {
        let [a, b, c] = triangle.map(usize::from);
        for (vertex, other_a, other_b) in [(a, b, c), (b, a, c), (c, a, b)] {
            neighbors[vertex].push(other_a);
            neighbors[vertex].push(other_b);
        }
    }
    for adjacent in &mut neighbors {
        adjacent.sort_unstable();
        adjacent.dedup();
    }

    let tolerance = MESH_BONE_INFLUENCE_SUM_TOLERANCE;
    for _ in 0..iterations {
        let previous: Vec<Vec<f64>> = working
            .iter()
            .map(|influence| influence.weights.clone())
            .collect();

        for vertex in 0..vertex_count {
            if neighbors[vertex].is_empty() {
                continue;
            }
            let count = neighbors[vertex].len() as f64;
            for influence_index in 0..working.len() {
                if locks[influence_index][vertex] {
                    continue;
                }
                let average = neighbors[vertex]
                    .iter()
                    .map(|&neighbor| previous[influence_index][neighbor])
                    .sum::<f64>()
                    / count;
                working[influence_index].weights[vertex] =
                    previous[influence_index][vertex] * (1.0 - strength) + average * strength;
            }
        }

        for vertex in 0..vertex_count {
            let mut locked_sum = 0.0;
            let mut unlocked_sum = 0.0;
            let mut largest_unlocked = None;
            for influence_index in 0..working.len() {
                let weight = working[influence_index].weights[vertex];
                if locks[influence_index][vertex] {
                    locked_sum += weight;
                    continue;
                }
                if weight < prune_threshold {
                    if weight > 0.0
                        && largest_unlocked
                            .is_none_or(|(_, largest): (usize, f64)| weight > largest)
                    {
                        largest_unlocked = Some((influence_index, weight));
                    }
                    working[influence_index].weights[vertex] = 0.0;
                } else {
                    unlocked_sum += weight;
                }
            }
            if unlocked_sum == 0.0 && largest_unlocked.is_some() && 1.0 - locked_sum > tolerance {
                let (influence_index, weight) = largest_unlocked.expect("checked above");
                working[influence_index].weights[vertex] = weight;
            }
        }

        normalize_mesh_weights(&mut working, locks)?;
    }

    for (target, source) in influences.iter_mut().zip(working) {
        target.weights = source.weights;
    }
    Ok(())
}
