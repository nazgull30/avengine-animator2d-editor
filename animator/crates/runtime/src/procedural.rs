//! Pure procedural authoring of editable breathing, walk-cycle, anticipation,
//! follow-through, motion-arc and squash-and-stretch clips.
//!
//! Every generator takes a validated schema v1 document, explicit node
//! bindings and finite authoring parameters. They return a new editable
//! [`Clip`] and never mutate the document. No node or scene names are inspected
//! and no contact, IK, foot-locking or constraint behaviour is inferred or
//! added.
//!
//! See `README.md` in this crate for the exact API, keyframe format, ranges and
//! limitations.

use std::fmt;

use avengine_animator_schema::{
    AnimDocument, Clip, ClipId, Interpolation, Node, NodeId, NodeTransformTrack, ScalarKey, Vec2,
    Vec2Key, is_valid_id, validate::validate_document,
};
use serde::{Deserialize, Serialize};

use crate::eased_parameter;

/// Minimum accepted clip duration in seconds.
pub const MIN_DURATION_S: f64 = 0.05;
/// Maximum accepted clip duration in seconds.
pub const MAX_DURATION_S: f64 = 3600.0;
/// Minimum accepted number of follow-through oscillation cycles.
pub const MIN_FOLLOW_THROUGH_CYCLES: u32 = 1;
/// Maximum accepted number of follow-through oscillation cycles.
pub const MAX_FOLLOW_THROUGH_CYCLES: u32 = 32;
/// Largest accepted rotation amplitude magnitude in radians.
pub const MAX_ROTATION_AMPLITUDE_RAD: f64 = std::f64::consts::PI;
/// Largest accepted translation/bob amplitude magnitude per component in rig
/// units.
pub const MAX_TRANSLATION_AMPLITUDE_UNITS: f64 = 1_000_000.0;
/// Minimum accepted number of waypoints in a motion-arc request.
pub const MIN_MOTION_ARC_WAYPOINTS: usize = 2;
/// Largest accepted squash-and-stretch amplitude (dimensionless fraction).
pub const MAX_SQUASH_STRETCH_AMPLITUDE: f64 = 100.0;

/// Explicit cubic Bezier easing applied to every authored segment.
///
/// `control1` and `control2` are normalized segment-space control points.
/// Both control x coordinates must be finite and in `0..=1`; y coordinates may
/// be any finite value. The schema's deterministic monotone bisection defines
/// the evaluated curve.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CubicEasing {
    pub control1: Vec2,
    pub control2: Vec2,
}

impl CubicEasing {
    /// Common symmetric ease-in-out controls with zero endpoint slopes. This
    /// gives a zero-slope seam for looping cycles.
    pub const SMOOTH: Self = Self {
        control1: Vec2::new(0.37, 0.0),
        control2: Vec2::new(0.63, 1.0),
    };

    /// Schema interpolation value corresponding to this easing.
    #[must_use]
    pub fn interpolation(self) -> Interpolation {
        Interpolation::CubicBezier {
            control1: self.control1,
            control2: self.control2,
        }
    }

    pub(crate) fn validate(self) -> Result<(), ProceduralError> {
        validate_easing_component("easing.control1.x", self.control1.x, true)?;
        validate_easing_component("easing.control1.y", self.control1.y, false)?;
        validate_easing_component("easing.control2.x", self.control2.x, true)?;
        validate_easing_component("easing.control2.y", self.control2.y, false)?;
        Ok(())
    }
}

/// Explicit role of a node binding in a procedural request. Roles appear in
/// structured errors and are never derived from node names.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BindingRole {
    Torso,
    LeftLeg,
    RightLeg,
    LeftArm,
    RightArm,
}

impl BindingRole {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Torso => "torso",
            Self::LeftLeg => "left_leg",
            Self::RightLeg => "right_leg",
            Self::LeftArm => "left_arm",
            Self::RightArm => "right_arm",
        }
    }
}

/// Serializable breathing generator request.
///
/// The torso node's document `local` transform is the baseline. The clip keys
/// a looping inhale peak at half the duration: translation adds
/// `torso_translation_units` (rig units) and rotation adds
/// `torso_rotation_rad` (radians). Only channels with non-zero amplitude are
/// authored. Unkeyed channels keep the document/pose value through normal
/// schema sampling.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BreathingRequest {
    /// New clip id; must be valid and must not collide with an existing clip.
    pub clip: ClipId,
    /// Editable clip display name.
    #[serde(default)]
    pub name: String,
    /// Explicit torso node; no name inference is performed.
    pub torso: NodeId,
    /// Clip duration in seconds, `MIN_DURATION_S..=MAX_DURATION_S`.
    pub duration_s: f64,
    /// Local translation delta at the inhale peak, rig units.
    pub torso_translation_units: Vec2,
    /// Local rotation delta at the inhale peak, radians.
    pub torso_rotation_rad: f64,
    /// Cubic easing for both authored segments.
    pub easing: CubicEasing,
}

/// Explicit walk-cycle joint bindings. Every non-optional binding must be a
/// distinct existing skeleton node; nodes are never inferred by name.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WalkCycleBindings {
    pub left_leg: NodeId,
    pub right_leg: NodeId,
    pub left_arm: NodeId,
    pub right_arm: NodeId,
    /// Optional torso node. When absent, `torso_bob_units` must be zero.
    pub torso: Option<NodeId>,
}

/// Explicit phase offsets in clip cycles. Values are finite and normalized
/// modulo one (so `0.5` and `-0.5` are equivalent).
///
/// The left leg defines cycle phase zero. The right leg uses
/// `leg_phase_offset_cycles`; each arm uses `arm_phase_offset_cycles` relative
/// to its same-side leg; the torso bob uses `torso_phase_offset_cycles`
/// relative to the left leg. `leg = 0.5, arm = 0.5` gives alternating legs and
/// classically opposing arms. Other values create arbitrary overlap.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WalkCyclePhases {
    pub leg_phase_offset_cycles: f64,
    pub arm_phase_offset_cycles: f64,
    pub torso_phase_offset_cycles: f64,
}

/// Serializable anticipation (preparatory motion) generator request.
///
/// The explicitly bound node starts at its document `local` baseline and
/// reaches the prepared pose at `duration_s`: translation adds
/// `translation_units` (rig units) and rotation adds `rotation_rad` (radians).
/// The clip is a one-shot (`looping = false`). Only channels with non-zero
/// amplitude are authored; unkeyed channels keep the document/pose value.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AnticipationRequest {
    /// New clip id; must be valid and must not collide with an existing clip.
    pub clip: ClipId,
    /// Editable clip display name.
    #[serde(default)]
    pub name: String,
    /// Explicit node that performs the preparatory motion; no name inference
    /// is performed.
    pub node: NodeId,
    /// Clip duration and time to reach the prepared pose in seconds,
    /// `MIN_DURATION_S..=MAX_DURATION_S`.
    pub duration_s: f64,
    /// Local translation delta at the prepared pose, rig units.
    pub translation_units: Vec2,
    /// Local rotation delta at the prepared pose, radians.
    pub rotation_rad: f64,
    /// Cubic easing for the authored segment.
    pub easing: CubicEasing,
}

/// Serializable follow-through (damped trailing motion) generator request.
///
/// The explicitly bound trailing node starts at its document `local` baseline
/// and holds it until `lead_stop_s`, the time when the leading node stops.
/// After that it oscillates around the baseline for `oscillations` full cycles
/// and settles exactly on the baseline at `duration_s`. The first extremum
/// adds `translation_units` and `rotation_rad`; each successive opposing
/// extremum is multiplied by `damping`, so peak amplitudes strictly decrease
/// while `0 < damping < 1`. The clip is a one-shot (`looping = false`). Only
/// channels with non-zero amplitude are authored; unkeyed channels keep the
/// document/pose value.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FollowThroughRequest {
    /// New clip id; must be valid and must not collide with an existing clip.
    pub clip: ClipId,
    /// Editable clip display name.
    #[serde(default)]
    pub name: String,
    /// Explicit trailing node that follows through; no name inference is
    /// performed.
    pub node: NodeId,
    /// Clip duration in seconds, `MIN_DURATION_S..=MAX_DURATION_S`.
    pub duration_s: f64,
    /// Time when the leading node stops, in
    /// `0..=duration_s - MIN_DURATION_S`.
    pub lead_stop_s: f64,
    /// Local translation delta at the first extremum, rig units.
    pub translation_units: Vec2,
    /// Local rotation delta at the first extremum, radians.
    pub rotation_rad: f64,
    /// Number of full damped oscillation cycles after `lead_stop_s`,
    /// `MIN_FOLLOW_THROUGH_CYCLES..=MAX_FOLLOW_THROUGH_CYCLES`.
    pub oscillations: u32,
    /// Amplitude multiplier between successive opposing extrema; strictly
    /// between `0` and `1` so amplitudes decrease and settle.
    pub damping: f64,
    /// Cubic easing for every authored segment.
    pub easing: CubicEasing,
}

/// One specified point in local node translation space for a motion-arc clip.
///
/// `time_s` is the exact sample time in seconds and `translation` is the
/// node's local translation at that time. Waypoints must be sorted by strictly
/// increasing time within the clip duration.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MotionArcWaypoint {
    pub time_s: f64,
    pub translation: Vec2,
}

/// Serializable motion-arc generator request.
///
/// The explicitly bound node passes exactly through every waypoint at its
/// specified time. Between consecutive waypoints an extra key is inserted at
/// the segment midpoint time with the endpoint average plus `arc_height` along
/// local `+Y` (rig units), shaping each segment into an arc without moving the
/// waypoints. Zero `arc_height` keeps the midpoint on the straight chord.
/// Negative heights arc downward. Times inside the clip that precede the first
/// or follow the last waypoint hold the nearest waypoint value. The clip is a
/// one-shot (`looping = false`). Only the node's local translation is authored;
/// rotation, scale and unbound nodes keep the document/pose values.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MotionArcRequest {
    /// New clip id; must be valid and must not collide with an existing clip.
    pub clip: ClipId,
    /// Editable clip display name.
    #[serde(default)]
    pub name: String,
    /// Explicit node that follows the waypoint path; no name inference is
    /// performed.
    pub node: NodeId,
    /// Clip duration in seconds, `MIN_DURATION_S..=MAX_DURATION_S`.
    pub duration_s: f64,
    /// Ordered local-translation waypoints, at least
    /// `MIN_MOTION_ARC_WAYPOINTS` entries with strictly increasing times in
    /// `0..=duration_s`.
    pub waypoints: Vec<MotionArcWaypoint>,
    /// Local `+Y` offset added at each segment midpoint, rig units. May be
    /// negative or zero.
    #[serde(default)]
    pub arc_height: f64,
    /// Cubic easing for every authored segment.
    pub easing: CubicEasing,
}

/// Serializable squash-and-stretch generator request.
///
/// The explicitly bound node starts at and exactly returns to its document
/// `local.scale` baseline. At `peak_time_s` it reaches a volume-preserving
/// deformation: local Y is multiplied by `1 + amplitude` and local X is
/// divided by `1 + amplitude`, so a positive amplitude stretches vertically
/// while squashing horizontally without changing the baseline aspect ratio at
/// the clip boundaries. Intermediate sampled times interpolate the two scale
/// channels with the request easing. Zero `amplitude` authors no scale track.
/// Only the node's local scale is authored; translation, rotation and all other
/// nodes keep the document/pose values. The clip is a one-shot
/// (`looping = false`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SquashStretchRequest {
    /// New clip id; must be valid and must not collide with an existing clip.
    pub clip: ClipId,
    /// Editable clip display name.
    #[serde(default)]
    pub name: String,
    /// Explicit node that squashes and stretches; no name inference is
    /// performed.
    pub node: NodeId,
    /// Clip duration in seconds, `MIN_DURATION_S..=MAX_DURATION_S`.
    pub duration_s: f64,
    /// Time of maximum deformation in seconds, strictly inside
    /// `0..duration_s`.
    pub peak_time_s: f64,
    /// Dimensionless stretch fraction applied to local Y, with reciprocal
    /// squash on local X, in `0..=MAX_SQUASH_STRETCH_AMPLITUDE`.
    pub amplitude: f64,
    /// Cubic easing for both authored segments.
    pub easing: CubicEasing,
}

/// Serializable walk-cycle generator request.
///
/// Positive `leg_swing_rad` puts the left leg at `+leg_swing_rad` local
/// rotation delta at time `0` and the right leg at `-leg_swing_rad` when
/// `leg_phase_offset_cycles = 0.5`. Positive `arm_swing_rad` reverses the
/// arm direction relative to the same-side leg when
/// `arm_phase_offset_cycles = 0.5`, producing opposing arm swing. Rotation
/// deltas are added to each bound node's document `local` rotation. The
/// optional torso bob adds `torso_bob_units` (rig units) to the torso node's
/// local translation at the cycle peak and subtracts it at the trough.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WalkCycleRequest {
    /// New clip id; must be valid and must not collide with an existing clip.
    pub clip: ClipId,
    /// Editable clip display name.
    #[serde(default)]
    pub name: String,
    pub bindings: WalkCycleBindings,
    /// Clip duration in seconds, `MIN_DURATION_S..=MAX_DURATION_S`.
    pub duration_s: f64,
    /// Leg local rotation amplitude in radians, `|value| <= PI`.
    pub leg_swing_rad: f64,
    /// Arm local rotation amplitude in radians, `|value| <= PI`.
    pub arm_swing_rad: f64,
    /// Torso local translation oscillation amplitude in rig units per
    /// component. Must be zero when `bindings.torso` is `None`.
    pub torso_bob_units: Vec2,
    pub phases: WalkCyclePhases,
    /// Cubic easing for every authored segment.
    pub easing: CubicEasing,
}

/// Structured procedural authoring failure. Requests are validated before a
/// clip is produced; nothing is partially generated and no document is
/// mutated.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ProceduralError {
    InvalidDocument {
        message: String,
    },
    InvalidClipId {
        clip: ClipId,
    },
    DuplicateClip {
        clip: ClipId,
    },
    UnknownBindingNode {
        role: BindingRole,
        node: NodeId,
    },
    UnknownNode {
        node: NodeId,
    },
    TooFewWaypoints {
        count: usize,
        min: usize,
    },
    WaypointTimesNotIncreasing {
        index: usize,
        previous_time_s: f64,
        time_s: f64,
    },
    DuplicateBinding {
        first: BindingRole,
        second: BindingRole,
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
    EmptyChannels,
    TooManyChannels {
        channels: usize,
        max: usize,
    },
    DuplicateChannelNode {
        node: NodeId,
    },
    InvalidKeyInterval {
        key_interval_s: f64,
        duration_s: f64,
    },
    TooManyKeys {
        keys: usize,
        max: usize,
    },
    TorsoBobWithoutBinding,
    InvalidResult {
        message: String,
    },
}

impl fmt::Display for ProceduralError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidDocument { message } => write!(f, "invalid document: {message}"),
            Self::InvalidClipId { clip } => write!(f, "invalid clip id {clip:?}"),
            Self::DuplicateClip { clip } => write!(f, "clip {clip:?} already exists"),
            Self::UnknownBindingNode { role, node } => {
                write!(f, "unknown {} binding node {node:?}", role.as_str())
            }
            Self::UnknownNode { node } => write!(f, "unknown node {node:?}"),
            Self::TooFewWaypoints { count, min } => {
                write!(
                    f,
                    "motion arc requires at least {min} waypoints, got {count}"
                )
            }
            Self::WaypointTimesNotIncreasing {
                index,
                previous_time_s,
                time_s,
            } => write!(
                f,
                "waypoint {index} time {time_s} must be strictly greater than previous time {previous_time_s}"
            ),
            Self::DuplicateBinding {
                first,
                second,
                node,
            } => write!(
                f,
                "node {node:?} is bound to both {} and {}",
                first.as_str(),
                second.as_str()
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
            Self::EmptyChannels => write!(f, "at least one noise channel is required"),
            Self::TooManyChannels { channels, max } => {
                write!(
                    f,
                    "request has {channels} noise channels, at most {max} allowed"
                )
            }
            Self::DuplicateChannelNode { node } => write!(
                f,
                "node {node:?} appears more than once in the noise channels"
            ),
            Self::InvalidKeyInterval {
                key_interval_s,
                duration_s,
            } => write!(
                f,
                "key interval {key_interval_s} must be in {MIN_DURATION_S}..={duration_s} seconds"
            ),
            Self::TooManyKeys { keys, max } => {
                write!(f, "request would author {keys} noise keys, at most {max} allowed")
            }
            Self::TorsoBobWithoutBinding => {
                write!(f, "torso_bob_units requires a torso binding")
            }
            Self::InvalidResult { message } => {
                write!(f, "generated clip failed schema validation: {message}")
            }
        }
    }
}

impl std::error::Error for ProceduralError {}

/// Generate an editable looping breathing clip for the explicitly bound torso.
///
/// The returned clip is validated against a clone of `document` and uses only
/// schema v1 keys with cubic Bezier interpolation. The caller inserts it into
/// the document; `document` itself is never modified. A zero translation
/// vector omits the translation channel, and a zero rotation omits the rotation
/// channel.
pub fn generate_breathing_clip(
    document: &AnimDocument,
    request: &BreathingRequest,
) -> Result<Clip, ProceduralError> {
    validate_document(document).map_err(|error| ProceduralError::InvalidDocument {
        message: error.to_string(),
    })?;
    validate_new_clip_id(document, &request.clip)?;
    validate_bindings(document, &[(BindingRole::Torso, &request.torso)])?;
    validate_duration(request.duration_s)?;
    validate_translation_amplitude("torso_translation_units", request.torso_translation_units)?;
    validate_rotation_amplitude("torso_rotation_rad", request.torso_rotation_rad)?;
    request.easing.validate()?;

    let torso = node_by_id(document, &request.torso)
        .expect("binding validation confirmed the torso node exists");
    let base = torso.local;
    let interpolation = request.easing.interpolation();
    let half_s = request.duration_s * 0.5;

    let translation = if request.torso_translation_units == Vec2::ZERO {
        Vec::new()
    } else {
        let peak = Vec2::new(
            base.translation.x + request.torso_translation_units.x,
            base.translation.y + request.torso_translation_units.y,
        );
        vec![
            Vec2Key {
                time_s: 0.0,
                value: base.translation,
                interpolation,
            },
            Vec2Key {
                time_s: half_s,
                value: peak,
                interpolation,
            },
            Vec2Key {
                time_s: request.duration_s,
                value: base.translation,
                interpolation,
            },
        ]
    };

    let rotation = if request.torso_rotation_rad == 0.0 {
        Vec::new()
    } else {
        vec![
            ScalarKey {
                time_s: 0.0,
                value: base.rotation_rad,
                interpolation,
            },
            ScalarKey {
                time_s: half_s,
                value: base.rotation_rad + request.torso_rotation_rad,
                interpolation,
            },
            ScalarKey {
                time_s: request.duration_s,
                value: base.rotation_rad,
                interpolation,
            },
        ]
    };

    let mut transform_tracks = Vec::new();
    if !translation.is_empty() || !rotation.is_empty() {
        transform_tracks.push(NodeTransformTrack {
            node: request.torso.clone(),
            translation,
            rotation,
            scale: Vec::new(),
            shear: Vec::new(),
        });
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

/// Generate an editable one-shot anticipation (preparatory motion) clip for
/// one explicitly bound node.
///
/// The returned clip is validated against a clone of `document` and uses only
/// schema v1 keys with cubic Bezier interpolation. It ramps from the node's
/// `local` baseline at time `0` to the prepared pose at `duration_s`. Zero
/// translation omits the translation channel, zero rotation omits the rotation
/// channel, and both zero yields a clip without transform tracks. The caller
/// inserts the returned clip; `document` is never modified.
pub fn generate_anticipation_clip(
    document: &AnimDocument,
    request: &AnticipationRequest,
) -> Result<Clip, ProceduralError> {
    validate_document(document).map_err(|error| ProceduralError::InvalidDocument {
        message: error.to_string(),
    })?;
    validate_new_clip_id(document, &request.clip)?;
    let node = node_by_id(document, &request.node).ok_or_else(|| ProceduralError::UnknownNode {
        node: request.node.clone(),
    })?;
    validate_duration(request.duration_s)?;
    validate_translation_amplitude("translation_units", request.translation_units)?;
    validate_rotation_amplitude("rotation_rad", request.rotation_rad)?;
    request.easing.validate()?;

    let base = node.local;
    let interpolation = request.easing.interpolation();
    let duration_s = request.duration_s;

    let translation = if request.translation_units == Vec2::ZERO {
        Vec::new()
    } else {
        vec![
            Vec2Key {
                time_s: 0.0,
                value: base.translation,
                interpolation,
            },
            Vec2Key {
                time_s: duration_s,
                value: Vec2::new(
                    base.translation.x + request.translation_units.x,
                    base.translation.y + request.translation_units.y,
                ),
                interpolation,
            },
        ]
    };

    let rotation = if request.rotation_rad == 0.0 {
        Vec::new()
    } else {
        vec![
            ScalarKey {
                time_s: 0.0,
                value: base.rotation_rad,
                interpolation,
            },
            ScalarKey {
                time_s: duration_s,
                value: base.rotation_rad + request.rotation_rad,
                interpolation,
            },
        ]
    };

    let mut transform_tracks = Vec::new();
    if !translation.is_empty() || !rotation.is_empty() {
        transform_tracks.push(NodeTransformTrack {
            node: request.node.clone(),
            translation,
            rotation,
            scale: Vec::new(),
            shear: Vec::new(),
        });
    }

    let clip = Clip {
        id: request.clip.clone(),
        name: request.name.clone(),
        duration_s,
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

/// Generate an editable one-shot follow-through (damped trailing motion) clip
/// for one explicitly bound node.
///
/// The returned clip is validated against a clone of `document` and uses only
/// schema v1 keys with cubic Bezier interpolation. The node holds its `local`
/// baseline through `lead_stop_s`, then oscillates around it with amplitudes
/// decreasing by `damping` at every successive extremum, and returns exactly to
/// the baseline at `duration_s`. Zero translation omits the translation
/// channel, zero rotation omits the rotation channel, and both zero yields a
/// clip without transform tracks. The caller inserts the returned clip;
/// `document` is never modified.
pub fn generate_follow_through_clip(
    document: &AnimDocument,
    request: &FollowThroughRequest,
) -> Result<Clip, ProceduralError> {
    validate_document(document).map_err(|error| ProceduralError::InvalidDocument {
        message: error.to_string(),
    })?;
    validate_new_clip_id(document, &request.clip)?;
    let node = node_by_id(document, &request.node).ok_or_else(|| ProceduralError::UnknownNode {
        node: request.node.clone(),
    })?;
    validate_duration(request.duration_s)?;
    validate_finite("lead_stop_s", request.lead_stop_s)?;
    let max_lead_stop_s = request.duration_s - MIN_DURATION_S;
    if !(0.0..=max_lead_stop_s).contains(&request.lead_stop_s) {
        return Err(ProceduralError::ParameterOutOfRange {
            parameter: "lead_stop_s".into(),
            value: request.lead_stop_s,
            min: 0.0,
            max: max_lead_stop_s,
        });
    }
    validate_translation_amplitude("translation_units", request.translation_units)?;
    validate_rotation_amplitude("rotation_rad", request.rotation_rad)?;
    if !(MIN_FOLLOW_THROUGH_CYCLES..=MAX_FOLLOW_THROUGH_CYCLES).contains(&request.oscillations) {
        return Err(ProceduralError::ParameterOutOfRange {
            parameter: "oscillations".into(),
            value: f64::from(request.oscillations),
            min: f64::from(MIN_FOLLOW_THROUGH_CYCLES),
            max: f64::from(MAX_FOLLOW_THROUGH_CYCLES),
        });
    }
    validate_finite("damping", request.damping)?;
    if !(0.0 < request.damping && request.damping < 1.0) {
        return Err(ProceduralError::ParameterOutOfRange {
            parameter: "damping".into(),
            value: request.damping,
            min: 0.0,
            max: 1.0,
        });
    }
    request.easing.validate()?;

    let base = node.local;
    let interpolation = request.easing.interpolation();
    let factors = follow_through_factors(
        request.lead_stop_s,
        request.duration_s,
        request.oscillations,
        request.damping,
    );

    let translation = if request.translation_units == Vec2::ZERO {
        Vec::new()
    } else {
        factors
            .iter()
            .map(|&(time_s, factor)| Vec2Key {
                time_s,
                value: Vec2::new(
                    base.translation.x + request.translation_units.x * factor,
                    base.translation.y + request.translation_units.y * factor,
                ),
                interpolation,
            })
            .collect()
    };

    let rotation = if request.rotation_rad == 0.0 {
        Vec::new()
    } else {
        factors
            .iter()
            .map(|&(time_s, factor)| ScalarKey {
                time_s,
                value: base.rotation_rad + request.rotation_rad * factor,
                interpolation,
            })
            .collect()
    };

    let mut transform_tracks = Vec::new();
    if !translation.is_empty() || !rotation.is_empty() {
        transform_tracks.push(NodeTransformTrack {
            node: request.node.clone(),
            translation,
            rotation,
            scale: Vec::new(),
            shear: Vec::new(),
        });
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

/// Generate an editable one-shot motion-arc clip for one explicitly bound
/// node through ordered local-translation waypoints.
///
/// Every waypoint is authored as an exact key at its specified time. Between
/// consecutive waypoints a midpoint key is added at the midpoint time with the
/// endpoint average plus `arc_height` along local `+Y`, so the sampled motion
/// passes through every waypoint exactly and reaches the requested height at
/// each segment midpoint. A zero height keeps those midpoints on the straight
/// chord. Times before the first or after the last waypoint hold the nearest
/// waypoint value at clip boundaries. The returned clip is validated against a
/// clone of `document` and uses only schema v1 translation keys with the
/// requested cubic Bezier easing. The caller inserts the returned clip;
/// `document` is never modified.
pub fn generate_motion_arc_clip(
    document: &AnimDocument,
    request: &MotionArcRequest,
) -> Result<Clip, ProceduralError> {
    validate_document(document).map_err(|error| ProceduralError::InvalidDocument {
        message: error.to_string(),
    })?;
    validate_new_clip_id(document, &request.clip)?;
    if node_by_id(document, &request.node).is_none() {
        return Err(ProceduralError::UnknownNode {
            node: request.node.clone(),
        });
    }
    validate_duration(request.duration_s)?;
    validate_magnitude(
        "arc_height",
        request.arc_height,
        MAX_TRANSLATION_AMPLITUDE_UNITS,
    )?;
    request.easing.validate()?;

    if request.waypoints.len() < MIN_MOTION_ARC_WAYPOINTS {
        return Err(ProceduralError::TooFewWaypoints {
            count: request.waypoints.len(),
            min: MIN_MOTION_ARC_WAYPOINTS,
        });
    }

    let mut previous_time_s = None;
    for (index, waypoint) in request.waypoints.iter().enumerate() {
        validate_finite(&format!("waypoints[{index}].time_s"), waypoint.time_s)?;
        if !(0.0..=request.duration_s).contains(&waypoint.time_s) {
            return Err(ProceduralError::ParameterOutOfRange {
                parameter: format!("waypoints[{index}].time_s"),
                value: waypoint.time_s,
                min: 0.0,
                max: request.duration_s,
            });
        }
        validate_translation_amplitude(
            &format!("waypoints[{index}].translation"),
            waypoint.translation,
        )?;
        if let Some(previous) = previous_time_s {
            if waypoint.time_s <= previous {
                return Err(ProceduralError::WaypointTimesNotIncreasing {
                    index,
                    previous_time_s: previous,
                    time_s: waypoint.time_s,
                });
            }
        }
        previous_time_s = Some(waypoint.time_s);
    }

    let interpolation = request.easing.interpolation();
    let duration_s = request.duration_s;
    let mut translation = Vec::with_capacity(2 * request.waypoints.len() + 1);
    let first = &request.waypoints[0];
    if first.time_s > 0.0 {
        translation.push(Vec2Key {
            time_s: 0.0,
            value: first.translation,
            interpolation,
        });
    }
    for pair in request.waypoints.windows(2) {
        let start = &pair[0];
        let end = &pair[1];
        translation.push(Vec2Key {
            time_s: start.time_s,
            value: start.translation,
            interpolation,
        });
        translation.push(Vec2Key {
            time_s: start.time_s + (end.time_s - start.time_s) * 0.5,
            value: Vec2::new(
                (start.translation.x + end.translation.x) * 0.5,
                (start.translation.y + end.translation.y) * 0.5 + request.arc_height,
            ),
            interpolation,
        });
    }
    let last = request
        .waypoints
        .last()
        .expect("waypoint count validation confirmed at least two waypoints");
    translation.push(Vec2Key {
        time_s: last.time_s,
        value: last.translation,
        interpolation,
    });
    if last.time_s < duration_s {
        translation.push(Vec2Key {
            time_s: duration_s,
            value: last.translation,
            interpolation,
        });
    }

    let clip = Clip {
        id: request.clip.clone(),
        name: request.name.clone(),
        duration_s,
        looping: false,
        mask: None,
        time_map: None,
        transform_tracks: vec![NodeTransformTrack {
            node: request.node.clone(),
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

/// Generate an editable one-shot squash-and-stretch clip for one explicitly
/// bound node.
///
/// The returned clip is validated against a clone of `document` and uses only
/// schema v1 scale keys with the requested cubic Bezier easing. It authors
/// baseline scale at time `0` and `duration_s`, and at `peak_time_s` scales
/// local Y by `1 + amplitude` and local X by `1 / (1 + amplitude)`, preserving
/// the baseline area and exactly restoring the original proportions at both
/// ends. Zero amplitude produces a clip without transform tracks. The caller
/// inserts the returned clip; `document` is never modified.
pub fn generate_squash_stretch_clip(
    document: &AnimDocument,
    request: &SquashStretchRequest,
) -> Result<Clip, ProceduralError> {
    validate_document(document).map_err(|error| ProceduralError::InvalidDocument {
        message: error.to_string(),
    })?;
    validate_new_clip_id(document, &request.clip)?;
    let node = node_by_id(document, &request.node).ok_or_else(|| ProceduralError::UnknownNode {
        node: request.node.clone(),
    })?;
    validate_duration(request.duration_s)?;
    validate_finite("peak_time_s", request.peak_time_s)?;
    if !(request.peak_time_s > 0.0 && request.peak_time_s < request.duration_s) {
        return Err(ProceduralError::ParameterOutOfRange {
            parameter: "peak_time_s".into(),
            value: request.peak_time_s,
            min: 0.0,
            max: request.duration_s,
        });
    }
    validate_finite("amplitude", request.amplitude)?;
    if !(0.0..=MAX_SQUASH_STRETCH_AMPLITUDE).contains(&request.amplitude) {
        return Err(ProceduralError::ParameterOutOfRange {
            parameter: "amplitude".into(),
            value: request.amplitude,
            min: 0.0,
            max: MAX_SQUASH_STRETCH_AMPLITUDE,
        });
    }
    request.easing.validate()?;

    let base = node.local;
    let interpolation = request.easing.interpolation();
    let duration_s = request.duration_s;
    let mut transform_tracks = Vec::new();
    if request.amplitude != 0.0 {
        let factor = 1.0 + request.amplitude;
        let peak = Vec2::new(base.scale.x / factor, base.scale.y * factor);
        let scale = vec![
            Vec2Key {
                time_s: 0.0,
                value: base.scale,
                interpolation,
            },
            Vec2Key {
                time_s: request.peak_time_s,
                value: peak,
                interpolation,
            },
            Vec2Key {
                time_s: duration_s,
                value: base.scale,
                interpolation,
            },
        ];
        transform_tracks.push(NodeTransformTrack {
            node: request.node.clone(),
            translation: Vec::new(),
            rotation: Vec::new(),
            scale,
            shear: Vec::new(),
        });
    }

    let clip = Clip {
        id: request.clip.clone(),
        name: request.name.clone(),
        duration_s,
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

/// Generate an editable looping walk-cycle clip for explicitly bound limbs and
/// an optional torso bob node.
///
/// The returned clip is validated against a clone of `document` and uses only
/// schema v1 keys with cubic Bezier interpolation. No IK, constraints or foot
/// locking are added. Zero leg/arm swing omits those rotation tracks; a missing
/// or zero torso bob omits the torso translation track. The caller inserts the
/// returned clip; `document` is never modified.
pub fn generate_walk_cycle_clip(
    document: &AnimDocument,
    request: &WalkCycleRequest,
) -> Result<Clip, ProceduralError> {
    validate_document(document).map_err(|error| ProceduralError::InvalidDocument {
        message: error.to_string(),
    })?;
    validate_new_clip_id(document, &request.clip)?;

    let mut bindings = vec![
        (BindingRole::LeftLeg, &request.bindings.left_leg),
        (BindingRole::RightLeg, &request.bindings.right_leg),
        (BindingRole::LeftArm, &request.bindings.left_arm),
        (BindingRole::RightArm, &request.bindings.right_arm),
    ];
    if let Some(torso) = &request.bindings.torso {
        bindings.push((BindingRole::Torso, torso));
    }
    validate_bindings(document, &bindings)?;

    if request.bindings.torso.is_none() && request.torso_bob_units != Vec2::ZERO {
        return Err(ProceduralError::TorsoBobWithoutBinding);
    }

    validate_duration(request.duration_s)?;
    validate_rotation_amplitude("leg_swing_rad", request.leg_swing_rad)?;
    validate_rotation_amplitude("arm_swing_rad", request.arm_swing_rad)?;
    validate_translation_amplitude("torso_bob_units", request.torso_bob_units)?;
    validate_finite(
        "phases.leg_phase_offset_cycles",
        request.phases.leg_phase_offset_cycles,
    )?;
    validate_finite(
        "phases.arm_phase_offset_cycles",
        request.phases.arm_phase_offset_cycles,
    )?;
    validate_finite(
        "phases.torso_phase_offset_cycles",
        request.phases.torso_phase_offset_cycles,
    )?;
    request.easing.validate()?;

    let interpolation = request.easing.interpolation();
    let duration_s = request.duration_s;
    let mut transform_tracks = Vec::new();

    if request.leg_swing_rad != 0.0 {
        let left = node_by_id(document, &request.bindings.left_leg)
            .expect("binding validation confirmed left leg exists");
        let right = node_by_id(document, &request.bindings.right_leg)
            .expect("binding validation confirmed right leg exists");
        let left_keys = rotation_keys(
            left.local.rotation_rad,
            request.leg_swing_rad,
            0.0,
            duration_s,
            interpolation,
        );
        let right_keys = rotation_keys(
            right.local.rotation_rad,
            request.leg_swing_rad,
            request.phases.leg_phase_offset_cycles,
            duration_s,
            interpolation,
        );
        transform_tracks.push(rotation_track(&request.bindings.left_leg, left_keys));
        transform_tracks.push(rotation_track(&request.bindings.right_leg, right_keys));
    }

    if request.arm_swing_rad != 0.0 {
        let left = node_by_id(document, &request.bindings.left_arm)
            .expect("binding validation confirmed left arm exists");
        let right = node_by_id(document, &request.bindings.right_arm)
            .expect("binding validation confirmed right arm exists");
        // Each arm is offset relative to its own same-side leg.
        let left_phase = request.phases.arm_phase_offset_cycles;
        let right_phase =
            request.phases.leg_phase_offset_cycles + request.phases.arm_phase_offset_cycles;
        let left_keys = rotation_keys(
            left.local.rotation_rad,
            request.arm_swing_rad,
            left_phase,
            duration_s,
            interpolation,
        );
        let right_keys = rotation_keys(
            right.local.rotation_rad,
            request.arm_swing_rad,
            right_phase,
            duration_s,
            interpolation,
        );
        transform_tracks.push(rotation_track(&request.bindings.left_arm, left_keys));
        transform_tracks.push(rotation_track(&request.bindings.right_arm, right_keys));
    }

    if let Some(torso_id) = &request.bindings.torso {
        if request.torso_bob_units != Vec2::ZERO {
            let torso =
                node_by_id(document, torso_id).expect("binding validation confirmed torso exists");
            let translation = translation_keys(
                torso.local.translation,
                request.torso_bob_units,
                request.phases.torso_phase_offset_cycles,
                duration_s,
                interpolation,
            );
            transform_tracks.push(NodeTransformTrack {
                node: torso_id.clone(),
                translation,
                rotation: Vec::new(),
                scale: Vec::new(),
                shear: Vec::new(),
            });
        }
    }

    let clip = Clip {
        id: request.clip.clone(),
        name: request.name.clone(),
        duration_s,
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

pub(crate) fn node_by_id<'a>(document: &'a AnimDocument, id: &NodeId) -> Option<&'a Node> {
    document.skeleton.nodes.iter().find(|node| node.id == *id)
}

pub(crate) fn validate_new_clip_id(
    document: &AnimDocument,
    clip: &ClipId,
) -> Result<(), ProceduralError> {
    if !is_valid_id(clip.as_str()) {
        return Err(ProceduralError::InvalidClipId { clip: clip.clone() });
    }
    if document.clips.iter().any(|existing| existing.id == *clip) {
        return Err(ProceduralError::DuplicateClip { clip: clip.clone() });
    }
    Ok(())
}

fn validate_bindings(
    document: &AnimDocument,
    bindings: &[(BindingRole, &NodeId)],
) -> Result<(), ProceduralError> {
    for (role, node) in bindings {
        if node_by_id(document, node).is_none() {
            return Err(ProceduralError::UnknownBindingNode {
                role: *role,
                node: (*node).clone(),
            });
        }
    }
    for (index, (first_role, first_node)) in bindings.iter().enumerate() {
        for (second_role, second_node) in bindings.iter().skip(index + 1) {
            if first_node == second_node {
                return Err(ProceduralError::DuplicateBinding {
                    first: *first_role,
                    second: *second_role,
                    node: (*first_node).clone(),
                });
            }
        }
    }
    Ok(())
}

pub(crate) fn validate_duration(duration_s: f64) -> Result<(), ProceduralError> {
    validate_finite("duration_s", duration_s)?;
    if !(MIN_DURATION_S..=MAX_DURATION_S).contains(&duration_s) {
        return Err(ProceduralError::InvalidDuration { duration_s });
    }
    Ok(())
}

pub(crate) fn validate_finite(parameter: &str, value: f64) -> Result<(), ProceduralError> {
    if !value.is_finite() {
        return Err(ProceduralError::NonFiniteParameter {
            parameter: parameter.to_owned(),
        });
    }
    Ok(())
}

fn validate_magnitude(parameter: &str, value: f64, max: f64) -> Result<(), ProceduralError> {
    validate_finite(parameter, value)?;
    if value.abs() > max {
        return Err(ProceduralError::ParameterOutOfRange {
            parameter: parameter.to_owned(),
            value,
            min: -max,
            max,
        });
    }
    Ok(())
}

pub(crate) fn validate_rotation_amplitude(
    parameter: &str,
    value: f64,
) -> Result<(), ProceduralError> {
    validate_magnitude(parameter, value, MAX_ROTATION_AMPLITUDE_RAD)
}

pub(crate) fn validate_translation_amplitude(
    parameter: &str,
    value: Vec2,
) -> Result<(), ProceduralError> {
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

fn validate_easing_component(
    parameter: &str,
    value: f64,
    normalized_x: bool,
) -> Result<(), ProceduralError> {
    if !value.is_finite() {
        return Err(ProceduralError::InvalidEasing {
            parameter: parameter.to_owned(),
        });
    }
    if normalized_x && !(0.0..=1.0).contains(&value) {
        return Err(ProceduralError::InvalidEasing {
            parameter: parameter.to_owned(),
        });
    }
    Ok(())
}

pub(crate) fn validate_generated_clip(
    document: &AnimDocument,
    clip: &Clip,
) -> Result<(), ProceduralError> {
    let mut candidate = document.clone();
    candidate.clips.push(clip.clone());
    validate_document(&candidate).map_err(|error| ProceduralError::InvalidResult {
        message: error.to_string(),
    })
}

fn normalize_phase(phase_cycles: f64) -> f64 {
    let wrapped = phase_cycles.rem_euclid(1.0);
    if wrapped >= 1.0 { 0.0 } else { wrapped }
}

fn fraction_to_time(fraction: f64, duration_s: f64) -> f64 {
    if fraction <= 0.0 {
        0.0
    } else if fraction >= 1.0 {
        duration_s
    } else {
        fraction * duration_s
    }
}

/// Two-key-per-cycle scalar waveform: `+amplitude` at `phase` and
/// `-amplitude` at `phase + 0.5`, with the configured cubic easing on each
/// half-cycle. Returned pairs are `(fraction in 0..=1, delta)` sorted by time,
/// including explicit equal-valued keys at `0` and `1`.
pub(crate) fn cyclic_scalar_keyframes(
    amplitude: f64,
    phase_cycles: f64,
    interpolation: Interpolation,
) -> Vec<(f64, f64)> {
    let phase = normalize_phase(phase_cycles);
    let trough_phase = normalize_phase(phase + 0.5);

    let (s0, v0, s1, v1) = if phase < trough_phase {
        (phase, amplitude, trough_phase, -amplitude)
    } else {
        (trough_phase, -amplitude, phase, amplitude)
    };

    let start_delta = if s0 == 0.0 {
        v0
    } else if s1 == 0.0 {
        v1
    } else {
        evaluate_cyclic_waveform(0.0, s0, v0, s1, v1, interpolation)
    };

    let mut keys = vec![(0.0, start_delta)];
    if phase > 0.0 && phase < 1.0 {
        keys.push((phase, amplitude));
    }
    if trough_phase > 0.0 && trough_phase < 1.0 {
        keys.push((trough_phase, -amplitude));
    }
    keys.push((1.0, start_delta));
    keys.sort_by(|left, right| left.0.total_cmp(&right.0));
    keys
}

fn evaluate_cyclic_waveform(
    t: f64,
    s0: f64,
    v0: f64,
    s1: f64,
    v1: f64,
    interpolation: Interpolation,
) -> f64 {
    let (start, end, start_value, end_value) = if t >= s0 && t < s1 {
        (s0, s1, v0, v1)
    } else if t >= s1 {
        (s1, s0 + 1.0, v1, v0)
    } else {
        (s1 - 1.0, s0, v1, v0)
    };
    let u = (t - start) / (end - start);
    let eased = eased_parameter(interpolation, u);
    start_value + (end_value - start_value) * eased
}

fn rotation_keys(
    base_rotation_rad: f64,
    amplitude_rad: f64,
    phase_cycles: f64,
    duration_s: f64,
    interpolation: Interpolation,
) -> Vec<ScalarKey> {
    cyclic_scalar_keyframes(amplitude_rad, phase_cycles, interpolation)
        .into_iter()
        .map(|(fraction, delta)| ScalarKey {
            time_s: fraction_to_time(fraction, duration_s),
            value: base_rotation_rad + delta,
            interpolation,
        })
        .collect()
}

fn translation_keys(
    base_translation: Vec2,
    amplitude: Vec2,
    phase_cycles: f64,
    duration_s: f64,
    interpolation: Interpolation,
) -> Vec<Vec2Key> {
    let x_keys = cyclic_scalar_keyframes(amplitude.x, phase_cycles, interpolation);
    let y_keys = cyclic_scalar_keyframes(amplitude.y, phase_cycles, interpolation);
    debug_assert_eq!(x_keys.len(), y_keys.len());
    x_keys
        .into_iter()
        .zip(y_keys)
        .map(|((fraction_x, delta_x), (fraction_y, delta_y))| {
            debug_assert_eq!(fraction_x, fraction_y);
            Vec2Key {
                time_s: fraction_to_time(fraction_x, duration_s),
                value: Vec2::new(base_translation.x + delta_x, base_translation.y + delta_y),
                interpolation,
            }
        })
        .collect()
}

/// Returns `(time_s, signed_amplitude_factor)` keys for a damped follow-through.
/// The node holds baseline through `lead_stop_s`, reaches alternating extrema
/// on quarter-cycle boundaries, and returns to baseline at `duration_s`. Each
/// successive extremum is multiplied by `damping`.
fn follow_through_factors(
    lead_stop_s: f64,
    duration_s: f64,
    oscillations: u32,
    damping: f64,
) -> Vec<(f64, f64)> {
    let span_s = duration_s - lead_stop_s;
    let quarter_s = span_s / (4.0 * f64::from(oscillations));
    let mut factors = Vec::with_capacity(2 * oscillations as usize + 3);
    factors.push((0.0, 0.0));
    if lead_stop_s > 0.0 {
        factors.push((lead_stop_s, 0.0));
    }
    let mut magnitude = 1.0;
    for peak in 0..(2 * oscillations) {
        let time_s = lead_stop_s + (2.0 * f64::from(peak) + 1.0) * quarter_s;
        let sign = if peak % 2 == 0 { 1.0 } else { -1.0 };
        factors.push((time_s, sign * magnitude));
        magnitude *= damping;
    }
    factors.push((duration_s, 0.0));
    factors
}

fn rotation_track(node: &NodeId, rotation: Vec<ScalarKey>) -> NodeTransformTrack {
    NodeTransformTrack {
        node: node.clone(),
        translation: Vec::new(),
        rotation,
        scale: Vec::new(),
        shear: Vec::new(),
    }
}
