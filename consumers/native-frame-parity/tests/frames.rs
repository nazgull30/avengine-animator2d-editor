//! End-to-end comparison receipt.
//!
//! The browser capture is a prerequisite, so this test skips when the capture
//! directory has no manifest and when the machine has no Metal adapter; a real
//! run asserts every tolerance, the wrong-frame pairs and the alignment control.

use std::path::{Path, PathBuf};

use avengine_animator_native_frame_parity::verify;

#[test]
fn aligned_frames_agree_and_wrong_frames_are_rejected() {
    let repo_root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .canonicalize()
        .expect("repository root");
    let capture = std::env::var_os("NATIVE_PARITY_CAPTURE")
        .map_or_else(|| repo_root.join("runs/native-parity"), PathBuf::from);
    let cases = capture.join("cases.json");
    if !cases.is_file() {
        println!("skipped: no browser capture at {}", cases.display());
        return;
    }
    let report = match verify(&repo_root, &capture, &cases) {
        Ok(report) => report,
        Err(error) if error.starts_with("no Metal adapter") => {
            println!("skipped: {error}");
            return;
        }
        Err(error) => panic!("{error}"),
    };
    for frame in &report.frames {
        assert!(
            frame.reasons.is_empty(),
            "{}@{}: {:?}",
            frame.case,
            frame.time_s,
            frame.reasons
        );
    }
    assert!(
        report.accepted_wrong.is_empty(),
        "accepted wrong frames: {:?}",
        report.accepted_wrong
    );
    assert!(
        report.rejected.len() >= 5,
        "fewer wrong-frame pairs than cases: {}",
        report.rejected.len()
    );
    assert!(
        report.accepted_controls.is_empty(),
        "accepted misaligned frames: {:?}",
        report.accepted_controls
    );
    assert!(report.repeat_identical, "repeat native render differs");
}
