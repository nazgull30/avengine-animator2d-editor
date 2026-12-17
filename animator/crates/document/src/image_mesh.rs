//! Convert an image attachment into a textured mesh attachment.
//!
//! The caller supplies bounded alpha coverage for the attachment's source
//! region. This module traces that coverage with the runtime's alpha contour
//! tracer, triangulates the result with the requested density, and maps the
//! pixel-corner lattice into attachment-local rig units and normalized UVs.
//!
//! # Coordinate mapping
//!
//! Alpha pixels are row-major with `+x` right and `+y` down, while document and
//! attachment-local space is right-handed with `+y` up. A pixel-corner vertex
//! `(px, py)` inside a region of `width x height` pixels therefore maps to
//!
//! ```text
//! local.x = (px - width / 2) * size.x / width
//! local.y = (height / 2 - py) * size.y / height
//! u       = px / width
//! v       = py / height
//! ```
//!
//! so the mesh covers exactly the image's displayed rectangle, its top edge
//! stays the top edge (`v = 0`), and the pivot remains the rectangle centre.
//! The y flip reverses the winding of every positively wound alpha triangle;
//! triangles are re-emitted counter-clockwise so schema validation accepts
//! them.
//!
//! The replacement preserves the attachment's stable id, name, pivot, asset
//! and source region, and the slot binding is untouched, so placement does not
//! move. Nothing is written to the document unless contour tracing,
//! triangulation and every bound check succeed.

use std::fmt;

use avengine_animator_runtime::{
    AlphaContourError, AlphaMask, AlphaTriangulationError, AlphaTriangulationOptions,
    ContourOptions, DEFAULT_ALPHA_CONTOUR_THRESHOLD, trace_alpha_contours,
    triangulate_alpha_contours_with_options,
};
use avengine_animator_schema::{
    AnimDocument, AttachmentId, AttachmentKind, MAX_MESH_VERTICES, SlotId, Vec2,
};
use serde::{Deserialize, Serialize};

/// Default alpha coverage threshold of [`ImageAlphaInput`].
pub const DEFAULT_IMAGE_MESH_THRESHOLD: f32 = DEFAULT_ALPHA_CONTOUR_THRESHOLD;

/// Bounded caller-provided alpha coverage for one image attachment.
///
/// `coverage` holds `width * height` values in row-major order, each finite and
/// within `0.0..=1.0`; shape, pixel-count, dimension and value bounds are the
/// runtime [`AlphaMask`] bounds. `threshold` marks a pixel solid when its
/// coverage is at least that value and must lie within `0.0..=1.0`.
/// `grid_step` is the optional triangulation density in pixels: `None` keeps
/// the boundary-only conforming mesh, `Some(1)` is the finest lattice mesh and
/// a step of zero is rejected.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ImageAlphaInput {
    pub width: u32,
    pub height: u32,
    pub coverage: Vec<f32>,
    #[serde(default = "default_threshold")]
    pub threshold: f32,
    #[serde(default)]
    pub grid_step: Option<u32>,
}

const fn default_threshold() -> f32 {
    DEFAULT_IMAGE_MESH_THRESHOLD
}

impl ImageAlphaInput {
    /// Coverage input at the default threshold and boundary-only density.
    #[must_use]
    pub fn new(width: u32, height: u32, coverage: Vec<f32>) -> Self {
        Self {
            width,
            height,
            coverage,
            threshold: DEFAULT_IMAGE_MESH_THRESHOLD,
            grid_step: None,
        }
    }

    /// Same input with an explicit density.
    #[must_use]
    pub const fn with_grid_step(mut self, grid_step: Option<u32>) -> Self {
        self.grid_step = grid_step;
        self
    }
}

/// Mesh payload produced from one alpha input, before it is stored.
#[derive(Clone, Debug, PartialEq)]
pub struct ImageMeshGeometry {
    /// Attachment-local rig-unit vertices.
    pub vertices: Vec<Vec2>,
    /// Normalized UVs, one per vertex, `v = 0` at the top image row.
    pub uvs: Vec<Vec2>,
    /// Counter-clockwise triangle indices into `vertices`.
    pub triangles: Vec<[u16; 3]>,
}

/// Counts returned by [`convert_image_attachment_to_mesh`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ImageMeshSummary {
    /// Stored mesh vertices.
    pub vertices: usize,
    /// Stored mesh triangles.
    pub triangles: usize,
}

/// Rejection reasons for alpha-to-mesh conversion.
///
/// Every variant rejects the whole conversion; an error never leaves a partial
/// mesh in the document.
#[derive(Clone, Debug, PartialEq)]
pub enum ImageMeshError {
    /// The requested slot is not in the document.
    UnknownSlot { slot: SlotId },
    /// The requested attachment is not contributed by the requested slot.
    UnknownAttachment {
        slot: SlotId,
        attachment: AttachmentId,
    },
    /// The resolved attachment is not an image attachment.
    NotImage { attachment: AttachmentId },
    /// The image's displayed size is non-finite or not positive.
    InvalidSize { size: Vec2 },
    /// The alpha mask dimensions do not match the attachment's source region.
    RegionMismatch {
        region_width: u32,
        region_height: u32,
        width: u32,
        height: u32,
    },
    /// The alpha coverage or threshold was rejected by the runtime mask.
    Alpha(AlphaContourError),
    /// The traced contours were rejected by the runtime triangulator.
    Triangulation(AlphaTriangulationError),
    /// No solid pixel reached the threshold, so no mesh can be built.
    EmptyMask,
    /// The mesh exceeds the schema's mesh vertex limit.
    TooManyVertices { vertices: usize, limit: usize },
    /// A triangulation vertex index does not fit the schema's `u16` indices.
    IndexOverflow { index: u32 },
}

impl fmt::Display for ImageMeshError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnknownSlot { slot } => write!(f, "unknown slot {slot:?}"),
            Self::UnknownAttachment { slot, attachment } => {
                write!(f, "slot {slot:?} has no attachment {attachment:?}")
            }
            Self::NotImage { attachment } => {
                write!(f, "attachment {attachment:?} is not an image attachment")
            }
            Self::InvalidSize { size } => write!(
                f,
                "image size ({}, {}) must be finite and positive",
                size.x, size.y
            ),
            Self::RegionMismatch {
                region_width,
                region_height,
                width,
                height,
            } => write!(
                f,
                "alpha mask is {width}x{height} but the source region is {region_width}x{region_height}"
            ),
            Self::Alpha(error) => write!(f, "alpha coverage rejected: {error}"),
            Self::Triangulation(error) => write!(f, "alpha triangulation rejected: {error}"),
            Self::EmptyMask => write!(f, "alpha mask has no solid pixel above the threshold"),
            Self::TooManyVertices { vertices, limit } => {
                write!(f, "image mesh has {vertices} vertices, limit is {limit}")
            }
            Self::IndexOverflow { index } => {
                write!(f, "triangle index {index} does not fit a u16 index")
            }
        }
    }
}

impl std::error::Error for ImageMeshError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Alpha(error) => Some(error),
            Self::Triangulation(error) => Some(error),
            _ => None,
        }
    }
}

impl From<AlphaContourError> for ImageMeshError {
    fn from(value: AlphaContourError) -> Self {
        Self::Alpha(value)
    }
}

impl From<AlphaTriangulationError> for ImageMeshError {
    fn from(value: AlphaTriangulationError) -> Self {
        Self::Triangulation(value)
    }
}

/// Build attachment-local mesh geometry from one image region and alpha input.
///
/// `region` is the source-pixel region `[x, y, width, height]` of the image
/// attachment, or `None` for the whole image. `size` is the image's displayed
/// size in rig units. The alpha mask must cover exactly that region, so
/// normalized UVs stay within `0..=1` and orientation does not depend on the
/// region offset.
///
/// # Errors
///
/// Returns [`ImageMeshError::InvalidSize`] for a non-finite or non-positive
/// `size`, [`ImageMeshError::RegionMismatch`] when the mask shape differs from
/// the region, [`ImageMeshError::Alpha`] for invalid coverage or threshold,
/// [`ImageMeshError::Triangulation`] for a rejected contour topology (including
/// an invalid density), [`ImageMeshError::EmptyMask`] when no solid pixel
/// reaches the threshold, and [`ImageMeshError::TooManyVertices`] when the
/// schema vertex limit is exceeded.
pub fn image_alpha_mesh(
    region: Option<[u16; 4]>,
    size: Vec2,
    alpha: &ImageAlphaInput,
) -> Result<ImageMeshGeometry, ImageMeshError> {
    if !size.is_finite() || size.x <= 0.0 || size.y <= 0.0 {
        return Err(ImageMeshError::InvalidSize { size });
    }

    if let Some([_, _, region_width, region_height]) = region
        && (u32::from(region_width) != alpha.width || u32::from(region_height) != alpha.height)
    {
        return Err(ImageMeshError::RegionMismatch {
            region_width: u32::from(region_width),
            region_height: u32::from(region_height),
            width: alpha.width,
            height: alpha.height,
        });
    }

    let mask = AlphaMask::new(alpha.width, alpha.height, alpha.coverage.clone())?;
    let options = ContourOptions::new(alpha.threshold)?;
    let contours = trace_alpha_contours(&mask, options)?;
    if contours.is_empty() {
        return Err(ImageMeshError::EmptyMask);
    }
    let triangulation = triangulate_alpha_contours_with_options(
        &contours,
        AlphaTriangulationOptions {
            grid_step: alpha.grid_step,
        },
    )?;
    if triangulation.is_empty() {
        return Err(ImageMeshError::EmptyMask);
    }

    let width = f64::from(alpha.width);
    let height = f64::from(alpha.height);
    if triangulation.vertices().len() > MAX_MESH_VERTICES {
        return Err(ImageMeshError::TooManyVertices {
            vertices: triangulation.vertices().len(),
            limit: MAX_MESH_VERTICES,
        });
    }

    let mut vertices = Vec::with_capacity(triangulation.vertices().len());
    let mut uvs = Vec::with_capacity(triangulation.vertices().len());
    for vertex in triangulation.vertices() {
        let [px, py] = vertex.as_f64();
        vertices.push(Vec2::new(
            (px - width / 2.0) * size.x / width,
            (height / 2.0 - py) * size.y / height,
        ));
        uvs.push(Vec2::new(px / width, py / height));
    }

    let mut triangles = Vec::with_capacity(triangulation.triangle_count());
    for triangle in triangulation.triangles() {
        let mut indices = [0u16; 3];
        for (slot, index) in indices.iter_mut().zip(triangle) {
            *slot = u16::try_from(*index)
                .map_err(|_| ImageMeshError::IndexOverflow { index: *index })?;
        }
        // The y flip reverses orientation; swapping two indices restores the
        // counter-clockwise winding the schema requires.
        triangles.push([indices[0], indices[2], indices[1]]);
    }

    Ok(ImageMeshGeometry {
        vertices,
        uvs,
        triangles,
    })
}

/// Replace one image attachment with a mesh attachment built from `alpha`.
///
/// The attachment's id, name, pivot, asset and source region are preserved,
/// and its slot binding is unchanged, so the converted part keeps its
/// placement and the original size mapping. Every check runs before the
/// document is touched.
///
/// # Errors
///
/// Returns [`ImageMeshError::UnknownSlot`] or
/// [`ImageMeshError::UnknownAttachment`] for missing references,
/// [`ImageMeshError::NotImage`] when the attachment is already a mesh or
/// another shape, and the [`image_alpha_mesh`] errors for unusable alpha data.
pub fn convert_image_attachment_to_mesh(
    document: &mut AnimDocument,
    slot: &SlotId,
    attachment: &AttachmentId,
    alpha: &ImageAlphaInput,
) -> Result<ImageMeshSummary, ImageMeshError> {
    if !document.slots.iter().any(|entry| &entry.id == slot) {
        return Err(ImageMeshError::UnknownSlot { slot: slot.clone() });
    }

    let mut found: Option<(usize, usize, usize)> = None;
    for (skin_index, skin) in document.skins.iter().enumerate() {
        for (slot_skin_index, slot_skin) in skin.slots.iter().enumerate() {
            if &slot_skin.slot != slot {
                continue;
            }
            for (attachment_index, entry) in slot_skin.attachments.iter().enumerate() {
                if &entry.id == attachment {
                    found = Some((skin_index, slot_skin_index, attachment_index));
                }
            }
        }
    }
    let Some((skin_index, slot_skin_index, attachment_index)) = found else {
        return Err(ImageMeshError::UnknownAttachment {
            slot: slot.clone(),
            attachment: attachment.clone(),
        });
    };

    let (asset, region, size) =
        match &document.skins[skin_index].slots[slot_skin_index].attachments[attachment_index].kind
        {
            AttachmentKind::Image {
                asset,
                region,
                size,
            } => (asset.clone(), *region, *size),
            _ => {
                return Err(ImageMeshError::NotImage {
                    attachment: attachment.clone(),
                });
            }
        };

    let geometry = image_alpha_mesh(region, size, alpha)?;
    let summary = ImageMeshSummary {
        vertices: geometry.vertices.len(),
        triangles: geometry.triangles.len(),
    };
    document.skins[skin_index].slots[slot_skin_index].attachments[attachment_index].kind =
        AttachmentKind::Mesh {
            asset,
            region,
            vertices: geometry.vertices,
            uvs: geometry.uvs,
            triangles: geometry.triangles,
            bone_influences: Vec::new(),
            bone_weight_locks: Vec::new(),
            corrective_shapes: Vec::new(),
        };
    Ok(summary)
}
