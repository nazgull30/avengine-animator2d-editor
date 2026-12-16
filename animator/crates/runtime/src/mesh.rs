//! Rest-pose binding for weighted mesh attachments.
//!
//! `Node::rest` defines the bind pose `W_rest(b)`; `Node::local`, named poses
//! and clips define the sampled pose `W_pose(b)`. The runtime sampler uses the
//! latter only. A weighted mesh vertex is resolved against the bind pose:
//!
//! ```text
//! A_rest = W_rest(slot.bone) * T(pivot.offset) * R(pivot.rotation_rad)
//! p_rest = A_rest * v
//! p_skinned = sum_b weight(b, v) * (W_pose(b) * inverse(W_rest(b))) * p_rest
//! ```
//!
//! Non-finite or singular `W_rest(b)` matrices are skipped so an invalid bind
//! never produces non-finite vertex positions. If no influence contributes a
//! finite point, the vertex stays at its rest document point. Unweighted meshes
//! keep the existing rigid `attachment_world * v` behavior.

use std::collections::{HashMap, HashSet};
use std::fmt;

use avengine_animator_schema::{
    AnimDocument, AssetId, AttachmentId, AttachmentKind, LayerId, NodeId, SlotId, Vec2,
};

use crate::{Affine2, Sample};

/// Failure to resolve one mesh slot for binding.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum MeshBindingError {
    /// The sample has no slot with the requested id.
    UnknownSlot { slot: SlotId },
    /// The slot resolved no attachment, so it has no mesh or pivot.
    MissingAttachment { slot: SlotId },
    /// The resolved attachment is not a mesh.
    NotMesh { slot: SlotId },
    /// The slot's bone is absent from the document skeleton.
    MissingBone { node: NodeId },
}

impl fmt::Display for MeshBindingError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnknownSlot { slot } => write!(f, "unknown mesh slot {slot:?}"),
            Self::MissingAttachment { slot } => {
                write!(f, "slot {slot:?} has no resolved attachment")
            }
            Self::NotMesh { slot } => write!(f, "slot {slot:?} is not a mesh attachment"),
            Self::MissingBone { node } => {
                write!(f, "mesh bind references missing skeleton node {node:?}")
            }
        }
    }
}

impl std::error::Error for MeshBindingError {}

/// Compute the bind-pose world matrix of one skeleton node from `Node::rest`.
fn node_rest_world(document: &AnimDocument, node_id: &str) -> Option<Affine2> {
    let nodes = &document.skeleton.nodes;
    let mut chain = Vec::new();
    let mut seen = HashSet::new();
    let mut current = node_id;
    loop {
        let node = nodes.iter().find(|node| node.id.as_str() == current)?;
        if !seen.insert(node.id.as_str()) {
            return None;
        }
        chain.push(node);
        match &node.parent {
            Some(parent) => current = parent.as_str(),
            None => break,
        }
    }
    let mut world = Affine2::IDENTITY;
    for node in chain.into_iter().rev() {
        world = world.mul(Affine2::from_transform(node.rest));
    }
    Some(world)
}

fn rest_worlds(document: &AnimDocument) -> HashMap<&str, Affine2> {
    document
        .skeleton
        .nodes
        .iter()
        .filter_map(|node| {
            node_rest_world(document, node.id.as_str()).map(|world| (node.id.as_str(), world))
        })
        .collect()
}

/// Resolve a mesh slot's vertex positions in document space for one real
/// [`Sample`].
///
/// Weighted meshes use `Node::rest` for the bind pose and the sample's world
/// matrices for the current pose, so a sample whose locals equal the rest
/// transforms preserves every vertex. Unweighted meshes use the sampled rigid
/// attachment world matrix. Singular or non-finite binds and non-finite weights
/// are skipped; a vertex with no usable influence keeps its rest point.
///
/// Full animated rendering is intentionally outside this helper: callers get
/// document-space vertices and choose how to submit them.
pub fn skin_mesh_slot(
    document: &AnimDocument,
    sample: &Sample,
    slot_id: &SlotId,
) -> Result<Vec<Vec2>, MeshBindingError> {
    let slot = sample
        .slots
        .iter()
        .find(|slot| &slot.id == slot_id)
        .ok_or_else(|| MeshBindingError::UnknownSlot {
            slot: slot_id.clone(),
        })?;
    let kind = slot
        .kind
        .as_ref()
        .ok_or_else(|| MeshBindingError::MissingAttachment {
            slot: slot_id.clone(),
        })?;
    let AttachmentKind::Mesh {
        vertices,
        bone_influences,
        ..
    } = kind
    else {
        return Err(MeshBindingError::NotMesh {
            slot: slot_id.clone(),
        });
    };

    if bone_influences.is_empty() {
        let attachment_world =
            slot.attachment_world
                .ok_or_else(|| MeshBindingError::MissingAttachment {
                    slot: slot_id.clone(),
                })?;
        return Ok(vertices
            .iter()
            .map(|vertex| attachment_world.transform_point(*vertex))
            .collect());
    }

    let pivot = slot
        .pivot
        .ok_or_else(|| MeshBindingError::MissingAttachment {
            slot: slot_id.clone(),
        })?;
    let slot_rest = node_rest_world(document, slot.bone.as_str()).ok_or_else(|| {
        MeshBindingError::MissingBone {
            node: slot.bone.clone(),
        }
    })?;
    let attachment_rest = slot_rest.mul(Affine2::from_pivot(pivot));
    let rest_worlds = rest_worlds(document);
    let pose_worlds: HashMap<&str, Affine2> = sample
        .nodes
        .iter()
        .map(|node| (node.id.as_str(), node.world))
        .collect();

    let mut output = Vec::with_capacity(vertices.len());
    for (vertex_index, vertex) in vertices.iter().enumerate() {
        let rest_point = attachment_rest.transform_point(*vertex);
        let mut skinned = Vec2::ZERO;
        let mut contributed = false;
        for influence in bone_influences {
            let Some(&weight) = influence.weights.get(vertex_index) else {
                continue;
            };
            if !weight.is_finite() || weight <= 0.0 {
                continue;
            }
            let Some(&bone_rest) = rest_worlds.get(influence.bone.as_str()) else {
                continue;
            };
            let Some(inverse_rest) = bone_rest.try_inverse() else {
                continue;
            };
            let Some(&bone_pose) = pose_worlds.get(influence.bone.as_str()) else {
                continue;
            };
            let skin = bone_pose.mul(inverse_rest);
            let moved = skin.transform_point(rest_point);
            if !moved.is_finite() {
                continue;
            }
            skinned.x += weight * moved.x;
            skinned.y += weight * moved.y;
            contributed = true;
        }
        if contributed && skinned.is_finite() {
            output.push(skinned);
        } else {
            output.push(rest_point);
        }
    }
    Ok(output)
}

/// One sampled mesh ready for a renderer, with explicit coordinate spaces.
///
/// `positions` are document-space points in rig units, Y-up, already resolved
/// by [`skin_mesh_slot`]: rigid meshes carry the sampled attachment world and
/// weighted meshes carry the skinned result. A renderer must therefore place
/// this geometry under an identity document transform and never re-apply the
/// slot's `attachment_world` to it.
///
/// `uvs` are region-relative normalized texture coordinates in `0..=1` with the
/// region's top-left at `(0, 0)` and Y down, parallel to `positions`. They are
/// relative to `region` when it is `Some`, and to the whole asset otherwise, so
/// a renderer binds the source texture and samples it with the region frame,
/// without adding the region offset again.
#[derive(Clone, Debug, PartialEq)]
pub struct MeshDraw {
    /// Slot that resolved this mesh.
    pub slot: SlotId,
    /// Mesh attachment id in the active skin.
    pub attachment: AttachmentId,
    /// Layer owning the slot, used for back-to-front ordering.
    pub layer: LayerId,
    /// Slot draw order within its layer.
    pub draw_order: i32,
    /// Image asset holding the source texture.
    pub asset: AssetId,
    /// Source-pixel region `[x, y, width, height]`, or `None` for whole asset.
    pub region: Option<[u16; 4]>,
    /// Document-space vertices in rig units, Y-up, already skinned.
    pub positions: Vec<Vec2>,
    /// Region-relative `0..=1` texture coordinates, parallel to `positions`.
    pub uvs: Vec<Vec2>,
    /// Flattened counter-clockwise triangle index triples.
    pub indices: Vec<u32>,
}

/// Resolve every visible mesh drawable of one sample for rendering.
///
/// Drawables keep the sample's `(layer index, draw_order, slot index)` order, so
/// the result is already back-to-front. Non-mesh drawables are skipped. Position
/// resolution reuses [`skin_mesh_slot`] for both rigid and weighted meshes, while
/// `uvs`, `indices`, `asset` and `region` are carried through unchanged from the
/// validated attachment so no mesh data is dropped.
///
/// # Errors
///
/// Returns the underlying [`MeshBindingError`] when a visible mesh slot cannot be
/// resolved, which for a validated document only happens after an invalid edit.
pub fn mesh_drawables(
    document: &AnimDocument,
    sample: &Sample,
) -> Result<Vec<MeshDraw>, MeshBindingError> {
    let mut output = Vec::new();
    for drawable in &sample.drawables {
        let AttachmentKind::Mesh {
            asset,
            region,
            uvs,
            triangles,
            ..
        } = &drawable.kind
        else {
            continue;
        };
        let positions = skin_mesh_slot(document, sample, &drawable.slot)?;
        output.push(MeshDraw {
            slot: drawable.slot.clone(),
            attachment: drawable.attachment_id.clone(),
            layer: drawable.layer.clone(),
            draw_order: drawable.draw_order,
            asset: asset.clone(),
            region: *region,
            positions,
            uvs: uvs.clone(),
            indices: triangles
                .iter()
                .flat_map(|triangle| triangle.iter().map(|index| u32::from(*index)))
                .collect(),
        });
    }
    Ok(output)
}
