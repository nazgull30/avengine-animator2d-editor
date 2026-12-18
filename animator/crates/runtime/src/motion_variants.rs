//! Distinct deterministic motion variants of one clip that keep an evaluated
//! support point planted.
//!
//! A variant is a sampling overlay, not a new clip: it adds seeded local noise
//! offsets to explicitly bound channels, evaluates the pose, and then removes
//! the resulting world-space support error by translating the whole sampled
//! pose rigidly. The base clip, its duration and its authored keys stay
//! untouched, so every variant keeps the base clip's duration and the base
//! clip's evaluated support position, including under animated parent motion.
//!
//! Offsets are authored on the same key grid as the noise-motion generator and
//! replayed with a bounded smoothstep interpolation, so the same document and
//! request always produce the same variants. Derived per-variant seeds are
//! distinct, and generation rejects a request whose variants would evaluate to
//! an identical pose.

use std::collections::HashSet;
use std::fmt;

use avengine_animator_schema::{
    AnimDocument, Clip, ClipId, Interpolation, NodeId, NodeTransformTrack, PoseId, ScalarKey,
    SkinId, Transform2d, Vec2, Vec2Key, validate::validate_document,
};
use serde::{Deserialize, Serialize};

use crate::contact_drift::{is_descendant_or_self, node_point, node_world, relative_point};
use crate::noise_motion::{
    MAX_NOISE_CHANNELS, MIN_NOISE_INTERVAL_S, NoiseChannel, noise_key_times, noise_series,
    stream_state,
};
use crate::procedural::{
    ProceduralError, node_by_id, validate_rotation_amplitude, validate_translation_amplitude,
};
use crate::{Affine2, Sample, SampleError, SampleRequest, sample};

/// Largest accepted number of variants in one request.
pub const MAX_MOTION_VARIANTS: usize = 16;
/// Smallest accepted support-drift verification grid size.
pub const MIN_VARIANT_SAMPLES: usize = 2;
/// Largest accepted support-drift verification grid size.
pub const MAX_VARIANT_SAMPLES: usize = 4096;

/// Stream selector for the per-variant seed, kept apart from the component
/// streams the noise-motion generator uses.
const VARIANT_STREAM: u64 = 0x7F4A_7C15_9E37_79B9;

/// Support point held at its base-clip position by every variant.
///
/// The point is the node's evaluated world matrix applied to `local`, or the
/// same point expressed in `target`'s frame when a moving target node is
/// named. A zero `local` holds the node origin.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SupportPoint {
    /// Existing node whose local frame carries the offset.
    pub node: NodeId,
    /// Offset in rig units in `node`'s local frame.
    #[serde(default)]
    pub local: Vec2,
    /// Optional moving frame the support point is measured in.
    #[serde(default)]
    pub target: Option<NodeId>,
}

/// Serializable motion-variants request.
///
/// `count` variants are generated from `seed`; every variant shares the base
/// clip's duration and support point and differs from the others in its seeded
/// channel offsets. Offsets are keyed at `0`, every whole `key_interval_s`
/// inside the open interval and at the clip duration. `sample_count` controls
/// the verification grid used by [`MotionVariant::support_drift`].
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MotionVariantsRequest {
    /// Base clip the variants build on; it is never modified.
    pub clip: ClipId,
    /// Optional named pose applied before the clip overlay.
    #[serde(default)]
    pub pose: Option<PoseId>,
    /// Active skin used when sampling.
    pub skin: SkinId,
    /// Seed for the deterministic per-variant offsets.
    pub seed: u64,
    /// Number of variants, `1..=MAX_MOTION_VARIANTS`.
    pub count: usize,
    /// Spacing between authored offset keys in seconds,
    /// `MIN_NOISE_INTERVAL_S..=duration_s`.
    pub key_interval_s: f64,
    /// Independently seeded channels in deterministic output order. Each node
    /// may appear once and at least one component must be non-zero.
    pub channels: Vec<NoiseChannel>,
    /// Evaluated support point every variant keeps at its base position.
    pub support: SupportPoint,
    /// Verification grid size, `MIN_VARIANT_SAMPLES..=MAX_VARIANT_SAMPLES`.
    pub sample_count: usize,
}

/// Effective seeded offsets of one channel at the shared offset key times.
///
/// Values are already scaled by the channel amplitudes and are therefore rig
/// units for `translation_*` and radians for `rotation`, which keeps identical
/// offsets equivalent to identical evaluated channel poses.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VariantChannelOffsets {
    pub translation_x: Vec<f64>,
    pub translation_y: Vec<f64>,
    pub rotation: Vec<f64>,
}

/// One deterministic variant of the base clip.
///
/// The variant samples the base clip and applies its offsets as an overlay; the
/// authored document and clip keys are never mutated.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MotionVariant {
    /// Zero-based position in the generated list.
    pub index: usize,
    /// Per-variant seed derived from the request seed and `index`.
    pub seed: u64,
    /// Base clip this variant overlays.
    pub clip: ClipId,
    #[serde(default)]
    pub pose: Option<PoseId>,
    pub skin: SkinId,
    pub support: SupportPoint,
    /// Base clip duration in seconds, preserved unchanged.
    pub duration_s: f64,
    /// Verification grid size used by [`Self::support_drift`].
    pub sample_count: usize,
    /// Shared offset key times in seconds.
    pub key_times: Vec<f64>,
    /// Channels copied from the request in output order.
    pub channels: Vec<NoiseChannel>,
    /// Effective offsets matching `channels` one-to-one.
    pub offsets: Vec<VariantChannelOffsets>,
}

/// Maximum world-space support error of one variant over its verification grid.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SupportDrift {
    /// Number of grid times that were measured.
    pub samples: usize,
    /// Largest support distance between the variant and the base clip.
    pub max_drift_units: f64,
    /// Grid time of the largest distance.
    pub max_drift_time_s: f64,
}

/// Invalid motion-variants request or sampling failure.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum MotionVariantError {
    /// Document validation failed before any variant was built.
    InvalidDocument {
        message: String,
    },
    /// Reused procedural validation rejected the request.
    Procedural {
        error: ProceduralError,
    },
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
    InvalidVariantCount {
        count: usize,
        max: usize,
    },
    InvalidSampleCount {
        samples: usize,
        min: usize,
        max: usize,
    },
    UnknownSupportNode {
        node: NodeId,
    },
    UnknownSupportTarget {
        node: NodeId,
    },
    /// Every channel amplitude was zero, so no variant could differ.
    NoEffectiveChannels,
    /// A derived seed produced offsets identical to an earlier variant.
    DegenerateVariant {
        index: usize,
    },
    InvalidTime {
        time_s: f64,
    },
    NonFiniteCorrection {
        node: NodeId,
    },
    Sampling {
        error: SampleError,
    },
    /// A bake named a variant index outside the generated list.
    UnknownVariant {
        index: usize,
        count: usize,
    },
    /// A bake requested an `fps` outside `1..=MAX_VARIANT_BAKE_FPS`.
    InvalidBakeFps {
        fps: u32,
    },
    /// The bake interval is not finite, inverted or outside the clip.
    InvalidBakeInterval {
        start_s: f64,
        end_s: f64,
        duration_s: f64,
    },
    /// An enabled constraint still changes this clip, so sampled locals
    /// cannot be re-authored as plain keys without double-applying it.
    ActiveConstraints {
        clip: ClipId,
    },
    /// The bake would exceed the transform-key budget.
    KeyBudgetExceeded {
        keys: usize,
        max: usize,
    },
}

impl fmt::Display for MotionVariantError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidDocument { message } => write!(f, "invalid document: {message}"),
            Self::Procedural { error } => write!(f, "invalid motion-variants request: {error}"),
            Self::UnknownClip { clip } => write!(f, "unknown base clip {clip:?}"),
            Self::UnknownSkin { skin } => write!(f, "unknown skin {skin:?}"),
            Self::UnknownPose { pose } => write!(f, "unknown pose {pose:?}"),
            Self::InvalidDuration { clip, duration_s } => {
                write!(f, "base clip {clip:?} has invalid duration {duration_s}")
            }
            Self::InvalidVariantCount { count, max } => {
                write!(f, "variant count {count} is outside 1..={max}")
            }
            Self::InvalidSampleCount { samples, min, max } => {
                write!(f, "sample count {samples} is outside {min}..={max}")
            }
            Self::UnknownSupportNode { node } => {
                write!(f, "support point references unknown node {node:?}")
            }
            Self::UnknownSupportTarget { node } => {
                write!(f, "support frame references unknown target node {node:?}")
            }
            Self::NoEffectiveChannels => {
                write!(f, "every motion-variant channel amplitude is zero")
            }
            Self::DegenerateVariant { index } => {
                write!(f, "variant {index} reproduces an earlier variant's pose")
            }
            Self::InvalidTime { time_s } => {
                write!(f, "motion-variant sample time must be finite, got {time_s}")
            }
            Self::NonFiniteCorrection { node } => {
                write!(
                    f,
                    "motion-variant support correction for {node:?} is not finite"
                )
            }
            Self::Sampling { error } => write!(f, "sampling failed: {error}"),
            Self::UnknownVariant { index, count } => {
                write!(f, "variant index {index} is outside 0..{count}")
            }
            Self::InvalidBakeFps { fps } => write!(
                f,
                "variant bake fps must be within 1..={MAX_VARIANT_BAKE_FPS}, got {fps}"
            ),
            Self::InvalidBakeInterval {
                start_s,
                end_s,
                duration_s,
            } => write!(
                f,
                "variant bake interval {start_s}..{end_s} must be finite, non-negative, increasing and inside 0..={duration_s}"
            ),
            Self::ActiveConstraints { clip } => write!(
                f,
                "variant bake of clip {clip:?} requires no active constraint; disable it or bake a constraint-free clip"
            ),
            Self::KeyBudgetExceeded { keys, max } => write!(
                f,
                "variant bake would produce more than {max} transform keys, got {keys}"
            ),
        }
    }
}

impl std::error::Error for MotionVariantError {}

impl From<ProceduralError> for MotionVariantError {
    fn from(value: ProceduralError) -> Self {
        Self::Procedural { error: value }
    }
}

impl From<SampleError> for MotionVariantError {
    fn from(value: SampleError) -> Self {
        Self::Sampling { error: value }
    }
}

/// Validate a request and build `count` distinct deterministic variants.
///
/// The document is never mutated and no clip is authored. Every returned
/// variant keeps the base clip's duration and, at every sampled time, the base
/// clip's evaluated support position; the variants differ from each other and
/// from the base pose through their seeded channel offsets.
pub fn generate_motion_variants(
    document: &AnimDocument,
    request: &MotionVariantsRequest,
) -> Result<Vec<MotionVariant>, MotionVariantError> {
    validate_document(document).map_err(|error| MotionVariantError::InvalidDocument {
        message: error.to_string(),
    })?;
    let clip = document
        .clips
        .iter()
        .find(|clip| clip.id == request.clip)
        .ok_or_else(|| MotionVariantError::UnknownClip {
            clip: request.clip.clone(),
        })?;
    if !clip.duration_s.is_finite() || clip.duration_s <= 0.0 {
        return Err(MotionVariantError::InvalidDuration {
            clip: request.clip.clone(),
            duration_s: clip.duration_s,
        });
    }
    if !document.skins.iter().any(|skin| skin.id == request.skin) {
        return Err(MotionVariantError::UnknownSkin {
            skin: request.skin.clone(),
        });
    }
    if let Some(pose) = &request.pose
        && !document.poses.iter().any(|item| &item.id == pose)
    {
        return Err(MotionVariantError::UnknownPose { pose: pose.clone() });
    }
    if request.count == 0 || request.count > MAX_MOTION_VARIANTS {
        return Err(MotionVariantError::InvalidVariantCount {
            count: request.count,
            max: MAX_MOTION_VARIANTS,
        });
    }
    if !(MIN_VARIANT_SAMPLES..=MAX_VARIANT_SAMPLES).contains(&request.sample_count) {
        return Err(MotionVariantError::InvalidSampleCount {
            samples: request.sample_count,
            min: MIN_VARIANT_SAMPLES,
            max: MAX_VARIANT_SAMPLES,
        });
    }
    validate_channels(document, &request.channels)?;
    if !request
        .channels
        .iter()
        .any(|channel| channel.translation_units != Vec2::ZERO || channel.rotation_rad != 0.0)
    {
        return Err(MotionVariantError::NoEffectiveChannels);
    }

    if !request.key_interval_s.is_finite() {
        return Err(ProceduralError::NonFiniteParameter {
            parameter: "key_interval_s".to_owned(),
        }
        .into());
    }
    if !(MIN_NOISE_INTERVAL_S..=clip.duration_s).contains(&request.key_interval_s) {
        return Err(ProceduralError::InvalidKeyInterval {
            key_interval_s: request.key_interval_s,
            duration_s: clip.duration_s,
        }
        .into());
    }

    let key_times = noise_key_times(clip.duration_s, request.key_interval_s)?;

    if node_by_id(document, &request.support.node).is_none() {
        return Err(MotionVariantError::UnknownSupportNode {
            node: request.support.node.clone(),
        });
    }
    if let Some(target) = &request.support.target
        && node_by_id(document, target).is_none()
    {
        return Err(MotionVariantError::UnknownSupportTarget {
            node: target.clone(),
        });
    }
    if !request.support.local.x.is_finite() || !request.support.local.y.is_finite() {
        return Err(ProceduralError::NonFiniteParameter {
            parameter: "support.local".to_owned(),
        }
        .into());
    }

    let mut variants: Vec<MotionVariant> = Vec::with_capacity(request.count);
    for index in 0..request.count {
        let seed = stream_state(request.seed, index, VARIANT_STREAM);
        let offsets: Vec<VariantChannelOffsets> = request
            .channels
            .iter()
            .enumerate()
            .map(|(channel_index, channel)| VariantChannelOffsets {
                translation_x: scaled_series(
                    seed,
                    channel_index,
                    1,
                    channel.translation_units.x,
                    key_times.len(),
                ),
                translation_y: scaled_series(
                    seed,
                    channel_index,
                    2,
                    channel.translation_units.y,
                    key_times.len(),
                ),
                rotation: scaled_series(
                    seed,
                    channel_index,
                    3,
                    channel.rotation_rad,
                    key_times.len(),
                ),
            })
            .collect();
        if variants.iter().any(|existing| existing.offsets == offsets) {
            return Err(MotionVariantError::DegenerateVariant { index });
        }
        variants.push(MotionVariant {
            index,
            seed,
            clip: request.clip.clone(),
            pose: request.pose.clone(),
            skin: request.skin.clone(),
            support: request.support.clone(),
            duration_s: clip.duration_s,
            sample_count: request.sample_count,
            key_times: key_times.clone(),
            channels: request.channels.clone(),
            offsets,
        });
    }
    Ok(variants)
}

/// Validate the explicit channel bindings and reuse the procedural amplitude
/// and interval checks so both generators reject the same requests.
fn validate_channels(
    document: &AnimDocument,
    channels: &[NoiseChannel],
) -> Result<(), MotionVariantError> {
    if channels.is_empty() {
        return Err(ProceduralError::EmptyChannels.into());
    }
    if channels.len() > MAX_NOISE_CHANNELS {
        return Err(ProceduralError::TooManyChannels {
            channels: channels.len(),
            max: MAX_NOISE_CHANNELS,
        }
        .into());
    }
    for (index, channel) in channels.iter().enumerate() {
        if node_by_id(document, &channel.node).is_none() {
            return Err(ProceduralError::UnknownNode {
                node: channel.node.clone(),
            }
            .into());
        }
        if channels[..index]
            .iter()
            .any(|existing| existing.node == channel.node)
        {
            return Err(ProceduralError::DuplicateChannelNode {
                node: channel.node.clone(),
            }
            .into());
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
    Ok(())
}

/// Amplitude-scaled seeded offsets, so equal offset lists mean equal poses.
fn scaled_series(
    seed: u64,
    channel_index: usize,
    stream: u64,
    amplitude: f64,
    count: usize,
) -> Vec<f64> {
    if amplitude == 0.0 {
        return vec![0.0; count];
    }
    noise_series(seed, channel_index, stream, count)
        .into_iter()
        .map(|value| value * amplitude)
        .collect()
}

/// Replay a keyed offset at arbitrary clip time with a bounded smoothstep, so
/// interpolated offsets stay between their keys.
fn offset_at(values: &[f64], key_times: &[f64], time_s: f64) -> f64 {
    debug_assert_eq!(values.len(), key_times.len());
    let last = key_times.len().saturating_sub(1);
    if values.is_empty() {
        return 0.0;
    }
    if time_s <= key_times[0] {
        return values[0];
    }
    if time_s >= key_times[last] {
        return values[last];
    }
    let upper = key_times.partition_point(|&key| key <= time_s);
    let index = upper.saturating_sub(1).min(last.saturating_sub(1));
    let span = key_times[index + 1] - key_times[index];
    let fraction = if span > 0.0 {
        (time_s - key_times[index]) / span
    } else {
        0.0
    };
    let eased = fraction * fraction * (3.0 - 2.0 * fraction);
    values[index] + (values[index + 1] - values[index]) * eased
}

/// Support point in document space.
fn support_world_point(
    support: &SupportPoint,
    document: &AnimDocument,
    sample: &Sample,
) -> Result<Vec2, MotionVariantError> {
    let index = document
        .skeleton
        .nodes
        .iter()
        .position(|node| node.id == support.node)
        .ok_or_else(|| MotionVariantError::UnknownSupportNode {
            node: support.node.clone(),
        })?;
    Ok(node_point(sample, &support.node, index, support.local))
}

/// Support point in the request's measured frame: the world point without a
/// target, otherwise the same point expressed in the moving target's frame.
fn support_frame_point(
    support: &SupportPoint,
    document: &AnimDocument,
    sample: &Sample,
) -> Result<Vec2, MotionVariantError> {
    let point = support_world_point(support, document, sample)?;
    match &support.target {
        Some(target) => {
            let target_index = document
                .skeleton
                .nodes
                .iter()
                .position(|node| &node.id == target)
                .ok_or_else(|| MotionVariantError::UnknownSupportTarget {
                    node: target.clone(),
                })?;
            Ok(relative_point(
                node_world(sample, target, target_index),
                point,
            ))
        }
        None => Ok(point),
    }
}

impl MotionVariant {
    /// Verification grid of `sample_count` times spanning `[0, duration_s]`.
    #[must_use]
    pub fn sample_times(&self) -> Vec<f64> {
        let count = self.sample_count.max(MIN_VARIANT_SAMPLES);
        let last = count - 1;
        (0..count)
            .map(|index| self.duration_s * index as f64 / last as f64)
            .collect()
    }

    /// Base clip sample at `time_s` with this variant's offsets and support
    /// correction applied.
    pub fn sample_at(
        &self,
        document: &AnimDocument,
        time_s: f64,
    ) -> Result<Sample, MotionVariantError> {
        let (_, adjusted, _) = self.base_and_adjusted(document, time_s)?;
        Ok(adjusted)
    }

    /// `(base, variant)` support points at `time_s`, in the measured frame.
    pub fn support_points(
        &self,
        document: &AnimDocument,
        time_s: f64,
    ) -> Result<(Vec2, Vec2), MotionVariantError> {
        let (base, adjusted, _) = self.base_and_adjusted(document, time_s)?;
        Ok((
            support_frame_point(&self.support, document, &base)?,
            support_frame_point(&self.support, document, &adjusted)?,
        ))
    }

    /// Largest world-space support error against the base clip over the
    /// verification grid. Distinct variants keep this at floating-point noise.
    pub fn support_drift(
        &self,
        document: &AnimDocument,
    ) -> Result<SupportDrift, MotionVariantError> {
        let times = self.sample_times();
        let mut max_drift_units = 0.0_f64;
        let mut max_drift_time_s = 0.0_f64;
        for time_s in &times {
            let (base_point, variant_point) = self.support_points(document, *time_s)?;
            let drift = (variant_point.x - base_point.x).hypot(variant_point.y - base_point.y);
            if drift > max_drift_units {
                max_drift_units = drift;
                max_drift_time_s = *time_s;
            }
        }
        Ok(SupportDrift {
            samples: times.len(),
            max_drift_units,
            max_drift_time_s,
        })
    }

    /// Local transform of every node at `time_s` with this variant's offsets
    /// and support correction folded into the root translation, exactly as a
    /// bake writes them. The document is never mutated.
    pub fn baked_locals_at(
        &self,
        document: &AnimDocument,
        time_s: f64,
    ) -> Result<(Vec<(NodeId, Transform2d)>, Vec2), MotionVariantError> {
        let (_, adjusted, delta) = self.base_and_adjusted(document, time_s)?;
        let roots: HashSet<NodeId> = document
            .skeleton
            .nodes
            .iter()
            .filter(|node| node.parent.is_none())
            .map(|node| node.id.clone())
            .collect();
        let locals = adjusted
            .nodes
            .iter()
            .map(|node| {
                let mut local = node.local;
                if roots.contains(&node.id) {
                    local.translation.x += delta.x;
                    local.translation.y += delta.y;
                }
                (node.id.clone(), local)
            })
            .collect();
        Ok((locals, delta))
    }

    fn base_sample(
        &self,
        document: &AnimDocument,
        time_s: f64,
    ) -> Result<Sample, MotionVariantError> {
        if !time_s.is_finite() {
            return Err(MotionVariantError::InvalidTime { time_s });
        }
        sample(
            document,
            &SampleRequest {
                clip: Some(self.clip.clone()),
                pose: self.pose.clone(),
                skin: self.skin.clone(),
                time_s,
            },
        )
        .map_err(MotionVariantError::from)
    }

    /// Base sample and its corrected variant, both at `time_s`.
    fn base_and_adjusted(
        &self,
        document: &AnimDocument,
        time_s: f64,
    ) -> Result<(Sample, Sample, Vec2), MotionVariantError> {
        let base = self.base_sample(document, time_s)?;
        let mut adjusted = base.clone();

        let mut touched: HashSet<NodeId> = HashSet::new();
        for (channel, offsets) in self.channels.iter().zip(&self.offsets) {
            let index = adjusted
                .nodes
                .iter()
                .position(|node| node.id == channel.node)
                .ok_or_else(|| MotionVariantError::UnknownSupportNode {
                    node: channel.node.clone(),
                })?;
            let local = &mut adjusted.nodes[index].local;
            local.translation.x += offset_at(&offsets.translation_x, &self.key_times, time_s);
            local.translation.y += offset_at(&offsets.translation_y, &self.key_times, time_s);
            local.rotation_rad += offset_at(&offsets.rotation, &self.key_times, time_s);
            touched.insert(channel.node.clone());
        }

        // Recompose only the offset nodes and their descendants, so any branch
        // the variant does not touch keeps its shared-sampler world matrix.
        if !touched.is_empty() {
            for index in 0..adjusted.nodes.len() {
                let id = adjusted.nodes[index].id.clone();
                let dirty = touched
                    .iter()
                    .any(|root| is_descendant_or_self(document, &id, root));
                if !dirty {
                    continue;
                }
                let local_world = Affine2::from_transform(adjusted.nodes[index].local);
                let world = match adjusted.nodes[index].parent.clone() {
                    Some(parent) => {
                        let parent_world = adjusted
                            .nodes
                            .iter()
                            .find(|node| node.id == parent)
                            .ok_or_else(|| MotionVariantError::UnknownSupportNode {
                                node: parent.clone(),
                            })?
                            .world;
                        parent_world.mul(local_world)
                    }
                    None => local_world,
                };
                adjusted.nodes[index].world = world;
            }
        }

        // Hold the support point at its base-clip world position. A rigid
        // world translation of the whole sampled pose is the exact correction,
        // including when the support's parents are animated.
        let base_point = support_world_point(&self.support, document, &base)?;
        let variant_point = support_world_point(&self.support, document, &adjusted)?;
        let delta = Vec2::new(
            base_point.x - variant_point.x,
            base_point.y - variant_point.y,
        );
        if !delta.x.is_finite() || !delta.y.is_finite() {
            return Err(MotionVariantError::NonFiniteCorrection {
                node: self.support.node.clone(),
            });
        }
        if delta.x != 0.0 || delta.y != 0.0 {
            for node in &mut adjusted.nodes {
                node.world.tx += delta.x;
                node.world.ty += delta.y;
            }
            for slot in &mut adjusted.slots {
                if let Some(world) = slot.attachment_world.as_mut() {
                    world.tx += delta.x;
                    world.ty += delta.y;
                }
            }
            for drawable in &mut adjusted.drawables {
                drawable.attachment_world.tx += delta.x;
                drawable.attachment_world.ty += delta.y;
            }
            for clipped in &mut adjusted.slot_clips {
                for point in &mut clipped.polygon {
                    point.x += delta.x;
                    point.y += delta.y;
                }
            }
        }

        Ok((base, adjusted, delta))
    }
}

/// Largest accepted `fps` when baking a motion-variant interval.
pub const MAX_VARIANT_BAKE_FPS: u32 = 120;

/// Upper bound on transform keys produced by one motion-variant bake.
pub const MAX_VARIANT_BAKE_KEYS: usize = 12_000;

/// Result of baking one motion variant interval into ordinary clip keys.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BakedMotionVariant {
    /// Clip whose selected interval now carries the variant's local keys.
    pub clip: Clip,
    /// Zero-based variant index that was baked.
    pub variant: usize,
    /// Transform keys present before baking.
    pub keys_before: usize,
    /// Transform keys present after baking.
    pub keys_after: usize,
    /// Number of frame times written inside the interval.
    pub frames: usize,
}

/// Bake `variant_index` of `request` into `start_s..=end_s` of its base clip.
///
/// The variant is regenerated from the same document and request, so a preview
/// and a bake of the same request always describe one deterministic overlay.
/// The selected interval is re-authored as `linear` local transform keys on
/// integer `1 / fps` frames for every node the overlay offsets and, when the
/// rigid support correction is non-zero, for every root node. Keys strictly
/// outside the interval keep their authored time, value and interpolation, and
/// the base document and every other clip stay untouched.
pub fn bake_motion_variant_interval(
    document: &AnimDocument,
    request: &MotionVariantsRequest,
    variant_index: usize,
    start_s: f64,
    end_s: f64,
    fps: u32,
) -> Result<BakedMotionVariant, MotionVariantError> {
    if fps == 0 || fps > MAX_VARIANT_BAKE_FPS {
        return Err(MotionVariantError::InvalidBakeFps { fps });
    }
    let variants = generate_motion_variants(document, request)?;
    let variant = variants
        .get(variant_index)
        .ok_or_else(|| MotionVariantError::UnknownVariant {
            index: variant_index,
            count: variants.len(),
        })?;
    let clip_index = document
        .clips
        .iter()
        .position(|clip| clip.id == request.clip)
        .ok_or_else(|| MotionVariantError::UnknownClip {
            clip: request.clip.clone(),
        })?;
    let clip = &document.clips[clip_index];
    if !start_s.is_finite()
        || !end_s.is_finite()
        || start_s < 0.0
        || start_s >= end_s
        || end_s > clip.duration_s
    {
        return Err(MotionVariantError::InvalidBakeInterval {
            start_s,
            end_s,
            duration_s: clip.duration_s,
        });
    }
    let active_constraint = document.constraints.iter().any(|constraint| {
        constraint.enabled
            && (constraint.blend != 0.0
                || clip
                    .influence_tracks
                    .iter()
                    .any(|track| track.constraint == constraint.id))
    });
    if active_constraint {
        return Err(MotionVariantError::ActiveConstraints {
            clip: request.clip.clone(),
        });
    }

    let roots: HashSet<NodeId> = document
        .skeleton
        .nodes
        .iter()
        .filter(|node| node.parent.is_none())
        .map(|node| node.id.clone())
        .collect();
    let frames = variant_bake_times(start_s, end_s, fps);
    let mut solved: Vec<(f64, Vec<(NodeId, Transform2d)>, bool)> =
        Vec::with_capacity(frames.len());
    for time_s in frames {
        let (locals, delta) = variant.baked_locals_at(document, time_s)?;
        solved.push((time_s, locals, delta.x != 0.0 || delta.y != 0.0));
    }

    let mut affected: HashSet<NodeId> = variant
        .channels
        .iter()
        .map(|channel| channel.node.clone())
        .collect();
    if solved.iter().any(|(_, _, shifted)| *shifted) {
        affected.extend(roots.iter().cloned());
    }

    let keys_before = clip_key_count(clip);
    let mut baked = clip.clone();
    for node in &affected {
        let mut values: Vec<(f64, Transform2d)> = Vec::with_capacity(solved.len());
        for (time_s, locals, _) in &solved {
            let local = locals
                .iter()
                .find(|(id, _)| id == node)
                .map(|(_, local)| *local)
                .ok_or_else(|| MotionVariantError::UnknownSupportNode { node: node.clone() })?;
            values.push((*time_s, local));
        }
        write_variant_track(
            &mut baked,
            node,
            start_s,
            end_s,
            &values,
            document
                .skeleton
                .nodes
                .iter()
                .find(|entry| &entry.id == node)
                .map_or(Vec2::ZERO, |entry| entry.local.shear),
        );
    }
    let keys_after = clip_key_count(&baked);
    if keys_after > MAX_VARIANT_BAKE_KEYS {
        return Err(MotionVariantError::KeyBudgetExceeded {
            keys: keys_after,
            max: MAX_VARIANT_BAKE_KEYS,
        });
    }

    Ok(BakedMotionVariant {
        clip: baked,
        variant: variant_index,
        keys_before,
        keys_after,
        frames: solved.len(),
    })
}

/// Clip-local bake frame times, ending exactly at `end_s`.
fn variant_bake_times(start_s: f64, end_s: f64, fps: u32) -> Vec<f64> {
    let span = (end_s - start_s) * f64::from(fps);
    let intervals = span.ceil().max(1.0) as usize;
    let mut times: Vec<f64> = Vec::with_capacity(intervals + 1);
    for index in 0..=intervals {
        let time_s = (start_s + index as f64 / f64::from(fps)).min(end_s);
        if times.last().is_none_or(|last| time_s > *last) {
            times.push(time_s);
        }
    }
    if let Some(last) = times.last_mut()
        && *last < end_s
    {
        *last = end_s;
    }
    times
}

fn clip_key_count(clip: &Clip) -> usize {
    clip.transform_tracks
        .iter()
        .map(|track| {
            track.translation.len()
                + track.rotation.len()
                + track.scale.len()
                + track.shear.len()
        })
        .sum()
}

fn write_variant_track(
    clip: &mut Clip,
    node: &NodeId,
    start_s: f64,
    end_s: f64,
    values: &[(f64, Transform2d)],
    base_shear: Vec2,
) {
    let index = match clip
        .transform_tracks
        .iter()
        .position(|track| &track.node == node)
    {
        Some(index) => index,
        None => {
            clip.transform_tracks.push(NodeTransformTrack {
                node: node.clone(),
                translation: Vec::new(),
                rotation: Vec::new(),
                scale: Vec::new(),
                shear: Vec::new(),
            });
            clip.transform_tracks.len() - 1
        }
    };
    let track = &mut clip.transform_tracks[index];
    track
        .translation
        .retain(|key| key.time_s < start_s || key.time_s > end_s);
    track
        .rotation
        .retain(|key| key.time_s < start_s || key.time_s > end_s);
    track
        .scale
        .retain(|key| key.time_s < start_s || key.time_s > end_s);
    let keyed_shear = values.iter().any(|(_, local)| local.shear != base_shear);
    if keyed_shear {
        track
            .shear
            .retain(|key| key.time_s < start_s || key.time_s > end_s);
    }
    for (time_s, local) in values {
        track.translation.push(Vec2Key {
            time_s: *time_s,
            value: local.translation,
            interpolation: Interpolation::Linear,
        });
        track.rotation.push(ScalarKey {
            time_s: *time_s,
            value: local.rotation_rad,
            interpolation: Interpolation::Linear,
        });
        track.scale.push(Vec2Key {
            time_s: *time_s,
            value: local.scale,
            interpolation: Interpolation::Linear,
        });
        if keyed_shear {
            track.shear.push(Vec2Key {
                time_s: *time_s,
                value: local.shear,
                interpolation: Interpolation::Linear,
            });
        }
    }
    track.translation.sort_by(|a, b| a.time_s.total_cmp(&b.time_s));
    track.rotation.sort_by(|a, b| a.time_s.total_cmp(&b.time_s));
    track.scale.sort_by(|a, b| a.time_s.total_cmp(&b.time_s));
    if keyed_shear {
        track.shear.sort_by(|a, b| a.time_s.total_cmp(&b.time_s));
    }
}
