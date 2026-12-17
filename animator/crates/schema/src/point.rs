//! User-defined local contact and support points.
//!
//! A contact point is a named location on one skeleton node that a consumer
//! expects to touch the environment, such as a fingertip or a knee. A support
//! point is a location the rig is supported by, such as a planted foot or a
//! hand on a rail. Both are authored in the node's own local space: the stored
//! `local` offset is measured in rig units in the node's local frame, so it
//! follows the node's translation, rotation, scale, mirrored (negative) scale
//! and its independent `inherit_rotation` / `inherit_scale` flags without any
//! extra authoring.
//!
//! The schema stores only the authored location and its stable references. It
//! never evaluates a world position, never interprets what a contact or support
//! point means for a game, and never assumes a ground line, a foot or a rig
//! convention. Sampling belongs to the runtime, which resolves each point
//! through the node's sampled world matrix.
//!
//! The optional `contact_points` list on [`crate::AnimDocument`] is omitted
//! while empty, so a document without contact points keeps its exact RON and
//! JSON bytes.

use serde::{Deserialize, Serialize};

use crate::geometry::Vec2;
use crate::id::{ContactPointId, NodeId};

/// What a local point is used for by its consumers.
///
/// The distinction is authoring intent, not geometry: `contact` marks a spot
/// that is expected to touch something, `support` marks a spot that carries the
/// rig's weight. The schema applies no behavior to either kind, and a consumer
/// that only needs world positions may ignore it entirely.
#[derive(
    Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize,
)]
#[serde(rename_all = "snake_case")]
pub enum ContactPointKind {
    /// A spot expected to touch the environment.
    #[default]
    Contact,
    /// A spot that supports the rig.
    Support,
}

impl ContactPointKind {
    /// Stable wire name of this kind, matching its `snake_case` encoding.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Contact => "contact",
            Self::Support => "support",
        }
    }
}

impl std::fmt::Display for ContactPointKind {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.as_str())
    }
}

/// One user-defined local contact or support point.
///
/// `node` is a stable [`NodeId`] reference, never a skeleton index, so a point
/// keeps describing the same bone when the node array is reordered. `local` is
/// the authored offset in rig units in that node's local frame: `(0, 0)` is the
/// node origin, `+X` is the node's local right and `+Y` its local up before the
/// node's own transform, so a point rotates, scales and mirrors with the node.
///
/// `name` is optional free-form text for tools and has no effect on sampling.
/// The runtime resolves the document-space position of `local` with the node's
/// sampled world matrix.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ContactPoint {
    /// Stable document-wide identifier of this point.
    pub id: ContactPointId,
    /// Optional authoring label; empty is allowed and omitted while empty.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub name: String,
    /// Skeleton node the offset is local to.
    pub node: NodeId,
    /// Authoring intent of this point.
    pub kind: ContactPointKind,
    /// Offset in rig units in the node's local frame.
    pub local: Vec2,
}

impl ContactPoint {
    /// Contact or support point with the given id, node, kind and local offset.
    #[must_use]
    pub fn new(
        id: impl Into<ContactPointId>,
        node: impl Into<NodeId>,
        kind: ContactPointKind,
        local: Vec2,
    ) -> Self {
        Self {
            id: id.into(),
            name: String::new(),
            node: node.into(),
            kind,
            local,
        }
    }

    /// Whether this point is a support point rather than a contact point.
    #[must_use]
    pub fn is_support(&self) -> bool {
        self.kind == ContactPointKind::Support
    }
}
