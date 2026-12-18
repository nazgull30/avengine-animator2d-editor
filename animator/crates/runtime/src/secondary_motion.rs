//! Pure procedural derivation of an editable secondary-response clip from an
//! actual driving animation channel.
//!
//! The generator validates a schema v1 document and request, copies an existing
//! source clip into a new clip while preserving all of its driving and
//! unrelated motion, then adds a delayed, amplitude-scaled response on one
//! explicitly bound follower channel. For one-shot source clips the response
//! continues into a configurable damped settling tail that ends exactly on the
//! follower baseline, reusing the alternating-extrema damping pattern of the
//! follow-through procedural generator and the per-link delay of the chain-phase
//! generator. The input document is never mutated.

use std::fmt;

use avengine_animator_schema::{
    AnimDocument, Clip, ClipId, Interpolation, Node, NodeId, NodeTransformTrack, ScalarKey, Vec2,
    Vec2Key, is_valid_id, validate::validate_document,
};
use serde::{Deserialize, Serialize};

use crate::procedural::{
    MAX_DURATION_S, MAX_FOLLOW_THROUGH_CYCLES, MAX_TRANSLATION_AMPLITUDE_UNITS, MIN_DURATION_S,
    MIN_FOLLOW_THROUGH_CYCLES,
};
use crate::{sample_scalar_channel, sample_vec2_channel};

/// Largest accepted absolute amplitude gain applied to a driving channel.
pub const MAX_AMPLITUDE_GAIN: f64 = MAX_TRANSLATION_AMPLITUDE_UNITS;

/// Local transform channel used to drive or receive a secondary response.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SecondaryChannel {
    Translation,
    Rotation,
}

impl SecondaryChannel {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Translation => "translation",
            Self::Rotation => "rotation",
        }
    }
}

/// Serializable secondary-response generator request.
///
/// The existing clip `source_clip` must author `driver_channel` on `driver`
/// for the response to have motion. The generated clip copies the whole source
/// clip, assigns `clip` and `name`, and adds a response on
/// `follower_channel` of `follower`. Driver and follower channels must be the
/// same kind. Each response value is the follower's document `local` baseline
/// plus `amplitude` times the driver channel delta from the driver's document
/// `local` baseline, delayed by `lag_s`.
///
/// For a one-shot source clip the generated duration is
/// `source.duration_s + lag_s + settling_s`. After the delayed driver motion
/// ends, the remaining `settling_s` seconds alternate around the follower
/// baseline with `oscillations` full cycles and successive extrema scaled by
/// `damping`, ending exactly on the baseline. For a looping source clip the
/// generated clip keeps the source duration and looping flag, wraps the
/// delayed source time modulo the duration, and requires `settling_s == 0`
/// because a periodic clip cannot settle to rest at its loop seam.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SecondaryMotionRequest {
    /// New clip id; must be valid and must not collide with an existing clip.
    pub clip: ClipId,
    /// Editable clip display name.
    #[serde(default)]
    pub name: String,
    /// Existing driving clip in the document, left unchanged.
    pub source_clip: ClipId,
    /// Explicit driving skeleton node.
    pub driver: NodeId,
    /// Local channel of `driver` that drives the response.
    pub driver_channel: SecondaryChannel,
    /// Explicit follower skeleton node.
    pub follower: NodeId,
    /// Local channel of `follower` that receives the response.
    pub follower_channel: SecondaryChannel,
    /// Non-negative response delay in seconds. For looping source clips the
    /// delay wraps modulo the source duration.
    pub lag_s: f64,
    /// Dimensionless amplitude gain applied to the delayed driver delta,
    /// `|amplitude| <= MAX_AMPLITUDE_GAIN`. Zero produces no follower track.
    pub amplitude: f64,
    /// Number of full alternating settling cycles after the delayed driver
    /// motion ends, `MIN_FOLLOW_THROUGH_CYCLES..=MAX_FOLLOW_THROUGH_CYCLES`.
    pub oscillations: u32,
    /// Ratio between successive opposing settling extrema; strictly between
    /// `0` and `1` so the tail strictly decays to the follower baseline.
    pub damping: f64,
    /// Non-negative settling tail duration in seconds. Must be zero for a
    /// looping source clip.
    pub settling_s: f64,
}

/// Structured secondary-response authoring failure. Requests are validated
/// before a clip is produced; nothing is partially generated and no document
/// is mutated.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SecondaryMotionError {
    InvalidDocument {
        message: String,
    },
    InvalidClipId {
        clip: ClipId,
    },
    DuplicateClip {
        clip: ClipId,
    },
    UnknownSourceClip {
        clip: ClipId,
    },
    UnknownNode {
        node: NodeId,
    },
    IncompatibleChannels {
        driver: SecondaryChannel,
        follower: SecondaryChannel,
    },
    FollowerChannelAlreadyAnimated {
        node: NodeId,
        channel: SecondaryChannel,
    },
    SettlingOnLoopingSource {
        settling_s: f64,
    },
    NonFiniteParameter {
        parameter: String,
    },
    ParameterOutOfRange {
        parameter: String,
        value: f64,
        min: f64,
        max: f64,
    },
    InvalidOutputDuration {
        duration_s: f64,
    },
    InvalidResult {
        message: String,
    },
}

impl fmt::Display for SecondaryMotionError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidDocument { message } => write!(f, "invalid document: {message}"),
            Self::InvalidClipId { clip } => write!(f, "invalid clip id {clip:?}"),
            Self::DuplicateClip { clip } => write!(f, "clip {clip:?} already exists"),
            Self::UnknownSourceClip { clip } => write!(f, "unknown source clip {clip:?}"),
            Self::UnknownNode { node } => write!(f, "unknown node {node:?}"),
            Self::IncompatibleChannels { driver, follower } => write!(
                f,
                "driver channel {} cannot drive follower channel {}",
                driver.as_str(),
                follower.as_str()
            ),
            Self::FollowerChannelAlreadyAnimated { node, channel } => write!(
                f,
                "follower node {node:?} already animates {} in the source clip",
                channel.as_str()
            ),
            Self::SettlingOnLoopingSource { settling_s } => write!(
                f,
                "looping source clips require settling_s == 0, got {settling_s}"
            ),
            Self::NonFiniteParameter { parameter } => {
                write!(f, "parameter {parameter} must be finite")
            }
            Self::ParameterOutOfRange {
                parameter,
                value,
                min,
                max,
            } => write!(
                f,
                "parameter {parameter} value {value} must be in {min}..={max}"
            ),
            Self::InvalidOutputDuration { duration_s } => write!(
                f,
                "output duration {duration_s} must be in {MIN_DURATION_S}..={MAX_DURATION_S} seconds"
            ),
            Self::InvalidResult { message } => {
                write!(f, "generated clip failed schema validation: {message}")
            }
        }
    }
}

impl std::error::Error for SecondaryMotionError {}

/// Derive a new editable clip with a secondary response from an existing
/// driving clip and return it without modifying `document`.
///
/// The source clip is copied verbatim except for its new id and name and the
/// added follower response channel. All driving tracks, attachment/draw-order/
/// influence/deform tracks, events, mask, duration and looping flag are
/// preserved. If the follower already has a track in the source clip, only its
/// other channel may be emitted; attempting to overwrite an already animated
/// follower channel fails with [`SecondaryMotionError::FollowerChannelAlreadyAnimated`].
/// A driver with no varying keyed motion, or a zero amplitude gain, copies the
/// source clip without adding a follower track.
pub fn generate_secondary_motion_clip(
    document: &AnimDocument,
    request: &SecondaryMotionRequest,
) -> Result<Clip, SecondaryMotionError> {
    validate_document(document).map_err(|error| SecondaryMotionError::InvalidDocument {
        message: error.to_string(),
    })?;
    validate_new_clip_id(document, &request.clip)?;

    let source = document
        .clips
        .iter()
        .find(|clip| clip.id == request.source_clip)
        .ok_or_else(|| SecondaryMotionError::UnknownSourceClip {
            clip: request.source_clip.clone(),
        })?;
    let driver =
        node_by_id(document, &request.driver).ok_or_else(|| SecondaryMotionError::UnknownNode {
            node: request.driver.clone(),
        })?;
    let follower = node_by_id(document, &request.follower).ok_or_else(|| {
        SecondaryMotionError::UnknownNode {
            node: request.follower.clone(),
        }
    })?;
    if request.driver_channel != request.follower_channel {
        return Err(SecondaryMotionError::IncompatibleChannels {
            driver: request.driver_channel,
            follower: request.follower_channel,
        });
    }

    validate_finite("lag_s", request.lag_s)?;
    if request.lag_s < 0.0 {
        return Err(SecondaryMotionError::ParameterOutOfRange {
            parameter: "lag_s".into(),
            value: request.lag_s,
            min: 0.0,
            max: MAX_DURATION_S,
        });
    }
    validate_finite("amplitude", request.amplitude)?;
    if request.amplitude.abs() > MAX_AMPLITUDE_GAIN {
        return Err(SecondaryMotionError::ParameterOutOfRange {
            parameter: "amplitude".into(),
            value: request.amplitude,
            min: -MAX_AMPLITUDE_GAIN,
            max: MAX_AMPLITUDE_GAIN,
        });
    }
    if !(MIN_FOLLOW_THROUGH_CYCLES..=MAX_FOLLOW_THROUGH_CYCLES).contains(&request.oscillations) {
        return Err(SecondaryMotionError::ParameterOutOfRange {
            parameter: "oscillations".into(),
            value: f64::from(request.oscillations),
            min: f64::from(MIN_FOLLOW_THROUGH_CYCLES),
            max: f64::from(MAX_FOLLOW_THROUGH_CYCLES),
        });
    }
    validate_finite("damping", request.damping)?;
    if !(0.0 < request.damping && request.damping < 1.0) {
        return Err(SecondaryMotionError::ParameterOutOfRange {
            parameter: "damping".into(),
            value: request.damping,
            min: 0.0,
            max: 1.0,
        });
    }
    validate_finite("settling_s", request.settling_s)?;
    if request.settling_s < 0.0 {
        return Err(SecondaryMotionError::ParameterOutOfRange {
            parameter: "settling_s".into(),
            value: request.settling_s,
            min: 0.0,
            max: MAX_DURATION_S,
        });
    }
    if source.looping && request.settling_s != 0.0 {
        return Err(SecondaryMotionError::SettlingOnLoopingSource {
            settling_s: request.settling_s,
        });
    }
    let output_duration_s = if source.looping {
        source.duration_s
    } else {
        source.duration_s + request.lag_s + request.settling_s
    };
    if !source.looping && !(MIN_DURATION_S..=MAX_DURATION_S).contains(&output_duration_s) {
        return Err(SecondaryMotionError::InvalidOutputDuration {
            duration_s: output_duration_s,
        });
    }

    let existing_follower_track = source
        .transform_tracks
        .iter()
        .position(|track| track.node == request.follower);
    if let Some(index) = existing_follower_track {
        let track = &source.transform_tracks[index];
        let channel_animated = match request.follower_channel {
            SecondaryChannel::Translation => !track.translation.is_empty(),
            SecondaryChannel::Rotation => !track.rotation.is_empty(),
        };
        if channel_animated {
            return Err(SecondaryMotionError::FollowerChannelAlreadyAnimated {
                node: request.follower.clone(),
                channel: request.follower_channel,
            });
        }
    }

    let driver_track = source
        .transform_tracks
        .iter()
        .find(|track| track.node == request.driver);

    let driver_keys_present = match (driver_track, request.driver_channel) {
        (Some(track), SecondaryChannel::Translation) => !track.translation.is_empty(),
        (Some(track), SecondaryChannel::Rotation) => !track.rotation.is_empty(),
        (None, _) => false,
    };
    let driver_varies = match (driver_track, request.driver_channel) {
        (Some(track), SecondaryChannel::Translation) => track
            .translation
            .windows(2)
            .any(|pair| pair[0].value != pair[1].value),
        (Some(track), SecondaryChannel::Rotation) => track
            .rotation
            .windows(2)
            .any(|pair| pair[0].value != pair[1].value),
        (None, _) => false,
    };

    let mut output = source.clone();
    output.id = request.clip.clone();
    output.name = request.name.clone();

    if !driver_keys_present || !driver_varies || request.amplitude == 0.0 {
        validate_generated_clip(document, &output)?;
        return Ok(output);
    }

    output.duration_s = output_duration_s;
    let source_track = driver_track.expect("presence check confirmed the driver track exists");
    let response_track = match request.follower_channel {
        SecondaryChannel::Rotation => {
            let rotation = derive_rotation_keys(
                source,
                source_track,
                driver,
                follower,
                request,
                output_duration_s,
            );
            NodeTransformTrack {
                node: request.follower.clone(),
                translation: Vec::new(),
                rotation,
                scale: Vec::new(),
                shear: Vec::new(),
            }
        }
        SecondaryChannel::Translation => {
            let translation = derive_translation_keys(
                source,
                source_track,
                driver,
                follower,
                request,
                output_duration_s,
            );
            NodeTransformTrack {
                node: request.follower.clone(),
                translation,
                rotation: Vec::new(),
                scale: Vec::new(),
                shear: Vec::new(),
            }
        }
    };

    match existing_follower_track {
        Some(index) => match request.follower_channel {
            SecondaryChannel::Rotation => {
                output.transform_tracks[index].rotation = response_track.rotation;
            }
            SecondaryChannel::Translation => {
                output.transform_tracks[index].translation = response_track.translation;
            }
        },
        None => output.transform_tracks.push(response_track),
    }

    validate_generated_clip(document, &output)?;
    Ok(output)
}

fn derive_rotation_keys(
    source: &Clip,
    driver_track: &NodeTransformTrack,
    driver: &Node,
    follower: &Node,
    request: &SecondaryMotionRequest,
    output_duration_s: f64,
) -> Vec<ScalarKey> {
    let keys = &driver_track.rotation;
    let driver_base = driver.local.rotation_rad;
    let follower_base = follower.local.rotation_rad;
    let times = response_key_times(
        source,
        keys.iter().map(|key| key.time_s).collect(),
        request,
        output_duration_s,
    );
    let last_interpolation = keys
        .last()
        .expect("driver keys are non-empty")
        .interpolation;
    let active_end_s = source.duration_s + request.lag_s;
    let end_delta =
        request.amplitude * (sample_scalar_channel(keys, source.duration_s) - driver_base);

    times
        .into_iter()
        .map(|time_s| {
            let (value, interpolation) = if !source.looping && time_s < request.lag_s {
                (follower_base, Interpolation::Stepped)
            } else if !source.looping && request.settling_s > 0.0 && time_s > active_end_s {
                let factor = settling_factor(
                    (time_s - active_end_s) / request.settling_s,
                    request.oscillations,
                    request.damping,
                );
                (follower_base + end_delta * factor, last_interpolation)
            } else {
                let source_time_s = if source.looping {
                    (time_s - request.lag_s).rem_euclid(source.duration_s)
                } else {
                    (time_s - request.lag_s).clamp(0.0, source.duration_s)
                };
                let delta =
                    request.amplitude * (sample_scalar_channel(keys, source_time_s) - driver_base);
                let interpolation =
                    if !source.looping && request.settling_s > 0.0 && time_s >= active_end_s {
                        last_interpolation
                    } else {
                        interpolation_at(
                            keys.iter().map(|key| (key.time_s, key.interpolation)),
                            source_time_s,
                        )
                    };
                (follower_base + delta, interpolation)
            };
            ScalarKey {
                time_s,
                value,
                interpolation,
            }
        })
        .collect()
}

fn derive_translation_keys(
    source: &Clip,
    driver_track: &NodeTransformTrack,
    driver: &Node,
    follower: &Node,
    request: &SecondaryMotionRequest,
    output_duration_s: f64,
) -> Vec<Vec2Key> {
    let keys = &driver_track.translation;
    let driver_base = driver.local.translation;
    let follower_base = follower.local.translation;
    let times = response_key_times(
        source,
        keys.iter().map(|key| key.time_s).collect(),
        request,
        output_duration_s,
    );
    let last_interpolation = keys
        .last()
        .expect("driver keys are non-empty")
        .interpolation;
    let active_end_s = source.duration_s + request.lag_s;
    let end_value = sample_vec2_channel(keys, source.duration_s);
    let end_delta = Vec2::new(
        request.amplitude * (end_value.x - driver_base.x),
        request.amplitude * (end_value.y - driver_base.y),
    );

    times
        .into_iter()
        .map(|time_s| {
            let (value, interpolation) = if !source.looping && time_s < request.lag_s {
                (follower_base, Interpolation::Stepped)
            } else if !source.looping && request.settling_s > 0.0 && time_s > active_end_s {
                let factor = settling_factor(
                    (time_s - active_end_s) / request.settling_s,
                    request.oscillations,
                    request.damping,
                );
                (
                    Vec2::new(
                        follower_base.x + end_delta.x * factor,
                        follower_base.y + end_delta.y * factor,
                    ),
                    last_interpolation,
                )
            } else {
                let source_time_s = if source.looping {
                    (time_s - request.lag_s).rem_euclid(source.duration_s)
                } else {
                    (time_s - request.lag_s).clamp(0.0, source.duration_s)
                };
                let driver_value = sample_vec2_channel(keys, source_time_s);
                let delta = Vec2::new(
                    request.amplitude * (driver_value.x - driver_base.x),
                    request.amplitude * (driver_value.y - driver_base.y),
                );
                let interpolation =
                    if !source.looping && request.settling_s > 0.0 && time_s >= active_end_s {
                        last_interpolation
                    } else {
                        interpolation_at(
                            keys.iter().map(|key| (key.time_s, key.interpolation)),
                            source_time_s,
                        )
                    };
                (
                    Vec2::new(follower_base.x + delta.x, follower_base.y + delta.y),
                    interpolation,
                )
            };
            Vec2Key {
                time_s,
                value,
                interpolation,
            }
        })
        .collect()
}

fn response_key_times(
    source: &Clip,
    source_key_times: Vec<f64>,
    request: &SecondaryMotionRequest,
    output_duration_s: f64,
) -> Vec<f64> {
    let mut times = vec![0.0, output_duration_s];
    let duration_s = source.duration_s;
    if source.looping {
        let wrap_time = normalized_time(request.lag_s.rem_euclid(duration_s));
        if wrap_time > 0.0 && wrap_time < output_duration_s {
            times.push(wrap_time);
        }
        for key_time_s in source_key_times {
            let shifted = normalized_time((key_time_s + request.lag_s).rem_euclid(duration_s));
            if shifted > 0.0 && shifted < output_duration_s {
                times.push(shifted);
            }
        }
    } else {
        let active_end_s = duration_s + request.lag_s;
        if request.lag_s > 0.0 && request.lag_s < output_duration_s {
            times.push(request.lag_s);
        }
        for key_time_s in source_key_times {
            let shifted = key_time_s + request.lag_s;
            if shifted > 0.0 && shifted < output_duration_s {
                times.push(normalized_time(shifted));
            }
        }
        if active_end_s > 0.0 && active_end_s < output_duration_s {
            times.push(normalized_time(active_end_s));
        }
        if request.settling_s > 0.0 {
            let steps = 2 * request.oscillations;
            for step in 1..steps {
                let offset_s = request.settling_s * step as f64 / f64::from(steps);
                let time_s = normalized_time(active_end_s + offset_s);
                if time_s > 0.0 && time_s < output_duration_s {
                    times.push(time_s);
                }
            }
        }
    }
    times.sort_by(|left, right| left.total_cmp(right));
    let tolerance = 1e-12_f64.max(duration_s * 1e-12);
    let mut unique: Vec<f64> = Vec::with_capacity(times.len());
    for time_s in times {
        if unique
            .last()
            .is_none_or(|previous| (previous - time_s).abs() > tolerance)
        {
            unique.push(time_s);
        }
    }
    unique
}

fn settling_factor(normalized_time_s: f64, oscillations: u32, damping: f64) -> f64 {
    if normalized_time_s >= 1.0 {
        return 0.0;
    }
    let steps = 2 * oscillations;
    let step = (normalized_time_s * f64::from(steps)).round() as usize;
    if step == 0 {
        return 1.0;
    }
    if step >= steps as usize {
        return 0.0;
    }
    let magnitude = damping.powi(step as i32);
    if step % 2 == 0 { magnitude } else { -magnitude }
}

fn interpolation_at(
    keys: impl Iterator<Item = (f64, Interpolation)>,
    time_s: f64,
) -> Interpolation {
    let mut interpolation = Interpolation::Linear;
    let mut found = false;
    for (key_time_s, key_interpolation) in keys {
        if key_time_s <= time_s {
            interpolation = key_interpolation;
            found = true;
        } else {
            break;
        }
    }
    if found {
        interpolation
    } else {
        Interpolation::Stepped
    }
}

fn normalized_time(time_s: f64) -> f64 {
    if time_s == 0.0 { 0.0 } else { time_s }
}

fn node_by_id<'a>(document: &'a AnimDocument, id: &NodeId) -> Option<&'a Node> {
    document.skeleton.nodes.iter().find(|node| node.id == *id)
}

fn validate_new_clip_id(
    document: &AnimDocument,
    clip: &ClipId,
) -> Result<(), SecondaryMotionError> {
    if !is_valid_id(clip.as_str()) {
        return Err(SecondaryMotionError::InvalidClipId { clip: clip.clone() });
    }
    if document.clips.iter().any(|existing| existing.id == *clip) {
        return Err(SecondaryMotionError::DuplicateClip { clip: clip.clone() });
    }
    Ok(())
}

fn validate_finite(parameter: &str, value: f64) -> Result<(), SecondaryMotionError> {
    if !value.is_finite() {
        return Err(SecondaryMotionError::NonFiniteParameter {
            parameter: parameter.to_owned(),
        });
    }
    Ok(())
}

fn validate_generated_clip(
    document: &AnimDocument,
    clip: &Clip,
) -> Result<(), SecondaryMotionError> {
    let mut candidate = document.clone();
    candidate.clips.push(clip.clone());
    validate_document(&candidate).map_err(|error| SecondaryMotionError::InvalidResult {
        message: error.to_string(),
    })
}
