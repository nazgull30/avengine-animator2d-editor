//! Standalone additive pose-angle modifier presets.
//!
//! A preset is a self-contained, serializable JSON object
//! `{ version: 1, clip, fade_fraction?, joints: [{ node, weight, min_deg, max_deg }] }`
//! that is not part of the animator document contract and never mutates it. One
//! scalar caller angle drives every listed joint:
//!
//! ```text
//! offset_deg(node) = clamp(angle_deg * weight, min_deg, max_deg) * fade
//! local.rotation_rad += offset_deg.to_radians()
//! ```
//!
//! The optional `fade_fraction` is a clip-relative envelope: the offset is ramped
//! from zero with `smoothstep` over the first fraction of the clip and back down
//! over the last fraction, so a clip whose authored pose starts and ends neutral
//! switches without an angle step. Absent means `0`, i.e. no fade and offsets for
//! the whole clip, which is the previous contract exactly.
//!
//! The offset is applied to the *fresh* animated locals of one sample call,
//! after the named pose and clip overlay and **before** the constraint pass, so
//! constraints see the modified pose exactly as they see any other animated
//! pose. Nothing is written back to the document, so repeated calls never
//! accumulate.
//!
//! Authoring conventions:
//! - angles are authored-space radians with +Y up, so a positive offset turns
//!   counter-clockwise, i.e. toward authored up; the sign is never flipped here;
//! - facing/mirroring stays a single whole-frame reflection owned by the
//!   caller, applied after sampling and exactly once;
//! - the modifier is exactly neutral (bit-identical to [`crate::sample`]) when
//!   `angle_deg` is `0`, when the sampled clip is not the preset clip, or when
//!   the fade envelope is exactly `0` at a clip endpoint.

use std::collections::HashSet;
use std::fmt;

use avengine_animator_schema::{AnimDocument, ClipId, NodeId};
use serde::{Deserialize, Serialize};

use crate::{Sample, SampleError, SampleRequest, normalize_time};

/// The only supported preset contract version.
pub const ANGLE_MODIFIER_VERSION: u32 = 1;

/// Inclusive absolute bound on authored preset limit degrees.
pub const ANGLE_MODIFIER_MAX_LIMIT_DEGREES: f64 = 180.0;

/// Inclusive absolute bound on a per-joint weight.
pub const ANGLE_MODIFIER_MAX_WEIGHT: f64 = 2.0;

/// Inclusive upper bound on `fade_fraction`; at `0.5` the rising and falling
/// ramps touch at the clip midpoint without overlapping.
pub const ANGLE_MODIFIER_MAX_FADE_FRACTION: f64 = 0.5;

/// One standalone additive angle modifier preset.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AngleModifierPreset {
    /// Preset contract version; must be [`ANGLE_MODIFIER_VERSION`].
    pub version: u32,
    /// Clip this preset belongs to. Offsets apply only while this clip is the
    /// sampled clip.
    pub clip: ClipId,
    /// Optional fade width as a fraction of the clip duration, in `[0, 0.5]`.
    ///
    /// Absent is the previous contract exactly: no envelope, offsets hold for the
    /// whole clip. When present, the offsets are multiplied by a smoothstep ramp
    /// that rises over the first `fade_fraction` of the clip and falls over the
    /// last `fade_fraction`, and is exactly zero at both clip endpoints.
    ///
    /// Absent and explicit `null` are not the same thing: an explicit `null` is
    /// rejected, because "no number" and "no field" must not be confused by a
    /// caller or an editor that validates the JSON. Serialization omits the key
    /// whenever the value is `None`.
    #[serde(
        default,
        deserialize_with = "deserialize_fade_fraction",
        skip_serializing_if = "Option::is_none"
    )]
    pub fade_fraction: Option<f64>,
    /// Per-node weights and signed degree limits, in preset order.
    pub joints: Vec<AngleJoint>,
}

/// Deserialize an optional fade width, rejecting an explicit JSON `null`.
///
/// The field attribute only runs this for a key that is present, so an absent
/// key still falls back to `default` (`None`). A present `null` also maps to
/// `None` in serde's `Option` handling, so it is turned into an error here
/// instead of being read as "no fade": a caller must omit the key.
fn deserialize_fade_fraction<'de, D>(deserializer: D) -> Result<Option<f64>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    match Option::<f64>::deserialize(deserializer)? {
        Some(fade_fraction) => Ok(Some(fade_fraction)),
        None => Err(serde::de::Error::custom(
            "fade_fraction must be a number; omit the field for no fade, explicit null is not accepted",
        )),
    }
}

/// One preset joint: a node, its weight and its signed degree limits.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AngleJoint {
    /// Skeleton node id. Unique within the preset and known to the document.
    pub node: NodeId,
    /// Per-joint weight in `[-2, 2]`.
    pub weight: f64,
    /// Lower degree limit in `[-180, 180]`; must not exceed zero.
    pub min_deg: f64,
    /// Upper degree limit in `[-180, 180]`; must not be below zero.
    pub max_deg: f64,
}

/// Preset validation failure. Serializable for WASM/MCP callers.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AngleModifierError {
    /// `preset.version` is not [`ANGLE_MODIFIER_VERSION`].
    UnsupportedVersion { version: u32 },
    /// `preset.clip` does not exist in the document.
    UnknownClip { clip: ClipId },
    /// `angle_deg` was NaN or infinite.
    NonFiniteAngle,
    /// `preset.fade_fraction` was NaN or infinite.
    NonFiniteFadeFraction,
    /// `preset.fade_fraction` was outside `[0, 0.5]`.
    FadeFractionOutOfRange { fade_fraction: f64 },
    /// A joint node id does not exist in the document.
    UnknownNode { node: NodeId },
    /// The same node id appears more than once in the preset.
    DuplicateNode { node: NodeId },
    /// A joint weight was NaN or infinite.
    NonFiniteWeight { node: NodeId },
    /// A joint weight was outside `[-2, 2]`.
    WeightOutOfRange { node: NodeId, weight: f64 },
    /// A joint degree limit was NaN or infinite.
    NonFiniteLimit { node: NodeId, limit: String },
    /// A joint degree limit was outside `[-180, 180]`.
    LimitOutOfRange {
        node: NodeId,
        limit: String,
        value: f64,
    },
    /// `min_deg` was greater than `max_deg`.
    InvertedLimits {
        node: NodeId,
        min_deg: f64,
        max_deg: f64,
    },
    /// The signed limit interval does not enclose zero.
    LimitsNotEnclosingZero {
        node: NodeId,
        min_deg: f64,
        max_deg: f64,
    },
}

impl fmt::Display for AngleModifierError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnsupportedVersion { version } => write!(
                f,
                "unsupported angle modifier version {version}; expected {ANGLE_MODIFIER_VERSION}"
            ),
            Self::UnknownClip { clip } => write!(f, "unknown preset clip {clip:?}"),
            Self::NonFiniteAngle => write!(f, "modifier angle must be finite"),
            Self::NonFiniteFadeFraction => write!(f, "fade_fraction must be finite"),
            Self::FadeFractionOutOfRange { fade_fraction } => write!(
                f,
                "fade_fraction {fade_fraction} is outside [0, {ANGLE_MODIFIER_MAX_FADE_FRACTION}]"
            ),
            Self::UnknownNode { node } => write!(f, "unknown preset node {node:?}"),
            Self::DuplicateNode { node } => write!(f, "duplicate preset node {node:?}"),
            Self::NonFiniteWeight { node } => {
                write!(f, "joint {node:?} weight must be finite")
            }
            Self::WeightOutOfRange { node, weight } => write!(
                f,
                "joint {node:?} weight {weight} is outside [-{ANGLE_MODIFIER_MAX_WEIGHT}, {ANGLE_MODIFIER_MAX_WEIGHT}]"
            ),
            Self::NonFiniteLimit { node, limit } => {
                write!(f, "joint {node:?} {limit} must be finite")
            }
            Self::LimitOutOfRange { node, limit, value } => write!(
                f,
                "joint {node:?} {limit} {value} is outside [-{ANGLE_MODIFIER_MAX_LIMIT_DEGREES}, {ANGLE_MODIFIER_MAX_LIMIT_DEGREES}]"
            ),
            Self::InvertedLimits {
                node,
                min_deg,
                max_deg,
            } => write!(
                f,
                "joint {node:?} min_deg {min_deg} exceeds max_deg {max_deg}"
            ),
            Self::LimitsNotEnclosingZero {
                node,
                min_deg,
                max_deg,
            } => write!(
                f,
                "joint {node:?} limits [{min_deg}, {max_deg}] must enclose zero"
            ),
        }
    }
}

impl std::error::Error for AngleModifierError {}

/// Failure of one angle-modified sample call.
#[derive(Clone, Debug, PartialEq)]
pub enum SampleAngleError {
    /// The preset or the caller angle is invalid.
    Modifier(AngleModifierError),
    /// The ordinary sample request itself failed.
    Sample(SampleError),
}

impl fmt::Display for SampleAngleError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Modifier(error) => write!(f, "angle modifier error: {error}"),
            Self::Sample(error) => write!(f, "sample error: {error}"),
        }
    }
}

impl std::error::Error for SampleAngleError {}

impl Serialize for SampleAngleError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            Self::Modifier(error) => error.serialize(serializer),
            Self::Sample(error) => error.serialize(serializer),
        }
    }
}

impl From<AngleModifierError> for SampleAngleError {
    fn from(value: AngleModifierError) -> Self {
        Self::Modifier(value)
    }
}

impl From<SampleError> for SampleAngleError {
    fn from(value: SampleError) -> Self {
        Self::Sample(value)
    }
}

impl AngleModifierPreset {
    /// Validate this preset against the document that would sample it.
    ///
    /// Checks the contract version, that the preset clip exists, the optional
    /// `fade_fraction` (finite and in `[0, 0.5]`), and for every joint: a known
    /// and unique node id, a finite weight in `[-2, 2]`, finite degree limits in
    /// `[-180, 180]`, `min_deg <= max_deg` and limits that enclose zero.
    /// Validation never depends on the caller angle or the sample time, so a
    /// malformed preset fails even when the modifier would be neutral.
    pub fn validate(&self, document: &AnimDocument) -> Result<(), AngleModifierError> {
        if self.version != ANGLE_MODIFIER_VERSION {
            return Err(AngleModifierError::UnsupportedVersion {
                version: self.version,
            });
        }
        if !document.clips.iter().any(|clip| clip.id == self.clip) {
            return Err(AngleModifierError::UnknownClip {
                clip: self.clip.clone(),
            });
        }
        validate_fade_fraction(self.fade_fraction)?;
        let mut seen: HashSet<&str> = HashSet::with_capacity(self.joints.len());
        for joint in &self.joints {
            if !document
                .skeleton
                .nodes
                .iter()
                .any(|node| node.id == joint.node)
            {
                return Err(AngleModifierError::UnknownNode {
                    node: joint.node.clone(),
                });
            }
            if !seen.insert(joint.node.as_str()) {
                return Err(AngleModifierError::DuplicateNode {
                    node: joint.node.clone(),
                });
            }
            validate_joint(joint)?;
        }
        Ok(())
    }

    /// The effective fade width: `0` when the field is absent.
    pub fn effective_fade_fraction(&self) -> f64 {
        self.fade_fraction.unwrap_or(0.0)
    }
}

fn validate_fade_fraction(fade_fraction: Option<f64>) -> Result<(), AngleModifierError> {
    let Some(fade_fraction) = fade_fraction else {
        return Ok(());
    };
    if !fade_fraction.is_finite() {
        return Err(AngleModifierError::NonFiniteFadeFraction);
    }
    if !(0.0..=ANGLE_MODIFIER_MAX_FADE_FRACTION).contains(&fade_fraction) {
        return Err(AngleModifierError::FadeFractionOutOfRange { fade_fraction });
    }
    Ok(())
}

/// Smoothstep fade envelope of one preset evaluation.
///
/// Returns `1.0` when `fade_fraction` is `0` (the absent field), when the clip
/// duration is not positive, or when `time_s` is not finite. Otherwise the
/// clip-local phase `time_s / duration_s` is clamped into `[0, 1]` and the
/// envelope is `smoothstep(phase / fade_fraction)` for the first fraction and
/// `smoothstep((1 - phase) / fade_fraction)` for the last fraction, whichever is
/// smaller. It is exactly `0.0` at both clip endpoints and exactly `1.0` over the
/// whole closed interior `[fade_fraction, 1 - fade_fraction]`.
///
/// `time_s` must already be normalized the way the sampler normalizes it
/// (clamped for a non-looping clip, wrapped for a looping one), so a fade is
/// evaluated consistently with the frame actually sampled.
pub fn angle_fade_factor(fade_fraction: f64, time_s: f64, duration_s: f64) -> f64 {
    if !(fade_fraction > 0.0) || !(duration_s > 0.0) || !time_s.is_finite() {
        return 1.0;
    }
    let phase = (time_s / duration_s).clamp(0.0, 1.0);
    let rise = smoothstep((phase / fade_fraction).clamp(0.0, 1.0));
    let fall = smoothstep(((1.0 - phase) / fade_fraction).clamp(0.0, 1.0));
    rise.min(fall)
}

/// Hermite smoothstep of an already clamped `[0, 1]` parameter.
pub(crate) fn smoothstep(t: f64) -> f64 {
    t * t * (3.0 - 2.0 * t)
}

fn validate_joint(joint: &AngleJoint) -> Result<(), AngleModifierError> {
    if !joint.weight.is_finite() {
        return Err(AngleModifierError::NonFiniteWeight {
            node: joint.node.clone(),
        });
    }
    if joint.weight.abs() > ANGLE_MODIFIER_MAX_WEIGHT {
        return Err(AngleModifierError::WeightOutOfRange {
            node: joint.node.clone(),
            weight: joint.weight,
        });
    }
    for (limit, value) in [("min_deg", joint.min_deg), ("max_deg", joint.max_deg)] {
        if !value.is_finite() {
            return Err(AngleModifierError::NonFiniteLimit {
                node: joint.node.clone(),
                limit: limit.to_owned(),
            });
        }
        if value.abs() > ANGLE_MODIFIER_MAX_LIMIT_DEGREES {
            return Err(AngleModifierError::LimitOutOfRange {
                node: joint.node.clone(),
                limit: limit.to_owned(),
                value,
            });
        }
    }
    if joint.min_deg > joint.max_deg {
        return Err(AngleModifierError::InvertedLimits {
            node: joint.node.clone(),
            min_deg: joint.min_deg,
            max_deg: joint.max_deg,
        });
    }
    if joint.min_deg > 0.0 || joint.max_deg < 0.0 {
        return Err(AngleModifierError::LimitsNotEnclosingZero {
            node: joint.node.clone(),
            min_deg: joint.min_deg,
            max_deg: joint.max_deg,
        });
    }
    Ok(())
}

/// Resolve the per-node additive radian offsets of one preset evaluation.
///
/// The result is indexed by document skeleton node order and is `None` when
/// the modifier is neutral: `angle_deg` is exactly zero, the request samples no
/// clip, or the sampled clip is not `preset.clip`. A neutral result means the
/// caller must produce the ordinary sample unchanged.
///
/// Every call validates the preset and the caller angle first, so a malformed
/// preset is reported even on the neutral path.
///
/// This function has no sample time, so it returns the un-faded offsets of the
/// clip interior; a preset with `fade_fraction` needs
/// [`resolve_angle_offsets_at_time`] (or [`sample_angle_modifier`]) to get the
/// envelope that applies at a concrete time.
pub fn resolve_angle_offsets(
    document: &AnimDocument,
    preset: &AngleModifierPreset,
    angle_deg: f64,
    clip: Option<&ClipId>,
) -> Result<Option<Vec<f64>>, AngleModifierError> {
    resolve_angle_offsets_scaled(document, preset, angle_deg, clip, 1.0)
}

/// Resolve the per-node additive radian offsets at one sample time.
///
/// Behaves like [`resolve_angle_offsets`], then multiplies every clamped offset
/// by the [`angle_fade_factor`] of the requested time. `time_s` is normalized
/// exactly as the sampler normalizes it (clamped for a non-looping clip, wrapped
/// for a looping one) using the preset clip's duration, so the fade always
/// follows the frame actually sampled. A zero envelope factor is neutral
/// (`None`), which keeps clip endpoints bit-identical to the ordinary sample.
pub fn resolve_angle_offsets_at_time(
    document: &AnimDocument,
    preset: &AngleModifierPreset,
    angle_deg: f64,
    clip: Option<&ClipId>,
    time_s: f64,
) -> Result<Option<Vec<f64>>, AngleModifierError> {
    let fade = if clip == Some(&preset.clip) && time_s.is_finite() {
        document
            .clips
            .iter()
            .find(|clip| clip.id == preset.clip)
            .map(|clip| {
                angle_fade_factor(
                    preset.effective_fade_fraction(),
                    normalize_time(Some(clip), time_s),
                    clip.duration_s,
                )
            })
            .unwrap_or(1.0)
    } else {
        1.0
    };
    resolve_angle_offsets_scaled(document, preset, angle_deg, clip, fade)
}

fn resolve_angle_offsets_scaled(
    document: &AnimDocument,
    preset: &AngleModifierPreset,
    angle_deg: f64,
    clip: Option<&ClipId>,
    fade: f64,
) -> Result<Option<Vec<f64>>, AngleModifierError> {
    preset.validate(document)?;
    if !angle_deg.is_finite() {
        return Err(AngleModifierError::NonFiniteAngle);
    }
    if angle_deg == 0.0 || clip != Some(&preset.clip) || fade == 0.0 {
        return Ok(None);
    }
    let mut offsets = vec![0.0; document.skeleton.nodes.len()];
    for joint in &preset.joints {
        let index = document
            .skeleton
            .nodes
            .iter()
            .position(|node| node.id == joint.node)
            .expect("validated preset node exists");
        let offset_deg = (angle_deg * joint.weight).clamp(joint.min_deg, joint.max_deg) * fade;
        offsets[index] = offset_deg.to_radians();
    }
    Ok(Some(offsets))
}

/// Sample a document and apply one standalone additive angle modifier preset.
///
/// The preset offset is added to the fresh animated local rotation of every
/// listed node, before the constraint pass, and is never accumulated into the
/// document or into a later call. When the preset has a `fade_fraction`, the
/// offset is scaled by the smoothstep envelope at the request time, so the first
/// and last frames of the clip are exactly the ordinary sample. A neutral preset
/// evaluation is bit-identical to [`crate::sample`] with the same request.
pub fn sample_angle_modifier(
    document: &AnimDocument,
    request: &SampleRequest,
    preset: &AngleModifierPreset,
    angle_deg: f64,
) -> Result<Sample, SampleAngleError> {
    let offsets = resolve_angle_offsets_at_time(
        document,
        preset,
        angle_deg,
        request.clip.as_ref(),
        request.time_s,
    )?;
    Ok(Sample::evaluate_with_angle_offsets(
        document,
        request,
        offsets.as_deref(),
    )?)
}
