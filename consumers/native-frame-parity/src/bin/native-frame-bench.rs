//! Measure native frame preparation, upload, submission and readback.
//!
//! Run from the repository root:
//!
//! ```sh
//! cargo run --offline --manifest-path consumers/native-frame-parity/Cargo.toml \
//!   --bin native-frame-bench -- runs/native-bench
//! ```
//!
//! The optional argument is the output directory; the defaults are the ignored
//! `runs/native-bench/` directory, 10 warmup frames and 40 measured frames per
//! case. The report is text and JSON only.

use std::path::{Path, PathBuf};
use std::process::ExitCode;

use avengine_animator_native_frame_parity::bench::{DEFAULT_FRAMES, DEFAULT_WARMUP, benchmark};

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
    let mut arguments = std::env::args().skip(1);
    let mut output = None;
    let mut warmup = DEFAULT_WARMUP;
    let mut frames = DEFAULT_FRAMES;
    while let Some(argument) = arguments.next() {
        match argument.as_str() {
            "--warmup" => {
                warmup = arguments
                    .next()
                    .ok_or_else(|| "--warmup needs a count".to_owned())?
                    .parse()
                    .map_err(|error| format!("--warmup: {error}"))?;
            }
            "--frames" => {
                frames = arguments
                    .next()
                    .ok_or_else(|| "--frames needs a count".to_owned())?
                    .parse()
                    .map_err(|error| format!("--frames: {error}"))?;
            }
            flag if flag.starts_with('-') => return Err(format!("unknown flag {flag}")),
            path => output = Some(PathBuf::from(path)),
        }
    }
    if warmup == 0 || frames == 0 {
        return Err("warmup and frames must be positive".to_owned());
    }
    let repo_root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .canonicalize()
        .map_err(|error| format!("repository root: {error}"))?;
    let output = output.unwrap_or_else(|| repo_root.join("runs/native-bench"));
    let report = benchmark(&repo_root, &output, warmup, frames)?;
    println!("{}", report.summary());
    println!(
        "report: {}",
        output.join("native-bench-report.md").display()
    );
    println!(
        "json:   {}",
        output.join("native-bench-report.json").display()
    );
    Ok(())
}
