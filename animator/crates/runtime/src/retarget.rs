//! Read-only clip retargeting between compatible schema v1 skeletons.
//!
//! Retargeting takes validated source and target documents, an explicit
//! one-to-one node map, explicit translation scaling and a new clip id, and
//! returns a new editable [`Clip`] for the target document. The source and
//! target documents are borrowed and never mutated; the caller decides when
//! and whether to insert the returned clip.
//!
//! See the crate `README.md` for the full retargeting contract, coordinate
//! conventions and limitations.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

use avengine_animator_schema::{
    is_valid_id, validate::validate_document, AnimDocument, AttachmentId, AttachmentKey,
    AttachmentTrack, Clip, ClipId, ClipTimeMap, ClipTimePoint, ConstraintId, DrawOrderKey,
    DrawOrderTrack, EventKey, InfluenceTrack, Interpolation, MaskId, Node, NodeId,
    NodeTransformTrack, ScalarKey, SlotId, Transform2d, Vec2, Vec2Key, SCHEMA_VERSION_V2,
    SCHEMA_VERSION_V5,
};
use serde::{Deserialize, Serialize};

/// Explicit, serializable clip retargeting request.
///
/// `node_map` is the stable source-to-target node mapping. It must be
/// one-to-one on the target side and preserve parent/root relationships for
/// every mapped node. Only mapped nodes are retargeted; a source transform
/// track for an unmapped node is rejected rather than dropped.
///
/// `translation_scale` is the explicit componentwise factor applied to each
/// keyed local translation delta relative to the source rest pose. It is
/// mandatory so differing proportions are always an explicit author choice.
///
/// The optional maps are only needed for data the source clip actually uses:
/// `slot_map` and `attachment_map` for discrete attachment/draw-order tracks,
/// and `mask_map` when the source clip mask should resolve to a different
/// target mask id (otherwise the same id is used).
///
/// `speed`, `amplitude`, `mirror` and `included_nodes` are optional motion
/// options. Omitting them reproduces the pre-existing retarget exactly, and
/// they are omitted again on serialization while they hold their identity
/// values, so a default request keeps its previous bytes.
///
/// `target_stack` is the optional, mutually independent decision about an
/// **enabled** target modifier stack. Leaving it out keeps the historical
/// strict rejection of any enabled target constraint.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RetargetRequest {
    /// Source clip to copy.
    pub source_clip: ClipId,
    /// New clip id in the target document; must be valid and unused there.
    pub target_clip: ClipId,
    /// Explicit source node -> target node map.
    pub node_map: BTreeMap<NodeId, NodeId>,
    /// Componentwise scale applied to local translation deltas relative to
    /// the source rest pose. Must be finite.
    pub translation_scale: Vec2,
    /// Explicit source slot -> target slot map for discrete slot tracks.
    #[serde(default)]
    pub slot_map: BTreeMap<SlotId, SlotId>,
    /// Explicit source attachment -> target attachment map for attachment
    /// tracks.
    #[serde(default)]
    pub attachment_map: BTreeMap<AttachmentId, AttachmentId>,
    /// Optional source mask -> target mask map for the clip mask.
    #[serde(default)]
    pub mask_map: BTreeMap<MaskId, MaskId>,
    /// Playback speed multiplier in `0.1..=4.0`; defaults to `1.0`. Every
    /// clip duration, transform key time, discrete key time and event time is
    /// divided by this value, so the motion plays `speed` times faster.
    #[serde(default = "default_speed", skip_serializing_if = "is_default_speed")]
    pub speed: f64,
    /// Motion amplitude multiplier in `0.0..=2.0`; defaults to `1.0`. It
    /// scales every rest-relative motion delta (translation, rotation and the
    /// scale ratio delta) around the target rest pose; `0.0` transfers timing
    /// only and leaves every keyed channel at the target rest value.
    #[serde(
        default = "default_amplitude",
        skip_serializing_if = "is_default_amplitude"
    )]
    pub amplitude: f64,
    /// Mirror the motion horizontally; defaults to `false`. Each transferred
    /// translation delta and rotation delta has its horizontal sign flipped.
    /// No left/right node, slot or attachment remapping is implied: the
    /// caller supplies `node_map` (and the discrete maps) explicitly.
    #[serde(default, skip_serializing_if = "is_false")]
    pub mirror: bool,
    /// Optional explicit subset of source joint ids for a partial-body
    /// transfer. `None` transfers the whole clip. `Some(ids)` must be
    /// non-empty, unique and known in the source skeleton, and transfers only
    /// the transform tracks of those joints: attachment tracks, draw-order
    /// tracks and events are not transferred, and a masked source clip is
    /// rejected rather than silently unmasked. Ancestor validation still
    /// applies to every mapped node, and source tracks for joints outside the
    /// selection may stay unmapped.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub included_nodes: Option<Vec<NodeId>>,
    /// How an enabled target modifier stack is treated. `None` (the default)
    /// keeps the historical strict rejection with `UnsupportedConstraint`.
    /// `Some(TargetStack::Live)` accepts the stack and returns a clip with no
    /// influence tracks, so the target stack modifies it at sampling time
    /// exactly like an authored clip. `Some(TargetStack::Suppress)` accepts
    /// the stack and returns one zero-valued influence key per target
    /// constraint, making the stack inert on this clip only; the document,
    /// the other clips and the global constraint flags are untouched. The
    /// option is omitted again on serialization, so the default request keeps
    /// its previous bytes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_stack: Option<TargetStack>,
}

/// Target-stack policy for a retarget request.
///
/// An enabled target constraint stack is a document-global property, while
/// influence is per clip. These two modes are the two ways a transferred clip
/// can stay coherent with that stack without duplicating the solver.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TargetStack {
    /// Evaluate the enabled target stack normally: the returned clip carries
    /// no influence tracks, so the target's own modifiers apply to it.
    Live,
    /// Neutralise the enabled target stack for this clip only: the returned
    /// clip carries one `time_s = 0.0`, `value = 0.0` linear influence key per
    /// target constraint id, including disabled entries, which is exactly the
    /// shape `bake_modifiers` writes over the document it bakes.
    Suppress,
}

fn default_speed() -> f64 {
    1.0
}

fn default_amplitude() -> f64 {
    1.0
}

fn is_default_speed(value: &f64) -> bool {
    *value == default_speed()
}

fn is_default_amplitude(value: &f64) -> bool {
    *value == default_amplitude()
}

fn is_false(value: &bool) -> bool {
    !*value
}

/// Smallest accepted `speed` value.
pub const MIN_SPEED: f64 = 0.1;
/// Largest accepted `speed` value.
pub const MAX_SPEED: f64 = 4.0;
/// Smallest accepted `amplitude` value.
pub const MIN_AMPLITUDE: f64 = 0.0;
/// Largest accepted `amplitude` value.
pub const MAX_AMPLITUDE: f64 = 2.0;

/// Why a retarget request could not be honoured.
///
/// Every unsupported or ambiguous input has a structured variant; nothing is
/// silently dropped, and no partial clip is returned.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum RetargetError {
    InvalidSourceDocument {
        message: String,
    },
    InvalidTargetDocument {
        message: String,
    },
    UnknownSourceClip {
        clip: ClipId,
    },
    InvalidClipId {
        clip: ClipId,
    },
    DuplicateTargetClip {
        clip: ClipId,
    },
    NonFiniteTranslationScale,
    NonFiniteSpeed,
    SpeedOutOfRange {
        speed: f64,
    },
    NonFiniteAmplitude,
    AmplitudeOutOfRange {
        amplitude: f64,
    },
    EmptyIncludedNodes,
    DuplicateIncludedNode {
        node: NodeId,
    },
    UnknownIncludedNode {
        node: NodeId,
    },
    SubsetMaskUnsupported {
        mask: MaskId,
    },
    UnsupportedInfluenceTrack {
        constraint: ConstraintId,
    },
    UnsupportedConstraint {
        document: String,
        constraint: ConstraintId,
    },
    UnknownSourceNode {
        node: NodeId,
    },
    UnknownTargetNode {
        node: NodeId,
    },
    DuplicateTargetNode {
        source: NodeId,
        target: NodeId,
    },
    IncompatibleHierarchy {
        source: NodeId,
        target: NodeId,
    },
    UnmappedTrackNode {
        node: NodeId,
    },
    UnknownSourceSlot {
        slot: SlotId,
    },
    UnknownTargetSlot {
        slot: SlotId,
    },
    DuplicateTargetSlot {
        source: SlotId,
        target: SlotId,
    },
    UnmappedTrackSlot {
        slot: SlotId,
    },
    UnknownSourceAttachment {
        attachment: AttachmentId,
    },
    UnknownTargetAttachment {
        attachment: AttachmentId,
    },
    DuplicateTargetAttachment {
        source: AttachmentId,
        target: AttachmentId,
    },
    UnmappedAttachment {
        attachment: AttachmentId,
    },
    UnmappedMask {
        mask: MaskId,
        target: MaskId,
    },
    UnmappedMaskNode {
        mask: MaskId,
        node: NodeId,
    },
    UnmappedMaskSlot {
        mask: MaskId,
        slot: SlotId,
    },
    MaskMismatch {
        source: MaskId,
        target: MaskId,
    },
    DegenerateSourceScale {
        node: NodeId,
        component: String,
    },
    NonFiniteResult {
        node: NodeId,
        channel: String,
    },
    UnsupportedTimeMap {
        message: String,
    },
    InvalidResult {
        message: String,
    },
}

impl fmt::Display for RetargetError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidSourceDocument { message } => {
                write!(f, "invalid source document: {message}")
            }
            Self::InvalidTargetDocument { message } => {
                write!(f, "invalid target document: {message}")
            }
            Self::UnknownSourceClip { clip } => write!(f, "unknown source clip {clip:?}"),
            Self::InvalidClipId { clip } => write!(f, "invalid target clip id {clip:?}"),
            Self::DuplicateTargetClip { clip } => {
                write!(f, "target document already has clip {clip:?}")
            }
            Self::NonFiniteTranslationScale => {
                write!(f, "translation_scale must be finite")
            }
            Self::NonFiniteSpeed => write!(f, "speed must be finite"),
            Self::SpeedOutOfRange { speed } => write!(
                f,
                "speed {speed} is outside the supported {MIN_SPEED}..={MAX_SPEED} range"
            ),
            Self::NonFiniteAmplitude => write!(f, "amplitude must be finite"),
            Self::AmplitudeOutOfRange { amplitude } => write!(
                f,
                "amplitude {amplitude} is outside the supported {MIN_AMPLITUDE}..={MAX_AMPLITUDE} range"
            ),
            Self::EmptyIncludedNodes => {
                write!(
                    f,
                    "included_nodes must not be empty; omit it for a full-body transfer"
                )
            }
            Self::DuplicateIncludedNode { node } => {
                write!(f, "included_nodes lists node {node:?} more than once")
            }
            Self::UnknownIncludedNode { node } => {
                write!(f, "included_nodes references unknown source node {node:?}")
            }
            Self::SubsetMaskUnsupported { mask } => write!(
                f,
                "source clip mask {mask:?} cannot be transferred with an included_nodes subset"
            ),
            Self::UnsupportedInfluenceTrack { constraint } => write!(
                f,
                "source clip has active (nonzero) keyed influence for constraint {constraint:?}, which cannot be retargeted"
            ),
            Self::UnsupportedConstraint {
                document,
                constraint,
            } => write!(
                f,
                "{document} document contains unsupported enabled constraint {constraint:?} with active influence"
            ),
            Self::UnknownSourceNode { node } => {
                write!(f, "node map references unknown source node {node:?}")
            }
            Self::UnknownTargetNode { node } => {
                write!(f, "node map references unknown target node {node:?}")
            }
            Self::DuplicateTargetNode { source, target } => {
                write!(
                    f,
                    "node map maps source node {source:?} to target node {target:?} which is already mapped"
                )
            }
            Self::IncompatibleHierarchy { source, target } => write!(
                f,
                "skeleton hierarchies are incompatible at mapped node {source:?} -> {target:?}"
            ),
            Self::UnmappedTrackNode { node } => {
                write!(
                    f,
                    "source transform track node {node:?} has no node map entry"
                )
            }
            Self::UnknownSourceSlot { slot } => {
                write!(f, "slot map references unknown source slot {slot:?}")
            }
            Self::UnknownTargetSlot { slot } => {
                write!(f, "slot map references unknown target slot {slot:?}")
            }
            Self::DuplicateTargetSlot { source, target } => write!(
                f,
                "slot map maps source slot {source:?} to target slot {target:?} which is already mapped"
            ),
            Self::UnmappedTrackSlot { slot } => {
                write!(
                    f,
                    "source discrete track slot {slot:?} has no slot map entry"
                )
            }
            Self::UnknownSourceAttachment { attachment } => {
                write!(
                    f,
                    "attachment map references unknown source attachment {attachment:?}"
                )
            }
            Self::UnknownTargetAttachment { attachment } => {
                write!(
                    f,
                    "attachment map references unknown target attachment {attachment:?}"
                )
            }
            Self::DuplicateTargetAttachment { source, target } => write!(
                f,
                "attachment map maps source attachment {source:?} to target attachment {target:?} which is already mapped"
            ),
            Self::UnmappedAttachment { attachment } => {
                write!(
                    f,
                    "source attachment track key references unmapped attachment {attachment:?}"
                )
            }
            Self::UnmappedMask { mask, target } => write!(
                f,
                "source clip mask {mask:?} cannot resolve to target mask {target:?}"
            ),
            Self::UnmappedMaskNode { mask, node } => {
                write!(f, "source mask {mask:?} contains unmapped node {node:?}")
            }
            Self::UnmappedMaskSlot { mask, slot } => {
                write!(f, "source mask {mask:?} contains unmapped slot {slot:?}")
            }
            Self::MaskMismatch { source, target } => write!(
                f,
                "source mask {source:?} and target mask {target:?} select different mapped members"
            ),
            Self::DegenerateSourceScale { node, component } => write!(
                f,
                "source node {node:?} has zero rest scale component {component}; scale delta is undefined"
            ),
            Self::NonFiniteResult { node, channel } => write!(
                f,
                "retargeting node {node:?} produced a non-finite {channel} value"
            ),
            Self::UnsupportedTimeMap { message } => {
                write!(f, "clip time map cannot be retargeted: {message}")
            }
            Self::InvalidResult { message } => {
                write!(f, "retargeted clip failed target validation: {message}")
            }
        }
    }
}

impl std::error::Error for RetargetError {}

fn check_enabled_constraints(document: &AnimDocument, role: &str) -> Result<(), RetargetError> {
    for constraint in &document.constraints {
        if constraint.enabled {
            return Err(RetargetError::UnsupportedConstraint {
                document: role.to_owned(),
                constraint: constraint.id.clone(),
            });
        }
    }
    Ok(())
}

/// Proves that every enabled source constraint has zero influence on the source
/// clip, so dropping its influence tracks and its document-local modifier ids
/// cannot lose active influence.
///
/// A baked clip keeps the whole modifier stack enabled and neutralises it per
/// clip with one zero key per constraint, so an enabled stack alone is not
/// active influence. A constraint is inert for this clip when either:
///
/// * it is disabled (sampling ignores it);
/// * the clip has an influence track for it and every key is exactly `0.0`
///   (keyed influence overrides the constant `blend` for the whole clip); or
/// * it has no influence track and its constant `blend` is exactly `0.0`.
///
/// Any enabled constraint that keeps a nonzero constant blend, and any nonzero
/// keyed influence, is active and rejected instead of being silently dropped.
fn check_source_influence(source: &AnimDocument, source_clip: &Clip) -> Result<(), RetargetError> {
    for track in &source_clip.influence_tracks {
        if track.keys.iter().any(|key| key.value != 0.0) {
            return Err(RetargetError::UnsupportedInfluenceTrack {
                constraint: track.constraint.clone(),
            });
        }
    }
    for constraint in &source.constraints {
        if !constraint.enabled {
            continue;
        }
        let keyed_inert = source_clip
            .influence_tracks
            .iter()
            .any(|track| track.constraint == constraint.id);
        if keyed_inert || constraint.blend == 0.0 {
            continue;
        }
        return Err(RetargetError::UnsupportedConstraint {
            document: "source".to_owned(),
            constraint: constraint.id.clone(),
        });
    }
    Ok(())
}

fn find_node<'a>(document: &'a AnimDocument, id: &NodeId) -> Option<&'a Node> {
    document.skeleton.nodes.iter().find(|node| &node.id == id)
}

fn find_slot_exists(document: &AnimDocument, id: &SlotId) -> bool {
    document.slots.iter().any(|slot| &slot.id == id)
}

fn attachment_exists(document: &AnimDocument, id: &AttachmentId) -> bool {
    document.skins.iter().any(|skin| {
        skin.slots.iter().any(|slot| {
            slot.attachments
                .iter()
                .any(|attachment| &attachment.id == id)
        })
    })
}

fn validate_node_map(
    source: &AnimDocument,
    target: &AnimDocument,
    node_map: &BTreeMap<NodeId, NodeId>,
) -> Result<(), RetargetError> {
    let mut seen_targets: BTreeMap<&NodeId, &NodeId> = BTreeMap::new();
    for (source_id, target_id) in node_map {
        let source_node =
            find_node(source, source_id).ok_or_else(|| RetargetError::UnknownSourceNode {
                node: source_id.clone(),
            })?;
        let target_node =
            find_node(target, target_id).ok_or_else(|| RetargetError::UnknownTargetNode {
                node: target_id.clone(),
            })?;
        if seen_targets.insert(target_id, source_id).is_some() {
            return Err(RetargetError::DuplicateTargetNode {
                source: source_id.clone(),
                target: target_id.clone(),
            });
        }
        match (&source_node.parent, &target_node.parent) {
            (None, None) => {}
            (Some(source_parent), Some(target_parent)) => {
                if node_map.get(source_parent) != Some(target_parent) {
                    return Err(RetargetError::IncompatibleHierarchy {
                        source: source_id.clone(),
                        target: target_id.clone(),
                    });
                }
            }
            _ => {
                return Err(RetargetError::IncompatibleHierarchy {
                    source: source_id.clone(),
                    target: target_id.clone(),
                });
            }
        }
    }
    Ok(())
}

fn validate_slot_map(
    source: &AnimDocument,
    target: &AnimDocument,
    slot_map: &BTreeMap<SlotId, SlotId>,
) -> Result<(), RetargetError> {
    let mut seen_targets: BTreeMap<&SlotId, &SlotId> = BTreeMap::new();
    for (source_id, target_id) in slot_map {
        if !find_slot_exists(source, source_id) {
            return Err(RetargetError::UnknownSourceSlot {
                slot: source_id.clone(),
            });
        }
        if !find_slot_exists(target, target_id) {
            return Err(RetargetError::UnknownTargetSlot {
                slot: target_id.clone(),
            });
        }
        if seen_targets.insert(target_id, source_id).is_some() {
            return Err(RetargetError::DuplicateTargetSlot {
                source: source_id.clone(),
                target: target_id.clone(),
            });
        }
    }
    Ok(())
}

fn validate_attachment_map(
    source: &AnimDocument,
    target: &AnimDocument,
    attachment_map: &BTreeMap<AttachmentId, AttachmentId>,
) -> Result<(), RetargetError> {
    let mut seen_targets: BTreeMap<&AttachmentId, &AttachmentId> = BTreeMap::new();
    for (source_id, target_id) in attachment_map {
        if !attachment_exists(source, source_id) {
            return Err(RetargetError::UnknownSourceAttachment {
                attachment: source_id.clone(),
            });
        }
        if !attachment_exists(target, target_id) {
            return Err(RetargetError::UnknownTargetAttachment {
                attachment: target_id.clone(),
            });
        }
        if seen_targets.insert(target_id, source_id).is_some() {
            return Err(RetargetError::DuplicateTargetAttachment {
                source: source_id.clone(),
                target: target_id.clone(),
            });
        }
    }
    Ok(())
}

fn retarget_mask_id(
    source: &AnimDocument,
    target: &AnimDocument,
    request: &RetargetRequest,
    source_mask_id: &MaskId,
) -> Result<MaskId, RetargetError> {
    let target_mask_id = request
        .mask_map
        .get(source_mask_id)
        .cloned()
        .unwrap_or_else(|| source_mask_id.clone());
    let source_mask = source
        .masks
        .iter()
        .find(|mask| &mask.id == source_mask_id)
        .expect("validated source clip mask resolves");
    let target_mask = target
        .masks
        .iter()
        .find(|mask| &mask.id == &target_mask_id)
        .ok_or_else(|| RetargetError::UnmappedMask {
            mask: source_mask_id.clone(),
            target: target_mask_id.clone(),
        })?;

    let mut expected_nodes = BTreeSet::new();
    for node in &source_mask.nodes {
        let mapped = request
            .node_map
            .get(node)
            .ok_or_else(|| RetargetError::UnmappedMaskNode {
                mask: source_mask_id.clone(),
                node: node.clone(),
            })?;
        expected_nodes.insert(mapped.clone());
    }
    let mut expected_slots = BTreeSet::new();
    for slot in &source_mask.slots {
        let mapped = request
            .slot_map
            .get(slot)
            .ok_or_else(|| RetargetError::UnmappedMaskSlot {
                mask: source_mask_id.clone(),
                slot: slot.clone(),
            })?;
        expected_slots.insert(mapped.clone());
    }
    let target_nodes: BTreeSet<NodeId> = target_mask.nodes.iter().cloned().collect();
    let target_slots: BTreeSet<SlotId> = target_mask.slots.iter().cloned().collect();
    if source_mask.invert != target_mask.invert
        || expected_nodes != target_nodes
        || expected_slots != target_slots
    {
        return Err(RetargetError::MaskMismatch {
            source: source_mask_id.clone(),
            target: target_mask_id,
        });
    }
    Ok(target_mask_id)
}

struct MotionOptions {
    speed: f64,
    amplitude: f64,
    mirror: bool,
    translation_scale: Vec2,
}

impl MotionOptions {
    fn from_request(request: &RetargetRequest) -> Self {
        Self {
            speed: request.speed,
            amplitude: request.amplitude,
            mirror: request.mirror,
            translation_scale: request.translation_scale,
        }
    }

    /// Every clip and key time is divided by `speed`, so `speed` above `1`
    /// plays the motion faster and shortens the resulting clip.
    fn scale_time(&self, time_s: f64) -> f64 {
        time_s / self.speed
    }

    /// Converts a playback-to-source time map together with the clip duration.
    ///
    /// A map is authored on the source playback clock, so an unchanged
    /// duration keeps its points verbatim. A speed change scales *both* axes by
    /// the same factor as every key time and duration: the old map tied
    /// playback `p` to source `s`, and the new map ties `p / speed` to
    /// `s / speed`, so authored keys keep sampling exactly as before at the
    /// retargeted clip's playback times. A conversion that would no longer
    /// form a finite, strictly increasing full-range map is rejected instead
    /// of being written or dropped.
    fn scale_time_map(
        &self,
        time_map: Option<&ClipTimeMap>,
        duration_s: f64,
    ) -> Result<Option<ClipTimeMap>, RetargetError> {
        let Some(map) = time_map else {
            return Ok(None);
        };
        if self.speed == 1.0 {
            return Ok(Some(map.clone()));
        }
        let points: Vec<ClipTimePoint> = map
            .points
            .iter()
            .map(|point| ClipTimePoint {
                playback_s: self.scale_time(point.playback_s),
                source_s: self.scale_time(point.source_s),
            })
            .collect();
        let scaled = ClipTimeMap { points };
        if !scaled.is_well_formed(duration_s) {
            return Err(RetargetError::UnsupportedTimeMap {
                message: format!(
                    "scaling by speed {} no longer yields a finite, strictly increasing \
map spanning playback and source 0..={duration_s}",
                    self.speed
                ),
            });
        }
        Ok(Some(scaled))
    }

    /// Applies the horizontal mirror sign flip to a horizontal delta.
    fn horizontal(&self, delta: f64) -> f64 {
        if self.mirror {
            -delta
        } else {
            delta
        }
    }
}

fn validate_motion_options(request: &RetargetRequest) -> Result<(), RetargetError> {
    if !request.speed.is_finite() {
        return Err(RetargetError::NonFiniteSpeed);
    }
    if !(MIN_SPEED..=MAX_SPEED).contains(&request.speed) {
        return Err(RetargetError::SpeedOutOfRange {
            speed: request.speed,
        });
    }
    if !request.amplitude.is_finite() {
        return Err(RetargetError::NonFiniteAmplitude);
    }
    if !(MIN_AMPLITUDE..=MAX_AMPLITUDE).contains(&request.amplitude) {
        return Err(RetargetError::AmplitudeOutOfRange {
            amplitude: request.amplitude,
        });
    }
    Ok(())
}

/// Validates an explicit partial-body selection and returns its set form.
///
/// `None` means a full-body transfer. `Some` must be non-empty, free of
/// duplicates and name only nodes that exist in the source skeleton; the
/// source document is validated before this runs, so every id is checked
/// against the union of rest-pose nodes only.
fn included_node_set(
    source: &AnimDocument,
    included_nodes: &Option<Vec<NodeId>>,
) -> Result<Option<BTreeSet<NodeId>>, RetargetError> {
    let Some(nodes) = included_nodes else {
        return Ok(None);
    };
    if nodes.is_empty() {
        return Err(RetargetError::EmptyIncludedNodes);
    }
    let mut selected = BTreeSet::new();
    for node in nodes {
        find_node(source, node)
            .ok_or_else(|| RetargetError::UnknownIncludedNode { node: node.clone() })?;
        if !selected.insert(node.clone()) {
            return Err(RetargetError::DuplicateIncludedNode { node: node.clone() });
        }
    }
    Ok(Some(selected))
}

fn retarget_translation_key(
    target_node: &NodeId,
    source_rest: &Transform2d,
    target_rest: &Transform2d,
    options: &MotionOptions,
    key: &Vec2Key,
) -> Result<Vec2Key, RetargetError> {
    let delta_x = options.horizontal(
        (key.value.x - source_rest.translation.x) * options.translation_scale.x * options.amplitude,
    );
    let delta_y =
        (key.value.y - source_rest.translation.y) * options.translation_scale.y * options.amplitude;
    let value = Vec2 {
        x: target_rest.translation.x + delta_x,
        y: target_rest.translation.y + delta_y,
    };
    if !value.is_finite() {
        return Err(RetargetError::NonFiniteResult {
            node: target_node.clone(),
            channel: "translation".to_owned(),
        });
    }
    Ok(Vec2Key {
        time_s: options.scale_time(key.time_s),
        value,
        interpolation: key.interpolation,
    })
}

fn retarget_rotation_key(
    target_node: &NodeId,
    source_rest: &Transform2d,
    target_rest: &Transform2d,
    options: &MotionOptions,
    key: &ScalarKey,
) -> Result<ScalarKey, RetargetError> {
    let delta = options.horizontal((key.value - source_rest.rotation_rad) * options.amplitude);
    let value = target_rest.rotation_rad + delta;
    if !value.is_finite() {
        return Err(RetargetError::NonFiniteResult {
            node: target_node.clone(),
            channel: "rotation".to_owned(),
        });
    }
    Ok(ScalarKey {
        time_s: options.scale_time(key.time_s),
        value,
        interpolation: key.interpolation,
    })
}

fn retarget_scale_key(
    source_node: &NodeId,
    target_node: &NodeId,
    source_rest: &Transform2d,
    target_rest: &Transform2d,
    options: &MotionOptions,
    key: &Vec2Key,
) -> Result<Vec2Key, RetargetError> {
    if source_rest.scale.x == 0.0 {
        return Err(RetargetError::DegenerateSourceScale {
            node: source_node.clone(),
            component: "x".to_owned(),
        });
    }
    if source_rest.scale.y == 0.0 {
        return Err(RetargetError::DegenerateSourceScale {
            node: source_node.clone(),
            component: "y".to_owned(),
        });
    }
    // The rest-relative motion delta of a scale key is its ratio delta, which
    // shrinks toward the target rest scale as amplitude approaches zero.
    let ratio_x = key.value.x / source_rest.scale.x;
    let ratio_y = key.value.y / source_rest.scale.y;
    let value = Vec2 {
        x: target_rest.scale.x * (1.0 + (ratio_x - 1.0) * options.amplitude),
        y: target_rest.scale.y * (1.0 + (ratio_y - 1.0) * options.amplitude),
    };
    if !value.is_finite() {
        return Err(RetargetError::NonFiniteResult {
            node: target_node.clone(),
            channel: "scale".to_owned(),
        });
    }
    Ok(Vec2Key {
        time_s: options.scale_time(key.time_s),
        value,
        interpolation: key.interpolation,
    })
}

/// Keyed shear is a dimensionless slant on the already scaled local axes, so
/// its rest-relative delta transfers additively onto the target rest shear.
/// A horizontal mirror negates both components, matching the rotation sign
/// flip a reflection produces.
fn retarget_shear_key(
    target_node: &NodeId,
    source_rest: &Transform2d,
    target_rest: &Transform2d,
    options: &MotionOptions,
    key: &Vec2Key,
) -> Result<Vec2Key, RetargetError> {
    let delta_x = options.horizontal((key.value.x - source_rest.shear.x) * options.amplitude);
    let delta_y = options.horizontal((key.value.y - source_rest.shear.y) * options.amplitude);
    let value = Vec2 {
        x: target_rest.shear.x + delta_x,
        y: target_rest.shear.y + delta_y,
    };
    if !value.is_finite() {
        return Err(RetargetError::NonFiniteResult {
            node: target_node.clone(),
            channel: "shear".to_owned(),
        });
    }
    Ok(Vec2Key {
        time_s: options.scale_time(key.time_s),
        value,
        interpolation: key.interpolation,
    })
}

fn retarget_track(
    source: &AnimDocument,
    target: &AnimDocument,
    request: &RetargetRequest,
    options: &MotionOptions,
    track: &NodeTransformTrack,
) -> Result<NodeTransformTrack, RetargetError> {
    let target_node =
        request
            .node_map
            .get(&track.node)
            .ok_or_else(|| RetargetError::UnmappedTrackNode {
                node: track.node.clone(),
            })?;
    let source_node = find_node(source, &track.node).expect("validated track node resolves");
    let target_node_def = find_node(target, target_node).expect("validated node map resolves");

    let translation = track
        .translation
        .iter()
        .map(|key| {
            retarget_translation_key(
                target_node,
                &source_node.rest,
                &target_node_def.rest,
                options,
                key,
            )
        })
        .collect::<Result<Vec<_>, _>>()?;
    let rotation = track
        .rotation
        .iter()
        .map(|key| {
            retarget_rotation_key(
                target_node,
                &source_node.rest,
                &target_node_def.rest,
                options,
                key,
            )
        })
        .collect::<Result<Vec<_>, _>>()?;
    let scale = track
        .scale
        .iter()
        .map(|key| {
            retarget_scale_key(
                &track.node,
                target_node,
                &source_node.rest,
                &target_node_def.rest,
                options,
                key,
            )
        })
        .collect::<Result<Vec<_>, _>>()?;
    let shear = track
        .shear
        .iter()
        .map(|key| {
            retarget_shear_key(
                target_node,
                &source_node.rest,
                &target_node_def.rest,
                options,
                key,
            )
        })
        .collect::<Result<Vec<_>, _>>()?;

    Ok(NodeTransformTrack {
        node: target_node.clone(),
        translation,
        rotation,
        scale,
        shear,
    })
}

/// Retarget one source clip onto a compatible target skeleton.
///
/// The returned clip is the only output. The source and target documents are
/// never modified; the caller may insert the returned clip into a cloned or
/// edited target document. The result is validated against a clone of the
/// target document before it is returned, so any unexpected contract failure
/// is reported as [`RetargetError::InvalidResult`].
///
/// Transform key timing and interpolation are copied verbatim unless `speed`
/// rescales them. For each keyed channel the animated local delta relative to
/// the source node's `rest` is transferred onto the target node's `rest`,
/// shortened by `amplitude` and optionally mirrored horizontally:
///
/// * translation: `target_rest.translation + (key - source_rest.translation) * translation_scale * amplitude`,
///   with the x component negated when `mirror` is set;
/// * rotation: `target_rest.rotation_rad + (key - source_rest.rotation_rad) * amplitude`
///   in raw radians, negated when `mirror` is set;
/// * scale: `target_rest.scale * (1 + (key / source_rest.scale - 1) * amplitude)`
///   componentwise, unaffected by `mirror`;
/// * shear: `target_rest.shear + (key - source_rest.shear) * amplitude`
///   componentwise, with both components negated when `mirror` is set.
///
/// A zero source rest scale component on a keyed scale channel is rejected
/// with [`RetargetError::DegenerateSourceScale`]. Events and clip metadata
/// (`name`, `duration_s`, `looping`) are copied. Source transform tracks
/// masked out by the clip mask remain in the result, and the clip mask is
/// preserved only when an equivalent target mask exists. Clip duration, every
/// transform/discrete key time and every event time is divided by `speed`.
///
/// `included_nodes` selects an explicit partial-body transfer: only the
/// transform tracks of the selected source joints are transferred, discrete
/// attachment/draw-order tracks and events are not transferred, a masked
/// source clip is rejected, and source tracks for joints outside the selection
/// need no `node_map` entry. Ancestor validation still applies to every mapped
/// node, so a selected joint keeps its required ancestor mapping.
///
/// Enabled constraints in either document are rejected as unsupported, except
/// an enabled **source** stack that is provably inert on the source clip: a
/// baked clip keeps its stack enabled and neutralises it with one zero key per
/// constraint, so it is accepted and transferred without copying the
/// source-local constraint ids. Disabled constraints do not affect sampling and
/// are allowed. A source clip with nonzero keyed influence is rejected rather
/// than silently losing active influence, and baked clips are transferred as
/// authored without re-solving or re-applying constraints.
///
/// The target side is decided by `request.target_stack`: omitting it keeps the
/// historical rejection above; [`TargetStack::Live`] accepts the enabled stack
/// and returns a clip with no influence tracks, so the target's own modifiers
/// apply to it at sampling time; [`TargetStack::Suppress`] accepts it and
/// returns one zero influence key per target constraint id, which makes the
/// stack inert for this clip only. Both modes leave the target document, its
/// constraint flags and every other clip untouched, and neither copies a
/// source-local constraint id.
pub fn retarget_clip(
    source: &AnimDocument,
    target: &AnimDocument,
    request: &RetargetRequest,
) -> Result<Clip, RetargetError> {
    validate_document(source).map_err(|error| RetargetError::InvalidSourceDocument {
        message: error.to_string(),
    })?;
    validate_document(target).map_err(|error| RetargetError::InvalidTargetDocument {
        message: error.to_string(),
    })?;
    // An enabled target stack is accepted only when the request says how the
    // returned clip stays coherent with it: `live` evaluates it normally,
    // `suppress` writes per-clip zero influence. Without the option the
    // historical strict rejection is preserved.
    if request.target_stack.is_none() {
        check_enabled_constraints(target, "target")?;
    }

    if !request.translation_scale.is_finite() {
        return Err(RetargetError::NonFiniteTranslationScale);
    }
    validate_motion_options(request)?;
    let included = included_node_set(source, &request.included_nodes)?;
    if !is_valid_id(request.target_clip.as_str()) {
        return Err(RetargetError::InvalidClipId {
            clip: request.target_clip.clone(),
        });
    }
    if target
        .clips
        .iter()
        .any(|clip| clip.id == request.target_clip)
    {
        return Err(RetargetError::DuplicateTargetClip {
            clip: request.target_clip.clone(),
        });
    }
    let source_clip = source
        .clips
        .iter()
        .find(|clip| clip.id == request.source_clip)
        .ok_or_else(|| RetargetError::UnknownSourceClip {
            clip: request.source_clip.clone(),
        })?;

    // An enabled source stack is only unsafe when it still has active
    // influence on the source clip. A baked clip keeps the stack enabled but
    // neutralises every entry per clip with zero-keyed influence, so its
    // source-local modifier ids can be dropped without losing influence.
    check_source_influence(source, source_clip)?;

    validate_node_map(source, target, &request.node_map)?;
    validate_slot_map(source, target, &request.slot_map)?;
    validate_attachment_map(source, target, &request.attachment_map)?;

    let partial = included.is_some();
    // A clip mask selects a fixed whole-body member set, which a partial
    // transfer cannot preserve; report it instead of dropping the mask.
    if let (true, Some(mask)) = (partial, &source_clip.mask) {
        return Err(RetargetError::SubsetMaskUnsupported { mask: mask.clone() });
    }

    let options = MotionOptions::from_request(request);

    let mut transform_tracks = Vec::with_capacity(source_clip.transform_tracks.len());
    for track in &source_clip.transform_tracks {
        if let Some(selected) = &included {
            if !selected.contains(&track.node) {
                continue;
            }
        }
        transform_tracks.push(retarget_track(source, target, request, &options, track)?);
    }

    let mut attachment_tracks = Vec::new();
    if !partial {
        attachment_tracks.reserve(source_clip.attachment_tracks.len());
        for track in &source_clip.attachment_tracks {
            let target_slot = request.slot_map.get(&track.slot).cloned().ok_or_else(|| {
                RetargetError::UnmappedTrackSlot {
                    slot: track.slot.clone(),
                }
            })?;
            let keys = track
                .keys
                .iter()
                .map(|key| {
                    let attachment = match &key.attachment {
                        None => None,
                        Some(attachment) => {
                            Some(request.attachment_map.get(attachment).cloned().ok_or_else(
                                || RetargetError::UnmappedAttachment {
                                    attachment: attachment.clone(),
                                },
                            )?)
                        }
                    };
                    Ok(AttachmentKey {
                        time_s: options.scale_time(key.time_s),
                        attachment,
                    })
                })
                .collect::<Result<Vec<_>, RetargetError>>()?;
            attachment_tracks.push(AttachmentTrack {
                slot: target_slot,
                keys,
            });
        }
    }

    let mut draw_order_tracks = Vec::new();
    if !partial {
        draw_order_tracks.reserve(source_clip.draw_order_tracks.len());
        for track in &source_clip.draw_order_tracks {
            let target_slot = request.slot_map.get(&track.slot).cloned().ok_or_else(|| {
                RetargetError::UnmappedTrackSlot {
                    slot: track.slot.clone(),
                }
            })?;
            draw_order_tracks.push(DrawOrderTrack {
                slot: target_slot,
                keys: track
                    .keys
                    .iter()
                    .map(|key| DrawOrderKey {
                        time_s: options.scale_time(key.time_s),
                        draw_order: key.draw_order,
                    })
                    .collect(),
            });
        }
    }

    // The partial case is rejected above, so only a full-body transfer reaches
    // mask resolution here.
    let mask = match &source_clip.mask {
        None => None,
        Some(mask_id) => Some(retarget_mask_id(source, target, request, mask_id)?),
    };

    let events: Vec<EventKey> = if partial {
        Vec::new()
    } else {
        source_clip
            .events
            .iter()
            .map(|event| EventKey {
                time_s: options.scale_time(event.time_s),
                id: event.id.clone(),
                payload: event.payload.clone(),
            })
            .collect()
    };
    // A time map is authored on the source playback clock. Preserve it (and
    // scale both axes with a speed change) instead of silently dropping it,
    // which would change which authored key plays at each playback time.
    let duration_s = options.scale_time(source_clip.duration_s);
    let time_map = options.scale_time_map(source_clip.time_map.as_ref(), duration_s)?;
    let result = Clip {
        id: request.target_clip.clone(),
        name: source_clip.name.clone(),
        duration_s,
        looping: source_clip.looping,
        mask,
        time_map,
        transform_tracks,
        attachment_tracks,
        draw_order_tracks,
        // Constraint ids are document-local, so a retargeted clip starts
        // without influence tracks rather than carrying unresolvable ones.
        // `suppress` is the exception: it writes the *target's* own ids so the
        // target stack is inert for this clip and for no other.
        influence_tracks: suppress_target_influence_tracks(target, request.target_stack),
        // Deformation tracks address source attachment ids and vertex indices;
        // a retargeted clip starts without them rather than carrying stale
        // topology into a different document.
        mesh_deform_tracks: Vec::new(),
        events,
        color_tracks: Default::default(),
        // Path keys address source constraint ids and `start`/`spacing` values
        // of the source stack, so a retargeted clip starts without them rather
        // than carrying placement that no target constraint owns.
        path_tracks: Default::default(),
    };

    let mut staged = target.clone();
    staged.clips.push(result.clone());
    // Influence tracks (the `suppress` shape) are schema v2 content. Validate
    // the staged document against the version the caller must actually declare
    // after inserting the clip, instead of rejecting a v1 target that is
    // upgraded together with the insert.
    if !result.influence_tracks.is_empty() && staged.schema_version < SCHEMA_VERSION_V2 {
        staged.schema_version = SCHEMA_VERSION_V2;
    }
    // A time map is schema v5 content, so a legacy target is staged at the
    // version that can actually carry the preserved map.
    if result.time_map.is_some() && staged.schema_version < SCHEMA_VERSION_V5 {
        staged.schema_version = SCHEMA_VERSION_V5;
    }
    validate_document(&staged).map_err(|error| RetargetError::InvalidResult {
        message: error.to_string(),
    })?;
    Ok(result)
}

/// The minimum document `schema_version` a target must declare after inserting
/// `clip`, which is the target's own version raised to schema v2 when the clip
/// carries influence tracks.
///
/// Callers that stage the clip in a scratch document (the editor preview) must
/// declare at least this version, otherwise the clip is version-restricted
/// content in a v1 document and validation fails.
pub fn required_schema_version(target: &AnimDocument, clip: &Clip) -> u32 {
    let mut version = target.schema_version;
    if !clip.influence_tracks.is_empty() {
        version = version.max(SCHEMA_VERSION_V2);
    }
    if clip.time_map.is_some() {
        version = version.max(SCHEMA_VERSION_V5);
    }
    version
}

/// One zero-valued linear influence key per target constraint id, or nothing
/// for every other mode.
///
/// This mirrors `bake_zero_influence_tracks` in the document crate, but over
/// the *target* document: disabled entries are included so the result is
/// identical to a bake, and the ids are the target's own, so nothing foreign
/// is copied.
fn suppress_target_influence_tracks(
    target: &AnimDocument,
    mode: Option<TargetStack>,
) -> Vec<InfluenceTrack> {
    if mode != Some(TargetStack::Suppress) {
        return Vec::new();
    }
    target
        .constraints
        .iter()
        .map(|constraint| InfluenceTrack {
            constraint: constraint.id.clone(),
            keys: vec![ScalarKey {
                time_s: 0.0,
                value: 0.0,
                interpolation: Interpolation::Linear,
            }],
        })
        .collect()
}
