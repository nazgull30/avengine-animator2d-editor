//! Pure procedural authoring of an editable bounded noise-motion clip from an
//! explicit seed.
//!
//! The generator validates a schema v1 document and explicit node channels,
//! then returns a new editable [`Clip`] that loops. Every authored key is the
//! node's document `local` baseline plus a seeded pseudorandom offset no larger
//! than the requested amplitude, so the whole clip stays inside the requested
//! bounds. The same document, request and seed always produce the same clip;
//! changing only the seed changes the offsets deterministically. The input
//! document is never mutated and no role is inferred from node names.
//!
//! See `README.md` in this crate for the procedural clip contract shared with
//! the breathing, walk-cycle, periodic and other procedural generators.

use avengine_animator_schema::{
    AnimDocument, Clip, ClipId, NodeId, NodeTransformTrack, ScalarKey, Vec2, Vec2Key,
    validate::validate_document,
};
use serde::{Deserialize, Serialize};

use crate::procedural::{
    CubicEasing, MIN_DURATION_S, ProceduralError, node_by_id, validate_duration, validate_finite,
    validate_generated_clip, validate_new_clip_id, validate_rotation_amplitude,
    validate_translation_amplitude,
};

/// Smallest accepted spacing between authored noise keys in seconds.
pub const MIN_NOISE_INTERVAL_S: f64 = MIN_DURATION_S;
/// Largest accepted number of independently seeded channels in one request.
pub const MAX_NOISE_CHANNELS: usize = 64;
/// Largest accepted number of authored keys per channel.
pub const MAX_NOISE_KEYS_PER_CHANNEL: usize = 10_000;

const GOLDEN_GAMMA: u64 = 0x9E37_79B9_7F4A_7C15;
const STREAM_SALT: u64 = 0xD1B5_4A32_D192_ED03;
const TRANSLATION_X_STREAM: u64 = 1;
const TRANSLATION_Y_STREAM: u64 = 2;
const ROTATION_STREAM: u64 = 3;

/// One independently seeded node noise channel.
///
/// Translation adds a seeded offset within `translation_units` (rig units,
/// componentwise magnitude) and rotation adds a seeded offset within
/// `rotation_rad` (radians, magnitude) to `node`'s document `local` baseline.
/// A zero component omits that local channel and keeps the document/pose value
/// through normal schema sampling.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NoiseChannel {
    /// Explicit existing skeleton node; never inferred from its name.
    pub node: NodeId,
    /// Largest local translation offset magnitude, rig units per component.
    pub translation_units: Vec2,
    /// Largest local rotation offset magnitude, radians.
    pub rotation_rad: f64,
}

/// Serializable seeded noise-motion generator request.
///
/// Keys are authored at time `0`, every whole `key_interval_s` inside the
/// open interval and at `duration_s`; the last key repeats the first value so
/// the loop seam is exact. Every key is the node baseline plus a seeded offset
/// in `[-amplitude, amplitude]`, and the fixed smooth cubic easing keeps
/// interpolated values inside the same bounds. The same seed and request
/// reproduce the same clip; independent channels and components use separate
/// seeded streams, so a zero or absent channel never perturbs another one.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NoiseMotionRequest {
    /// New clip id; must be valid and must not collide with an existing clip.
    pub clip: ClipId,
    /// Editable clip display name.
    #[serde(default)]
    pub name: String,
    /// Clip duration in seconds, `MIN_DURATION_S..=MAX_DURATION_S`.
    pub duration_s: f64,
    /// Seed for the deterministic pseudorandom offsets.
    pub seed: u64,
    /// Spacing between authored keys in seconds,
    /// `MIN_NOISE_INTERVAL_S..=duration_s`.
    pub key_interval_s: f64,
    /// Independently seeded channels in deterministic output track order. At
    /// least one channel and at most [`MAX_NOISE_CHANNELS`]; each node may
    /// appear at most once.
    pub channels: Vec<NoiseChannel>,
}

/// Generate an editable looping bounded noise-motion clip and return it without
/// modifying `document`.
///
/// The returned clip is validated against a clone of `document` and uses only
/// schema v1 keys with smooth cubic Bezier interpolation. Every authored key
/// stays within the requested per-component amplitude of the node's document
/// `local` baseline, and the first and last key values are equal so the loop
/// seam repeats exactly. Code callers insert the returned clip themselves.
pub fn generate_noise_motion_clip(
    document: &AnimDocument,
    request: &NoiseMotionRequest,
) -> Result<Clip, ProceduralError> {
    validate_document(document).map_err(|error| ProceduralError::InvalidDocument {
        message: error.to_string(),
    })?;
    validate_new_clip_id(document, &request.clip)?;
    validate_duration(request.duration_s)?;
    validate_finite("key_interval_s", request.key_interval_s)?;
    if !(MIN_NOISE_INTERVAL_S..=request.duration_s).contains(&request.key_interval_s) {
        return Err(ProceduralError::InvalidKeyInterval {
            key_interval_s: request.key_interval_s,
            duration_s: request.duration_s,
        });
    }

    if request.channels.is_empty() {
        return Err(ProceduralError::EmptyChannels);
    }
    if request.channels.len() > MAX_NOISE_CHANNELS {
        return Err(ProceduralError::TooManyChannels {
            channels: request.channels.len(),
            max: MAX_NOISE_CHANNELS,
        });
    }
    for (index, channel) in request.channels.iter().enumerate() {
        if node_by_id(document, &channel.node).is_none() {
            return Err(ProceduralError::UnknownNode {
                node: channel.node.clone(),
            });
        }
        if request.channels[..index]
            .iter()
            .any(|existing| existing.node == channel.node)
        {
            return Err(ProceduralError::DuplicateChannelNode {
                node: channel.node.clone(),
            });
        }
        validate_translation_amplitude(
            &format!("channels[{index}].translation_units"),
            channel.translation_units,
        )?;
        validate_rotation_amplitude(
            &format!("channels[{index}].rotation_rad"),
            channel.rotation_rad,
        )?;
    }

    let key_times = noise_key_times(request.duration_s, request.key_interval_s)?;
    let interpolation = CubicEasing::SMOOTH.interpolation();
    let mut transform_tracks = Vec::with_capacity(request.channels.len());
    for (index, channel) in request.channels.iter().enumerate() {
        let node = node_by_id(document, &channel.node)
            .expect("channel validation confirmed the node exists");
        let base = node.local;

        let translation = if channel.translation_units == Vec2::ZERO {
            Vec::new()
        } else {
            let x_values = noise_series(request.seed, index, TRANSLATION_X_STREAM, key_times.len());
            let y_values = noise_series(request.seed, index, TRANSLATION_Y_STREAM, key_times.len());
            key_times
                .iter()
                .zip(x_values)
                .zip(y_values)
                .map(|((&time_s, x), y)| Vec2Key {
                    time_s,
                    value: Vec2::new(
                        base.translation.x + channel.translation_units.x * x,
                        base.translation.y + channel.translation_units.y * y,
                    ),
                    interpolation,
                })
                .collect()
        };

        let rotation = if channel.rotation_rad == 0.0 {
            Vec::new()
        } else {
            let values = noise_series(request.seed, index, ROTATION_STREAM, key_times.len());
            key_times
                .iter()
                .zip(values)
                .map(|(&time_s, value)| ScalarKey {
                    time_s,
                    value: base.rotation_rad + channel.rotation_rad * value,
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

/// Author one key at `0`, every whole interval inside the open duration and at
/// `duration`, rejecting requests that would exceed the key cap.
pub(crate) fn noise_key_times(duration_s: f64, key_interval_s: f64) -> Result<Vec<f64>, ProceduralError> {
    let mut times = Vec::new();
    times.push(0.0);
    let mut step = 1_u64;
    loop {
        let time_s = step as f64 * key_interval_s;
        if time_s >= duration_s {
            break;
        }
        if times.len() >= MAX_NOISE_KEYS_PER_CHANNEL {
            return Err(ProceduralError::TooManyKeys {
                keys: times.len() + 1,
                max: MAX_NOISE_KEYS_PER_CHANNEL,
            });
        }
        times.push(time_s);
        step += 1;
    }
    times.push(duration_s);
    if times.len() > MAX_NOISE_KEYS_PER_CHANNEL {
        return Err(ProceduralError::TooManyKeys {
            keys: times.len(),
            max: MAX_NOISE_KEYS_PER_CHANNEL,
        });
    }
    Ok(times)
}

/// Seeded offsets in `[-1, 1)` for each key; the last repeats the first so the
/// loop seam is exact.
pub(crate) fn noise_series(seed: u64, channel_index: usize, stream: u64, count: usize) -> Vec<f64> {
    let mut state = stream_state(seed, channel_index, stream);
    let mut values: Vec<f64> = (0..count).map(|_| signed_unit(&mut state)).collect();
    if let Some(first) = values.first().copied()
        && let Some(last) = values.last_mut()
    {
        *last = first;
    }
    values
}

/// Derive an independent stream state from the seed, channel and component.
pub(crate) fn stream_state(seed: u64, channel_index: usize, stream: u64) -> u64 {
    seed ^ GOLDEN_GAMMA
        .wrapping_mul(channel_index as u64 + 1)
        .wrapping_add(STREAM_SALT.wrapping_mul(stream))
}

/// SplitMix64 step; small, deterministic and dependency-free.
fn splitmix64(state: &mut u64) -> u64 {
    *state = state.wrapping_add(GOLDEN_GAMMA);
    let mut z = *state;
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    z ^ (z >> 31)
}

/// Map one pseudorandom word to a finite value in `[-1, 1)`.
fn signed_unit(state: &mut u64) -> f64 {
    let unit = (splitmix64(state) >> 11) as f64 / (1_u64 << 53) as f64;
    unit * 2.0 - 1.0
}
