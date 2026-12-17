//! Deterministic center-of-mass evaluation for assigned rig segments.
//!
//! A segment is one skeleton node with an assigned [`SegmentMass`]. Its mass
//! is uniformly distributed from the node's world origin to its world tip at
//! local `(length, 0)`, so its center is the world midpoint. A node without a
//! persisted `length` is treated as a point mass at its world origin, which is
//! exact for legacy rigs whose bones have no authored length and never
//! extrapolates a missing value. Scaling on the node's world matrix scales the
//! segment and its midpoint with it.
//!
//! The overall center of mass is `sum(m_i * center_i) / sum(m_i)` in document
//! order. Empty assignments, missing sampled nodes, duplicate assignments,
//! invalid masses, invalid lengths and non-finite transforms or results are
//! reported as typed errors rather than producing NaN or dropping data.

use std::collections::HashSet;
use std::fmt;

use avengine_animator_schema::{AnimDocument, NodeId, Vec2};
use serde::{Deserialize, Serialize};

use crate::NodeSample;

/// One assigned segment's resolved mass and world-space center.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SegmentCenterOfMass {
    pub node: NodeId,
    pub mass: f64,
    pub center: Vec2,
}

/// Combined center of mass of all assigned rig segments.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CenterOfMass {
    /// Sum of every assigned segment mass.
    pub total_mass: f64,
    /// Mass-weighted world center in document units.
    pub center: Vec2,
    /// Per-segment centers in document assignment order.
    pub segments: Vec<SegmentCenterOfMass>,
}

/// Why a center of mass could not be evaluated.
#[derive(Clone, Debug, PartialEq)]
pub enum CenterOfMassError {
    /// The document assigns no segment masses.
    NoSegmentMasses,
    /// An assignment names a node absent from the sampled skeleton.
    MissingNode { node: NodeId },
    /// A document carries two assignments for one node.
    DuplicateNode { node: NodeId },
    /// An assignment or computed total carries a non-finite or non-positive
    /// mass.
    InvalidMass { node: Option<NodeId>, mass: f64 },
    /// An authored node length is non-finite or not strictly positive.
    InvalidLength { node: NodeId, length: f64 },
    /// A sampled world matrix is non-finite.
    NonFiniteTransform { node: NodeId },
    /// The summed total or weighted center is non-finite.
    NonFiniteResult,
}

impl fmt::Display for CenterOfMassError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NoSegmentMasses => write!(f, "document assigns no segment masses"),
            Self::MissingNode { node } => write!(
                f,
                "sampled skeleton has no node {:?} assigned a segment mass",
                node.as_str()
            ),
            Self::DuplicateNode { node } => write!(
                f,
                "document assigns more than one mass to node {:?}",
                node.as_str()
            ),
            Self::InvalidMass { node, mass } => match node {
                Some(node) => write!(
                    f,
                    "node {:?} requires a finite mass greater than zero, got {mass}",
                    node.as_str()
                ),
                None => write!(
                    f,
                    "total mass must be finite and greater than zero, got {mass}"
                ),
            },
            Self::InvalidLength { node, length } => write!(
                f,
                "node {:?} requires a finite length greater than zero, got {length}",
                node.as_str()
            ),
            Self::NonFiniteTransform { node } => {
                write!(
                    f,
                    "node {:?} has a non-finite sampled world transform",
                    node.as_str()
                )
            }
            Self::NonFiniteResult => write!(f, "center of mass is not finite"),
        }
    }
}

impl std::error::Error for CenterOfMassError {}

/// Evaluate the combined center of mass from assigned segment masses and one
/// sampled skeleton.
///
/// `nodes` may come from [`crate::rest_skeleton`] or from a full sample's
/// `nodes`; no skin, slot or clip is required here. Assignments are evaluated
/// in document order, so repeated calls with equal inputs return identical
/// values. An absent persisted node length places that segment's mass at the
/// node origin; a present length must be finite and greater than zero.
pub fn evaluate_center_of_mass(
    document: &AnimDocument,
    nodes: &[NodeSample],
) -> Result<CenterOfMass, CenterOfMassError> {
    if document.segment_masses.is_empty() {
        return Err(CenterOfMassError::NoSegmentMasses);
    }
    let mut seen: HashSet<&str> = HashSet::with_capacity(document.segment_masses.len());
    let mut total_mass = 0.0;
    let mut weighted_x = 0.0;
    let mut weighted_y = 0.0;
    let mut segments = Vec::with_capacity(document.segment_masses.len());

    for assignment in &document.segment_masses {
        if !seen.insert(assignment.node.as_str()) {
            return Err(CenterOfMassError::DuplicateNode {
                node: assignment.node.clone(),
            });
        }
        if !assignment.has_valid_mass() {
            return Err(CenterOfMassError::InvalidMass {
                node: Some(assignment.node.clone()),
                mass: assignment.mass,
            });
        }
        let sampled = nodes
            .iter()
            .find(|node| node.id == assignment.node)
            .ok_or_else(|| CenterOfMassError::MissingNode {
                node: assignment.node.clone(),
            })?;
        if !sampled.world.is_finite() {
            return Err(CenterOfMassError::NonFiniteTransform {
                node: assignment.node.clone(),
            });
        }
        let authored_length = document
            .skeleton
            .nodes
            .iter()
            .find(|node| node.id == assignment.node)
            .and_then(|node| node.length);
        let local_center = match authored_length {
            Some(length) if length.is_finite() && length > 0.0 => Vec2::new(length * 0.5, 0.0),
            Some(length) => {
                return Err(CenterOfMassError::InvalidLength {
                    node: assignment.node.clone(),
                    length,
                });
            }
            None => Vec2::ZERO,
        };
        let center = sampled.world.transform_point(local_center);
        if !center.is_finite() {
            return Err(CenterOfMassError::NonFiniteResult);
        }
        total_mass += assignment.mass;
        weighted_x += assignment.mass * center.x;
        weighted_y += assignment.mass * center.y;
        segments.push(SegmentCenterOfMass {
            node: assignment.node.clone(),
            mass: assignment.mass,
            center,
        });
    }

    if !total_mass.is_finite() || total_mass <= 0.0 {
        return Err(CenterOfMassError::InvalidMass {
            node: None,
            mass: total_mass,
        });
    }
    let combined = Vec2::new(weighted_x / total_mass, weighted_y / total_mass);
    if !combined.is_finite() {
        return Err(CenterOfMassError::NonFiniteResult);
    }
    Ok(CenterOfMass {
        total_mass,
        center: combined,
        segments,
    })
}
