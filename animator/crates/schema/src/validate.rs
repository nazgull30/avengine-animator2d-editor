//! Whole-document validation for schema v1.

use std::collections::{HashMap, HashSet};
use std::fmt;

use crate::annotation::is_valid_annotation_label;
use crate::document::{
    AnimDocument, Attachment, AttachmentKind, Clip, Constraint, ConstraintKind, CopyCoefficients,
    FootLockWindow, Interpolation, Layer, MAX_BONE_PATH_CHAIN, MAX_CLIP_NOTE_LEN,
    MAX_MESH_VERTICES, MESH_BONE_INFLUENCE_SUM_TOLERANCE, Mask, MeshBoneInfluence,
    MeshBoneWeightLock, MeshCorrectiveShape, MeshDeformKey, MeshGeometryBinding, MeshVertexOffset,
    ParameterChannel, Pose, ScalarKey, Skin, Slot, SpringHistory, TransformChannel, Vec2Key,
};
use crate::color::{SlotColor, SlotColorKey, SlotTintLayer};
use crate::geometry::{Transform2d, Vec2};
use crate::id::{AttachmentId, NodeId, is_valid_id};
use crate::path::{
    MAX_PATH_POINT_INFLUENCES, MAX_PATH_SEGMENTS, PathDeformKey, PathSpec, PathTopologyBinding,
    WeightedPathSpec,
};
use crate::point::ContactPoint;
use crate::{
    MAX_SPRING_HISTORY_CAPACITY, MIN_SPRING_HISTORY_CAPACITY, SCHEMA_VERSION_V2, SCHEMA_VERSION_V3,
    SCHEMA_VERSION_V4, SCHEMA_VERSION_V5, SCHEMA_VERSION_V6, SCHEMA_VERSION_V7, SCHEMA_VERSION_V8,
    SCHEMA_VERSION_V9, SUPPORTED_SCHEMA_VERSIONS,
};

/// One full turn in radians; a rotation limit may not span more than this.
const TAU: f64 = std::f64::consts::TAU;

/// Named validation failure. Messages are stable enough for tests and tools;
/// the variant is the machine-readable contract.
#[derive(Clone, Debug, PartialEq)]
pub enum ValidationError {
    UnsupportedVersion {
        found: u32,
        supported: u32,
    },
    InvalidId {
        kind: &'static str,
        id: String,
    },
    DuplicateId {
        kind: &'static str,
        id: String,
    },
    InvalidNumber {
        path: String,
    },
    InvalidValue {
        path: String,
        message: String,
    },
    UnknownReference {
        kind: &'static str,
        from: String,
        target: String,
    },
    DuplicateReference {
        kind: &'static str,
        path: String,
        target: String,
    },
    EmptySkeleton,
    MultipleRoots {
        roots: Vec<String>,
    },
    SelfParent {
        node: String,
    },
    HierarchyCycle {
        node: String,
    },
    EmptyCollection {
        path: String,
    },
    InvalidKeys {
        path: String,
        message: String,
    },
    /// A construct that only a newer schema version may carry appeared in a
    /// document declaring an older version.
    VersionRestricted {
        path: String,
        feature: &'static str,
        minimum_version: u32,
        found_version: u32,
    },
}

impl fmt::Display for ValidationError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnsupportedVersion { found, supported } => {
                write!(
                    f,
                    "unsupported schema_version {found}; supported versions are {}..={supported}",
                    SUPPORTED_SCHEMA_VERSIONS[0]
                )
            }
            Self::InvalidId { kind, id } => write!(f, "invalid {kind} id {id:?}"),
            Self::DuplicateId { kind, id } => write!(f, "duplicate {kind} id {id:?}"),
            Self::InvalidNumber { path } => write!(f, "non-finite or invalid number at {path}"),
            Self::InvalidValue { path, message } => write!(f, "{path}: {message}"),
            Self::UnknownReference { kind, from, target } => {
                write!(f, "{from}: unknown {kind} reference {target:?}")
            }
            Self::DuplicateReference { kind, path, target } => {
                write!(f, "{path}: duplicate {kind} reference {target:?}")
            }
            Self::EmptySkeleton => write!(f, "skeleton must contain at least one node"),
            Self::MultipleRoots { roots } => {
                write!(f, "skeleton must have exactly one root; found {roots:?}")
            }
            Self::SelfParent { node } => write!(f, "node {node:?} cannot parent itself"),
            Self::HierarchyCycle { node } => {
                write!(f, "skeleton hierarchy contains a cycle at node {node:?}")
            }
            Self::EmptyCollection { path } => write!(f, "{path} must not be empty"),
            Self::InvalidKeys { path, message } => write!(f, "{path}: {message}"),
            Self::VersionRestricted {
                path,
                feature,
                minimum_version,
                found_version,
            } => write!(
                f,
                "{path}: {feature} requires schema_version {minimum_version} or newer (document declares {found_version})"
            ),
        }
    }
}

impl std::error::Error for ValidationError {}

fn check_id(kind: &'static str, id: &str) -> Result<(), ValidationError> {
    if is_valid_id(id) {
        Ok(())
    } else {
        Err(ValidationError::InvalidId {
            kind,
            id: id.to_owned(),
        })
    }
}

fn check_unique(
    kind: &'static str,
    seen: &mut HashSet<String>,
    id: &str,
) -> Result<(), ValidationError> {
    if seen.insert(id.to_owned()) {
        Ok(())
    } else {
        Err(ValidationError::DuplicateId {
            kind,
            id: id.to_owned(),
        })
    }
}

fn check_finite(path: &str, value: f64) -> Result<(), ValidationError> {
    if value.is_finite() {
        Ok(())
    } else {
        Err(ValidationError::InvalidNumber {
            path: path.to_owned(),
        })
    }
}

fn check_vec2(path: &str, value: Vec2) -> Result<(), ValidationError> {
    check_finite(&format!("{path}.x"), value.x)?;
    check_finite(&format!("{path}.y"), value.y)
}

fn check_positive_vec2(path: &str, value: Vec2) -> Result<(), ValidationError> {
    check_vec2(path, value)?;
    if value.x > 0.0 && value.y > 0.0 {
        Ok(())
    } else {
        Err(ValidationError::InvalidValue {
            path: path.to_owned(),
            message: "components must be greater than zero".to_owned(),
        })
    }
}

fn check_transform(path: &str, value: Transform2d) -> Result<(), ValidationError> {
    check_vec2(&format!("{path}.translation"), value.translation)?;
    check_finite(&format!("{path}.rotation_rad"), value.rotation_rad)?;
    check_vec2(&format!("{path}.scale"), value.scale)?;
    check_vec2(&format!("{path}.shear"), value.shear)
}

fn check_reference(
    kind: &'static str,
    from: &str,
    target: &str,
    exists: bool,
) -> Result<(), ValidationError> {
    if exists {
        Ok(())
    } else {
        Err(ValidationError::UnknownReference {
            kind,
            from: from.to_owned(),
            target: target.to_owned(),
        })
    }
}

/// Reject a construct the declared schema version does not allow.
fn require_version(
    found_version: u32,
    path: &str,
    feature: &'static str,
) -> Result<(), ValidationError> {
    require_version_at(found_version, SCHEMA_VERSION_V2, path, feature)
}

/// Reject a construct that needs `minimum_version` or newer.
fn require_version_at(
    found_version: u32,
    minimum_version: u32,
    path: &str,
    feature: &'static str,
) -> Result<(), ValidationError> {
    if found_version >= minimum_version {
        Ok(())
    } else {
        Err(ValidationError::VersionRestricted {
            path: path.to_owned(),
            feature,
            minimum_version,
            found_version,
        })
    }
}

fn check_unit_coefficient(path: &str, value: f64) -> Result<(), ValidationError> {
    check_finite(path, value)?;
    if (0.0..=1.0).contains(&value) {
        Ok(())
    } else {
        Err(ValidationError::InvalidValue {
            path: path.to_owned(),
            message: "coefficient must be within 0..=1".to_owned(),
        })
    }
}

/// Validate the optional top-level `textures` map: image `AssetId` keys to
/// canonical relative PNG/WebP paths.
///
/// The schema is declarative here: it never reads, decodes or probes the
/// referenced file, and an image attachment may reference an asset that has no
/// entry (old documents and not-yet-bound art). Entries are independent; a
/// document may map any subset of its image assets.
fn validate_textures(doc: &AnimDocument) -> Result<(), ValidationError> {
    for (asset, path) in &doc.textures {
        check_id("asset", asset.as_str())?;
        validate_texture_path(&format!("textures.{}", asset.as_str()), path)?;
    }
    Ok(())
}

/// Validate one texture reference path.
///
/// The accepted form is a canonical forward-slash relative path to a PNG or
/// WebP file, resolved against the document root. Absolute paths, backslashes,
/// empty and dot segments, drive/`:` characters, control characters, query or
/// fragment markers and percent-encoded escapes are rejected so a consumer can
/// resolve the path without normalisation and stay inside its asset root.
fn validate_texture_path(path_field: &str, value: &str) -> Result<(), ValidationError> {
    let invalid = |message: &str| ValidationError::InvalidValue {
        path: path_field.to_owned(),
        message: message.to_owned(),
    };
    if value.is_empty() {
        return Err(invalid("texture path must not be empty"));
    }
    for ch in value.chars() {
        if ch.is_control() {
            return Err(invalid("texture path must not contain control characters"));
        }
        if ch == '\\' {
            return Err(invalid("texture path must use forward slashes"));
        }
        if ch == ':' {
            return Err(invalid("texture path must not contain a colon"));
        }
        if ch == '%' {
            return Err(invalid("texture path must not contain encoded escapes"));
        }
        if ch == '?' || ch == '#' {
            return Err(invalid("texture path must not contain a query or fragment"));
        }
    }
    if value.starts_with('/') || value.starts_with('~') {
        return Err(invalid("texture path must be relative"));
    }
    let mut segments = value.split('/').peekable();
    let mut last = "";
    for segment in segments.by_ref() {
        if segment.is_empty() {
            return Err(invalid("texture path must not contain an empty segment"));
        }
        if segment == "." || segment == ".." {
            return Err(invalid("texture path must not contain dot segments"));
        }
        last = segment;
    }
    let (stem, extension) = match last.rsplit_once('.') {
        Some((stem, extension)) => (stem, extension),
        None => {
            return Err(invalid("texture path must end in .png or .webp"));
        }
    };
    if stem.is_empty() {
        return Err(invalid("texture path must name a file"));
    }
    if extension != "png" && extension != "webp" {
        return Err(invalid("texture path must end in .png or .webp"));
    }
    Ok(())
}

fn validate_units(doc: &AnimDocument) -> Result<(), ValidationError> {
    check_finite("units.pixels_per_unit", doc.units.pixels_per_unit)?;
    if doc.units.pixels_per_unit > 0.0 {
        Ok(())
    } else {
        Err(ValidationError::InvalidValue {
            path: "units.pixels_per_unit".to_owned(),
            message: "must be greater than zero".to_owned(),
        })
    }
}

fn validate_skeleton(doc: &AnimDocument) -> Result<HashMap<&str, usize>, ValidationError> {
    if doc.skeleton.nodes.is_empty() {
        return Err(ValidationError::EmptySkeleton);
    }

    let mut seen = HashSet::new();
    let mut index: HashMap<&str, usize> = HashMap::new();
    for (i, node) in doc.skeleton.nodes.iter().enumerate() {
        check_id("node", node.id.as_str())?;
        check_unique("node", &mut seen, node.id.as_str())?;
        index.insert(node.id.as_str(), i);

        let path = format!("skeleton.nodes[{i}]");
        check_transform(&format!("{path}.rest"), node.rest)?;
        check_transform(&format!("{path}.local"), node.local)?;
        if let Some(length) = node.length {
            check_finite(&format!("{path}.length"), length)?;
            if !(length > 0.0) {
                return Err(ValidationError::InvalidValue {
                    path: format!("{path}.length"),
                    message: "must be greater than zero".to_owned(),
                });
            }
        }
    }

    for (i, node) in doc.skeleton.nodes.iter().enumerate() {
        let Some(parent) = &node.parent else {
            continue;
        };
        if parent == &node.id {
            return Err(ValidationError::SelfParent {
                node: node.id.0.clone(),
            });
        }
        check_reference(
            "node parent",
            &format!("skeleton.nodes[{i}].parent"),
            parent.as_str(),
            index.contains_key(parent.as_str()),
        )?;
    }

    for node in &doc.skeleton.nodes {
        let mut visited = HashSet::new();
        let mut cursor = Some(node.id.as_str());
        while let Some(current) = cursor {
            if !visited.insert(current) {
                return Err(ValidationError::HierarchyCycle {
                    node: current.to_owned(),
                });
            }
            let parent = &doc.skeleton.nodes[index[current]].parent;
            cursor = parent.as_ref().map(NodeId::as_str);
        }
    }

    let roots: Vec<String> = doc
        .skeleton
        .nodes
        .iter()
        .filter(|node| node.parent.is_none())
        .map(|node| node.id.0.clone())
        .collect();
    if roots.len() != 1 {
        return Err(ValidationError::MultipleRoots { roots });
    }

    Ok(index)
}

fn validate_layers_masks<'a>(
    doc: &'a AnimDocument,
    node_ids: &HashSet<&str>,
) -> Result<(HashSet<&'a str>, HashSet<&'a str>), ValidationError> {
    let mut layer_seen = HashSet::new();
    let mut layer_ids = HashSet::new();
    for layer in &doc.layers {
        check_id("layer", layer.id.as_str())?;
        check_unique("layer", &mut layer_seen, layer.id.as_str())?;
        layer_ids.insert(layer.id.as_str());
    }

    let mut mask_seen = HashSet::new();
    let mut mask_ids = HashSet::new();
    for (i, mask) in doc.masks.iter().enumerate() {
        validate_mask(mask, i, node_ids, &mut mask_seen)?;
        mask_ids.insert(mask.id.as_str());
    }

    for (i, layer) in doc.layers.iter().enumerate() {
        validate_layer(layer, i, &mask_ids)?;
    }

    Ok((layer_ids, mask_ids))
}

fn validate_mask<'a>(
    mask: &'a Mask,
    i: usize,
    node_ids: &HashSet<&str>,
    seen: &mut HashSet<String>,
) -> Result<(), ValidationError> {
    let path = format!("masks[{i}]");
    check_id("mask", mask.id.as_str())?;
    check_unique("mask", seen, mask.id.as_str())?;

    let mut node_seen = HashSet::new();
    for (j, node) in mask.nodes.iter().enumerate() {
        let item_path = format!("{path}.nodes[{j}]");
        check_reference(
            "node",
            &item_path,
            node.as_str(),
            node_ids.contains(node.as_str()),
        )?;
        if !node_seen.insert(node.as_str()) {
            return Err(ValidationError::DuplicateReference {
                kind: "node",
                path: item_path,
                target: node.0.clone(),
            });
        }
    }

    let mut slot_seen = HashSet::new();
    for (j, slot) in mask.slots.iter().enumerate() {
        let item_path = format!("{path}.slots[{j}]");
        if !slot_seen.insert(slot.as_str()) {
            return Err(ValidationError::DuplicateReference {
                kind: "slot",
                path: item_path,
                target: slot.0.clone(),
            });
        }
    }
    Ok(())
}

fn validate_layer(
    layer: &Layer,
    i: usize,
    mask_ids: &HashSet<&str>,
) -> Result<(), ValidationError> {
    let path = format!("layers[{i}]");
    if let Some(mask) = &layer.mask {
        check_reference(
            "mask",
            &format!("{path}.mask"),
            mask.as_str(),
            mask_ids.contains(mask.as_str()),
        )?;
    }
    Ok(())
}

/// Validate the v4 slot range clipping masks.
///
/// A mask names an existing bone, carries at least three finite polygon points
/// and clips one inclusive, non-reversed slot range. Ranges may not overlap, so
/// each slot is clipped by at most one mask and draw order never decides which
/// clip wins.
fn validate_slot_range_masks(
    doc: &AnimDocument,
    version: u32,
    node_ids: &HashSet<&str>,
    slot_ids: &HashSet<&str>,
) -> Result<(), ValidationError> {
    let slot_position: HashMap<&str, usize> = doc
        .slots
        .iter()
        .enumerate()
        .map(|(i, slot)| (slot.id.as_str(), i))
        .collect();
    let mut seen: HashSet<String> = HashSet::new();
    let mut covered: HashMap<usize, usize> = HashMap::new();
    for (i, mask) in doc.slot_range_masks.iter().enumerate() {
        let path = format!("slot_range_masks[{i}]");
        require_version_at(
            version,
            SCHEMA_VERSION_V4,
            &path,
            "slot range clipping mask",
        )?;
        check_id("clip_mask", mask.id.as_str())?;
        check_unique("clip_mask", &mut seen, mask.id.as_str())?;
        check_reference(
            "node",
            &format!("{path}.bone"),
            mask.bone.as_str(),
            node_ids.contains(mask.bone.as_str()),
        )?;
        if mask.polygon.len() < 3 {
            return Err(ValidationError::InvalidValue {
                path: format!("{path}.polygon"),
                message: "slot range mask needs at least three points".to_owned(),
            });
        }
        for (j, point) in mask.polygon.iter().enumerate() {
            check_vec2(&format!("{path}.polygon[{j}]"), *point)?;
        }
        check_reference(
            "slot",
            &format!("{path}.range.first"),
            mask.range.first.as_str(),
            slot_ids.contains(mask.range.first.as_str()),
        )?;
        check_reference(
            "slot",
            &format!("{path}.range.last"),
            mask.range.last.as_str(),
            slot_ids.contains(mask.range.last.as_str()),
        )?;
        let first = slot_position[mask.range.first.as_str()];
        let last = slot_position[mask.range.last.as_str()];
        if first > last {
            return Err(ValidationError::InvalidValue {
                path: format!("{path}.range"),
                message: "range.first must not follow range.last in slot order".to_owned(),
            });
        }
        for position in first..=last {
            if let Some(previous) = covered.insert(position, i) {
                return Err(ValidationError::InvalidValue {
                    path: format!("{path}.range"),
                    message: format!(
                        "overlaps slot_range_masks[{previous}] on slot {:?}",
                        doc.slots[position].id.as_str()
                    ),
                });
            }
        }
        validate_mask_clip_tracks(doc, version, mask, &path)?;
    }
    Ok(())
}

/// Validate the per-clip activation and polygon keys of one slot range mask.
fn validate_mask_clip_tracks(
    doc: &AnimDocument,
    version: u32,
    mask: &crate::document::SlotRangeMask,
    path: &str,
) -> Result<(), ValidationError> {
    let mut clips = HashSet::new();
    for (t, track) in mask.clip_tracks.iter().enumerate() {
        let track_path = format!("{path}.clip_tracks[{t}]");
        require_version_at(
            version,
            SCHEMA_VERSION_V9,
            &track_path,
            "animated slot mask",
        )?;
        let Some(clip) = doc.clips.iter().find(|clip| clip.id == track.clip) else {
            return Err(ValidationError::UnknownReference {
                kind: "clip",
                from: format!("{track_path}.clip"),
                target: track.clip.0.clone(),
            });
        };
        if !clips.insert(track.clip.as_str()) {
            return Err(ValidationError::DuplicateReference {
                kind: "clip",
                path: track_path,
                target: track.clip.0.clone(),
            });
        }
        if track.keys.is_empty() {
            return Err(ValidationError::EmptyCollection {
                path: format!("{track_path}.keys"),
            });
        }
        let mut previous: Option<f64> = None;
        for (k, key) in track.keys.iter().enumerate() {
            let key_path = format!("{track_path}.keys[{k}]");
            validate_time(key.time_s, &key_path, clip.duration_s)?;
            if let Some(previous) = previous {
                if key.time_s <= previous {
                    return Err(ValidationError::InvalidValue {
                        path: key_path,
                        message: "mask keys must be strictly increasing".to_owned(),
                    });
                }
            }
            previous = Some(key.time_s);
            if !key.offsets.is_empty() && key.offsets.len() != mask.polygon.len() {
                return Err(ValidationError::InvalidValue {
                    path: format!("{key_path}.offsets"),
                    message: format!(
                        "needs {} offsets to match the mask polygon",
                        mask.polygon.len()
                    ),
                });
            }
            for (j, offset) in key.offsets.iter().enumerate() {
                check_vec2(&format!("{key_path}.offsets[{j}]"), *offset)?;
            }
        }
    }
    Ok(())
}

fn validate_slots<'a>(
    doc: &'a AnimDocument,
    version: u32,
    node_ids: &HashSet<&str>,
    layer_ids: &HashSet<&str>,
) -> Result<(HashSet<&'a str>, HashSet<String>), ValidationError> {
    let mut seen = HashSet::new();
    let mut slot_ids = HashSet::new();
    for (i, slot) in doc.slots.iter().enumerate() {
        validate_slot_shape(slot, i, version, node_ids, layer_ids, &mut seen)?;
        slot_ids.insert(slot.id.as_str());
    }
    Ok((slot_ids, seen))
}

fn validate_slot_shape<'a>(
    slot: &'a Slot,
    i: usize,
    version: u32,
    node_ids: &HashSet<&str>,
    layer_ids: &HashSet<&str>,
    seen: &mut HashSet<String>,
) -> Result<(), ValidationError> {
    let path = format!("slots[{i}]");
    check_id("slot", slot.id.as_str())?;
    check_unique("slot", seen, slot.id.as_str())?;
    check_reference(
        "node",
        &format!("{path}.bone"),
        slot.bone.as_str(),
        node_ids.contains(slot.bone.as_str()),
    )?;
    check_reference(
        "layer",
        &format!("{path}.layer"),
        slot.layer.as_str(),
        layer_ids.contains(slot.layer.as_str()),
    )?;
    if !slot.tint.is_white() {
        require_version_at(version, SCHEMA_VERSION_V7, &format!("{path}.tint"), "slot tint")?;
    }
    validate_slot_color(&format!("{path}.tint"), slot.tint)?;
    if let Some(dark) = slot.dark_tint {
        require_version_at(
            version,
            SCHEMA_VERSION_V7,
            &format!("{path}.dark_tint"),
            "slot dark tint",
        )?;
        validate_slot_color(&format!("{path}.dark_tint"), dark)?;
    }
    Ok(())
}

/// Check one RGBA tint: every channel is finite and within `0..=1`.
fn validate_slot_color(path: &str, color: SlotColor) -> Result<(), ValidationError> {
    for (name, channel) in [
        ("r", color.r),
        ("g", color.g),
        ("b", color.b),
        ("a", color.a),
    ] {
        check_finite(&format!("{path}.{name}"), channel)?;
        if !(0.0..=1.0).contains(&channel) {
            return Err(ValidationError::InvalidValue {
                path: format!("{path}.{name}"),
                message: "tint channels must be within 0..=1".to_owned(),
            });
        }
    }
    Ok(())
}

fn validate_attachment(
    attachment: &Attachment,
    path: &str,
    version: u32,
    node_ids: &HashSet<&str>,
) -> Result<(), ValidationError> {
    check_id("attachment", attachment.id.as_str())?;
    if !attachment.pivot.is_finite() {
        return Err(ValidationError::InvalidNumber {
            path: path.to_owned(),
        });
    }
    check_finite(&format!("{path}.pivot.offset.x"), attachment.pivot.offset.x)?;
    check_finite(&format!("{path}.pivot.offset.y"), attachment.pivot.offset.y)?;
    check_finite(
        &format!("{path}.pivot.rotation_rad"),
        attachment.pivot.rotation_rad,
    )?;

    match &attachment.kind {
        AttachmentKind::Rect { size } => {
            check_positive_vec2(&format!("{path}.kind.size"), *size)?;
        }
        AttachmentKind::Circle { radius } => {
            check_finite(&format!("{path}.kind.radius"), *radius)?;
            if !(*radius > 0.0) {
                return Err(ValidationError::InvalidValue {
                    path: format!("{path}.kind.radius"),
                    message: "must be greater than zero".to_owned(),
                });
            }
        }
        AttachmentKind::Polygon { points } => {
            if points.len() < 3 {
                return Err(ValidationError::InvalidValue {
                    path: format!("{path}.kind.points"),
                    message: "polygon needs at least three points".to_owned(),
                });
            }
            for (i, point) in points.iter().enumerate() {
                check_vec2(&format!("{path}.kind.points[{i}]"), *point)?;
            }
        }
        AttachmentKind::Image {
            asset,
            region,
            size,
        } => {
            check_id("asset", asset.as_str())?;
            check_positive_vec2(&format!("{path}.kind.size"), *size)?;
            validate_image_region(&format!("{path}.kind.region"), *region)?;
        }
        AttachmentKind::Mesh {
            asset,
            region,
            vertices,
            uvs,
            triangles,
            bone_influences,
            bone_weight_locks,
            corrective_shapes,
        } => {
            require_version(version, &format!("{path}.kind"), "mesh attachment")?;
            check_id("asset", asset.as_str())?;
            validate_image_region(&format!("{path}.kind.region"), *region)?;
            if vertices.len() < 3 {
                return Err(ValidationError::InvalidValue {
                    path: format!("{path}.kind.vertices"),
                    message: "mesh needs at least three vertices".to_owned(),
                });
            }
            if vertices.len() > MAX_MESH_VERTICES {
                return Err(ValidationError::InvalidValue {
                    path: format!("{path}.kind.vertices"),
                    message: format!("mesh supports at most {MAX_MESH_VERTICES} vertices"),
                });
            }
            for (i, vertex) in vertices.iter().enumerate() {
                check_vec2(&format!("{path}.kind.vertices[{i}]"), *vertex)?;
            }
            if uvs.len() != vertices.len() {
                return Err(ValidationError::InvalidValue {
                    path: format!("{path}.kind.uvs"),
                    message: "mesh needs exactly one uv per vertex".to_owned(),
                });
            }
            for (i, uv) in uvs.iter().enumerate() {
                check_unit_uv(&format!("{path}.kind.uvs[{i}]"), *uv)?;
            }
            if triangles.is_empty() {
                return Err(ValidationError::InvalidValue {
                    path: format!("{path}.kind.triangles"),
                    message: "mesh needs at least one triangle".to_owned(),
                });
            }
            for (i, triangle) in triangles.iter().enumerate() {
                validate_triangle(&format!("{path}.kind.triangles[{i}]"), *triangle, vertices)?;
            }
            validate_mesh_bone_influences(
                &format!("{path}.kind.bone_influences"),
                bone_influences,
                vertices.len(),
                node_ids,
            )?;
            validate_mesh_weight_locks(
                &format!("{path}.kind.bone_weight_locks"),
                bone_weight_locks,
                bone_influences,
                vertices.len(),
                node_ids,
            )?;
            validate_mesh_corrective_shapes(
                &format!("{path}.kind.corrective_shapes"),
                corrective_shapes,
                vertices.len(),
                node_ids,
            )?;
        }
        AttachmentKind::LinkedMesh {
            source,
            asset,
            region,
        } => {
            require_version_at(
                version,
                SCHEMA_VERSION_V3,
                &format!("{path}.kind"),
                "linked mesh attachment",
            )?;
            check_id("attachment", source.as_str())?;
            check_id("asset", asset.as_str())?;
            validate_image_region(&format!("{path}.kind.region"), *region)?;
        }
    }
    Ok(())
}

/// Validate optional per-bone mesh weights. An empty list keeps the mesh
/// unweighted. A non-empty list must name distinct existing skeleton bones and
/// carry one finite weight in `0..=1` per mesh vertex, normalized to sum to 1
/// at every vertex.
fn validate_mesh_bone_influences(
    path: &str,
    influences: &[MeshBoneInfluence],
    vertex_count: usize,
    node_ids: &HashSet<&str>,
) -> Result<(), ValidationError> {
    if influences.is_empty() {
        return Ok(());
    }
    let mut bones = HashSet::new();
    for (i, influence) in influences.iter().enumerate() {
        let item_path = format!("{path}[{i}]");
        let bone_path = format!("{item_path}.bone");
        check_reference(
            "node",
            &bone_path,
            influence.bone.as_str(),
            node_ids.contains(influence.bone.as_str()),
        )?;
        if !bones.insert(influence.bone.as_str()) {
            return Err(ValidationError::DuplicateReference {
                kind: "node",
                path: bone_path,
                target: influence.bone.0.clone(),
            });
        }
        if influence.weights.len() != vertex_count {
            return Err(ValidationError::InvalidValue {
                path: format!("{item_path}.weights"),
                message: "mesh bone influence needs exactly one weight per vertex".to_owned(),
            });
        }
        for (vertex, weight) in influence.weights.iter().enumerate() {
            let weight_path = format!("{item_path}.weights[{vertex}]");
            check_finite(&weight_path, *weight)?;
            if !(0.0..=1.0).contains(weight) {
                return Err(ValidationError::InvalidValue {
                    path: weight_path,
                    message: "mesh bone influence weight must be within 0..=1".to_owned(),
                });
            }
        }
    }
    for vertex in 0..vertex_count {
        let total: f64 = influences
            .iter()
            .map(|influence| influence.weights[vertex])
            .sum();
        if !total.is_finite() || (total - 1.0).abs() > MESH_BONE_INFLUENCE_SUM_TOLERANCE {
            return Err(ValidationError::InvalidValue {
                path: path.to_owned(),
                message: format!("mesh bone influence weights for vertex {vertex} must sum to 1"),
            });
        }
    }
    Ok(())
}

/// Validate optional persistent mesh weight locks.
///
/// An empty list means the mesh has no locks. Every lock must name an existing
/// skeleton node that already owns a `bone_influences` row, must appear at most
/// once, and must list unique, strictly increasing, in-range vertex indices.
/// The locked value is implicit: it is the current weight of that bone at that
/// vertex, so no separate value needs validating.
fn validate_mesh_weight_locks(
    path: &str,
    locks: &[MeshBoneWeightLock],
    influences: &[MeshBoneInfluence],
    vertex_count: usize,
    node_ids: &HashSet<&str>,
) -> Result<(), ValidationError> {
    if locks.is_empty() {
        return Ok(());
    }
    let influence_bones: HashSet<&str> = influences
        .iter()
        .map(|influence| influence.bone.as_str())
        .collect();
    let mut bones = HashSet::new();
    for (i, lock) in locks.iter().enumerate() {
        let item_path = format!("{path}[{i}]");
        let bone_path = format!("{item_path}.bone");
        check_reference(
            "node",
            &bone_path,
            lock.bone.as_str(),
            node_ids.contains(lock.bone.as_str()),
        )?;
        if !influence_bones.contains(lock.bone.as_str()) {
            return Err(ValidationError::InvalidValue {
                path: bone_path,
                message: format!(
                    "mesh weight lock bone {} has no bone_influences row",
                    lock.bone.as_str()
                ),
            });
        }
        if !bones.insert(lock.bone.as_str()) {
            return Err(ValidationError::DuplicateReference {
                kind: "node",
                path: bone_path,
                target: lock.bone.0.clone(),
            });
        }
        if lock.vertices.is_empty() {
            return Err(ValidationError::InvalidValue {
                path: format!("{item_path}.vertices"),
                message: "mesh weight lock needs at least one vertex".to_owned(),
            });
        }
        let mut previous = None;
        for (column, vertex) in lock.vertices.iter().enumerate() {
            let vertex_path = format!("{item_path}.vertices[{column}]");
            if usize::try_from(*vertex).map_or(true, |index| index >= vertex_count) {
                return Err(ValidationError::InvalidValue {
                    path: vertex_path,
                    message: format!(
                        "mesh weight lock vertex {vertex} is out of range for {vertex_count} vertices"
                    ),
                });
            }
            if previous.is_some_and(|last| *vertex <= last) {
                return Err(ValidationError::InvalidValue {
                    path: vertex_path,
                    message: "mesh weight lock vertices must be unique and strictly increasing"
                        .to_owned(),
                });
            }
            previous = Some(*vertex);
        }
    }
    Ok(())
}

/// Validate the optional `[x, y, width, height]` source-pixel region shared by
/// image and mesh attachments.
fn validate_image_region(path: &str, region: Option<[u16; 4]>) -> Result<(), ValidationError> {
    if let Some([_, _, width, height]) = region {
        if width == 0 || height == 0 {
            return Err(ValidationError::InvalidValue {
                path: path.to_owned(),
                message: "region width and height must be greater than zero".to_owned(),
            });
        }
    }
    Ok(())
}

/// Validate one normalized mesh texture coordinate: finite and within `0..=1`.
fn check_unit_uv(path: &str, uv: Vec2) -> Result<(), ValidationError> {
    check_vec2(path, uv)?;
    if (0.0..=1.0).contains(&uv.x) && (0.0..=1.0).contains(&uv.y) {
        Ok(())
    } else {
        Err(ValidationError::InvalidValue {
            path: path.to_owned(),
            message: "uv components must be normalized within 0..=1".to_owned(),
        })
    }
}

/// Validate one mesh triangle: indices must reference distinct known vertices
/// and describe a counter-clockwise triangle with positive finite signed area.
///
/// The signed area is computed from coordinates relative to the first vertex
/// in `f64`, then the edge vectors are scaled by their largest component
/// before forming the cross product. This avoids the cancellation of a direct
/// shoelace formula and keeps the intermediate products finite. Collinear or
/// coincident vertices (zero area), clockwise winding (negative area) and
/// non-finite areas (overflow from huge coordinates) are rejected.
fn validate_triangle(
    path: &str,
    triangle: [u16; 3],
    vertices: &[Vec2],
) -> Result<(), ValidationError> {
    let vertex_count = vertices.len();
    for index in triangle {
        if usize::from(index) >= vertex_count {
            return Err(ValidationError::InvalidValue {
                path: path.to_owned(),
                message: format!("triangle index {index} is out of range"),
            });
        }
    }
    if triangle[0] == triangle[1] || triangle[1] == triangle[2] || triangle[0] == triangle[2] {
        return Err(ValidationError::InvalidValue {
            path: path.to_owned(),
            message: "triangle indices must be distinct".to_owned(),
        });
    }

    let a = vertices[usize::from(triangle[0])];
    let b = vertices[usize::from(triangle[1])];
    let c = vertices[usize::from(triangle[2])];
    let ab_x = b.x - a.x;
    let ab_y = b.y - a.y;
    let ac_x = c.x - a.x;
    let ac_y = c.y - a.y;
    let scale = ab_x.abs().max(ab_y.abs()).max(ac_x.abs()).max(ac_y.abs());
    if !scale.is_finite() {
        return Err(ValidationError::InvalidValue {
            path: path.to_owned(),
            message: "triangle signed area must be finite".to_owned(),
        });
    }
    if scale == 0.0 {
        return Err(ValidationError::InvalidValue {
            path: path.to_owned(),
            message: "triangle vertices must not be collinear or coincident".to_owned(),
        });
    }
    let cross = (ab_x / scale) * (ac_y / scale) - (ab_y / scale) * (ac_x / scale);
    let signed_area = 0.5 * cross * scale * scale;
    if !signed_area.is_finite() {
        return Err(ValidationError::InvalidValue {
            path: path.to_owned(),
            message: "triangle signed area must be finite".to_owned(),
        });
    }
    if signed_area == 0.0 {
        return Err(ValidationError::InvalidValue {
            path: path.to_owned(),
            message: "triangle vertices must not be collinear or coincident".to_owned(),
        });
    }
    if signed_area < 0.0 {
        return Err(ValidationError::InvalidValue {
            path: path.to_owned(),
            message: "triangle must be counter-clockwise".to_owned(),
        });
    }
    Ok(())
}

struct SkinSummary {
    attachment_slots: HashMap<String, String>,
    /// Ordered geometry of every attachment whose kind is `mesh`, keyed by
    /// attachment id. Clip deform tracks record their own binding; comparing it
    /// with this copy detects reordered or replaced vertices and reordered
    /// triangles even when the counts still match.
    mesh_geometries: HashMap<String, MeshGeometryBinding>,
    default_skin_attachments: HashSet<(String, String)>,
}

fn validate_skins<'a>(
    doc: &'a AnimDocument,
    slot_ids: &HashSet<&str>,
    node_ids: &HashSet<&str>,
) -> Result<SkinSummary, ValidationError> {
    let mut skin_seen = HashSet::new();
    let mut skin_ids = HashSet::new();
    let mut attachment_ids = HashSet::new();
    let mut attachment_slots: HashMap<String, String> = HashMap::new();
    let mut attachment_kinds: HashMap<String, &'a AttachmentKind> = HashMap::new();
    let mut linked_meshes: Vec<(String, &'a AttachmentId, &'a str)> = Vec::new();
    let mut mesh_geometries: HashMap<String, MeshGeometryBinding> = HashMap::new();
    let mut default_skin_attachments: HashSet<(String, String)> = HashSet::new();

    for (i, skin) in doc.skins.iter().enumerate() {
        validate_skin_header(skin, i, &mut skin_seen, &mut skin_ids)?;

        let mut slot_seen = HashSet::new();
        for (j, slot_skin) in skin.slots.iter().enumerate() {
            let path = format!("skins[{i}].slots[{j}]");
            check_reference(
                "slot",
                &format!("{path}.slot"),
                slot_skin.slot.as_str(),
                slot_ids.contains(slot_skin.slot.as_str()),
            )?;
            if !slot_seen.insert(slot_skin.slot.as_str()) {
                return Err(ValidationError::DuplicateReference {
                    kind: "slot",
                    path: path.clone(),
                    target: slot_skin.slot.0.clone(),
                });
            }
            for (k, attachment) in slot_skin.attachments.iter().enumerate() {
                let item_path = format!("{path}.attachments[{k}]");
                validate_attachment(attachment, &item_path, doc.schema_version, node_ids)?;
                check_unique("attachment", &mut attachment_ids, attachment.id.as_str())?;
                attachment_slots.insert(attachment.id.0.clone(), slot_skin.slot.0.clone());
                attachment_kinds.insert(attachment.id.0.clone(), &attachment.kind);
                if let AttachmentKind::LinkedMesh { source, .. } = &attachment.kind {
                    linked_meshes.push((
                        format!("{item_path}.kind.source"),
                        source,
                        slot_skin.slot.as_str(),
                    ));
                }
                if let AttachmentKind::Mesh {
                    vertices,
                    triangles,
                    ..
                } = &attachment.kind
                {
                    mesh_geometries.insert(
                        attachment.id.0.clone(),
                        MeshGeometryBinding {
                            vertices: vertices.clone(),
                            triangles: triangles.clone(),
                        },
                    );
                }
                if skin.id == doc.default_skin {
                    default_skin_attachments
                        .insert((slot_skin.slot.0.clone(), attachment.id.0.clone()));
                }
            }
        }
    }

    check_reference(
        "skin",
        "default_skin",
        doc.default_skin.as_str(),
        skin_ids.contains(doc.default_skin.as_str()),
    )?;

    validate_linked_mesh_sources(&linked_meshes, &attachment_slots, &attachment_kinds)?;

    Ok(SkinSummary {
        attachment_slots,
        mesh_geometries,
        default_skin_attachments,
    })
}

/// Resolve every linked mesh one hop to its source attachment.
///
/// A linked mesh must name an existing attachment, that attachment must be a
/// concrete `mesh` (so links to links, which would be recursive, and links to
/// other kinds are rejected) and it must be owned by the same slot as the link.
fn validate_linked_mesh_sources(
    linked_meshes: &[(String, &AttachmentId, &str)],
    attachment_slots: &HashMap<String, String>,
    attachment_kinds: &HashMap<String, &AttachmentKind>,
) -> Result<(), ValidationError> {
    for (path, source, own_slot) in linked_meshes {
        let Some(kind) = attachment_kinds.get(source.as_str()) else {
            return Err(ValidationError::UnknownReference {
                kind: "mesh attachment",
                from: path.clone(),
                target: source.0.clone(),
            });
        };
        if !matches!(kind, AttachmentKind::Mesh { .. }) {
            return Err(ValidationError::InvalidValue {
                path: path.clone(),
                message: "linked mesh source must be a concrete mesh attachment".to_owned(),
            });
        }
        if attachment_slots.get(source.as_str()).map(String::as_str) != Some(*own_slot) {
            return Err(ValidationError::InvalidValue {
                path: path.clone(),
                message: "linked mesh source must belong to the same slot".to_owned(),
            });
        }
    }
    Ok(())
}

fn validate_skin_header<'a>(
    skin: &'a Skin,
    i: usize,
    seen: &mut HashSet<String>,
    ids: &mut HashSet<&'a str>,
) -> Result<(), ValidationError> {
    let _ = i;
    check_id("skin", skin.id.as_str())?;
    check_unique("skin", seen, skin.id.as_str())?;
    ids.insert(skin.id.as_str());
    Ok(())
}

fn validate_slot_defaults(
    doc: &AnimDocument,
    summary: &SkinSummary,
) -> Result<(), ValidationError> {
    for (i, slot) in doc.slots.iter().enumerate() {
        let Some(default_attachment) = &slot.default_attachment else {
            continue;
        };
        let path = format!("slots[{i}].default_attachment");
        let owner = summary.attachment_slots.get(default_attachment.as_str());
        if owner != Some(&slot.id.0) {
            return Err(ValidationError::UnknownReference {
                kind: "attachment of this slot",
                from: path,
                target: default_attachment.0.clone(),
            });
        }
        if !summary
            .default_skin_attachments
            .contains(&(slot.id.0.clone(), default_attachment.0.clone()))
        {
            return Err(ValidationError::UnknownReference {
                kind: "default-skin attachment",
                from: path,
                target: default_attachment.0.clone(),
            });
        }
    }
    Ok(())
}

fn validate_constraints(
    doc: &AnimDocument,
    version: u32,
    node_ids: &HashSet<&str>,
    parents: &HashMap<&str, Option<&str>>,
    max_clip_duration: Option<f64>,
) -> Result<HashSet<String>, ValidationError> {
    let mut seen = HashSet::new();
    for (i, constraint) in doc.constraints.iter().enumerate() {
        validate_constraint(
            constraint,
            i,
            version,
            node_ids,
            parents,
            max_clip_duration,
            &mut seen,
        )?;
    }
    validate_parameter_driver_graph(doc)?;
    Ok(seen)
}

/// Label one parameter for driver diagnostics, e.g. `arm.rotation`.
fn parameter_label(node: &NodeId, channel: ParameterChannel) -> String {
    format!("{}.{}", node.as_str(), channel.as_str())
}

/// Reject a `parameter_driver` graph that sampling could not evaluate in one
/// dependency-ordered pass.
///
/// Two rules keep the evaluation total and deterministic without iterating: a
/// parameter has at most one writer, so the result never depends on entry
/// order, and the writer-of-driver edges form a cycle-free chain, so a
/// topological order exists. Both failures name the parameters involved.
fn validate_parameter_driver_graph(doc: &AnimDocument) -> Result<(), ValidationError> {
    let mut writers: HashMap<(String, ParameterChannel), usize> = HashMap::new();
    for (i, constraint) in doc.constraints.iter().enumerate() {
        if let ConstraintKind::ParameterDriver {
            target,
            target_channel,
            ..
        } = &constraint.kind
        {
            let key = (target.0.clone(), *target_channel);
            if let Some(first) = writers.insert(key, i) {
                return Err(ValidationError::InvalidValue {
                    path: format!("constraints[{i}].kind.target_channel"),
                    message: format!(
                        "parameter_driver target {} is already driven by constraints[{first}]; each parameter may have exactly one driver",
                        parameter_label(target, *target_channel)
                    ),
                });
            }
        }
    }
    // Walk each writer chain once. `settled` memoizes chain prefixes already
    // proven acyclic, so the total work stays linear in the entry count.
    let mut settled: HashSet<usize> = HashSet::new();
    for start in 0..doc.constraints.len() {
        if settled.contains(&start) {
            continue;
        }
        let mut order: Vec<usize> = Vec::new();
        let mut position: HashMap<usize, usize> = HashMap::new();
        let mut cursor = Some(start);
        while let Some(index) = cursor {
            if settled.contains(&index) {
                break;
            }
            if let Some(&first) = position.get(&index) {
                let mut cycle: Vec<String> = order[first..]
                    .iter()
                    .map(|entry| driver_target_label(&doc.constraints[*entry].kind))
                    .collect();
                cycle.push(driver_target_label(&doc.constraints[index].kind));
                return Err(ValidationError::InvalidValue {
                    path: format!("constraints[{index}].kind.driver"),
                    message: format!(
                        "parameter_driver dependencies form a cycle: {}; break the loop by driving one link from a different parameter",
                        cycle.join(" -> ")
                    ),
                });
            }
            position.insert(index, order.len());
            order.push(index);
            cursor = driver_source(doc, &writers, index);
        }
        settled.extend(order);
    }
    Ok(())
}

/// The entry that writes this entry's driver parameter, if any.
fn driver_source(
    doc: &AnimDocument,
    writers: &HashMap<(String, ParameterChannel), usize>,
    index: usize,
) -> Option<usize> {
    let ConstraintKind::ParameterDriver {
        driver,
        driver_channel,
        ..
    } = &doc.constraints[index].kind
    else {
        return None;
    };
    writers.get(&(driver.0.clone(), *driver_channel)).copied()
}

/// `driver -> target` label pair used in cycle messages.
fn driver_target_label(kind: &ConstraintKind) -> String {
    match kind {
        ConstraintKind::ParameterDriver {
            driver,
            driver_channel,
            target,
            target_channel,
            ..
        } => format!(
            "{} -> {}",
            parameter_label(driver, *driver_channel),
            parameter_label(target, *target_channel)
        ),
        _ => "<non-driver>".to_owned(),
    }
}

fn validate_constraint<'a>(
    constraint: &'a Constraint,
    i: usize,
    version: u32,
    node_ids: &HashSet<&str>,
    parents: &HashMap<&str, Option<&str>>,
    max_clip_duration: Option<f64>,
    seen: &mut HashSet<String>,
) -> Result<(), ValidationError> {
    let path = format!("constraints[{i}]");
    check_id("constraint", constraint.id.as_str())?;
    check_unique("constraint", seen, constraint.id.as_str())?;
    check_finite(&format!("{path}.blend"), constraint.blend)?;
    if !(0.0..=1.0).contains(&constraint.blend) {
        return Err(ValidationError::InvalidValue {
            path: format!("{path}.blend"),
            message: "must be within 0..=1".to_owned(),
        });
    }

    match &constraint.kind {
        ConstraintKind::Ik {
            chain,
            target,
            iterations,
            tolerance,
            pole,
        } => {
            if chain.is_empty() {
                return Err(ValidationError::EmptyCollection {
                    path: format!("{path}.kind.chain"),
                });
            }
            if *iterations == 0 || *iterations > 1024 {
                return Err(ValidationError::InvalidValue {
                    path: format!("{path}.kind.iterations"),
                    message: "must be within 1..=1024".to_owned(),
                });
            }
            check_finite(&format!("{path}.kind.tolerance"), *tolerance)?;
            if !(*tolerance > 0.0) {
                return Err(ValidationError::InvalidValue {
                    path: format!("{path}.kind.tolerance"),
                    message: "must be greater than zero".to_owned(),
                });
            }
            if let Some(pole) = pole {
                check_vec2(&format!("{path}.kind.pole"), *pole)?;
            }
            let mut chain_seen = HashSet::new();
            for (j, node) in chain.iter().enumerate() {
                let item_path = format!("{path}.kind.chain[{j}]");
                check_reference(
                    "node",
                    &item_path,
                    node.as_str(),
                    node_ids.contains(node.as_str()),
                )?;
                if !chain_seen.insert(node.as_str()) {
                    return Err(ValidationError::DuplicateReference {
                        kind: "node",
                        path: item_path,
                        target: node.0.clone(),
                    });
                }
            }
            check_reference(
                "node",
                &format!("{path}.kind.target"),
                target.as_str(),
                node_ids.contains(target.as_str()),
            )?;
        }
        ConstraintKind::Transform {
            node,
            target,
            offset,
            ..
        } => {
            check_reference(
                "node",
                &format!("{path}.kind.node"),
                node.as_str(),
                node_ids.contains(node.as_str()),
            )?;
            check_reference(
                "node",
                &format!("{path}.kind.target"),
                target.as_str(),
                node_ids.contains(target.as_str()),
            )?;
            if node == target {
                return Err(ValidationError::InvalidValue {
                    path: format!("{path}.kind.target"),
                    message: "transform constraint cannot target itself".to_owned(),
                });
            }
            check_transform(&format!("{path}.kind.offset"), *offset)?;
        }
        ConstraintKind::LookAt {
            node,
            target,
            offset_rad,
            max_angle_rad,
        } => {
            require_version(version, &format!("{path}.kind"), "look_at constraint")?;
            check_reference(
                "node",
                &format!("{path}.kind.node"),
                node.as_str(),
                node_ids.contains(node.as_str()),
            )?;
            check_vec2(&format!("{path}.kind.target"), *target)?;
            check_finite(&format!("{path}.kind.offset_rad"), *offset_rad)?;
            if let Some(max_angle_rad) = max_angle_rad {
                check_finite(&format!("{path}.kind.max_angle_rad"), *max_angle_rad)?;
                if !(*max_angle_rad > 0.0) {
                    return Err(ValidationError::InvalidValue {
                        path: format!("{path}.kind.max_angle_rad"),
                        message: "must be greater than zero".to_owned(),
                    });
                }
            }
        }
        ConstraintKind::RotationLimit {
            node,
            min_rad,
            max_rad,
        } => {
            require_version(
                version,
                &format!("{path}.kind"),
                "rotation_limit constraint",
            )?;
            check_reference(
                "node",
                &format!("{path}.kind.node"),
                node.as_str(),
                node_ids.contains(node.as_str()),
            )?;
            check_finite(&format!("{path}.kind.min_rad"), *min_rad)?;
            check_finite(&format!("{path}.kind.max_rad"), *max_rad)?;
            if min_rad > max_rad {
                return Err(ValidationError::InvalidValue {
                    path: format!("{path}.kind.min_rad"),
                    message: "must not be greater than max_rad".to_owned(),
                });
            }
            if max_rad - min_rad > TAU {
                return Err(ValidationError::InvalidValue {
                    path: format!("{path}.kind.max_rad"),
                    message: "rotation limit range must not exceed one full turn".to_owned(),
                });
            }
        }
        ConstraintKind::SpringBone {
            node,
            stiffness,
            damping,
            mass,
            gravity,
            max_offset,
            history,
        } => {
            require_version(version, &format!("{path}.kind"), "spring_bone constraint")?;
            check_reference(
                "node",
                &format!("{path}.kind.node"),
                node.as_str(),
                node_ids.contains(node.as_str()),
            )?;
            check_finite(&format!("{path}.kind.stiffness"), *stiffness)?;
            if !(*stiffness >= 0.0) {
                return Err(ValidationError::InvalidValue {
                    path: format!("{path}.kind.stiffness"),
                    message: "must not be negative".to_owned(),
                });
            }
            check_finite(&format!("{path}.kind.damping"), *damping)?;
            if !(0.0..=1.0).contains(damping) {
                return Err(ValidationError::InvalidValue {
                    path: format!("{path}.kind.damping"),
                    message: "must be within 0..=1".to_owned(),
                });
            }
            // Point mass in kilograms: finite and strictly positive. There is
            // no upper bound; the solver's fixed-step bound and velocity clamp
            // keep any positive mass finite.
            check_finite(&format!("{path}.kind.mass"), *mass)?;
            if !(*mass > 0.0) {
                return Err(ValidationError::InvalidValue {
                    path: format!("{path}.kind.mass"),
                    message: "must be greater than zero".to_owned(),
                });
            }
            check_vec2(&format!("{path}.kind.gravity"), *gravity)?;
            check_finite(&format!("{path}.kind.max_offset"), *max_offset)?;
            if !(*max_offset > 0.0) {
                return Err(ValidationError::InvalidValue {
                    path: format!("{path}.kind.max_offset"),
                    message: "must be greater than zero".to_owned(),
                });
            }
            validate_spring_history(&format!("{path}.kind.history"), history)?;
        }
        ConstraintKind::FootLock {
            node,
            anchor,
            windows,
        } => {
            require_version(version, &format!("{path}.kind"), "foot_lock constraint")?;
            check_reference(
                "node",
                &format!("{path}.kind.node"),
                node.as_str(),
                node_ids.contains(node.as_str()),
            )?;
            check_vec2(&format!("{path}.kind.anchor"), *anchor)?;
            if windows.is_empty() {
                return Err(ValidationError::EmptyCollection {
                    path: format!("{path}.kind.windows"),
                });
            }
            let mut previous_end: Option<f64> = None;
            for (j, window) in windows.iter().enumerate() {
                let window_path = format!("{path}.kind.windows[{j}]");
                validate_foot_lock_window(window, &window_path, max_clip_duration, previous_end)?;
                previous_end = Some(window.end_s);
            }
        }
        ConstraintKind::TwoBoneIk {
            root,
            mid,
            tip,
            target,
            pole,
            stretch_limit,
            squash_limit,
        } => {
            require_version(version, &format!("{path}.kind"), "two_bone_ik constraint")?;
            for (field, node) in [
                ("root", root),
                ("mid", mid),
                ("tip", tip),
                ("target", target),
            ] {
                check_reference(
                    "node",
                    &format!("{path}.kind.{field}"),
                    node.as_str(),
                    node_ids.contains(node.as_str()),
                )?;
            }
            if root == mid || mid == tip || root == tip {
                return Err(ValidationError::InvalidValue {
                    path: format!("{path}.kind"),
                    message: "two_bone_ik root, mid and tip must be distinct nodes".to_owned(),
                });
            }
            if target == root || target == mid || target == tip {
                return Err(ValidationError::InvalidValue {
                    path: format!("{path}.kind.target"),
                    message: "two_bone_ik target must not be part of the solved chain".to_owned(),
                });
            }
            let mid_parent = parents.get(mid.as_str()).copied().flatten();
            if mid_parent != Some(root.as_str()) {
                return Err(ValidationError::InvalidValue {
                    path: format!("{path}.kind.mid"),
                    message: "two_bone_ik mid must be the direct child of root".to_owned(),
                });
            }
            let tip_parent = parents.get(tip.as_str()).copied().flatten();
            if tip_parent != Some(mid.as_str()) {
                return Err(ValidationError::InvalidValue {
                    path: format!("{path}.kind.tip"),
                    message: "two_bone_ik tip must be the direct child of mid".to_owned(),
                });
            }
            if let Some(pole) = pole {
                check_vec2(&format!("{path}.kind.pole"), *pole)?;
            }
            if let Some(limit) = stretch_limit {
                check_finite(&format!("{path}.kind.stretch_limit"), *limit)?;
                if *limit < 0.0 {
                    return Err(ValidationError::InvalidValue {
                        path: format!("{path}.kind.stretch_limit"),
                        message: "two_bone_ik stretch_limit must be non-negative".to_owned(),
                    });
                }
            }
            if let Some(limit) = squash_limit {
                check_finite(&format!("{path}.kind.squash_limit"), *limit)?;
                if !(0.0..1.0).contains(limit) {
                    return Err(ValidationError::InvalidValue {
                        path: format!("{path}.kind.squash_limit"),
                        message: "two_bone_ik squash_limit must be within 0..1".to_owned(),
                    });
                }
            }
        }
        ConstraintKind::CopyTransform {
            source,
            target,
            coefficients,
        } => {
            require_version(
                version,
                &format!("{path}.kind"),
                "copy_transform constraint",
            )?;
            check_reference(
                "node",
                &format!("{path}.kind.source"),
                source.as_str(),
                node_ids.contains(source.as_str()),
            )?;
            check_reference(
                "node",
                &format!("{path}.kind.target"),
                target.as_str(),
                node_ids.contains(target.as_str()),
            )?;
            if source == target {
                return Err(ValidationError::InvalidValue {
                    path: format!("{path}.kind.target"),
                    message: "copy_transform source and target must differ".to_owned(),
                });
            }
            validate_copy_coefficients(coefficients, &format!("{path}.kind.coefficients"))?;
        }
        ConstraintKind::BonePath {
            chain,
            path: spec,
            spacing,
            start,
            mode: _,
        } => {
            require_version(version, &format!("{path}.kind"), "bone_path constraint")?;
            validate_bone_path_chain(chain, node_ids, parents, &format!("{path}.kind.chain"))?;
            check_finite(&format!("{path}.kind.spacing"), *spacing)?;
            if !(*spacing > 0.0) {
                return Err(ValidationError::InvalidValue {
                    path: format!("{path}.kind.spacing"),
                    message: "must be greater than zero".to_owned(),
                });
            }
            check_finite(&format!("{path}.kind.start"), *start)?;
            validate_path_spec(spec, &format!("{path}.kind.path"))?;
        }
        ConstraintKind::WeightedPath {
            chain,
            path: spec,
            spacing,
            start,
            mode: _,
        } => {
            require_version_at(
                version,
                SCHEMA_VERSION_V6,
                &format!("{path}.kind"),
                "weighted_path constraint",
            )?;
            validate_bone_path_chain(chain, node_ids, parents, &format!("{path}.kind.chain"))?;
            check_finite(&format!("{path}.kind.spacing"), *spacing)?;
            if !(*spacing > 0.0) {
                return Err(ValidationError::InvalidValue {
                    path: format!("{path}.kind.spacing"),
                    message: "must be greater than zero".to_owned(),
                });
            }
            check_finite(&format!("{path}.kind.start"), *start)?;
            validate_weighted_path_spec(spec, node_ids, &format!("{path}.kind.path"))?;
            validate_weighted_path_cycles(chain, spec, parents, &format!("{path}.kind.path"))?;
        }
        ConstraintKind::ParameterDriver {
            driver,
            driver_channel,
            driver_from,
            driver_to,
            target,
            target_channel,
            target_from,
            target_to,
        } => {
            require_version_at(
                version,
                SCHEMA_VERSION_V3,
                &format!("{path}.kind"),
                "parameter_driver constraint",
            )?;
            check_reference(
                "node",
                &format!("{path}.kind.driver"),
                driver.as_str(),
                node_ids.contains(driver.as_str()),
            )?;
            check_reference(
                "node",
                &format!("{path}.kind.target"),
                target.as_str(),
                node_ids.contains(target.as_str()),
            )?;
            if driver == target && driver_channel == target_channel {
                return Err(ValidationError::InvalidValue {
                    path: format!("{path}.kind.target_channel"),
                    message: format!(
                        "parameter_driver cannot drive itself: driver and target are both {}",
                        parameter_label(driver, *driver_channel)
                    ),
                });
            }
            for (field, value) in [
                ("driver_from", driver_from),
                ("driver_to", driver_to),
                ("target_from", target_from),
                ("target_to", target_to),
            ] {
                check_finite(&format!("{path}.kind.{field}"), *value)?;
            }
            if driver_from == driver_to {
                return Err(ValidationError::InvalidValue {
                    path: format!("{path}.kind.driver_to"),
                    message: format!(
                        "parameter_driver driver_to must differ from driver_from (both {driver_from}); the mapping range would be empty"
                    ),
                });
            }
        }
    }
    Ok(())
}

/// Validate a root-to-tip `bone_path` chain against the skeleton.
///
/// The chain must be non-empty, bounded, free of duplicates and contiguous:
/// every node after the first must be the direct child of its predecessor. The
/// first node may sit under any parent, including an unrelated transformed one.
fn validate_bone_path_chain(
    chain: &[NodeId],
    node_ids: &HashSet<&str>,
    parents: &HashMap<&str, Option<&str>>,
    path: &str,
) -> Result<(), ValidationError> {
    if chain.is_empty() {
        return Err(ValidationError::EmptyCollection {
            path: path.to_owned(),
        });
    }
    if chain.len() > MAX_BONE_PATH_CHAIN {
        return Err(ValidationError::InvalidValue {
            path: path.to_owned(),
            message: format!(
                "holds {} nodes but at most {MAX_BONE_PATH_CHAIN} are supported",
                chain.len()
            ),
        });
    }
    let mut seen = HashSet::new();
    for (i, node) in chain.iter().enumerate() {
        let item_path = format!("{path}[{i}]");
        check_reference(
            "node",
            &item_path,
            node.as_str(),
            node_ids.contains(node.as_str()),
        )?;
        if !seen.insert(node.as_str()) {
            return Err(ValidationError::DuplicateReference {
                kind: "node",
                path: item_path,
                target: node.0.clone(),
            });
        }
        if i > 0 {
            let previous = &chain[i - 1];
            let actual = parents.get(node.as_str()).copied().flatten();
            if actual != Some(previous.as_str()) {
                return Err(ValidationError::InvalidValue {
                    path: item_path,
                    message: format!(
                        "bone_path chain must be contiguous parent-to-child root-to-tip; {:?} is not a child of {previous:?}",
                        node.as_str()
                    ),
                });
            }
        }
    }
    Ok(())
}

/// Validate one authored path: finite points, bounded segments and no path
/// that collapses to a single point.
fn validate_path_spec(spec: &PathSpec, path: &str) -> Result<(), ValidationError> {
    check_vec2(&format!("{path}.start"), spec.start)?;
    if spec.segments.is_empty() {
        return Err(ValidationError::EmptyCollection {
            path: format!("{path}.segments"),
        });
    }
    if spec.segments.len() > MAX_PATH_SEGMENTS {
        return Err(ValidationError::InvalidValue {
            path: format!("{path}.segments"),
            message: format!(
                "holds {} segments but at most {MAX_PATH_SEGMENTS} are supported",
                spec.segments.len()
            ),
        });
    }
    for (i, segment) in spec.segments.iter().enumerate() {
        if !segment.is_finite() {
            return Err(ValidationError::InvalidNumber {
                path: format!("{path}.segments[{i}]"),
            });
        }
    }
    if !spec.moves() {
        return Err(ValidationError::InvalidValue {
            path: format!("{path}.segments"),
            message: "path collapses to a single point and has no direction".to_owned(),
        });
    }
    Ok(())
}

/// Validate one authored weighted path.
///
/// Every point and influence is checked: references must resolve, weights are
/// finite and strictly positive, weighted points normalize to one within
/// `MESH_BONE_INFLUENCE_SUM_TOLERANCE`, and the authored rest geometry is
/// finite, bounded and not collapsed to a single point.
fn validate_weighted_path_spec(
    spec: &WeightedPathSpec,
    node_ids: &HashSet<&str>,
    path: &str,
) -> Result<(), ValidationError> {
    check_vec2(&format!("{path}.start.point"), spec.start.point)?;
    if spec.segments.is_empty() {
        return Err(ValidationError::EmptyCollection {
            path: format!("{path}.segments"),
        });
    }
    if spec.segments.len() > MAX_PATH_SEGMENTS {
        return Err(ValidationError::InvalidValue {
            path: format!("{path}.segments"),
            message: format!(
                "holds {} segments but at most {MAX_PATH_SEGMENTS} are supported",
                spec.segments.len()
            ),
        });
    }
    for (i, segment) in spec.segments.iter().enumerate() {
        if !segment.is_finite() {
            return Err(ValidationError::InvalidNumber {
                path: format!("{path}.segments[{i}]"),
            });
        }
    }
    for (i, point) in spec.points().enumerate() {
        validate_weighted_path_point(
            point,
            node_ids,
            &format!("{path}.points[{i}]"),
        )?;
    }
    if !spec.moves() {
        return Err(ValidationError::InvalidValue {
            path: format!("{path}.segments"),
            message: "weighted path collapses to a single point and has no direction".to_owned(),
        });
    }
    Ok(())
}

/// Validate one weighted path point and its driver-bone influences.
fn validate_weighted_path_point(
    point: &crate::path::WeightedPathPoint,
    node_ids: &HashSet<&str>,
    path: &str,
) -> Result<(), ValidationError> {
    check_vec2(&format!("{path}.point"), point.point)?;
    if point.influences.len() > MAX_PATH_POINT_INFLUENCES {
        return Err(ValidationError::InvalidValue {
            path: format!("{path}.influences"),
            message: format!(
                "holds {} influences but at most {MAX_PATH_POINT_INFLUENCES} are supported",
                point.influences.len()
            ),
        });
    }
    if point.influences.is_empty() {
        return Ok(());
    }
    let mut bones = HashSet::new();
    for (i, influence) in point.influences.iter().enumerate() {
        let item_path = format!("{path}.influences[{i}]");
        let bone_path = format!("{item_path}.node");
        check_reference(
            "node",
            &bone_path,
            influence.node.as_str(),
            node_ids.contains(influence.node.as_str()),
        )?;
        if !bones.insert(influence.node.as_str()) {
            return Err(ValidationError::DuplicateReference {
                kind: "node",
                path: bone_path,
                target: influence.node.0.clone(),
            });
        }
        let weight_path = format!("{item_path}.weight");
        check_finite(&weight_path, influence.weight)?;
        if !(influence.weight > 0.0 && influence.weight <= 1.0) {
            return Err(ValidationError::InvalidValue {
                path: weight_path,
                message: "weighted path influence weight must be within 0..=1 and greater than zero".to_owned(),
            });
        }
    }
    let total: f64 = point.influences.iter().map(|entry| entry.weight).sum();
    if !total.is_finite() || (total - 1.0).abs() > MESH_BONE_INFLUENCE_SUM_TOLERANCE {
        return Err(ValidationError::InvalidValue {
            path: format!("{path}.influences"),
            message: "weighted path influence weights must sum to 1".to_owned(),
        });
    }
    Ok(())
}

/// Reject driver bones this constraint would write through the chain it places.
///
/// A weighted path evaluates its live curve before solving the chain, so a
/// driver that is a chain member or a descendant of one would read a pose this
/// same constraint writes. Walking each driver's ancestors against the chain
/// set rejects that cycle atomically during validation.
fn validate_weighted_path_cycles(
    chain: &[NodeId],
    spec: &WeightedPathSpec,
    parents: &HashMap<&str, Option<&str>>,
    path: &str,
) -> Result<(), ValidationError> {
    let chain_nodes: HashSet<&str> = chain.iter().map(NodeId::as_str).collect();
    for (i, point) in spec.points().enumerate() {
        for (j, influence) in point.influences.iter().enumerate() {
            let mut cursor = Some(influence.node.as_str());
            while let Some(node) = cursor {
                if chain_nodes.contains(node) {
                    return Err(ValidationError::InvalidValue {
                        path: format!("{path}.points[{i}].influences[{j}].node"),
                        message: format!(
                            "weighted path driver {:?} is a chain member or descendant of one; the live curve would depend on the pose this constraint writes",
                            influence.node.as_str()
                        ),
                    });
                }
                cursor = parents.get(node).copied().flatten();
            }
        }
    }
    Ok(())
}

fn validate_copy_coefficients(
    coefficients: &CopyCoefficients,
    path: &str,
) -> Result<(), ValidationError> {
    check_unit_coefficient(&format!("{path}.translation_x"), coefficients.translation_x)?;
    check_unit_coefficient(&format!("{path}.translation_y"), coefficients.translation_y)?;
    check_unit_coefficient(&format!("{path}.rotation"), coefficients.rotation)?;
    check_unit_coefficient(&format!("{path}.scale_x"), coefficients.scale_x)?;
    check_unit_coefficient(&format!("{path}.scale_y"), coefficients.scale_y)
}

fn validate_spring_history(path: &str, history: &SpringHistory) -> Result<(), ValidationError> {
    if !(MIN_SPRING_HISTORY_CAPACITY..=MAX_SPRING_HISTORY_CAPACITY).contains(&history.capacity) {
        return Err(ValidationError::InvalidValue {
            path: format!("{path}.capacity"),
            message: format!(
                "must be within {MIN_SPRING_HISTORY_CAPACITY}..={MAX_SPRING_HISTORY_CAPACITY}"
            ),
        });
    }
    if history.samples.len() > history.capacity as usize {
        return Err(ValidationError::InvalidValue {
            path: format!("{path}.samples"),
            message: format!(
                "holds {} samples but capacity is {}",
                history.samples.len(),
                history.capacity
            ),
        });
    }
    let mut previous: Option<f64> = None;
    for (i, sample) in history.samples.iter().enumerate() {
        let sample_path = format!("{path}.samples[{i}]");
        check_finite(&format!("{sample_path}.time_s"), sample.time_s)?;
        if sample.time_s < 0.0 {
            return Err(ValidationError::InvalidValue {
                path: format!("{sample_path}.time_s"),
                message: "must not be negative".to_owned(),
            });
        }
        if let Some(prev) = previous
            && sample.time_s <= prev
        {
            return Err(ValidationError::InvalidKeys {
                path: sample_path,
                message: "sample times must be strictly increasing".to_owned(),
            });
        }
        previous = Some(sample.time_s);
        check_vec2(&format!("{sample_path}.offset"), sample.offset)?;
        check_vec2(&format!("{sample_path}.velocity"), sample.velocity)?;
    }
    Ok(())
}

fn validate_foot_lock_window(
    window: &FootLockWindow,
    path: &str,
    max_clip_duration: Option<f64>,
    previous_end: Option<f64>,
) -> Result<(), ValidationError> {
    check_finite(&format!("{path}.start_s"), window.start_s)?;
    check_finite(&format!("{path}.end_s"), window.end_s)?;
    if window.start_s < 0.0 {
        return Err(ValidationError::InvalidValue {
            path: format!("{path}.start_s"),
            message: "must not be negative".to_owned(),
        });
    }
    if !(window.start_s < window.end_s) {
        return Err(ValidationError::InvalidValue {
            path: format!("{path}.end_s"),
            message: "must be greater than start_s".to_owned(),
        });
    }
    if let Some(previous_end) = previous_end
        && window.start_s < previous_end
    {
        return Err(ValidationError::InvalidKeys {
            path: format!("{path}.start_s"),
            message: "windows must be ordered and must not overlap".to_owned(),
        });
    }
    if let Some(max_clip_duration) = max_clip_duration
        && window.end_s > max_clip_duration
    {
        return Err(ValidationError::InvalidValue {
            path: format!("{path}.end_s"),
            message: format!("must be within the longest clip duration_s ({max_clip_duration})"),
        });
    }
    Ok(())
}

fn validate_time(time_s: f64, path: &str, duration_s: f64) -> Result<(), ValidationError> {
    check_finite(&format!("{path}.time_s"), time_s)?;
    if time_s < 0.0 || time_s > duration_s {
        return Err(ValidationError::InvalidValue {
            path: format!("{path}.time_s"),
            message: format!("must be within 0..={duration_s}"),
        });
    }
    Ok(())
}

fn validate_interpolation(path: &str, interpolation: Interpolation) -> Result<(), ValidationError> {
    if let Interpolation::CubicBezier { control1, control2 } = interpolation {
        check_vec2(&format!("{path}.control1"), control1)?;
        check_vec2(&format!("{path}.control2"), control2)?;
        if !(0.0..=1.0).contains(&control1.x) || !(0.0..=1.0).contains(&control2.x) {
            return Err(ValidationError::InvalidValue {
                path: format!("{path}.control1.x/control2.x"),
                message: "cubic Bezier control x coordinates must be within 0..=1".to_owned(),
            });
        }
    }
    Ok(())
}

fn validate_vec2_keys(
    keys: &[Vec2Key],
    path: &str,
    duration_s: f64,
) -> Result<(), ValidationError> {
    let mut previous: Option<f64> = None;
    for (i, key) in keys.iter().enumerate() {
        let key_path = format!("{path}[{i}]");
        validate_time(key.time_s, &key_path, duration_s)?;
        if let Some(prev) = previous {
            if key.time_s <= prev {
                return Err(ValidationError::InvalidKeys {
                    path: key_path,
                    message: "key times must be strictly increasing".to_owned(),
                });
            }
        }
        previous = Some(key.time_s);
        check_vec2(&format!("{key_path}.value"), key.value)?;
        validate_interpolation(&format!("{key_path}.interpolation"), key.interpolation)?;
    }
    Ok(())
}

fn validate_scalar_keys(
    keys: &[ScalarKey],
    path: &str,
    duration_s: f64,
) -> Result<(), ValidationError> {
    let mut previous: Option<f64> = None;
    for (i, key) in keys.iter().enumerate() {
        let key_path = format!("{path}[{i}]");
        validate_time(key.time_s, &key_path, duration_s)?;
        if let Some(prev) = previous {
            if key.time_s <= prev {
                return Err(ValidationError::InvalidKeys {
                    path: key_path,
                    message: "key times must be strictly increasing".to_owned(),
                });
            }
        }
        previous = Some(key.time_s);
        check_finite(&format!("{key_path}.value"), key.value)?;
        validate_interpolation(&format!("{key_path}.interpolation"), key.interpolation)?;
    }
    Ok(())
}

/// Validate one continuous slot tint track's keys: strictly increasing times
/// inside `0..=duration_s`, a unit-range color and a valid interpolation.
fn validate_slot_color_keys(
    keys: &[SlotColorKey],
    path: &str,
    duration_s: f64,
) -> Result<(), ValidationError> {
    let mut previous: Option<f64> = None;
    for (i, key) in keys.iter().enumerate() {
        let key_path = format!("{path}[{i}]");
        validate_time(key.time_s, &key_path, duration_s)?;
        if let Some(prev) = previous {
            if key.time_s <= prev {
                return Err(ValidationError::InvalidKeys {
                    path: key_path,
                    message: "key times must be strictly increasing".to_owned(),
                });
            }
        }
        previous = Some(key.time_s);
        validate_slot_color(&format!("{key_path}.color"), key.color)?;
        validate_interpolation(&format!("{key_path}.interpolation"), key.interpolation)?;
    }
    Ok(())
}


fn validate_influence_keys(
    keys: &[ScalarKey],
    path: &str,
    duration_s: f64,
) -> Result<(), ValidationError> {
    validate_scalar_keys(keys, path, duration_s)?;
    for (i, key) in keys.iter().enumerate() {
        if !(0.0..=1.0).contains(&key.value) {
            return Err(ValidationError::InvalidValue {
                path: format!("{path}[{i}].value"),
                message: "influence values must be within 0..=1".to_owned(),
            });
        }
    }
    Ok(())
}

/// Validate one keyed path `start` channel.
///
/// Times, finiteness and interpolation are the ordinary scalar-key rules. The
/// value is an arc length, so any finite value is accepted: an open path
/// clamps it to its endpoints and a closed path wraps it into `0..length` at
/// sampling time, which keeps moving a chain past either end meaningful.
fn validate_path_start_keys(
    keys: &[ScalarKey],
    path: &str,
    duration_s: f64,
) -> Result<(), ValidationError> {
    validate_scalar_keys(keys, path, duration_s)
}

/// Validate one keyed path `spacing` channel.
///
/// The constraint's constant spacing must be greater than zero so the chain
/// joints are strictly ordered, and a keyed spacing carries the same rule: a
/// zero or negative key would collapse or reverse the chain, so it is rejected
/// instead of sampled.
fn validate_path_spacing_keys(
    keys: &[ScalarKey],
    path: &str,
    duration_s: f64,
) -> Result<(), ValidationError> {
    validate_scalar_keys(keys, path, duration_s)?;
    for (i, key) in keys.iter().enumerate() {
        if !(key.value > 0.0) {
            return Err(ValidationError::InvalidValue {
                path: format!("{path}[{i}].value"),
                message: "path spacing keys must be greater than zero".to_owned(),
            });
        }
    }
    Ok(())
}


/// Validate one deformation track's topology binding against its live path.
///
/// The authored points must still be exactly the points the sparse indices were
/// authored against, in the same order and with the same wrap flag, so a track
/// never silently deforms a reordered or edited curve.
fn validate_path_topology_binding(
    binding: &PathTopologyBinding,
    points: &[Vec2],
    closed: bool,
    path: &str,
) -> Result<(), ValidationError> {
    if binding.closed != closed {
        return Err(ValidationError::InvalidValue {
            path: format!("{path}.closed"),
            message: "the path's closed flag changed since the deformation track was authored"
                .to_owned(),
        });
    }
    if binding.points.len() != points.len() {
        return Err(ValidationError::InvalidValue {
            path: format!("{path}.points"),
            message: format!(
                "binds {} points but the path has {}",
                binding.points.len(),
                points.len()
            ),
        });
    }
    for (i, (bound, authored)) in binding.points.iter().zip(points).enumerate() {
        check_vec2(&format!("{path}.points[{i}]"), *bound)?;
        if bound != authored {
            return Err(ValidationError::InvalidValue {
                path: format!("{path}.points[{i}]"),
                message:
                    "the path point moved or was reordered since the deformation track was authored"
                        .to_owned(),
            });
        }
    }
    Ok(())
}

/// Validate one keyed sparse path deformation channel.
///
/// Times, finiteness and interpolation are the ordinary key rules. Each key's
/// `offsets` are a canonical sparse list: strictly increasing, unique point
/// indices that address an existing authored point, with finite document-space
/// displacements.
fn validate_path_deform_keys(
    keys: &[PathDeformKey],
    path: &str,
    duration_s: f64,
    point_count: usize,
) -> Result<(), ValidationError> {
    let mut previous_time: Option<f64> = None;
    for (i, key) in keys.iter().enumerate() {
        let key_path = format!("{path}[{i}]");
        validate_time(key.time_s, &key_path, duration_s)?;
        if let Some(previous) = previous_time {
            if key.time_s <= previous {
                return Err(ValidationError::InvalidKeys {
                    path: key_path,
                    message: "key times must be strictly increasing".to_owned(),
                });
            }
        }
        previous_time = Some(key.time_s);
        validate_interpolation(&format!("{key_path}.interpolation"), key.interpolation)?;
        let mut previous_point: Option<u16> = None;
        for (k, entry) in key.offsets.iter().enumerate() {
            let offset_path = format!("{key_path}.offsets[{k}]");
            let point = usize::from(entry.point);
            if point >= point_count {
                return Err(ValidationError::InvalidValue {
                    path: format!("{offset_path}.point"),
                    message: format!(
                        "point index {point} is outside the path's {point_count} points"
                    ),
                });
            }
            match previous_point {
                Some(previous) if entry.point == previous => {
                    return Err(ValidationError::InvalidKeys {
                        path: format!("{offset_path}.point"),
                        message: "duplicate point index".to_owned(),
                    });
                }
                Some(previous) if entry.point < previous => {
                    return Err(ValidationError::InvalidKeys {
                        path: format!("{offset_path}.point"),
                        message: "point indices must be strictly increasing".to_owned(),
                    });
                }
                Some(_) => {}
                None => {}
            }
            previous_point = Some(entry.point);
            check_vec2(&format!("{offset_path}.offset"), entry.offset)?;
        }
    }
    Ok(())
}

fn validate_mesh_deform_keys(
    keys: &[MeshDeformKey],
    path: &str,
    duration_s: f64,
    vertex_count: usize,
) -> Result<(), ValidationError> {
    let mut previous_time: Option<f64> = None;
    for (i, key) in keys.iter().enumerate() {
        let key_path = format!("{path}[{i}]");
        validate_time(key.time_s, &key_path, duration_s)?;
        if let Some(prev) = previous_time {
            if key.time_s <= prev {
                return Err(ValidationError::InvalidKeys {
                    path: key_path,
                    message: "key times must be strictly increasing".to_owned(),
                });
            }
        }
        previous_time = Some(key.time_s);
        validate_interpolation(&format!("{key_path}.interpolation"), key.interpolation)?;
        validate_sparse_mesh_offsets(&key.offsets, &format!("{key_path}.offsets"), vertex_count)?;
    }
    Ok(())
}

/// Validate one sparse attachment-local vertex offset list.
///
/// The canonical encoding is strictly increasing, unique vertex indices, so a
/// reordered list is a different topology claim and is rejected rather than
/// sorted. Every index must address an existing mesh vertex and every offset
/// must be finite.
fn validate_sparse_mesh_offsets(
    offsets: &[MeshVertexOffset],
    path: &str,
    vertex_count: usize,
) -> Result<(), ValidationError> {
    let mut previous_vertex: Option<u16> = None;
    for (k, entry) in offsets.iter().enumerate() {
        let offset_path = format!("{path}[{k}]");
        let vertex = usize::from(entry.vertex);
        if vertex >= vertex_count {
            return Err(ValidationError::InvalidValue {
                path: format!("{offset_path}.vertex"),
                message: format!(
                    "vertex index {vertex} is outside the mesh's {vertex_count} vertices"
                ),
            });
        }
        match previous_vertex {
            Some(prev) if entry.vertex == prev => {
                return Err(ValidationError::InvalidKeys {
                    path: offset_path.clone(),
                    message: "duplicate vertex index".to_owned(),
                });
            }
            Some(prev) if entry.vertex < prev => {
                return Err(ValidationError::InvalidKeys {
                    path: offset_path,
                    message: "vertex indices must be strictly increasing".to_owned(),
                });
            }
            _ => {}
        }
        previous_vertex = Some(entry.vertex);
        check_vec2(&format!("{offset_path}.offset"), entry.offset)?;
    }
    Ok(())
}

/// Validate optional pose-driven corrective shapes of one mesh attachment.
///
/// Each shape needs a unique, well-formed id, an existing driver node and two
/// finite degree bounds within `-180..=180` that differ, so the directed arc
/// always has a non-zero span. Sparse offsets reuse the keyed deformation
/// rules. An empty list keeps the mesh exactly as it was.
fn validate_mesh_corrective_shapes(
    path: &str,
    shapes: &[MeshCorrectiveShape],
    vertex_count: usize,
    node_ids: &HashSet<&str>,
) -> Result<(), ValidationError> {
    let mut ids = HashSet::new();
    for (i, shape) in shapes.iter().enumerate() {
        let item_path = format!("{path}[{i}]");
        check_id("corrective shape", shape.id.as_str())?;
        if !ids.insert(shape.id.as_str()) {
            return Err(ValidationError::DuplicateReference {
                kind: "corrective shape",
                path: format!("{item_path}.id"),
                target: shape.id.0.clone(),
            });
        }
        let driver_path = format!("{item_path}.driver");
        check_reference(
            "node",
            &driver_path,
            shape.driver.as_str(),
            node_ids.contains(shape.driver.as_str()),
        )?;
        for (field, value) in [("from_deg", shape.from_deg), ("to_deg", shape.to_deg)] {
            check_finite(&format!("{item_path}.{field}"), value)?;
            if !(-180.0..=180.0).contains(&value) {
                return Err(ValidationError::InvalidValue {
                    path: format!("{item_path}.{field}"),
                    message: "corrective angle bounds must be within -180..=180 degrees".to_owned(),
                });
            }
        }
        if shape.from_deg == shape.to_deg {
            return Err(ValidationError::InvalidValue {
                path: format!("{item_path}.to_deg"),
                message: "corrective angle range must span a non-zero arc".to_owned(),
            });
        }
        validate_sparse_mesh_offsets(
            &shape.offsets,
            &format!("{item_path}.offsets"),
            vertex_count,
        )?;
    }
    Ok(())
}

fn validate_clips(
    doc: &AnimDocument,
    version: u32,
    node_ids: &HashSet<&str>,
    slot_ids: &HashSet<&str>,
    mask_ids: &HashSet<&str>,
    attachment_ids: &HashSet<&str>,
    mesh_geometries: &HashMap<String, MeshGeometryBinding>,
    constraint_ids: &HashSet<String>,
) -> Result<(), ValidationError> {
    let mut clip_seen = HashSet::new();
    for (i, clip) in doc.clips.iter().enumerate() {
        validate_clip_shape(clip, i, &mut clip_seen)?;
        let path = format!("clips[{i}]");
        check_finite(&format!("{path}.duration_s"), clip.duration_s)?;
        if !(clip.duration_s > 0.0) {
            return Err(ValidationError::InvalidValue {
                path: format!("{path}.duration_s"),
                message: "must be greater than zero".to_owned(),
            });
        }
        if let Some(map) = &clip.time_map {
            require_version_at(
                version,
                SCHEMA_VERSION_V5,
                &format!("{path}.time_map"),
                "clip time map",
            )?;
            if !map.is_well_formed(clip.duration_s) {
                return Err(ValidationError::InvalidValue {
                    path: format!("{path}.time_map.points"),
                    message: format!(
                        "must be finite, strictly increasing and span playback and \
source 0..={}",
                        clip.duration_s
                    ),
                });
            }
        }
        if let Some(mask) = &clip.mask {
            check_reference(
                "mask",
                &format!("{path}.mask"),
                mask.as_str(),
                mask_ids.contains(mask.as_str()),
            )?;
        }

        let mut track_nodes = HashSet::new();
        for (j, track) in clip.transform_tracks.iter().enumerate() {
            let track_path = format!("{path}.transform_tracks[{j}]");
            check_reference(
                "node",
                &format!("{track_path}.node"),
                track.node.as_str(),
                node_ids.contains(track.node.as_str()),
            )?;
            if !track_nodes.insert(track.node.as_str()) {
                return Err(ValidationError::DuplicateReference {
                    kind: "node",
                    path: track_path,
                    target: track.node.0.clone(),
                });
            }
            validate_vec2_keys(
                &track.translation,
                &format!("{track_path}.translation"),
                clip.duration_s,
            )?;
            validate_scalar_keys(
                &track.rotation,
                &format!("{track_path}.rotation"),
                clip.duration_s,
            )?;
            validate_vec2_keys(
                &track.scale,
                &format!("{track_path}.scale"),
                clip.duration_s,
            )?;
            validate_vec2_keys(
                &track.shear,
                &format!("{track_path}.shear"),
                clip.duration_s,
            )?;
        }

        let mut attachment_slots = HashSet::new();
        for (j, track) in clip.attachment_tracks.iter().enumerate() {
            let track_path = format!("{path}.attachment_tracks[{j}]");
            check_reference(
                "slot",
                &format!("{track_path}.slot"),
                track.slot.as_str(),
                slot_ids.contains(track.slot.as_str()),
            )?;
            if !attachment_slots.insert(track.slot.as_str()) {
                return Err(ValidationError::DuplicateReference {
                    kind: "slot",
                    path: track_path,
                    target: track.slot.0.clone(),
                });
            }
            let mut previous: Option<f64> = None;
            for (k, key) in track.keys.iter().enumerate() {
                let key_path = format!("{track_path}.keys[{k}]");
                validate_time(key.time_s, &key_path, clip.duration_s)?;
                if let Some(prev) = previous {
                    if key.time_s <= prev {
                        return Err(ValidationError::InvalidKeys {
                            path: key_path,
                            message: "key times must be strictly increasing".to_owned(),
                        });
                    }
                }
                previous = Some(key.time_s);
                if let Some(attachment) = &key.attachment {
                    check_reference(
                        "attachment",
                        &format!("{key_path}.attachment"),
                        attachment.as_str(),
                        attachment_ids.contains(attachment.as_str()),
                    )?;
                }
            }
        }

        let mut draw_order_slots = HashSet::new();
        for (j, track) in clip.draw_order_tracks.iter().enumerate() {
            let track_path = format!("{path}.draw_order_tracks[{j}]");
            check_reference(
                "slot",
                &format!("{track_path}.slot"),
                track.slot.as_str(),
                slot_ids.contains(track.slot.as_str()),
            )?;
            if !draw_order_slots.insert(track.slot.as_str()) {
                return Err(ValidationError::DuplicateReference {
                    kind: "slot",
                    path: track_path,
                    target: track.slot.0.clone(),
                });
            }
            let mut previous: Option<f64> = None;
            for (k, key) in track.keys.iter().enumerate() {
                let key_path = format!("{track_path}.keys[{k}]");
                validate_time(key.time_s, &key_path, clip.duration_s)?;
                if let Some(prev) = previous {
                    if key.time_s <= prev {
                        return Err(ValidationError::InvalidKeys {
                            path: key_path,
                            message: "key times must be strictly increasing".to_owned(),
                        });
                    }
                }
                previous = Some(key.time_s);
            }
        }

        let mut influence_constraints = HashSet::new();
        for (j, track) in clip.influence_tracks.iter().enumerate() {
            let track_path = format!("{path}.influence_tracks[{j}]");
            require_version(version, &track_path, "clip influence_tracks")?;
            check_reference(
                "constraint",
                &format!("{track_path}.constraint"),
                track.constraint.as_str(),
                constraint_ids.contains(track.constraint.as_str()),
            )?;
            if !influence_constraints.insert(track.constraint.as_str()) {
                return Err(ValidationError::DuplicateReference {
                    kind: "constraint",
                    path: track_path,
                    target: track.constraint.0.clone(),
                });
            }
            if track.keys.is_empty() {
                return Err(ValidationError::EmptyCollection {
                    path: format!("{track_path}.keys"),
                });
            }
            validate_influence_keys(&track.keys, &format!("{track_path}.keys"), clip.duration_s)?;
        }

        let mut deform_attachments = HashSet::new();
        for (j, track) in clip.mesh_deform_tracks.iter().enumerate() {
            let track_path = format!("{path}.mesh_deform_tracks[{j}]");
            require_version(version, &track_path, "clip mesh_deform_tracks")?;
            let attachment_path = format!("{track_path}.attachment");
            check_reference(
                "attachment",
                &attachment_path,
                track.attachment.as_str(),
                attachment_ids.contains(track.attachment.as_str()),
            )?;
            let geometry = mesh_geometries.get(track.attachment.as_str()).ok_or(
                ValidationError::InvalidValue {
                    path: attachment_path,
                    message: "mesh deform tracks require a mesh attachment".to_owned(),
                },
            )?;
            if track.geometry.vertices != geometry.vertices {
                return Err(ValidationError::InvalidValue {
                    path: format!("{track_path}.geometry.vertices"),
                    message: "track geometry does not match the attachment mesh; \
                              vertices were replaced or reordered"
                        .to_owned(),
                });
            }
            if track.geometry.triangles != geometry.triangles {
                return Err(ValidationError::InvalidValue {
                    path: format!("{track_path}.geometry.triangles"),
                    message: "track geometry does not match the attachment mesh; \
                              triangles were reordered or retriangulated"
                        .to_owned(),
                });
            }
            let vertex_count = geometry.vertices.len();
            if !deform_attachments.insert(track.attachment.as_str()) {
                return Err(ValidationError::DuplicateReference {
                    kind: "attachment",
                    path: track_path,
                    target: track.attachment.0.clone(),
                });
            }
            if track.keys.is_empty() {
                return Err(ValidationError::EmptyCollection {
                    path: format!("{track_path}.keys"),
                });
            }
            validate_mesh_deform_keys(
                &track.keys,
                &format!("{track_path}.keys"),
                clip.duration_s,
                vertex_count,
            )?;
        }

        let mut color_tracks_seen = HashSet::new();
        for (j, track) in clip.color_tracks.iter().enumerate() {
            let track_path = format!("{path}.color_tracks[{j}]");
            require_version_at(
                version,
                SCHEMA_VERSION_V7,
                &track_path,
                "clip color_tracks",
            )?;
            check_reference(
                "slot",
                &format!("{track_path}.slot"),
                track.slot.as_str(),
                slot_ids.contains(track.slot.as_str()),
            )?;
            if !color_tracks_seen.insert((track.slot.as_str(), track.layer)) {
                return Err(ValidationError::DuplicateReference {
                    kind: "slot",
                    path: track_path,
                    target: track.slot.0.clone(),
                });
            }
            if track.keys.is_empty() {
                return Err(ValidationError::EmptyCollection {
                    path: format!("{track_path}.keys"),
                });
            }
            validate_slot_color_keys(&track.keys, &format!("{track_path}.keys"), clip.duration_s)?;
        }

        let mut path_track_constraints = HashSet::new();
        for (j, track) in clip.path_tracks.iter().enumerate() {
            let track_path = format!("{path}.path_tracks[{j}]");
            require_version_at(
                version,
                SCHEMA_VERSION_V8,
                &track_path,
                "clip path_tracks",
            )?;
            let constraint_path = format!("{track_path}.constraint");
            check_reference(
                "constraint",
                &constraint_path,
                track.constraint.as_str(),
                constraint_ids.contains(track.constraint.as_str()),
            )?;
            if !path_track_constraints.insert(track.constraint.as_str()) {
                return Err(ValidationError::DuplicateReference {
                    kind: "constraint",
                    path: track_path,
                    target: track.constraint.0.clone(),
                });
            }
            let is_path = doc.constraints.iter().any(|constraint| {
                constraint.id == track.constraint
                    && matches!(
                        constraint.kind,
                        ConstraintKind::BonePath { .. } | ConstraintKind::WeightedPath { .. }
                    )
            });
            if !is_path {
                return Err(ValidationError::InvalidValue {
                    path: constraint_path,
                    message: "path tracks require a bone_path or weighted_path constraint"
                        .to_owned(),
                });
            }
            if track.is_empty() {
                return Err(ValidationError::EmptyCollection {
                    path: format!("{track_path}.start/spacing"),
                });
            }
            validate_path_start_keys(
                &track.start,
                &format!("{track_path}.start"),
                clip.duration_s,
            )?;
            validate_path_spacing_keys(
                &track.spacing,
                &format!("{track_path}.spacing"),
                clip.duration_s,
            )?;
            if let Some(deform) = &track.deform {
                let deform_path = format!("{track_path}.deform");
                let authored = doc
                    .constraints
                    .iter()
                    .find(|constraint| constraint.id == track.constraint)
                    .and_then(|constraint| constraint.kind.path_topology());
                let Some((points, closed)) = authored else {
                    return Err(ValidationError::InvalidValue {
                        path: deform_path,
                        message: "path deformation requires a bone_path or weighted_path constraint"
                            .to_owned(),
                    });
                };
                validate_path_topology_binding(
                    &deform.topology,
                    &points,
                    closed,
                    &format!("{deform_path}.topology"),
                )?;
                if deform.is_empty() {
                    return Err(ValidationError::EmptyCollection {
                        path: format!("{deform_path}.keys"),
                    });
                }
                validate_path_deform_keys(
                    &deform.keys,
                    &format!("{deform_path}.keys"),
                    clip.duration_s,
                    points.len(),
                )?;
            }
        }

        for (j, event) in clip.events.iter().enumerate() {
            let event_path = format!("{path}.events[{j}]");
            check_id("event", event.id.as_str())?;
            validate_time(event.time_s, &event_path, clip.duration_s)?;
            if clip.looping && event.time_s >= clip.duration_s {
                return Err(ValidationError::InvalidValue {
                    path: format!("{event_path}.time_s"),
                    message: format!(
                        "looping clip events must be before duration_s ({})",
                        clip.duration_s
                    ),
                });
            }
        }
    }
    Ok(())
}

fn validate_clip_shape<'a>(
    clip: &'a Clip,
    _i: usize,
    seen: &mut HashSet<String>,
) -> Result<(), ValidationError> {
    check_id("clip", clip.id.as_str())?;
    check_unique("clip", seen, clip.id.as_str())
}

/// Validate free-form clip notes against the clip they name.
fn validate_clip_notes(doc: &AnimDocument) -> Result<(), ValidationError> {
    let durations: HashMap<&str, f64> = doc
        .clips
        .iter()
        .map(|clip| (clip.id.as_str(), clip.duration_s))
        .collect();
    for (i, note) in doc.clip_notes.iter().enumerate() {
        let path = format!("clip_notes[{i}]");
        let duration =
            durations
                .get(note.clip.as_str())
                .ok_or_else(|| ValidationError::UnknownReference {
                    kind: "clip",
                    from: path.clone(),
                    target: note.clip.0.clone(),
                })?;
        validate_time(note.time_s, &format!("{path}.time_s"), *duration)?;
        if note.text.is_empty() {
            return Err(ValidationError::InvalidValue {
                path: format!("{path}.text"),
                message: "must not be empty".to_owned(),
            });
        }
        if note.text.len() > MAX_CLIP_NOTE_LEN {
            return Err(ValidationError::InvalidValue {
                path: format!("{path}.text"),
                message: format!("must be at most {MAX_CLIP_NOTE_LEN} bytes"),
            });
        }
        if note.text.trim() != note.text {
            return Err(ValidationError::InvalidValue {
                path: format!("{path}.text"),
                message: "must not have leading or trailing whitespace".to_owned(),
            });
        }
        if note.text.chars().any(char::is_control) {
            return Err(ValidationError::InvalidValue {
                path: format!("{path}.text"),
                message: "must not contain control characters".to_owned(),
            });
        }
    }
    Ok(())
}

/// Validate one annotation's label list.
fn validate_annotation_labels(
    path: &str,
    field: &str,
    labels: &[String],
) -> Result<(), ValidationError> {
    let mut seen = HashSet::new();
    for (j, label) in labels.iter().enumerate() {
        if !is_valid_annotation_label(label) {
            return Err(ValidationError::InvalidValue {
                path: format!("{path}.{field}[{j}]"),
                message: format!(
                    "annotation label must be 1..={} bytes with no leading, trailing or control whitespace",
                    crate::annotation::MAX_ANNOTATION_LABEL_LEN
                ),
            });
        }
        if !seen.insert(label.as_str()) {
            return Err(ValidationError::DuplicateReference {
                kind: "annotation label",
                path: format!("{path}.{field}"),
                target: label.clone(),
            });
        }
    }
    Ok(())
}

/// Validate the optional top-level `segment_masses` list.
///
/// Mass assignments are version-neutral. Each entry must name an existing
/// skeleton node once, and its mass must be finite and strictly greater than
/// zero; an absent mass is rejected rather than guessed.
fn validate_segment_masses(doc: &AnimDocument) -> Result<(), ValidationError> {
    let node_ids: HashSet<&str> = doc
        .skeleton
        .nodes
        .iter()
        .map(|node| node.id.as_str())
        .collect();
    let mut seen: HashSet<String> = HashSet::new();
    for (i, assignment) in doc.segment_masses.iter().enumerate() {
        let path = format!("segment_masses[{i}]");
        check_id("node", assignment.node.as_str())?;
        check_reference(
            "node",
            &format!("{path}.node"),
            assignment.node.as_str(),
            node_ids.contains(assignment.node.as_str()),
        )?;
        if !seen.insert(assignment.node.0.clone()) {
            return Err(ValidationError::DuplicateReference {
                kind: "segment mass",
                path: "segment_masses".to_owned(),
                target: assignment.node.0.clone(),
            });
        }
        check_finite(&format!("{path}.mass"), assignment.mass)?;
        if !(assignment.mass > 0.0) {
            return Err(ValidationError::InvalidValue {
                path: format!("{path}.mass"),
                message: "mass must be greater than zero".to_owned(),
            });
        }
    }
    Ok(())
}

/// Validate the optional top-level `annotations` list.
///
/// Annotations are version-neutral: every supported schema version may carry
/// them, and a document without any keeps its exact bytes because the field is
/// skipped while empty. Each entry must name one existing object through a
/// typed reference and must not repeat another entry's target, and each label
/// must satisfy [`is_valid_annotation_label`].
fn validate_annotations(doc: &AnimDocument) -> Result<(), ValidationError> {
    let mut seen: HashSet<String> = HashSet::new();
    for (i, annotation) in doc.annotations.iter().enumerate() {
        let path = format!("annotations[{i}]");
        let target = &annotation.target;
        check_id(target.kind().as_str(), target.id())?;
        if let Some(clip) = target.owning_clip() {
            check_id("clip", clip.as_str())?;
        }
        if !target.resolves_in(doc) {
            return Err(ValidationError::UnknownReference {
                kind: target.kind().as_str(),
                from: format!("{path}.target"),
                target: target.id().to_owned(),
            });
        }
        if !seen.insert(target.label()) {
            return Err(ValidationError::DuplicateReference {
                kind: "annotation",
                path: "annotations".to_owned(),
                target: target.label(),
            });
        }
        validate_annotation_labels(&path, "roles", &annotation.roles)?;
        validate_annotation_labels(&path, "tags", &annotation.tags)?;
    }
    Ok(())
}

/// Validate the optional explicit `symmetric_pairs` list.
///
/// Pairs are version-neutral: every supported schema version may carry them.
/// Each entry must join two different, existing objects, and no object may
/// appear in more than one pair. Repeating an object is reported as a
/// `DuplicateReference { kind: "symmetric pair", .. }`, which covers both a
/// repeated pair and a contradictory one (`a <-> b` plus `a <-> c`, or the
/// same pair declared in both directions). Resolution order is therefore
/// never ambiguous for an explicitly paired object.
fn validate_symmetric_pairs(doc: &AnimDocument) -> Result<(), ValidationError> {
    let mut seen: HashMap<String, usize> = HashMap::new();
    for (i, pair) in doc.symmetric_pairs.iter().enumerate() {
        let path = format!("symmetric_pairs[{i}]");
        for (field, target) in [("left", &pair.left), ("right", &pair.right)] {
            check_id(target.kind().as_str(), target.id())?;
            if let Some(clip) = target.owning_clip() {
                check_id("clip", clip.as_str())?;
            }
            if !target.resolves_in(doc) {
                return Err(ValidationError::UnknownReference {
                    kind: target.kind().as_str(),
                    from: format!("{path}.{field}"),
                    target: target.id().to_owned(),
                });
            }
        }
        if pair.left == pair.right {
            return Err(ValidationError::InvalidValue {
                path: format!("{path}.right"),
                message: "a symmetric pair must join two different objects".to_owned(),
            });
        }
        for (field, target) in [("left", &pair.left), ("right", &pair.right)] {
            if seen.insert(target.label(), i).is_some() {
                return Err(ValidationError::DuplicateReference {
                    kind: "symmetric pair",
                    path: format!("{path}.{field}"),
                    target: target.label(),
                });
            }
        }
    }
    Ok(())
}

/// Validate the optional top-level `locked_bones` list.
///
/// Bone locks are version-neutral: every supported schema version may carry
/// them, the field is skipped while empty, and a legacy rig keeps validating.
/// Each entry must name an existing skeleton node, at most once; the list order
/// is the authored order and is not normalized because the lock list is
/// replaced as a whole by `set_locked_bones`.
fn validate_locked_bones(doc: &AnimDocument) -> Result<(), ValidationError> {
    let node_ids: HashSet<&str> = doc
        .skeleton
        .nodes
        .iter()
        .map(|node| node.id.as_str())
        .collect();
    let mut seen: HashSet<&str> = HashSet::new();
    for (i, node) in doc.locked_bones.iter().enumerate() {
        let path = format!("locked_bones[{i}]");
        check_reference(
            "node",
            &path,
            node.as_str(),
            node_ids.contains(node.as_str()),
        )?;
        if !seen.insert(node.as_str()) {
            return Err(ValidationError::DuplicateReference {
                kind: "locked bone",
                path: "locked_bones".to_owned(),
                target: node.0.clone(),
            });
        }
    }
    Ok(())
}

/// Validate the optional top-level `locked_attachments` list.
///
/// Attachment locks are version-neutral: every supported schema version may
/// carry them, the field is skipped while empty, and a legacy rig keeps
/// validating. Each entry must name an existing attachment in any skin, at most
/// once; the list order is the authored order and is not normalized because the
/// lock list is replaced as a whole by `set_locked_attachments`.
fn validate_locked_attachments(doc: &AnimDocument) -> Result<(), ValidationError> {
    let attachment_ids: HashSet<&str> = doc
        .skins
        .iter()
        .flat_map(|skin| skin.slots.iter())
        .flat_map(|slot_skin| slot_skin.attachments.iter())
        .map(|attachment| attachment.id.as_str())
        .collect();
    let mut seen: HashSet<&str> = HashSet::new();
    for (i, attachment) in doc.locked_attachments.iter().enumerate() {
        let path = format!("locked_attachments[{i}]");
        check_reference(
            "attachment",
            &path,
            attachment.as_str(),
            attachment_ids.contains(attachment.as_str()),
        )?;
        if !seen.insert(attachment.as_str()) {
            return Err(ValidationError::DuplicateReference {
                kind: "locked attachment",
                path: "locked_attachments".to_owned(),
                target: attachment.0.clone(),
            });
        }
    }
    Ok(())
}

/// Validate the optional top-level `locked_assets` list.
///
/// Asset locks are version-neutral: every supported schema version may carry
/// them, the field is skipped while empty, and a legacy rig keeps validating.
/// Each entry must name an asset the document declares in `textures` or samples
/// from at least one attachment, at most once; the list order is the authored
/// order and is not normalized because the lock list is replaced as a whole by
/// `set_locked_assets`. An asset with no attachments yet is valid and protects
/// the unused sheet it declares.
fn validate_locked_assets(doc: &AnimDocument) -> Result<(), ValidationError> {
    let mut known: HashSet<&str> = doc.textures.keys().map(|key| key.as_str()).collect();
    for skin in &doc.skins {
        for slot_skin in &skin.slots {
            for attachment in &slot_skin.attachments {
                let asset = match &attachment.kind {
                    AttachmentKind::Image { asset, .. }
                    | AttachmentKind::Mesh { asset, .. }
                    | AttachmentKind::LinkedMesh { asset, .. } => Some(asset),
                    AttachmentKind::Rect { .. }
                    | AttachmentKind::Circle { .. }
                    | AttachmentKind::Polygon { .. } => None,
                };
                if let Some(asset) = asset {
                    known.insert(asset.as_str());
                }
            }
        }
    }
    let mut seen: HashSet<&str> = HashSet::new();
    for (i, asset) in doc.locked_assets.iter().enumerate() {
        let path = format!("locked_assets[{i}]");
        check_reference("asset", &path, asset.as_str(), known.contains(asset.as_str()))?;
        if !seen.insert(asset.as_str()) {
            return Err(ValidationError::DuplicateReference {
                kind: "locked asset",
                path: "locked_assets".to_owned(),
                target: asset.0.clone(),
            });
        }
    }
    Ok(())
}

/// Validate the optional top-level `locked_tracks` list.
///
/// Track locks are version-neutral: every supported schema version may carry
/// them, the field is skipped while empty, and a legacy rig keeps validating.
/// Each entry must name an existing clip and skeleton node, at most once per
/// `(clip, node)` pair. A pair without a track yet is valid and protects the
/// future creation of that track. The list order is the authored order and is
/// not normalized because the lock list is replaced as a whole by
/// `set_locked_tracks`.
fn validate_locked_tracks(doc: &AnimDocument) -> Result<(), ValidationError> {
    let node_ids: HashSet<&str> = doc
        .skeleton
        .nodes
        .iter()
        .map(|node| node.id.as_str())
        .collect();
    let clip_ids: HashSet<&str> = doc.clips.iter().map(|clip| clip.id.as_str()).collect();
    let mut seen: HashSet<(&str, &str)> = HashSet::new();
    for (i, track) in doc.locked_tracks.iter().enumerate() {
        let path = format!("locked_tracks[{i}]");
        check_reference(
            "clip",
            &format!("{path}.clip"),
            track.clip.as_str(),
            clip_ids.contains(track.clip.as_str()),
        )?;
        check_reference(
            "node",
            &format!("{path}.node"),
            track.node.as_str(),
            node_ids.contains(track.node.as_str()),
        )?;
        if !seen.insert((track.clip.as_str(), track.node.as_str())) {
            return Err(ValidationError::DuplicateReference {
                kind: "locked track",
                path: "locked_tracks".to_owned(),
                target: format!("{}:{}", track.clip.as_str(), track.node.as_str()),
            });
        }
    }
    Ok(())
}

/// Validate the optional top-level `locked_keys` list.
///
/// Key locks are version-neutral: every supported schema version may carry
/// them, the field is skipped while empty, and a legacy rig keeps validating.
/// Each entry must name an existing clip, an existing skeleton node and an
/// existing key at that clip, node, channel and exact time; the same key may
/// appear only once. The list order is the authored order and is not normalized
/// because the lock list is replaced as a whole by `set_locked_keys`.
fn validate_locked_keys(doc: &AnimDocument) -> Result<(), ValidationError> {
    if doc.locked_keys.is_empty() {
        return Ok(());
    }
    let node_ids: HashSet<&str> = doc
        .skeleton
        .nodes
        .iter()
        .map(|node| node.id.as_str())
        .collect();
    let mut seen: HashSet<(&str, &str, TransformChannel, u64)> = HashSet::new();
    for (i, key) in doc.locked_keys.iter().enumerate() {
        let path = format!("locked_keys[{i}]");
        let Some(clip) = doc.clips.iter().find(|clip| clip.id == key.clip) else {
            return Err(ValidationError::UnknownReference {
                kind: "clip",
                from: format!("{path}.clip"),
                target: key.clip.0.clone(),
            });
        };
        check_reference(
            "node",
            &format!("{path}.node"),
            key.node.as_str(),
            node_ids.contains(key.node.as_str()),
        )?;
        validate_time(key.time_s, &path, clip.duration_s)?;
        let track = clip
            .transform_tracks
            .iter()
            .find(|track| track.node == key.node);
        let exists = track.is_some_and(|track| match key.channel {
            TransformChannel::Translation => track
                .translation
                .iter()
                .any(|entry| entry.time_s == key.time_s),
            TransformChannel::Rotation => track
                .rotation
                .iter()
                .any(|entry| entry.time_s == key.time_s),
            TransformChannel::Scale => track.scale.iter().any(|entry| entry.time_s == key.time_s),
            TransformChannel::Shear => track.shear.iter().any(|entry| entry.time_s == key.time_s),
        });
        if !exists {
            return Err(ValidationError::InvalidValue {
                path,
                message: "no transform key exists at this clip, node, channel and time".to_owned(),
            });
        }
        if !seen.insert((
            key.clip.as_str(),
            key.node.as_str(),
            key.channel,
            key.time_s.to_bits(),
        )) {
            return Err(ValidationError::DuplicateReference {
                kind: "locked key",
                path: format!("locked_keys[{i}]"),
                target: format!(
                    "{}:{}:{:?}@{}",
                    key.clip.as_str(),
                    key.node.as_str(),
                    key.channel,
                    key.time_s
                ),
            });
        }
    }
    Ok(())
}

/// Validate the optional top-level `locked_color_keys` list.
///
/// Slot tint key locks are a v7 construct: a document carrying them must
/// declare v7, because only a v7 document may hold the color track they name.
/// The field is skipped while empty, so a legacy rig keeps validating and
/// keeps its exact bytes. Each entry must name an existing clip and slot and an
/// existing key of that slot's track for the addressed layer at the exact time;
/// the same clip, slot, layer and time may appear only once. The list order is
/// the authored order and is not normalized because the lock list is replaced
/// as a whole by `set_locked_color_keys`.
fn validate_locked_color_keys(doc: &AnimDocument, version: u32) -> Result<(), ValidationError> {
    if doc.locked_color_keys.is_empty() {
        return Ok(());
    }
    require_version_at(version, SCHEMA_VERSION_V7, "locked_color_keys", "slot tint key lock")?;
    let slot_ids: HashSet<&str> = doc.slots.iter().map(|slot| slot.id.as_str()).collect();
    let mut seen: HashSet<(&str, &str, SlotTintLayer, u64)> = HashSet::new();
    for (i, key) in doc.locked_color_keys.iter().enumerate() {
        let path = format!("locked_color_keys[{i}]");
        let Some(clip) = doc.clips.iter().find(|clip| clip.id == key.clip) else {
            return Err(ValidationError::UnknownReference {
                kind: "clip",
                from: format!("{path}.clip"),
                target: key.clip.0.clone(),
            });
        };
        check_reference(
            "slot",
            &format!("{path}.slot"),
            key.slot.as_str(),
            slot_ids.contains(key.slot.as_str()),
        )?;
        validate_time(key.time_s, &path, clip.duration_s)?;
        let exists = clip
            .color_tracks
            .iter()
            .find(|track| track.slot == key.slot && track.layer == key.layer)
            .is_some_and(|track| track.keys.iter().any(|entry| entry.time_s == key.time_s));
        if !exists {
            return Err(ValidationError::InvalidValue {
                path,
                message: "no slot tint key exists at this clip, slot, layer and time".to_owned(),
            });
        }
        if !seen.insert((
            key.clip.as_str(),
            key.slot.as_str(),
            key.layer,
            key.time_s.to_bits(),
        )) {
            return Err(ValidationError::DuplicateReference {
                kind: "locked color key",
                path: format!("locked_color_keys[{i}]"),
                target: format!(
                    "{}:{}:{:?}@{}",
                    key.clip.as_str(),
                    key.slot.as_str(),
                    key.layer,
                    key.time_s
                ),
            });
        }
    }
    Ok(())
}

/// Validate the optional top-level `locked_time_ranges` list.
///
/// Time range locks are version-neutral: every supported schema version may
/// carry them, the field is skipped while empty, and a legacy rig keeps
/// validating. Each entry must name an existing clip and an inclusive
/// `start_s..=end_s` interval inside that clip's duration with
/// `start_s <= end_s`; the same clip and interval may appear only once.
/// Overlapping ranges are allowed and protect their union. The list order is
/// the authored order and is not normalized because the lock list is replaced
/// as a whole by `set_locked_time_ranges`.
fn validate_locked_time_ranges(doc: &AnimDocument) -> Result<(), ValidationError> {
    let mut seen: HashSet<(&str, u64, u64)> = HashSet::new();
    for (i, range) in doc.locked_time_ranges.iter().enumerate() {
        let path = format!("locked_time_ranges[{i}]");
        let Some(clip) = doc.clips.iter().find(|clip| clip.id == range.clip) else {
            return Err(ValidationError::UnknownReference {
                kind: "clip",
                from: format!("{path}.clip"),
                target: range.clip.0.clone(),
            });
        };
        check_finite(&format!("{path}.start_s"), range.start_s)?;
        check_finite(&format!("{path}.end_s"), range.end_s)?;
        if range.start_s < 0.0 || range.start_s > range.end_s || range.end_s > clip.duration_s {
            return Err(ValidationError::InvalidValue {
                path: format!("{path}.start_s/end_s"),
                message: format!(
                    "must be an inclusive interval within 0..={} with start_s <= end_s",
                    clip.duration_s
                ),
            });
        }
        if !seen.insert((
            range.clip.as_str(),
            range.start_s.to_bits(),
            range.end_s.to_bits(),
        )) {
            return Err(ValidationError::DuplicateReference {
                kind: "locked time range",
                path: format!("locked_time_ranges[{i}]"),
                target: format!(
                    "{}@{}..={}",
                    range.clip.as_str(),
                    range.start_s,
                    range.end_s
                ),
            });
        }
    }
    Ok(())
}

/// Validate the optional top-level `contact_points` list.
///
/// Contact and support points are version-neutral: every supported schema
/// version may carry them, a document without any keeps its exact bytes because
/// the field is skipped while empty, and a legacy rig keeps validating. Each
/// point must carry an identifier that satisfies the identifier grammar, must be
/// unique document-wide, must name an existing skeleton node through its stable
/// [`NodeId`](crate::NodeId) reference and must carry a finite local offset in
/// rig units. The list order is the authored order and is not normalized.
fn validate_contact_points(
    doc: &AnimDocument,
    node_ids: &HashSet<&str>,
) -> Result<(), ValidationError> {
    let mut seen: HashSet<&str> = HashSet::new();
    for (i, point) in doc.contact_points.iter().enumerate() {
        let path = format!("contact_points[{i}]");
        validate_contact_point(point, &path, node_ids, &mut seen)?;
    }
    Ok(())
}

fn validate_contact_point<'a>(
    point: &'a ContactPoint,
    path: &str,
    node_ids: &HashSet<&str>,
    seen: &mut HashSet<&'a str>,
) -> Result<(), ValidationError> {
    let id = point.id.as_str();
    if !is_valid_id(id) {
        return Err(ValidationError::InvalidId {
            kind: "contact point",
            id: id.to_owned(),
        });
    }
    if !seen.insert(id) {
        return Err(ValidationError::DuplicateId {
            kind: "contact point",
            id: id.to_owned(),
        });
    }
    check_reference(
        "node",
        &format!("{path}.node"),
        point.node.as_str(),
        node_ids.contains(point.node.as_str()),
    )?;
    if !point.local.is_finite() {
        return Err(ValidationError::InvalidNumber {
            path: format!("{path}.local"),
        });
    }
    if point.name.chars().any(char::is_control) {
        return Err(ValidationError::InvalidValue {
            path: format!("{path}.name"),
            message: "contact point name must not contain control characters".to_owned(),
        });
    }
    Ok(())
}

fn validate_poses(doc: &AnimDocument, node_ids: &HashSet<&str>) -> Result<(), ValidationError> {
    let mut seen = HashSet::new();
    for (i, pose) in doc.poses.iter().enumerate() {
        validate_pose(pose, i, node_ids, &mut seen)?;
    }
    Ok(())
}

fn validate_pose<'a>(
    pose: &'a Pose,
    i: usize,
    node_ids: &HashSet<&str>,
    seen: &mut HashSet<String>,
) -> Result<(), ValidationError> {
    let path = format!("poses[{i}]");
    check_id("pose", pose.id.as_str())?;
    check_unique("pose", seen, pose.id.as_str())?;
    let mut node_seen = HashSet::new();
    for (j, entry) in pose.nodes.iter().enumerate() {
        let item_path = format!("{path}.nodes[{j}]");
        check_reference(
            "node",
            &format!("{item_path}.node"),
            entry.node.as_str(),
            node_ids.contains(entry.node.as_str()),
        )?;
        if !node_seen.insert(entry.node.as_str()) {
            return Err(ValidationError::DuplicateReference {
                kind: "node",
                path: item_path,
                target: entry.node.0.clone(),
            });
        }
        check_transform(&format!("{item_path}.transform"), entry.transform)?;
    }
    Ok(())
}

/// Validate a complete animator document.
///
/// Every version in [`SUPPORTED_SCHEMA_VERSIONS`] is accepted; constructs that
/// only a newer version may carry are rejected when the document declares an
/// older one.
pub fn validate_document(doc: &AnimDocument) -> Result<(), ValidationError> {
    if !SUPPORTED_SCHEMA_VERSIONS.contains(&doc.schema_version) {
        return Err(ValidationError::UnsupportedVersion {
            found: doc.schema_version,
            supported: SCHEMA_VERSION_V9,
        });
    }
    let version = doc.schema_version;
    validate_units(doc)?;
    validate_textures(doc)?;
    let node_index = validate_skeleton(doc)?;
    let node_ids: HashSet<&str> = node_index.keys().copied().collect();

    let (layer_ids, mask_ids) = validate_layers_masks(doc, &node_ids)?;
    let (slot_ids, _slot_seen) = validate_slots(doc, version, &node_ids, &layer_ids)?;

    // Mask slot references are checked after slot ids are known.
    for (i, mask) in doc.masks.iter().enumerate() {
        for (j, slot) in mask.slots.iter().enumerate() {
            check_reference(
                "slot",
                &format!("masks[{i}].slots[{j}]"),
                slot.as_str(),
                slot_ids.contains(slot.as_str()),
            )?;
        }
    }

    validate_slot_range_masks(doc, version, &node_ids, &slot_ids)?;
    let summary = validate_skins(doc, &slot_ids, &node_ids)?;
    validate_slot_defaults(doc, &summary)?;
    let attachment_ids: HashSet<&str> = summary
        .attachment_slots
        .keys()
        .map(String::as_str)
        .collect();

    let parents: HashMap<&str, Option<&str>> = doc
        .skeleton
        .nodes
        .iter()
        .map(|node| (node.id.as_str(), node.parent.as_ref().map(NodeId::as_str)))
        .collect();
    let max_clip_duration = doc
        .clips
        .iter()
        .map(|clip| clip.duration_s)
        .filter(|duration| duration.is_finite() && *duration > 0.0)
        .reduce(f64::max);

    validate_constraints(doc, version, &node_ids, &parents, max_clip_duration).and_then(
        |constraint_ids| {
            validate_clips(
                doc,
                version,
                &node_ids,
                &slot_ids,
                &mask_ids,
                &attachment_ids,
                &summary.mesh_geometries,
                &constraint_ids,
            )
        },
    )?;
    validate_poses(doc, &node_ids)?;
    validate_contact_points(doc, &node_ids)?;
    validate_annotations(doc)?;
    validate_symmetric_pairs(doc)?;
    validate_segment_masses(doc)?;
    validate_locked_bones(doc)?;
    validate_locked_attachments(doc)?;
    validate_locked_assets(doc)?;
    validate_locked_tracks(doc)?;
    validate_locked_keys(doc)?;
    validate_locked_time_ranges(doc)?;
    validate_locked_color_keys(doc, version)?;
    validate_clip_notes(doc)?;
    Ok(())
}
