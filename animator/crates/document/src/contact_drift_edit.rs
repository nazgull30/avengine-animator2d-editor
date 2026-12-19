//! Persistent clip binding for the runtime contact-drift correction.
//!
//! The runtime overlay in `runtime::contact_drift` measures and samples a
//! held contact point, but it never writes clip keys. This module turns that
//! correction into ordinary local translation keys on the contact point's node
//! so the hold survives later sampling, exports and undo/redo. Keys outside the
//! selected closed interval stay untouched; inside it the node translation is
//! sampled at existing transform key times and a bounded 120 Hz grid, and a
//! bridge key just after the interval preserves the authored motion to the
//! right for linear clips.

use avengine_animator_runtime::{
    ContactDriftError, ContactDriftRequest, SampleRequest, correct_contact_drift,
    sample as sample_runtime,
};
use avengine_animator_schema::{
    AnimDocument, ClipId, ContactPointId, Interpolation, NodeId, PoseId, SkinId, Vec2, Vec2Key,
};

/// Sampling density used to bake the corrected local translation inside the
/// selected interval.
const CONTACT_DRIFT_SAMPLE_HZ: f64 = 120.0;

/// Maximum number of sample intervals one persistent correction may write.
const MAX_CONTACT_DRIFT_SAMPLES: usize = 12_000;

/// Rejected contact-drift clip correction. The store maps `Unknown*` onto
/// `unknown_id` and the remaining variants onto `invalid_argument`.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum ContactDriftEditError {
    UnknownClip(ClipId),
    UnknownSkin(SkinId),
    UnknownPose(PoseId),
    UnknownPoint(ContactPointId),
    UnknownNode(NodeId),
    UnknownTarget(NodeId),
    InvalidArgument(String),
}

impl std::fmt::Display for ContactDriftEditError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::UnknownClip(clip) => write!(f, "unknown clip {clip:?}"),
            Self::UnknownSkin(skin) => write!(f, "unknown skin {skin:?}"),
            Self::UnknownPose(pose) => write!(f, "unknown pose {pose:?}"),
            Self::UnknownPoint(point) => write!(f, "unknown contact point {point:?}"),
            Self::UnknownNode(node) => write!(f, "unknown node {node:?}"),
            Self::UnknownTarget(node) => write!(f, "unknown contact target {node:?}"),
            Self::InvalidArgument(message) => f.write_str(message),
        }
    }
}

/// Result of one persistent contact-drift clip correction.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct ContactDriftBakeSummary {
    pub point: Option<ContactPointId>,
    pub node: NodeId,
    pub before_drift_units: f64,
    pub after_drift_units: f64,
    pub keys_written: usize,
}

/// Hold one named contact point, or an explicit node origin, over an interval
/// by writing persistent translation keys into the clip.
#[allow(clippy::too_many_arguments)]
pub(crate) fn correct_contact_drift_clip(
    document: &mut AnimDocument,
    clip: ClipId,
    pose: Option<PoseId>,
    skin: SkinId,
    point: Option<ContactPointId>,
    node: Option<NodeId>,
    start_s: f64,
    end_s: f64,
    target: Option<NodeId>,
) -> Result<ContactDriftBakeSummary, ContactDriftEditError> {
    let (node_id, local, point_id) = match (point, node) {
        (Some(point_id), None) => {
            let point = document
                .contact_points
                .iter()
                .find(|entry| entry.id == point_id)
                .ok_or_else(|| ContactDriftEditError::UnknownPoint(point_id.clone()))?;
            (point.node.clone(), point.local, Some(point_id))
        }
        (None, Some(node_id)) => {
            if !document
                .skeleton
                .nodes
                .iter()
                .any(|entry| entry.id == node_id)
            {
                return Err(ContactDriftEditError::UnknownNode(node_id));
            }
            (node_id, Vec2::new(0.0, 0.0), None)
        }
        (Some(_), Some(_)) => {
            return Err(ContactDriftEditError::InvalidArgument(
                "correct_contact_drift accepts either point or node, not both".to_owned(),
            ));
        }
        (None, None) => {
            return Err(ContactDriftEditError::InvalidArgument(
                "correct_contact_drift requires point or node".to_owned(),
            ));
        }
    };

    let request = ContactDriftRequest {
        clip: clip.clone(),
        pose: pose.clone(),
        skin,
        node: node_id.clone(),
        local,
        start_s,
        end_s,
        target,
    };
    let correction = correct_contact_drift(document, &request).map_err(map_drift_error)?;
    let clip_index = document
        .clips
        .iter()
        .position(|entry| entry.id == clip)
        .ok_or_else(|| ContactDriftEditError::UnknownClip(clip.clone()))?;
    if !avengine_animator_runtime::clip_mask_allows_node(
        document,
        &document.clips[clip_index],
        &node_id,
    ) {
        return Err(ContactDriftEditError::InvalidArgument(format!(
            "clip mask excludes contact node {}",
            node_id.as_str()
        )));
    }

    let original_keys = document.clips[clip_index]
        .transform_tracks
        .iter()
        .find(|track| track.node == node_id)
        .map(|track| track.translation.clone())
        .unwrap_or_default();

    // Existing transform key times inside the interval capture authored
    // changes on the contact node, its ancestors and a moving target; the
    // bounded 120 Hz grid keeps rotation and scale compensation close between
    // those keys.
    let mut sample_times: Vec<f64> = Vec::new();
    sample_times.push(start_s);
    sample_times.push(end_s);
    for track in &document.clips[clip_index].transform_tracks {
        for key in &track.translation {
            if key.time_s > start_s && key.time_s < end_s {
                sample_times.push(key.time_s);
            }
        }
        for key in &track.rotation {
            if key.time_s > start_s && key.time_s < end_s {
                sample_times.push(key.time_s);
            }
        }
        for key in &track.scale {
            if key.time_s > start_s && key.time_s < end_s {
                sample_times.push(key.time_s);
            }
        }
    }
    let span = end_s - start_s;
    let raw_intervals = (span * CONTACT_DRIFT_SAMPLE_HZ).ceil();
    if !raw_intervals.is_finite() || raw_intervals > MAX_CONTACT_DRIFT_SAMPLES as f64 {
        return Err(ContactDriftEditError::InvalidArgument(format!(
            "contact drift interval needs {raw_intervals} samples, above the {MAX_CONTACT_DRIFT_SAMPLES} sample budget"
        )));
    }
    let intervals = raw_intervals.max(1.0) as usize;
    for index in 1..intervals {
        let time_s = start_s + span * (index as f64 / intervals as f64);
        if time_s > start_s && time_s < end_s {
            sample_times.push(time_s);
        }
    }
    sample_times.sort_by(|a, b| a.total_cmp(b));
    sample_times.dedup_by(|a, b| *a == *b);

    let mut baked_keys: Vec<Vec2Key> = Vec::new();
    for key in &original_keys {
        if key.time_s < start_s || key.time_s > end_s {
            baked_keys.push(key.clone());
        }
    }
    // The original local translation at the interval start is the authored
    // base for a clip that had no translation track before this edit.
    for time_s in &sample_times {
        let sampled = correction
            .sample_at(document, *time_s)
            .map_err(map_drift_error)?;
        let value = sampled
            .nodes
            .iter()
            .find(|entry| entry.id == node_id)
            .map(|entry| entry.local.translation)
            .ok_or_else(|| {
                ContactDriftEditError::InvalidArgument(format!(
                    "contact node {} was not sampled",
                    node_id.as_str()
                ))
            })?;
        baked_keys.push(Vec2Key {
            time_s: *time_s,
            value,
            interpolation: Interpolation::Linear,
        });
    }

    // A key immediately after the interval restores the original authored
    // translation on the right. Linear interpolation from that bridge key to
    // the next original key reproduces the untouched authored segment exactly.
    let duration_s = document.clips[clip_index].duration_s;
    if end_s < duration_s {
        let next_key_time = original_keys
            .iter()
            .map(|key| key.time_s)
            .filter(|time_s| *time_s > end_s)
            .fold(None::<f64>, |best, time_s| {
                Some(match best {
                    Some(current) if current <= time_s => current,
                    _ => time_s,
                })
            });
        let boundary = next_key_time.unwrap_or(duration_s);
        let gap = boundary - end_s;
        if gap > 0.0 {
            let delta = if gap > 1e-9 { 1e-9 } else { gap * 0.5 };
            let mut bridge_time = end_s + delta;
            // Floating-point addition can round the bridge onto the interval end
            // or onto the next authored key, which collides with a key already
            // stored at that time. The midpoint of the gap stays strictly
            // between both when the tiny step does not.
            if !(bridge_time > end_s && bridge_time < boundary) {
                bridge_time = end_s + gap * 0.5;
            }
            if bridge_time > end_s && bridge_time < boundary {
                let original_sample = sample_runtime(
                    document,
                    &SampleRequest {
                        clip: Some(clip.clone()),
                        pose,
                        skin: request.skin.clone(),
                        time_s: bridge_time,
                    },
                )
                .map_err(|error| ContactDriftEditError::InvalidArgument(error.to_string()))?;
                let original_value = original_sample
                    .nodes
                    .iter()
                    .find(|entry| entry.id == node_id)
                    .map(|entry| entry.local.translation)
                    .ok_or_else(|| {
                        ContactDriftEditError::InvalidArgument(format!(
                            "contact node {} was not sampled",
                            node_id.as_str()
                        ))
                    })?;
                let interpolation = original_keys
                    .iter()
                    .rev()
                    .find(|key| key.time_s <= bridge_time)
                    .map(|key| key.interpolation)
                    .unwrap_or(Interpolation::Linear);
                baked_keys.push(Vec2Key {
                    time_s: bridge_time,
                    value: original_value,
                    interpolation,
                });
            }
        }
    }
    baked_keys.sort_by(|a, b| a.time_s.total_cmp(&b.time_s));
    // The merged list has to stay strictly increasing even when a sampled time
    // repeats an authored one: a duplicate is written into the document and then
    // rejected by the next command's validation, which would poison the clip.
    baked_keys.dedup_by(|later, earlier| later.time_s <= earlier.time_s);
    let keys_written = baked_keys
        .iter()
        .filter(|key| key.time_s >= start_s && key.time_s <= end_s)
        .count();

    let clip = &mut document.clips[clip_index];
    let track = if let Some(index) = clip
        .transform_tracks
        .iter()
        .position(|track| track.node == node_id)
    {
        &mut clip.transform_tracks[index]
    } else {
        clip.transform_tracks.push(avengine_animator_schema::NodeTransformTrack {
            node: node_id.clone(),
            translation: Vec::new(),
            rotation: Vec::new(),
            scale: Vec::new(),
            shear: Vec::new(),
        });
        clip.transform_tracks
            .last_mut()
            .expect("track was just pushed")
    };
    track.translation = baked_keys;

    let rechecked = correct_contact_drift(document, &request).map_err(map_drift_error)?;
    Ok(ContactDriftBakeSummary {
        point: point_id,
        node: node_id,
        before_drift_units: correction.before_displacement_units,
        after_drift_units: rechecked.before_displacement_units,
        keys_written,
    })
}

fn map_drift_error(error: ContactDriftError) -> ContactDriftEditError {
    match error {
        ContactDriftError::UnknownClip { clip } => ContactDriftEditError::UnknownClip(clip),
        ContactDriftError::UnknownSkin { skin } => ContactDriftEditError::UnknownSkin(skin),
        ContactDriftError::UnknownPose { pose } => ContactDriftEditError::UnknownPose(pose),
        ContactDriftError::UnknownContactNode { node } => ContactDriftEditError::UnknownNode(node),
        ContactDriftError::UnknownContactTarget { node } => {
            ContactDriftEditError::UnknownTarget(node)
        }
        other => ContactDriftEditError::InvalidArgument(other.to_string()),
    }
}
