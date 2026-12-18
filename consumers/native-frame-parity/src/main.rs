//! Compare the aligned Pixi captures against the native Metal renderer.
//!
//! Run from the repository root after the Chromium capture:
//!
//! ```sh
//! cargo run --offline --manifest-path consumers/native-frame-parity/Cargo.toml -- runs/native-parity
//! ```
//!
//! The argument is the capture directory the browser test wrote. Every case is
//! replayed natively at the captured camera, both PNG products are reduced to
//! the same text metrics and compared under the committed per-case tolerances.
//! The binary exits non-zero when a frame is outside its tolerance, when a
//! neighbouring frame passes, or when a repeat native render differs.

use std::path::{Path, PathBuf};
use std::process::ExitCode;

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}

fn run() -> Result<(), String> {
    let capture = std::env::args()
        .nth(1)
        .ok_or_else(|| "usage: native-frame-parity <capture-dir>".to_owned())?;
    let capture = PathBuf::from(capture);
    let repo_root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .canonicalize()
        .map_err(|error| format!("repository root: {error}"))?;
    let cases = capture.join("cases.json");
    let report = avengine_animator_native_frame_parity::verify(&repo_root, &capture, &cases)?;
    println!("{}", report.summary());
    let path = avengine_animator_native_frame_parity::write_report(&capture, &report)?;
    println!("report: {}", path.display());

    let outside: Vec<&str> = report
        .frames
        .iter()
        .filter(|frame| !frame.reasons.is_empty())
        .map(|frame| frame.case.as_str())
        .collect();
    if !outside.is_empty() {
        return Err(format!("frames outside tolerance: {outside:?}"));
    }
    if !report.accepted_wrong.is_empty() {
        return Err(format!(
            "neighbouring frames passed the tolerance: {:?}",
            report.accepted_wrong
        ));
    }
    if !report.accepted_controls.is_empty() {
        return Err(format!(
            "misaligned frames passed the tolerance: {:?}",
            report.accepted_controls
        ));
    }
    if !report.repeat_identical {
        return Err("a repeat native render is not byte identical".to_owned());
    }
    println!("PASS aligned native and Pixi frames agree inside the documented tolerances");
    Ok(())
}
