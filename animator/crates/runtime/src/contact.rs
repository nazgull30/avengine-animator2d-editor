//! Document-space evaluation of user-defined local contact and support points.
//!
//! A [`ContactPoint`] stores an offset in rig units in one node's local frame.
//! Evaluating it is the node's sampled world matrix applied to that offset:
//!
//! ```text
//! world = node.world * point.local
//! ```
//!
//! so the point follows the node's translation, rotation, scale, mirrored
//! (negative) scale, its independent `inherit_rotation` / `inherit_scale` flags
//! and every clip track that animates the node, without a second transform path
//! of its own. This module never re-samples the skeleton itself: it consumes
//! [`NodeSample`]s from the shared sampler, so a caller that already holds a
//! constrained [`Sample`](crate::Sample) and a caller asking for the authored
//! animation both read the same evaluation rule.
//!
//! The kind of a point (`contact` or `support`) is carried through unchanged.
//! Deciding that a world position is planted, sliding or supported belongs to
//! the caller; the runtime only resolves positions.

use std::fmt;

use avengine_animator_schema::{
    AnimDocument, ClipId, ContactPointId, ContactPointKind, NodeId, Vec2,
};

use crate::{Affine2, NodeSample, SampleError, sample_skeleton};

/// One contact or support point resolved to document space.
#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ContactPointWorld {
    /// Stable point id, matching `document.contact_points[i].id`.
    pub id: ContactPointId,
    /// Node the offset is local to.
    pub node: NodeId,
    /// Authoring intent of the point.
    pub kind: ContactPointKind,
    /// Authored offset in rig units in the node's local frame.
    pub local: Vec2,
    /// Evaluated position in document space, in rig units.
    pub world: Vec2,
}

impl ContactPointWorld {
    /// Whether this point is a support point rather than a contact point.
    #[must_use]
    pub fn is_support(&self) -> bool {
        self.kind == ContactPointKind::Support
    }
}

/// Failure to evaluate contact or support points.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ContactPointError {
    /// A point names a node that is not part of the supplied node samples.
    ///
    /// Sampling a validated document never produces this: schema validation
    /// rejects a point whose node does not exist. It guards callers that pass a
    /// hand-built or partial node list, and it names the point so the report is
    /// actionable instead of silently dropping the position.
    UnknownNode {
        /// Point that could not be resolved.
        point: ContactPointId,
        /// Node reference that was missing.
        node: NodeId,
    },
    /// The shared sampler rejected the request, for example an unknown clip or
    /// a non-finite sample time.
    Sample(SampleError),
}

impl fmt::Display for ContactPointError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnknownNode { point, node } => {
                write!(
                    f,
                    "contact point {point:?} refers to the unknown node {node:?}"
                )
            }
            Self::Sample(error) => write!(f, "contact point sampling failed: {error}"),
        }
    }
}

impl std::error::Error for ContactPointError {}

impl From<SampleError> for ContactPointError {
    fn from(value: SampleError) -> Self {
        Self::Sample(value)
    }
}

/// Document-space position of a local offset under one sampled node world.
///
/// The composition is the shared affine [`Affine2::transform_point`], so a
/// mirrored or non-uniformly scaled node maps the offset through its full linear
/// part instead of a translation-only shortcut.
#[must_use]
pub fn contact_point_world(node_world: Affine2, local: Vec2) -> Vec2 {
    node_world.transform_point(local)
}

/// Resolve every contact and support point against already sampled nodes.
///
/// Points keep document order from `document.contact_points`. `nodes` is any
/// slice of [`NodeSample`]s, typically `sample.nodes`, so a caller that already
/// paid for a constrained sample can reuse its worlds. A point whose node is
/// absent from `nodes` fails with [`ContactPointError::UnknownNode`] rather than
/// silently disappearing.
pub fn contact_points_in(
    document: &AnimDocument,
    nodes: &[NodeSample],
) -> Result<Vec<ContactPointWorld>, ContactPointError> {
    let mut resolved = Vec::with_capacity(document.contact_points.len());
    for point in &document.contact_points {
        let node = nodes
            .iter()
            .find(|sample| sample.id == point.node)
            .ok_or_else(|| ContactPointError::UnknownNode {
                point: point.id.clone(),
                node: point.node.clone(),
            })?;
        resolved.push(ContactPointWorld {
            id: point.id.clone(),
            node: point.node.clone(),
            kind: point.kind,
            local: point.local,
            world: contact_point_world(node.world, point.local),
        });
    }
    Ok(resolved)
}

/// Resolve every contact and support point at one clip time.
///
/// This reuses [`sample_skeleton`], the shared base-pose, clip-track and forward
/// kinematics path, so the result is the authored pose plus constraint-free
/// worlds: it never needs an active skin and never reports an invalid
/// constraint. Callers that need the worlds after the modifier stack should
/// sample with [`crate::sample`] and pass `sample.nodes` to
/// [`contact_points_in`].
///
/// `time_s` follows the same normalizing rules as [`crate::SampleRequest`]:
/// clamped for a non-looping clip, wrapped into `[0, duration_s)` for a looping
/// one, and unchanged without a clip.
pub fn contact_points_at(
    document: &AnimDocument,
    clip: Option<&ClipId>,
    time_s: f64,
) -> Result<Vec<ContactPointWorld>, ContactPointError> {
    let nodes = sample_skeleton(document, clip, time_s)?;
    contact_points_in(document, &nodes)
}
