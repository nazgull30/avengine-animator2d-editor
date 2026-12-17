//! Contact and support point mutations: create, replace and remove
//! user-defined local points without touching the node they belong to.
//!
//! The schema owns [`ContactPoint`], the identifier grammar, the finite local
//! offset rule and the node reference check. This module owns the mutations so
//! the store, the CLI, the WASM adapter and the MCP server edit points through
//! one path and keep the list canonical:
//!
//! - at most one entry per [`ContactPointId`], kept in identifier order, so the
//!   same set of points always serializes to the same document whatever order
//!   the edits arrived in;
//! - no dangling entry, because [`set_contact_point`] rejects a node that does
//!   not exist and a command that removes a node drops its points with it;
//! - no reordering of untouched points beyond that canonical order.

use avengine_animator_schema::{AnimDocument, ContactPoint, ContactPointId, NodeId, is_valid_id};

/// Rejected contact or support point edit. The store maps `UnknownNode` onto
/// `unknown_id` and the other variants onto `invalid_argument`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PointEditError {
    /// The point id does not satisfy the identifier grammar.
    InvalidId(String),
    /// The point's node reference is not a node of this document.
    UnknownNode(NodeId),
    /// The local offset is not finite in both components.
    NonFiniteLocal(ContactPointId),
}

impl std::fmt::Display for PointEditError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidId(id) => write!(f, "contact point id {id:?} is not a valid identifier"),
            Self::UnknownNode(node) => {
                write!(f, "contact point refers to the unknown node {node:?}")
            }
            Self::NonFiniteLocal(id) => {
                write!(f, "contact point {id:?} has a non-finite local offset")
            }
        }
    }
}

impl std::error::Error for PointEditError {}

/// The contact or support point with `id`, if any.
#[must_use]
pub fn find_contact_point<'a>(
    document: &'a AnimDocument,
    id: &ContactPointId,
) -> Option<&'a ContactPoint> {
    document.contact_points.iter().find(|entry| &entry.id == id)
}

/// Every point attached to `node`, in canonical identifier order.
#[must_use]
pub fn contact_points_of_node<'a>(
    document: &'a AnimDocument,
    node: &NodeId,
) -> Vec<&'a ContactPoint> {
    document
        .contact_points
        .iter()
        .filter(|entry| &entry.node == node)
        .collect()
}

/// Insert or replace one contact or support point.
///
/// `point.node` must be an existing skeleton node and `point.local` must be
/// finite; both are checked here so a rejected edit never reaches the document.
/// The point is inserted at its [`ContactPointId`] order position, so repeated
/// edits converge on one canonical document whatever order they arrived in.
///
/// Returns `true` when a new point was stored and `false` when an existing point
/// with the same id was replaced.
pub fn set_contact_point(
    document: &mut AnimDocument,
    point: ContactPoint,
) -> Result<bool, PointEditError> {
    if !is_valid_id(point.id.as_str()) {
        return Err(PointEditError::InvalidId(point.id.0.clone()));
    }
    if !document
        .skeleton
        .nodes
        .iter()
        .any(|node| node.id == point.node)
    {
        return Err(PointEditError::UnknownNode(point.node));
    }
    if !point.local.is_finite() {
        return Err(PointEditError::NonFiniteLocal(point.id));
    }
    let replaced = match document
        .contact_points
        .iter()
        .position(|entry| entry.id == point.id)
    {
        Some(index) => {
            document.contact_points[index] = point;
            true
        }
        None => {
            let index = document
                .contact_points
                .iter()
                .position(|entry| entry.id > point.id)
                .unwrap_or(document.contact_points.len());
            document.contact_points.insert(index, point);
            false
        }
    };
    Ok(!replaced)
}

/// Remove the point with `id`, returning whether one was present.
///
/// The node itself is untouched: points are metadata, never the owner of a bone.
pub fn remove_contact_point(document: &mut AnimDocument, id: &ContactPointId) -> bool {
    let before = document.contact_points.len();
    document.contact_points.retain(|entry| &entry.id != id);
    document.contact_points.len() != before
}

/// Drop every point attached to `node`, returning how many were removed.
///
/// A command that removes a node calls this in the same revision, so a document
/// never carries a point for a node that no longer exists.
pub fn drop_contact_points_of_node(document: &mut AnimDocument, node: &NodeId) -> usize {
    let before = document.contact_points.len();
    document.contact_points.retain(|entry| &entry.node != node);
    before - document.contact_points.len()
}
