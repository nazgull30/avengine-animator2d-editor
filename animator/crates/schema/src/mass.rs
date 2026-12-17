//! Optional per-segment mass assignments for a rig.
//!
//! A rig segment is one skeleton node. Its geometry is the node's optional
//! `length` in local space; the runtime evaluates a uniformly distributed
//! segment's center at the midpoint from the node origin to `(length, 0)`, and
//! a length-less node as a point mass at its origin. The schema stores only the
//! assignment: one positive, finite mass per existing node, at most one entry
//! per node.
//!
//! The list is optional at every supported schema version, omitted while
//! empty and never upgrades a document, so legacy RON and JSON bytes are
//! preserved exactly. Document validation rejects duplicate node references,
//! unknown nodes and non-positive or non-finite masses before a store commits.

use serde::{Deserialize, Serialize};

use crate::id::NodeId;

/// Positive, finite mass assigned to one skeleton node's segment.
///
/// Mass is a caller-supplied quantity in an unspecified mass unit; the
/// evaluator only uses the ratios and the sum, so any consistent positive unit
/// works. The field is deliberately not defaulted: a missing mass is not an
/// implicit zero or one, and an explicit assignment must carry its value.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SegmentMass {
    /// Existing skeleton node whose segment carries this mass.
    pub node: NodeId,
    /// Finite mass strictly greater than zero.
    pub mass: f64,
}

impl SegmentMass {
    /// Assignment of `mass` to `node`, without validating either value.
    #[must_use]
    pub fn new(node: impl Into<NodeId>, mass: f64) -> Self {
        Self {
            node: node.into(),
            mass,
        }
    }

    /// Whether `mass` is finite and strictly greater than zero.
    #[must_use]
    pub fn has_valid_mass(&self) -> bool {
        self.mass.is_finite() && self.mass > 0.0
    }
}
