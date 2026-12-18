//! Test-host helpers shared by the sprite tests.
//!
//! The crate under test never creates an instance, adapter or device. These
//! helpers do, because a pixel test needs a real host to stand in for the one
//! that owns the backend.

#![allow(dead_code)]

pub mod capture;
pub mod clip_fixture;
#[cfg(feature = "wgpu")]
pub mod mesh_host;
#[cfg(feature = "wgpu")]
pub mod sprite_host;

use std::future::Future;
use std::pin::pin;
use std::sync::{Arc, Condvar, Mutex};
use std::task::{Context, Poll, Wake, Waker};

pub struct Parker {
    ready: Mutex<bool>,
    signal: Condvar,
}

impl Default for Parker {
    fn default() -> Self {
        Self {
            ready: Mutex::new(false),
            signal: Condvar::new(),
        }
    }
}

impl Wake for Parker {
    fn wake(self: Arc<Self>) {
        self.wake_by_ref();
    }

    fn wake_by_ref(self: &Arc<Self>) {
        let mut ready = self.ready.lock().expect("parker lock");
        *ready = true;
        self.signal.notify_one();
    }
}

impl Parker {
    fn park(&self) {
        let mut ready = self.ready.lock().expect("parker lock");
        while !*ready {
            ready = self.signal.wait(ready).expect("parker wait");
        }
        *ready = false;
    }
}

pub fn block_on<F: Future>(future: F) -> F::Output {
    let mut future = pin!(future);
    let parker = Arc::new(Parker::default());
    let waker = Waker::from(Arc::clone(&parker));
    let mut context = Context::from_waker(&waker);
    loop {
        match future.as_mut().poll(&mut context) {
            Poll::Ready(value) => return value,
            Poll::Pending => parker.park(),
        }
    }
}

/// Request the one device these tests use; `None` when no adapter exists.
pub fn host_device() -> Option<(wgpu::Device, wgpu::Queue)> {
    host_device_info().map(|(device, queue, _)| (device, queue))
}

/// The one device these tests use plus the adapter it came from, so a test can
/// record which backend produced its pixels; `None` when no adapter exists.
pub fn host_device_info() -> Option<(wgpu::Device, wgpu::Queue, wgpu::AdapterInfo)> {
    let instance = wgpu::Instance::new(wgpu::InstanceDescriptor::new_without_display_handle());
    let adapter =
        block_on(instance.request_adapter(&wgpu::RequestAdapterOptions::default())).ok()?;
    let info = adapter.get_info();
    println!(
        "test host adapter: {} ({:?}), driver {}",
        info.name, info.backend, info.driver
    );
    let (device, queue) = block_on(adapter.request_device(&wgpu::DeviceDescriptor {
        label: Some("animator sprite test device"),
        required_features: wgpu::Features::empty(),
        required_limits: wgpu::Limits::downlevel_webgl2_defaults(),
        ..Default::default()
    }))
    .ok()?;
    Some((device, queue, info))
}

/// A readable `Rgba8Unorm` colour target of a square size.
pub fn target(device: &wgpu::Device, size: u32) -> wgpu::Texture {
    device.create_texture(&wgpu::TextureDescriptor {
        label: Some("animator sprite test target"),
        size: wgpu::Extent3d {
            width: size,
            height: size,
            depth_or_array_layers: 1,
        },
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format: wgpu::TextureFormat::Rgba8Unorm,
        usage: wgpu::TextureUsages::RENDER_ATTACHMENT
            | wgpu::TextureUsages::COPY_SRC
            | wgpu::TextureUsages::COPY_DST,
        view_formats: &[],
    })
}

/// Read a square target back as top-down RGBA rows.
pub fn read_target(
    device: &wgpu::Device,
    queue: &wgpu::Queue,
    texture: &wgpu::Texture,
    size: u32,
) -> Vec<[u8; 4]> {
    let bytes_per_row = size.div_ceil(256) * 256;
    let staging = device.create_buffer(&wgpu::BufferDescriptor {
        label: Some("animator sprite test readback"),
        size: u64::from(bytes_per_row) * u64::from(size),
        usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
        mapped_at_creation: false,
    });
    let mut encoder = device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
        label: Some("animator sprite test readback"),
    });
    encoder.copy_texture_to_buffer(
        wgpu::TexelCopyTextureInfo {
            texture,
            mip_level: 0,
            origin: wgpu::Origin3d::ZERO,
            aspect: wgpu::TextureAspect::All,
        },
        wgpu::TexelCopyBufferInfo {
            buffer: &staging,
            layout: wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(bytes_per_row),
                rows_per_image: Some(size),
            },
        },
        wgpu::Extent3d {
            width: size,
            height: size,
            depth_or_array_layers: 1,
        },
    );
    queue.submit([encoder.finish()]);

    let (sender, receiver) = std::sync::mpsc::channel();
    staging
        .slice(..)
        .map_async(wgpu::MapMode::Read, move |result| {
            let _ = sender.send(result);
        });
    device
        .poll(wgpu::PollType::wait_indefinitely())
        .expect("poll readback");
    receiver
        .recv()
        .expect("map callback")
        .expect("map readback");
    let mapped = staging.slice(..).get_mapped_range().expect("map readback");
    let pixels = mapped
        .chunks_exact(bytes_per_row as usize)
        .take(size as usize)
        .flat_map(|row| {
            row[..(size as usize) * 4]
                .chunks_exact(4)
                .map(|pixel| [pixel[0], pixel[1], pixel[2], pixel[3]])
                .collect::<Vec<_>>()
        })
        .collect();
    drop(mapped);
    staging.unmap();
    pixels
}
