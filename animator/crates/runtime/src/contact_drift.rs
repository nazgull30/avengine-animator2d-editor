//! Deterministic contact-drift correction over a selected time interval.
//!
//! The correction is a sampling overlay: authored clip keys and every sampled
//! pose outside the selected closed interval stay bit-for-bit unchanged. Inside
//! the interval, the contact point (the contact node's world matrix applied to
//! the optional local offset, or its world origin when the offset is zero) is
//! kept at its exact start anchor, or at the same target-relative point when an
//! optional moving target is supplied. Applying the same request to the same
//! document always produces identical samples.

use std::collections::HashSet;
use std::fmt;

use avengine_animator_schema::{AnimDocument, ClipId, NodeId, PoseId, SkinId, Vec2};
use serde::{Deserialize, Serialize};

use crate::{Sample, SampleError, SampleRequest, sample};

/// Request for correcting one contact over a selected interval.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ContactDriftRequest {
    /// Clip containing the selected interval.
    pub clip: ClipId,
    /// Optional named pose applied before the clip overlay.
    #[serde(default)]
    pub pose: Option<PoseId>,
    /// Active skin used when sampling.
    pub skin: SkinId,
    /// Contact node whose world point is held inside the interval.
    pub node: NodeId,
    /// Optional offset in rig units in `node`'s local frame. The default zero
    /// holds the node origin; a named contact or support point supplies its
    /// authored local offset so the evaluated point stays fixed.
    #[serde(default)]
    pub local: Vec2,
    /// Inclusive interval start in clip seconds, within `[0, duration_s]`.
    pub start_s: f64,
    /// Inclusive interval end in clip seconds, greater than `start_s`.
    pub end_s: f64,
    /// Optional moving target node used as the contact frame.
    #[serde(default)]
    pub target: Option<NodeId>,
}

/// Prepared correction that can sample the corrected motion at any clip time.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ContactDriftCorrection {
    pub request: ContactDriftRequest,
    /// Original world position of the contact point at `request.start_s`.
    pub anchor_units: Vec2,
    /// Original contact point expressed in the target node's frame at
    /// `request.start_s`; `None` for a world-anchored window.
    #[serde(default)]
    pub relative_anchor: Option<Vec2>,
    /// Net displacement between the exact interval endpoints before correction.
    pub before_displacement_units: f64,
}

/// Invalid contact-drift request or sampling failure.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ContactDriftError {
    UnknownClip {
        clip: ClipId,
    },
    UnknownSkin {
        skin: SkinId,
    },
    UnknownPose {
        pose: PoseId,
    },
    InvalidDuration {
        clip: ClipId,
        duration_s: f64,
    },
    InvalidWindow {
        reason: String,
    },
    UnknownContactNode {
        node: NodeId,
    },
    UnknownContactTarget {
        node: NodeId,
    },
    ContactTargetDescendant {
        node: NodeId,
        target: NodeId,
    },
    InvalidTime {
        time_s: f64,
    },
    DegenerateParent {
        node: NodeId,
    },
    NonFiniteCorrection {
        node: NodeId,
    },
    Sampling {
        error: SampleError,
    },
}

impl fmt::Display for ContactDriftError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnknownClip { clip } => write!(f, "unknown clip {clip:?}"),
            Self::UnknownSkin { skin } => write!(f, "unknown skin {skin:?}"),
            Self::UnknownPose { pose } => write!(f, "unknown pose {pose:?}"),
            Self::InvalidDuration { clip, duration_s } => {
                write!(f, "clip {clip:?} has invalid duration {duration_s}")
            }
            Self::InvalidWindow { reason } => {
                write!(f, "contact correction window is invalid: {reason}")
            }
            Self::UnknownContactNode { node } => {
                write!(f, "contact correction references unknown node {node:?}")
            }
            Self::UnknownContactTarget { node } => {
                write!(
                    f,
                    "contact correction references unknown target node {node:?}"
                )
            }
            Self::ContactTargetDescendant { node, target } => write!(
                f,
                "contact correction target {target:?} lies inside the corrected subtree rooted at {node:?}"
            ),
            Self::InvalidTime { time_s } => {
                write!(f, "contact correction sample time must be finite, got {time_s}")
            }
            Self::DegenerateParent { node } => {
                write!(f, "contact node {node:?} has a singular parent transform")
            }
            Self::NonFiniteCorrection { node } => {
                write!(f, "contact correction for node {node:?} is not finite")
            }
            Self::Sampling { error } => write!(f, "sampling failed: {error}"),
        }
    }
}

impl std::error::Error for ContactDriftError {}

fn map_sample_error(error: SampleError) -> ContactDriftError {
    match error {
        SampleError::UnknownClip { clip } => ContactDriftError::UnknownClip { clip },
        SampleError::UnknownSkin { skin } => ContactDriftError::UnknownSkin { skin },
        SampleError::UnknownPose { pose } => ContactDriftError::UnknownPose { pose },
        other => ContactDriftError::Sampling { error: other },
    }
}

/// Validate a request and prepare a correction for its selected interval.
///
/// The input document is never mutated. For a world-anchored request the
/// contact point inside the closed interval is pinned to its original sample at
/// `start_s`; for a moving target the point is pinned to the same
/// target-relative point it occupied at `start_s`. The correction translates
/// the contact node (and its descendants) rigidly, keeping every rotation and
/// scale unchanged. On any validation or sampling failure no correction is
/// returned.
pub fn correct_contact_drift(
    document: &AnimDocument,
    request: &ContactDriftRequest,
) -> Result<ContactDriftCorrection, ContactDriftError> {
    let clip = document
        .clips
        .iter()
        .find(|clip| clip.id == request.clip)
        .ok_or_else(|| ContactDriftError::UnknownClip {
            clip: request.clip.clone(),
        })?;
    if !clip.duration_s.is_finite() || clip.duration_s <= 0.0 {
        return Err(ContactDriftError::InvalidDuration {
            clip: request.clip.clone(),
            duration_s: clip.duration_s,
        });
    }
    if !document.skins.iter().any(|skin| skin.id == request.skin) {
        return Err(ContactDriftError::UnknownSkin {
            skin: request.skin.clone(),
        });
    }
    if let Some(pose) = &request.pose {
        if !document.poses.iter().any(|item| &item.id == pose) {
            return Err(ContactDriftError::UnknownPose { pose: pose.clone() });
        }
    }
    if !request.start_s.is_finite() || !request.end_s.is_finite() {
        return Err(ContactDriftError::InvalidWindow {
            reason: "window bounds must be finite".to_owned(),
        });
    }
    if request.start_s < 0.0
        || request.end_s > clip.duration_s
        || request.start_s >= request.end_s
    {
        return Err(ContactDriftError::InvalidWindow {
            reason: "window must satisfy 0 <= start_s < end_s <= duration_s".to_owned(),
        });
    }
    if !document
        .skeleton
        .nodes
        .iter()
        .any(|node| node.id == request.node)
    {
        return Err(ContactDriftError::UnknownContactNode {
            node: request.node.clone(),
        });
    }
    if let Some(target) = &request.target {
        if !document
            .skeleton
            .nodes
            .iter()
            .any(|node| &node.id == target)
        {
            return Err(ContactDriftError::UnknownContactTarget {
                node: target.clone(),
            });
        }
        if is_descendant_or_self(document, target, &request.node) {
            return Err(ContactDriftError::ContactTargetDescendant {
                node: request.node.clone(),
                target: target.clone(),
            });
        }
    }

    let start_sample = sample(
        document,
        &SampleRequest {
            clip: Some(request.clip.clone()),
            pose: request.pose.clone(),
            skin: request.skin.clone(),
            time_s: request.start_s,
        },
    )
    .map_err(map_sample_error)?;
    let end_sample = sample(
        document,
        &SampleRequest {
            clip: Some(request.clip.clone()),
            pose: request.pose.clone(),
            skin: request.skin.clone(),
            time_s: request.end_s,
        },
    )
    .map_err(map_sample_error)?;
    let node_index = document
        .skeleton
        .nodes
        .iter()
        .position(|node| node.id == request.node)
        .expect("validated contact node exists");
    let start_point = node_point(&start_sample, &request.node, node_index, request.local);
    let end_point = node_point(&end_sample, &request.node, node_index, request.local);
    let (anchor_units, relative_anchor, before_displacement_units) =
        match &request.target {
            Some(target) => {
                let target_index = document
                    .skeleton
                    .nodes
                    .iter()
                    .position(|node| &node.id == target)
                    .expect("validated target node exists");
                let start_target = node_world(&start_sample, target, target_index);
                let end_target = node_world(&end_sample, target, target_index);
                let relative_start = relative_point(start_target, start_point);
                let relative_end = relative_point(end_target, end_point);
                let displacement =
                    (relative_end.x - relative_start.x).hypot(relative_end.y - relative_start.y);
                (start_point, Some(relative_start), displacement)
            }
            None => {
                let displacement =
                    (end_point.x - start_point.x).hypot(end_point.y - start_point.y);
                (start_point, None, displacement)
            }
        };

    Ok(ContactDriftCorrection {
        request: request.clone(),
        anchor_units,
        relative_anchor,
        before_displacement_units,
    })
}

impl ContactDriftCorrection {
    /// Sample the document at `time_s` with the contact correction applied.
    ///
    /// Times outside the closed interval `[start_s, end_s]` return the
    /// untouched shared sample, so authored keys and sampled motion there stay
    /// exact. Inside the interval the contact node and its descendants are
    /// translated rigidly to hold the anchor; the contact node's local
    /// translation is adjusted in its parent's frame without changing any
    /// rotation or scale. Slots, drawables and clip-mask polygons rooted on
    /// moved bones follow the same translation.
    pub fn sample_at(
        &self,
        document: &AnimDocument,
        time_s: f64,
    ) -> Result<Sample, ContactDriftError> {
        if !time_s.is_finite() {
            return Err(ContactDriftError::InvalidTime { time_s });
        }
        let original = sample(
            document,
            &SampleRequest {
                clip: Some(self.request.clip.clone()),
                pose: self.request.pose.clone(),
                skin: self.request.skin.clone(),
                time_s,
            },
        )
        .map_err(map_sample_error)?;
        // The start boundary is already at the anchor; returning the original
        // sample keeps that boundary bit-exact even with a rotating target.
        if time_s < self.request.start_s
            || time_s > self.request.end_s
            || time_s == self.request.start_s
        {
            return Ok(original);
        }

        let node_index = document
            .skeleton
            .nodes
            .iter()
            .position(|node| node.id == self.request.node)
            .ok_or_else(|| ContactDriftError::UnknownContactNode {
                node: self.request.node.clone(),
            })?;
        let current_origin = node_origin(&original, &self.request.node, node_index);
        let current_point =
            node_point(&original, &self.request.node, node_index, self.request.local);
        let desired_point = match (&self.request.target, self.relative_anchor) {
            (Some(target), Some(relative_anchor)) => {
                let target_index = document
                    .skeleton
                    .nodes
                    .iter()
                    .position(|node| &node.id == target)
                    .ok_or_else(|| ContactDriftError::UnknownContactTarget {
                        node: target.clone(),
                    })?;
                let target_world = node_world(&original, target, target_index);
                match target_world.try_inverse() {
                    Some(_) => target_world.transform_point(relative_anchor),
                    None => Vec2::new(
                        target_world.tx + relative_anchor.x,
                        target_world.ty + relative_anchor.y,
                    ),
                }
            }
            (None, _) => self.anchor_units,
            (Some(_), None) => {
                return Err(ContactDriftError::InvalidWindow {
                    reason: "moving-target correction is missing its relative anchor".to_owned(),
                });
            }
        };
        let delta_world = Vec2::new(
            desired_point.x - current_point.x,
            desired_point.y - current_point.y,
        );
        if !desired_point.x.is_finite()
            || !desired_point.y.is_finite()
            || !delta_world.x.is_finite()
            || !delta_world.y.is_finite()
        {
            return Err(ContactDriftError::NonFiniteCorrection {
                node: self.request.node.clone(),
            });
        }
        if delta_world.x == 0.0 && delta_world.y == 0.0 {
            return Ok(original);
        }
        // Translating the node origin by the same world delta moves every
        // point attached to the node by `delta_world` without changing the
        // node's rotation or scale.
        let desired_origin = Vec2::new(
            current_origin.x + delta_world.x,
            current_origin.y + delta_world.y,
        );

        let mut adjusted = original;
        let new_local_translation = match &adjusted.nodes[node_index].parent {
            Some(parent) => {
                let parent_world = adjusted
                    .nodes
                    .iter()
                    .find(|node| &node.id == parent)
                    .expect("validated parent node was sampled")
                    .world;
                let inverse = parent_world.try_inverse().ok_or_else(|| {
                    ContactDriftError::DegenerateParent {
                        node: self.request.node.clone(),
                    }
                })?;
                inverse.transform_point(desired_origin)
            }
            None => desired_origin,
        };
        if !new_local_translation.x.is_finite() || !new_local_translation.y.is_finite() {
            return Err(ContactDriftError::NonFiniteCorrection {
                node: self.request.node.clone(),
            });
        }
        adjusted.nodes[node_index].local.translation = new_local_translation;
        adjusted.nodes[node_index].world.tx = desired_origin.x;
        adjusted.nodes[node_index].world.ty = desired_origin.y;

        let moved_nodes: HashSet<NodeId> = document
            .skeleton
            .nodes
            .iter()
            .filter(|node| is_descendant_or_self(document, &node.id, &self.request.node))
            .map(|node| node.id.clone())
            .collect();
        for (index, node) in adjusted.nodes.iter_mut().enumerate() {
            if index == node_index || !moved_nodes.contains(&node.id) {
                continue;
            }
            node.world.tx += delta_world.x;
            node.world.ty += delta_world.y;
        }
        let moved_slots: HashSet<_> = adjusted
            .slots
            .iter()
            .filter(|slot| moved_nodes.contains(&slot.bone))
            .map(|slot| slot.id.clone())
            .collect();
        for slot in &mut adjusted.slots {
            if moved_nodes.contains(&slot.bone) {
                if let Some(world) = slot.attachment_world.as_mut() {
                    world.tx += delta_world.x;
                    world.ty += delta_world.y;
                }
            }
        }
        for drawable in &mut adjusted.drawables {
            if moved_slots.contains(&drawable.slot) {
                drawable.attachment_world.tx += delta_world.x;
                drawable.attachment_world.ty += delta_world.y;
            }
        }
        for clip in &mut adjusted.slot_clips {
            if moved_nodes.contains(&clip.bone) {
                for point in &mut clip.polygon {
                    point.x += delta_world.x;
                    point.y += delta_world.y;
                }
            }
        }
        Ok(adjusted)
    }

    /// Net contact displacement between the exact interval endpoints after
    /// applying this correction, in the request's measured frame.
    pub fn corrected_displacement_units(
        &self,
        document: &AnimDocument,
    ) -> Result<f64, ContactDriftError> {
        let start = self.sample_at(document, self.request.start_s)?;
        let end = self.sample_at(document, self.request.end_s)?;
        let node_index = document
            .skeleton
            .nodes
            .iter()
            .position(|node| node.id == self.request.node)
            .ok_or_else(|| ContactDriftError::UnknownContactNode {
                node: self.request.node.clone(),
            })?;
        let start_point = node_point(&start, &self.request.node, node_index, self.request.local);
        let end_point = node_point(&end, &self.request.node, node_index, self.request.local);
        match &self.request.target {
            Some(target) => {
                let target_index = document
                    .skeleton
                    .nodes
                    .iter()
                    .position(|node| &node.id == target)
                    .ok_or_else(|| ContactDriftError::UnknownContactTarget {
                        node: target.clone(),
                    })?;
                let start_relative =
                    relative_point(node_world(&start, target, target_index), start_point);
                let end_relative =
                    relative_point(node_world(&end, target, target_index), end_point);
                Ok((end_relative.x - start_relative.x)
                    .hypot(end_relative.y - start_relative.y))
            }
            None => Ok((end_point.x - start_point.x).hypot(end_point.y - start_point.y)),
        }
    }
}

fn node_origin(sample: &Sample, node: &NodeId, index: usize) -> Vec2 {
    let node_sample = sample
        .nodes
        .iter()
        .find(|item| &item.id == node)
        .unwrap_or(&sample.nodes[index]);
    Vec2::new(node_sample.world.tx, node_sample.world.ty)
}

pub(crate) fn node_point(sample: &Sample, node: &NodeId, index: usize, local: Vec2) -> Vec2 {
    node_world(sample, node, index).transform_point(local)
}

pub(crate) fn node_world(sample: &Sample, node: &NodeId, index: usize) -> crate::Affine2 {
    sample
        .nodes
        .iter()
        .find(|item| &item.id == node)
        .unwrap_or(&sample.nodes[index])
        .world
}

pub(crate) fn relative_point(target_world: crate::Affine2, world_point: Vec2) -> Vec2 {
    match target_world.try_inverse() {
        Some(inverse) => inverse.transform_point(world_point),
        None => Vec2::new(world_point.x - target_world.tx, world_point.y - target_world.ty),
    }
}

pub(crate) fn is_descendant_or_self(document: &AnimDocument, node: &NodeId, root: &NodeId) -> bool {
    let mut cursor = Some(node);
    while let Some(current) = cursor {
        if current == root {
            return true;
        }
        cursor = document
            .skeleton
            .nodes
            .iter()
            .find(|item| &item.id == current)
            .and_then(|item| item.parent.as_ref());
    }
    false
}
