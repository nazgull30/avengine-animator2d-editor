//! Authoring locks that protect skeleton bones and their animation tracks from
//! document commands.
//!
//! A document lists the bones it protects in [`AnimDocument::locked_bones`] and
//! the individual clip tracks it protects in [`AnimDocument::locked_tracks`].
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
//!
//! A track lock protects only one [`NodeTransformTrack`] pair of clip and node,
//! including the absence of that track, so editing another node in the same clip
//! or the same node in another clip stays possible. [`Command::SetLockedTracks`]
//! (crate::Command::SetLockedTracks) is its explicit unlock path, exactly like
//! the bone lock command.

use std::collections::BTreeMap;

use avengine_animator_schema::{
    AnimDocument, AssetId, Attachment, AttachmentId, ClipId, LockedTrack, Node, NodeId,
    NodeTransformTrack, PoseId, SlotId, Transform2d,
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

/// Authored state of one protected transform track.
///
/// `track` is `None` when the clip has no track for the node, so creating that
/// track differs from the captured state and is rejected like a modification.
#[derive(Clone, Debug, PartialEq)]
pub struct LockedTrackState {
    clip: ClipId,
    node: NodeId,
    track: Option<NodeTransformTrack>,
}

/// Whether `(clip, node)` is currently protected by the document's track list.
#[must_use]
pub fn is_locked_track(document: &AnimDocument, clip: &ClipId, node: &NodeId) -> bool {
    document
        .locked_tracks
        .iter()
        .any(|entry| &entry.clip == clip && &entry.node == node)
}

/// Capture the authored state of every protected track before a command runs.
#[must_use]
pub fn snapshot_locked_tracks(document: &AnimDocument) -> Vec<LockedTrackState> {
    document
        .locked_tracks
        .iter()
        .map(|entry| locked_track_state(document, entry))
        .collect()
}

/// Reject the staged command when it changed any protected track.
///
/// The error names the first changed clip and node in lock-list order and is
/// `invalid_argument`, matching the bone-lock refusal.
pub fn ensure_locked_tracks_unchanged(
    document: &AnimDocument,
    before: &[LockedTrackState],
) -> Result<(), CommandError> {
    for captured in before {
        if locked_track_state(
            document,
            &LockedTrack {
                clip: captured.clip.clone(),
                node: captured.node.clone(),
            },
        ) != *captured
        {
            return Err(CommandError::invalid_argument(format!(
                "track {:?} of clip {:?} is locked; unlock it with set_locked_tracks before editing",
                captured.node.as_str(),
                captured.clip.as_str()
            )));
        }
    }
    Ok(())
}

/// Replace the whole track lock list.
///
/// Every entry must name an existing clip and node and may appear only once.
/// An empty list unlocks every track; supplied order is kept.
pub(crate) fn set_locked_tracks(
    document: &mut AnimDocument,
    tracks: Vec<LockedTrack>,
) -> Result<(), CommandError> {
    let mut seen = Vec::with_capacity(tracks.len());
    for track in &tracks {
        if !document.clips.iter().any(|clip| clip.id == track.clip) {
            return Err(CommandError::unknown_id("clip", track.clip.as_str()));
        }
        check_node_exists(document, &track.node)?;
        if seen.contains(&track) {
            return Err(CommandError::invalid_argument(format!(
                "set_locked_tracks repeats node {:?} in clip {:?}",
                track.node.as_str(),
                track.clip.as_str()
            )));
        }
        seen.push(track);
    }
    document.locked_tracks = tracks;
    Ok(())
}

fn locked_track_state(document: &AnimDocument, track: &LockedTrack) -> LockedTrackState {
    let found = document
        .clips
        .iter()
        .find(|clip| clip.id == track.clip)
        .and_then(|clip| {
            clip.transform_tracks
                .iter()
                .find(|entry| entry.node == track.node)
        })
        .cloned();
    LockedTrackState {
        clip: track.clip.clone(),
        node: track.node.clone(),
        track: found,
    }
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

/// Authored state of one protected attachment.
///
/// The whole record is compared and the owning slot is part of it, so a region,
/// pivot, size, asset, name, mesh vertex, UV, triangle or influence change is
/// rejected exactly like a removed attachment. An attachment that no skin
/// carries is captured as `None`, so deleting it or moving it to another slot
/// differs from the captured state.
#[derive(Clone, Debug, PartialEq)]
pub struct LockedAttachmentState {
    attachment: AttachmentId,
    state: Option<(SlotId, Attachment)>,
}

/// Whether `attachment` is currently protected by the document's lock list.
#[must_use]
pub fn is_locked_attachment(document: &AnimDocument, attachment: &AttachmentId) -> bool {
    document
        .locked_attachments
        .iter()
        .any(|entry| entry == attachment)
}

/// Capture the authored state of every protected attachment before a command
/// runs.
///
/// An empty lock list returns an empty vector, which makes the post-command
/// comparison a no-op for documents without attachment locks.
#[must_use]
pub fn snapshot_locked_attachments(document: &AnimDocument) -> Vec<LockedAttachmentState> {
    document
        .locked_attachments
        .iter()
        .map(|attachment| locked_attachment_state(document, attachment))
        .collect()
}

/// Reject the staged command when it changed any protected attachment.
///
/// The error names the first changed attachment in lock-list order and is
/// `invalid_argument`, so callers see the same wire code as other refused
/// authoring edits. The caller discards the staged clone, which keeps the
/// document, revision and both history stacks untouched.
pub fn ensure_locked_attachments_unchanged(
    document: &AnimDocument,
    before: &[LockedAttachmentState],
) -> Result<(), CommandError> {
    for captured in before {
        if locked_attachment_state(document, &captured.attachment) != *captured {
            return Err(CommandError::invalid_argument(format!(
                "attachment {:?} is locked; unlock it with set_locked_attachments before editing",
                captured.attachment.as_str()
            )));
        }
    }
    Ok(())
}

/// Replace the whole attachment lock list.
///
/// Every id must name an existing attachment and may appear only once. An empty
/// list unlocks every attachment. Supplied order is kept, so
/// `set_locked_attachments` output round-trips exactly.
pub(crate) fn set_locked_attachments(
    document: &mut AnimDocument,
    attachments: Vec<AttachmentId>,
) -> Result<(), CommandError> {
    let mut seen = Vec::with_capacity(attachments.len());
    for attachment in &attachments {
        if locked_attachment_state(document, attachment).state.is_none() {
            return Err(CommandError::unknown_id("attachment", attachment.as_str()));
        }
        if seen.contains(&attachment) {
            return Err(CommandError::invalid_argument(format!(
                "set_locked_attachments repeats attachment {:?}",
                attachment.as_str()
            )));
        }
        seen.push(attachment);
    }
    document.locked_attachments = attachments;
    Ok(())
}

fn locked_attachment_state(
    document: &AnimDocument,
    attachment: &AttachmentId,
) -> LockedAttachmentState {
    let found = document
        .skins
        .iter()
        .flat_map(|skin| skin.slots.iter())
        .find_map(|slot_skin| {
            slot_skin
                .attachments
                .iter()
                .find(|entry| &entry.id == attachment)
                .map(|entry| (slot_skin.slot.clone(), entry.clone()))
        });
    LockedAttachmentState {
        attachment: attachment.clone(),
        state: found,
    }
}

/// Authored texture-side state of one protected asset.
///
/// The declared `textures` path and every attachment that samples the asset are
/// captured together, including their owning slot, so a sheet with no
/// attachment, a sheet whose regions a command would rewrite and a sheet an
/// import would regrant all compare as one state. A `None` path or an empty
/// attachment map is a real captured value: adding the path or the first
/// attachment differs from it.
#[derive(Clone, Debug, PartialEq)]
pub struct LockedAssetState {
    asset: AssetId,
    path: Option<String>,
    attachments: BTreeMap<AttachmentId, (SlotId, Attachment)>,
}

/// Whether `asset` is currently protected by the document's lock list.
#[must_use]
pub fn is_locked_asset(document: &AnimDocument, asset: &AssetId) -> bool {
    document.locked_assets.iter().any(|entry| entry == asset)
}

/// Capture the authored state of every protected asset before a command runs.
///
/// An empty lock list returns an empty vector, which makes the post-command
/// comparison a no-op for documents without asset locks.
#[must_use]
pub fn snapshot_locked_assets(document: &AnimDocument) -> Vec<LockedAssetState> {
    document
        .locked_assets
        .iter()
        .map(|asset| locked_asset_state(document, asset))
        .collect()
}

/// Reject the staged command when it changed any protected asset.
///
/// The error names the first changed asset in lock-list order and is
/// `invalid_argument`, so callers see the same wire code as other refused
/// authoring edits. The caller discards the staged clone, which keeps the
/// document, revision and both history stacks untouched.
pub fn ensure_locked_assets_unchanged(
    document: &AnimDocument,
    before: &[LockedAssetState],
) -> Result<(), CommandError> {
    for captured in before {
        if locked_asset_state(document, &captured.asset) != *captured {
            return Err(CommandError::invalid_argument(format!(
                "asset {:?} is locked; unlock it with set_locked_assets before editing",
                captured.asset.as_str()
            )));
        }
    }
    Ok(())
}

/// Replace the whole asset lock list.
///
/// Every id must name a declared texture or an asset sampled by an attachment,
/// and may appear only once. An empty list unlocks every asset. Supplied order is
/// kept, so `set_locked_assets` output round-trips exactly.
pub(crate) fn set_locked_assets(
    document: &mut AnimDocument,
    assets: Vec<AssetId>,
) -> Result<(), CommandError> {
    let mut seen = Vec::with_capacity(assets.len());
    for asset in &assets {
        let state = locked_asset_state(document, asset);
        if state.path.is_none() && state.attachments.is_empty() {
            return Err(CommandError::unknown_id("asset", asset.as_str()));
        }
        if seen.contains(&asset) {
            return Err(CommandError::invalid_argument(format!(
                "set_locked_assets repeats asset {:?}",
                asset.as_str()
            )));
        }
        seen.push(asset);
    }
    document.locked_assets = assets;
    Ok(())
}

fn locked_asset_state(document: &AnimDocument, asset: &AssetId) -> LockedAssetState {
    let mut attachments = BTreeMap::new();
    for skin in &document.skins {
        for slot_skin in &skin.slots {
            for attachment in &slot_skin.attachments {
                let sampled = match &attachment.kind {
                    avengine_animator_schema::AttachmentKind::Image { asset, .. }
                    | avengine_animator_schema::AttachmentKind::Mesh { asset, .. }
                    | avengine_animator_schema::AttachmentKind::LinkedMesh { asset, .. } => {
                        Some(asset)
                    }
                    avengine_animator_schema::AttachmentKind::Rect { .. }
                    | avengine_animator_schema::AttachmentKind::Circle { .. }
                    | avengine_animator_schema::AttachmentKind::Polygon { .. } => None,
                };
                if sampled == Some(asset) {
                    attachments.insert(
                        attachment.id.clone(),
                        (slot_skin.slot.clone(), attachment.clone()),
                    );
                }
            }
        }
    }
    LockedAssetState {
        asset: asset.clone(),
        path: document.textures.get(asset).cloned(),
        attachments,
    }
}
