//! Document-command helpers for sparse mesh deformation authoring.
//!
//! A deformation track lives on one clip and is keyed by the document-unique
//! mesh `AttachmentId`, so these helpers address the attachment directly and
//! never need a slot: the owning slot is resolved later, at sample time. The
//! first command that addresses an attachment with no track creates the track
//! and captures its [`MeshGeometryBinding`] from the current attachment
//! geometry, exactly as the schema requires for later validation.
//!
//! Keys are sparse per vertex: a vertex absent from a key has a zero offset
//! there. An upsert therefore merges only the supplied vertices into the
//! addressed key, keeps every other authored offset, key time and easing
//! untouched, and an explicit zero offset removes that vertex's sparse entry
//! rather than storing a redundant zero. Removing a key that is the last one in
//! a track prunes the whole track, because the schema rejects empty tracks.
//!
//! Every helper mutates only the addressed clip and stops before writing
//! anything the contract rejects, so the store's staged clone stays unchanged
//! on failure.

use avengine_animator_schema::{
    AnimDocument, AttachmentId, AttachmentKind, Clip, ClipId, Interpolation, MeshDeformKey,
    MeshDeformTrack, MeshGeometryBinding, MeshVertexOffset,
};

use crate::CommandError;

fn find_mesh_kind<'a>(
    document: &'a AnimDocument,
    attachment_id: &AttachmentId,
) -> Result<&'a AttachmentKind, CommandError> {
    let kind = document
        .skins
        .iter()
        .flat_map(|skin| skin.slots.iter())
        .flat_map(|slot| slot.attachments.iter())
        .find(|attachment| &attachment.id == attachment_id)
        .map(|attachment| &attachment.kind);
    match kind {
        None => Err(CommandError::unknown_id(
            "mesh attachment",
            attachment_id.as_str(),
        )),
        Some(AttachmentKind::Mesh { .. }) => Ok(kind.expect("checked above")),
        Some(AttachmentKind::LinkedMesh { source, .. }) => {
            Err(CommandError::invalid_argument(format!(
                "attachment {} is a linked mesh; key its canonical source {} instead, \
                 which every link resolves",
                attachment_id.as_str(),
                source.as_str()
            )))
        }
        Some(_) => Err(CommandError::invalid_argument(format!(
            "attachment {} is not a mesh; mesh deformation tracks require a mesh attachment",
            attachment_id.as_str()
        ))),
    }
}

/// Capture the exact geometry binding a new track must record.
fn capture_geometry(
    document: &AnimDocument,
    attachment_id: &AttachmentId,
) -> Result<MeshGeometryBinding, CommandError> {
    let AttachmentKind::Mesh {
        vertices,
        triangles,
        ..
    } = find_mesh_kind(document, attachment_id)?
    else {
        unreachable!("find_mesh_kind only returns mesh attachments")
    };
    Ok(MeshGeometryBinding {
        vertices: vertices.clone(),
        triangles: triangles.clone(),
    })
}

fn find_clip_mut<'a>(
    document: &'a mut AnimDocument,
    clip: &ClipId,
) -> Result<&'a mut Clip, CommandError> {
    document
        .clips
        .iter_mut()
        .find(|entry| &entry.id == clip)
        .ok_or_else(|| CommandError::unknown_id("clip", clip.as_str()))
}

fn find_track_mut<'a>(
    clip: &'a mut Clip,
    attachment: &AttachmentId,
) -> Result<&'a mut MeshDeformTrack, CommandError> {
    clip.mesh_deform_tracks
        .iter_mut()
        .find(|track| &track.attachment == attachment)
        .ok_or_else(|| {
            CommandError::unknown_id("mesh deform track for attachment", attachment.as_str())
        })
}

fn find_or_create_track<'a>(
    clip: &'a mut Clip,
    attachment: &AttachmentId,
    geometry: MeshGeometryBinding,
) -> &'a mut MeshDeformTrack {
    if let Some(index) = clip
        .mesh_deform_tracks
        .iter()
        .position(|track| &track.attachment == attachment)
    {
        return &mut clip.mesh_deform_tracks[index];
    }
    clip.mesh_deform_tracks.push(MeshDeformTrack {
        attachment: attachment.clone(),
        geometry,
        keys: Vec::new(),
    });
    clip.mesh_deform_tracks
        .last_mut()
        .expect("track was just pushed")
}

/// Upsert one sparse deformation key at an exact `time_s`.
///
/// `offsets` may be empty and does not need to be sorted. Only the supplied
/// vertices are written: every other vertex in that key keeps its authored
/// offset, other keys keep their times and easing, and supplying no
/// `interpolation` keeps the existing key's easing (a new key uses the schema
/// default). A zero offset removes the vertex from the key.
pub(crate) fn set_mesh_deform_key(
    document: &mut AnimDocument,
    clip_id: &ClipId,
    attachment_id: &AttachmentId,
    time_s: f64,
    offsets: &[MeshVertexOffset],
    interpolation: Option<Interpolation>,
) -> Result<(), CommandError> {
    crate::check_finite_time("time_s", time_s)?;
    let geometry = capture_geometry(document, attachment_id)?;
    let vertex_count = geometry.vertices.len();
    let mut selected: Vec<MeshVertexOffset> = Vec::with_capacity(offsets.len());
    for entry in offsets {
        let vertex = usize::from(entry.vertex);
        if vertex >= vertex_count {
            return Err(CommandError::invalid_argument(format!(
                "vertex index {vertex} is outside the attachment's {vertex_count} vertices"
            )));
        }
        if !entry.offset.x.is_finite() || !entry.offset.y.is_finite() {
            return Err(CommandError::invalid_argument(format!(
                "offset for vertex {vertex} must be finite"
            )));
        }
        if selected
            .iter()
            .any(|existing| existing.vertex == entry.vertex)
        {
            return Err(CommandError::invalid_argument(format!(
                "duplicate vertex index {} in offsets",
                entry.vertex
            )));
        }
        selected.push(*entry);
    }

    let clip = find_clip_mut(document, clip_id)?;
    let track = find_or_create_track(clip, attachment_id, geometry);
    if let Some(index) = track.keys.iter().position(|key| key.time_s == time_s) {
        if let Some(interpolation) = interpolation {
            track.keys[index].interpolation = interpolation;
        }
    } else {
        track.keys.push(MeshDeformKey {
            time_s,
            offsets: Vec::new(),
            interpolation: interpolation.unwrap_or_default(),
        });
        track.keys.sort_by(|a, b| a.time_s.total_cmp(&b.time_s));
    }
    let key = track
        .keys
        .iter_mut()
        .find(|key| key.time_s == time_s)
        .expect("key was just inserted");
    for entry in selected {
        match key
            .offsets
            .iter_mut()
            .find(|stored| stored.vertex == entry.vertex)
        {
            Some(stored) => stored.offset = entry.offset,
            None => {
                key.offsets.push(entry);
                key.offsets.sort_by_key(|stored| stored.vertex);
            }
        }
    }
    // Absent and zero are the same authored state, so never store a zero.
    key.offsets
        .retain(|stored| stored.offset.x != 0.0 || stored.offset.y != 0.0);
    Ok(())
}

/// Move one sparse deformation key, preserving its offsets and easing.
///
/// Moving onto an existing key time is `invalid_argument`, so no two keys ever
/// share a time and no authored state is silently replaced.
pub(crate) fn move_mesh_deform_key(
    document: &mut AnimDocument,
    clip_id: &ClipId,
    attachment_id: &AttachmentId,
    from_time_s: f64,
    to_time_s: f64,
) -> Result<(), CommandError> {
    crate::check_finite_time("from_time_s", from_time_s)?;
    crate::check_finite_time("to_time_s", to_time_s)?;
    let clip = find_clip_mut(document, clip_id)?;
    let track = find_track_mut(clip, attachment_id)?;
    let index = track
        .keys
        .iter()
        .position(|key| key.time_s == from_time_s)
        .ok_or_else(|| {
            CommandError::unknown_id("mesh deform key at time", crate::frame_time(from_time_s))
        })?;
    if from_time_s != to_time_s && track.keys.iter().any(|key| key.time_s == to_time_s) {
        return Err(CommandError::invalid_argument(format!(
            "mesh deform key already exists at time {to_time_s}"
        )));
    }
    track.keys[index].time_s = to_time_s;
    track.keys.sort_by(|a, b| a.time_s.total_cmp(&b.time_s));
    Ok(())
}

/// Remove one sparse deformation key and prune the track when it becomes empty.
pub(crate) fn remove_mesh_deform_key(
    document: &mut AnimDocument,
    clip_id: &ClipId,
    attachment_id: &AttachmentId,
    time_s: f64,
) -> Result<(), CommandError> {
    crate::check_finite_time("time_s", time_s)?;
    let clip = find_clip_mut(document, clip_id)?;
    let track = find_track_mut(clip, attachment_id)?;
    let index = track
        .keys
        .iter()
        .position(|key| key.time_s == time_s)
        .ok_or_else(|| {
            CommandError::unknown_id("mesh deform key at time", crate::frame_time(time_s))
        })?;
    track.keys.remove(index);
    if track.keys.is_empty() {
        clip.mesh_deform_tracks
            .retain(|entry| &entry.attachment != attachment_id);
    }
    Ok(())
}
