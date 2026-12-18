//! Blend-mode receipts for sprites and indexed meshes on a real host pass.
//!
//! Every pixel claim here is made through the production sprite and mesh
//! shaders on the test host's own device, target and caller-owned pass, and is
//! compared against an independent formula computed from the schema's straight
//! RGBA definitions. The crate's adapter only records draws.
//!
//! The matrix covers all four modes over transparent, dark, light and
//! translucent destinations, for both geometry shapes, plus zero-alpha draws,
//! per-draw mesh tints and interleaved sprite/mesh order. A separate receipt
//! asserts the backend is Metal.

#![cfg(feature = "wgpu")]

mod common;

use avengine_animator_render::{
    DrawItem, DrawList, Geometry, MESH_UNIFORM_BYTES, MeshUniforms, TextureBinding,
    TextureColorSpace, TextureImage,
};
use avengine_animator_schema::{BlendMode, SlotColor};

use common::capture::host::CaptureHost;

const SIZE: [u32; 2] = [40, 24];
const TEXEL: [u8; 4] = [200, 100, 50, 255];

/// Straight source colour = texel * tint, as the shaders compute it.
fn straight(texel: [u8; 4], tint: [f32; 4]) -> [f32; 4] {
    [
        f32::from(texel[0]) / 255.0 * tint[0],
        f32::from(texel[1]) / 255.0 * tint[1],
        f32::from(texel[2]) / 255.0 * tint[2],
        f32::from(texel[3]) / 255.0 * tint[3],
    ]
}

/// Composite one straight source over a straight destination.
fn blend(mode: BlendMode, src: [f32; 4], dst: [f32; 4]) -> [f32; 4] {
    let a = src[3];
    let alpha = a + dst[3] * (1.0 - a);
    let channel = |index: usize| match mode {
        BlendMode::Normal => src[index] * a + dst[index] * (1.0 - a),
        BlendMode::Additive => src[index] * a + dst[index],
        BlendMode::Multiply => dst[index] * (src[index] * a + 1.0 - a),
        BlendMode::Screen => 1.0 - (1.0 - dst[index]) * (1.0 - src[index] * a),
    };
    let alpha = match mode {
        BlendMode::Additive => dst[3],
        _ => alpha,
    };
    [channel(0), channel(1), channel(2), alpha]
}

fn to_u8(channel: f32) -> i32 {
    (channel.clamp(0.0, 1.0) * 255.0).round() as i32
}

fn expected(mode: BlendMode, texel: [u8; 4], tint: [f32; 4], dst: [u8; 4]) -> [i32; 4] {
    let dst = dst.map(|value| f32::from(value) / 255.0);
    let out = blend(mode, straight(texel, tint), dst);
    out.map(to_u8)
}

fn assert_pixel(actual: [u8; 4], expected: [i32; 4], message: &str) {
    let actual = actual.map(i32::from);
    for channel in 0..4 {
        assert!(
            (actual[channel] - expected[channel]).abs() <= 2,
            "{message}: channel {channel} actual {actual:?} expected {expected:?}"
        );
    }
}

fn clear(dst: [u8; 4]) -> wgpu::Color {
    wgpu::Color {
        r: f64::from(dst[0]) / 255.0,
        g: f64::from(dst[1]) / 255.0,
        b: f64::from(dst[2]) / 255.0,
        a: f64::from(dst[3]) / 255.0,
    }
}

fn texture() -> TextureImage {
    TextureImage::from_rgba8("blend", 1, 1, TextureColorSpace::Srgb, TEXEL.to_vec())
        .expect("1x1 blend texture")
}

fn list(items: Vec<DrawItem>) -> DrawList {
    DrawList {
        items,
        clips: Vec::new(),
    }
}

fn item(geometry: Geometry, blend: BlendMode, tint: [f32; 4]) -> DrawItem {
    DrawItem {
        slot: "slot".into(),
        attachment: "attachment".into(),
        layer: "layer".into(),
        draw_order: 0,
        blend,
        tint: SlotColor::new(
            f64::from(tint[0]),
            f64::from(tint[1]),
            f64::from(tint[2]),
            f64::from(tint[3]),
        ),
        dark_tint: None,
        texture: Some(TextureBinding {
            asset: "blend".into(),
            region: None,
        }),
        clip: None,
        geometry,
    }
}

fn quad() -> Geometry {
    Geometry::Quad {
        center_px: [SIZE[0] as f32 / 2.0, SIZE[1] as f32 / 2.0],
        size_px: [SIZE[0] as f32, SIZE[1] as f32],
        uv_rect: [0.0, 0.0, 1.0, 1.0],
    }
}

fn mesh(positions_px: Vec<[f32; 2]>) -> Geometry {
    Geometry::Mesh {
        positions_px,
        uvs: vec![[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]],
        indices: vec![0, 1, 2, 0, 2, 3],
    }
}

fn full_mesh() -> Geometry {
    mesh(vec![
        [0.0, 0.0],
        [SIZE[0] as f32, 0.0],
        [SIZE[0] as f32, SIZE[1] as f32],
        [0.0, SIZE[1] as f32],
    ])
}

#[derive(Clone, Copy)]
enum Shape {
    Sprite,
    Mesh,
}

impl Shape {
    fn geometry(self) -> Geometry {
        match self {
            Self::Sprite => quad(),
            Self::Mesh => full_mesh(),
        }
    }

    const fn name(self) -> &'static str {
        match self {
            Self::Sprite => "sprite",
            Self::Mesh => "mesh",
        }
    }
}

/// Destinations: transparent, dark, light and translucent, all exact `unorm8`.
const DESTINATIONS: [([u8; 4], &str); 4] = [
    ([0, 0, 0, 0], "transparent"),
    ([20, 24, 28, 255], "dark"),
    ([230, 232, 236, 255], "light"),
    ([30, 60, 90, 128], "translucent"),
];

const MODES: [BlendMode; 4] = [
    BlendMode::Normal,
    BlendMode::Additive,
    BlendMode::Multiply,
    BlendMode::Screen,
];

fn matrix(host: &mut CaptureHost, shape: Shape) {
    let tint = [0.8, 0.5, 0.25, 0.5];
    let texture = texture();
    for mode in MODES {
        for (dst, label) in DESTINATIONS {
            let image = host.capture_image(
                &list(vec![item(shape.geometry(), mode, tint)]),
                &texture,
                clear(dst),
            );
            let expected = expected(mode, TEXEL, tint, dst);
            assert_pixel(
                image.pixel(SIZE[0] / 2, SIZE[1] / 2),
                expected,
                &format!("{} {mode:?} over {label}", shape.name()),
            );
        }
    }
}

fn skip() -> Option<CaptureHost> {
    let host = CaptureHost::new(SIZE);
    if host.is_none() {
        println!("skipped: no wgpu adapter is available on this host");
    }
    host
}

#[test]
fn every_mode_blends_sprites_over_four_destinations() {
    let Some(mut host) = skip() else {
        return;
    };
    matrix(&mut host, Shape::Sprite);
}

#[test]
fn every_mode_blends_meshes_over_four_destinations() {
    let Some(mut host) = skip() else {
        return;
    };
    matrix(&mut host, Shape::Mesh);
}

#[test]
fn translucent_overlaps_match_the_formula_for_every_mode() {
    let Some(mut host) = skip() else {
        return;
    };
    let texture = texture();
    let base = [0.9, 0.7, 0.3, 1.0];
    let over = [0.2, 0.6, 0.9, 0.5];
    for mode in MODES {
        for (dst, label) in DESTINATIONS {
            let layer = [
                item(quad(), BlendMode::Normal, base),
                item(quad(), mode, over),
            ];
            let image = host.capture_image(&list(layer.to_vec()), &texture, clear(dst));
            let after_base = blend(
                BlendMode::Normal,
                straight(TEXEL, base),
                dst.map(|v| f32::from(v) / 255.0),
            );
            let after_over = blend(mode, straight(TEXEL, over), after_base);
            assert_pixel(
                image.pixel(SIZE[0] / 2, SIZE[1] / 2),
                after_over.map(to_u8),
                &format!("overlap {mode:?} over {label}"),
            );
        }
    }
}

#[test]
fn zero_alpha_draws_leave_every_destination_untouched() {
    let Some(mut host) = skip() else {
        return;
    };
    let texture = texture();
    let clear_source = [1.0, 1.0, 1.0, 0.0];
    for mode in MODES {
        for (dst, label) in DESTINATIONS {
            let image = host.capture_image(
                &list(vec![item(quad(), mode, clear_source)]),
                &texture,
                clear(dst),
            );
            assert_pixel(
                image.pixel(SIZE[0] / 2, SIZE[1] / 2),
                dst.map(i32::from),
                &format!("zero alpha {mode:?} over {label}"),
            );
        }
    }
}

#[test]
fn mesh_tint_is_per_draw_and_splits_the_batch() {
    let Some(mut host) = skip() else {
        return;
    };
    let texture = texture();
    let left = [0.25, 0.5, 0.75, 1.0];
    let right = [0.75, 0.5, 0.25, 0.6];
    let half = SIZE[0] as f32 / 2.0;
    let height = SIZE[1] as f32;
    let items = [
        item(
            mesh(vec![[0.0, 0.0], [half, 0.0], [half, height], [0.0, height]]),
            BlendMode::Normal,
            left,
        ),
        item(
            mesh(vec![
                [half, 0.0],
                [SIZE[0] as f32, 0.0],
                [SIZE[0] as f32, height],
                [half, height],
            ]),
            BlendMode::Normal,
            right,
        ),
    ];
    let dst = [0, 0, 0, 0];
    let image = host.capture_image(&list(items.to_vec()), &texture, clear(dst));
    assert_eq!(
        host.draws().len(),
        2,
        "different mesh tints stay separate draws"
    );
    assert_pixel(
        image.pixel(SIZE[0] / 4, SIZE[1] / 2),
        expected(BlendMode::Normal, TEXEL, left, dst),
        "left mesh tint",
    );
    assert_pixel(
        image.pixel(SIZE[0] * 3 / 4, SIZE[1] / 2),
        expected(BlendMode::Normal, TEXEL, right, dst),
        "right mesh tint",
    );
}

#[test]
fn interleaved_sprite_and_mesh_keep_the_list_order() {
    let Some(mut host) = skip() else {
        return;
    };
    let texture = texture();
    let dst = [10, 20, 30, 255];
    let mesh_tint = [0.9, 0.1, 0.1, 1.0];
    let sprite_tint = [0.1, 0.1, 0.9, 0.5];

    let mesh_then_sprite = [
        item(full_mesh(), BlendMode::Normal, mesh_tint),
        item(quad(), BlendMode::Screen, sprite_tint),
    ];
    let sprite_then_mesh = [
        item(quad(), BlendMode::Normal, sprite_tint),
        item(full_mesh(), BlendMode::Screen, mesh_tint),
    ];

    let first = host.capture_image(&list(mesh_then_sprite.to_vec()), &texture, clear(dst));
    let order = host
        .draws()
        .iter()
        .map(|(_, kind)| *kind)
        .collect::<Vec<_>>();
    assert_eq!(
        order,
        vec![
            avengine_animator_render::DrawKind::Triangles,
            avengine_animator_render::DrawKind::InstancedQuads,
        ],
        "draw log follows the list order"
    );
    let mesh_result = blend(
        BlendMode::Normal,
        straight(TEXEL, mesh_tint),
        dst.map(|v| f32::from(v) / 255.0),
    );
    let expected_first =
        blend(BlendMode::Screen, straight(TEXEL, sprite_tint), mesh_result).map(to_u8);

    let second = host.capture_image(&list(sprite_then_mesh.to_vec()), &texture, clear(dst));
    let sprite_result = blend(
        BlendMode::Normal,
        straight(TEXEL, sprite_tint),
        dst.map(|v| f32::from(v) / 255.0),
    );
    let expected_second =
        blend(BlendMode::Screen, straight(TEXEL, mesh_tint), sprite_result).map(to_u8);

    assert_pixel(
        first.pixel(SIZE[0] / 2, SIZE[1] / 2),
        expected_first,
        "mesh then sprite",
    );
    assert_pixel(
        second.pixel(SIZE[0] / 2, SIZE[1] / 2),
        expected_second,
        "sprite then mesh",
    );
    assert_ne!(
        expected_first, expected_second,
        "order changes the composited pixel"
    );
}

#[test]
fn blend_receipt_runs_on_real_metal() {
    let Some(mut host) = skip() else {
        return;
    };
    if host.adapter().backend != wgpu::Backend::Metal {
        println!(
            "skipped: this receipt needs a Metal adapter, got {:?}",
            host.adapter().backend
        );
        return;
    }
    println!(
        "blend receipt adapter: {} ({:?}), driver {}",
        host.adapter().name,
        host.adapter().backend,
        host.adapter().driver
    );
    matrix(&mut host, Shape::Sprite);
    matrix(&mut host, Shape::Mesh);
}

/// The uniform layout is the published one, not a test-local copy.
#[test]
fn mesh_uniform_is_the_published_64_byte_layout() {
    let frame = avengine_animator_render::SpriteUniforms::new(
        [SIZE[0] as f32, SIZE[1] as f32],
        None,
        [1, 1],
    )
    .expect("sprite frame");
    let uniform = MeshUniforms::from_sprite(frame, [0.25, 0.5, 0.75, 1.0], [0.1, 0.2, 0.3, 1.0]);
    assert_eq!(MESH_UNIFORM_BYTES, 64);
    assert_eq!(uniform.to_le_bytes().len(), MESH_UNIFORM_BYTES);
    assert_eq!(uniform.frame(), frame);
    assert_eq!(uniform.dark, [0.1, 0.2, 0.3, 1.0]);
    assert_eq!(uniform.tint, [0.25, 0.5, 0.75, 1.0]);
    assert_eq!(uniform.atlas_uv([0.5, 0.5]), frame.atlas_uv([0.5, 0.5]));
}
