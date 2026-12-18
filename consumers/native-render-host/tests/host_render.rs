//! Metal receipt for the isolated host.
//!
//! The test runs the whole host: one Metal device, a real clip sample, two
//! instances, a caller-owned pass, pixel readback and the texture rebind. It
//! skips only when this machine has no Metal adapter, as the render crate's own
//! GPU tests do.

use avengine_animator_native_host::verify;

#[test]
fn isolated_host_renders_two_instances_and_rebinds_textures() {
    match verify() {
        Ok(report) => println!("{}", report.summary()),
        Err(error) if error.starts_with("no Metal adapter") => {
            println!("skipped: {error}");
        }
        Err(error) => panic!("native host verification failed: {error}"),
    }
}
