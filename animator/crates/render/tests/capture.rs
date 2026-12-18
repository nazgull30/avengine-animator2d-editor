//! Window-free capture checks: readback row padding, top-down orientation,
//! straight alpha and PNG round trips, plus a real offscreen pass on Metal.
//!
//! The CPU half needs no GPU and always runs. The GPU half owns the instance,
//! device, offscreen target, pass and submission like a real host and prints a
//! skip reason when no adapter is available.

mod common;

use common::capture::{
    COPY_BYTES_PER_ROW_ALIGNMENT, CaptureImage, padded_bytes_per_row, tight_rows,
};

/// Corner colours of the deterministic fixture: red, green, blue, white.
const FIXTURE: [[u8; 4]; 4] = [
    [255, 0, 0, 255],
    [0, 255, 0, 255],
    [0, 0, 255, 255],
    [255, 255, 255, 255],
];

#[test]
fn readback_strips_the_256_byte_row_padding() {
    assert_eq!(COPY_BYTES_PER_ROW_ALIGNMENT, 256);
    // An odd width needs padding: 37 * 4 = 148 bytes of pixels, 256-byte rows.
    assert_eq!(padded_bytes_per_row(1), 256);
    assert_eq!(padded_bytes_per_row(37), 256);
    assert_eq!(padded_bytes_per_row(63), 256);
    assert_eq!(padded_bytes_per_row(64), 256);
    assert_eq!(padded_bytes_per_row(65), 512);

    for width in [1_u32, 2, 37, 63, 64, 65, 129] {
        let height = 5;
        let stride = padded_bytes_per_row(width) as usize;
        let mut mapped = Vec::new();
        for row in 0..height {
            for column in 0..width {
                mapped.extend_from_slice(&[(row + 1) as u8, column as u8, 0xAA_u8, 0xFF_u8]);
            }
            // Sentinel padding that must never reach the image.
            mapped.resize(mapped.len() + stride - (width as usize * 4), 0xAA);
        }
        let tight = tight_rows(&mapped, width, height);
        assert_eq!(tight.len(), width as usize * height as usize * 4);
        for row in 0..height {
            for column in 0..width {
                let offset = (row as usize * width as usize + column as usize) * 4;
                assert_eq!(
                    &tight[offset..offset + 4],
                    &[(row + 1) as u8, column as u8, 0xAA, 0xFF],
                    "row {row} column {column} of width {width}"
                );
            }
        }
        assert!(
            tight.chunks_exact(4).all(|pixel| pixel[3] == 0xFF),
            "no padding sentinel survives in width {width}"
        );
    }
}

#[test]
fn png_round_trip_keeps_orientation_and_alpha() {
    // Two rows with distinct colours and a transparent, a half and an opaque
    // alpha, so a flipped row or a dropped alpha channel cannot pass.
    let image = CaptureImage::new(
        3,
        2,
        vec![
            255, 0, 0, 0, 0, 255, 0, 128, 0, 0, 255, 255, 10, 20, 30, 255, 40, 50, 60, 0, 70, 80,
            90, 128,
        ],
    );
    let encoded = image.encode();
    assert_eq!(
        &encoded[..8],
        b"\x89PNG\r\n\x1a\n".as_slice(),
        "PNG signature"
    );
    assert_eq!(image.encode(), encoded, "encoding is deterministic");
    let decoded = CaptureImage::decode(&encoded);
    assert_eq!(decoded, image);
    assert_eq!(decoded.size(), (3, 2));
    assert_eq!(decoded.pixel(0, 0), [255, 0, 0, 0]);
    assert_eq!(decoded.pixel(1, 0), [0, 255, 0, 128]);
    assert_eq!(decoded.pixel(2, 1), [70, 80, 90, 128]);
    assert_eq!(decoded.pixel(0, 1), [10, 20, 30, 255]);
}

#[test]
fn shipped_owl_texture_decodes_top_down_with_alpha() {
    // The first evidence texture is also the reader check: the shipped Owl body
    // PNG must decode to straight-alpha RGBA8 with a transparent border.
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../examples/owl/parts/body.png");
    let bytes = std::fs::read(&path).expect("owl body texture");
    let image = CaptureImage::decode(&bytes);
    assert_eq!(image.size(), (496, 392));
    assert_eq!(image.pixel(0, 0), [255, 255, 255, 0], "transparent border");
    let opaque = image.rgba.chunks_exact(4).filter(|p| p[3] == 255).count();
    assert!(opaque > 1000, "owl has an opaque interior: {opaque}");
}

#[cfg(feature = "wgpu")]
mod gpu {
    use avengine_animator_render::{
        DrawItem, DrawList, Geometry, TextureBinding, TextureColorSpace, TextureImage,
    };
    use avengine_animator_schema::{BlendMode, SlotColor};

    use super::common::capture::host::CaptureHost;
    use super::*;

    const ODD: [u32; 2] = [37, 21];

    fn list(items: Vec<DrawItem>) -> DrawList {
        DrawList {
            items,
            clips: Vec::new(),
        }
    }

    /// The deterministic 2x2 fixture as a validated animator texture.
    fn fixture_texture() -> TextureImage {
        TextureImage::from_rgba8("fixture", 2, 2, TextureColorSpace::Srgb, FIXTURE.concat())
            .expect("fixture texture")
    }

    fn quad(center_px: [f32; 2], size_px: [f32; 2], tint: SlotColor) -> DrawItem {
        DrawItem {
            slot: "slot".into(),
            attachment: "attachment".into(),
            layer: "layer".into(),
            draw_order: 0,
            blend: BlendMode::Normal,
            tint,
            dark_tint: None,
            texture: Some(TextureBinding {
                asset: "fixture".into(),
                region: None,
            }),
            clip: None,
            geometry: Geometry::Quad {
                center_px,
                size_px,
                uv_rect: [0.0, 0.0, 1.0, 1.0],
            },
        }
    }

    /// Full-target quad sampling the whole fixture texture.
    fn covered() -> DrawList {
        list(vec![quad(
            [ODD[0] as f32 / 2.0, ODD[1] as f32 / 2.0],
            [ODD[0] as f32, ODD[1] as f32],
            SlotColor::WHITE,
        )])
    }

    fn skip() -> Option<CaptureHost> {
        let host = CaptureHost::new(ODD);
        if host.is_none() {
            println!("skipped: no wgpu adapter is available on this host");
        }
        host
    }

    #[test]
    fn odd_width_capture_reads_known_corner_colours_without_padding() {
        let Some(mut host) = skip() else {
            return;
        };
        let image = host.capture_image(&covered(), &fixture_texture(), wgpu::Color::TRANSPARENT);
        assert_eq!(image.size(), (ODD[0], ODD[1]));
        assert_eq!(padded_bytes_per_row(ODD[0]), 256);
        assert!(
            (ODD[0] * 4) < 256,
            "an odd width leaves padding the reader must drop"
        );

        // Read the PNG back, not the mapped buffer, so the evidence file and the
        // assertions describe the same bytes.
        let decoded = CaptureImage::decode(&image.encode());
        assert_eq!(decoded, image);

        // Top row: red left, green right. Bottom row: blue left, white right.
        assert_eq!(decoded.pixel(0, 0), FIXTURE[0]);
        assert_eq!(decoded.pixel(ODD[0] - 1, 0), FIXTURE[1]);
        assert_eq!(decoded.pixel(0, ODD[1] - 1), FIXTURE[2]);
        assert_eq!(decoded.pixel(ODD[0] - 1, ODD[1] - 1), FIXTURE[3]);
        // Every pixel is covered, so no transparent padding sentinel appears.
        assert!(
            decoded.rgba.chunks_exact(4).all(|pixel| pixel[3] == 255),
            "a fully covered target has no transparent pixel"
        );
        // Orientation along each row, not only at the corners: red fades out to
        // the right on the top row and in on the bottom row, while blue grows
        // from the top row to the bottom row of the same column.
        assert!(decoded.pixel(0, 0)[0] > decoded.pixel(ODD[0] / 2, 0)[0]);
        assert!(decoded.pixel(0, 0)[0] > decoded.pixel(ODD[0] - 1, 0)[0]);
        assert!(decoded.pixel(0, ODD[1] - 1)[0] < decoded.pixel(ODD[0] - 1, ODD[1] - 1)[0]);
        assert!(decoded.pixel(0, 0)[2] < decoded.pixel(0, ODD[1] - 1)[2]);

        image.write_evidence("fixture-37x21");
    }

    #[test]
    fn capture_keeps_transparent_background_and_partial_alpha_edges() {
        let Some(mut host) = skip() else {
            return;
        };
        let opaque = quad([10.5, 6.5], [8.0, 6.0], SlotColor::WHITE);
        let mut half = quad(
            [26.5, 14.5],
            [10.0, 8.0],
            SlotColor::new(1.0, 1.0, 1.0, 0.5),
        );
        // One texel only, so every pixel of the half-alpha quad samples the
        // same opaque white and the edge alpha is easy to read.
        if let Geometry::Quad { uv_rect, .. } = &mut half.geometry {
            *uv_rect = [0.75, 0.75, 0.75, 0.75];
        }
        let image = host.capture_image(
            &list(vec![opaque, half]),
            &fixture_texture(),
            wgpu::Color::TRANSPARENT,
        );
        let decoded = CaptureImage::decode(&image.encode());
        assert_eq!(decoded, image);

        // A cleared background stays fully transparent black.
        assert_eq!(decoded.pixel(0, 0), [0, 0, 0, 0]);
        assert_eq!(decoded.pixel(ODD[0] - 1, 0), [0, 0, 0, 0]);
        // The opaque quad keeps alpha 255; its edge pixel is fully covered.
        assert_eq!(decoded.pixel(7, 4), [255, 0, 0, 255]);
        // The half-alpha quad keeps a partially transparent edge: a white tint
        // at alpha 0.5 stays rgb 1.0, so the normal blend premultiplies it to
        // 128 with alpha 128 instead of dropping the edge to opaque or zero.
        let edge = decoded.pixel(22, 11);
        assert!(edge[3] == 127 || edge[3] == 128, "partial alpha: {edge:?}");
        assert!(
            edge[0] == edge[1] && edge[1] == edge[2],
            "tinted white keeps equal channels: {edge:?}"
        );
        assert!(
            edge[0].abs_diff(128) <= 1,
            "the normal blend premultiplies the tint by its alpha: {edge:?}"
        );
        image.write_evidence("alpha-edges-37x21");
    }

    #[test]
    fn repeat_captures_are_identical_and_never_accumulate() {
        let Some(mut host) = skip() else {
            return;
        };
        let texture = fixture_texture();
        let first = host.capture(&covered(), &texture, wgpu::Color::TRANSPARENT);
        let second = host.capture(&covered(), &texture, wgpu::Color::TRANSPARENT);
        assert_eq!(first, second, "a repeat capture is byte identical");
        let first_png = CaptureImage::new(ODD[0], ODD[1], first.clone()).encode();
        let second_png = CaptureImage::new(ODD[0], ODD[1], second).encode();
        assert_eq!(first_png, second_png, "the repeat PNG is identical");

        // An empty frame after a drawn one must clear, not keep the old pixels.
        let cleared = host.capture(&list(Vec::new()), &texture, wgpu::Color::TRANSPARENT);
        assert!(
            cleared.iter().all(|byte| *byte == 0),
            "a cleared capture has no stale pixel"
        );
    }

    #[test]
    fn owl_body_texture_captures_top_down_on_metal() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../examples/owl/parts/body.png");
        let source = CaptureImage::decode(&std::fs::read(&path).expect("owl body texture"));
        let (width, height) = source.size();
        let Some(mut host) = CaptureHost::new([width, height]) else {
            println!("skipped: no wgpu adapter is available on this host");
            return;
        };
        if host.adapter().backend != wgpu::Backend::Metal {
            println!(
                "skipped: this receipt needs a Metal adapter, got {:?}",
                host.adapter().backend
            );
            return;
        }
        let texture = TextureImage::from_rgba8(
            "body",
            width,
            height,
            TextureColorSpace::Srgb,
            source.rgba.clone(),
        )
        .expect("owl body texture");
        let mut item = quad(
            [width as f32 / 2.0, height as f32 / 2.0],
            [width as f32, height as f32],
            SlotColor::WHITE,
        );
        item.texture = Some(TextureBinding {
            asset: "body".into(),
            region: None,
        });

        let image = host.capture_image(&list(vec![item]), &texture, wgpu::Color::TRANSPARENT);
        let decoded = CaptureImage::decode(&image.encode());
        assert_eq!(decoded, image);
        assert_eq!(decoded.size(), source.size());
        // A transparent straight-alpha texel blends to transparent black over
        // a transparent clear: the alpha must stay zero and the hidden RGB is
        // not evidence.
        assert_eq!(decoded.pixel(0, 0)[3], 0, "transparent border");
        assert_eq!(decoded.pixel(width - 1, height - 1)[3], 0);

        // Probe opaque source texels across all four quadrants: a flipped row or
        // column would sample a different texel.
        let mut probes = 0;
        let mut x = 7;
        while x < width && probes < 6 {
            let y = (x * 37) % height;
            let expected = source.pixel(x, y);
            if expected[3] == 255 {
                let actual = decoded.pixel(x, y);
                for channel in 0..4 {
                    let difference = i32::from(actual[channel]) - i32::from(expected[channel]);
                    assert!(
                        difference.abs() <= 1,
                        "probe {x},{y} channel {channel}: {actual:?} vs {expected:?}"
                    );
                }
                probes += 1;
            }
            x += 53;
        }
        assert!(probes >= 3, "enough opaque Owl probes were measured");

        let opaque = decoded.rgba.chunks_exact(4).filter(|p| p[3] == 255).count();
        assert!(opaque > 1000, "owl renders an opaque interior: {opaque}");
        image.write_evidence("owl-body-496x392");
    }
}
