//! Device-side mobile-baseline check, separate from the static checks.
//!
//! This test asks the host for an adapter, reports what it found, and fails
//! with the adapter name, backend and every unmet limit when the adapter cannot
//! draw the baseline envelope. It also asks the adapter for a device under
//! [`BASELINE_LIMITS`], which proves the request is accepted before any host
//! draws. When no adapter exists the test prints a skip reason and passes, as
//! the other device tests in this crate do.
//!
//! It never changes a device: no swapchain, no surface, no pipeline and no
//! submission.

#![cfg(feature = "wgpu")]

mod common;

use avengine_animator_render::{BASELINE_LIMITS, REQUIRED_FEATURES, check_adapter};

#[test]
fn host_adapter_meets_the_mobile_baseline() {
    let instance = wgpu::Instance::new(wgpu::InstanceDescriptor::new_without_display_handle());
    let Some(adapter) =
        common::block_on(instance.request_adapter(&wgpu::RequestAdapterOptions::default())).ok()
    else {
        println!("adapter baseline: skipped, this host exposes no adapter");
        return;
    };
    let info = adapter.get_info();
    let limits = adapter.limits();
    println!(
        "adapter baseline: {} ({:?}), driver {} {}",
        info.name, info.backend, info.driver, info.driver_info
    );
    println!(
        "  texture {} bind groups {} vertex buffers {} attributes {} uniform {} bytes",
        limits.max_texture_dimension_2d,
        limits.max_bind_groups,
        limits.max_vertex_buffers,
        limits.max_vertex_attributes,
        limits.max_uniform_buffer_binding_size,
    );
    let support = check_adapter(&limits, adapter.features());
    assert!(
        support.is_ok(),
        "adapter {} ({:?}) is unsupported by the mobile baseline: {}",
        info.name,
        info.backend,
        support.expect_err("checked unsupported above"),
    );

    let requested = common::block_on(adapter.request_device(&wgpu::DeviceDescriptor {
        label: Some("animator baseline adapter check"),
        required_features: REQUIRED_FEATURES,
        required_limits: BASELINE_LIMITS,
        ..Default::default()
    }));
    assert!(
        requested.is_ok(),
        "adapter {} ({:?}) rejects the baseline limits: {:?}",
        info.name,
        info.backend,
        requested.err()
    );
    println!("  meets the mobile baseline and accepts its limits");
}
