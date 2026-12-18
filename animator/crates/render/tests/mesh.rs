//! Indexed-triangle mesh checks: upload, seams, winding, edits and pixels.
//!
//! The CPU half needs no GPU and always runs. The GPU half captures real frames
//! through the shared offscreen host, decodes the PNG and compares every
//! interior pixel with the source sprite sampled through the same region clamp
//! the shader applies. Fabric and Vine supply the weighted meshes; a linked
//! attachment, a deform override and a corrective shape supply the document
//! variants the draw list must render unchanged in shape.
//!
//! A CPU reference rasterizer stands in for the GPU triangle setup: it
//! interpolates the same triangle UVs, applies the same `SpriteUniforms` region
//! clamp and the same encoded-space straight-alpha blend, so a parity failure
//! names a real upload or interpolation difference instead of a tolerance.

use avengine_animator_render::{Frame, Geometry, Presentation};
use avengine_animator_runtime::{SampleRequest, mesh_drawables, sample};
use avengine_animator_schema::AnimDocument;

#[cfg(feature = "wgpu")]
use avengine_animator_render::{
    DrawItem, DrawList, TextureBinding, TextureColorSpace, TextureImage,
};
#[cfg(feature = "wgpu")]
use avengine_animator_schema::{AttachmentId, BlendMode, SlotColor, SlotId};

#[cfg(feature = "wgpu")]
mod common;

const FABRIC: &str = include_str!("../../../../examples/fabric/animator.ron");
const VINE: &str = include_str!("../../../../examples/vine/animator.ron");
#[cfg(feature = "wgpu")]
const MESH_PROJECT: &str = include_str!("../../../../reference/mesh/animator.ron");
#[cfg(feature = "wgpu")]
const METRICS: &str = include_str!("../../../../reference/metrics.json");

/// Margin around a fitted frame, in pixels.
#[cfg(feature = "wgpu")]
const MARGIN: u32 = 8;

/// Channel tolerance in 8-bit units: the GPU interpolates 8-bit texels while the
/// CPU reference interpolates floats.
#[cfg(feature = "wgpu")]
const TOLERANCE: i32 = 2;

fn document(ron: &str) -> AnimDocument {
    AnimDocument::from_ron(ron).expect("document parses")
}

#[cfg(feature = "wgpu")]
fn request(clip: &str, time_s: f64) -> SampleRequest {
    SampleRequest::clip(clip, "fabric", time_s)
}

#[cfg(feature = "wgpu")]
fn texture_from_png(asset: &str, path: &str) -> TextureImage {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(path);
    let image = common::capture::CaptureImage::decode(&std::fs::read(path).expect("source png"));
    let (width, height) = image.size();
    TextureImage::from_rgba8(asset, width, height, TextureColorSpace::Srgb, image.rgba)
        .expect("source texture")
}

/// Keep only textured mesh draws, so an untextured shape fallback cannot
/// pollute a mesh pixel comparison. Order is preserved.
#[cfg(feature = "wgpu")]
fn mesh_only(list: &DrawList) -> DrawList {
    DrawList {
        items: list
            .items
            .iter()
            .filter(|item| matches!(item.geometry, Geometry::Mesh { .. }) && item.texture.is_some())
            .cloned()
            .collect(),
        clips: list.clips.clone(),
    }
}

/// A presentation that fits `list` into a target with a fixed margin.
///
/// The probe frame uses a zero frame height, so its pixel Y is exactly negated
/// document Y; the returned presentation maps that box to the target.
#[cfg(feature = "wgpu")]
fn fit(list: &DrawList) -> (Presentation, [u32; 2]) {
    let mut min = [f32::INFINITY; 2];
    let mut max = [f32::NEG_INFINITY; 2];
    for item in &list.items {
        let (item_min, item_max) = item.geometry.bounds_px().expect("bounded geometry");
        for axis in 0..2 {
            min[axis] = min[axis].min(item_min[axis]);
            max[axis] = max[axis].max(item_max[axis]);
        }
    }
    assert!(
        min[0].is_finite() && max[0].is_finite(),
        "frame has geometry"
    );
    let width = (max[0] - min[0]).ceil() as u32 + 2 * MARGIN;
    let height = (max[1] - min[1]).ceil() as u32 + 2 * MARGIN;
    let frame_height = f64::from(height);
    let presentation = Presentation::new(
        1.0,
        1.0,
        [
            f64::from(MARGIN) - f64::from(min[0]),
            f64::from(max[1]) + f64::from(MARGIN),
        ],
        frame_height,
    );
    (presentation, [width, height])
}

/// Build a frame and the presentation/target that fits it.
#[cfg(feature = "wgpu")]
#[cfg(feature = "wgpu")]
fn fitted_frame(
    document: &AnimDocument,
    request: &SampleRequest,
) -> (Frame, Presentation, [u32; 2]) {
    let probe = Frame::from_document(
        document,
        request,
        Presentation::new(1.0, 1.0, [0.0, 0.0], 0.0),
    )
    .expect("probe frame");
    let probe = mesh_only(&probe.list);
    let (presentation, target) = fit(&probe);
    let frame = Frame::from_document(document, request, presentation).expect("fitted frame");
    (frame, presentation, target)
}

fn signed_area(a: [f32; 2], b: [f32; 2], c: [f32; 2]) -> f32 {
    (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])
}

fn signed_area_f64(a: [f64; 2], b: [f64; 2], c: [f64; 2]) -> f64 {
    (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])
}

#[cfg(feature = "wgpu")]
fn distance(a: [f32; 2], b: [f32; 2]) -> f32 {
    ((b[0] - a[0]).powi(2) + (b[1] - a[1]).powi(2))
        .sqrt()
        .max(1e-6)
}

/// CPU stand-in for GPU triangle setup.
///
/// Returns the interpolated region-relative UV of the closest triangle and the
/// distance in pixels from the pixel centre to its nearest edge. A negative
/// distance means the pixel centre is outside every triangle.
#[cfg(feature = "wgpu")]
fn raster_sample(
    positions: &[[f32; 2]],
    uvs: &[[f32; 2]],
    indices: &[u32],
    point: [f32; 2],
) -> Option<([f32; 2], f32)> {
    let mut winner: Option<([f32; 2], f32)> = None;
    for triangle in indices.chunks_exact(3) {
        let [ai, bi, ci] = [triangle[0], triangle[1], triangle[2]];
        let [a, b, c] = [
            positions[ai as usize],
            positions[bi as usize],
            positions[ci as usize],
        ];
        let area2 = signed_area(a, b, c);
        if area2.abs() < 1e-6 {
            continue;
        }
        let u = signed_area(point, b, c) / area2;
        let v = signed_area(a, point, c) / area2;
        let w = signed_area(a, b, point) / area2;
        let distance = [u, v, w]
            .into_iter()
            .zip([distance(b, c), distance(c, a), distance(a, b)])
            .map(|(bary, edge)| bary * area2.abs() / edge)
            .fold(f32::INFINITY, f32::min);
        let uv = [
            u * uvs[ai as usize][0] + v * uvs[bi as usize][0] + w * uvs[ci as usize][0],
            u * uvs[ai as usize][1] + v * uvs[bi as usize][1] + w * uvs[ci as usize][1],
        ];
        if winner.map_or(true, |(_, best)| distance > best) {
            winner = Some((uv, distance));
        }
    }
    winner
}

/// Expected straight-alpha premultiplied capture of one mesh item at a pixel.
#[cfg(feature = "wgpu")]
fn expected_pixel(
    item: &DrawItem,
    image: &TextureImage,
    target_px: [f32; 2],
    point: [f32; 2],
) -> Option<([u8; 4], f32)> {
    let Geometry::Mesh {
        positions_px,
        uvs,
        indices,
    } = &item.geometry
    else {
        return None;
    };
    let texture = item.texture.as_ref().expect("mesh item is textured");
    let (uv, distance) = raster_sample(positions_px, uvs, indices, point)?;
    let uniforms =
        avengine_animator_render::SpriteUniforms::new(target_px, texture.region, image.size())
            .expect("uniform");
    let sampled = image.sample_encoded(uniforms.atlas_uv(uv));
    // The mesh pass applies the draw's straight tint once, then premultiplies.
    let tint = item.straight_rgba();
    let straight = [
        sampled[0] * tint[0],
        sampled[1] * tint[1],
        sampled[2] * tint[2],
        sampled[3] * tint[3],
    ];
    let alpha = straight[3].clamp(0.0, 1.0);
    let channel = |value: f32| (value.clamp(0.0, 1.0) * 255.0).round() as u8;
    Some((
        [
            channel(straight[0] * alpha),
            channel(straight[1] * alpha),
            channel(straight[2] * alpha),
            channel(alpha),
        ],
        distance,
    ))
}

#[test]
fn presentation_reverses_triangle_winding() {
    for (name, ron, clip, time_s, skin) in [
        ("fabric", FABRIC, "breeze", 0.5, "fabric"),
        ("vine", VINE, "grow", 4.0, "vine"),
    ] {
        let document = document(ron);
        let request = SampleRequest::clip(clip, skin, time_s);
        let sampled = sample(&document, &request).expect("sample");
        let draws = mesh_drawables(&document, &sampled).expect("meshes");
        let presentation = Presentation::new(1.0, 1.0, [32.0, 200.0], 320.0);
        let frame = Frame::from_sample(&sampled, &draws, presentation).expect("frame");
        let mut checked = 0;
        for item in &frame.list.items {
            if !matches!(item.geometry, Geometry::Mesh { .. }) {
                continue;
            }
            let draw = draws
                .iter()
                .find(|draw| draw.slot == item.slot && draw.attachment == item.attachment)
                .expect("every mesh item has a mesh draw");
            let Geometry::Mesh {
                positions_px,
                indices,
                ..
            } = &item.geometry
            else {
                unreachable!();
            };
            for triangle in indices.chunks_exact(3) {
                let indices3 = [triangle[0], triangle[1], triangle[2]];
                let document_corners = indices3.map(|index| draw.positions[index as usize]);
                let pixel_corners = indices3.map(|index| positions_px[index as usize]);
                let document_area = signed_area_f64(
                    [document_corners[0].x, document_corners[0].y],
                    [document_corners[1].x, document_corners[1].y],
                    [document_corners[2].x, document_corners[2].y],
                );
                assert!(
                    document_area > 0.0,
                    "{name}: schema triangle is counter-clockwise in document space"
                );
                assert!(
                    signed_area(pixel_corners[0], pixel_corners[1], pixel_corners[2]) < 0.0,
                    "{name}: the single Y flip reverses screen winding"
                );
                checked += 1;
            }
        }
        assert!(checked > 8, "{name}: enough triangles were measured");
    }
}

#[cfg(feature = "wgpu")]
fn item_of(geometry: Geometry) -> DrawItem {
    DrawItem {
        slot: SlotId::from("slot"),
        attachment: AttachmentId::from("attachment"),
        layer: "layer".into(),
        draw_order: 0,
        blend: BlendMode::Normal,
        tint: SlotColor::WHITE,
        dark_tint: None,
        texture: Some(TextureBinding {
            asset: "atlas".into(),
            region: None,
        }),
        clip: None,
        geometry,
    }
}

#[cfg(feature = "wgpu")]
mod gpu {
    use super::*;
    use avengine_animator_render::DrawKind;
    use avengine_animator_render::FramePlan;
    use avengine_animator_runtime::mesh_drawables_with_deform;
    use avengine_animator_schema::{
        Attachment, AttachmentKind, ClipId, CorrectiveShapeId, Pivot, SCHEMA_VERSION_V3, Vec2,
    };

    use crate::common::capture::CaptureImage;
    use crate::common::capture::host::CaptureHost;

    #[test]
    fn sampled_mesh_triangles_upload_in_vertex_and_index_order() {
        let document = document(FABRIC);
        let sampled = sample(&document, &request("breeze", 0.5)).expect("sample");
        let draws = mesh_drawables(&document, &sampled).expect("meshes");
        let frame = Frame::from_sample(
            &sampled,
            &draws,
            Presentation::new(1.0, 1.0, [16.0, 160.0], 200.0),
        )
        .expect("frame");
        let plan = FramePlan::from_draw_list(&frame.list).expect("plan");

        let meshes: Vec<_> = frame
            .list
            .items
            .iter()
            .filter_map(|item| match &item.geometry {
                Geometry::Mesh {
                    positions_px,
                    uvs,
                    indices,
                } => Some((positions_px, uvs, indices)),
                Geometry::Quad { .. } => None,
            })
            .collect();
        assert_eq!(meshes.len(), 1, "fabric draws one mesh");
        let (positions_px, uvs, indices) = meshes[0];

        assert_eq!(plan.mesh_vertices.len(), positions_px.len());
        assert_eq!(plan.mesh_indices.len(), indices.len());
        for (index, vertex) in plan.mesh_vertices.iter().enumerate() {
            assert_eq!(vertex.position_px, positions_px[index]);
            assert_eq!(vertex.uv, uvs[index]);
        }
        assert_eq!(plan.mesh_indices, *indices, "indices start at vertex zero");

        let triangles: Vec<_> = plan
            .draws
            .iter()
            .filter(|draw| draw.kind == avengine_animator_render::DrawKind::Triangles)
            .collect();
        assert_eq!(triangles.len(), 1, "one triangle batch");
        assert_eq!(
            triangles[0].indices,
            0..indices.len() as u32,
            "the batch covers every uploaded index"
        );
    }

    #[test]
    fn seam_vertices_keep_separate_uvs_through_upload() {
        let seam = Geometry::Mesh {
            positions_px: vec![[0.0, 0.0], [4.0, 0.0], [0.0, 4.0], [4.0, 4.0]],
            // The right-edge vertices share the left positions but carry the other
            // half of the atlas, which only works as long as the upload never welds
            // vertices by position.
            uvs: vec![[0.0, 0.0], [1.0, 0.5], [0.0, 0.5], [1.0, 0.0]],
            indices: vec![0, 1, 2, 1, 3, 2],
        };
        let list = DrawList {
            items: vec![item_of(seam)],
            clips: Vec::new(),
        };
        let plan = FramePlan::from_draw_list(&list).expect("plan");
        assert_eq!(plan.mesh_vertices.len(), 4);
        assert_eq!(plan.mesh_vertices[1].uv, [1.0, 0.5]);
        assert_eq!(plan.mesh_vertices[3].uv, [1.0, 0.0]);
        assert_eq!(plan.mesh_indices.len(), 6);
        assert_ne!(
            plan.mesh_vertices[0].position_px, plan.mesh_vertices[1].position_px,
            "a seam keeps both vertices"
        );
    }

    fn skip(size: [u32; 2]) -> Option<CaptureHost> {
        let host = CaptureHost::new(size);
        if host.is_none() {
            println!("skipped: no wgpu adapter is available on this host");
        }
        host
    }

    /// Atlas of two solid halves used by the seam and interleaving checks.
    fn split_atlas() -> TextureImage {
        let mut bytes = Vec::new();
        for _ in 0_u32..8 {
            for x in 0_u32..8 {
                let color = if x < 4 {
                    [255, 0, 0, 255]
                } else {
                    [0, 255, 0, 255]
                };
                bytes.extend_from_slice(&color);
            }
        }
        TextureImage::from_rgba8("atlas", 8, 8, TextureColorSpace::Srgb, bytes).expect("atlas")
    }

    fn white_atlas(width: u32, height: u32) -> TextureImage {
        TextureImage::from_rgba8(
            "atlas",
            width,
            height,
            TextureColorSpace::Srgb,
            vec![255; (width * height * 4) as usize],
        )
        .expect("white atlas")
    }

    /// Compare a capture with the CPU reference rasterizer over interior pixels.
    fn parity(
        list: &DrawList,
        image: &TextureImage,
        capture: &CaptureImage,
    ) -> (usize, Vec<String>) {
        let target_px = [capture.width as f32, capture.height as f32];
        let mut probes = 0;
        let mut failures = Vec::new();
        for y in 0..capture.height {
            for x in 0..capture.width {
                let point = [x as f32 + 0.5, y as f32 + 0.5];
                let expected = list
                    .items
                    .iter()
                    .filter_map(|item| expected_pixel(item, image, target_px, point))
                    .reduce(|best, next| if next.1 >= best.1 { next } else { best });
                let captured = capture.pixel(x, y);
                match expected {
                    Some((expected, distance)) if distance >= 1.0 => {
                        probes += 1;
                        for channel in 0..4 {
                            let difference =
                                i32::from(captured[channel]) - i32::from(expected[channel]);
                            if difference.abs() > TOLERANCE {
                                failures.push(format!(
                                    "pixel {x},{y} channel {channel}: captured {captured:?} expected {expected:?}"
                                ));
                            }
                        }
                    }
                    Some((_, distance)) if distance <= -1.0 => {
                        if captured[3] > 2 {
                            failures.push(format!(
                                "pixel {x},{y} captured {captured:?} outside every triangle"
                            ));
                        }
                    }
                    _ => {}
                }
            }
        }
        (probes, failures)
    }

    #[test]
    fn seam_and_winding_render_from_the_uploaded_indices() {
        let atlas = split_atlas();
        let Some(mut host) = skip([8, 8]) else {
            return;
        };
        // A quad that samples only inside the red half of the atlas, with a
        // texel of margin so no bilinear tap reaches the green boundary.
        let seam = Geometry::Mesh {
            positions_px: vec![[0.0, 8.0], [8.0, 8.0], [8.0, 0.0], [0.0, 0.0]],
            uvs: vec![[0.0, 0.9], [0.375, 0.9], [0.375, 0.1], [0.0, 0.1]],
            indices: vec![0, 1, 2, 0, 2, 3],
        };
        let list = DrawList {
            items: vec![item_of(seam)],
            clips: Vec::new(),
        };
        let image = host.capture_image(&list, &atlas, wgpu::Color::TRANSPARENT);
        let decoded = CaptureImage::decode(&image.encode());
        assert_eq!(decoded, image);
        assert_eq!(decoded.pixel(0, 4), [255, 0, 0, 255], "left half is red");
        assert_eq!(
            decoded.pixel(7, 4),
            [255, 0, 0, 255],
            "right half samples the seam"
        );
        assert!(
            decoded.rgba.chunks_exact(4).all(|pixel| pixel[3] == 255),
            "the quad covers the whole target"
        );

        // Two meshes meeting at the seam: the left one samples the red half,
        // the right one the green half, so a welded UV would blend the middle.
        let left = item_of(Geometry::Mesh {
            positions_px: vec![[0.0, 8.0], [4.0, 8.0], [4.0, 0.0], [0.0, 0.0]],
            uvs: vec![[0.0, 0.9], [0.375, 0.9], [0.375, 0.1], [0.0, 0.1]],
            indices: vec![0, 1, 2, 0, 2, 3],
        });
        let mut right = item_of(Geometry::Mesh {
            positions_px: vec![[8.0, 8.0], [4.0, 8.0], [4.0, 0.0], [8.0, 0.0]],
            uvs: vec![[0.9, 0.9], [0.625, 0.9], [0.625, 0.1], [0.9, 0.1]],
            indices: vec![0, 1, 2, 0, 2, 3],
        });
        right.draw_order = 1;
        let mixed = DrawList {
            items: vec![left, right],
            clips: Vec::new(),
        };
        let half_image = host.capture_image(&mixed, &atlas, wgpu::Color::TRANSPARENT);
        assert_eq!(half_image.pixel(1, 4), [255, 0, 0, 255], "seam left");
        assert_eq!(half_image.pixel(6, 4), [0, 255, 0, 255], "seam right");
        assert_eq!(
            half_image.pixel(4, 4)[0],
            0,
            "no red survives past the seam"
        );
        let _ = half_image.write_evidence("mesh-seam-and-winding-8x8");

        // The pixel-to-clip Y flip undoes the presentation flip, so these
        // document counter-clockwise triangles stay front-facing and a host may
        // cull back faces with the default `Ccw` front face. Naming `Cw`
        // instead culls every one of them.
        host.set_cull(Some(false));
        let ccw = host.capture_image(&list, &atlas, wgpu::Color::TRANSPARENT);
        assert_eq!(
            ccw, decoded,
            "a Ccw front face keeps every animator triangle"
        );
        host.set_cull(Some(true));
        let culled = host.capture_image(&list, &atlas, wgpu::Color::TRANSPARENT);
        assert!(
            culled.rgba.chunks_exact(4).all(|pixel| pixel[3] == 0),
            "a Cw front face culls every animator triangle"
        );
        host.set_cull(None);
    }

    #[test]
    fn fabric_weighted_mesh_matches_the_source_sprite() {
        let document = document(FABRIC);
        let request = request("breeze", 0.5);
        let (frame, _, target) = fitted_frame(&document, &request);
        let list = mesh_only(&frame.list);
        let texture = texture_from_png("fabric", "../../../examples/fabric/parts/fabric.png");
        let Some(mut host) = skip(target) else {
            return;
        };
        let captured = host.capture_image(&list, &texture, wgpu::Color::TRANSPARENT);
        let decoded = CaptureImage::decode(&captured.encode());
        assert_eq!(decoded, captured);
        assert_eq!(
            host.draws()
                .iter()
                .map(|(_, kind)| *kind)
                .collect::<Vec<_>>(),
            vec![DrawKind::Triangles],
            "one triangle batch carries the whole weighted mesh"
        );
        let (probes, failures) = parity(&list, &texture, &decoded);
        if let Geometry::Mesh {
            positions_px,
            indices,
            ..
        } = &list.items[0].geometry
        {
            println!(
                "fabric breeze mesh: {} vertices, {} triangles, {probes} interior pixels",
                positions_px.len(),
                indices.len() / 3
            );
        }
        assert!(
            probes > 2000,
            "enough interior pixels were measured: {probes}"
        );
        assert!(
            failures.is_empty(),
            "{} parity failures, first: {:?}",
            failures.len(),
            failures.first()
        );
        let opaque = decoded.rgba.chunks_exact(4).filter(|p| p[3] == 255).count();
        assert!(opaque > 2000, "the cloth covers its fitted area: {opaque}");
        let _ = decoded.write_evidence("fabric-mesh-breeze-0.5");
    }

    #[test]
    fn fabric_edit_variants_reach_the_same_triangles() {
        let document = document(FABRIC);
        let request = request("gust", 0.25);
        let (frame, presentation, target) = fitted_frame(&document, &request);
        let base = mesh_only(&frame.list);
        let texture = texture_from_png("fabric", "../../../examples/fabric/parts/fabric.png");
        let Some(mut host) = skip(target) else {
            return;
        };
        let base_capture = host.capture_image(&base, &texture, wgpu::Color::TRANSPARENT);

        // A composed deform override, as a crossfade would supply it: every
        // vertex moves by five rig units across the cloth.
        let sampled = sample(&document, &request).expect("sample");
        let meshes = mesh_drawables(&document, &sampled).expect("meshes");
        let slot = meshes[0].slot.clone();
        let offsets = vec![Vec2::new(5.0, 0.0); meshes[0].positions.len()];
        let edited = mesh_drawables_with_deform(
            &document,
            &sampled,
            Some(&[avengine_animator_runtime::MeshDeformOverride { slot, offsets }]),
        )
        .expect("edited meshes");
        assert!(
            (edited[0].positions[0].x - (meshes[0].positions[0].x + 5.0)).abs() < 1e-9,
            "the override is applied once in rig units"
        );
        let edited_frame = Frame::from_sample(&sampled, &edited, presentation).expect("frame");
        let edited_list = mesh_only(&edited_frame.list);
        let edited_capture = host.capture_image(&edited_list, &texture, wgpu::Color::TRANSPARENT);
        let (probes, failures) = parity(&edited_list, &texture, &edited_capture);
        assert!(probes > 2000, "edited interior pixels: {probes}");
        assert!(
            failures.is_empty(),
            "edited mesh parity, first: {:?}",
            failures.first()
        );
        assert_ne!(
            edited_capture.rgba, base_capture.rgba,
            "the edited mesh reaches the target"
        );

        // A corrective shape on the same attachment: the driver bone at 45
        // degrees blends half of a ten-unit offset on the lower rows.
        let corrected = corrected_fabric();
        let corrected_request = SampleRequest {
            clip: None,
            pose: None,
            skin: "fabric".into(),
            time_s: 0.0,
        };
        let (control_frame, control_presentation, control_target) =
            fitted_frame(&corrected_control(), &corrected_request);
        let control_list = mesh_only(&control_frame.list);
        let corrected_frame =
            Frame::from_document(&corrected, &corrected_request, control_presentation)
                .expect("corrected frame");
        let corrected_list = mesh_only(&corrected_frame.list);
        let Some(mut corrective_host) = skip(control_target) else {
            return;
        };
        let control_capture =
            corrective_host.capture_image(&control_list, &texture, wgpu::Color::TRANSPARENT);
        let corrected_capture =
            corrective_host.capture_image(&corrected_list, &texture, wgpu::Color::TRANSPARENT);
        let (_, failures) = parity(&corrected_list, &texture, &corrected_capture);
        assert!(
            failures.is_empty(),
            "corrective mesh parity, first: {:?}",
            failures.first()
        );
        let Geometry::Mesh {
            positions_px: control_positions,
            ..
        } = &control_list.items[0].geometry
        else {
            unreachable!()
        };
        let Geometry::Mesh {
            positions_px: corrected_positions,
            ..
        } = &corrected_list.items[0].geometry
        else {
            unreachable!()
        };
        let moved = control_positions
            .iter()
            .zip(corrected_positions)
            .filter(|(control, corrected)| (control[1] - corrected[1]).abs() > 1.0)
            .count();
        assert!(moved > 0, "the corrective moves at least one vertex row");
        assert_ne!(
            corrected_capture.rgba, control_capture.rgba,
            "the corrective shape reaches the target"
        );
        let _ = corrected_capture.write_evidence("fabric-mesh-corrected");
        let _ = edited_capture.write_evidence("fabric-mesh-deformed");
    }

    /// Fabric with one corrective shape driven by `fold_a`, whose local pose is
    /// forty-five degrees.
    fn corrected_fabric() -> AnimDocument {
        let mut document = document(FABRIC);
        let attachment = panel_attachment_mut(&mut document);
        let AttachmentKind::Mesh {
            vertices,
            corrective_shapes,
            ..
        } = &mut attachment.kind
        else {
            panic!("fabric panel is a mesh");
        };
        let offsets = vertices
            .iter()
            .enumerate()
            .filter(|(_, vertex)| vertex.y < -75.0)
            .map(|(index, _)| avengine_animator_schema::MeshVertexOffset {
                vertex: index as u16,
                offset: Vec2::new(0.0, 10.0),
            })
            .collect();
        *corrective_shapes = vec![avengine_animator_schema::MeshCorrectiveShape {
            id: CorrectiveShapeId::new("sway"),
            name: "Sway".to_owned(),
            driver: "fold_a".into(),
            from_deg: 0.0,
            to_deg: 90.0,
            offsets,
        }];
        for node in &mut document.skeleton.nodes {
            if node.id.as_str() == "fold_a" {
                node.local.rotation_rad = std::f64::consts::FRAC_PI_4;
            }
        }
        document.validate().expect("corrected document validates");
        document
    }

    /// The same posed document without correctives, so the difference is the
    /// corrective alone.
    fn corrected_control() -> AnimDocument {
        let mut document = corrected_fabric();
        if let AttachmentKind::Mesh {
            corrective_shapes, ..
        } = &mut panel_attachment_mut(&mut document).kind
        {
            corrective_shapes.clear();
        }
        document
    }

    fn panel_attachment_mut(document: &mut AnimDocument) -> &mut Attachment {
        let skin = document
            .skins
            .iter_mut()
            .find(|skin| skin.id.as_str() == "fabric")
            .expect("fabric skin");
        let slot = skin
            .slots
            .iter_mut()
            .find(|slot| slot.slot.as_str() == "cloth")
            .expect("cloth slot");
        slot.attachments
            .iter_mut()
            .find(|attachment| attachment.id.as_str() == "panel")
            .expect("panel attachment")
    }

    fn linked_fabric() -> (AnimDocument, SampleRequest) {
        let mut document = document(FABRIC);
        document.schema_version = SCHEMA_VERSION_V3;
        let skin = document
            .skins
            .iter_mut()
            .find(|skin| skin.id.as_str() == "fabric")
            .expect("fabric skin");
        let slot = skin
            .slots
            .iter_mut()
            .find(|slot| slot.slot.as_str() == "cloth")
            .expect("cloth slot");
        let source = slot.attachments[0].clone();
        slot.attachments.push(Attachment {
            id: AttachmentId::from("panel_link"),
            name: "Panel link".to_owned(),
            pivot: Pivot {
                offset: source.pivot.offset,
                rotation_rad: source.pivot.rotation_rad,
            },
            kind: AttachmentKind::LinkedMesh {
                source: source.id.clone(),
                asset: "fabric".into(),
                region: None,
            },
        });
        document
            .slots
            .iter_mut()
            .find(|slot| slot.id.as_str() == "cloth")
            .expect("cloth document slot")
            .default_attachment = Some(AttachmentId::from("panel_link"));
        document.validate().expect("linked document validates");
        (document, request("breeze", 0.5))
    }

    #[test]
    fn fabric_linked_mesh_renders_the_shared_geometry() {
        let (linked, linked_request) = linked_fabric();
        let sampled = sample(&linked, &linked_request).expect("sample");
        let meshes = mesh_drawables(&linked, &sampled).expect("meshes");
        assert_eq!(meshes.len(), 1);
        assert_eq!(meshes[0].attachment.as_str(), "panel_link");
        assert_eq!(
            meshes[0].source_attachment.as_str(),
            "panel",
            "the link reports its source attachment"
        );

        let (linked_frame, _, target) = fitted_frame(&linked, &linked_request);
        let linked_list = mesh_only(&linked_frame.list);
        let texture = texture_from_png("fabric", "../../../examples/fabric/parts/fabric.png");
        let Some(mut host) = skip(target) else {
            return;
        };
        let linked_capture = host.capture_image(&linked_list, &texture, wgpu::Color::TRANSPARENT);

        let concrete = document(FABRIC);
        let concrete_request = request("breeze", 0.5);
        let (concrete_frame, _, _) = fitted_frame(&concrete, &concrete_request);
        let concrete_list = mesh_only(&concrete_frame.list);
        let concrete_capture =
            host.capture_image(&concrete_list, &texture, wgpu::Color::TRANSPARENT);
        assert_eq!(
            linked_capture, concrete_capture,
            "a linked mesh draws the shared geometry and weights unchanged"
        );
        let (_, failures) = parity(&linked_list, &texture, &linked_capture);
        assert!(failures.is_empty(), "linked mesh parity");
        let _ = linked_capture.write_evidence("fabric-mesh-linked");
    }

    #[test]
    fn vine_weighted_mesh_matches_the_source_sprite() {
        let document = document(VINE);
        let request = SampleRequest::clip("grow", "vine", 4.0);
        let (frame, _, target) = fitted_frame(&document, &request);
        let list = mesh_only(&frame.list);
        let texture = texture_from_png("vine", "../../../examples/vine/parts/vine.png");
        let Some(mut host) = skip(target) else {
            return;
        };
        let captured = host.capture_image(&list, &texture, wgpu::Color::TRANSPARENT);
        let decoded = CaptureImage::decode(&captured.encode());
        assert_eq!(decoded, captured);
        let (probes, failures) = parity(&list, &texture, &decoded);
        if let Geometry::Mesh {
            positions_px,
            indices,
            ..
        } = &list.items[0].geometry
        {
            println!(
                "vine grow mesh: {} vertices, {} triangles, {probes} interior pixels",
                positions_px.len(),
                indices.len() / 3
            );
        }
        assert!(probes > 500, "enough interior pixels: {probes}");
        assert!(
            failures.is_empty(),
            "{} parity failures, first: {:?}",
            failures.len(),
            failures.first()
        );
        let covered = decoded.rgba.chunks_exact(4).filter(|p| p[3] > 0).count();
        assert!(covered > 400, "the vine strip renders: {covered}");
        let _ = decoded.write_evidence("vine-mesh-grow-4.0");
    }

    #[test]
    fn mixed_sprite_and_mesh_batches_keep_their_order() {
        let atlas = split_atlas();
        let Some(mut host) = skip([8, 8]) else {
            return;
        };
        let quad = DrawItem {
            slot: "quad".into(),
            attachment: "quad".into(),
            layer: "layer".into(),
            draw_order: 0,
            blend: BlendMode::Normal,
            tint: SlotColor::WHITE,
            dark_tint: None,
            texture: Some(TextureBinding {
                asset: "atlas".into(),
                region: None,
            }),
            clip: None,
            geometry: Geometry::Quad {
                center_px: [2.0, 4.0],
                size_px: [4.0, 8.0],
                uv_rect: [0.0, 0.0, 0.5, 1.0],
            },
        };
        // The mesh samples the green half at every vertex, so it hides the quad
        // only when it is recorded after it.
        let mesh = item_of(Geometry::Mesh {
            positions_px: vec![[0.0, 0.0], [8.0, 0.0], [8.0, 8.0], [0.0, 8.0]],
            uvs: vec![[0.75, 0.25]; 4],
            indices: vec![0, 1, 2, 0, 2, 3],
        });
        let quad_first = DrawList {
            items: vec![quad.clone(), mesh.clone()],
            clips: Vec::new(),
        };
        let image = host.capture_image(&quad_first, &atlas, wgpu::Color::TRANSPARENT);
        assert_eq!(
            host.draws()
                .iter()
                .map(|(_, kind)| *kind)
                .collect::<Vec<_>>(),
            vec![DrawKind::InstancedQuads, DrawKind::Triangles],
            "the plan keeps the sample order"
        );
        assert_eq!(
            image.pixel(1, 4),
            [0, 255, 0, 255],
            "the mesh is drawn last"
        );

        let mesh_first = DrawList {
            items: vec![mesh, quad],
            clips: Vec::new(),
        };
        let reversed = host.capture_image(&mesh_first, &atlas, wgpu::Color::TRANSPARENT);
        assert_eq!(
            host.draws()
                .iter()
                .map(|(_, kind)| *kind)
                .collect::<Vec<_>>(),
            vec![DrawKind::Triangles, DrawKind::InstancedQuads],
            "the reversed list records the reversed order"
        );
        assert_eq!(
            reversed.pixel(1, 4),
            [255, 0, 0, 255],
            "the quad is drawn last"
        );
    }

    #[test]
    fn reference_mesh_silhouettes_match_the_stage_camera() {
        use avengine_animator_render::{Camera, Viewport};

        let document = document(MESH_PROJECT);
        let metrics: serde_json::Value = serde_json::from_str(METRICS).expect("reference metrics");
        let samples = metrics["samples"].as_object().expect("samples");
        let mut checked = 0;
        for (name, sample) in samples {
            if sample["project"].as_str() != Some("mesh") {
                continue;
            }
            let request = SampleRequest {
                clip: sample["clip"].as_str().map(ClipId::from),
                pose: sample["pose"].as_str().map(Into::into),
                skin: sample["skin"].as_str().expect("skin").into(),
                time_s: sample["time_s"].as_f64().expect("time"),
            };
            let recorded = sample["meshes"][0]["positions"]
                .as_array()
                .expect("mesh positions");
            let positions: Vec<Vec2> = recorded
                .iter()
                .map(|point| {
                    Vec2::new(point[0].as_f64().expect("x"), point[1].as_f64().expect("y"))
                })
                .collect();
            let mut min = Vec2::new(f64::INFINITY, f64::INFINITY);
            let mut max = Vec2::new(f64::NEG_INFINITY, f64::NEG_INFINITY);
            for point in &positions {
                min = Vec2::new(min.x.min(point.x), min.y.min(point.y));
                max = Vec2::new(max.x.max(point.x), max.y.max(point.y));
            }
            let width = 96.0;
            let height = (width * (max.y - min.y) / (max.x - min.x)).ceil();
            let viewport = Viewport::new(width, height, 1.0).expect("viewport");
            let camera = Camera::framed(min, max, viewport).expect("camera");
            let frame =
                Frame::from_document_with_camera(&document, &request, camera).expect("frame");
            let list = frame.list.clone();
            let target = [width as u32, height as u32];
            let Some(mut host) = skip(target) else {
                return;
            };
            let white = white_atlas(16, 16);
            let captured = host.capture_image(&list, &white, wgpu::Color::TRANSPARENT);
            let decoded = CaptureImage::decode(&captured.encode());

            let mut expected = [[f64::INFINITY; 2], [f64::NEG_INFINITY; 2]];
            for point in &positions {
                let pixel = camera.project(*point).expect("projection");
                for axis in 0..2 {
                    let value = if axis == 0 { pixel[0] } else { pixel[1] };
                    expected[0][axis] = expected[0][axis].min(value);
                    expected[1][axis] = expected[1][axis].max(value);
                }
            }
            let mut actual = [[u32::MAX; 2], [0_u32; 2]];
            for y in 0..decoded.height {
                for x in 0..decoded.width {
                    if decoded.pixel(x, y)[3] > 0 {
                        actual[0] = [actual[0][0].min(x), actual[0][1].min(y)];
                        actual[1] = [actual[1][0].max(x), actual[1][1].max(y)];
                    }
                }
            }
            assert!(
                actual[0][0] != u32::MAX,
                "{name}: the reference mesh reaches the target"
            );
            for axis in 0..2 {
                assert!(
                    (f64::from(actual[0][axis]) - expected[0][axis]).abs() <= 1.5,
                    "{name}: silhouette min axis {axis} is {} vs {}",
                    actual[0][axis],
                    expected[0][axis]
                );
                assert!(
                    (f64::from(actual[1][axis]) - expected[1][axis]).abs() <= 1.5,
                    "{name}: silhouette max axis {axis} is {} vs {}",
                    actual[1][axis],
                    expected[1][axis]
                );
            }
            checked += 1;
        }
        assert_eq!(checked, 5, "every reference mesh sample is measured");
    }
}
