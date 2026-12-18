//! Pure procedural authoring of an editable one-shot clip whose chain links
//! perform the same motion offset by a requested delay between neighbors.
//!
//! The generator validates a schema v1 document and an explicit ordered
//! parent-to-child chain, then returns a new editable [`Clip`]. It never
//! mutates the input document, infers roles from names or adds constraints.
//!
//! See `README.md` in this crate for the procedural clip contract shared with
//! the breathing, walk-cycle, anticipation and follow-through generators.

use std::fmt;

use avengine_animator_schema::{
    is_valid_id, validate::validate_document, AnimDocument, Clip, ClipId, Node, NodeId,
    NodeTransformTrack, ScalarKey, Vec2, Vec2Key,
};
use serde::{Deserialize, Serialize};

use crate::procedural::{
    CubicEasing, MAX_DURATION_S, MAX_ROTATION_AMPLITUDE_RAD, MAX_TRANSLATION_AMPLITUDE_UNITS,
    MIN_DURATION_S,
};

/// Serializable chain-phase generator request.
///
/// The ordered `chain` starts with the leading link and continues through
/// direct parent-to-child links. Link `i` starts its motion at
/// `i * delay_s` and reaches the prepared pose at `i * delay_s + motion_duration_s`,
/// where `motion_duration_s = duration_s - (chain.len() - 1) * delay_s`.
/// The last link therefore reaches the prepared pose exactly at `duration_s`.
/// Every link starts from its own document `local` baseline and adds
/// `translation_units` and `rotation_rad` at the prepared pose. The clip is a
/// one-shot (`looping = false`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ChainPhaseRequest {
    /// New clip id; must be valid and must not collide with an existing clip.
    pub clip: ClipId,
    /// Editable clip display name.
    #[serde(default)]
    pub name: String,
    /// Ordered parent-to-child chain, leading link first. Must contain at
    /// least one existing node, no duplicates, and each node after the first
    /// must be a direct child of its predecessor.
    pub chain: Vec<NodeId>,
    /// Total clip duration in seconds, `MIN_DURATION_S..=MAX_DURATION_S`.
    pub duration_s: f64,
    /// Delay between neighboring links in seconds, finite and non-negative.
    /// For a chain of `n` links, `(n - 1) * delay_s` must leave at least
    /// `MIN_DURATION_S` seconds for each link's motion inside `duration_s`.
    pub delay_s: f64,
    /// Local translation delta at the prepared pose, rig units.
    pub translation_units: Vec2,
    /// Local rotation delta at the prepared pose, radians.
    pub rotation_rad: f64,
    /// Cubic easing for every authored segment.
    pub easing: CubicEasing,
}

/// Structured chain-phase authoring failure. Requests are validated before a
/// clip is produced; nothing is partially generated and no document is
/// mutated.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ChainPhaseError {
    InvalidDocument {
        message: String,
    },
    InvalidClipId {
        clip: ClipId,
    },
    DuplicateClip {
        clip: ClipId,
    },
    EmptyChain,
    UnknownNode {
        node: NodeId,
    },
    DuplicateChainNode {
        node: NodeId,
    },
    NonAdjacentChainLink {
        previous: NodeId,
        node: NodeId,
    },
    NonFiniteParameter {
        parameter: String,
    },
    InvalidDuration {
        duration_s: f64,
    },
    ParameterOutOfRange {
        parameter: String,
        value: f64,
        min: f64,
        max: f64,
    },
    InvalidEasing {
        parameter: String,
    },
    InvalidResult {
        message: String,
    },
}

impl fmt::Display for ChainPhaseError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidDocument { message } => write!(f, "invalid document: {message}"),
            Self::InvalidClipId { clip } => write!(f, "invalid clip id {clip:?}"),
            Self::DuplicateClip { clip } => write!(f, "clip {clip:?} already exists"),
            Self::EmptyChain => write!(f, "chain must contain at least one link"),
            Self::UnknownNode { node } => write!(f, "unknown chain node {node:?}"),
            Self::DuplicateChainNode { node } => {
                write!(f, "node {node:?} appears more than once in the chain")
            }
            Self::NonAdjacentChainLink { previous, node } => write!(
                f,
                "chain node {node:?} is not a direct child of predecessor {previous:?}"
            ),
            Self::NonFiniteParameter { parameter } => {
                write!(f, "parameter {parameter} must be finite")
            }
            Self::InvalidDuration { duration_s } => write!(
                f,
                "duration {duration_s} must be in {MIN_DURATION_S}..={MAX_DURATION_S} seconds"
            ),
            Self::ParameterOutOfRange {
                parameter,
                value,
                min,
                max,
            } => write!(
                f,
                "parameter {parameter} value {value} must be in {min}..={max}"
            ),
            Self::InvalidEasing { parameter } => {
                write!(f, "easing control {parameter} is invalid")
            }
            Self::InvalidResult { message } => {
                write!(f, "generated clip failed schema validation: {message}")
            }
        }
    }
}

impl std::error::Error for ChainPhaseError {}

/// Generate an editable one-shot chain-phase clip for an ordered parent-child
/// chain, delaying each link by `request.delay_s` relative to its predecessor.
///
/// The returned clip is validated against a clone of `document` and uses only
/// schema v1 keys with cubic Bezier interpolation. Each link holds its `local`
/// baseline from time `0` through its start time, then eases to baseline plus
/// the requested translation/rotation delta over the shared motion duration.
/// Zero translation omits the translation channel, zero rotation omits the
/// rotation channel, and both zero yields a clip without transform tracks.
/// `document` is never modified.
pub fn generate_chain_phase_clip(
    document: &AnimDocument,
    request: &ChainPhaseRequest,
) -> Result<Clip, ChainPhaseError> {
    validate_document(document).map_err(|error| ChainPhaseError::InvalidDocument {
        message: error.to_string(),
    })?;
    validate_new_clip_id(document, &request.clip)?;
    validate_chain(document, &request.chain)?;
    validate_duration(request.duration_s)?;

    let link_count = request.chain.len();
    let neighbor_gaps = (link_count - 1) as f64;
    validate_finite("delay_s", request.delay_s)?;
    let max_delay_s = if link_count > 1 {
        (request.duration_s - MIN_DURATION_S) / neighbor_gaps
    } else {
        f64::INFINITY
    };
    if request.delay_s < 0.0 || request.delay_s > max_delay_s {
        return Err(ChainPhaseError::ParameterOutOfRange {
            parameter: "delay_s".into(),
            value: request.delay_s,
            min: 0.0,
            max: max_delay_s,
        });
    }
    validate_translation_amplitude("translation_units", request.translation_units)?;
    validate_rotation_amplitude("rotation_rad", request.rotation_rad)?;
    validate_easing(request.easing)?;

    let interpolation = request.easing.interpolation();
    let motion_duration_s = request.duration_s - neighbor_gaps * request.delay_s;
    let mut transform_tracks = Vec::new();

    for (index, node_id) in request.chain.iter().enumerate() {
        let node =
            node_by_id(document, node_id).expect("chain validation confirmed each link exists");
        let base = node.local;
        let start_s = index as f64 * request.delay_s;
        let end_s = start_s + motion_duration_s;

        let translation = if request.translation_units == Vec2::ZERO {
            Vec::new()
        } else {
            let prepared = Vec2::new(
                base.translation.x + request.translation_units.x,
                base.translation.y + request.translation_units.y,
            );
            let mut keys = vec![Vec2Key {
                time_s: 0.0,
                value: base.translation,
                interpolation,
            }];
            if start_s > 0.0 {
                keys.push(Vec2Key {
                    time_s: start_s,
                    value: base.translation,
                    interpolation,
                });
            }
            keys.push(Vec2Key {
                time_s: end_s,
                value: prepared,
                interpolation,
            });
            keys
        };

        let rotation = if request.rotation_rad == 0.0 {
            Vec::new()
        } else {
            let prepared = base.rotation_rad + request.rotation_rad;
            let mut keys = vec![ScalarKey {
                time_s: 0.0,
                value: base.rotation_rad,
                interpolation,
            }];
            if start_s > 0.0 {
                keys.push(ScalarKey {
                    time_s: start_s,
                    value: base.rotation_rad,
                    interpolation,
                });
            }
            keys.push(ScalarKey {
                time_s: end_s,
                value: prepared,
                interpolation,
            });
            keys
        };

        if !translation.is_empty() || !rotation.is_empty() {
            transform_tracks.push(NodeTransformTrack {
                node: node_id.clone(),
                translation,
                rotation,
                scale: Vec::new(),
                shear: Vec::new(),
            });
        }
    }

    let clip = Clip {
        id: request.clip.clone(),
        name: request.name.clone(),
        duration_s: request.duration_s,
        looping: false,
        mask: None,
        time_map: None,
        transform_tracks,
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

fn node_by_id<'a>(document: &'a AnimDocument, id: &NodeId) -> Option<&'a Node> {
    document.skeleton.nodes.iter().find(|node| node.id == *id)
}

fn validate_new_clip_id(document: &AnimDocument, clip: &ClipId) -> Result<(), ChainPhaseError> {
    if !is_valid_id(clip.as_str()) {
        return Err(ChainPhaseError::InvalidClipId { clip: clip.clone() });
    }
    if document.clips.iter().any(|existing| existing.id == *clip) {
        return Err(ChainPhaseError::DuplicateClip { clip: clip.clone() });
    }
    Ok(())
}

fn validate_chain(document: &AnimDocument, chain: &[NodeId]) -> Result<(), ChainPhaseError> {
    if chain.is_empty() {
        return Err(ChainPhaseError::EmptyChain);
    }
    for node_id in chain {
        if node_by_id(document, node_id).is_none() {
            return Err(ChainPhaseError::UnknownNode {
                node: node_id.clone(),
            });
        }
    }
    for (index, node_id) in chain.iter().enumerate() {
        if chain[..index].contains(node_id) {
            return Err(ChainPhaseError::DuplicateChainNode {
                node: node_id.clone(),
            });
        }
        if index > 0 {
            let previous = &chain[index - 1];
            let parent = node_by_id(document, node_id).and_then(|node| node.parent.as_ref());
            if parent != Some(previous) {
                return Err(ChainPhaseError::NonAdjacentChainLink {
                    previous: previous.clone(),
                    node: node_id.clone(),
                });
            }
        }
    }
    Ok(())
}

fn validate_duration(duration_s: f64) -> Result<(), ChainPhaseError> {
    validate_finite("duration_s", duration_s)?;
    if !(MIN_DURATION_S..=MAX_DURATION_S).contains(&duration_s) {
        return Err(ChainPhaseError::InvalidDuration { duration_s });
    }
    Ok(())
}

fn validate_finite(parameter: &str, value: f64) -> Result<(), ChainPhaseError> {
    if !value.is_finite() {
        return Err(ChainPhaseError::NonFiniteParameter {
            parameter: parameter.to_owned(),
        });
    }
    Ok(())
}

fn validate_magnitude(parameter: &str, value: f64, max: f64) -> Result<(), ChainPhaseError> {
    validate_finite(parameter, value)?;
    if value.abs() > max {
        return Err(ChainPhaseError::ParameterOutOfRange {
            parameter: parameter.to_owned(),
            value,
            min: -max,
            max,
        });
    }
    Ok(())
}

fn validate_rotation_amplitude(parameter: &str, value: f64) -> Result<(), ChainPhaseError> {
    validate_magnitude(parameter, value, MAX_ROTATION_AMPLITUDE_RAD)
}

fn validate_translation_amplitude(parameter: &str, value: Vec2) -> Result<(), ChainPhaseError> {
    validate_magnitude(
        &format!("{parameter}.x"),
        value.x,
        MAX_TRANSLATION_AMPLITUDE_UNITS,
    )?;
    validate_magnitude(
        &format!("{parameter}.y"),
        value.y,
        MAX_TRANSLATION_AMPLITUDE_UNITS,
    )?;
    Ok(())
}

fn validate_easing(easing: CubicEasing) -> Result<(), ChainPhaseError> {
    validate_easing_component("easing.control1.x", easing.control1.x, true)?;
    validate_easing_component("easing.control1.y", easing.control1.y, false)?;
    validate_easing_component("easing.control2.x", easing.control2.x, true)?;
    validate_easing_component("easing.control2.y", easing.control2.y, false)?;
    Ok(())
}

fn validate_easing_component(
    parameter: &str,
    value: f64,
    normalized_x: bool,
) -> Result<(), ChainPhaseError> {
    if !value.is_finite() {
        return Err(ChainPhaseError::InvalidEasing {
            parameter: parameter.to_owned(),
        });
    }
    if normalized_x && !(0.0..=1.0).contains(&value) {
        return Err(ChainPhaseError::InvalidEasing {
            parameter: parameter.to_owned(),
        });
    }
    Ok(())
}

fn validate_generated_clip(document: &AnimDocument, clip: &Clip) -> Result<(), ChainPhaseError> {
    let mut candidate = document.clone();
    candidate.clips.push(clip.clone());
    validate_document(&candidate).map_err(|error| ChainPhaseError::InvalidResult {
        message: error.to_string(),
    })
}
