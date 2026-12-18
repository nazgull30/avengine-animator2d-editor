//! Pure procedural authoring of an editable looping periodic-motion clip with
//! an adjustable oscillation period and independent per-channel phases.
//!
//! The generator validates a schema v1 document and explicit node channels,
//! then returns a new editable [`Clip`]. Every channel oscillates around its
//! node's document `local` baseline with the requested period and phase, and
//! the clip duration is an exact whole number of periods so the loop seam
//! repeats both pose and velocity. The input document is never mutated and no
//! role is inferred from node names.
//!
//! See `README.md` in this crate for the procedural clip contract shared with
//! the breathing, walk-cycle and other procedural generators.

use std::fmt;

use avengine_animator_schema::{
    AnimDocument, Clip, ClipId, Node, NodeId, NodeTransformTrack, ScalarKey, Vec2, Vec2Key,
    is_valid_id, validate::validate_document,
};
use serde::{Deserialize, Serialize};

use crate::procedural::{
    CubicEasing, MAX_DURATION_S, MAX_ROTATION_AMPLITUDE_RAD, MAX_TRANSLATION_AMPLITUDE_UNITS,
    MIN_DURATION_S, ProceduralError, cyclic_scalar_keyframes,
};

/// Smallest accepted oscillation period in seconds.
pub const MIN_PERIOD_S: f64 = MIN_DURATION_S;
/// Largest accepted number of full periods in one clip.
pub const MAX_PERIODIC_CYCLES: u32 = 1_000;
/// Largest accepted number of independently phased channels in one request.
pub const MAX_PERIODIC_CHANNELS: usize = 64;

/// One independently phased node oscillation.
///
/// Translation adds `translation_units` (rig units, componentwise) and
/// rotation adds `rotation_rad` (radians, raw without wrap) to `node`'s
/// document `local` baseline at the channel peak. The peak occurs at
/// `phase_cycles` within every period; the opposite extreme occurs half a
/// period later. A zero component omits that local channel and keeps the
/// document/pose value through normal schema sampling.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PeriodicChannel {
    /// Explicit existing skeleton node; never inferred from its name.
    pub node: NodeId,
    /// Local translation delta at the peak, rig units per component.
    pub translation_units: Vec2,
    /// Local rotation delta at the peak, radians.
    pub rotation_rad: f64,
    /// Peak position inside one period in clip cycles. Finite; wrapped modulo
    /// one, so negative values and values beyond one period are accepted.
    pub phase_cycles: f64,
}

/// Serializable periodic-motion generator request.
///
/// The clip duration must be an exact whole number of `period_s` periods,
/// with at least one period and at most [`MAX_PERIODIC_CYCLES`] periods.
/// Each channel's phase is independent, so overlapping channels need no shared
/// phase or fixed role order. The generated clip is looping and every authored
/// channel repeats its waveform once per period.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PeriodicMotionRequest {
    /// New clip id; must be valid and must not collide with an existing clip.
    pub clip: ClipId,
    /// Editable clip display name.
    #[serde(default)]
    pub name: String,
    /// Clip duration in seconds, `MIN_DURATION_S..=MAX_DURATION_S`, and an
    /// exact whole number of `period_s` periods.
    pub duration_s: f64,
    /// Oscillation period in seconds, `MIN_PERIOD_S..=MAX_DURATION_S`.
    pub period_s: f64,
    /// Independently phased channels, in deterministic output track order. At
    /// least one channel and at most [`MAX_PERIODIC_CHANNELS`]; each node may
    /// appear at most once.
    pub channels: Vec<PeriodicChannel>,
    /// Cubic easing applied to every authored half-cycle.
    pub easing: CubicEasing,
}

/// Structured periodic-motion authoring failure. Requests are validated before
/// a clip is produced; nothing is partially generated and no document is
/// mutated.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PeriodicMotionError {
    InvalidDocument {
        message: String,
    },
    InvalidClipId {
        clip: ClipId,
    },
    DuplicateClip {
        clip: ClipId,
    },
    EmptyChannels,
    TooManyChannels {
        channels: usize,
        max: usize,
    },
    UnknownNode {
        node: NodeId,
    },
    DuplicateChannelNode {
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
    NonIntegralCycleCount {
        duration_s: f64,
        period_s: f64,
    },
    InvalidEasing {
        parameter: String,
    },
    InvalidResult {
        message: String,
    },
}

impl fmt::Display for PeriodicMotionError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidDocument { message } => write!(f, "invalid document: {message}"),
            Self::InvalidClipId { clip } => write!(f, "invalid clip id {clip:?}"),
            Self::DuplicateClip { clip } => write!(f, "clip {clip:?} already exists"),
            Self::EmptyChannels => write!(f, "at least one periodic channel is required"),
            Self::TooManyChannels { channels, max } => {
                write!(
                    f,
                    "request has {channels} periodic channels, at most {max} allowed"
                )
            }
            Self::UnknownNode { node } => write!(f, "unknown periodic channel node {node:?}"),
            Self::DuplicateChannelNode { node } => write!(
                f,
                "node {node:?} appears more than once in the periodic channels"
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
            Self::NonIntegralCycleCount {
                duration_s,
                period_s,
            } => write!(
                f,
                "duration {duration_s} must be a whole number of periods of {period_s} seconds"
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

impl std::error::Error for PeriodicMotionError {}

/// Generate an editable looping periodic-motion clip and return it without
/// modifying `document`.
///
/// The returned clip is validated against a clone of `document` and uses only
/// schema v1 keys with cubic Bezier interpolation. Each channel gets keys at
/// its phase peak and opposite extreme in every period plus explicit
/// equal-valued keys at time `0` and `duration_s`, so value continuity across
/// the loop seam is exact. With smooth easing the seam also has zero velocity
/// on both sides. Code callers insert the returned clip themselves.
pub fn generate_periodic_motion_clip(
    document: &AnimDocument,
    request: &PeriodicMotionRequest,
) -> Result<Clip, PeriodicMotionError> {
    validate_document(document).map_err(|error| PeriodicMotionError::InvalidDocument {
        message: error.to_string(),
    })?;
    validate_new_clip_id(document, &request.clip)?;
    validate_duration(request.duration_s)?;
    validate_finite("period_s", request.period_s)?;
    if !(MIN_PERIOD_S..=MAX_DURATION_S).contains(&request.period_s) {
        return Err(PeriodicMotionError::ParameterOutOfRange {
            parameter: "period_s".into(),
            value: request.period_s,
            min: MIN_PERIOD_S,
            max: MAX_DURATION_S,
        });
    }
    let cycles = validate_cycle_count(request.duration_s, request.period_s)?;

    if request.channels.is_empty() {
        return Err(PeriodicMotionError::EmptyChannels);
    }
    if request.channels.len() > MAX_PERIODIC_CHANNELS {
        return Err(PeriodicMotionError::TooManyChannels {
            channels: request.channels.len(),
            max: MAX_PERIODIC_CHANNELS,
        });
    }
    for (index, channel) in request.channels.iter().enumerate() {
        if node_by_id(document, &channel.node).is_none() {
            return Err(PeriodicMotionError::UnknownNode {
                node: channel.node.clone(),
            });
        }
        if request.channels[..index]
            .iter()
            .any(|existing| existing.node == channel.node)
        {
            return Err(PeriodicMotionError::DuplicateChannelNode {
                node: channel.node.clone(),
            });
        }
        validate_finite(
            &format!("channels[{index}].phase_cycles"),
            channel.phase_cycles,
        )?;
        validate_translation_amplitude(
            &format!("channels[{index}].translation_units"),
            channel.translation_units,
        )?;
        validate_rotation_amplitude(
            &format!("channels[{index}].rotation_rad"),
            channel.rotation_rad,
        )?;
    }
    validate_easing(request.easing)?;

    let interpolation = request.easing.interpolation();
    let mut transform_tracks = Vec::with_capacity(request.channels.len());
    for channel in &request.channels {
        let node = node_by_id(document, &channel.node)
            .expect("channel validation confirmed the node exists");
        let base = node.local;

        let translation = if channel.translation_units == Vec2::ZERO {
            Vec::new()
        } else {
            let x_keys = periodic_keyframes(
                channel.translation_units.x,
                channel.phase_cycles,
                cycles,
                request.period_s,
                request.duration_s,
                interpolation,
            );
            let y_keys = periodic_keyframes(
                channel.translation_units.y,
                channel.phase_cycles,
                cycles,
                request.period_s,
                request.duration_s,
                interpolation,
            );
            debug_assert_eq!(x_keys.len(), y_keys.len());
            x_keys
                .into_iter()
                .zip(y_keys)
                .map(|((time_s, delta_x), (time_y, delta_y))| {
                    debug_assert_eq!(time_s, time_y);
                    Vec2Key {
                        time_s,
                        value: Vec2::new(
                            base.translation.x + delta_x,
                            base.translation.y + delta_y,
                        ),
                        interpolation,
                    }
                })
                .collect()
        };

        let rotation = if channel.rotation_rad == 0.0 {
            Vec::new()
        } else {
            periodic_keyframes(
                channel.rotation_rad,
                channel.phase_cycles,
                cycles,
                request.period_s,
                request.duration_s,
                interpolation,
            )
            .into_iter()
            .map(|(time_s, delta)| ScalarKey {
                time_s,
                value: base.rotation_rad + delta,
                interpolation,
            })
            .collect()
        };

        if !translation.is_empty() || !rotation.is_empty() {
            transform_tracks.push(NodeTransformTrack {
                node: channel.node.clone(),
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
        looping: true,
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

fn periodic_keyframes(
    amplitude: f64,
    phase_cycles: f64,
    cycles: u32,
    period_s: f64,
    duration_s: f64,
    interpolation: avengine_animator_schema::Interpolation,
) -> Vec<(f64, f64)> {
    let cycle_keys = cyclic_scalar_keyframes(amplitude, phase_cycles, interpolation);
    let mut keys = Vec::with_capacity(cycles as usize * cycle_keys.len());
    for cycle in 0..cycles {
        for &(fraction, delta) in &cycle_keys {
            if cycle > 0 && fraction == 0.0 {
                continue;
            }
            let time_s = if cycle + 1 == cycles && fraction == 1.0 {
                duration_s
            } else {
                (f64::from(cycle) + fraction) * period_s
            };
            keys.push((time_s, delta));
        }
    }
    keys
}

fn validate_cycle_count(duration_s: f64, period_s: f64) -> Result<u32, PeriodicMotionError> {
    let raw_cycles = duration_s / period_s;
    let rounded = raw_cycles.round();
    let tolerance = 1e-9_f64.max(raw_cycles.abs() * 1e-9);
    if !rounded.is_finite() || (raw_cycles - rounded).abs() > tolerance || rounded < 1.0 {
        return Err(PeriodicMotionError::NonIntegralCycleCount {
            duration_s,
            period_s,
        });
    }
    if rounded > f64::from(MAX_PERIODIC_CYCLES) {
        return Err(PeriodicMotionError::ParameterOutOfRange {
            parameter: "cycles".into(),
            value: rounded,
            min: 1.0,
            max: f64::from(MAX_PERIODIC_CYCLES),
        });
    }
    Ok(rounded as u32)
}

fn validate_easing(easing: CubicEasing) -> Result<(), PeriodicMotionError> {
    match easing.validate() {
        Ok(()) => Ok(()),
        Err(ProceduralError::InvalidEasing { parameter }) => {
            Err(PeriodicMotionError::InvalidEasing { parameter })
        }
        Err(_) => unreachable!("cubic easing validation only rejects invalid controls"),
    }
}

fn node_by_id<'a>(document: &'a AnimDocument, id: &NodeId) -> Option<&'a Node> {
    document.skeleton.nodes.iter().find(|node| node.id == *id)
}

fn validate_new_clip_id(document: &AnimDocument, clip: &ClipId) -> Result<(), PeriodicMotionError> {
    if !is_valid_id(clip.as_str()) {
        return Err(PeriodicMotionError::InvalidClipId { clip: clip.clone() });
    }
    if document.clips.iter().any(|existing| existing.id == *clip) {
        return Err(PeriodicMotionError::DuplicateClip { clip: clip.clone() });
    }
    Ok(())
}

fn validate_duration(duration_s: f64) -> Result<(), PeriodicMotionError> {
    validate_finite("duration_s", duration_s)?;
    if !(MIN_DURATION_S..=MAX_DURATION_S).contains(&duration_s) {
        return Err(PeriodicMotionError::InvalidDuration { duration_s });
    }
    Ok(())
}

fn validate_finite(parameter: &str, value: f64) -> Result<(), PeriodicMotionError> {
    if !value.is_finite() {
        return Err(PeriodicMotionError::NonFiniteParameter {
            parameter: parameter.to_owned(),
        });
    }
    Ok(())
}

fn validate_magnitude(parameter: &str, value: f64, max: f64) -> Result<(), PeriodicMotionError> {
    validate_finite(parameter, value)?;
    if value.abs() > max {
        return Err(PeriodicMotionError::ParameterOutOfRange {
            parameter: parameter.to_owned(),
            value,
            min: -max,
            max,
        });
    }
    Ok(())
}

fn validate_rotation_amplitude(parameter: &str, value: f64) -> Result<(), PeriodicMotionError> {
    validate_magnitude(parameter, value, MAX_ROTATION_AMPLITUDE_RAD)
}

fn validate_translation_amplitude(parameter: &str, value: Vec2) -> Result<(), PeriodicMotionError> {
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

fn validate_generated_clip(
    document: &AnimDocument,
    clip: &Clip,
) -> Result<(), PeriodicMotionError> {
    let mut candidate = document.clone();
    candidate.clips.push(clip.clone());
    validate_document(&candidate).map_err(|error| PeriodicMotionError::InvalidResult {
        message: error.to_string(),
    })
}
