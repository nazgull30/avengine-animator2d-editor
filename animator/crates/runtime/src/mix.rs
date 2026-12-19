//! Deterministic layered animation mixing.
//!
//! A [`MixRequest`] composes ordered clip layers over a base pose (node
//! defaults plus an optional named pose). Each layer samples its own clip at
//! its own independent time through the same track sampling, mask filtering
//! and time normalization used by [`sample`]. The resulting locals are then
//! constrained exactly once and converted to the same forward-kinematic node,
//! slot and drawable result types as ordinary sampling.
//!
//! **Composite influence rule.** Constraints still run once, after every layer
//! is combined, but each entry's influence is resolved from the layers instead
//! of the constant `blend`: with the constant `blend` as the base value, every
//! active layer (`enabled` and `weight > 0`) that keys an
//! [`InfluenceTrack`](avengine_animator_schema::InfluenceTrack) for that entry
//! contributes its keyed value sampled at its own normalized layer time —
//! `Override` interpolates from the running value, `Additive` adds the delta
//! from the base value — and the result is clamped to `0..=1`. An unkeyed layer
//! contributes nothing, so a legacy document keeps `blend` exactly; a disabled
//! entry stays `0`. A single full-weight layer therefore resolves the same
//! influence as sampling that clip alone, including a baked clip whose
//! zero-influence keys suppress a second constraint pass.
//!
//! **Temporal driver rule.** `foot_lock` windows and the `spring_bone` replay
//! need a clip-local time, which a composite pose does not have. The driver is
//! the highest-order active layer (the last enabled layer with `weight > 0`):
//! normalized layer time and clip are used, and the pre-constraint combined
//! pose is the spring replay's drive. A mix with no active layer has no clip
//! one full-weight layer this is exactly the ordinary sample of that clip.
//!
//! **Enablement rule.** A [`MixLayer`] carries an `enabled` flag that defaults
//! to `true`, so requests saved before the flag existed keep mixing all their
//! layers. A disabled layer is skipped by every stage at once — pose channels,
//! constraint influence, discrete attachment and draw-order selection, mask
//! activation, mesh deformation and the temporal driver — and its authored
//! `weight` is left untouched, so a request with only that layer disabled
//! evaluates exactly as if the layer had never been listed. Enablement is a
//! pure input: it is never normalized into the weight, so re-enabling a layer
//! restores the exact previous result.

use std::collections::HashMap;
use std::fmt;

use avengine_animator_schema::{
    AnimDocument, AttachmentId, Clip, ClipId, ConstraintId, Mask, MaskId, PoseId, SkinId,
    SlotColor, SlotId, SlotTintLayer, Transform2d, Vec2,
};
use serde::{Deserialize, Serialize};

use super::mesh::{MeshDeformOverride, canonical_mesh_geometry};
use super::{
    ChannelTouch, DiscreteTracks, InfluenceContext, ResolvedMask, Sample, SampleError,
    SlotSample, apply_constraints, apply_transform_tracks_masked, forward_kinematics,
    last_key_at_or_before, mask_allows_slot, resolve_slots, sample_mask_track,
    sample_scalar_channel, sample_slot_color_channel, source_time, spring_drive_enabled,
};
use super::mesh::clip_mesh_deform_offsets_at_source_time;

/// How a clip layer contributes its sampled channels relative to the base pose.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MixLayerMode {
    /// Override the assembled lower layers on the channels this layer keys.
    /// For each keyed and mask-allowed channel,
    /// `result = current + weight * (layer_value - current)`. Untouched
    /// channels (unkeyed, or excluded by the clip or layer mask) are preserved.
    /// The layer's keyed influence curves are folded in the same way to build
    /// each constraint's composite influence.
    Override,
    /// Add this layer's delta relative to the base pose:
    /// `result = current + weight * (layer_value - base_value)` componentwise
    /// on the channels this layer keys. Rotation deltas are raw radians with no
    /// wrap. Untouched channels contribute nothing. Keyed influence curves
    /// contribute `weight * (value - blend)` instead.
    Additive,
}

/// One ordered clip layer in a [`MixRequest`].
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MixLayer {
    /// Clip sampled by this layer.
    pub clip: ClipId,
    /// Independent layer time in seconds. Finite; normalized by the clip's
    /// `looping` flag exactly like [`sample`].
    pub time_s: f64,
    /// Layer weight in the inclusive range `0..=1`. Validated even when the
    /// layer is disabled, so toggling `enabled` never changes which requests
    /// are accepted.
    pub weight: f64,
    /// Override or additive contribution relative to the base pose.
    pub mode: MixLayerMode,
    /// Whether this layer contributes at all. Defaults to `true`, so requests
    /// saved before this flag existed keep mixing every layer.
    #[serde(default = "layer_enabled")]
    pub enabled: bool,
    /// Optional existing mask intersecting the clip's own mask for node
    /// transform channels and slot discrete tracks of this layer.
    #[serde(default)]
    pub mask: Option<MaskId>,
}

impl MixLayer {
    /// Whether this layer participates: it is enabled and carries a non-zero
    /// weight. A disabled layer is inert without losing its authored weight.
    fn is_active(&self) -> bool {
        self.enabled && self.weight > 0.0
    }
}

/// Serde default for [`MixLayer::enabled`]: layers are active unless a request
/// says otherwise, which keeps pre-existing requests mixing every layer.
fn layer_enabled() -> bool {
    true
}

/// Serializable layered mixing request.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MixRequest {
    /// Optional named pose applied before any layer.
    pub pose: Option<PoseId>,
    /// Active skin used to resolve slot attachments.
    pub skin: SkinId,
    /// Ordered clip layers; later layers act after earlier ones.
    pub layers: Vec<MixLayer>,
    /// Explicit deterministic selection rule for discrete attachment and
    /// draw-order tracks.
    pub discrete_policy: DiscreteTrackPolicy,
}

/// Attachment, draw-order and slot range mask activation tracks are selected
/// independently per slot. Only enabled layers with `weight > 0` that actually
/// contain a key at or before their normalized layer time, allowed by both the
/// clip mask and the layer mask, participate. If no layer supplies a track for
/// a slot, the slot default is kept. A mask track follows the same rule, so its
/// activation and outline come from one layer's clip time instead of blending
/// between clips.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DiscreteTrackPolicy {
    /// The highest-order (last) participating layer wins.
    #[default]
    TopmostActiveLayer,
    /// The lowest-order (first) participating layer wins.
    BottommostActiveLayer,
}

/// Serializable two-clip crossfade request.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CrossfadeRequest {
    /// Clip at `blend == 0`.
    pub from_clip: ClipId,
    /// Independent sample time for `from_clip`.
    pub from_time_s: f64,
    /// Clip at `blend == 1`.
    pub to_clip: ClipId,
    /// Independent sample time for `to_clip`.
    pub to_time_s: f64,
    /// Crossfade weight in the inclusive range `0..=1`; `0` is `from`, `1` is
    /// `to`, and `0.5` is the exact midpoint.
    pub blend: f64,
    /// Optional existing mask applied to both crossfade layers.
    #[serde(default)]
    pub mask: Option<MaskId>,
    /// Optional named pose applied before both clips.
    pub pose: Option<PoseId>,
    /// Active skin used to resolve slot attachments.
    pub skin: SkinId,
    /// Explicit discrete track selection policy for the two layers.
    pub discrete_policy: DiscreteTrackPolicy,
}

/// Explicit mixing failure. Invalid weights, IDs and times are rejected before
/// any pose is produced.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum MixError {
    UnknownSkin { skin: SkinId },
    UnknownPose { pose: PoseId },
    UnknownClip { layer: usize, clip: ClipId },
    UnknownMask { layer: usize, mask: MaskId },
    NonFiniteTime { layer: usize },
    InvalidWeight { layer: usize },
    InvalidBlend,
    Sampling { error: SampleError },
}

impl fmt::Display for MixError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnknownSkin { skin } => write!(f, "unknown skin {skin:?}"),
            Self::UnknownPose { pose } => write!(f, "unknown pose {pose:?}"),
            Self::UnknownClip { layer, clip } => {
                write!(f, "mix layer {layer} references unknown clip {clip:?}")
            }
            Self::UnknownMask { layer, mask } => {
                write!(f, "mix layer {layer} references unknown mask {mask:?}")
            }
            Self::NonFiniteTime { layer } => {
                write!(f, "mix layer {layer} time must be finite")
            }
            Self::InvalidWeight { layer } => {
                write!(f, "mix layer {layer} weight must be finite and in 0..=1")
            }
            Self::InvalidBlend => write!(f, "crossfade blend must be finite and in 0..=1"),
            Self::Sampling { error } => write!(f, "post-mix sampling failed: {error}"),
        }
    }
}

impl std::error::Error for MixError {}

struct ValidatedLayer<'a> {
    request: &'a MixLayer,
    clip: &'a Clip,
    clip_mask: Option<&'a Mask>,
    layer_mask: Option<&'a Mask>,
    time_s: f64,
}

/// Evaluate a layered mix request into a deterministic [`Sample`].
///
/// All layer locals are combined before constraints run once in document
/// order, followed by forward kinematics, slot resolution and drawable sorting.
/// The input document is never mutated. For the composite result, `Sample`'s
/// `clip` is `None` and `time_s` is `0.0` (per-layer clips and times are in the
/// request); `pose` and `skin` are copied from the request. Mesh deformation is
/// not part of `Sample`; use [`mix_with_mesh_deform`] when the geometry is
/// needed from the same evaluation.
pub fn mix(document: &AnimDocument, request: &MixRequest) -> Result<Sample, MixError> {
    mix_with_mesh_deform(document, request).map(|(sample, _)| sample)
}

/// Evaluate a layered mix request plus its blended mesh deformation.
///
/// The [`Sample`] is identical to [`mix`]. The returned offsets are keyed by
/// resolved slot, already folded in layer order with the same weights, masks,
/// normalized times and discrete attachment selection as the pose channels, so
/// [`skin_mesh_slot_with_deform`] can skin them without sampling a clip again.
pub fn mix_with_mesh_deform(
    document: &AnimDocument,
    request: &MixRequest,
) -> Result<(Sample, Vec<MeshDeformOverride>), MixError> {
    let skin = document
        .skins
        .iter()
        .find(|skin| skin.id == request.skin)
        .ok_or_else(|| MixError::UnknownSkin {
            skin: request.skin.clone(),
        })?;
    let pose = match &request.pose {
        Some(id) => Some(
            document
                .poses
                .iter()
                .find(|pose| &pose.id == id)
                .ok_or_else(|| MixError::UnknownPose { pose: id.clone() })?,
        ),
        None => None,
    };

    let mut validated = Vec::with_capacity(request.layers.len());
    for (index, layer_spec) in request.layers.iter().enumerate() {
        if !layer_spec.time_s.is_finite() {
            return Err(MixError::NonFiniteTime { layer: index });
        }
        if !layer_spec.weight.is_finite() || !(0.0..=1.0).contains(&layer_spec.weight) {
            return Err(MixError::InvalidWeight { layer: index });
        }
        let clip = document
            .clips
            .iter()
            .find(|clip| clip.id == layer_spec.clip)
            .ok_or_else(|| MixError::UnknownClip {
                layer: index,
                clip: layer_spec.clip.clone(),
            })?;
        let layer_mask = match &layer_spec.mask {
            Some(id) => Some(
                document
                    .masks
                    .iter()
                    .find(|mask| &mask.id == id)
                    .ok_or_else(|| MixError::UnknownMask {
                        layer: index,
                        mask: id.clone(),
                    })?,
            ),
            None => None,
        };
        let clip_mask = clip
            .mask
            .as_ref()
            .and_then(|id| document.masks.iter().find(|mask| &mask.id == id));
        let time_s = source_time(Some(clip), layer_spec.time_s);
        validated.push(ValidatedLayer {
            request: layer_spec,
            clip,
            clip_mask,
            layer_mask,
            time_s,
        });
    }

    let base_locals = base_pose_locals(document, pose);
    let mut locals = base_locals.clone();

    for layer in &validated {
        if !layer.request.is_active() {
            continue;
        }
        let mut layer_locals = base_locals.clone();
        let mut touched = vec![ChannelTouch::default(); document.skeleton.nodes.len()];
        apply_transform_tracks_masked(
            layer.clip,
            layer.clip_mask,
            layer.layer_mask,
            document,
            layer.time_s,
            &mut layer_locals,
            Some(&mut touched),
        );
        for (index, touch) in touched.iter().enumerate() {
            let base = base_locals[index];
            let sampled = layer_locals[index];
            let current = locals[index];
            match layer.request.mode {
                MixLayerMode::Override => {
                    if touch.translation {
                        locals[index].translation = mix_vec2(
                            current.translation,
                            sampled.translation,
                            layer.request.weight,
                        );
                    }
                    if touch.rotation {
                        locals[index].rotation_rad = mix_scalar(
                            current.rotation_rad,
                            sampled.rotation_rad,
                            layer.request.weight,
                        );
                    }
                    if touch.scale {
                        locals[index].scale =
                            mix_vec2(current.scale, sampled.scale, layer.request.weight);
                    }
                    if touch.shear {
                        locals[index].shear =
                            mix_vec2(current.shear, sampled.shear, layer.request.weight);
                    }
                }
                MixLayerMode::Additive => {
                    if touch.translation {
                        locals[index].translation = add_delta_vec2(
                            current.translation,
                            sampled.translation,
                            base.translation,
                            layer.request.weight,
                        );
                    }
                    if touch.rotation {
                        locals[index].rotation_rad = add_delta_scalar(
                            current.rotation_rad,
                            sampled.rotation_rad,
                            base.rotation_rad,
                            layer.request.weight,
                        );
                    }
                    if touch.scale {
                        locals[index].scale = add_delta_vec2(
                            current.scale,
                            sampled.scale,
                            base.scale,
                            layer.request.weight,
                        );
                    }
                    if touch.shear {
                        locals[index].shear = add_delta_vec2(
                            current.shear,
                            sampled.shear,
                            base.shear,
                            layer.request.weight,
                        );
                    }
                }
            }
        }
    }

    let discrete = mixed_discrete_tracks(request, &validated, document);
    // Exactly one constraint pass over the combined locals. The composite
    // influence of every entry is resolved up front from the layers' keyed
    // curves at their own normalized times, so the pass never samples a clip
    // again and a keyed zero (a baked clip) suppresses the entry entirely.
    let resolved = resolve_influences(document, &validated);
    let temporal = temporal_layer(&validated);
    let unconstrained = spring_drive_enabled(document).then(|| locals.clone());
    let influence = InfluenceContext {
        clip: temporal.map(|layer| layer.clip),
        time_s: temporal.map_or(0.0, |layer| layer.time_s),
        base: unconstrained.as_deref(),
        resolved: Some(&resolved),
    };
    apply_constraints(document, &mut locals, Some(influence))
        .map_err(|error| MixError::Sampling { error })?;
    let nodes = forward_kinematics(document, &locals);
    let (slots, drawables, slot_clips) = resolve_slots(document, skin, &nodes, &discrete);
    let mesh_deform = mixed_mesh_deform(document, &validated, &slots);
    Ok((
        Sample {
            time_s: 0.0,
            clip: None,
            pose: request.pose.clone(),
            skin: request.skin.clone(),
            nodes,
            slots,
            drawables,
            slot_clips,
        },
        mesh_deform,
    ))
}

/// Deterministic two-clip crossfade helper.
///
/// Expands to two additive layers relative to the base pose with weights
/// `1 - blend` and `blend`, so every keyed, mask-allowed channel is
/// `base + (1 - blend) * (from - base) + blend * (to - base)`, preserving
/// unkeyed components and raw unwrapped radians. Endpoints exactly select one
/// clip on keyed channels and resolve only that clip's keyed influence curves;
/// `blend == 0.5` is the exact midpoint. The result is then constrained once
/// and resolved through the shared sampling path.
pub fn crossfade(document: &AnimDocument, request: &CrossfadeRequest) -> Result<Sample, MixError> {
    crossfade_with_mesh_deform(document, request).map(|(sample, _)| sample)
}

/// Deterministic two-clip crossfade including blended mesh deformation.
///
/// The [`Sample`] is identical to [`crossfade`]; the offsets follow the same
/// `1 - blend` / `blend` weights as the pose channels. Endpoints therefore
/// exactly select one clip's deformation, and a missing track in one clip only
/// fades the other's offsets instead of dropping them.
pub fn crossfade_with_mesh_deform(
    document: &AnimDocument,
    request: &CrossfadeRequest,
) -> Result<(Sample, Vec<MeshDeformOverride>), MixError> {
    if !request.blend.is_finite() || !(0.0..=1.0).contains(&request.blend) {
        return Err(MixError::InvalidBlend);
    }
    let mix_request = MixRequest {
        pose: request.pose.clone(),
        skin: request.skin.clone(),
        layers: vec![
            MixLayer {
                clip: request.from_clip.clone(),
                time_s: request.from_time_s,
                weight: 1.0 - request.blend,
                mode: MixLayerMode::Additive,
                enabled: true,
                mask: request.mask.clone(),
            },
            MixLayer {
                clip: request.to_clip.clone(),
                time_s: request.to_time_s,
                weight: request.blend,
                mode: MixLayerMode::Additive,
                enabled: true,
                mask: request.mask.clone(),
            },
        ],
        discrete_policy: request.discrete_policy,
    };
    mix_with_mesh_deform(document, &mix_request)
}

fn base_pose_locals(
    document: &AnimDocument,
    pose: Option<&avengine_animator_schema::Pose>,
) -> Vec<Transform2d> {
    let mut locals: Vec<Transform2d> = document
        .skeleton
        .nodes
        .iter()
        .map(|node| node.local)
        .collect();
    if let Some(pose) = pose {
        let node_index: HashMap<&str, usize> = document
            .skeleton
            .nodes
            .iter()
            .enumerate()
            .map(|(i, node)| (node.id.as_str(), i))
            .collect();
        for entry in &pose.nodes {
            if let Some(&index) = node_index.get(entry.node.as_str()) {
                locals[index] = entry.transform;
            }
        }
    }
    locals
}

/// The attachment one layer selects for `slot` at its own normalized time, if
/// that layer keys an allowed attachment track. The outer `None` means the
/// layer inherits the lower layers' selection, so it does not veto the resolved
/// attachment; an inner `None` is a keyed hide and always differs.
fn layer_attachment_selection<'a>(
    layer: &ValidatedLayer<'a>,
    slot_id: &SlotId,
) -> Option<Option<&'a AttachmentId>> {
    layer
        .clip
        .attachment_tracks
        .iter()
        .filter(|track| &track.slot == slot_id)
        .filter(|track| {
            mask_allows_slot(layer.clip_mask, &track.slot)
                && mask_allows_slot(layer.layer_mask, &track.slot)
        })
        .filter_map(|track| {
            last_key_at_or_before(&track.keys, layer.time_s, |key| key.time_s)
                .map(|key| key.attachment.as_ref())
        })
        .last()
}

/// Fold every contributing layer's sparse deformation into dense per-slot
/// attachment-local offsets.
///
/// Only active layers whose clip masks, layer masks and attachment selection
/// admit the slot's resolved attachment participate; a layer without a track
/// for that attachment contributes nothing, exactly like an unkeyed transform
/// channel. `Override` interpolates from the running offsets, `Additive` adds
/// the layer's delta from the zero rest offsets, and offsets stay in the same
/// attachment-local frame the single-clip path uses.
fn mixed_mesh_deform(
    document: &AnimDocument,
    layers: &[ValidatedLayer<'_>],
    slots: &[SlotSample],
) -> Vec<MeshDeformOverride> {
    let mut output = Vec::new();
    for slot in slots {
        let Some(attachment) = slot.attachment_id.as_ref() else {
            continue;
        };
        // Tracks are keyed by the canonical source mesh, so a linked mesh folds
        // exactly the offsets of the geometry it draws and keeps that vertex
        // order across skins.
        let Some((source, vertices)) = canonical_mesh_geometry(document, slot) else {
            continue;
        };
        let vertex_count = vertices.len();
        let mut current = vec![Vec2::ZERO; vertex_count];
        let mut contributed = false;
        for layer in layers {
            if !layer.request.is_active() {
                continue;
            }
            if !mask_allows_slot(layer.clip_mask, &slot.id)
                || !mask_allows_slot(layer.layer_mask, &slot.id)
            {
                continue;
            }
            if let Some(selected) = layer_attachment_selection(layer, &slot.id) {
                if selected != Some(attachment) {
                    continue;
                }
            }
            let Some(offsets) = clip_mesh_deform_offsets_at_source_time(
                layer.clip,
                source,
                vertex_count,
                layer.time_s,
            ) else {
                continue;
            };
            for (current, offset) in current.iter_mut().zip(offsets) {
                *current = match layer.request.mode {
                    MixLayerMode::Override => mix_vec2(*current, offset, layer.request.weight),
                    MixLayerMode::Additive => {
                        add_delta_vec2(*current, offset, Vec2::ZERO, layer.request.weight)
                    }
                };
            }
            contributed = true;
        }
        if contributed {
            output.push(MeshDeformOverride {
                slot: slot.id.clone(),
                offsets: current,
            });
        }
    }
    output
}

fn mixed_discrete_tracks(
    request: &MixRequest,
    layers: &[ValidatedLayer<'_>],
    document: &AnimDocument,
) -> DiscreteTracks {
    let mut tracks = DiscreteTracks::default();
    let topmost = request.discrete_policy == DiscreteTrackPolicy::TopmostActiveLayer;
    for layer in layers {
        if !layer.request.is_active() {
            continue;
        }
        for track in &layer.clip.attachment_tracks {
            if !mask_allows_slot(layer.clip_mask, &track.slot)
                || !mask_allows_slot(layer.layer_mask, &track.slot)
            {
                continue;
            }
            let Some(key) = last_key_at_or_before(&track.keys, layer.time_s, |key| key.time_s)
            else {
                continue;
            };
            if topmost || !tracks.attachments.contains_key(&track.slot) {
                tracks
                    .attachments
                    .insert(track.slot.clone(), key.attachment.clone());
            }
        }
        for track in &layer.clip.draw_order_tracks {
            if !mask_allows_slot(layer.clip_mask, &track.slot)
                || !mask_allows_slot(layer.layer_mask, &track.slot)
            {
                continue;
            }
            let Some(key) = last_key_at_or_before(&track.keys, layer.time_s, |key| key.time_s)
            else {
                continue;
            };
            if topmost || !tracks.draw_orders.contains_key(&track.slot) {
                tracks
                    .draw_orders
                    .insert(track.slot.clone(), key.draw_order);
            }
            for track in &layer.clip.color_tracks {
                if track.keys.is_empty()
                    || !mask_allows_slot(layer.clip_mask, &track.slot)
                    || !mask_allows_slot(layer.layer_mask, &track.slot)
                {
                    continue;
                }
                // A keyed color is relative to the matching static tint end, so an
                // additive layer contributes only its difference from that base
                // and an override layer fades toward the sampled color.
                let slot = document.slots.iter().find(|slot| slot.id == track.slot);
                let (base, colors) = match track.layer {
                    SlotTintLayer::Light => (
                        slot.map_or(SlotColor::WHITE, |slot| slot.tint),
                        &mut tracks.colors,
                    ),
                    SlotTintLayer::Dark => (
                        slot.and_then(|slot| slot.dark_tint)
                            .unwrap_or(SlotColor::WHITE),
                        &mut tracks.dark_colors,
                    ),
                };
                let sampled = sample_slot_color_channel(&track.keys, layer.time_s);
                let current = colors.get(&track.slot).copied().unwrap_or(base);
                let next = match layer.request.mode {
                    MixLayerMode::Override => current.lerp(sampled, layer.request.weight),
                    MixLayerMode::Additive => {
                        current.add_delta_from(sampled, base, layer.request.weight)
                    }
                };
                colors.insert(track.slot.clone(), next);
            }
        }
        for mask in &document.slot_range_masks {
            for layer in layers {
                if !layer.request.is_active() {
                    continue;
                }
                let Some(track) = mask
                    .clip_tracks
                    .iter()
                    .find(|track| track.clip == layer.clip.id)
                else {
                    continue;
                };
                if topmost || !tracks.masks.contains_key(&mask.id) {
                    let resolved = sample_mask_track(mask, &track.keys, layer.time_s);
                    tracks.masks.insert(mask.id.clone(), resolved);
                }
            }
        }
    }
    // No active layer drives a clip, so a mask that only clip tracks activate
    // stays out of the mixed pose. A mask without clip tracks is static and
    // still applies, exactly as it does for an active layer that does not key it.
    if !layers.iter().any(|layer| layer.request.is_active()) {
        for mask in &document.slot_range_masks {
            if !mask.clip_tracks.is_empty() {
                tracks.masks.insert(
                    mask.id.clone(),
                    ResolvedMask {
                        active: false,
                        polygon: mask.polygon.clone(),
                    },
                );
            }
        }
    }
    tracks
}

/// Resolve every constraint's composite influence, index-aligned with
/// `document.constraints`.
///
/// The constant `blend` is the base value (so a document without influence
/// keys keeps it exactly), each active layer that keys a curve for the entry
/// folds its sampled value in by layer order and mode, and the final value is
/// clamped to `0..=1`. Disabled entries are `0.0` regardless of their keys, and
/// an unkeyed, disabled or weight-zero layer contributes nothing.
fn resolve_influences(document: &AnimDocument, layers: &[ValidatedLayer<'_>]) -> Vec<f64> {
    let mut resolved = Vec::with_capacity(document.constraints.len());
    for constraint in &document.constraints {
        if !constraint.enabled {
            resolved.push(0.0);
            continue;
        }
        let base = clamp_influence(constraint.blend);
        let mut current = base;
        for layer in layers {
            if !layer.request.is_active() {
                continue;
            }
            let Some(value) = layer_influence(layer.clip, &constraint.id, layer.time_s) else {
                continue;
            };
            current = match layer.request.mode {
                MixLayerMode::Override => mix_scalar(current, value, layer.request.weight),
                MixLayerMode::Additive => {
                    add_delta_scalar(current, value, base, layer.request.weight)
                }
            };
        }
        resolved.push(clamp_influence(current));
    }
    resolved
}

/// The highest-order active layer, which drives clip-local temporal modifiers
/// and the `spring_bone` replay. Later layers act after earlier ones, so the
/// topmost active layer is the one whose clip time a composite pose can
/// meaningfully report; a full-weight single layer is therefore the ordinary
/// sample of that clip.
fn temporal_layer<'a, 'b>(layers: &'b [ValidatedLayer<'a>]) -> Option<&'b ValidatedLayer<'a>> {
    layers.iter().rev().find(|layer| layer.request.is_active())
}

/// One layer's keyed influence for `constraint`, sampled at the layer's
/// normalized time. `None` when the layer's clip keys no curve for the entry,
/// so an unkeyed layer leaves the running value untouched.
fn layer_influence(clip: &Clip, constraint: &ConstraintId, time_s: f64) -> Option<f64> {
    let track = clip
        .influence_tracks
        .iter()
        .find(|track| &track.constraint == constraint)?;
    if track.keys.is_empty() {
        return None;
    }
    Some(clamp_influence(sample_scalar_channel(&track.keys, time_s)))
}

fn clamp_influence(value: f64) -> f64 {
    if value.is_finite() {
        value.clamp(0.0, 1.0)
    } else {
        0.0
    }
}

fn mix_scalar(current: f64, sampled: f64, weight: f64) -> f64 {
    current + (sampled - current) * weight
}

fn mix_vec2(current: Vec2, sampled: Vec2, weight: f64) -> Vec2 {
    Vec2::new(
        mix_scalar(current.x, sampled.x, weight),
        mix_scalar(current.y, sampled.y, weight),
    )
}

fn add_delta_scalar(current: f64, sampled: f64, base: f64, weight: f64) -> f64 {
    current + (sampled - base) * weight
}

fn add_delta_vec2(current: Vec2, sampled: Vec2, base: Vec2, weight: f64) -> Vec2 {
    Vec2::new(
        add_delta_scalar(current.x, sampled.x, base.x, weight),
        add_delta_scalar(current.y, sampled.y, base.y, weight),
    )
}
