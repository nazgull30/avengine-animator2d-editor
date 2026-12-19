//! Real native receipts for the preview sidecar.
//!
//! Every test parses a committed project with the shared schema, renders it
//! through the production draw list and decodes the returned PNG. No test reads
//! a project file the request did not name, and the bounded refusals run before
//! any adapter is requested.

use std::io::Write;
use std::path::{Path, PathBuf};

use avengine_animator_native_preview::{
    MAX_COLUMNS, MAX_SAMPLES, MAX_SHEET_PIXELS, PreviewError, PreviewRequest, SIDECAR_NAME,
    SIDECAR_PROTOCOL, decode_png, fitted_camera, preview, preview_with_backends, probe_from_json,
};
use avengine_animator_schema::{AnimDocument, ClipId};

fn repo() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .canonicalize()
        .expect("repository root")
}

fn project(name: &str) -> (PathBuf, String) {
    let root = repo().join(name);
    let document = AnimDocument::from_ron(
        &std::fs::read_to_string(root.join("animator.ron")).expect("read animator.ron"),
    )
    .expect("parse project");
    (root, document.to_json().expect("document json"))
}

fn request(root: &Path, document: String, clip: &str, times: &[f64], cells: u32) -> PreviewRequest {
    PreviewRequest {
        project_root: root.display().to_string(),
        document,
        clip: Some(clip.to_owned()),
        skin: None,
        times_s: times.to_vec(),
        cell_width: cells,
        cell_height: cells,
        columns: times.len().min(4) as u32,
        framing: None,
    }
}

fn coverage(width: u32, height: u32, rgba: &[u8]) -> usize {
    (0..width as usize * height as usize)
        .filter(|index| rgba[index * 4 + 3] > 0)
        .count()
}

#[test]
fn textured_sprites_render_a_real_png() {
    let (root, document) = project("examples/fabric");
    let request = request(&root, document, "breeze", &[0.3, 0.6], 128);
    let first = preview(&request).expect("native preview");
    assert_eq!((first.width, first.height), (256, 128));
    assert!(first.png.starts_with(b"\x89PNG\r\n\x1a\n"), "PNG signature");
    let (width, height, rgba) = decode_png(&first.png).expect("decode png");
    assert_eq!((width, height), (256, 128));
    let painted = coverage(width, height, &rgba);
    assert!(painted > 1000, "textured cloth covers {painted} pixels");
    let mut cream = 0;
    let mut navy = 0;
    for pixel in rgba.as_chunks::<4>().0 {
        if pixel[3] == 0 {
            continue;
        }
        if pixel[0] > 200 && pixel[1] > 180 && pixel[2] > 140 {
            cream += 1;
        }
        if pixel[0] < 80 && pixel[1] < 80 && pixel[2] < 120 {
            navy += 1;
        }
    }
    assert!(cream > 100, "cream family reached the GPU: {cream}");
    assert!(navy > 100, "navy family reached the GPU: {navy}");

    let repeat = preview(&request).expect("repeat native preview");
    assert_eq!(first, repeat, "a repeat render is byte identical");
}

#[test]
fn masked_reference_poses_render_and_differ() {
    let (root, document) = project("reference/marionette");
    let request = request(&root, document, "wave", &[0.0, 0.75, 1.4], 128);
    let first = preview(&request).expect("masked native preview");
    assert_eq!((first.width, first.height), (384, 128));
    let (width, height, rgba) = decode_png(&first.png).expect("decode png");
    let painted = coverage(width, height, &rgba);
    assert!(painted > 500, "masked rig covers {painted} pixels");
    let cell = 128 * 128 * 4;
    let left = &rgba[..cell];
    let right = &rgba[cell..cell * 2];
    let differing = left
        .as_chunks::<4>()
        .0
        .iter()
        .zip(right.as_chunks::<4>().0)
        .filter(|(a, b)| a != b)
        .count();
    assert!(
        differing > 500,
        "the raised-arm pose differs by {differing} pixels"
    );
    let repeat = preview(&request).expect("repeat masked preview");
    assert_eq!(first, repeat);
}

#[test]
fn invalid_bounds_are_refused_before_rendering() {
    let (root, document) = project("examples/fabric");
    type Mutator = fn(&mut PreviewRequest);
    let mutators: [(&str, Mutator); 6] = [
        ("width", |r| r.cell_width = 63),
        ("height", |r| r.cell_height = 513),
        ("columns", |r| r.columns = 7),
        ("times", |r| r.times_s = vec![0.0; 13]),
        ("nan", |r| r.times_s = vec![f64::NAN]),
        ("negative", |r| r.times_s = vec![-1.0]),
    ];
    for (label, mutate) in mutators {
        let mut bad = request(&root, document.clone(), "breeze", &[0.3], 128);
        mutate(&mut bad);
        let error = preview_with_backends(&bad, wgpu::Backends::empty()).expect_err(label);
        assert!(
            matches!(error, PreviewError::InvalidRequest(_)),
            "{label}: {error:?}"
        );
    }
}

#[test]
fn invalid_documents_are_refused() {
    let (root, _) = project("examples/fabric");
    let mut bad = request(&root, "{}".to_owned(), "breeze", &[0.3], 128);
    let error = preview_with_backends(&bad, wgpu::Backends::empty()).expect_err("bad document");
    assert!(
        matches!(error, PreviewError::InvalidDocument(_)),
        "{error:?}"
    );
    bad.document = project("examples/fabric").1;
    bad.project_root = root.join("missing").display().to_string();
    let error = preview_with_backends(&bad, wgpu::Backends::empty()).expect_err("missing root");
    assert!(matches!(error, PreviewError::UnsafeAsset(_)), "{error:?}");
}

#[test]
fn a_symlink_cannot_leave_the_project_root() {
    let root = repo().join("examples/fabric");
    let scratch = std::env::temp_dir().join(format!(
        "animator-native-preview-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("clock")
            .as_nanos()
    ));
    std::fs::create_dir_all(scratch.join("parts")).expect("scratch");
    std::os::unix::fs::symlink(
        root.join("parts/fabric.png"),
        scratch.join("parts/link.png"),
    )
    .expect("symlink");
    let (_, document) = project("examples/fabric");
    let mut parsed = AnimDocument::from_json(&document).expect("document");
    parsed.textures.clear();
    parsed
        .textures
        .insert("fabric".into(), "parts/link.png".to_owned());
    let mut bad = request(
        &scratch,
        parsed.to_json().expect("json"),
        "breeze",
        &[0.3],
        128,
    );
    let error = preview_with_backends(&bad, wgpu::Backends::empty()).expect_err("symlink escape");
    assert!(
        matches!(error, PreviewError::UnsafeAsset(ref message) if message.contains("outside")),
        "{error:?}"
    );
    let _ = std::fs::remove_dir_all(&scratch);

    // A parent-directory path is refused even before resolution.
    let (root, document) = project("examples/fabric");
    let mut parsed = AnimDocument::from_json(&document).expect("document");
    parsed.textures.clear();
    parsed
        .textures
        .insert("fabric".into(), "../fabric/parts/fabric.png".to_owned());
    bad = request(
        &root,
        parsed.to_json().expect("json"),
        "breeze",
        &[0.3],
        128,
    );
    let error = preview_with_backends(&bad, wgpu::Backends::empty()).expect_err("traversal");
    assert!(
        matches!(
            error,
            PreviewError::UnsafeAsset(_) | PreviewError::InvalidDocument(_)
        ),
        "{error:?}"
    );
}

#[test]
fn an_empty_backend_reports_unavailability() {
    let (root, document) = project("examples/fabric");
    let request = request(&root, document, "breeze", &[0.3], 128);
    let error = preview_with_backends(&request, wgpu::Backends::empty()).expect_err("no backend");
    assert!(matches!(error, PreviewError::Unavailable(_)), "{error:?}");
    assert_eq!(error.code(), "native_preview_unavailable");
}

#[test]
fn document_framing_holds_one_camera_across_clips() {
    let (root, document) = project("examples/orbit");
    let parsed = AnimDocument::from_json(&document).expect("parse document json");
    let skin = parsed.default_skin.clone();
    let times = [0.0, 1.0, 2.0];
    let wave_id = ClipId::from("wave");
    let reach_id = ClipId::from("clip-e0b08d383cd261bab5f937e19870dcb5");

    // Fitting each clip on its own samples gives the two rows different
    // cameras, which is what made one side of the sheet look larger.
    let wave_row = request(&root, document.clone(), "wave", &times, 128);
    let reach_row = request(
        &root,
        document.clone(),
        "clip-e0b08d383cd261bab5f937e19870dcb5",
        &times,
        128,
    );
    let wave_clip = fitted_camera(&parsed, &times, Some(&wave_id), &skin, &wave_row).expect("wave");
    let reach_clip =
        fitted_camera(&parsed, &times, Some(&reach_id), &skin, &reach_row).expect("reach");
    assert_ne!(
        wave_clip.zoom(),
        reach_clip.zoom(),
        "per-clip framing is expected to differ before the shared camera"
    );

    // The shared landmark set is the document's own phase grid, so both clips
    // resolve to one camera and one scale.
    let mut wave_row = wave_row;
    wave_row.framing = Some("document".to_owned());
    let mut reach_row = reach_row;
    reach_row.framing = Some("document".to_owned());
    let wave_shared =
        fitted_camera(&parsed, &times, Some(&wave_id), &skin, &wave_row).expect("wave shared");
    let reach_shared =
        fitted_camera(&parsed, &times, Some(&reach_id), &skin, &reach_row).expect("reach shared");
    assert_eq!(wave_shared, reach_shared, "one camera for both rows");

    // The requested times no longer move a document-framed camera.
    let mut other_times = wave_row.clone();
    other_times.times_s = vec![0.0];
    let elsewhere =
        fitted_camera(&parsed, &other_times.times_s, Some(&wave_id), &skin, &other_times)
            .expect("other times");
    assert_eq!(elsewhere, wave_shared, "the landmark set ignores requested times");
}

#[test]
fn an_unknown_framing_is_refused() {
    let (root, document) = project("examples/fabric");
    let mut request = request(&root, document, "breeze", &[0.3], 128);
    request.framing = Some("documented".to_owned());
    let error = preview_with_backends(&request, wgpu::Backends::empty()).expect_err("framing");
    assert!(
        matches!(&error, PreviewError::InvalidRequest(message) if message.contains("framing")),
        "{error:?}"
    );
}

#[test]
fn a_capability_probe_reports_the_bounded_contract_without_rendering() {
    let probe = probe_from_json(r#"{"capabilities":true}"#)
        .expect("probe request")
        .expect("a probe, not a render");
    assert_eq!(probe.name, SIDECAR_NAME);
    assert_eq!(probe.protocol, SIDECAR_PROTOCOL);
    assert_eq!(probe.png, "8-bit RGBA");
    assert_eq!(probe.framings, ["clip", "document"]);
    assert_eq!(probe.limits.max_samples, MAX_SAMPLES);
    assert_eq!(probe.limits.max_columns, MAX_COLUMNS);
    assert_eq!(probe.limits.max_sheet_pixels, MAX_SHEET_PIXELS);
    assert!(
        matches!(
            probe.backend,
            "metal" | "primary" | "vulkan" | "dx12" | "gl"
        ),
        "{}",
        probe.backend
    );
    for adapter in &probe.adapters {
        assert!(!adapter.name.is_empty(), "an adapter has a name");
        assert!(!adapter.device_type.is_empty(), "an adapter has a class");
    }

    // An ordinary request is never mistaken for a probe.
    let (root, document) = project("examples/fabric");
    let ordinary = serde_json::to_string(&request(&root, document, "breeze", &[0.3], 128))
        .expect("serialize request");
    assert!(probe_from_json(&ordinary).expect("not a probe").is_none());
    assert!(probe_from_json("not json").expect("not a probe").is_none());

    // A body that shaped a probe but asked for something else is refused.
    let refused = probe_from_json(r#"{"capabilities":false}"#).expect_err("false probe");
    assert!(
        matches!(&refused, PreviewError::InvalidRequest(message) if message.contains("capabilities")),
        "{refused:?}"
    );
    let unknown = probe_from_json(r#"{"capabilities":true,"project_root":"/"}"#)
        .expect_err("unknown probe field");
    assert!(
        matches!(unknown, PreviewError::InvalidRequest(_)),
        "{unknown:?}"
    );
}

#[test]
fn a_capability_probe_over_stdio_reports_json() {
    let mut child =
        std::process::Command::new(env!("CARGO_BIN_EXE_avengine-animator-native-preview"))
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .expect("spawn sidecar");
    {
        let mut stdin = child.stdin.take().expect("stdin");
        stdin
            .write_all(br#"{"capabilities":true}"#)
            .expect("write probe");
    }
    let output = child.wait_with_output().expect("probe output");
    assert!(output.status.success(), "{output:?}");
    let body: serde_json::Value = serde_json::from_slice(&output.stdout).expect("probe json");
    assert_eq!(body["ok"], serde_json::Value::Bool(true));
    assert_eq!(
        body["capabilities"]["name"],
        serde_json::json!(SIDECAR_NAME)
    );
    assert_eq!(
        body["capabilities"]["protocol"],
        serde_json::json!(SIDECAR_PROTOCOL)
    );
}
