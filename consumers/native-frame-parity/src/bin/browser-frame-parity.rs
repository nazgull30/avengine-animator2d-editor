//! Native baseline and comparison host for the browser frame comparison.
//!
//! Run from the repository root:
//!
//! ```sh
//! cargo run --offline --manifest-path consumers/native-frame-parity/Cargo.toml \
//!   --bin browser-frame-parity -- fit > reference/browser-parity/cases.json
//! cargo run --offline --manifest-path consumers/native-frame-parity/Cargo.toml \
//!   --bin browser-frame-parity -- baseline runs/browser-frame-parity
//! cargo run --offline --manifest-path consumers/native-frame-parity/Cargo.toml \
//!   --bin browser-frame-parity -- compare webgpu runs/browser-frame-parity
//! ```
//!
//! `fit` fills the committed cameras, `baseline` renders the native side and
//! writes the committed fixture plus the resolved browser manifest, and
//! `compare` reduces a browser capture directory to text metrics and compares
//! it against the fixture. The comparison exits non-zero when a frame is
//! outside its tolerance, when a neighbouring frame passes or when the
//! alignment control passes.

use std::path::{Path, PathBuf};
use std::process::ExitCode;

use avengine_animator_native_frame_parity::browser::{
    compare, fitted_manifest, load_cases, resolve, write_baseline, write_report,
};

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}

fn usage() -> String {
    "usage: browser-frame-parity <fit|baseline|compare> [renderer] [capture-dir]".to_owned()
}

fn run() -> Result<(), String> {
    let repo_root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .canonicalize()
        .map_err(|error| format!("repository root: {error}"))?;
    let cases_path = repo_root.join("reference/browser-parity/cases.json");
    let fixture_path = repo_root.join("reference/browser-parity/native-metrics.json");
    let mut arguments = std::env::args().skip(1);
    let command = arguments.next().ok_or_else(usage)?;
    match command.as_str() {
        "fit" => {
            let manifest = fitted_manifest(&repo_root, &cases_path)?;
            println!(
                "{}",
                serde_json::to_string_pretty(&manifest).map_err(|error| error.to_string())?
            );
            Ok(())
        }
        "baseline" => {
            let capture = arguments.next().map_or_else(
                || repo_root.join("runs/browser-frame-parity"),
                PathBuf::from,
            );
            let cases = load_cases(&cases_path)?;
            // The committed camera and its presentation must still agree before
            // a baseline is recorded against them.
            resolve(&repo_root, &cases)?;
            match write_baseline(&repo_root, &cases_path, &fixture_path, &capture) {
                Ok(_) => {
                    println!("baseline: {}", fixture_path.display());
                    println!("capture: {}", capture.display());
                    Ok(())
                }
                Err(error) if error.starts_with("no Metal adapter") => {
                    println!("skipped: {error}");
                    Ok(())
                }
                Err(error) => Err(error),
            }
        }
        "compare" => {
            let renderer = arguments.next().ok_or_else(usage)?;
            let capture = arguments.next().map_or_else(
                || repo_root.join("runs/browser-frame-parity"),
                PathBuf::from,
            );
            resolve(&repo_root, &load_cases(&cases_path)?)?;
            let report = compare(&repo_root, &cases_path, &fixture_path, &capture, &renderer)?;
            println!("{}", report.summary());
            println!("report: {}", write_report(&capture, &report)?.display());
            if !report.accepted_wrong.is_empty() {
                return Err(format!(
                    "neighbouring frames passed the tolerance: {:?}",
                    report.accepted_wrong
                ));
            }
            if !report.accepted_controls.is_empty() {
                return Err(format!(
                    "panned frames passed the tolerance: {:?}",
                    report.accepted_controls
                ));
            }
            let outside: Vec<&str> = report
                .frames
                .iter()
                .filter(|frame| !frame.reasons.is_empty())
                .map(|frame| frame.id.as_str())
                .collect();
            if !outside.is_empty() {
                return Err(format!("frames outside tolerance: {outside:?}"));
            }
            println!("PASS browser frames agree with the native baseline");
            Ok(())
        }
        other => Err(format!("unknown command {other}; {}", usage())),
    }
}
