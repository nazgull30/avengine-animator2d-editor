//! Pure procedural authoring of editable breathing, walk-cycle, anticipation,
//! follow-through, motion-arc and squash-and-stretch clips.
//!
//! Every generator takes a validated schema v1 document, explicit node
//! bindings and finite authoring parameters. They return a new editable
//! [`Clip`] and never mutate the document. No node or scene names are inspected.
//! The walk-cycle generator has two paths: independent limb oscillation, which
//! adds no contact or constraint behaviour, and a composed planted gait (when a
//! stride, speed, support, lift, weight-shift or arm-counter-swing control is
//! present) that solves each bound two-link leg analytically, bakes the solution
//! into editable rotation keys and adds lateral hip transfer. Neither path adds a
//! document constraint or an IK target node.
//!
//! See `README.md` in this crate for the exact API, keyframe format, ranges and
//! limitations.

use std::fmt;

use avengine_animator_schema::{
    AnimDocument, Clip, ClipId, Interpolation, Node, NodeId, NodeTransformTrack, ScalarKey,
    Transform2d, Vec2, Vec2Key, is_valid_id, validate::validate_document,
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
/// Default right-leg phase offset in clip cycles: half a cycle after the left
/// leg, so an ordinary paired walk alternates its legs instead of hopping.
pub const DEFAULT_LEG_PHASE_OFFSET_CYCLES: f64 = 0.5;
/// Default arm phase offset in clip cycles relative to the same-side leg: half
/// a cycle, so the arms swing against the legs.
pub const DEFAULT_ARM_PHASE_OFFSET_CYCLES: f64 = 0.5;
/// Default torso-bob phase offset in clip cycles relative to the left leg.
pub const DEFAULT_TORSO_PHASE_OFFSET_CYCLES: f64 = 0.25;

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
/// relative to the left leg. Omitting the whole object, or any field inside
/// it, keeps the production default of `leg = 0.5, arm = 0.5, torso = 0.25`:
/// alternating legs, classically opposing arms and a bob trailing the left
/// contact by a quarter cycle. Explicit values, including `0.0`, are always
/// used verbatim, so an in-phase hop stays a deliberate request.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct WalkCyclePhases {
    pub leg_phase_offset_cycles: f64,
    pub arm_phase_offset_cycles: f64,
    pub torso_phase_offset_cycles: f64,
}

impl Default for WalkCyclePhases {
    fn default() -> Self {
        Self {
            leg_phase_offset_cycles: DEFAULT_LEG_PHASE_OFFSET_CYCLES,
            arm_phase_offset_cycles: DEFAULT_ARM_PHASE_OFFSET_CYCLES,
            torso_phase_offset_cycles: DEFAULT_TORSO_PHASE_OFFSET_CYCLES,
        }
    }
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
///
/// Producing an ordinary paired walk therefore needs no phase argument: an
/// omitted `phases` object (or any omitted field in it) keeps the defaults
/// `0.5`/`0.5`/`0.25`, and an explicit object is used verbatim.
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
    /// Limb phase offsets in clip cycles; omitted fields keep the ordinary
    /// paired-walk defaults (`0.5` legs, `0.5` arms, `0.25` torso).
    #[serde(default)]
    pub phases: WalkCyclePhases,
    /// Cubic easing for every authored segment.
    pub easing: CubicEasing,
    /// Optional forward travel per cycle in rig units. When present (or when
    /// any other composition control below is present) the generator composes
    /// a planted gait instead of independent limb oscillation. `speed_units_per_s`
    /// takes precedence and derives the stride from the duration. Defaults to
    /// one bound leg length (half the combined two-leg span).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stride_units: Option<f64>,
    /// Optional forward speed in rig units per second.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub speed_units_per_s: Option<f64>,
    /// Fraction of the cycle each foot stays planted, in `0.5..=0.95`.
    /// Defaults to `0.6` when the gait is composed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub support_fraction: Option<f64>,
    /// Swing apex height above the ankle rest height, in rig units.
    /// Defaults to one eighth of the combined two-leg span, a quarter of one
    /// bound leg length. The target is only an apex while the two-link leg can
    /// reach it: on a fully extended rest pose the IK clamps and the ankle
    /// rides above the requested height, so pass a smaller stride or a
    /// knee-bent rest pose for an exact lift.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lift_units: Option<f64>,
    /// Lateral hip sway amplitude towards the planted foot, in rig units.
    /// Defaults to zero (no authored weight transfer).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weight_shift_units: Option<f64>,
    /// Swing the arms against the same-side leg. Defaults to `true` for a
    /// composed gait and is ignored by the independent-swing path.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub arm_counter_swing: Option<bool>,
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
    UnsupportedLimbChain {
        role: BindingRole,
        node: NodeId,
        message: String,
    },
    LockedNode {
        node: NodeId,
    },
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
            Self::UnsupportedLimbChain {
                role,
                node,
                message,
            } => write!(
                f,
                "{} limb {node:?} cannot be composed into a planted gait: {message}",
                role.as_str()
            ),
            Self::LockedNode { node } => write!(
                f,
                "node {node:?} is locked; unlock it before generating a composed gait"
            ),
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
/// Without a composition control the clip is a limb oscillation: each bound limb
/// rotates around its document local rotation and no contact behaviour is added.
/// With `stride_units`, `speed_units_per_s`, `support_fraction`, `lift_units`,
/// `weight_shift_units` or `arm_counter_swing` present the generator composes a
/// planted gait instead: each bound leg must resolve to a two-link chain
/// (`thigh -> shin -> ankle`), the stance ankle is held in the locomotion frame
/// by an analytic two-link IK baked into editable rotation keys, `lift_units`
/// arcs the swing foot, `weight_shift_units` sways the shared hip toward the
/// planted foot, `support_fraction` sets the plant duration and
/// `arm_counter_swing` swings the arms against their same-side leg. No document
/// constraint, IK target node or caller-authored assist key is created.
///
/// The returned clip is validated against a clone of `document`. Zero leg/arm
/// swing omits those rotation tracks; a missing or zero torso bob omits the
/// torso translation track. The caller inserts the returned clip; `document` is
/// never modified. A bound node already locked in the document is refused with
/// [`ProceduralError::LockedNode`] before anything is authored.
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

    if request.composes_planted_gait() {
        return compose_planted_walk_clip(document, request);
    }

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

/// Uniform samples per cycle used to bake a composed planted gait.
const PLANTED_GAIT_SAMPLES: usize = 24;
/// Support fraction a composed gait uses when the request omits it.
const DEFAULT_SUPPORT_FRACTION: f64 = 0.6;
/// Largest accepted support fraction, so every cycle keeps a real swing.
const MAX_SUPPORT_FRACTION: f64 = 0.95;
/// Smallest accepted support fraction, so a composed walk keeps double support.
const MIN_SUPPORT_FRACTION: f64 = 0.5;

impl WalkCycleRequest {
    /// A request composes a planted gait when any production control is set.
    /// Without them the generator keeps its independent-swing behaviour.
    fn composes_planted_gait(&self) -> bool {
        self.stride_units.is_some()
            || self.speed_units_per_s.is_some()
            || self.support_fraction.is_some()
            || self.lift_units.is_some()
            || self.weight_shift_units.is_some()
            || self.arm_counter_swing.is_some()
    }
}

/// Rigid 2D affine transform in row form, composed parent-to-child.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Affine2 {
    a: f64,
    b: f64,
    c: f64,
    d: f64,
    tx: f64,
    ty: f64,
}

impl Affine2 {
    const IDENTITY: Self = Self {
        a: 1.0,
        b: 0.0,
        c: 0.0,
        d: 1.0,
        tx: 0.0,
        ty: 0.0,
    };

    fn from_transform(transform: &Transform2d) -> Self {
        let (sin, cos) = transform.rotation_rad.sin_cos();
        Self {
            a: cos * transform.scale.x,
            b: -sin * transform.scale.y,
            c: sin * transform.scale.x,
            d: cos * transform.scale.y,
            tx: transform.translation.x,
            ty: transform.translation.y,
        }
    }

    fn compose(self, local: Self) -> Self {
        Self {
            a: self.a * local.a + self.b * local.c,
            b: self.a * local.b + self.b * local.d,
            c: self.c * local.a + self.d * local.c,
            d: self.c * local.b + self.d * local.d,
            tx: self.a * local.tx + self.b * local.ty + self.tx,
            ty: self.c * local.tx + self.d * local.ty + self.ty,
        }
    }

    fn translation(self) -> Vec2 {
        Vec2::new(self.tx, self.ty)
    }

    /// Map a world-space offset into this frame's local offset.
    fn inverse_linear(self, vector: Vec2) -> Vec2 {
        let determinant = self.a * self.d - self.b * self.c;
        if determined_zero(determinant) {
            return vector;
        }
        Vec2::new(
            (self.d * vector.x - self.b * vector.y) / determinant,
            (-self.c * vector.x + self.a * vector.y) / determinant,
        )
    }
}

fn determined_zero(value: f64) -> bool {
    value.abs() <= 1e-12
}

/// World matrix of every node under the document's authored locals.
fn authored_world_transforms(document: &AnimDocument) -> Vec<Affine2> {
    let nodes = &document.skeleton.nodes;
    let mut worlds = vec![None; nodes.len()];
    for index in 0..nodes.len() {
        authored_world_of(index, nodes, &mut worlds);
    }
    worlds
        .into_iter()
        .map(|world| world.unwrap_or(Affine2::IDENTITY))
        .collect()
}

fn authored_world_of(
    index: usize,
    nodes: &[Node],
    worlds: &mut Vec<Option<Affine2>>,
) -> Affine2 {
    if let Some(world) = worlds[index] {
        return world;
    }
    let local = Affine2::from_transform(&nodes[index].local);
    let world = match &nodes[index].parent {
        Some(parent) => {
            let parent_index = nodes
                .iter()
                .position(|node| &node.id == parent)
                .expect("validated document parents exist");
            authored_world_of(parent_index, nodes, worlds).compose(local)
        }
        None => local,
    };
    worlds[index] = Some(world);
    world
}

fn node_index(nodes: &[Node], id: &NodeId) -> usize {
    nodes
        .iter()
        .position(|node| &node.id == id)
        .expect("binding validation confirmed the node exists")
}

/// A bound two-link leg resolved to rest world geometry.
#[derive(Clone, Debug)]
struct LimbChain {
    thigh: usize,
    shin: usize,
    foot: usize,
    thigh_local: f64,
    shin_local: f64,
    foot_local: f64,
    thigh_angle: f64,
    shin_angle: f64,
    l1: f64,
    l2: f64,
    ankle: Vec2,
    /// World position of the thigh joint, the pivot every IK solve uses.
    hip: Vec2,
}

fn longest_child(nodes: &[Node], worlds: &[Affine2], index: usize) -> Option<usize> {
    let origin = worlds[index].translation();
    let mut best: Option<(usize, f64)> = None;
    for (child_index, child) in nodes.iter().enumerate() {
        if child.parent.as_ref() != Some(&nodes[index].id) {
            continue;
        }
        let offset = worlds[child_index].translation();
        let distance = ((offset.x - origin.x).powi(2) + (offset.y - origin.y).powi(2)).sqrt();
        if distance > 1e-9 && best.is_none_or(|(_, best_distance)| distance > best_distance) {
            best = Some((child_index, distance));
        }
    }
    best.map(|(child_index, _)| child_index)
}

fn limb_chain(
    document: &AnimDocument,
    worlds: &[Affine2],
    role: BindingRole,
    node: &NodeId,
) -> Result<LimbChain, ProceduralError> {
    let nodes = &document.skeleton.nodes;
    let thigh = node_index(nodes, node);
    let unresolved = |message: String| ProceduralError::UnsupportedLimbChain {
        role,
        node: node.clone(),
        message,
    };
    let shin = longest_child(nodes, worlds, thigh)
        .ok_or_else(|| unresolved("the bound node has no child joint; a two-link leg is required".to_owned()))?;
    let foot = longest_child(nodes, worlds, shin).ok_or_else(|| {
        unresolved("the leg chain ends at one joint; a two-link leg ending in an ankle is required".to_owned())
    })?;

    let hip = nodes[thigh]
        .parent
        .as_ref()
        .and_then(|parent| nodes.iter().position(|candidate| &candidate.id == parent))
        .ok_or_else(|| unresolved("the bound node has no parent hip node".to_owned()))?;
    let _ = hip;

    let thigh_origin = worlds[thigh].translation();
    let shin_origin = worlds[shin].translation();
    let ankle = worlds[foot].translation();
    let l1 = ((shin_origin.x - thigh_origin.x).powi(2) + (shin_origin.y - thigh_origin.y).powi(2)).sqrt();
    let l2 = ((ankle.x - shin_origin.x).powi(2) + (ankle.y - shin_origin.y).powi(2)).sqrt();
    if l1 <= 1e-6 || l2 <= 1e-6 {
        return Err(unresolved(
            "the leg chain has a zero-length link and cannot be solved".to_owned(),
        ));
    }

    Ok(LimbChain {
        thigh,
        shin,
        foot,
        thigh_local: nodes[thigh].local.rotation_rad,
        shin_local: nodes[shin].local.rotation_rad,
        foot_local: nodes[foot].local.rotation_rad,
        thigh_angle: (shin_origin.y - thigh_origin.y).atan2(shin_origin.x - thigh_origin.x),
        shin_angle: (ankle.y - shin_origin.y).atan2(ankle.x - shin_origin.x),
        l1,
        l2,
        ankle,
        hip: thigh_origin,
    })
}

/// Target ankle offset from its rest position for a normalized cycle phase.
///
/// Stance moves the foot backwards at exactly the locomotion speed, so its
/// position in the locomotion frame is constant. Swing arcs it forwards and
/// lifts it with a smooth zero-velocity take-off and landing.
fn planted_foot_offset(
    phase_cycles: f64,
    stride_units: f64,
    support_fraction: f64,
    lift_units: f64,
) -> Vec2 {
    let phase = normalize_phase(phase_cycles);
    let stance_travel = stride_units * support_fraction;
    if phase < support_fraction {
        Vec2::new(
            stance_travel * 0.5 - stride_units * phase,
            0.0,
        )
    } else {
        let u = (phase - support_fraction) / (1.0 - support_fraction);
        let eased = u * u * (3.0 - 2.0 * u);
        let lift = lift_units * (std::f64::consts::PI * u).sin().powi(2);
        Vec2::new(-stance_travel * 0.5 + stance_travel * eased, lift)
    }
}

fn limb_rotation_keys(
    base_rotation_rad: f64,
    delta_rad: f64,
    time_s: f64,
) -> ScalarKey {
    ScalarKey {
        time_s,
        value: base_rotation_rad + delta_rad,
        interpolation: Interpolation::Linear,
    }
}

/// Compose a planted, role-based walk cycle: analytic two-link leg IK baked to
/// editable rotation keys, lateral hip weight transfer, arm counter-swing and
/// the optional torso bob in one looping clip.
fn compose_planted_walk_clip(
    document: &AnimDocument,
    request: &WalkCycleRequest,
) -> Result<Clip, ProceduralError> {
    let world = authored_world_transforms(document);
    let nodes = &document.skeleton.nodes;

    let left = limb_chain(
        document,
        &world,
        BindingRole::LeftLeg,
        &request.bindings.left_leg,
    )?;
    let right = limb_chain(
        document,
        &world,
        BindingRole::RightLeg,
        &request.bindings.right_leg,
    )?;
    let left_hip = nodes[left.thigh]
        .parent
        .as_ref()
        .map(|parent| node_index(nodes, parent))
        .expect("limb resolution confirmed a hip");
    let right_hip = nodes[right.thigh]
        .parent
        .as_ref()
        .map(|parent| node_index(nodes, parent))
        .expect("limb resolution confirmed a hip");
    if left_hip != right_hip {
        return Err(ProceduralError::UnsupportedLimbChain {
            role: BindingRole::RightLeg,
            node: request.bindings.right_leg.clone(),
            message: "both legs must share one hip node for planted composition".to_owned(),
        });
    }

    let leg_span = left.l1 + left.l2 + right.l1 + right.l2;
    let mut authored = vec![
        left.thigh, left.shin, left.foot, right.thigh, right.shin, right.foot, left_hip,
    ];
    if request.arm_swing_rad != 0.0 {
        authored.push(node_index(nodes, &request.bindings.left_arm));
        authored.push(node_index(nodes, &request.bindings.right_arm));
    }
    if let Some(torso) = &request.bindings.torso {
        authored.push(node_index(nodes, torso));
    }
    for index in authored {
        if document
            .locked_bones
            .iter()
            .any(|locked| locked == &nodes[index].id)
        {
            return Err(ProceduralError::LockedNode {
                node: nodes[index].id.clone(),
            });
        }
    }
    if leg_span <= 1e-6 {
        return Err(ProceduralError::UnsupportedLimbChain {
            role: BindingRole::LeftLeg,
            node: request.bindings.left_leg.clone(),
            message: "the resolved legs have no length".to_owned(),
        });
    }
    let half_span = leg_span * 0.5;

    if let Some(speed) = request.speed_units_per_s {
        validate_finite("speed_units_per_s", speed)?;
        if speed < 0.0 || speed > MAX_TRANSLATION_AMPLITUDE_UNITS {
            return Err(ProceduralError::ParameterOutOfRange {
                parameter: "speed_units_per_s".to_owned(),
                value: speed,
                min: 0.0,
                max: MAX_TRANSLATION_AMPLITUDE_UNITS,
            });
        }
    }
    let stride_units = match request.speed_units_per_s {
        Some(speed) => speed * request.duration_s,
        None => request.stride_units.unwrap_or(half_span),
    };
    validate_finite("stride_units", stride_units)?;
    if stride_units < 0.0 || stride_units > MAX_TRANSLATION_AMPLITUDE_UNITS {
        return Err(ProceduralError::ParameterOutOfRange {
            parameter: "stride_units".to_owned(),
            value: stride_units,
            min: 0.0,
            max: MAX_TRANSLATION_AMPLITUDE_UNITS,
        });
    }
    let support_fraction = request.support_fraction.unwrap_or(DEFAULT_SUPPORT_FRACTION);
    validate_finite("support_fraction", support_fraction)?;
    if !(MIN_SUPPORT_FRACTION..=MAX_SUPPORT_FRACTION).contains(&support_fraction) {
        return Err(ProceduralError::ParameterOutOfRange {
            parameter: "support_fraction".to_owned(),
            value: support_fraction,
            min: MIN_SUPPORT_FRACTION,
            max: MAX_SUPPORT_FRACTION,
        });
    }
    let lift_units = request.lift_units.unwrap_or(half_span * 0.25);
    validate_finite("lift_units", lift_units)?;
    if lift_units < 0.0 || lift_units > MAX_TRANSLATION_AMPLITUDE_UNITS {
        return Err(ProceduralError::ParameterOutOfRange {
            parameter: "lift_units".to_owned(),
            value: lift_units,
            min: 0.0,
            max: MAX_TRANSLATION_AMPLITUDE_UNITS,
        });
    }
    let weight_shift_units = request.weight_shift_units.unwrap_or(0.0);
    validate_finite("weight_shift_units", weight_shift_units)?;
    if weight_shift_units < 0.0 || weight_shift_units > MAX_TRANSLATION_AMPLITUDE_UNITS {
        return Err(ProceduralError::ParameterOutOfRange {
            parameter: "weight_shift_units".to_owned(),
            value: weight_shift_units,
            min: 0.0,
            max: MAX_TRANSLATION_AMPLITUDE_UNITS,
        });
    }
    let duration_s = request.duration_s;

    let hip_local = nodes[left_hip].local.translation;
    let hip_parent = nodes[left_hip]
        .parent
        .as_ref()
        .map(|parent| world[node_index(nodes, parent)])
        .unwrap_or(Affine2::IDENTITY);
    let left_side = if left.ankle.x <= right.ankle.x { -1.0 } else { 1.0 };

    let legs = [&left, &right];
    let mut leg_channels: [([Vec<ScalarKey>; 3], f64); 2] = [
        ([Vec::new(), Vec::new(), Vec::new()], 0.0),
        (
            [Vec::new(), Vec::new(), Vec::new()],
            request.phases.leg_phase_offset_cycles,
        ),
    ];
    let mut hip_keys = Vec::with_capacity(PLANTED_GAIT_SAMPLES + 5);
    // Author exact keys on every heel strike and toe-off in addition to the
    // uniform grid, so no interpolated segment straddles a contact boundary.
    let mut fractions: Vec<f64> = (0..=PLANTED_GAIT_SAMPLES)
        .map(|sample| sample as f64 / PLANTED_GAIT_SAMPLES as f64)
        .collect();
    for offset in [0.0, request.phases.leg_phase_offset_cycles] {
        for boundary in [0.0, support_fraction] {
            fractions.push(
                (boundary - support_fraction * 0.5 - offset).rem_euclid(1.0),
            );
        }
    }
    fractions.sort_by(|left, right| left.total_cmp(right));
    fractions.dedup_by(|left, right| (*left - *right).abs() < 1e-12);
    if let Some(last) = fractions.last_mut() {
        *last = 1.0;
    }
    for fraction in fractions {
        let time_s = fraction * duration_s;
        let left_phase = normalize_phase(fraction + support_fraction * 0.5);
        let sway = weight_shift_units
            * left_side
            * (std::f64::consts::TAU * (left_phase - support_fraction * 0.5)).cos();
        let local_sway = hip_parent.inverse_linear(Vec2::new(sway, 0.0));
        hip_keys.push(Vec2Key {
            time_s,
            value: Vec2::new(hip_local.x + local_sway.x, hip_local.y + local_sway.y),
            interpolation: Interpolation::Linear,
        });

        for (index, leg) in legs.iter().enumerate() {
            let phase = normalize_phase(left_phase + leg_channels[index].1);
            let offset = planted_foot_offset(phase, stride_units, support_fraction, lift_units);
            let target = Vec2::new(leg.ankle.x + offset.x, leg.ankle.y + offset.y);
            // A leg pivots at its own thigh joint, which may sit away from the
            // shared hip node's origin. Solving around the hip node origin
            // instead would displace the target and make the reach clamp carry
            // the ankle above the requested lift.
            let hip_now = Vec2::new(leg.hip.x + sway, leg.hip.y);
            let dx = target.x - hip_now.x;
            let dy = target.y - hip_now.y;
            let raw = (dx * dx + dy * dy).sqrt();
            let reach = raw.clamp((leg.l1 - leg.l2).abs() + 1e-6, leg.l1 + leg.l2 - 1e-6);
            let cos_angle = ((leg.l1 * leg.l1 + reach * reach - leg.l2 * leg.l2)
                / (2.0 * leg.l1 * reach))
                .clamp(-1.0, 1.0);
            let bend = cos_angle.acos();
            let base_angle = dy.atan2(dx);
            let knee_forward = Vec2::new(
                hip_now.x + leg.l1 * (base_angle + bend).cos(),
                hip_now.y + leg.l1 * (base_angle + bend).sin(),
            );
            let knee_backward = Vec2::new(
                hip_now.x + leg.l1 * (base_angle - bend).cos(),
                hip_now.y + leg.l1 * (base_angle - bend).sin(),
            );
            let knee = if knee_forward.x >= knee_backward.x {
                knee_forward
            } else {
                knee_backward
            };
            let thigh_angle = (knee.y - hip_now.y).atan2(knee.x - hip_now.x);
            let shin_angle = (target.y - knee.y).atan2(target.x - knee.x);
            let thigh_delta = thigh_angle - leg.thigh_angle;
            let shin_delta = shin_angle - leg.shin_angle;
            let channels = &mut leg_channels[index].0;
            channels[0].push(limb_rotation_keys(leg.thigh_local, thigh_delta, time_s));
            channels[1].push(limb_rotation_keys(
                leg.shin_local,
                shin_delta - thigh_delta,
                time_s,
            ));
            channels[2].push(limb_rotation_keys(leg.foot_local, -shin_delta, time_s));
        }
    }

    let mut transform_tracks = Vec::new();
    // The last sample re-evaluates phase 0, so its floating point values can
    // differ in the last bits. Copy the first sample's values to make the loop
    // seam bit-exact on every authored channel.
    for channels in &mut leg_channels {
        for channel in &mut channels.0 {
            let first = channel.first().map(|key| key.value);
            if let (Some(first), Some(last)) = (first, channel.last_mut()) {
                last.value = first;
            }
        }
    }
    let first_hip = hip_keys.first().map(|key| key.value);
    if let (Some(first), Some(last)) = (first_hip, hip_keys.last_mut()) {
        last.value = first;
    }
    transform_tracks.push(rotation_track(
        &request.bindings.left_leg,
        std::mem::take(&mut leg_channels[0].0[0]),
    ));
    transform_tracks.push(rotation_track(
        &request.bindings.right_leg,
        std::mem::take(&mut leg_channels[1].0[0]),
    ));
    transform_tracks.push(rotation_track(
        &nodes[left.shin].id,
        std::mem::take(&mut leg_channels[0].0[1]),
    ));
    transform_tracks.push(rotation_track(
        &nodes[right.shin].id,
        std::mem::take(&mut leg_channels[1].0[1]),
    ));
    transform_tracks.push(rotation_track(
        &nodes[left.foot].id,
        std::mem::take(&mut leg_channels[0].0[2]),
    ));
    transform_tracks.push(rotation_track(
        &nodes[right.foot].id,
        std::mem::take(&mut leg_channels[1].0[2]),
    ));
    if weight_shift_units > 0.0 {
        transform_tracks.push(NodeTransformTrack {
            node: nodes[left_hip].id.clone(),
            translation: hip_keys,
            rotation: Vec::new(),
            scale: Vec::new(),
            shear: Vec::new(),
        });
    }
    append_limb_oscillation_tracks(document, request, &mut transform_tracks);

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

/// Author the arm counter-swing and optional torso bob on top of the planted
/// leg keys, so one clip carries the whole gait.
fn append_limb_oscillation_tracks(
    document: &AnimDocument,
    request: &WalkCycleRequest,
    transform_tracks: &mut Vec<NodeTransformTrack>,
) {
    let interpolation = request.easing.interpolation();
    let duration_s = request.duration_s;
    if request.arm_swing_rad != 0.0 {
        let counter_swing = request.arm_counter_swing.unwrap_or(true);
        let left = node_by_id(document, &request.bindings.left_arm)
            .expect("binding validation confirmed left arm exists");
        let right = node_by_id(document, &request.bindings.right_arm)
            .expect("binding validation confirmed right arm exists");
        let (left_phase, right_phase) = if counter_swing {
            (
                request.phases.arm_phase_offset_cycles,
                request.phases.leg_phase_offset_cycles + request.phases.arm_phase_offset_cycles,
            )
        } else {
            (0.0, request.phases.leg_phase_offset_cycles)
        };
        transform_tracks.push(rotation_track(
            &request.bindings.left_arm,
            rotation_keys(
                left.local.rotation_rad,
                request.arm_swing_rad,
                left_phase,
                duration_s,
                interpolation,
            ),
        ));
        transform_tracks.push(rotation_track(
            &request.bindings.right_arm,
            rotation_keys(
                right.local.rotation_rad,
                request.arm_swing_rad,
                right_phase,
                duration_s,
                interpolation,
            ),
        ));
    }
    if let Some(torso_id) = &request.bindings.torso {
        if request.torso_bob_units != Vec2::ZERO {
            let torso =
                node_by_id(document, torso_id).expect("binding validation confirmed torso exists");
            transform_tracks.push(NodeTransformTrack {
                node: torso_id.clone(),
                translation: translation_keys(
                    torso.local.translation,
                    request.torso_bob_units,
                    request.phases.torso_phase_offset_cycles,
                    duration_s,
                    interpolation,
                ),
                rotation: Vec::new(),
                scale: Vec::new(),
                shear: Vec::new(),
            });
        }
    }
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
