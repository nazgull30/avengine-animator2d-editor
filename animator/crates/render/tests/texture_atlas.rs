//! Texture atlas tests: CPU region math, sampling and color space always run;
//! the upload and Metal-style readback tests require the `wgpu` feature.
//!
//! A real host supplies decoded RGBA8 bytes. These tests supply them in memory,
//! so nothing here opens a file, and the GPU half creates its own test device
//! because the crate under test never creates one.

use avengine_animator_render::{
    DrawItem, DrawList, Geometry, TextureAtlas, TextureBinding, TextureColorSpace, TextureError,
    TextureImage, TextureRegion, atlas_uv, premultiply, region_uv_rect, srgb_to_linear,
};
use avengine_animator_schema::{BlendMode, SlotColor};

fn asset(value: &str) -> avengine_animator_schema::AssetId {
    value.into()
}

/// A 4x4 image whose texel encodes its own coordinates.
fn coordinate_image() -> TextureImage {
    let mut bytes = Vec::new();
    for y in 0_u8..4 {
        for x in 0_u8..4 {
            bytes.extend_from_slice(&[x * 40, y * 40, 7, 255]);
        }
    }
    TextureImage::from_rgba8("sheet", 4, 4, TextureColorSpace::Srgb, bytes).expect("image")
}

/// A 2x2 image with four distinct corners, used for edge and alpha checks.
fn corner_image() -> TextureImage {
    TextureImage::from_rgba8(
        "corners",
        2,
        2,
        TextureColorSpace::Srgb,
        vec![
            255, 0, 0, 255, // top-left red, opaque
            0, 255, 0, 255, // top-right green, opaque
            0, 0, 255, 255, // bottom-left blue, opaque
            255, 255, 255, 255, // bottom-right white, opaque
        ],
    )
    .expect("image")
}

fn close(left: f32, right: f32) {
    assert!(
        (left - right).abs() < 1.0e-5,
        "expected {right}, got {left}"
    );
}

#[test]
fn upload_rejects_a_buffer_that_cannot_be_an_rgba8_image() {
    assert_eq!(
        TextureImage::from_rgba8("a", 0, 2, TextureColorSpace::Srgb, Vec::new()),
        Err(TextureError::ZeroDimension {
            width: 0,
            height: 2
        })
    );
    assert_eq!(
        TextureImage::from_rgba8(
            "a",
            avengine_animator_render::MAX_TEXTURE_DIMENSION + 1,
            1,
            TextureColorSpace::Srgb,
            Vec::new(),
        ),
        Err(TextureError::DimensionTooLarge {
            width: avengine_animator_render::MAX_TEXTURE_DIMENSION + 1,
            height: 1,
            limit: avengine_animator_render::MAX_TEXTURE_DIMENSION,
        })
    );
    assert_eq!(
        TextureImage::from_rgba8("a", 2, 2, TextureColorSpace::Srgb, vec![0; 15]),
        Err(TextureError::ByteLength {
            expected: 16,
            actual: 15
        })
    );
}

#[test]
fn shared_asset_holds_one_image_and_regions_crop_it() {
    let mut atlas = TextureAtlas::new();
    let image = coordinate_image();
    assert!(atlas.insert(image.clone()).is_none());
    assert!(atlas.insert(image.clone()).is_some());
    assert_eq!(atlas.len(), 1);

    let sheet = asset("sheet");
    // Two attachments of one asset crop different regions. Sampling maps the
    // region-relative UV onto the base image, so a region texel centre is
    // exact and a region edge is bilinear like any other atlas UV.
    let top_right = atlas
        .sample(&sheet, Some([2, 1, 2, 2]), [0.25, 0.25])
        .expect("region sample");
    assert_eq!(
        top_right,
        [80.0 / 255.0, 40.0 / 255.0, 7.0 / 255.0, 1.0],
        "the region's own top-left texel centre is exact"
    );
    let bottom_right = atlas
        .sample(&sheet, Some([2, 1, 2, 2]), [0.75, 0.75])
        .expect("region sample");
    assert_eq!(
        bottom_right,
        [120.0 / 255.0, 80.0 / 255.0, 7.0 / 255.0, 1.0]
    );
    // An interior region edge blends the neighbouring atlas texel, which is
    // the same filtered edge a GPU texture view would produce without gutters.
    let interior_edge = atlas
        .sample(&sheet, Some([2, 1, 2, 2]), [0.0, 0.0])
        .expect("region edge sample");
    close(interior_edge[0], 60.0 / 255.0);
    close(interior_edge[1], 20.0 / 255.0);
    close(interior_edge[2], 7.0 / 255.0);
    close(interior_edge[3], 1.0);
    let whole = atlas
        .sample(&sheet, None, [0.0, 0.0])
        .expect("whole sample");
    assert_eq!(whole, [0.0, 0.0, 7.0 / 255.0, 1.0]);
    // A region flush with the base image edge clamps exactly like the whole
    // image, so a crop at 0,0 is identical to the uncropped upload.
    assert_eq!(
        atlas
            .sample(&sheet, Some([0, 0, 2, 2]), [0.0, 0.0])
            .expect("border region"),
        whole
    );

    let region = TextureRegion::cropped(&image, [2, 1, 2, 2]).expect("region");
    assert_eq!(region.asset, sheet);
    assert_eq!(region.uv_rect(&image), [0.5, 0.25, 1.0, 0.75]);
    assert_eq!(region.atlas_uv(&image, [0.0, 0.0]), Ok([0.5, 0.25]));
    assert_eq!(region.atlas_uv(&image, [1.0, 1.0]), Ok([1.0, 0.75]));
}

#[test]
fn region_math_rejects_zero_out_of_bounds_and_bad_uv() {
    assert_eq!(region_uv_rect(None, [4, 4]), Ok([0.0, 0.0, 1.0, 1.0]));
    assert_eq!(
        region_uv_rect(Some([2, 1, 2, 2]), [4, 4]),
        Ok([0.5, 0.25, 1.0, 0.75])
    );
    assert_eq!(
        region_uv_rect(Some([1, 1, 0, 2]), [4, 4]),
        Err(avengine_animator_render::RegionError::ZeroSize {
            region: [1, 1, 0, 2]
        })
    );
    assert_eq!(
        region_uv_rect(Some([3, 0, 2, 1]), [4, 4]),
        Err(avengine_animator_render::RegionError::OutOfBounds {
            region: [3, 0, 2, 1],
            size: [4, 4]
        })
    );
    assert_eq!(
        atlas_uv(None, [4, 4], [1.5, 0.0]),
        Err(avengine_animator_render::RegionError::UvOutOfRange { uv: [1.5, 0.0] })
    );
    match atlas_uv(None, [4, 4], [f32::NAN, 0.0]) {
        Err(avengine_animator_render::RegionError::NonFiniteUv { uv }) => {
            assert!(uv[0].is_nan());
            assert_eq!(uv[1], 0.0);
        }
        other => panic!("expected a non-finite UV rejection, got {other:?}"),
    }
    let image = coordinate_image();
    assert_eq!(
        TextureRegion::cropped(&image, [3, 0, 2, 1]),
        Err(avengine_animator_render::RegionError::OutOfBounds {
            region: [3, 0, 2, 1],
            size: [4, 4]
        })
    );
}

#[test]
fn bilinear_sampling_clamps_to_border_texels_instead_of_wrapping() {
    let image = corner_image();
    assert_eq!(image.sample_encoded([0.0, 0.0]), [1.0, 0.0, 0.0, 1.0]);
    assert_eq!(image.sample_encoded([1.0, 1.0]), [1.0, 1.0, 1.0, 1.0]);
    let center = image.sample_encoded([0.5, 0.5]);
    close(center[0], 0.5);
    close(center[1], 0.5);
    close(center[2], 0.5);
    close(center[3], 1.0);

    // A leftward uv leaves the image: clamp-to-edge keeps the left column,
    // while repeat addressing would have returned the green/white right column.
    let left = image.sample_encoded([-1.0, 0.5]);
    close(left[0], 0.5);
    close(left[1], 0.0);
    close(left[2], 0.5);
    // A rightward uv keeps the right column instead of wrapping to the left.
    let right = image.sample_encoded([2.0, 0.5]);
    close(right[0], 0.5);
    close(right[1], 1.0);
    close(right[2], 0.5);

    // Non-finite coordinates sample the top-left texel rather than panicking.
    assert_eq!(
        image.sample_encoded([f32::NAN, f32::INFINITY]),
        [1.0, 0.0, 0.0, 1.0]
    );
}

#[test]
fn straight_alpha_is_sampled_unchanged_and_premultiplied_separately() {
    let translucent = TextureImage::from_rgba8(
        "alpha",
        1,
        1,
        TextureColorSpace::Srgb,
        vec![255, 128, 64, 0],
    )
    .expect("image");
    let sample = translucent.sample_encoded([0.5, 0.5]);
    close(sample[0], 1.0);
    close(sample[3], 0.0);
    assert_eq!(
        premultiply(sample),
        [0.0, 0.0, 0.0, 0.0],
        "a transparent texel contributes nothing, and its straight RGB survives"
    );
    let half = premultiply([1.0, 0.5, 0.25, 0.5]);
    close(half[0], 0.5);
    close(half[1], 0.25);
    close(half[2], 0.125);
    close(half[3], 0.5);
}

#[test]
fn srgb_bytes_stay_encoded_and_linear_sampling_is_diagnostic_only() {
    let bytes = vec![128, 128, 128, 255];
    let srgb = TextureImage::from_rgba8("gray", 1, 1, TextureColorSpace::Srgb, bytes.clone())
        .expect("image");
    let linear =
        TextureImage::from_rgba8("gray", 1, 1, TextureColorSpace::Linear, bytes).expect("image");
    assert_eq!(srgb.color_space(), TextureColorSpace::Srgb);
    assert_eq!(linear.color_space(), TextureColorSpace::Linear);

    // The stored and sampled encoded value is untouched by the upload path.
    close(srgb.sample_encoded([0.5, 0.5])[0], 128.0 / 255.0);
    // Only the explicit diagnostic decode changes it.
    close(
        srgb.sample_linear([0.5, 0.5])[0],
        srgb_to_linear(128.0 / 255.0),
    );
    close(srgb_to_linear(128.0 / 255.0), 0.215_860_53);
    // A linear-marked image is not decoded a second time.
    close(linear.sample_linear([0.5, 0.5])[0], 128.0 / 255.0);
}

fn textured_item(asset_name: &str) -> DrawItem {
    DrawItem {
        slot: "slot".into(),
        attachment: "attachment".into(),
        layer: "layer".into(),
        draw_order: 0,
        blend: BlendMode::Normal,
        tint: SlotColor::new(1.0, 1.0, 1.0, 1.0),
        dark_tint: None,
        texture: Some(TextureBinding {
            asset: asset(asset_name),
            region: None,
        }),
        clip: None,
        geometry: Geometry::Quad {
            center_px: [4.0, 4.0],
            size_px: [8.0, 8.0],
            uv_rect: [0.0, 0.0, 1.0, 1.0],
        },
    }
}

#[test]
fn missing_assets_are_reported_in_draw_order_once_each() {
    let mut atlas = TextureAtlas::new();
    atlas.insert(corner_image());
    let list = DrawList {
        items: vec![
            textured_item("corners"),
            textured_item("gone"),
            textured_item("gone"),
            textured_item("also_gone"),
        ],
        clips: Vec::new(),
    };
    assert_eq!(
        atlas.missing_assets(&list),
        vec![asset("gone"), asset("also_gone")]
    );
    assert_eq!(
        atlas.sample(&asset("gone"), None, [0.5, 0.5]),
        Err(TextureError::MissingAsset {
            asset: asset("gone")
        })
    );
    assert_eq!(
        atlas.require(&asset("gone")),
        Err(TextureError::MissingAsset {
            asset: asset("gone")
        })
    );
}

#[cfg(feature = "wgpu")]
mod gpu {
    use std::future::Future;
    use std::pin::pin;
    use std::sync::{Arc, Condvar, Mutex};
    use std::task::{Context, Poll, Wake, Waker};

    use avengine_animator_render::{
        GpuAtlas, TargetError, TargetFormat, TextureColorSpace, TextureError, TextureImage,
        UPLOAD_FORMAT, UPLOAD_USAGE, sampler_descriptor, upload_format,
    };
    use wgpu::TextureFormat;

    const TARGET_SIZE: u32 = 8;

    #[derive(Default)]
    struct Parker {
        ready: Mutex<bool>,
        signal: Condvar,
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

    fn block_on<F: Future>(future: F) -> F::Output {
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

    fn host_device() -> Option<(wgpu::Device, wgpu::Queue)> {
        let instance = wgpu::Instance::new(wgpu::InstanceDescriptor::new_without_display_handle());
        let adapter =
            block_on(instance.request_adapter(&wgpu::RequestAdapterOptions::default())).ok()?;
        let info = adapter.get_info();
        println!(
            "texture test host adapter: {} ({:?}), driver {}",
            info.name, info.backend, info.driver
        );
        block_on(adapter.request_device(&wgpu::DeviceDescriptor {
            label: Some("animator texture test device"),
            required_features: wgpu::Features::empty(),
            required_limits: wgpu::Limits::downlevel_webgl2_defaults(),
            ..Default::default()
        }))
        .ok()
    }

    fn corner_image() -> TextureImage {
        TextureImage::from_rgba8(
            "corners",
            2,
            2,
            TextureColorSpace::Srgb,
            vec![
                255, 0, 0, 255, // top-left red
                0, 0, 255, 0, // top-right blue with zero alpha
                0, 255, 0, 255, // bottom-left green
                255, 255, 255, 128, // bottom-right half-transparent white
            ],
        )
        .expect("image")
    }

    #[test]
    fn upload_format_stays_rgba8_unorm_and_is_not_the_target_format() {
        // The source channel space changes no format: encoded sRGB bytes upload
        // as Rgba8Unorm so sampling returns them unchanged.
        assert_eq!(
            upload_format(TextureColorSpace::Srgb),
            TextureFormat::Rgba8Unorm
        );
        assert_eq!(
            upload_format(TextureColorSpace::Linear),
            TextureFormat::Rgba8Unorm
        );
        assert_eq!(UPLOAD_FORMAT, TextureFormat::Rgba8Unorm);
        assert!(UPLOAD_USAGE.contains(wgpu::TextureUsages::TEXTURE_BINDING));
        assert!(UPLOAD_USAGE.contains(wgpu::TextureUsages::COPY_DST));
        // The target format stays separate and still rejects sRGB.
        assert_eq!(
            TargetFormat::new(TextureFormat::Rgba8UnormSrgb),
            Err(TargetError::Srgb {
                format: TextureFormat::Rgba8UnormSrgb
            })
        );
        assert!(TargetFormat::new(UPLOAD_FORMAT).is_ok());
        let sampler = sampler_descriptor();
        assert_eq!(sampler.address_mode_u, wgpu::AddressMode::ClampToEdge);
        assert_eq!(sampler.address_mode_v, wgpu::AddressMode::ClampToEdge);
        assert_eq!(sampler.mag_filter, wgpu::FilterMode::Linear);
        assert_eq!(sampler.min_filter, wgpu::FilterMode::Linear);
        assert_eq!(sampler.mipmap_filter, wgpu::MipmapFilterMode::Nearest);
    }

    #[test]
    fn gpu_atlas_uploads_one_texture_per_asset_and_releases_it() {
        let Some((device, queue)) = host_device() else {
            println!("skipped: no wgpu adapter is available on this host");
            return;
        };
        let mut atlas = GpuAtlas::new();
        let image = corner_image();
        {
            let (entry, inserted) = atlas.ensure(&device, &queue, &image);
            assert!(inserted);
            assert_eq!(entry.size(), [2, 2]);
            assert_eq!(entry.color_space(), TextureColorSpace::Srgb);
        }
        assert_eq!(atlas.len(), 1);

        // A second image for the same stable asset id is not re-uploaded, so
        // every region of that asset keeps sampling one texture.
        let replacement =
            TextureImage::from_rgba8("corners", 1, 1, TextureColorSpace::Srgb, vec![1, 2, 3, 4])
                .expect("image");
        let (entry, inserted) = atlas.ensure(&device, &queue, &replacement);
        assert!(!inserted);
        assert_eq!(entry.size(), [2, 2]);
        assert_eq!(atlas.len(), 1);

        let second =
            TextureImage::from_rgba8("other", 1, 1, TextureColorSpace::Srgb, vec![1, 2, 3, 4])
                .expect("image");
        assert!(atlas.ensure(&device, &queue, &second).1);
        assert_eq!(atlas.len(), 2);

        assert!(atlas.remove(&"other".into()).is_some());
        assert_eq!(atlas.len(), 1);
        match atlas.require(&"other".into()) {
            Err(TextureError::MissingAsset { asset }) => assert_eq!(asset, "other".into()),
            Ok(entry) => panic!("expected a missing asset, got {entry:?}"),
            other => panic!("expected a missing asset, got {other:?}"),
        }
    }

    const SHADER: &str = r"
@group(0) @binding(0) var tex: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;

struct VertexOut {
    @builtin(position) position: vec4f,
    @location(0) uv: vec2f,
};

@vertex
fn vs_main(@builtin(vertex_index) index: u32) -> VertexOut {
    var corners = array<vec2f, 4>(
        vec2f(0.0, 0.0),
        vec2f(1.0, 0.0),
        vec2f(1.0, 1.0),
        vec2f(0.0, 1.0),
    );
    let corner = corners[index % 4u];
    var out: VertexOut;
    out.position = vec4f(corner.x * 2.0 - 1.0, corner.y * 2.0 - 1.0, 0.0, 1.0);
    out.uv = corner;
    return out;
}

@fragment
fn fs_main(in: VertexOut) -> @location(0) vec4f {
    return textureSample(tex, samp, in.uv);
}
";

    fn target(device: &wgpu::Device) -> wgpu::Texture {
        device.create_texture(&wgpu::TextureDescriptor {
            label: Some("animator texture test target"),
            size: wgpu::Extent3d {
                width: TARGET_SIZE,
                height: TARGET_SIZE,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: TextureFormat::Rgba8Unorm,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT
                | wgpu::TextureUsages::COPY_SRC
                | wgpu::TextureUsages::COPY_DST,
            view_formats: &[],
        })
    }

    fn read_target(
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        texture: &wgpu::Texture,
    ) -> Vec<[u8; 4]> {
        let bytes_per_row = 256_u32;
        let staging = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("animator texture test readback"),
            size: u64::from(bytes_per_row) * u64::from(TARGET_SIZE),
            usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });
        let mut encoder = device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
            label: Some("animator texture test readback"),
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
                    rows_per_image: Some(TARGET_SIZE),
                },
            },
            wgpu::Extent3d {
                width: TARGET_SIZE,
                height: TARGET_SIZE,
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
            .take(TARGET_SIZE as usize)
            .flat_map(|row| {
                row[..(TARGET_SIZE as usize) * 4]
                    .chunks_exact(4)
                    .map(|pixel| [pixel[0], pixel[1], pixel[2], pixel[3]])
                    .collect::<Vec<_>>()
            })
            .collect();
        drop(mapped);
        staging.unmap();
        pixels
    }

    #[test]
    fn uploaded_texture_samples_clamped_edges_and_straight_alpha() {
        let Some((device, queue)) = host_device() else {
            println!("skipped: no wgpu adapter is available on this host");
            return;
        };
        let mut atlas = GpuAtlas::new();
        let image = corner_image();
        let (entry, inserted) = atlas.ensure(&device, &queue, &image);
        assert!(inserted);
        let sampler = GpuAtlas::sampler(&device);

        let bind_group_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("animator texture test bind layout"),
            entries: &[
                wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable: true },
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                    count: None,
                },
            ],
        });
        let bind_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("animator texture test bind group"),
            layout: &bind_group_layout,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: wgpu::BindingResource::TextureView(entry.view()),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: wgpu::BindingResource::Sampler(&sampler),
                },
            ],
        });
        let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("animator texture test shader"),
            source: wgpu::ShaderSource::Wgsl(SHADER.into()),
        });
        let layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("animator texture test pipeline layout"),
            bind_group_layouts: &[Some(&bind_group_layout)],
            immediate_size: 0,
        });
        // Straight-alpha blending, as the contract states: the shader returns
        // the sampled colour unchanged and the fixed-function state applies
        // SrcAlpha / OneMinusSrcAlpha in encoded space.
        let blend = wgpu::BlendState {
            color: wgpu::BlendComponent {
                src_factor: wgpu::BlendFactor::SrcAlpha,
                dst_factor: wgpu::BlendFactor::OneMinusSrcAlpha,
                operation: wgpu::BlendOperation::Add,
            },
            alpha: wgpu::BlendComponent::OVER,
        };
        let pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("animator texture test pipeline"),
            layout: Some(&layout),
            vertex: wgpu::VertexState {
                module: &shader,
                entry_point: Some("vs_main"),
                compilation_options: wgpu::PipelineCompilationOptions::default(),
                buffers: &[],
            },
            primitive: wgpu::PrimitiveState::default(),
            depth_stencil: None,
            multisample: wgpu::MultisampleState::default(),
            fragment: Some(wgpu::FragmentState {
                module: &shader,
                entry_point: Some("fs_main"),
                compilation_options: wgpu::PipelineCompilationOptions::default(),
                targets: &[Some(wgpu::ColorTargetState {
                    format: TextureFormat::Rgba8Unorm,
                    blend: Some(blend),
                    write_mask: wgpu::ColorWrites::ALL,
                })],
            }),
            multiview_mask: None,
            cache: None,
        });

        let texture = target(&device);
        let view = texture.create_view(&wgpu::TextureViewDescriptor::default());
        // Two triangles split along the BL-TR diagonal so the top and bottom
        // rows are fully covered from x = 0 to x = 7.
        let quad_indices = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("animator texture test indices"),
            size: 24,
            usage: wgpu::BufferUsages::INDEX | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let quad_index_bytes: Vec<u8> = [0_u32, 1, 2, 0, 2, 3]
            .iter()
            .flat_map(|index| index.to_le_bytes())
            .collect();
        queue.write_buffer(&quad_indices, 0, &quad_index_bytes);
        let mut encoder = device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
            label: Some("animator texture test pass"),
        });
        {
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("animator texture test pass"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &view,
                    resolve_target: None,
                    depth_slice: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color::BLACK),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
                multiview_mask: None,
            });
            pass.set_pipeline(&pipeline);
            pass.set_bind_group(0, &bind_group, &[]);
            pass.set_index_buffer(quad_indices.slice(..), wgpu::IndexFormat::Uint32);
            pass.draw_indexed(0..6, 0, 0..1);
        }
        queue.submit([encoder.finish()]);
        let pixels = read_target(&device, &queue, &texture);
        let pixel = |x: usize, y: usize| pixels[y * TARGET_SIZE as usize + x];

        // Readback row 0 is the top of the target, which the shader maps to
        // texture v = 1 (bottom row: green/white); row 7 maps to v = 0.
        assert_eq!(
            pixel(0, 0),
            [0, 255, 0, 255],
            "left edge stays opaque green"
        );
        assert_eq!(pixel(0, 7), [255, 0, 0, 255], "left edge stays opaque red");
        // The half-transparent white texel blends over black in encoded space.
        let blended = pixel(7, 0);
        assert!(
            (blended[0] as i32 - 127).abs() <= 3
                && (blended[1] as i32 - 127).abs() <= 3
                && (blended[2] as i32 - 127).abs() <= 3,
            "expected a half-alpha white over black near 127, got {blended:?}"
        );
        // Zero alpha leaves the clear colour: clamp-to-edge, not repeat, so no
        // opaque red from the opposite column bleeds into the right edge.
        assert_eq!(
            pixel(7, 7),
            [0, 0, 0, 255],
            "zero alpha leaves the target clear"
        );
        // Columns never mix at either edge, proving clamped, non-wrapping u.
        assert_eq!(pixel(0, 0)[0], 0, "no red wraps into the green left edge");
        assert_eq!(pixel(0, 7)[1], 0, "no green wraps into the red left edge");
    }
}
