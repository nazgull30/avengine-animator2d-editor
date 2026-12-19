//! Atomic joint, limb and bound-part authoring.
//!
//! Five commands share one contract: identifiers are supplied by the caller and
//! never renumbered, every write is one staged clone, one revision and one undo
//! step, and a refusal leaves the document, the revision and both history
//! stacks untouched (the store discards the staged clone).
//!
//! - `add_node` places one joint under an existing parent with explicit `local`,
//!   `rest`, `length` and inheritance flags. A locked parent refuses the
//!   addition, because the lock protects the chain below the bone as well as the
//!   record.
//! - `set_node_pose` rewrites one joint's `local`, `rest` and `length` without
//!   touching any other document byte; an explicit `null` clears the authored
//!   length. With `keep_world` the direct children are re-solved so their
//!   sampled worlds, and therefore their chains, do not move: at the base pose,
//!   at the bind pose and at every reference time of every clip. A clip is a
//!   reference frame through the tracks its mask allows, including a clip whose
//!   mask excludes the edited joint but animates a neighbour. A clip that keys
//!   every edited channel leaves the child byte-identical; an unkeyed changed
//!   channel gains compensation keys. A frame that would need a key on a
//!   mask-excluded joint is refused instead of drifting silently.
//! - `mirror_nodes` mirrors the base-pose `local` of every selected joint exactly
//!   like the editor's `RigSetup.mirrorRig`, with an explicit `rest` policy.
//! - `set_attachment_pivot` rewrites only one attachment's pivot, so the drawn
//!   artwork moves and no node, region, size or asset byte changes.
//! - `set_slot_default_attachment` selects the drawn part of one slot without
//!   rewriting the slot, skin or attachment records.

use avengine_animator_runtime::{
    clip_mask_allows_node, compose_world, reparent_local, rest_skeleton, sample_skeleton,
};
use avengine_animator_schema::{
    AnimDocument, AttachmentId, AttachmentKind, Node, NodeId, Pivot, SkinId, SlotId, Transform2d,
};

use crate::{CommandError, MirrorAxis, MirrorRest, check_node_exists};

/// Create one joint under an existing parent.
pub(crate) fn add_node(
    document: &mut AnimDocument,
    id: NodeId,
    name: String,
    parent: Option<NodeId>,
    local: Transform2d,
    rest: Option<Transform2d>,
    length: Option<f64>,
    inherit_rotation: bool,
    inherit_scale: bool,
) -> Result<(), CommandError> {
    if !id.is_valid() {
        return Err(CommandError::invalid_argument(format!(
            "{} is not a valid node id",
            id.as_str()
        )));
    }
    if document.skeleton.nodes.iter().any(|node| node.id == id) {
        return Err(CommandError::invalid_argument(format!(
            "node {} already exists",
            id.as_str()
        )));
    }
    if let Some(parent) = &parent {
        check_node_exists(document, parent)?;
        if crate::is_locked_bone(document, parent) {
            return Err(CommandError::invalid_argument(format!(
                "bone {} is locked; unlock it with set_locked_bones before adding a child under it",
                parent.as_str()
            )));
        }
    }
    check_transform("local", local)?;
    let rest = rest.unwrap_or(local);
    check_transform("rest", rest)?;
    check_length(length.map(Some))?;
    document.skeleton.nodes.push(Node {
        id,
        name,
        parent,
        rest,
        local,
        inherit_rotation,
        inherit_scale,
        length,
    });
    Ok(())
}

/// Rewrite one joint's authored `local`, `rest` and `length`.
pub(crate) fn set_node_pose(
    document: &mut AnimDocument,
    node_id: &NodeId,
    local: Option<Transform2d>,
    rest: Option<Transform2d>,
    length: Option<Option<f64>>,
    keep_world: bool,
) -> Result<(), CommandError> {
    let index = document
        .skeleton
        .nodes
        .iter()
        .position(|node| &node.id == node_id)
        .ok_or_else(|| CommandError::unknown_id("node", node_id.as_str()))?;
    if let Some(local) = local {
        check_transform("local", local)?;
    }
    if let Some(rest) = rest {
        check_transform("rest", rest)?;
    }
    check_length(length)?;
    let before = document.skeleton.nodes[index].clone();
    let local_changed = local.is_some_and(|local| local != before.local);
    let rest_changed = rest.is_some_and(|rest| rest != before.rest);
    if !keep_world || !(local_changed || rest_changed) {
        apply_pose(document, index, local, rest, length);
        return Ok(());
    }

    // Every frame is sampled from the unedited document, because the staged
    // clone is mutated before the children are re-solved.
    let base_before = sample_skeleton(document, None, 0.0).map_err(sample_error)?;
    let rest_before = rest_skeleton(document);
    let parent_index = document.skeleton.nodes[index].parent.as_ref().map(|id| {
        document
            .skeleton
            .nodes
            .iter()
            .position(|node| &node.id == id)
            .expect("a parent id always resolves")
    });
    let parent_before = parent_index.map(|parent| document.skeleton.nodes[parent].clone());
    let children: Vec<Node> = document
        .skeleton
        .nodes
        .iter()
        .filter(|node| node.parent.as_ref() == Some(node_id))
        .cloned()
        .collect();

    // A clip that animates the edited joint can still expose a direct child's
    // authored fallback channel, so every clip is a reference frame. At a frame
    // where the child's sampled local already reproduces its world nothing is
    // written, which keeps a fully keyed track byte-identical.
    let clip_frames = if local_changed {
        let related = crate::reparent_reference_nodes(document, index, parent_index);
        let references = crate::clip_reference_times(document, &related);
        let mut frames = Vec::with_capacity(references.len());
        for (clip, times) in references {
            let clip_id = document.clips[clip].id.clone();
            let mut sampled = Vec::with_capacity(times.len());
            for time_s in times {
                sampled.push((
                    time_s,
                    sample_skeleton(document, Some(&clip_id), time_s).map_err(sample_error)?,
                ));
            }
            frames.push((clip, sampled));
        }
        frames
    } else {
        Vec::new()
    };

    apply_pose(document, index, local, rest, length);
    let node = document.skeleton.nodes[index].clone();

    if local_changed {
        let parent_world = parent_before.as_ref().and_then(|parent| {
            base_before
                .iter()
                .find(|sample| sample.id == parent.id)
                .map(|sample| sample.world)
        });
        let node_world = compose_world(parent_world, &node, node.local);
        for child in &children {
            let world_before = world_of(&base_before, &child.id)?;
            let solved = solve_child(child, world_before, node_world, "base pose")?;
            let index = child_index(document, &child.id);
            document.skeleton.nodes[index].local = solved;
        }
    }

    if rest_changed {
        let parent_rest = parent_before.as_ref().and_then(|parent| {
            rest_before
                .iter()
                .find(|sample| sample.id == parent.id)
                .map(|sample| sample.world)
        });
        let node_rest = compose_world(parent_rest, &node, node.rest);
        for child in &children {
            let world_before = world_of(&rest_before, &child.id)?;
            let solved = solve_child(child, world_before, node_rest, "bind pose")?;
            let index = child_index(document, &child.id);
            document.skeleton.nodes[index].rest = solved;
        }
    }

    // The child's authored fallback channels are now the compensated ones, so
    // the frame comparison reads the staged nodes rather than the old clones.
    let children_after: Vec<Node> = children
        .iter()
        .map(|child| document.skeleton.nodes[child_index(document, &child.id)].clone())
        .collect();

    for (clip_index, frames) in clip_frames {
        for (time_s, samples) in frames {
            // The sampled local is authoritative at a clip frame; the edited
            // channels fall back to the new authored local only when the clip
            // does not key them.
            let parent_world = parent_before
                .as_ref()
                .and_then(|parent| samples.iter().find(|sample| sample.id == parent.id))
                .map(|sample| sample.world);
            let sampled_node_local = samples
                .iter()
                .find(|sample| sample.id == *node_id)
                .map(|sample| sample.local)
                .ok_or_else(|| CommandError::unknown_id("node", node_id.as_str()))?;
            let node_local =
                overlay_edited_channels(document, clip_index, node_id, sampled_node_local, &node);
            let node_world = compose_world(parent_world, &node, node_local);
            for child in &children_after {
                let world_before = world_of(&samples, &child.id)?;
                let sampled_local = samples
                    .iter()
                    .find(|sample| sample.id == child.id)
                    .map(|sample| sample.local)
                    .ok_or_else(|| CommandError::unknown_id("node", child.id.as_str()))?;
                // A clip that keys every changed channel of the edited joint
                // and of this child leaves the child where it already is, so
                // its track stays byte-identical instead of gaining a key.
                let effective_child =
                    overlay_edited_channels(document, clip_index, &child.id, sampled_local, child);
                if affine_close(
                    compose_world(Some(node_world), child, effective_child),
                    world_before,
                ) {
                    continue;
                }
                let solved = solve_child(
                    child,
                    world_before,
                    node_world,
                    &format!("clip at {time_s}s"),
                )?;
                // A key written to a joint the clip mask excludes would be
                // ignored by the sampler. Refuse instead of leaving an inert
                // compensation and a silent drift.
                if !clip_mask_allows_node(document, &document.clips[clip_index], &child.id) {
                    return Err(CommandError::invalid_argument(format!(
                        "keeping the world of {:?} needs a key at {time_s}s in clip {:?}, \
                         but the clip mask excludes the joint",
                        child.id.as_str(),
                        document.clips[clip_index].id.as_str()
                    )));
                }
                write_clip_local(document, clip_index, &child.id, time_s, solved);
            }
        }
    }
    Ok(())
}

/// Move one joint under a new parent without compensating its world.
pub(crate) fn set_node_parent(
    document: &mut AnimDocument,
    node_id: &NodeId,
    parent: Option<NodeId>,
) -> Result<(), CommandError> {
    let index = document
        .skeleton
        .nodes
        .iter()
        .position(|node| &node.id == node_id)
        .ok_or_else(|| CommandError::unknown_id("node", node_id.as_str()))?;
    if parent.as_ref() == Some(node_id) {
        return Err(CommandError::invalid_argument(format!(
            "node {node_id:?} cannot parent itself"
        )));
    }
    let parent_index = match &parent {
        Some(parent_id) => Some(
            document
                .skeleton
                .nodes
                .iter()
                .position(|node| &node.id == parent_id)
                .ok_or_else(|| CommandError::unknown_id("node", parent_id.as_str()))?,
        ),
        None => None,
    };
    if let Some(parent_index) = parent_index {
        let mut cursor = Some(parent_index);
        while let Some(cursor_index) = cursor {
            if cursor_index == index {
                return Err(CommandError::invalid_argument(format!(
                    "moving {node_id:?} under {parent:?} would create a hierarchy cycle"
                )));
            }
            cursor = document.skeleton.nodes[cursor_index]
                .parent
                .as_ref()
                .and_then(|id| {
                    document
                        .skeleton
                        .nodes
                        .iter()
                        .position(|node| &node.id == id)
                });
        }
    }
    document.skeleton.nodes[index].parent = parent;
    Ok(())
}

/// Mirror the base-pose `local` of the selected joints.
pub(crate) fn mirror_nodes(
    document: &mut AnimDocument,
    axis: MirrorAxis,
    nodes: &[NodeId],
    rest: MirrorRest,
) -> Result<(), CommandError> {
    for id in nodes {
        check_node_exists(document, id)?;
    }
    let base = sample_skeleton(document, None, 0.0).map_err(sample_error)?;
    let collapsed: Vec<NodeId> = base
        .iter()
        .filter(|sample| sample.world.m11 == 0.0 && sample.world.m21 == 0.0)
        .map(|sample| sample.id.clone())
        .collect();
    for node in &mut document.skeleton.nodes {
        if !nodes.is_empty() && !nodes.contains(&node.id) {
            continue;
        }
        let Some(local) = mirror_local(node, axis, &collapsed) else {
            continue;
        };
        node.local = local;
        if rest == MirrorRest::Local {
            node.rest = local;
        }
    }
    Ok(())
}

/// Rewrite one attachment's pivot and nothing else.
pub(crate) fn set_attachment_pivot(
    document: &mut AnimDocument,
    slot: &SlotId,
    attachment: &AttachmentId,
    pivot: Pivot,
) -> Result<(), CommandError> {
    if !document.slots.iter().any(|entry| &entry.id == slot) {
        return Err(CommandError::unknown_id("slot", slot.as_str()));
    }
    let Some(existing) = crate::find_slot_attachment(document, slot, attachment) else {
        return Err(CommandError::unknown_id("attachment", attachment.as_str()));
    };
    let asset = match &existing.kind {
        AttachmentKind::Image { asset, .. } | AttachmentKind::Mesh { asset, .. } => {
            Some(asset.clone())
        }
        AttachmentKind::LinkedMesh { .. }
        | AttachmentKind::Rect { .. }
        | AttachmentKind::Circle { .. }
        | AttachmentKind::Polygon { .. } => None,
    };
    if !pivot.is_finite() {
        return Err(CommandError::invalid_argument(format!(
            "attachment {} pivot must be finite",
            attachment.as_str()
        )));
    }
    if crate::is_locked_attachment(document, attachment) {
        return Err(CommandError::invalid_argument(format!(
            "attachment {} is locked; unlock it with set_locked_attachments before editing its pivot",
            attachment.as_str()
        )));
    }
    if let Some(asset) = &asset {
        if crate::is_locked_asset(document, asset) {
            return Err(CommandError::invalid_argument(format!(
                "asset {} is locked; unlock it with set_locked_assets before editing the pivot of {}",
                asset.as_str(),
                attachment.as_str()
            )));
        }
    }
    for skin in &mut document.skins {
        for slot_skin in &mut skin.slots {
            if &slot_skin.slot != slot {
                continue;
            }
            if let Some(entry) = slot_skin
                .attachments
                .iter_mut()
                .find(|entry| &entry.id == attachment)
            {
                entry.pivot = pivot;
                return Ok(());
            }
        }
    }
    Err(CommandError::unknown_id("attachment", attachment.as_str()))
}

/// Select the drawn part of one slot inside one skin.
pub(crate) fn set_slot_default_attachment(
    document: &mut AnimDocument,
    slot: &SlotId,
    attachment: &AttachmentId,
    skin: Option<&SkinId>,
) -> Result<(), CommandError> {
    if !document.slots.iter().any(|entry| &entry.id == slot) {
        return Err(CommandError::unknown_id("slot", slot.as_str()));
    }
    let skin = skin
        .cloned()
        .unwrap_or_else(|| document.default_skin.clone());
    let Some(skin_record) = document.skins.iter().find(|entry| entry.id == skin) else {
        return Err(CommandError::unknown_id("skin", skin.as_str()));
    };
    let carries = skin_record
        .slots
        .iter()
        .filter(|entry| &entry.slot == slot)
        .flat_map(|entry| entry.attachments.iter())
        .any(|entry| &entry.id == attachment);
    if !carries {
        return Err(CommandError::invalid_argument(format!(
            "skin {} does not place attachment {} in slot {}",
            skin.as_str(),
            attachment.as_str(),
            slot.as_str()
        )));
    }
    let slot_entry = document
        .slots
        .iter_mut()
        .find(|entry| &entry.id == slot)
        .expect("slot existence was checked above");
    slot_entry.default_attachment = Some(attachment.clone());
    Ok(())
}

fn apply_pose(
    document: &mut AnimDocument,
    index: usize,
    local: Option<Transform2d>,
    rest: Option<Transform2d>,
    length: Option<Option<f64>>,
) {
    let node = &mut document.skeleton.nodes[index];
    if let Some(local) = local {
        node.local = local;
    }
    if let Some(rest) = rest {
        node.rest = rest;
    }
    match length {
        Some(Some(length)) => node.length = Some(length),
        Some(None) => node.length = None,
        None => {}
    }
}

fn check_transform(field: &str, transform: Transform2d) -> Result<(), CommandError> {
    if transform.is_finite() {
        Ok(())
    } else {
        Err(CommandError::invalid_argument(format!(
            "node {field} must be finite"
        )))
    }
}

fn check_length(length: Option<Option<f64>>) -> Result<(), CommandError> {
    match length {
        Some(Some(length)) if !length.is_finite() || !(length > 0.0) => Err(
            CommandError::invalid_argument("node length must be finite and positive"),
        ),
        _ => Ok(()),
    }
}

fn sample_error(error: avengine_animator_runtime::SampleError) -> CommandError {
    match &error {
        avengine_animator_runtime::SampleError::UnknownClip { clip } => {
            CommandError::unknown_id("clip", clip.as_str())
        }
        _ => CommandError::invalid_argument(error.to_string()),
    }
}

fn world_of(
    samples: &[avengine_animator_runtime::NodeSample],
    node: &NodeId,
) -> Result<avengine_animator_runtime::Affine2, CommandError> {
    samples
        .iter()
        .find(|sample| &sample.id == node)
        .map(|sample| sample.world)
        .ok_or_else(|| CommandError::unknown_id("node", node.as_str()))
}

fn child_index(document: &AnimDocument, node: &NodeId) -> usize {
    document
        .skeleton
        .nodes
        .iter()
        .position(|entry| &entry.id == node)
        .expect("a child id always resolves")
}

fn solve_child(
    child: &Node,
    world: avengine_animator_runtime::Affine2,
    parent_world: avengine_animator_runtime::Affine2,
    frame: &str,
) -> Result<Transform2d, CommandError> {
    let solved = reparent_local(world, Some(parent_world), child).ok_or_else(|| {
        CommandError::invalid_argument(format!(
            "keeping the world of {:?} under a moved parent needs an unrepresentable local at \
             the {frame}: the new parent frame is singular or the required local would contain \
             shear",
            child.id.as_str()
        ))
    })?;
    let composed = compose_world(Some(parent_world), child, solved);
    if !affine_close(composed, world) {
        return Err(CommandError::invalid_argument(format!(
            "keeping the world of {:?} cannot reproduce it at the {frame} within tolerance",
            child.id.as_str()
        )));
    }
    Ok(solved)
}

fn affine_close(
    actual: avengine_animator_runtime::Affine2,
    expected: avengine_animator_runtime::Affine2,
) -> bool {
    let tolerance = avengine_animator_runtime::AFFINE_TRS_TOLERANCE;
    let close = |a: f64, b: f64| (a - b).abs() <= tolerance * (1.0 + a.abs().max(b.abs()));
    close(actual.m11, expected.m11)
        && close(actual.m12, expected.m12)
        && close(actual.m21, expected.m21)
        && close(actual.m22, expected.m22)
        && close(actual.tx, expected.tx)
        && close(actual.ty, expected.ty)
}

/// Overlay the edited `local` channels the clip does not animate onto the
/// clip's sampled local, so an unkeyed channel still uses the new value.
fn overlay_edited_channels(
    document: &AnimDocument,
    clip_index: usize,
    node_id: &NodeId,
    sampled: Transform2d,
    edited: &Node,
) -> Transform2d {
    if !clip_mask_allows_node(document, &document.clips[clip_index], node_id) {
        return edited.local;
    }
    let Some(track) = document.clips[clip_index]
        .transform_tracks
        .iter()
        .find(|track| &track.node == node_id)
    else {
        return edited.local;
    };
    let mut local = sampled;
    if track.translation.is_empty() {
        local.translation = edited.local.translation;
    }
    if track.rotation.is_empty() {
        local.rotation_rad = edited.local.rotation_rad;
    }
    if track.scale.is_empty() {
        local.scale = edited.local.scale;
    }
    local
}

fn write_clip_local(
    document: &mut AnimDocument,
    clip_index: usize,
    node: &NodeId,
    time_s: f64,
    transform: Transform2d,
) {
    let track = crate::find_or_create_track(&mut document.clips[clip_index], node);
    let interpolation = track
        .translation
        .iter()
        .find(|key| key.time_s == time_s)
        .map(|key| key.interpolation)
        .unwrap_or_default();
    crate::upsert_vec2_key(
        &mut track.translation,
        avengine_animator_schema::Vec2Key {
            time_s,
            value: transform.translation,
            interpolation,
        },
    );
    let interpolation = track
        .rotation
        .iter()
        .find(|key| key.time_s == time_s)
        .map(|key| key.interpolation)
        .unwrap_or_default();
    crate::upsert_scalar_key(
        &mut track.rotation,
        avengine_animator_schema::ScalarKey {
            time_s,
            value: transform.rotation_rad,
            interpolation,
        },
    );
    let interpolation = track
        .scale
        .iter()
        .find(|key| key.time_s == time_s)
        .map(|key| key.interpolation)
        .unwrap_or_default();
    crate::upsert_vec2_key(
        &mut track.scale,
        avengine_animator_schema::Vec2Key {
            time_s,
            value: transform.scale,
            interpolation,
        },
    );
}

/// Mirror one joint's local exactly like the editor's `RigSetup.mirrorRig`.
///
/// A root joint is a reference frame of its own, so it takes the axis
/// reflection directly. A node that inherits both rotation and scale is a plain
/// product of its parent and never mirrored: reflecting the parent already
/// reflects it. A node that drops inheritance gets the local Y reflection
/// (rotation only), the handedness flip on scale Y (scale only) or the full
/// reflection. A parent whose sampled world has no X basis collapses to a
/// scale/translation frame, so its children are mirrored as if they were root
/// joints.
fn mirror_local(node: &Node, axis: MirrorAxis, collapsed: &[NodeId]) -> Option<Transform2d> {
    let mut x = if axis == MirrorAxis::X { -1.0 } else { 1.0 };
    let mut y = -x;
    if let Some(parent) = node.parent.as_ref() {
        if node.inherit_rotation && node.inherit_scale {
            return None;
        }
        if !collapsed.contains(parent) {
            if node.inherit_rotation {
                x = 1.0;
                y = -1.0;
            } else if node.inherit_scale {
                y = -y;
            }
        }
    }
    if x == 1.0 && y == 1.0 {
        return None;
    }
    let local = node.local;
    let sign = x * y;
    Some(Transform2d {
        translation: avengine_animator_schema::Vec2::new(
            x * local.translation.x,
            y * local.translation.y,
        ),
        rotation_rad: sign * local.rotation_rad,
        scale: avengine_animator_schema::Vec2::new(x * local.scale.x, y * local.scale.y),
        shear: avengine_animator_schema::Vec2::new(sign * local.shear.x, sign * local.shear.y),
    })
}
