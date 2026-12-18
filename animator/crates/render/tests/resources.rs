//! Resource lifecycle: edited textures, changed geometry, project reloads,
//! target resize and device recreation.
//!
//! Every GPU test here drives the production APIs — [`RenderResources`] for
//! uploads and eviction, [`PreparedFrame`] for geometry, the published sprite
//! pipeline for drawing — and reads the host target back through Metal. The
//! crate still creates no device: the test host does, exactly as a real host
//! would, and owns the pass, the clear and the submission.

mod common;

#[cfg(feature = "wgpu")]
mod gpu {
    use std::sync::Mutex;

    use avengine_animator_render::{
        BatchTexture, DrawItem, DrawList, Geometry, PreparedFrame, RenderResources, TargetFormat,
        TextureBinding, TextureColorSpace, TextureImage,
    };
    use avengine_animator_schema::{AssetId, BlendMode, SlotColor};
    use wgpu::{Device, Queue};

    use crate::common::sprite_host::{SpriteHost, SpritePipeline};
    use crate::common::{host_device, host_device_info, read_target};

    /// Clear colour every capture starts from: an opaque black target.
    const CLEAR: wgpu::Color = wgpu::Color::BLACK;

    fn solid(asset: &str, width: u32, height: u32, rgba: [u8; 4]) -> TextureImage {
        let bytes = (0..width * height).flat_map(|_| rgba).collect::<Vec<u8>>();
        TextureImage::from_rgba8(asset, width, height, TextureColorSpace::Srgb, bytes)
            .expect("solid image")
    }

    fn quad(asset: &str, center: [f32; 2], size: [f32; 2], tint: SlotColor) -> DrawItem {
        DrawItem {
            slot: "slot".into(),
            attachment: "attachment".into(),
            layer: "layer".into(),
            draw_order: 0,
            blend: BlendMode::Normal,
            tint,
            dark_tint: None,
            texture: Some(TextureBinding {
                asset: asset.into(),
                region: None,
            }),
            clip: None,
            geometry: Geometry::Quad {
                center_px: center,
                size_px: size,
                uv_rect: [0.0, 0.0, 1.0, 1.0],
            },
        }
    }

    fn list(items: Vec<DrawItem>) -> DrawList {
        DrawList {
            items,
            clips: Vec::new(),
        }
    }

    /// A host with its own device, pipeline and resource cache.
    struct Host {
        device: Device,
        queue: Queue,
        adapter: wgpu::AdapterInfo,
        pipeline: SpritePipeline,
        resources: RenderResources,
    }

    fn host(generation: u64) -> Option<Host> {
        let (device, queue, adapter) = host_device_info()?;
        let pipeline = SpritePipeline::new(&device);
        Some(Host {
            device,
            queue,
            adapter,
            pipeline,
            resources: RenderResources::new(generation),
        })
    }

    impl Host {
        /// Render one prepared frame per list into one host-owned pass and read
        /// the square target back top-down.
        fn capture(&mut self, size: u32, frames: &[&DrawList], asset: &AssetId) -> Vec<[u8; 4]> {
            let entry = self
                .resources
                .require(asset)
                .expect("asset is resident before capture");
            let format = TargetFormat::new(wgpu::TextureFormat::Rgba8Unorm).expect("format");
            let prepared = frames
                .iter()
                .map(|list| {
                    PreparedFrame::prepare(&self.device, &self.queue, format, list)
                        .expect("prepare")
                })
                .collect::<Vec<_>>();
            let texture = self.device.create_texture(&wgpu::TextureDescriptor {
                label: Some("animator resources test target"),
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
            });
            let view = texture.create_view(&wgpu::TextureViewDescriptor::default());
            let sampler = avengine_animator_render::GpuAtlas::sampler(&self.device);
            let host = SpriteHost {
                device: &self.device,
                pipeline: &self.pipeline,
                view: entry.view(),
                sampler: &sampler,
                atlas_px: entry.size(),
                target_px: [size as f32, size as f32],
                draws: Mutex::new(Vec::new()),
            };
            let mut encoder = self
                .device
                .create_command_encoder(&wgpu::CommandEncoderDescriptor {
                    label: Some("animator resources test pass"),
                });
            {
                let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                    label: Some("animator resources test pass"),
                    color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                        view: &view,
                        resolve_target: None,
                        depth_slice: None,
                        ops: wgpu::Operations {
                            load: wgpu::LoadOp::Clear(CLEAR),
                            store: wgpu::StoreOp::Store,
                        },
                    })],
                    depth_stencil_attachment: None,
                    timestamp_writes: None,
                    occlusion_query_set: None,
                    multiview_mask: None,
                });
                for frame in &prepared {
                    frame.draw(&mut pass, &host);
                }
            }
            self.queue.submit([encoder.finish()]);
            read_target(&self.device, &self.queue, &texture, size)
        }

        fn pixel(pixels: &[[u8; 4]], size: u32, x: u32, y: u32) -> [u8; 4] {
            pixels[(y * size + x) as usize]
        }
    }

    fn require_host(generation: u64) -> Option<Host> {
        let host = host(generation);
        if host.is_none() {
            println!("skipped: no wgpu adapter is available on this host");
        }
        host
    }

    #[test]
    fn same_id_replacement_swaps_the_uploaded_bytes() {
        let Some(mut host) = require_host(1) else {
            return;
        };
        let asset: AssetId = "screen".into();
        let blue = solid("screen", 2, 2, [0, 0, 255, 255]);
        assert_eq!(host.resources.load(&host.device, &host.queue, [&blue]), 0);
        assert_eq!(host.resources.len(), 1);
        let frame = list(vec![quad(
            "screen",
            [4.0, 4.0],
            [8.0, 8.0],
            SlotColor::new(1.0, 1.0, 1.0, 1.0),
        )]);
        let before = host.capture(8, &[&frame], &asset);
        assert_eq!(Host::pixel(&before, 8, 4, 4), [0, 0, 255, 255]);

        // Same id, new bytes: the old texture must be gone, not merely shadowed.
        let red = solid("screen", 1, 1, [255, 0, 0, 255]);
        let entry = host.resources.replace(&host.device, &host.queue, &red);
        assert_eq!(entry.size(), [1, 1]);
        assert_eq!(host.resources.len(), 1);
        assert_eq!(
            host.resources.stats(),
            avengine_animator_render::ResourceStats {
                live: 1,
                uploads: 1,
                replacements: 1,
                evictions: 0,
            }
        );
        let after = host.capture(8, &[&frame], &asset);
        assert_eq!(Host::pixel(&after, 8, 4, 4), [255, 0, 0, 255]);
        assert_eq!(Host::pixel(&after, 8, 0, 0), [255, 0, 0, 255]);
    }

    #[test]
    fn one_asset_is_shared_by_two_instances_and_keeps_their_geometry_apart() {
        let Some(mut host) = require_host(1) else {
            return;
        };
        let asset: AssetId = "white".into();
        let image = solid("white", 1, 1, [255, 255, 255, 255]);
        // The same image appears twice in a project load and still uploads once.
        assert_eq!(
            host.resources
                .load(&host.device, &host.queue, [&image, &image]),
            0
        );
        assert_eq!(host.resources.stats().uploads, 1);
        assert_eq!(host.resources.len(), 1);

        let left = list(vec![quad(
            "white",
            [1.5, 4.0],
            [3.0, 8.0],
            SlotColor::new(1.0, 0.0, 0.0, 1.0),
        )]);
        let right = list(vec![quad(
            "white",
            [6.5, 4.0],
            [3.0, 8.0],
            SlotColor::new(0.0, 1.0, 0.0, 1.0),
        )]);
        let pixels = host.capture(8, &[&left, &right], &asset);
        assert_eq!(Host::pixel(&pixels, 8, 1, 4), [255, 0, 0, 255]);
        assert_eq!(Host::pixel(&pixels, 8, 6, 4), [0, 255, 0, 255]);
        // The gap between the two instances keeps the host's clear: instance
        // colours and geometry never bled into one another.
        assert_eq!(Host::pixel(&pixels, 8, 4, 4), [0, 0, 0, 255]);
        assert_eq!(host.resources.stats().uploads, 1);
    }

    #[test]
    fn changed_geometry_replaces_the_previous_frames_buffers() {
        let Some(mut host) = require_host(1) else {
            return;
        };
        let asset: AssetId = "white".into();
        let image = solid("white", 1, 1, [255, 255, 255, 255]);
        host.resources.load(&host.device, &host.queue, [&image]);

        let wide = list(vec![quad(
            "white",
            [2.0, 4.0],
            [4.0, 8.0],
            SlotColor::new(1.0, 1.0, 1.0, 1.0),
        )]);
        let first = host.capture(8, &[&wide], &asset);
        assert_eq!(Host::pixel(&first, 8, 1, 4), [255, 255, 255, 255]);
        assert_eq!(Host::pixel(&first, 8, 6, 4), [0, 0, 0, 255]);

        // Different centre and size: nothing may survive from the first frame.
        let narrow = list(vec![quad(
            "white",
            [6.0, 2.0],
            [2.0, 2.0],
            SlotColor::new(1.0, 1.0, 1.0, 1.0),
        )]);
        let second = host.capture(8, &[&narrow], &asset);
        assert_eq!(Host::pixel(&second, 8, 6, 2), [255, 255, 255, 255]);
        assert_eq!(Host::pixel(&second, 8, 1, 4), [0, 0, 0, 255]);
        assert_eq!(Host::pixel(&second, 8, 6, 6), [0, 0, 0, 255]);

        // Geometry changes never re-upload the texture.
        assert_eq!(host.resources.stats().uploads, 1);
    }

    #[test]
    fn target_resize_keeps_the_same_texture_cache() {
        let Some(mut host) = require_host(1) else {
            return;
        };
        let asset: AssetId = "corner".into();
        // Four 1x1 corner texels: top-left red, top-right green, rest blue.
        let image = TextureImage::from_rgba8(
            "corner",
            2,
            2,
            TextureColorSpace::Srgb,
            vec![
                255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 0, 0, 255, 255,
            ],
        )
        .expect("corner image");
        host.resources.load(&host.device, &host.queue, [&image]);
        let before = host.resources.stats();

        for size in [8_u32, 16] {
            let frame = list(vec![quad(
                "corner",
                [size as f32 / 2.0, size as f32 / 2.0],
                [size as f32, size as f32],
                SlotColor::new(1.0, 1.0, 1.0, 1.0),
            )]);
            let pixels = host.capture(size, &[&frame], &asset);
            // A full-target quad maps the four corner texels onto the corners.
            assert_eq!(Host::pixel(&pixels, size, 0, 0), [255, 0, 0, 255]);
            assert_eq!(Host::pixel(&pixels, size, size - 1, 0), [0, 255, 0, 255]);
            assert_eq!(Host::pixel(&pixels, size, 0, size - 1), [0, 0, 255, 255]);
        }
        assert_eq!(host.resources.stats(), before);
        assert_eq!(host.resources.stats().uploads, 1);
    }

    #[test]
    fn repeated_project_loads_evict_the_previous_assets() {
        let Some(mut host) = require_host(1) else {
            return;
        };
        let a = solid("a", 1, 1, [255, 0, 0, 255]);
        let b = solid("b", 1, 1, [0, 255, 0, 255]);
        let (a_id, b_id): (AssetId, AssetId) = ("a".into(), "b".into());

        for round in 1..=5 {
            assert_eq!(host.resources.load(&host.device, &host.queue, [&a, &b]), 0);
            assert_eq!(host.resources.len(), 2, "round {round}");
            // The next project only names `a`: `b` must be evicted, not cached.
            assert_eq!(host.resources.load(&host.device, &host.queue, [&a]), 1);
            assert_eq!(host.resources.len(), 1, "round {round}");
            assert!(host.resources.get(&b_id).is_none());
            assert!(host.resources.get(&a_id).is_some());
        }
        let stats = host.resources.stats();
        assert_eq!(stats.live, 1);
        // The first load uploads both, each reload re-uploads only the evicted
        // `b`, and the shared `a` stays resident across all five rounds.
        assert_eq!(stats.uploads, 6);
        assert_eq!(stats.evictions, 5);

        // Closing the project releases the rest.
        assert_eq!(host.resources.clear(), 1);
        assert!(host.resources.is_empty());
        assert_eq!(host.resources.stats().evictions, 6);
    }

    #[test]
    fn device_recreation_drops_every_texture_before_the_next_upload() {
        let Some(mut first) = require_host(1) else {
            return;
        };
        let asset: AssetId = "white".into();
        let white = solid("white", 1, 1, [255, 255, 255, 255]);
        first.resources.load(&first.device, &first.queue, [&white]);
        let frame = list(vec![quad(
            "white",
            [4.0, 4.0],
            [8.0, 8.0],
            SlotColor::new(1.0, 1.0, 1.0, 1.0),
        )]);
        let pixels = first.capture(8, &[&frame], &asset);
        assert_eq!(Host::pixel(&pixels, 8, 4, 4), [255, 255, 255, 255]);
        assert_eq!(first.resources.stats().uploads, 1);

        // The host rebuilt its device: every handle from the old one is stale.
        assert!(first.resources.rebind(2));
        assert_eq!(first.resources.device_generation(), 2);
        assert!(first.resources.is_empty());
        assert!(first.resources.get(&asset).is_none());
        assert_eq!(first.resources.stats().evictions, 1);
        // Rebinding the current generation keeps what is resident.
        first.resources.load(&first.device, &first.queue, [&white]);
        assert!(!first.resources.rebind(2));
        assert_eq!(first.resources.len(), 1);

        // A second device uploads the same id from scratch and renders again.
        let Some((device, queue)) = host_device() else {
            return;
        };
        assert_ne!(
            first.adapter.backend,
            wgpu::Backend::Noop,
            "host adapter is a real backend"
        );
        let mut second = RenderResources::new(3);
        let green = solid("white", 2, 2, [0, 255, 0, 255]);
        second.load(&device, &queue, [&green]);
        assert_eq!(second.len(), 1);
        assert_eq!(second.stats().uploads, 1);
        let entry = second
            .require(&asset)
            .expect("re-uploaded on the new device");
        assert_eq!(entry.size(), [2, 2]);
    }

    /// A document may name artwork the host never uploaded: a missing file, a
    /// failed decode or an image edited away. The batch must resolve to the
    /// placeholder, not to an error, so one absent file cannot fail a frame.
    #[test]
    fn a_batch_naming_unuploaded_artwork_resolves_to_the_placeholder() {
        let Some(mut host) = require_host(1) else {
            return;
        };
        let resident: AssetId = "resident".into();
        let absent: AssetId = "absent".into();
        let white = solid("resident", 1, 1, [255, 255, 255, 255]);
        host.resources.load(&host.device, &host.queue, [&white]);
        assert!(matches!(
            host.resources.batch_texture(&resident),
            BatchTexture::Resident(_)
        ));
        match host.resources.batch_texture(&absent) {
            BatchTexture::Missing(asset) => assert_eq!(asset, &absent),
            BatchTexture::Resident(_) => panic!("an unuploaded asset resolved to a texture"),
        }
        // The receipt stays a draw, not an error: the item keeps its geometry.
        let frame = list(vec![quad(
            "absent",
            [4.0, 4.0],
            [4.0, 4.0],
            SlotColor::new(1.0, 1.0, 1.0, 1.0),
        )]);
        let format = TargetFormat::new(wgpu::TextureFormat::Rgba8Unorm).expect("format");
        PreparedFrame::prepare(&host.device, &host.queue, format, &frame).expect("prepare");
    }
}
