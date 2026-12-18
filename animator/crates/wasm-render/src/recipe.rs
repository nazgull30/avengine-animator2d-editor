//! One reference recipe shared by the browser host and its native test.
//!
//! The recipe is the browser twin of the native render host receipt: the same
//! example project, the same two clips at the same times, the same presentation
//! scale and origins and the same clear colour on a `320x160` target. Keeping it
//! in one place lets a native `cargo test` assert the draw-list counts the
//! browser harness reports from its own pixels.
//!
//! Nothing here touches a device: it builds the shared Rust [`Frame`] and reads
//! the shared draw list, so no mesh or vertex data crosses to JavaScript.

use avengine_animator_render::{DrawList, Frame, Geometry, Presentation};
use avengine_animator_runtime::{
    AngleModifierPreset, CrossfadeRequest, DiscreteTrackPolicy, MixLayer, MixLayerMode, MixRequest,
    SampleRequest, sample_angle_modifier,
};
use avengine_animator_schema::{AnimDocument, ClipId, MaskId, PoseId, SkinId};
use serde::Deserialize;

/// One mixed layer, with its time as an offset from the playhead.
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct LayerPlan {
    /// Clip sampled by this layer.
    pub clip: ClipId,
    /// Seconds added to the playhead for this layer.
    #[serde(default)]
    pub offset_s: f64,
    /// Contribution weight in the inclusive range `0..=1`.
    #[serde(default = "unit_weight")]
    pub weight: f64,
    /// Override or additive contribution relative to the base pose.
    pub mode: MixLayerMode,
    /// Optional existing mask, or `None` for no layer mask.
    #[serde(default)]
    pub mask: Option<MaskId>,
    /// Whether this layer participates; a hidden layer keeps its weight.
    #[serde(default = "layer_enabled")]
    pub enabled: bool,
}

/// A crossfade partner, with its time as an offset from the playhead.
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct CrossfadePlan {
    /// Clip at `blend == 1`.
    pub clip: ClipId,
    /// Seconds added to the playhead for the incoming clip.
    #[serde(default)]
    pub offset_s: f64,
    /// Crossfade weight in the inclusive range `0..=1`.
    #[serde(default = "unit_weight")]
    pub weight: f64,
    /// Optional existing mask applied to both sides.
    #[serde(default)]
    pub mask: Option<MaskId>,
}

/// One additive angle-modifier pose applied to the primary clip.
///
/// The preset is the editor's own preview-only contract, the same JSON
/// `sample_angle_json` takes, so a capture renders exactly the pose the editor
/// preview shows. The plan carries no time: the fade envelope is resolved at
/// the playhead of every sampled frame.
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct AnglePlan {
    /// Additive preset: clip, per-joint weights and signed degree limits.
    pub preset: AngleModifierPreset,
    /// Caller angle in degrees; `0` samples the clip unchanged.
    #[serde(default)]
    pub angle_deg: f64,
}

/// One browser evaluation request: active skin, pose, clip and optional mix.
///
/// The plan carries no time: every layer time is relative to the playhead, so
/// a moving playhead only changes the primitive argument of
/// [`frame_at`]. JavaScript sends this once per skin, pose, clip or mix edit,
/// never per rendered frame.
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Evaluation {
    /// Active skin used to resolve every attachment.
    pub skin: SkinId,
    /// Named pose applied before the clip, or `None`.
    #[serde(default)]
    pub pose: Option<PoseId>,
    /// Primary clip, or `None` for the setup pose.
    #[serde(default)]
    pub clip: Option<ClipId>,
    /// Ordered layer stack on top of the primary clip.
    #[serde(default)]
    pub layers: Vec<LayerPlan>,
    /// Two-clip crossfade, or `None` for a layer stack.
    #[serde(default)]
    pub crossfade: Option<CrossfadePlan>,
    /// Additive angle-modifier pose sampled on the primary clip, or `None`.
    ///
    /// Exclusive with `layers` and `crossfade`: the editor preview shows either
    /// a mix, a crossfade or an angle pose, so a plan asking for both is
    /// rejected instead of silently picking one.
    #[serde(default)]
    pub angle: Option<AnglePlan>,
}

fn unit_weight() -> f64 {
    1.0
}

fn layer_enabled() -> bool {
    true
}

impl Evaluation {
    /// Reject a plan whose ids are absent from this document before a frame
    /// is built, so a stale skin, clip, pose or mask reports once per edit.
    ///
    /// # Errors
    ///
    /// Returns a message naming the first unresolved reference.
    pub fn validate(&self, document: &AnimDocument) -> Result<(), String> {
        if !document.skins.iter().any(|skin| skin.id == self.skin) {
            return Err(format!("unknown skin {}", self.skin));
        }
        if let Some(pose) = &self.pose
            && !document.poses.iter().any(|candidate| &candidate.id == pose)
        {
            return Err(format!("unknown pose {pose}"));
        }
        if let Some(clip) = &self.clip
            && !document.clips.iter().any(|candidate| &candidate.id == clip)
        {
            return Err(format!("unknown clip {clip}"));
        }
        let check_clip = |clip: &ClipId| {
            if document.clips.iter().any(|candidate| &candidate.id == clip) {
                Ok(())
            } else {
                Err(format!("unknown clip {clip}"))
            }
        };
        let check_mask = |mask: &MaskId| {
            if document.masks.iter().any(|candidate| &candidate.id == mask) {
                Ok(())
            } else {
                Err(format!("unknown mask {mask}"))
            }
        };
        for layer in &self.layers {
            check_clip(&layer.clip)?;
            if let Some(mask) = &layer.mask {
                check_mask(mask)?;
            }
        }
        if let Some(crossfade) = &self.crossfade {
            check_clip(&crossfade.clip)?;
            if let Some(mask) = &crossfade.mask {
                check_mask(mask)?;
            }
        }
        if let Some(angle) = &self.angle {
            if !self.layers.is_empty() || self.crossfade.is_some() {
                return Err("an angle pose cannot be combined with a mix".to_owned());
            }
            if !angle.angle_deg.is_finite() {
                return Err("angle_deg must be finite".to_owned());
            }
            angle
                .preset
                .validate(document)
                .map_err(|error| error.to_string())?;
            if self.clip.as_ref() != Some(&angle.preset.clip) {
                return Err(format!(
                    "the angle preset targets clip {}",
                    angle.preset.clip
                ));
            }
        }
        Ok(())
    }
}

/// Sample one evaluation at a playhead time through the shared renderer.
///
/// The primary clip, every layer and the crossfade partner are built from the
/// same [`Evaluation`], so skin switching, setup pose, mixing and path or
/// colour tracks all use the runtime sampler the native host uses. A loop
/// wraps inside the sampler, so the returned frame time is the normalized time
/// for the same single playhead.
///
/// # Errors
///
/// Returns the renderer's own build, mix or sampling message.
pub fn frame_at(
    document: &AnimDocument,
    evaluation: &Evaluation,
    time_s: f64,
    presentation: Presentation,
) -> Result<Frame, String> {
    if let Some(crossfade) = &evaluation.crossfade {
        let from_clip = evaluation
            .clip
            .clone()
            .ok_or_else(|| "a crossfade needs a primary clip".to_owned())?;
        let request = CrossfadeRequest {
            from_clip,
            from_time_s: time_s,
            to_clip: crossfade.clip.clone(),
            to_time_s: time_s + crossfade.offset_s,
            blend: crossfade.weight,
            mask: crossfade.mask.clone(),
            pose: evaluation.pose.clone(),
            skin: evaluation.skin.clone(),
            discrete_policy: DiscreteTrackPolicy::default(),
        };
        return Frame::from_crossfade(document, &request, presentation)
            .map_err(|error| error.to_string());
    }
    if !evaluation.layers.is_empty() {
        let primary = evaluation
            .clip
            .clone()
            .ok_or_else(|| "a layer stack needs a primary clip".to_owned())?;
        let mut layers = vec![MixLayer {
            clip: primary,
            time_s,
            weight: 1.0,
            mode: MixLayerMode::Override,
            enabled: true,
            mask: None,
        }];
        layers.extend(
            evaluation
                .layers
                .iter()
                .filter(|layer| layer.enabled)
                .map(|layer| MixLayer {
                    clip: layer.clip.clone(),
                    time_s: time_s + layer.offset_s,
                    weight: layer.weight,
                    mode: layer.mode,
                    enabled: true,
                    mask: layer.mask.clone(),
                }),
        );
        let request = MixRequest {
            pose: evaluation.pose.clone(),
            skin: evaluation.skin.clone(),
            layers,
            discrete_policy: DiscreteTrackPolicy::default(),
        };
        return Frame::from_mix(document, &request, presentation)
            .map_err(|error| error.to_string());
    }
    if let Some(angle) = &evaluation.angle {
        let request = SampleRequest {
            clip: evaluation.clip.clone(),
            pose: evaluation.pose.clone(),
            skin: evaluation.skin.clone(),
            time_s,
        };
        // The runtime applies the offsets before the constraint pass, exactly
        // like the editor's own angle preview, so both render one pose.
        let sampled = sample_angle_modifier(document, &request, &angle.preset, angle.angle_deg)
            .map_err(|error| error.to_string())?;
        return Frame::from_sampled(document, &sampled, presentation)
            .map_err(|error| error.to_string());
    }
    let request = SampleRequest {
        clip: evaluation.clip.clone(),
        pose: evaluation.pose.clone(),
        skin: evaluation.skin.clone(),
        time_s,
    };
    Frame::from_document(document, &request, presentation).map_err(|error| error.to_string())
}

/// Colour-target width in pixels: two disjoint 160-pixel instance halves.
pub const TARGET_WIDTH: u32 = 320;

/// Colour-target height in pixels.
pub const TARGET_HEIGHT: u32 = 160;

/// Clear colour the host loads its caller-owned pass with, as RGBA8 bytes.
pub const CLEAR_RGBA8: [u8; 4] = [10, 13, 18, 255];

/// Clear colour the host loads its pass with, in `wgpu::Color` component order.
pub const CLEAR: [f64; 4] = [10.0 / 255.0, 13.0 / 255.0, 18.0 / 255.0, 1.0];

/// Presentation scale for one instance inside its 160-pixel half.
pub const INSTANCE_SCALE: f64 = 0.4;

/// One real clip of the example project sampled by a host instance.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Instance<'a> {
    /// Clip id in the project document.
    pub clip: &'a str,
    /// Sample time in seconds, inside the clip's duration.
    pub time_s: f64,
    /// Presentation origin in target pixels.
    pub origin_px: [f64; 2],
}

/// The two host instances: the same project, two real clips, one target.
pub const INSTANCES: [Instance<'static>; 2] = [
    Instance {
        clip: "breeze",
        time_s: 0.5,
        origin_px: [80.0, 100.0],
    },
    Instance {
        clip: "gust",
        time_s: 0.5,
        origin_px: [240.0, 100.0],
    },
];

/// Draw-list totals the browser reports without any JSON step.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct GeometryCounts {
    /// Draw-list items in back-to-front order.
    pub items: u32,
    /// Items with a quad geometry.
    pub quads: u32,
    /// Items with a triangle mesh geometry.
    pub meshes: u32,
    /// Triangle vertices across every mesh item.
    pub mesh_vertices: u32,
    /// Triangle indices across every mesh item.
    pub mesh_indices: u32,
}

/// The presentation one recipe instance uses on this frame height and scale.
#[must_use]
pub fn presentation_with_scale(
    document: &AnimDocument,
    instance: Instance<'_>,
    scale: f64,
) -> Presentation {
    Presentation::new(
        document.units.pixels_per_unit,
        scale,
        instance.origin_px,
        f64::from(TARGET_HEIGHT),
    )
}

/// The presentation one recipe instance uses at [`INSTANCE_SCALE`].
#[must_use]
pub fn presentation(document: &AnimDocument, instance: Instance<'_>) -> Presentation {
    presentation_with_scale(document, instance, INSTANCE_SCALE)
}

/// Sample one recipe instance through the shared renderer frame builder.
///
/// # Errors
///
/// Returns a message for a document without a skin, and otherwise the
/// renderer's own build error for a failed sample or an unresolved mesh binding.
pub fn frame(document: &AnimDocument, instance: Instance<'_>) -> Result<Frame, String> {
    frame_with_presentation(document, instance, INSTANCE_SCALE)
}

/// Sample one recipe instance at an explicit presentation scale.
///
/// # Errors
///
/// Returns a message for a document without a skin, and otherwise the
/// renderer's own build error.
pub fn frame_with_presentation(
    document: &AnimDocument,
    instance: Instance<'_>,
    scale: f64,
) -> Result<Frame, String> {
    let skin = document
        .skins
        .first()
        .ok_or_else(|| "the project has no skin".to_owned())?;
    let request = SampleRequest::clip(instance.clip, skin.id.clone(), instance.time_s);
    Frame::from_document(
        document,
        &request,
        presentation_with_scale(document, instance, scale),
    )
    .map_err(|error| error.to_string())
}

/// Count the geometry a draw list carries, without building or uploading GPU data.
#[must_use]
pub fn geometry_counts(list: &DrawList) -> GeometryCounts {
    let mut counts = GeometryCounts {
        items: list.items.len() as u32,
        ..GeometryCounts::default()
    };
    for item in &list.items {
        match &item.geometry {
            Geometry::Quad { .. } => counts.quads += 1,
            Geometry::Mesh {
                positions_px,
                uvs: _,
                indices,
            } => {
                counts.meshes += 1;
                counts.mesh_vertices += positions_px.len() as u32;
                counts.mesh_indices += indices.len() as u32;
            }
        }
    }
    counts
}
