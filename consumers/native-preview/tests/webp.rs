//! Native receipts for static WebP textures in the preview sidecar.
//!
//! Each test renders through the production draw list, compares a WebP render
//! against the equivalent PNG texture and pins the bounded refusal paths.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use avengine_animator_image::decode_webp;
use avengine_animator_native_preview::{
    PreviewError, PreviewRequest, decode_png, preview, preview_with_backends,
};
use avengine_animator_schema::AnimDocument;
use serde_json::{Value, json};

static NEXT_SCRATCH: AtomicU64 = AtomicU64::new(0);

struct Scratch(PathBuf);

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn repo() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .canonicalize()
        .expect("repository root")
}

fn fixtures() -> PathBuf {
    repo().join("animator/crates/image/tests/fixtures")
}

fn scratch(label: &str) -> Scratch {
    let id = NEXT_SCRATCH.fetch_add(1, Ordering::SeqCst);
    let dir = std::env::temp_dir().join(format!(
        "animator-native-preview-webp-{}-{label}-{id}",
        std::process::id()
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("scratch directory");
    Scratch(dir)
}

fn fabric_document() -> String {
    let root = repo().join("examples/fabric");
    let parsed = AnimDocument::from_ron(
        &fs::read_to_string(root.join("animator.ron")).expect("read animator.ron"),
    )
    .expect("parse project");
    parsed.to_json().expect("document json")
}

fn document_with_textures(document: &str, textures: &[(&str, &str)]) -> String {
    let mut value: Value = serde_json::from_str(document).expect("parse document json");
    let map = value
        .get_mut("textures")
        .and_then(Value::as_object_mut)
        .expect("textures map");
    map.clear();
    for (asset, path) in textures {
        map.insert((*asset).to_owned(), Value::String((*path).to_owned()));
    }
    serde_json::to_string(&value).expect("serialize document")
}

fn replace_attachment_kind(value: &mut Value, id: &str, kind: &Value) -> bool {
    match value {
        Value::Object(map) => {
            if map.get("id").and_then(Value::as_str) == Some(id)
                && map.contains_key("kind")
                && map.contains_key("pivot")
            {
                map.insert("kind".to_owned(), kind.clone());
                return true;
            }
            map.values_mut()
                .any(|child| replace_attachment_kind(child, id, kind))
        }
        Value::Array(items) => items
            .iter_mut()
            .any(|child| replace_attachment_kind(child, id, kind)),
        _ => false,
    }
}

fn encode_png(width: u32, height: u32, rgba: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut out, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().expect("png header");
        writer.write_image_data(rgba).expect("png data");
    }
    out
}

fn request(root: &Path, document: String) -> PreviewRequest {
    PreviewRequest {
        project_root: root.display().to_string(),
        document,
        clip: Some("breeze".to_owned()),
        skin: None,
        times_s: vec![0.3, 0.6],
        cell_width: 128,
        cell_height: 128,
        columns: 2,
        framing: None,
    }
}

fn painted_pixels(width: u32, height: u32, rgba: &[u8]) -> usize {
    (0..width as usize * height as usize)
        .filter(|index| rgba[index * 4 + 3] > 0)
        .count()
}

fn semi_transparent_pixels(width: u32, height: u32, rgba: &[u8]) -> usize {
    (0..width as usize * height as usize)
        .filter(|index| {
            let alpha = rgba[index * 4 + 3];
            alpha > 0 && alpha < 255
        })
        .count()
}

#[test]
fn webp_textures_render_identically_to_equivalent_png() {
    let scratch = scratch("parity");
    let fixture_root = fixtures();
    let base = fabric_document();

    for (fixture, alpha) in [
        ("lossless_alpha.webp", true),
        ("lossless_opaque.webp", false),
        ("lossy_alpha.webp", true),
        ("lossy_opaque.webp", false),
    ] {
        let bytes = fs::read(fixture_root.join(fixture)).expect("read fixture");
        let decoded = decode_webp(&bytes).expect("decode fixture");
        fs::write(scratch.0.join("texture.webp"), &bytes).expect("write webp");
        fs::write(
            scratch.0.join("texture.png"),
            encode_png(decoded.width, decoded.height, &decoded.rgba),
        )
        .expect("write png");

        let webp = preview(&request(
            &scratch.0,
            document_with_textures(&base, &[("fabric", "texture.webp")]),
        ))
        .expect("render webp texture");
        let png = preview(&request(
            &scratch.0,
            document_with_textures(&base, &[("fabric", "texture.png")]),
        ))
        .expect("render equivalent png texture");

        assert_eq!(webp, png, "{fixture} must match its decoded PNG");
        let (width, height, rgba) = decode_png(&webp.png).expect("decode preview png");
        let painted = painted_pixels(width, height, &rgba);
        assert!(painted > 100, "{fixture} painted {painted} pixels");
        if alpha {
            let partial = semi_transparent_pixels(width, height, &rgba);
            assert!(
                partial > 0,
                "{fixture} kept intermediate alpha in {partial} pixels"
            );
        }
    }
}

#[test]
fn mixed_atlas_and_loose_textures_render_together() {
    let scratch = scratch("mixed");
    let fixture_root = fixtures();
    let atlas_bytes = fs::read(fixture_root.join("lossy_alpha.webp")).expect("atlas fixture");
    let atlas = decode_webp(&atlas_bytes).expect("decode atlas");
    let loose_bytes = fs::read(fixture_root.join("lossless_opaque.webp")).expect("loose fixture");
    let loose = decode_webp(&loose_bytes).expect("decode loose");

    fs::write(scratch.0.join("atlas.webp"), &atlas_bytes).expect("write atlas webp");
    fs::write(
        scratch.0.join("atlas.png"),
        encode_png(atlas.width, atlas.height, &atlas.rgba),
    )
    .expect("write atlas png");
    fs::write(
        scratch.0.join("loose.png"),
        encode_png(loose.width, loose.height, &loose.rgba),
    )
    .expect("write loose png");

    let mut mixed: Value = serde_json::from_str(&fabric_document()).expect("parse document");
    let loose_kind = json!({
        "kind": "image",
        "asset": "loose",
        "region": [0, 0, 3, 2],
        "size": {"x": 100.0, "y": 20.0}
    });
    let replaced = replace_attachment_kind(&mut mixed, "rod", &loose_kind);
    assert!(replaced, "rod attachment replaced");
    let mixed_webp = document_with_textures(
        &serde_json::to_string(&mixed).expect("serialize mixed"),
        &[("fabric", "atlas.webp"), ("loose", "loose.png")],
    );
    let mixed_png = document_with_textures(
        &serde_json::to_string(&mixed).expect("serialize mixed"),
        &[("fabric", "atlas.png"), ("loose", "loose.png")],
    );

    let webp_preview = preview(&request(&scratch.0, mixed_webp)).expect("render mixed webp");
    let png_preview = preview(&request(&scratch.0, mixed_png)).expect("render mixed png");
    assert_eq!(webp_preview, png_preview, "mixed sheet matches PNG sheet");
    let (width, height, rgba) = decode_png(&webp_preview.png).expect("decode preview png");
    assert!(
        painted_pixels(width, height, &rgba) > 1000,
        "mixed atlas and loose textures painted"
    );

    let baseline = preview(&request(
        &scratch.0,
        document_with_textures(&fabric_document(), &[("fabric", "atlas.webp")]),
    ))
    .expect("render baseline");
    assert_ne!(
        webp_preview.png, baseline.png,
        "the loose image attachment is visible"
    );
}

#[test]
fn bad_webp_inputs_and_escapes_are_refused_before_rendering() {
    let scratch = scratch("bad");
    let fixture_root = fixtures();
    for fixture in [
        "animated.webp",
        "truncated_lossy.webp",
        "oversized_header.webp",
        "oversized_pixels.webp",
    ] {
        fs::copy(fixture_root.join(fixture), scratch.0.join(fixture)).expect("copy fixture");
    }
    fs::write(scratch.0.join("malformed.webp"), b"not a webp").expect("malformed");
    fs::write(
        scratch.0.join("wrong.png"),
        fs::read(fixture_root.join("lossy_alpha.webp")).expect("webp bytes"),
    )
    .expect("wrong png");

    let base = fabric_document();
    for (name, expected) in [
        ("animated.webp", "animated"),
        ("truncated_lossy.webp", "truncated"),
        ("oversized_header.webp", "dimensions_too_large"),
        ("oversized_pixels.webp", "dimensions_too_large"),
        ("malformed.webp", "malformed"),
        ("missing.webp", "missing.webp"),
        ("wrong.png", "decode"),
    ] {
        let bad = request(
            &scratch.0,
            document_with_textures(&base, &[("fabric", name)]),
        );
        let error = preview_with_backends(&bad, wgpu::Backends::empty())
            .expect_err("bad texture must be refused");
        assert!(
            matches!(error, PreviewError::UnsafeAsset(ref message) if message.contains(expected)),
            "{name}: expected {expected}, got {error:?}"
        );
    }

    let parts = scratch.0.join("parts");
    fs::create_dir_all(&parts).expect("parts");
    std::os::unix::fs::symlink(
        fixture_root.join("lossy_alpha.webp"),
        parts.join("link.webp"),
    )
    .expect("symlink");
    let bad = request(
        &scratch.0,
        document_with_textures(&base, &[("fabric", "parts/link.webp")]),
    );
    let error = preview_with_backends(&bad, wgpu::Backends::empty()).expect_err("symlink escape");
    assert!(
        matches!(error, PreviewError::UnsafeAsset(ref message) if message.contains("outside")),
        "{error:?}"
    );
}
