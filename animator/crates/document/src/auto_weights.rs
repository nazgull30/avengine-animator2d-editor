//! Deterministic automatic mesh weight assignment from selected rest-pose bone
//! geometry.
//!
//! Mesh vertices are attachment-local rest points. They are mapped into the
//! document's rest space through the attachment pivot and the slot bone's
//! accumulated `Node::rest` world transform, using the same bind math as
//! `skin_mesh_slot`. Selected bones are likewise resolved through `Node::rest`;
//! each bone contributes the segment from its rest world origin to its local
//! `+X` point at `Node::length` (an absent or zero length is a point segment).
//!
//! For each vertex, unlocked weights are inverse-square distance ratios to the
//! selected bone segments. A bone passing exactly through the vertex wins all
//! of the mass; when several pass exactly through it, they share equally. The
//! raw weights are then passed through [`normalize_mesh_weights`], so explicit
//! locks, schema tolerance and the zero-sum policy stay owned by that helper.
//! The result is deterministic, ordered like the selected chain and validates
//! as normalized mesh bone influences.

use std::collections::{HashMap, HashSet};
use std::fmt;

use avengine_animator_runtime::{Affine2, compose_world};
use avengine_animator_schema::{
    AnimDocument, AttachmentId, AttachmentKind, MeshBoneInfluence, Node, NodeId, Pivot, SlotId,
    Vec2,
};

use crate::mesh_weights::{MeshWeightNormalizationError, normalize_mesh_weights};

/// Stable failure reasons for [`assign_automatic_mesh_weights`].
#[derive(Clone, Debug, PartialEq)]
pub enum AutomaticWeightError {
    /// The requested slot is not in the document.
    UnknownSlot {
        /// Slot requested by the caller.
        slot: SlotId,
    },
    /// The requested attachment is not part of the requested slot.
    UnknownAttachment {
        /// Slot searched.
        slot: SlotId,
        /// Attachment requested by the caller.
        attachment: AttachmentId,
    },
    /// The resolved attachment exists but is not a mesh.
    NotMesh {
        /// Attachment that must be a mesh.
        attachment: AttachmentId,
    },
    /// No bones were selected for weighting.
    EmptyChain,
    /// The mesh has no vertices to weight.
    EmptyVertices,
    /// Two selected chain entries name the same bone.
    DuplicateBone {
        /// Chain position that repeats an earlier bone.
        index: usize,
    },
    /// A selected chain bone or the slot bone does not exist in the skeleton.
    MissingBone {
        /// Missing skeleton node.
        node: NodeId,
    },
    /// A rest transform, parent link or hierarchy cycle cannot produce a valid
    /// rest world matrix for this node.
    InvalidRig {
        /// Node whose rest hierarchy is unusable.
        node: NodeId,
    },
    /// A selected bone's optional length is non-finite or negative.
    InvalidBoneLength {
        /// Selected bone carrying the invalid length.
        node: NodeId,
    },
    /// One mesh vertex is non-finite.
    InvalidVertex {
        /// Vertex index carrying the bad coordinate.
        index: usize,
    },
    /// The attachment pivot offset or rotation is non-finite.
    InvalidPivot,
    /// Transforming a vertex into rest space produced a non-finite point.
    NonFiniteRestPoint {
        /// Vertex index whose rest-space point overflowed.
        vertex: usize,
    },
    /// The lock matrix or a locked weight was rejected by normalization (or a
    /// vertex's locks cannot be satisfied).
    Normalization(MeshWeightNormalizationError),
}

impl fmt::Display for AutomaticWeightError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnknownSlot { slot } => write!(f, "unknown mesh slot {slot:?}"),
            Self::UnknownAttachment { slot, attachment } => {
                write!(f, "slot {slot:?} has no attachment {attachment:?}")
            }
            Self::NotMesh { attachment } => {
                write!(f, "attachment {attachment:?} is not a mesh")
            }
            Self::EmptyChain => write!(f, "automatic weights need at least one selected bone"),
            Self::EmptyVertices => write!(f, "mesh has no vertices to weight"),
            Self::DuplicateBone { index } => {
                write!(f, "selected bone {index} repeats an earlier bone")
            }
            Self::MissingBone { node } => {
                write!(
                    f,
                    "automatic weights reference missing skeleton node {node:?}"
                )
            }
            Self::InvalidRig { node } => {
                write!(
                    f,
                    "skeleton node {node:?} does not have a valid finite rest hierarchy"
                )
            }
            Self::InvalidBoneLength { node } => {
                write!(f, "skeleton node {node:?} has an invalid bone length")
            }
            Self::InvalidVertex { index } => {
                write!(f, "mesh vertex {index} must have finite coordinates")
            }
            Self::InvalidPivot => {
                write!(
                    f,
                    "mesh attachment pivot must have a finite offset and rotation"
                )
            }
            Self::NonFiniteRestPoint { vertex } => {
                write!(f, "mesh vertex {vertex} maps to a non-finite rest point")
            }
            Self::Normalization(error) => write!(f, "{error}"),
        }
    }
}

impl std::error::Error for AutomaticWeightError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Normalization(error) => Some(error),
            _ => None,
        }
    }
}

impl From<MeshWeightNormalizationError> for AutomaticWeightError {
    fn from(value: MeshWeightNormalizationError) -> Self {
        Self::Normalization(value)
    }
}

/// Assign deterministic normalized mesh weights from a selected bone chain in
/// rest space.
///
/// `chain` is the selected bone order: the returned influences follow it
/// exactly and may include any distinct existing skeleton nodes. `locks` is
/// explicit and parallel to `chain` and the mesh vertices (`locks[bone][vertex]`):
/// `Some(weight)` pins that exact weight and locks it, while `None` lets the
/// geometry assign it. Pass all-`None` rows for the unlocked case.
///
/// For each vertex:
///
/// 1. Validate the slot, attachment, chain, vertices and pivot.
/// 2. Map the attachment-local vertex into rest document space with
///    `W_rest(slot.bone) * Pivot(offset, rotation)`. Each selected bone segment
///    runs from its rest world origin to its rest world point at `Node::length`
///    along local `+X`; `None`, zero world length and scaled-to-zero bones are
///    point segments.
/// 3. For unlocked weights, compute inverse-square distance ratios to those
///    segments relative to the closest unlocked bone. Unlocked bones at exactly
///    zero distance share the mass equally; otherwise equal distances produce
///    equal ratios. Selected-chain order breaks no geometric comparison, so
///    reordering the chain only reorders the output rows.
/// 4. Run [`normalize_mesh_weights`] with the explicit locks. It preserves
///    locked values bit-for-bit, fills remaining mass from unlocked weights
///    (including when locked values sum below 1), applies its zero-sum policy
///    and rejects impossible locks or invalid locked values atomically.
///
/// On error no partial output is returned.
pub fn assign_automatic_mesh_weights(
    document: &AnimDocument,
    slot_id: &SlotId,
    attachment_id: &AttachmentId,
    chain: &[NodeId],
    locks: &[Vec<Option<f64>>],
) -> Result<Vec<MeshBoneInfluence>, AutomaticWeightError> {
    let slot = document
        .slots
        .iter()
        .find(|slot| &slot.id == slot_id)
        .ok_or_else(|| AutomaticWeightError::UnknownSlot {
            slot: slot_id.clone(),
        })?;

    let attachment = document
        .skins
        .iter()
        .flat_map(|skin| skin.slots.iter())
        .filter(|slot_skin| &slot_skin.slot == slot_id)
        .flat_map(|slot_skin| slot_skin.attachments.iter())
        .find(|attachment| &attachment.id == attachment_id)
        .ok_or_else(|| AutomaticWeightError::UnknownAttachment {
            slot: slot_id.clone(),
            attachment: attachment_id.clone(),
        })?;

    let AttachmentKind::Mesh { vertices, .. } = &attachment.kind else {
        return Err(AutomaticWeightError::NotMesh {
            attachment: attachment_id.clone(),
        });
    };

    if vertices.is_empty() {
        return Err(AutomaticWeightError::EmptyVertices);
    }
    if !attachment.pivot.is_finite() {
        return Err(AutomaticWeightError::InvalidPivot);
    }
    for (index, vertex) in vertices.iter().enumerate() {
        if !vertex.is_finite() {
            return Err(AutomaticWeightError::InvalidVertex { index });
        }
    }
    if chain.is_empty() {
        return Err(AutomaticWeightError::EmptyChain);
    }

    let nodes_by_id: HashMap<&str, &Node> = document
        .skeleton
        .nodes
        .iter()
        .map(|node| (node.id.as_str(), node))
        .collect();
    let mut seen_chain = HashSet::with_capacity(chain.len());
    for (index, bone) in chain.iter().enumerate() {
        if !seen_chain.insert(bone.as_str()) {
            return Err(AutomaticWeightError::DuplicateBone { index });
        }
        if !nodes_by_id.contains_key(bone.as_str()) {
            return Err(AutomaticWeightError::MissingBone { node: bone.clone() });
        }
    }
    if !nodes_by_id.contains_key(slot.bone.as_str()) {
        return Err(AutomaticWeightError::MissingBone {
            node: slot.bone.clone(),
        });
    }

    // Validate the lock matrix shape before indexing by vertex or bone.
    if locks.len() != chain.len() {
        return Err(MeshWeightNormalizationError::LockRowCountMismatch {
            expected: chain.len(),
            actual: locks.len(),
        }
        .into());
    }
    for (influence, row) in locks.iter().enumerate() {
        if row.len() != vertices.len() {
            return Err(MeshWeightNormalizationError::LockColumnCountMismatch {
                influence,
                expected: vertices.len(),
                actual: row.len(),
            }
            .into());
        }
    }

    let slot_rest = rest_world(slot.bone.as_str(), &nodes_by_id)?;
    let attachment_rest = slot_rest.mul(pivot_matrix(attachment.pivot));
    let segments = chain
        .iter()
        .map(|bone| bone_segment(bone, &nodes_by_id))
        .collect::<Result<Vec<_>, _>>()?;

    let mut weights = vec![vec![0.0; vertices.len()]; chain.len()];
    let mut lock_flags = vec![vec![false; vertices.len()]; chain.len()];

    for (vertex_index, vertex) in vertices.iter().enumerate() {
        let rest_point = attachment_rest.transform_point(*vertex);
        if !rest_point.is_finite() {
            return Err(AutomaticWeightError::NonFiniteRestPoint {
                vertex: vertex_index,
            });
        }

        let mut unlocked = Vec::with_capacity(chain.len());
        for (bone_index, row) in locks.iter().enumerate() {
            match row[vertex_index] {
                Some(value) => {
                    weights[bone_index][vertex_index] = value;
                    lock_flags[bone_index][vertex_index] = true;
                }
                None => {
                    let distance = segment_distance(rest_point, segments[bone_index]);
                    if !distance.is_finite() {
                        return Err(AutomaticWeightError::NonFiniteRestPoint {
                            vertex: vertex_index,
                        });
                    }
                    unlocked.push((bone_index, distance));
                }
            }
        }

        if unlocked.is_empty() {
            continue;
        }

        let has_zero = unlocked.iter().any(|(_, distance)| *distance == 0.0);
        if has_zero {
            let zero_count = unlocked
                .iter()
                .filter(|(_, distance)| *distance == 0.0)
                .count();
            let share = 1.0 / zero_count as f64;
            for (bone_index, distance) in unlocked {
                weights[bone_index][vertex_index] = if distance == 0.0 { share } else { 0.0 };
            }
        } else {
            let min_distance = unlocked
                .iter()
                .map(|(_, distance)| *distance)
                .fold(f64::INFINITY, f64::min);
            for (bone_index, distance) in unlocked {
                let ratio = min_distance / distance;
                weights[bone_index][vertex_index] = ratio * ratio;
            }
        }
    }

    let mut influences: Vec<MeshBoneInfluence> = chain
        .iter()
        .enumerate()
        .map(|(bone_index, bone)| MeshBoneInfluence {
            bone: bone.clone(),
            weights: weights[bone_index].clone(),
        })
        .collect();

    normalize_mesh_weights(&mut influences, &lock_flags)?;
    Ok(influences)
}

fn pivot_matrix(pivot: Pivot) -> Affine2 {
    Affine2::from_transform(avengine_animator_schema::Transform2d {
        translation: pivot.offset,
        rotation_rad: pivot.rotation_rad,
        scale: Vec2::ONE,
        shear: Vec2::ZERO,
    })
}

fn affine_is_finite(affine: Affine2) -> bool {
    affine.m11.is_finite()
        && affine.m12.is_finite()
        && affine.m21.is_finite()
        && affine.m22.is_finite()
        && affine.tx.is_finite()
        && affine.ty.is_finite()
}

fn rest_world(
    node_id: &str,
    nodes_by_id: &HashMap<&str, &Node>,
) -> Result<Affine2, AutomaticWeightError> {
    let mut chain = Vec::new();
    let mut seen = HashSet::new();
    let mut current = node_id;
    loop {
        if !seen.insert(current) {
            return Err(AutomaticWeightError::InvalidRig {
                node: NodeId::from(node_id),
            });
        }
        let Some(node) = nodes_by_id.get(current) else {
            return Err(if chain.is_empty() {
                AutomaticWeightError::MissingBone {
                    node: NodeId::from(node_id),
                }
            } else {
                AutomaticWeightError::InvalidRig {
                    node: NodeId::from(node_id),
                }
            });
        };
        if !node.rest.is_finite() {
            return Err(AutomaticWeightError::InvalidRig {
                node: node.id.clone(),
            });
        }
        chain.push(*node);
        match &node.parent {
            Some(parent) => current = parent.as_str(),
            None => break,
        }
    }

    let mut world = Affine2::IDENTITY;
    for node in chain.into_iter().rev() {
        world = compose_world(Some(world), node, node.rest);
    }
    if !affine_is_finite(world) {
        return Err(AutomaticWeightError::InvalidRig {
            node: NodeId::from(node_id),
        });
    }
    Ok(world)
}

fn bone_segment(
    bone: &NodeId,
    nodes_by_id: &HashMap<&str, &Node>,
) -> Result<(Vec2, Vec2), AutomaticWeightError> {
    let node = nodes_by_id
        .get(bone.as_str())
        .copied()
        .ok_or_else(|| AutomaticWeightError::MissingBone { node: bone.clone() })?;
    let length = node.length.unwrap_or(0.0);
    if !length.is_finite() || length < 0.0 {
        return Err(AutomaticWeightError::InvalidBoneLength { node: bone.clone() });
    }
    let world = rest_world(bone.as_str(), nodes_by_id)?;
    let head = Vec2::new(world.tx, world.ty);
    let tail = world.transform_point(Vec2::new(length, 0.0));
    if !head.is_finite() || !tail.is_finite() {
        return Err(AutomaticWeightError::InvalidRig { node: bone.clone() });
    }
    Ok((head, tail))
}

fn segment_distance(point: Vec2, segment: (Vec2, Vec2)) -> f64 {
    let (head, tail) = segment;
    let dx = tail.x - head.x;
    let dy = tail.y - head.y;
    let length = dx.hypot(dy);
    if length == 0.0 {
        return (point.x - head.x).hypot(point.y - head.y);
    }
    let ux = dx / length;
    let uy = dy / length;
    let projection = (point.x - head.x) * ux + (point.y - head.y) * uy;
    let clamped = projection.clamp(0.0, length);
    let closest_x = head.x + ux * clamped;
    let closest_y = head.y + uy * clamped;
    (point.x - closest_x).hypot(point.y - closest_y)
}
