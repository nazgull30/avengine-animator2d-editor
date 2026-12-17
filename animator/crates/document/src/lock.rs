//! Authoring locks that protect skeleton bones from document commands.
//!
//! A document lists the bones it protects in [`AnimDocument::locked_bones`].
//! Every command is applied to a staged clone of the document; before the clone
//! is validated this module compares each protected bone's authored state with
//! the state it had before the command. A bone is protected as a whole:
//!
//! - its [`Node`] record (name, parent, `rest`, `local`, inheritance flags and
//!   length),
//! - its [`NodeTransformTrack`] in every clip, including the absence of one,
//! - its [`Transform2d`](avengine_animator_schema::Transform2d) entry in every
//!   named pose.
//!
//! Comparing the whole state instead of enumerating commands means no command
//! can reach a protected bone by a side effect (`set_node_parent` compensating
//! ancestor keys, `bake_modifiers` sampling every node, a clip-wide motion
//! correction, or a whole `replace_document`). A batch is a sequence of
//! ordinary commands on one staged clone, so a rejected command rolls the whole
//! batch back and no earlier command in it survives.
//!
//! [`Command::SetLockedBones`](crate::Command::SetLockedBones) is the explicit
//! lock/unlock path and is never blocked: it replaces the list as a whole and an
//! empty list unlocks every bone. Locking therefore never traps a document, and
//! a caller can unlock a bone, edit it and re-lock it in one atomic batch.

use std::collections::BTreeMap;

use avengine_animator_schema::{
    AnimDocument, ClipId, Node, NodeId, NodeTransformTrack, PoseId, Transform2d,
};

use crate::{check_node_exists, CommandError};

/// Authored state of one protected bone.
///
/// The maps hold only entries that name the bone, so an added clip track or an
/// added pose entry that does not exist before differs from the empty map and
/// is rejected like a modified one.
#[derive(Clone, Debug, PartialEq)]
pub struct LockedBoneState {
    node: NodeId,
    record: Option<Node>,
    tracks: BTreeMap<ClipId, NodeTransformTrack>,
    poses: BTreeMap<PoseId, Transform2d>,
}

/// Whether `node` is currently protected by the document's lock list.
#[must_use]
pub fn is_locked_bone(document: &AnimDocument, node: &NodeId) -> bool {
    document.locked_bones.iter().any(|entry| entry == node)
}

/// Capture the authored state of every protected bone before a command runs.
///
/// An empty lock list returns an empty vector, which makes the post-command
/// comparison a no-op for unprotected documents.
#[must_use]
pub fn snapshot_locked_bones(document: &AnimDocument) -> Vec<LockedBoneState> {
    document
        .locked_bones
        .iter()
        .map(|node| locked_bone_state(document, node))
        .collect()
}

/// Reject the staged command when it changed any protected bone.
///
/// The error names the first changed bone in lock-list order and is
/// `invalid_argument`, so callers see the same wire code as other refused
/// authoring edits. The caller discards the staged clone, which keeps the
/// document, revision and both history stacks untouched.
pub fn ensure_locked_bones_unchanged(
    document: &AnimDocument,
    before: &[LockedBoneState],
) -> Result<(), CommandError> {
    for captured in before {
        if locked_bone_state(document, &captured.node) != *captured {
            return Err(CommandError::invalid_argument(format!(
                "bone {:?} is locked; unlock it with set_locked_bones before editing",
                captured.node.as_str()
            )));
        }
    }
    Ok(())
}

/// Replace the whole lock list.
///
/// Every id must name an existing node and may appear only once. An empty list
/// unlocks every bone. Supplied order is kept, so `set_locked_bones` output
/// round-trips exactly.
pub(crate) fn set_locked_bones(
    document: &mut AnimDocument,
    nodes: Vec<NodeId>,
) -> Result<(), CommandError> {
    let mut seen = Vec::with_capacity(nodes.len());
    for node in &nodes {
        check_node_exists(document, node)?;
        if seen.contains(&node) {
            return Err(CommandError::invalid_argument(format!(
                "set_locked_bones repeats bone {:?}",
                node.as_str()
            )));
        }
        seen.push(node);
    }
    document.locked_bones = nodes;
    Ok(())
}

fn locked_bone_state(document: &AnimDocument, node: &NodeId) -> LockedBoneState {
    let record = document
        .skeleton
        .nodes
        .iter()
        .find(|entry| &entry.id == node)
        .cloned();
    let mut tracks = BTreeMap::new();
    for clip in &document.clips {
        if let Some(track) = clip
            .transform_tracks
            .iter()
            .find(|track| &track.node == node)
        {
            tracks.insert(clip.id.clone(), track.clone());
        }
    }
    let mut poses = BTreeMap::new();
    for pose in &document.poses {
        if let Some(entry) = pose.nodes.iter().find(|entry| &entry.node == node) {
            poses.insert(pose.id.clone(), entry.transform);
        }
    }
    LockedBoneState {
        node: node.clone(),
        record,
        tracks,
        poses,
    }
}
