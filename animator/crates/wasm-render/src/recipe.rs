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
use avengine_animator_runtime::SampleRequest;
use avengine_animator_schema::AnimDocument;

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
