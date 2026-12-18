//! Two-color dark tint: the runtime palette-map semantics on the CPU and real
//! GPU pixel probes for both texture paths.
//!
//! The dark end is the gain at a black source texel and the light end at a
//! white one, weighted by Rec. 709 luminance of the straight texel. A slot
//! without a dark end keeps the single-tint result exactly, which the legacy
//! equality probe checks byte for byte.
//!
//! Every pixel claim below is a text metric from a captured target: no image is
//! written or read by a person. GPU tests print one skip line and return when
//! no adapter exists.

use avengine_animator_render::{
    DrawItem, DrawList, Geometry, MESH_UNIFORM_BYTES, MeshUniforms, QuadInstance,
    SPRITE_INSTANCE_ATTRIBUTES, TextureBinding,
};
use avengine_animator_schema::{BlendMode, SlotColor};

#[cfg(feature = "wgpu")]
mod common;

const TARGET: u32 = 8;

/// Straight two-color gain for one source texel, mirroring the shaders.
fn gain(dark: [f64; 4], light: [f64; 4], source: [f64; 4]) -> [f64; 4] {
    let luma = (0.2126 * source[0] + 0.7152 * source[1] + 0.0722 * source[2]).clamp(0.0, 1.0);
    [0, 1, 2, 3].map(|channel| dark[channel] + (light[channel] - dark[channel]) * luma)
}

fn straight(texel: [u8; 4], dark: Option<[f64; 4]>, light: [f64; 4]) -> [f64; 4] {
    let source = [0, 1, 2, 3].map(|channel| f64::from(texel[channel]) / 255.0);
    let gain = match dark {
        // Absent dark end: the light multiplier applies alone, exactly as the
        // single tint always did.
        None => light,
        Some(dark) => gain(dark, light, source),
    };
    [
        source[0] * gain[0],
        source[1] * gain[1],
        source[2] * gain[2],
        source[3] * gain[3],
    ]
}

fn byte(value: f64) -> u8 {
    (value.clamp(0.0, 1.0) * 255.0).round() as u8
}

/// Premultiplied source-over over an opaque or transparent backdrop.
fn composite(mode: BlendMode, source: [f64; 4], dst: [u8; 4]) -> [u8; 4] {
    let dst = [0, 1, 2, 3].map(|channel| f64::from(dst[channel]) / 255.0);
    let s = [
        source[0] * source[3],
        source[1] * source[3],
        source[2] * source[3],
    ];
    let a = source[3];
    let out = match mode {
        BlendMode::Normal => [
            s[0] + dst[0] * (1.0 - a),
            s[1] + dst[1] * (1.0 - a),
            s[2] + dst[2] * (1.0 - a),
            a + dst[3] * (1.0 - a),
        ],
        BlendMode::Additive => [s[0] + dst[0], s[1] + dst[1], s[2] + dst[2], dst[3]],
        BlendMode::Multiply => [
            dst[0] * (s[0] + 1.0 - a),
            dst[1] * (s[1] + 1.0 - a),
            dst[2] * (s[2] + 1.0 - a),
            a + dst[3] * (1.0 - a),
        ],
        BlendMode::Screen => [
            s[0] + dst[0] * (1.0 - s[0]),
            s[1] + dst[1] * (1.0 - s[1]),
            s[2] + dst[2] * (1.0 - s[2]),
            a + dst[3] * (1.0 - a),
        ],
    };
    out.map(byte)
}

fn item(
    region: Option<[u16; 4]>,
    geometry: Geometry,
    blend: BlendMode,
    light: SlotColor,
    dark: Option<SlotColor>,
) -> DrawItem {
    DrawItem {
        slot: "slot".into(),
        attachment: "attachment".into(),
        layer: "layer".into(),
        draw_order: 0,
        blend,
        tint: light,
        dark_tint: dark,
        texture: Some(TextureBinding {
            asset: "atlas".into(),
            region,
        }),
        clip: None,
        geometry,
    }
}

fn block(center: [f32; 2]) -> Geometry {
    Geometry::Quad {
        center_px: center,
        size_px: [4.0, 4.0],
        uv_rect: [0.0, 0.0, 1.0, 1.0],
    }
}

fn block_mesh(center: [f32; 2]) -> Geometry {
    let [x, y] = center;
    Geometry::Mesh {
        positions_px: vec![
            [x - 2.0, y - 2.0],
            [x + 2.0, y - 2.0],
            [x + 2.0, y + 2.0],
            [x - 2.0, y + 2.0],
        ],
        uvs: vec![[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]],
        indices: vec![0, 1, 2, 0, 2, 3],
    }
}

/// Light end used by the GPU palette probes.
const LIGHT: SlotColor = SlotColor::new(1.0, 1.0, 1.0, 1.0);
/// Dark end used by the GPU palette probes.
const DARK: SlotColor = SlotColor::new(0.0, 0.0, 1.0, 0.5);

/// Four texels that separate the dark end, the light end and translucency.
const TEXELS: [[[u8; 4]; 2]; 2] = [
    [[0, 0, 0, 255], [128, 128, 128, 255]],
    [[255, 255, 255, 255], [255, 0, 0, 128]],
];

/// The one-texel regions in reading order and their presentation centres.
const BLOCKS: [([u16; 4], [f32; 2]); 4] = [
    ([0, 0, 1, 1], [2.0, 2.0]),
    ([1, 0, 1, 1], [6.0, 2.0]),
    ([0, 1, 1, 1], [2.0, 6.0]),
    ([1, 1, 1, 1], [6.0, 6.0]),
];

fn texel(region: [u16; 4]) -> [u8; 4] {
    TEXELS[region[1] as usize][region[0] as usize]
}

#[allow(dead_code)]
fn light_rgba() -> [f64; 4] {
    [LIGHT.r, LIGHT.g, LIGHT.b, LIGHT.a]
}

#[allow(dead_code)]
fn dark_rgba() -> [f64; 4] {
    [DARK.r, DARK.g, DARK.b, DARK.a]
}

#[test]
fn absent_dark_end_is_the_light_end_and_keeps_the_quad_layout() {
    assert_eq!(
        SPRITE_INSTANCE_ATTRIBUTES,
        [(1, 0, 2), (2, 8, 2), (3, 16, 4), (4, 32, 4), (5, 48, 4)]
    );
    assert_eq!(QuadInstance::BYTE_SIZE, 64);
    assert_eq!(MESH_UNIFORM_BYTES, 64);
    let plain = item(
        Some([1, 0, 1, 1]),
        block([2.0, 2.0]),
        BlendMode::Normal,
        LIGHT,
        None,
    );
    assert_eq!(plain.straight_rgba(), plain.dark_rgba());
    let instance = QuadInstance::from_item(&plain).expect("quad instance");
    assert_eq!(instance.color, instance.dark);
    assert_eq!(instance.to_le_bytes().len(), QuadInstance::BYTE_SIZE);

    let frame =
        avengine_animator_render::SpriteUniforms::new([8.0, 8.0], Some([1, 0, 1, 1]), [2, 2])
            .expect("frame");
    let uniform = MeshUniforms::from_sprite(frame, [0.25, 0.5, 0.75, 1.0], [0.1, 0.2, 0.3, 1.0]);
    assert_eq!(uniform.tint, [0.25, 0.5, 0.75, 1.0]);
    assert_eq!(uniform.dark, [0.1, 0.2, 0.3, 1.0]);
    assert_eq!(uniform.to_le_bytes().len(), MESH_UNIFORM_BYTES);
    assert!(uniform.is_finite());
}

#[test]
fn production_shaders_compile_with_the_two_color_gain() {
    for (label, source) in [
        ("sprite", avengine_animator_render::SPRITE_WGSL),
        ("mesh", avengine_animator_render::MESH_WGSL),
    ] {
        let module = naga::front::wgsl::parse_str(source)
            .unwrap_or_else(|error| panic!("{label} WGSL failed to parse: {error}"));
        let mut validator = naga::valid::Validator::new(
            naga::valid::ValidationFlags::all(),
            naga::valid::Capabilities::empty(),
        );
        validator
            .validate(&module)
            .unwrap_or_else(|error| panic!("{label} WGSL failed validation: {error:?}"));
        assert!(source.contains("tint_gain"), "{label} carries the gain");
    }
}

#[cfg(feature = "wgpu")]
#[test]
fn legacy_batches_and_triangle_splits_ignore_absent_dark_end() {
    use avengine_animator_render::FramePlan;
    let list = DrawList {
        items: vec![
            item(
                Some([0, 0, 1, 1]),
                block([2.0, 2.0]),
                BlendMode::Normal,
                LIGHT,
                None,
            ),
            item(
                Some([0, 0, 1, 1]),
                block([6.0, 2.0]),
                BlendMode::Normal,
                LIGHT,
                None,
            ),
        ],
        clips: Vec::new(),
    };
    let plan = FramePlan::from_draw_list(&list).expect("plan");
    assert_eq!(plan.draws.len(), 1, "legacy quads still merge");
    assert_eq!(plan.draws[0].instances, 0..2);
    assert_eq!(plan.draws[0].tint, plan.draws[0].dark);
    assert_eq!(list.batches().len(), 1);

    // Two adjacent meshes with the same light tint merge when neither has a
    // dark end, exactly as before the dark field existed.
    let mesh = |center, light, dark| {
        item(
            Some([0, 0, 1, 1]),
            block_mesh(center),
            BlendMode::Normal,
            light,
            dark,
        )
    };
    let same = DrawList {
        items: vec![mesh([2.0, 2.0], LIGHT, None), mesh([6.0, 6.0], LIGHT, None)],
        clips: Vec::new(),
    };
    let plan = FramePlan::from_draw_list(&same).expect("plan");
    assert_eq!(plan.draws.len(), 1, "legacy meshes still merge");
    assert_eq!(plan.draws[0].indices, 0..12);

    // A different dark end splits the triangle run because it is a draw
    // uniform, while the per-instance quad path does not split.
    let split = DrawList {
        items: vec![
            mesh([2.0, 2.0], LIGHT, None),
            mesh([6.0, 6.0], LIGHT, Some(DARK)),
        ],
        clips: Vec::new(),
    };
    let plan = FramePlan::from_draw_list(&split).expect("plan");
    assert_eq!(plan.draws.len(), 2, "a dark end splits triangle runs");
    assert_eq!(
        plan.draws[0].dark,
        [
            LIGHT.r as f32,
            LIGHT.g as f32,
            LIGHT.b as f32,
            LIGHT.a as f32
        ]
    );
    assert_eq!(plan.draws[1].dark, dark_rgba32());
}

#[cfg(feature = "wgpu")]
fn dark_rgba32() -> [f32; 4] {
    [DARK.r as f32, DARK.g as f32, DARK.b as f32, DARK.a as f32]
}

#[cfg(feature = "wgpu")]
mod gpu {
    use super::*;
    use crate::common::capture::host::CaptureHost;
    use avengine_animator_render::{TextureColorSpace, TextureImage};

    fn atlas() -> TextureImage {
        let mut bytes = Vec::new();
        for row in TEXELS {
            for texel in row {
                bytes.extend_from_slice(&texel);
            }
        }
        TextureImage::from_rgba8("atlas", 2, 2, TextureColorSpace::Srgb, bytes).expect("atlas")
    }

    fn skip() -> Option<CaptureHost> {
        let host = CaptureHost::new([TARGET, TARGET]);
        if host.is_none() {
            println!("skipped: no wgpu adapter is available on this host");
        }
        host
    }

    fn clear() -> wgpu::Color {
        wgpu::Color::TRANSPARENT
    }

    /// Check the four palette blocks against the CPU gain formula.
    fn palette(geometry: &dyn Fn([f32; 2]) -> Geometry, label: &str) {
        let Some(mut host) = skip() else { return };
        let list = DrawList {
            items: BLOCKS
                .iter()
                .map(|(region, center)| {
                    item(
                        Some(*region),
                        geometry(*center),
                        BlendMode::Normal,
                        LIGHT,
                        Some(DARK),
                    )
                })
                .collect(),
            clips: Vec::new(),
        };
        let capture = host.capture_image(&list, &atlas(), clear());
        let mut probes = 0;
        for (region, center) in BLOCKS {
            let expected = composite(
                BlendMode::Normal,
                straight(texel(region), Some(dark_rgba()), light_rgba()),
                [0, 0, 0, 0],
            );
            for (dx, dy) in [(1, 1), (2, 2), (3, 3)] {
                let x = center[0] as u32 - 2 + dx;
                let y = center[1] as u32 - 2 + dy;
                let captured = capture.pixel(x, y);
                for channel in 0..4 {
                    let difference = i32::from(captured[channel]) - i32::from(expected[channel]);
                    assert!(
                        difference.abs() <= 2,
                        "{label} region {region:?} pixel {x},{y} channel {channel}: captured {captured:?} expected {expected:?}"
                    );
                }
                probes += 1;
            }
        }
        assert_eq!(probes, 12, "{label} probes");
        println!("{label}: {probes} dark-tint palette probes passed");
    }

    #[test]
    fn quad_palette_with_translucent_and_cropped_texels() {
        palette(&block, "quad");
    }

    #[test]
    fn mesh_palette_with_translucent_and_cropped_texels() {
        palette(&block_mesh, "mesh");
    }

    #[test]
    fn absent_dark_end_is_byte_identical_to_the_single_tint() {
        let Some(mut host) = skip() else { return };
        let build = |dark: Option<SlotColor>| DrawList {
            items: BLOCKS
                .iter()
                .map(|(region, center)| {
                    item(
                        Some(*region),
                        block(*center),
                        BlendMode::Normal,
                        LIGHT,
                        dark,
                    )
                })
                .collect(),
            clips: Vec::new(),
        };
        let plain = host.capture(&build(None), &atlas(), clear());
        let equal = host.capture(&build(Some(LIGHT)), &atlas(), clear());
        assert_eq!(plain, equal, "dark == light must be byte-identical");
        println!("legacy equality: {} bytes identical", plain.len());
    }

    #[test]
    fn dark_tint_composites_through_every_blend_mode() {
        let Some(mut host) = skip() else { return };
        // An opaque white backdrop first, then one translucent dark-tinted
        // overlay at the same region, so each mode composites over a known
        // destination and the projected alpha stays visible in the result.
        let backdrop = item(
            Some([0, 1, 1, 1]),
            block([4.0, 4.0]),
            BlendMode::Normal,
            SlotColor::new(0.5, 0.5, 0.5, 1.0),
            None,
        );
        let backdrop_texel = [255, 255, 255, 255];
        let backdrop_straight = straight(backdrop_texel, None, [0.5, 0.5, 0.5, 1.0]);
        let backdrop_px = composite(BlendMode::Normal, backdrop_straight, [0, 0, 0, 0]);
        for mode in [
            BlendMode::Normal,
            BlendMode::Additive,
            BlendMode::Multiply,
            BlendMode::Screen,
        ] {
            let overlay = item(
                Some([1, 1, 1, 1]),
                block([4.0, 4.0]),
                mode,
                LIGHT,
                Some(DARK),
            );
            let list = DrawList {
                items: vec![backdrop.clone(), overlay],
                clips: Vec::new(),
            };
            let capture = host.capture_image(&list, &atlas(), clear());
            let expected = composite(
                mode,
                straight(texel([1, 1, 1, 1]), Some(dark_rgba()), light_rgba()),
                backdrop_px,
            );
            let captured = capture.pixel(4, 4);
            for channel in 0..4 {
                let difference = i32::from(captured[channel]) - i32::from(expected[channel]);
                assert!(
                    difference.abs() <= 2,
                    "{mode:?} channel {channel}: captured {captured:?} expected {expected:?}"
                );
            }
            println!("{mode:?}: captured {captured:?} expected {expected:?}");
        }
    }
}
