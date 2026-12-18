//! Shape checks for the durable browser comparison manifest and baseline.
//!
//! Neither check needs a GPU: the manifest, the committed fixture and the
//! camera-to-presentation math are text. The rendered comparison is the
//! end-to-end run described in `reference/browser-parity/README.md`.

use std::path::{Path, PathBuf};

use avengine_animator_native_frame_parity::browser::{load_baseline, load_cases, resolve};

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .canonicalize()
        .expect("repository root")
}

#[test]
fn the_manifest_names_matched_frames_and_one_camera() {
    let root = repo_root();
    let cases = load_cases(&root.join("reference/browser-parity/cases.json")).expect("manifest");
    assert!(
        cases.len() >= 5,
        "the comparison covers examples, blend, mask and deform cases"
    );
    for case in &cases {
        assert!(!case.frames.is_empty(), "{}: frames", case.id);
        assert!(
            case.frames.windows(2).all(|pair| pair[0] < pair[1]),
            "{}: frame times ascend",
            case.id
        );
        assert!(
            case.camera.zoom.is_finite() && case.camera.zoom > 0.0,
            "{}: fitted zoom",
            case.id
        );
        assert!(
            case.presentation.is_some(),
            "{}: the committed presentation numbers are required",
            case.id
        );
        assert!(
            case.wrong_index < case.frames.len(),
            "{}: wrong index",
            case.id
        );
    }
}

#[test]
fn the_committed_camera_resolves_to_the_committed_presentation() {
    let root = repo_root();
    let cases = load_cases(&root.join("reference/browser-parity/cases.json")).expect("manifest");
    let resolved = resolve(&root, &cases).expect("the committed presentation matches its camera");
    assert_eq!(resolved.len(), cases.len());
    for entry in &resolved {
        assert!(!entry.skin.is_empty(), "{}: skin", entry.case.id);
        assert!(
            entry.scale.is_finite() && entry.scale > 0.0,
            "{}: browser scale",
            entry.case.id
        );
        assert_eq!(
            entry.frame_height,
            f64::from(entry.case.height),
            "{}: the Y flip uses the frame height",
            entry.case.id
        );
    }
}

#[test]
fn the_baseline_fixture_covers_every_committed_frame() {
    let root = repo_root();
    let cases = load_cases(&root.join("reference/browser-parity/cases.json")).expect("manifest");
    let baseline = load_baseline(&root.join("reference/browser-parity/native-metrics.json"))
        .expect("baseline fixture");
    assert!(
        !baseline.backend.is_empty(),
        "the fixture names its backend"
    );
    assert_eq!(baseline.cases.len(), cases.len());
    for case in &cases {
        let entry = baseline
            .cases
            .iter()
            .find(|candidate| candidate.id == case.id)
            .unwrap_or_else(|| panic!("{}: missing from the fixture", case.id));
        assert_eq!(entry.frames.len(), case.frames.len(), "{}: frames", case.id);
        assert_eq!(entry.width, case.width, "{}: width", case.id);
        for (frame, time_s) in entry.frames.iter().zip(&case.frames) {
            assert_eq!(frame.0, *time_s, "{}: matched timestamp", case.id);
            assert_eq!(frame.1.width, case.width, "{}: metric width", case.id);
            assert_eq!(frame.1.height, case.height, "{}: metric height", case.id);
            assert!(frame.1.coverage > 0, "{}: frame paints", case.id);
            assert_eq!(
                frame.1.grid.len(),
                16 * 16,
                "{}: colour grid cells",
                case.id
            );
            assert_eq!(
                frame.1.colours.len(),
                16 * 16 * 3,
                "{}: colour grid channels",
                case.id
            );
        }
        assert!(
            entry.pan_control.0 > 0.0,
            "{}: the alignment control records its shift",
            case.id
        );
        assert!(
            entry.pan_control.1.coverage > 0,
            "{}: the panned camera paints",
            case.id
        );
    }
}
