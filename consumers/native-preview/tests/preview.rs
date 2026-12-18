//! Real native receipts for the preview sidecar.
//!
//! Every test parses a committed project with the shared schema, renders it
//! through the production draw list and decodes the returned PNG. No test reads
//! a project file the request did not name, and the bounded refusals run before
//! any adapter is requested.

use std::path::{Path, PathBuf};

use avengine_animator_native_preview::{
    PreviewError, PreviewRequest, decode_png, preview, preview_with_backends,
};
use avengine_animator_schema::AnimDocument;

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
