//! Segment-mass mutations: assign, replace or remove one positive finite mass
//! per existing skeleton node, keeping the list canonical.
//!
//! The schema owns [`SegmentMass`] and whole-document validation. This module
//! owns direct edits so callers never have to hand-sort the list or leave a
//! dangling assignment behind: entries stay sorted by [`NodeId`], at most one
//! per node, and an invalid mass or unknown node leaves the document untouched.

use std::fmt;

use avengine_animator_schema::{AnimDocument, NodeId, SegmentMass};

/// Rejected direct segment-mass edit.
#[derive(Clone, Debug, PartialEq)]
pub enum SegmentMassEditError {
    /// The assignment names a node that does not exist in the skeleton.
    UnknownNode {
        /// The unknown node id.
        node: NodeId,
    },
    /// The mass is non-finite or not strictly greater than zero.
    InvalidMass {
        /// The node the invalid mass was assigned to.
        node: NodeId,
        /// The rejected value.
        mass: f64,
    },
}

impl fmt::Display for SegmentMassEditError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnknownNode { node } => {
                write!(f, "node {:?} does not exist in the document", node.as_str())
            }
            Self::InvalidMass { node, mass } => write!(
                f,
                "node {:?} requires a finite mass greater than zero, got {mass}",
                node.as_str()
            ),
        }
    }
}

impl std::error::Error for SegmentMassEditError {}

/// The mass assigned to `node`'s segment, if any.
#[must_use]
pub fn find_segment_mass<'a>(document: &'a AnimDocument, node: &NodeId) -> Option<&'a SegmentMass> {
    document
        .segment_masses
        .iter()
        .find(|entry| entry.node == *node)
}

/// The mass assigned to `node`'s segment, `None` when unassigned.
#[must_use]
pub fn segment_mass(document: &AnimDocument, node: &NodeId) -> Option<f64> {
    find_segment_mass(document, node).map(|entry| entry.mass)
}

/// Assign `mass` to `node`'s segment, replacing an existing assignment.
///
/// Both inputs are checked before the document changes: an unknown node is
/// [`SegmentMassEditError::UnknownNode`] and a non-finite or non-positive mass
/// is [`SegmentMassEditError::InvalidMass`]. Returns `true` when the document
/// changed and `false` when the identical assignment was already present.
/// Entries remain sorted by [`NodeId`], so edits in any order serialize
/// identically.
pub fn set_segment_mass(
    document: &mut AnimDocument,
    node: &NodeId,
    mass: f64,
) -> Result<bool, SegmentMassEditError> {
    if !document
        .skeleton
        .nodes
        .iter()
        .any(|entry| entry.id == *node)
    {
        return Err(SegmentMassEditError::UnknownNode { node: node.clone() });
    }
    if !mass.is_finite() || mass <= 0.0 {
        return Err(SegmentMassEditError::InvalidMass {
            node: node.clone(),
            mass,
        });
    }
    if let Some(existing) = document
        .segment_masses
        .iter_mut()
        .find(|entry| entry.node == *node)
    {
        if existing.mass == mass {
            return Ok(false);
        }
        existing.mass = mass;
        return Ok(true);
    }
    let assignment = SegmentMass::new(node.clone(), mass);
    let index = document
        .segment_masses
        .iter()
        .position(|entry| entry.node > assignment.node)
        .unwrap_or(document.segment_masses.len());
    document.segment_masses.insert(index, assignment);
    Ok(true)
}

/// Remove `node`'s mass assignment, returning whether one was present.
///
/// Removing an absent assignment returns `false` and changes nothing.
pub fn remove_segment_mass(document: &mut AnimDocument, node: &NodeId) -> bool {
    let before = document.segment_masses.len();
    document.segment_masses.retain(|entry| entry.node != *node);
    document.segment_masses.len() != before
}
