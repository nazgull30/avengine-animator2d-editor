//! Author a one-shot clip that moves the projected center of mass between two
//! support points.
//!
//! The generator reuses the shared world evaluation: [`evaluate_balance`]
//! resolves the baseline center of mass from the document's segment masses and
//! the evaluated support points from its `support` contact points. It then
//! authors lateral translation keys on one explicit body node so the horizontal
//! center of mass reaches the `from_support` X at time `0`, the support midpoint
//! X at half the duration and the `to_support` X at the end.
//!
//! Only segment masses inside the body's subtree move with the body, so the
//! required world translation is divided by that subtree's mass fraction. The
//! world translation is converted into the body's local frame through its
//! parent's sampled world matrix, which keeps the projection exact for rotated
//! or scaled parents. Supports must stay fixed in the world: a support point
//! inside the body subtree is rejected because it would move with the target.
//!
//! The returned clip has exactly one transform track, the body's translation.
//! Rotation, scale, every unbound node and every other document channel keep
//! their authored values. The input document is never mutated.

use std::collections::HashSet;
use std::fmt;

use avengine_animator_schema::{
    AnimDocument, Clip, ClipId, ContactPointId, Interpolation, Node, NodeId, NodeTransformTrack,
    Vec2, Vec2Key, is_valid_id, validate::validate_document,
};
use serde::{Deserialize, Serialize};

use crate::procedural::{MAX_DURATION_S, MIN_DURATION_S};
use crate::{
    BalanceError, ContactPointError, ContactPointWorld, NodeSample, contact_points_in,
    evaluate_balance, sample_skeleton,
};

/// Normalized tolerance used when accepting the affected mass fraction.
const MASS_FRACTION_EPSILON: f64 = 1e-12;

/// Serializable weight-shift authoring request.
///
/// `body` is translated; its local rotation and scale are not keyed. The two
/// named contact points must exist, be `support` points and stay outside the
/// body subtree so their evaluated world positions do not move with it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WeightShiftRequest {
    /// New clip id; must be valid and must not collide with an existing clip.
    pub clip: ClipId,
    /// Editable clip display name.
    #[serde(default)]
    pub name: String,
    /// Skeleton node translated to move the center of mass.
    pub body: NodeId,
    /// Support point whose world X is the initial projected center target.
    pub from_support: ContactPointId,
    /// Support point whose world X is the final projected center target.
    pub to_support: ContactPointId,
    /// Clip duration in seconds, `MIN_DURATION_S..=MAX_DURATION_S`.
    pub duration_s: f64,
}

/// Why a weight-shift clip could not be authored.
#[derive(Clone, Debug, PartialEq)]
pub enum WeightShiftError {
    /// The input document failed schema validation.
    InvalidDocument { message: String },
    /// The requested clip id is not a valid schema id.
    InvalidClipId { clip: ClipId },
    /// A clip with the requested id already exists.
    DuplicateClip { clip: ClipId },
    /// The body node is absent from the skeleton.
    UnknownBody { body: NodeId },
    /// A requested support point is absent from the document.
    UnknownSupport { point: ContactPointId },
    /// A requested support point is authored as a contact point.
    NotSupportPoint { point: ContactPointId },
    /// Both requested support ids name the same point.
    SameSupport { point: ContactPointId },
    /// A support point is attached inside the body subtree and would move.
    SupportMovesWithBody { point: ContactPointId, body: NodeId },
    /// No assigned segment mass moves with the body.
    NoAffectedMass { body: NodeId },
    /// A request parameter is not finite.
    NonFiniteParameter { parameter: String },
    /// The duration is outside the accepted range.
    InvalidDuration { duration_s: f64 },
    /// The body's parent world matrix cannot map a local translation.
    InvalidParentTransform { node: NodeId },
    /// The generated clip failed validation.
    InvalidResult { message: String },
    /// The baseline balance evaluation failed.
    Balance(BalanceError),
    /// Contact or support points could not be resolved.
    ContactPoint(ContactPointError),
}

impl fmt::Display for WeightShiftError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidDocument { message } => write!(f, "invalid document: {message}"),
            Self::InvalidClipId { clip } => write!(f, "invalid clip id {clip:?}"),
            Self::DuplicateClip { clip } => write!(f, "clip {clip:?} already exists"),
            Self::UnknownBody { body } => write!(f, "unknown body node {body:?}"),
            Self::UnknownSupport { point } => write!(f, "unknown support point {point:?}"),
            Self::NotSupportPoint { point } => {
                write!(f, "contact point {point:?} is not a support point")
            }
            Self::SameSupport { point } => {
                write!(f, "from_support and to_support both name {point:?}")
            }
            Self::SupportMovesWithBody { point, body } => write!(
                f,
                "support point {point:?} is inside body {body:?}'s subtree and would move"
            ),
            Self::NoAffectedMass { body } => {
                write!(
                    f,
                    "body {body:?}'s subtree carries no assigned segment mass"
                )
            }
            Self::NonFiniteParameter { parameter } => {
                write!(f, "parameter {parameter} must be finite")
            }
            Self::InvalidDuration { duration_s } => write!(
                f,
                "duration {duration_s} must be in {MIN_DURATION_S}..={MAX_DURATION_S} seconds"
            ),
            Self::InvalidParentTransform { node } => write!(
                f,
                "body {node:?}'s parent world transform is not invertible"
            ),
            Self::InvalidResult { message } => {
                write!(f, "generated clip failed schema validation: {message}")
            }
            Self::Balance(error) => write!(f, "baseline balance failed: {error}"),
            Self::ContactPoint(error) => write!(f, "support points could not be resolved: {error}"),
        }
    }
}

impl std::error::Error for WeightShiftError {}

impl From<BalanceError> for WeightShiftError {
    fn from(value: BalanceError) -> Self {
        Self::Balance(value)
    }
}

impl From<ContactPointError> for WeightShiftError {
    fn from(value: ContactPointError) -> Self {
        Self::ContactPoint(value)
    }
}

/// Generate a one-shot clip moving the projected center of mass between the two
/// named support X coordinates.
///
/// The returned clip is validated against a clone of `document`. The caller
/// inserts it; `document` itself is never modified. Translation keys are linear
/// at `0`, `duration_s / 2` and `duration_s`, so sampling the generated clip
/// reproduces the support targets and their midpoint in actual world poses.
pub fn generate_weight_shift_clip(
    document: &AnimDocument,
    request: &WeightShiftRequest,
) -> Result<Clip, WeightShiftError> {
    validate_document(document).map_err(|error| WeightShiftError::InvalidDocument {
        message: error.to_string(),
    })?;
    validate_new_clip_id(document, &request.clip)?;
    let body =
        node_by_id(document, &request.body).ok_or_else(|| WeightShiftError::UnknownBody {
            body: request.body.clone(),
        })?;
    if request.from_support == request.to_support {
        return Err(WeightShiftError::SameSupport {
            point: request.from_support.clone(),
        });
    }
    validate_duration(request.duration_s)?;

    let nodes = sample_skeleton(document, None, 0.0).map_err(|error| {
        WeightShiftError::InvalidDocument {
            message: error.to_string(),
        }
    })?;
    let baseline = evaluate_balance(document, &nodes)?;
    let resolved = contact_points_in(document, &nodes)?;
    let from = support_world(&resolved, &request.from_support)?;
    let to = support_world(&resolved, &request.to_support)?;
    for (point, world) in [(&request.from_support, from), (&request.to_support, to)] {
        if !world.is_finite() {
            return Err(WeightShiftError::NonFiniteParameter {
                parameter: format!("support {point:?} world position"),
            });
        }
    }

    let subtree = subtree_ids(document, &request.body);
    for point in [&request.from_support, &request.to_support] {
        let resolved_point = resolved
            .iter()
            .find(|support| &support.id == point)
            .expect("support lookup confirmed the point exists");
        if subtree.contains(resolved_point.node.as_str()) {
            return Err(WeightShiftError::SupportMovesWithBody {
                point: point.clone(),
                body: request.body.clone(),
            });
        }
    }

    let affected_mass: f64 = document
        .segment_masses
        .iter()
        .filter(|mass| subtree.contains(mass.node.as_str()))
        .map(|mass| mass.mass)
        .sum();
    let fraction = affected_mass / baseline.center_of_mass.total_mass;
    if !fraction.is_finite() || fraction <= MASS_FRACTION_EPSILON {
        return Err(WeightShiftError::NoAffectedMass {
            body: request.body.clone(),
        });
    }

    let body_sample = nodes
        .iter()
        .find(|node| node.id == request.body)
        .expect("validated body node is sampled");
    let parent_world = parent_world_of(&nodes, body_sample);
    let inverse =
        parent_world
            .try_inverse()
            .ok_or_else(|| WeightShiftError::InvalidParentTransform {
                node: request.body.clone(),
            })?;
    let origin = Vec2::new(body_sample.world.tx, body_sample.world.ty);
    let local_origin = inverse.transform_point(origin);

    let center = baseline.center_of_mass.center;
    let from_world_dx = (from.x - center.x) / fraction;
    let to_world_dx = (to.x - center.x) / fraction;
    let from_delta = local_translation(inverse, origin, local_origin, from_world_dx);
    let to_delta = local_translation(inverse, origin, local_origin, to_world_dx);

    let base = body.local.translation;
    let start = Vec2::new(base.x + from_delta.x, base.y + from_delta.y);
    let end = Vec2::new(base.x + to_delta.x, base.y + to_delta.y);
    let middle = Vec2::new((start.x + end.x) * 0.5, (start.y + end.y) * 0.5);
    let half_s = request.duration_s * 0.5;

    let translation = vec![
        Vec2Key {
            time_s: 0.0,
            value: start,
            interpolation: Interpolation::Linear,
        },
        Vec2Key {
            time_s: half_s,
            value: middle,
            interpolation: Interpolation::Linear,
        },
        Vec2Key {
            time_s: request.duration_s,
            value: end,
            interpolation: Interpolation::Linear,
        },
    ];

    let clip = Clip {
        id: request.clip.clone(),
        name: request.name.clone(),
        duration_s: request.duration_s,
        looping: false,
        mask: None,
        time_map: None,
        transform_tracks: vec![NodeTransformTrack {
            node: request.body.clone(),
            translation,
            rotation: Vec::new(),
            scale: Vec::new(),
            shear: Vec::new(),
        }],
        attachment_tracks: Vec::new(),
        draw_order_tracks: Vec::new(),
        influence_tracks: Vec::new(),
        mesh_deform_tracks: Vec::new(),
        events: Vec::new(),
        color_tracks: Default::default(),
        path_tracks: Default::default(),
    };
    validate_generated_clip(document, &clip)?;
    Ok(clip)
}

fn support_world(
    supports: &[ContactPointWorld],
    id: &ContactPointId,
) -> Result<Vec2, WeightShiftError> {
    let point = supports
        .iter()
        .find(|support| &support.id == id)
        .ok_or_else(|| WeightShiftError::UnknownSupport { point: id.clone() })?;
    if !point.is_support() {
        return Err(WeightShiftError::NotSupportPoint { point: id.clone() });
    }
    Ok(point.world)
}

fn node_by_id<'a>(document: &'a AnimDocument, id: &NodeId) -> Option<&'a Node> {
    document.skeleton.nodes.iter().find(|node| node.id == *id)
}

fn subtree_ids(document: &AnimDocument, root: &NodeId) -> HashSet<String> {
    let mut subtree: HashSet<String> = HashSet::new();
    subtree.insert(root.as_str().to_owned());
    loop {
        let mut grew = false;
        for node in &document.skeleton.nodes {
            if node.id == *root {
                continue;
            }
            if let Some(parent) = &node.parent {
                if subtree.contains(parent.as_str()) && subtree.insert(node.id.as_str().to_owned())
                {
                    grew = true;
                }
            }
        }
        if !grew {
            return subtree;
        }
    }
}

fn parent_world_of<'a>(nodes: &'a [NodeSample], node: &NodeSample) -> crate::Affine2 {
    node.parent
        .as_ref()
        .and_then(|parent| nodes.iter().find(|candidate| &candidate.id == parent))
        .map_or(crate::Affine2::IDENTITY, |parent| parent.world)
}

fn local_translation(
    inverse: crate::Affine2,
    origin: Vec2,
    local_origin: Vec2,
    world_dx: f64,
) -> Vec2 {
    let shifted = inverse.transform_point(Vec2::new(origin.x + world_dx, origin.y));
    Vec2::new(shifted.x - local_origin.x, shifted.y - local_origin.y)
}

fn validate_new_clip_id(document: &AnimDocument, clip: &ClipId) -> Result<(), WeightShiftError> {
    if !is_valid_id(clip.as_str()) {
        return Err(WeightShiftError::InvalidClipId { clip: clip.clone() });
    }
    if document.clips.iter().any(|existing| existing.id == *clip) {
        return Err(WeightShiftError::DuplicateClip { clip: clip.clone() });
    }
    Ok(())
}

fn validate_duration(duration_s: f64) -> Result<(), WeightShiftError> {
    if !duration_s.is_finite() {
        return Err(WeightShiftError::NonFiniteParameter {
            parameter: "duration_s".into(),
        });
    }
    if !(MIN_DURATION_S..=MAX_DURATION_S).contains(&duration_s) {
        return Err(WeightShiftError::InvalidDuration { duration_s });
    }
    Ok(())
}

fn validate_generated_clip(document: &AnimDocument, clip: &Clip) -> Result<(), WeightShiftError> {
    let mut candidate = document.clone();
    candidate.clips.push(clip.clone());
    validate_document(&candidate).map_err(|error| WeightShiftError::InvalidResult {
        message: error.to_string(),
    })
}
