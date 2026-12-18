//! Command-line entry point for the Android host.
//!
//! One run forces exactly one backend, prints the receipt as `key: value` lines
//! and exits with a code that separates an adapter error from a failed pixel
//! expectation:
//!
//! - `0` every claim held;
//! - `1` the device produced pixels that failed a check;
//! - `2` the forced backend offered no adapter or no device;
//! - `3` the arguments or the project files were unusable.
//!
//! Example on the device:
//!
//! ```sh
//! ./avengine-animator-android-host /data/local/tmp/anim262/project --backend gles
//! ```

use std::path::PathBuf;
use std::process::ExitCode;

use avengine_animator_android_host::{Backend, backend_name, project_dir, verify};

fn main() -> ExitCode {
    let mut backend = None;
    let mut project = None;
    let mut iterations = 3;
    let arguments = std::env::args().skip(1).collect::<Vec<_>>();
    let mut index = 0;
    while index < arguments.len() {
        match arguments[index].as_str() {
            "--backend" => {
                index += 1;
                let Some(name) = arguments.get(index) else {
                    return usage("--backend needs a value");
                };
                match Backend::parse(name) {
                    Some(parsed) => backend = Some(parsed),
                    None => return usage(&format!("unknown backend {name}")),
                }
            }
            "--iterations" => {
                index += 1;
                let Some(value) = arguments.get(index) else {
                    return usage("--iterations needs a value");
                };
                match value.parse::<usize>() {
                    Ok(parsed) if parsed > 0 => iterations = parsed,
                    _ => return usage(&format!("invalid iteration count {value}")),
                }
            }
            "--help" | "-h" => {
                println!(
                    "usage: avengine-animator-android-host [project-dir] --backend <vulkan|gles> [--iterations N]"
                );
                return ExitCode::SUCCESS;
            }
            other if other.starts_with('-') => return usage(&format!("unknown flag {other}")),
            other => project = Some(PathBuf::from(other)),
        }
        index += 1;
    }
    let Some(backend) = backend else {
        return usage("--backend <vulkan|gles> is required");
    };
    let project = project.unwrap_or_else(project_dir);

    println!("host: android armv7");
    println!("backend-requested: {}", backend_name(backend.wgpu()));
    println!("project-dir: {}", project.display());
    println!("iterations: {iterations}");

    match verify(backend, &project, iterations) {
        Ok(report) => {
            println!("{}", report.summary());
            println!("result: verified");
            ExitCode::SUCCESS
        }
        Err(error) if error.starts_with("no adapter") => {
            println!("adapter-error: {error}");
            println!("result: backend-unavailable");
            ExitCode::from(2)
        }
        Err(error) => {
            println!("check-error: {error}");
            println!("result: failed");
            ExitCode::from(1)
        }
    }
}

fn usage(message: &str) -> ExitCode {
    println!("usage-error: {message}");
    println!(
        "usage: avengine-animator-android-host [project-dir] --backend <vulkan|gles> [--iterations N]"
    );
    ExitCode::from(3)
}
