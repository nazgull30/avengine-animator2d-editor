//! Sprite rendering tests: the reference shader's region clamp and layout on
//! the CPU, and a real host pass with Metal readback behind the `wgpu` feature.
//!
//! The crate never creates a device or pipeline. These tests build one because
//! a pixel test needs a host; every GPU test prints a skip reason and returns
//! when no adapter is available.

use avengine_animator_render::{
    Camera, DrawItem, DrawList, Frame, Geometry, Presentation, SPRITE_INSTANCE_ATTRIBUTES,
    SPRITE_UNIFORM_BYTES, SPRITE_WGSL, SpriteUniformError, SpriteUniforms, TextureBinding,
    Viewport,
};
use avengine_animator_runtime::{SampleRequest, sample};
use avengine_animator_schema::{AnimDocument, AttachmentKind, BlendMode, SlotColor, Vec2};

const OWL: &str = include_str!("../../../../examples/owl/animator.ron");
const ORBIT: &str = include_str!("../../../../examples/orbit/animator.ron");

#[cfg(feature = "wgpu")]
mod common;

fn close(left: f32, right: f32) {
    assert!(
        (left - right).abs() < 1.0e-5,
        "expected {right}, got {left}"
    );
}

#[test]
fn sprite_uniform_maps_a_region_and_clamps_to_texel_centres() {
    assert_eq!(SPRITE_UNIFORM_BYTES, 32);
    assert_eq!(
        SPRITE_INSTANCE_ATTRIBUTES,
        [(1, 0, 2), (2, 8, 2), (3, 16, 4), (4, 32, 4)]
    );
    assert!(SPRITE_WGSL.contains("fn region_uv"));
    assert!(SPRITE_WGSL.contains("texel_size * 0.5"));

    let uniform = SpriteUniforms::new([64.0, 32.0], Some([2, 1, 4, 2]), [8, 8]).expect("uniform");
    assert_eq!(uniform.target_px, [64.0, 32.0]);
    assert_eq!(uniform.region_min, [0.25, 0.125]);
    assert_eq!(uniform.region_max, [0.75, 0.375]);
    assert_eq!(uniform.texel_size, [0.125, 0.125]);
    assert_eq!(uniform.to_le_bytes().len(), SPRITE_UNIFORM_BYTES);
    assert!(uniform.is_finite());

    // Region-relative UVs map into the region; both ends stop on the region's
    // outer texel centres so a bilinear tap cannot leave the region, and the
    // interior is untouched.
    let (low, high) = uniform.clamp_bounds();
    assert_eq!(low, [0.3125, 0.1875]);
    assert_eq!(high, [0.6875, 0.3125]);
    assert_eq!(uniform.atlas_uv([0.0, 0.0]), low);
    assert_eq!(uniform.atlas_uv([1.0, 1.0]), high);
    for (uv, expected) in [
        ([0.25, 0.0], [0.375, 0.1875]),
        ([0.5, 0.5], [0.5, 0.25]),
        ([0.75, 1.0], [0.625, 0.3125]),
    ] {
        let atlas = uniform.atlas_uv(uv);
        close(atlas[0], expected[0]);
        close(atlas[1], expected[1]);
    }

    // A one-texel region collapses to that texel's centre, the only value the
    // region could sample anyway.
    let one_texel = SpriteUniforms::new([8.0, 8.0], Some([3, 3, 1, 1]), [4, 4]).expect("uniform");
    let (low, high) = one_texel.clamp_bounds();
    assert_eq!(low, [0.875, 0.875]);
    assert_eq!(high, low);
    assert_eq!(one_texel.atlas_uv([0.0, 0.0]), low);
    assert_eq!(one_texel.atlas_uv([1.0, 1.0]), low);

    // A whole-image region keeps the full `0..=1` range.
    let whole = SpriteUniforms::new([8.0, 8.0], None, [4, 4]).expect("uniform");
    assert_eq!(whole.region_min, [0.0, 0.0]);
    assert_eq!(whole.region_max, [1.0, 1.0]);
    assert_eq!(whole.atlas_uv([0.5, 0.5]), [0.5, 0.5]);
}

#[test]
fn sprite_uniform_rejects_inputs_that_cannot_sample() {
    assert!(matches!(
        SpriteUniforms::new([0.0, 8.0], None, [8, 8]),
        Err(SpriteUniformError::Target { .. })
    ));
    assert!(matches!(
        SpriteUniforms::new([f32::NAN, 8.0], None, [8, 8]),
        Err(SpriteUniformError::Target { .. })
    ));
    assert!(matches!(
        SpriteUniforms::new([8.0, 8.0], None, [0, 8]),
        Err(SpriteUniformError::EmptyTexture { .. })
    ));
    assert!(matches!(
        SpriteUniforms::new([8.0, 8.0], Some([0, 0, 0, 2]), [8, 8]),
        Err(SpriteUniformError::EmptyRegion { .. })
    ));
    assert!(matches!(
        SpriteUniforms::new([8.0, 8.0], Some([7, 0, 2, 1]), [8, 8]),
        Err(SpriteUniformError::RegionOutsideTexture { .. })
    ));
}

/// Check one document through a camera: item order, pivots, quad UV
/// orientation and mesh UV orientation, for every mirror combination.
///
/// Only rect and image attachments are checked here: they are the geometry the
/// draw list derives, so a quad's UV rect and a mesh corner's UV can be
/// recovered from the attachment. Authored mesh attachments carry their own
/// UVs and are covered by the reference parity test.
fn check_camera_frame(
    document: &AnimDocument,
    request: &SampleRequest,
    viewport: Viewport,
    origin: Vec2,
    zoom: f64,
    quads: &mut usize,
    meshes: &mut usize,
) {
    let sampled = sample(document, request).expect("sample");
    assert!(!sampled.drawables.is_empty(), "the fixture draws");
    let base = Camera::new(viewport, origin, [0.5, 0.5], zoom).expect("camera");
    for (mirror_x, mirror_y) in [(false, false), (true, false), (false, true), (true, true)] {
        let camera = base.with_mirroring(mirror_x, mirror_y);
        let frame = Frame::from_document_with_camera(document, request, camera).expect("frame");
        assert_eq!(frame.list.items.len(), sampled.drawables.len());
        let covered: usize = frame
            .list
            .batches()
            .iter()
            .map(|batch| batch.range.len())
            .sum();
        assert_eq!(covered, frame.list.items.len(), "batches cover every item");
        let expected_uv = Presentation::identity()
            .with_mirroring(mirror_x, mirror_y)
            .quad_uv_rect();
        for (item, drawable) in frame.list.items.iter().zip(&sampled.drawables) {
            assert_eq!(item.slot, drawable.slot);
            assert_eq!(item.layer, drawable.layer);
            assert_eq!(item.draw_order, drawable.draw_order);
            let size = match &drawable.kind {
                AttachmentKind::Rect { size } | AttachmentKind::Image { size, .. } => *size,
                _ => continue,
            };
            let world = drawable.attachment_world;
            let origin_px = camera
                .project(world.transform_point(Vec2::ZERO))
                .expect("project");
            match &item.geometry {
                Geometry::Quad {
                    center_px,
                    size_px,
                    uv_rect,
                } => {
                    *quads += 1;
                    assert!(
                        (origin_px[0] as f32 - center_px[0]).abs() < 1e-3
                            && (origin_px[1] as f32 - center_px[1]).abs() < 1e-3,
                        "quad centre is the camera projection of the pivot"
                    );
                    assert!(size_px[0] > 0.0 && size_px[1] > 0.0);
                    assert_eq!(*uv_rect, expected_uv, "quad UV rect mirrors with its axis");
                }
                Geometry::Mesh {
                    positions_px,
                    uvs,
                    indices,
                } => {
                    *meshes += 1;
                    assert_eq!(positions_px.len(), 4);
                    assert_eq!(uvs.len(), 4);
                    assert_eq!(indices.len(), 6);
                    let inverse = world.try_inverse().expect("invertible");
                    for (position, uv) in positions_px.iter().zip(uvs) {
                        let document_point = camera
                            .unproject([f64::from(position[0]), f64::from(position[1])])
                            .expect("unproject");
                        let local = inverse.transform_point(document_point);
                        // Region-relative UVs run Y down, so the world corner
                        // for `(u, v)` is `((u - 0.5) * width, (0.5 - v) * height)`.
                        let expected = Vec2::new(
                            (f64::from(uv[0]) - 0.5) * size.x,
                            (0.5 - f64::from(uv[1])) * size.y,
                        );
                        assert!(
                            (local.x - expected.x).abs() < 1e-2
                                && (local.y - expected.y).abs() < 1e-2,
                            "mesh corner UV {uv:?} names local {expected:?} but the corner is {local:?}"
                        );
                    }
                }
            }
        }
    }
}

#[test]
fn camera_frames_keep_pivots_uv_orientation_and_mirroring() {
    let mut quads = 0;
    let mut meshes = 0;
    check_camera_frame(
        &AnimDocument::from_ron(ORBIT).expect("orbit parses"),
        &SampleRequest::clip("wave", "orbit", 1.0),
        Viewport::new(256.0, 256.0, 1.0).expect("viewport"),
        Vec2::new(0.0, -20.0),
        0.8,
        &mut quads,
        &mut meshes,
    );
    check_camera_frame(
        &AnimDocument::from_ron(OWL).expect("owl parses"),
        &SampleRequest::clip("blink", "owl", 0.0),
        Viewport::new(320.0, 240.0, 2.0).expect("viewport"),
        Vec2::new(10.0, -4.0),
        0.5,
        &mut quads,
        &mut meshes,
    );
    assert!(
        quads > 0,
        "axis-aligned rects stay quads through a mirrored camera"
    );
    assert!(
        meshes > 0,
        "rotated rects stay meshes through a mirrored camera"
    );
}

fn textured_item(
    asset: &str,
    region: Option<[u16; 4]>,
    center: [f32; 2],
    size: [f32; 2],
    tint: SlotColor,
) -> DrawItem {
    DrawItem {
        slot: "slot".into(),
        attachment: "attachment".into(),
        layer: "layer".into(),
        draw_order: 0,
        blend: BlendMode::Normal,
        tint,
        texture: Some(TextureBinding {
            asset: asset.into(),
            region,
        }),
        clip: None,
        geometry: Geometry::Quad {
            center_px: center,
            size_px: size,
            uv_rect: [0.0, 0.0, 1.0, 1.0],
        },
    }
}

#[test]
fn adjacent_batches_split_on_region_and_never_reorder() {
    let white = SlotColor::WHITE;
    let list = DrawList {
        items: vec![
            textured_item("sheet", Some([0, 0, 2, 2]), [1.0, 1.0], [1.0, 1.0], white),
            textured_item("sheet", Some([0, 0, 2, 2]), [2.0, 1.0], [1.0, 1.0], white),
            textured_item("sheet", Some([2, 0, 2, 2]), [3.0, 1.0], [1.0, 1.0], white),
            textured_item("sheet", Some([2, 0, 2, 2]), [4.0, 1.0], [1.0, 1.0], white),
            textured_item("sheet", None, [5.0, 1.0], [1.0, 1.0], white),
            textured_item("sheet", Some([0, 0, 2, 2]), [6.0, 1.0], [1.0, 1.0], white),
        ],
        clips: Vec::new(),
    };
    let ranges: Vec<_> = list
        .batches()
        .into_iter()
        .map(|batch| batch.range)
        .collect();
    assert_eq!(
        ranges,
        vec![0..2, 2..4, 4..5, 5..6],
        "regions split batches and the order is kept"
    );
    let regions: Vec<_> = list
        .batches()
        .into_iter()
        .map(|batch| batch.key.region)
        .collect();
    assert_eq!(
        regions,
        vec![
            Some([0, 0, 2, 2]),
            Some([2, 0, 2, 2]),
            None,
            Some([0, 0, 2, 2])
        ]
    );

    // The plan keeps the same boundaries and every key carries its region.
    #[cfg(feature = "wgpu")]
    {
        use avengine_animator_render::{BatchKey, FramePlan};
        let plan = FramePlan::from_draw_list(&list).expect("plan");
        let planned: Vec<_> = plan
            .draws
            .iter()
            .map(|draw| (draw.instances.clone(), draw.key.region))
            .collect();
        assert_eq!(
            planned,
            vec![
                (0..2, Some([0, 0, 2, 2])),
                (2..4, Some([2, 0, 2, 2])),
                (4..5, None),
                (5..6, Some([0, 0, 2, 2])),
            ]
        );
        assert_eq!(
            plan.draws[0].key,
            BatchKey {
                texture: Some("sheet".into()),
                region: Some([0, 0, 2, 2]),
                blend: BlendMode::Normal,
                clip: None,
            }
        );
    }
}

#[cfg(feature = "wgpu")]
mod gpu {
    use std::sync::Mutex;

    use avengine_animator_render::{
        BatchKey, Camera, DrawItem, DrawKind, DrawList, Frame, Geometry, GpuAtlas, HostBatches,
        PreparedFrame, Presentation, SpriteUniforms, TargetFormat, TextureBinding,
        TextureColorSpace, TextureImage, Viewport,
    };
    use avengine_animator_runtime::SampleRequest;
    use avengine_animator_schema::{AnimDocument, BlendMode, SlotColor, Vec2};

    use super::common::{host_device, read_target, target};
    use super::{ORBIT, SPRITE_WGSL};

    const TARGET: u32 = 8;

    struct SpritePipeline {
        pipeline: wgpu::RenderPipeline,
        uniform_layout: wgpu::BindGroupLayout,
        texture_layout: wgpu::BindGroupLayout,
    }

    impl SpritePipeline {
        fn new(device: &wgpu::Device) -> Self {
            let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
                label: Some("animator sprite test shader"),
                source: wgpu::ShaderSource::Wgsl(SPRITE_WGSL.into()),
            });
            let uniform_layout =
                device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
                    label: Some("animator sprite test uniform layout"),
                    entries: &[wgpu::BindGroupLayoutEntry {
                        binding: 0,
                        visibility: wgpu::ShaderStages::VERTEX_FRAGMENT,
                        ty: wgpu::BindingType::Buffer {
                            ty: wgpu::BufferBindingType::Uniform,
                            has_dynamic_offset: false,
                            min_binding_size: None,
                        },
                        count: None,
                    }],
                });
            let texture_layout =
                device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
                    label: Some("animator sprite test texture layout"),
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
            let layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
                label: Some("animator sprite test layout"),
                bind_group_layouts: &[Some(&uniform_layout), Some(&texture_layout)],
                immediate_size: 0,
            });
            const CORNERS: [wgpu::VertexAttribute; 1] = wgpu::vertex_attr_array![0 => Float32x2];
            const INSTANCE: [wgpu::VertexAttribute; 4] = wgpu::vertex_attr_array![
                1 => Float32x2, 2 => Float32x2, 3 => Float32x4, 4 => Float32x4
            ];
            let pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                label: Some("animator sprite test pipeline"),
                layout: Some(&layout),
                vertex: wgpu::VertexState {
                    module: &shader,
                    entry_point: Some("vs_sprite"),
                    compilation_options: wgpu::PipelineCompilationOptions::default(),
                    buffers: &[
                        Some(wgpu::VertexBufferLayout {
                            array_stride: 8,
                            step_mode: wgpu::VertexStepMode::Vertex,
                            attributes: &CORNERS,
                        }),
                        Some(wgpu::VertexBufferLayout {
                            array_stride: 48,
                            step_mode: wgpu::VertexStepMode::Instance,
                            attributes: &INSTANCE,
                        }),
                    ],
                },
                primitive: wgpu::PrimitiveState::default(),
                depth_stencil: None,
                multisample: wgpu::MultisampleState::default(),
                fragment: Some(wgpu::FragmentState {
                    module: &shader,
                    entry_point: Some("fs_sprite"),
                    compilation_options: wgpu::PipelineCompilationOptions::default(),
                    targets: &[Some(wgpu::ColorTargetState {
                        format: wgpu::TextureFormat::Rgba8Unorm,
                        blend: avengine_animator_render::blend_state(BlendMode::Normal),
                        write_mask: wgpu::ColorWrites::ALL,
                    })],
                }),
                multiview_mask: None,
                cache: None,
            });
            Self {
                pipeline,
                uniform_layout,
                texture_layout,
            }
        }

        fn uniform(&self, device: &wgpu::Device, uniforms: SpriteUniforms) -> wgpu::BindGroup {
            let bytes = uniforms.to_le_bytes();
            let buffer = device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("animator sprite test uniform"),
                size: bytes.len() as u64,
                usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
                mapped_at_creation: true,
            });
            buffer
                .slice(..)
                .get_mapped_range_mut()
                .expect("mapped uniform")
                .copy_from_slice(&bytes);
            buffer.unmap();
            device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("animator sprite test uniform group"),
                layout: &self.uniform_layout,
                entries: &[wgpu::BindGroupEntry {
                    binding: 0,
                    resource: buffer.as_entire_binding(),
                }],
            })
        }

        fn texture(
            &self,
            device: &wgpu::Device,
            view: &wgpu::TextureView,
            sampler: &wgpu::Sampler,
        ) -> wgpu::BindGroup {
            device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("animator sprite test texture group"),
                layout: &self.texture_layout,
                entries: &[
                    wgpu::BindGroupEntry {
                        binding: 0,
                        resource: wgpu::BindingResource::TextureView(view),
                    },
                    wgpu::BindGroupEntry {
                        binding: 1,
                        resource: wgpu::BindingResource::Sampler(sampler),
                    },
                ],
            })
        }
    }

    /// A host stand-in: the adapter asks it for the pipeline and bind groups of
    /// each batch, exactly as a real host would.
    struct SpriteHost<'a> {
        device: &'a wgpu::Device,
        pipeline: &'a SpritePipeline,
        view: &'a wgpu::TextureView,
        sampler: &'a wgpu::Sampler,
        atlas_px: [u32; 2],
        target_px: [f32; 2],
        draws: Mutex<Vec<BatchKey>>,
    }

    impl HostBatches for SpriteHost<'_> {
        fn begin_batch(&self, pass: &mut wgpu::RenderPass<'_>, key: &BatchKey, kind: DrawKind) {
            assert_eq!(kind, DrawKind::InstancedQuads, "sprite host draws quads");
            self.draws.lock().expect("draw log").push(key.clone());
            let uniforms =
                SpriteUniforms::new(self.target_px, key.region, self.atlas_px).expect("uniform");
            let uniform = self.pipeline.uniform(self.device, uniforms);
            let texture = self.pipeline.texture(self.device, self.view, self.sampler);
            pass.set_pipeline(&self.pipeline.pipeline);
            pass.set_bind_group(0, &uniform, &[]);
            pass.set_bind_group(1, &texture, &[]);
        }
    }

    fn contrast_atlas() -> TextureImage {
        let mut bytes = Vec::new();
        for y in 0_u32..8 {
            for x in 0_u32..8 {
                let inside = (2..6).contains(&x) && (2..6).contains(&y);
                let color = if inside {
                    if (x + y) % 2 == 0 {
                        [255, 0, 0, 255]
                    } else {
                        [0, 255, 0, 255]
                    }
                } else {
                    [0, 0, 255, 255]
                };
                bytes.extend_from_slice(&color);
            }
        }
        TextureImage::from_rgba8("contrast", 8, 8, TextureColorSpace::Srgb, bytes).expect("atlas")
    }

    fn column_atlas() -> TextureImage {
        // One strongly contrasting texel per column, so a one-pixel crop and a
        // mirrored crop are both measurable.
        let columns = [
            [255, 0, 0, 255],
            [0, 255, 0, 255],
            [0, 0, 255, 255],
            [255, 255, 255, 255],
        ];
        let mut bytes = Vec::new();
        for _ in 0_u32..4 {
            for column in columns {
                bytes.extend_from_slice(&column);
            }
        }
        TextureImage::from_rgba8("columns", 4, 4, TextureColorSpace::Srgb, bytes).expect("atlas")
    }

    fn white_image() -> TextureImage {
        TextureImage::from_rgba8(
            "white",
            1,
            1,
            TextureColorSpace::Srgb,
            vec![255, 255, 255, 255],
        )
        .expect("white")
    }

    fn quad(
        asset: &str,
        region: Option<[u16; 4]>,
        center: [f32; 2],
        size: [f32; 2],
        uv_rect: [f32; 4],
        tint: SlotColor,
    ) -> DrawItem {
        DrawItem {
            slot: "slot".into(),
            attachment: "attachment".into(),
            layer: "layer".into(),
            draw_order: 0,
            blend: BlendMode::Normal,
            tint,
            texture: Some(TextureBinding {
                asset: asset.into(),
                region,
            }),
            clip: None,
            geometry: Geometry::Quad {
                center_px: center,
                size_px: size,
                uv_rect,
            },
        }
    }

    struct Host {
        device: wgpu::Device,
        queue: wgpu::Queue,
        atlas: GpuAtlas,
        pipeline: SpritePipeline,
        sampler: wgpu::Sampler,
        texture: wgpu::Texture,
        draws: Vec<BatchKey>,
    }

    fn host() -> Option<Host> {
        let (device, queue) = host_device()?;
        let pipeline = SpritePipeline::new(&device);
        let sampler = GpuAtlas::sampler(&device);
        let texture = target(&device, TARGET);
        Some(Host {
            device,
            queue,
            atlas: GpuAtlas::new(),
            pipeline,
            sampler,
            texture,
            draws: Vec::new(),
        })
    }

    impl Host {
        fn render(&mut self, list: &DrawList, image: &TextureImage) -> Vec<[u8; 4]> {
            let (entry, _) = self.atlas.ensure(&self.device, &self.queue, image);
            let format = TargetFormat::new(wgpu::TextureFormat::Rgba8Unorm).expect("format");
            let prepared =
                PreparedFrame::prepare(&self.device, &self.queue, format, list).expect("prepare");
            let view = self
                .texture
                .create_view(&wgpu::TextureViewDescriptor::default());
            let host = SpriteHost {
                device: &self.device,
                pipeline: &self.pipeline,
                view: entry.view(),
                sampler: &self.sampler,
                atlas_px: entry.size(),
                target_px: [TARGET as f32, TARGET as f32],
                draws: Mutex::new(Vec::new()),
            };
            let mut encoder = self
                .device
                .create_command_encoder(&wgpu::CommandEncoderDescriptor {
                    label: Some("animator sprite test pass"),
                });
            {
                let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                    label: Some("animator sprite test pass"),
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
                prepared.draw(&mut pass, &host);
            }
            self.queue.submit([encoder.finish()]);
            self.draws = host.draws.into_inner().expect("draw log");
            read_target(&self.device, &self.queue, &self.texture, TARGET)
        }

        /// Record a clear and a prepared frame into an encoder without
        /// submitting it, so a caller can prove nothing reached the target.
        fn record_without_submit(
            &mut self,
            view: &wgpu::TextureView,
            list: &DrawList,
            image: &TextureImage,
        ) -> wgpu::CommandEncoder {
            let (entry, _) = self.atlas.ensure(&self.device, &self.queue, image);
            let format = TargetFormat::new(wgpu::TextureFormat::Rgba8Unorm).expect("format");
            let prepared =
                PreparedFrame::prepare(&self.device, &self.queue, format, list).expect("prepare");
            let host = SpriteHost {
                device: &self.device,
                pipeline: &self.pipeline,
                view: entry.view(),
                sampler: &self.sampler,
                atlas_px: entry.size(),
                target_px: [TARGET as f32, TARGET as f32],
                draws: Mutex::new(Vec::new()),
            };
            let mut encoder = self
                .device
                .create_command_encoder(&wgpu::CommandEncoderDescriptor {
                    label: Some("animator sprite discarded"),
                });
            {
                let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                    label: Some("animator sprite discarded"),
                    color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                        view,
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
                prepared.draw(&mut pass, &host);
            }
            encoder
        }
    }

    #[test]
    fn sprite_shader_keeps_bilinear_taps_inside_the_regions_texels() {
        let Some(mut host) = host() else {
            println!("skipped: no wgpu adapter is available on this host");
            return;
        };
        let atlas = contrast_atlas();
        // The region is the 4x4 checker block in the middle of an 8x8 blue
        // atlas, drawn at 2x. Without the clamp, the outer half-texel of the
        // strip would blend the neighbouring blue texels into the sprite.
        let list = DrawList {
            items: vec![quad(
                "contrast",
                Some([2, 2, 4, 4]),
                [4.0, 4.0],
                [8.0, 8.0],
                [0.0, 0.0, 1.0, 1.0],
                SlotColor::WHITE,
            )],
            clips: Vec::new(),
        };
        let pixels = host.render(&list, &atlas);
        assert_eq!(host.draws.len(), 1);
        let mut red = 0;
        let mut green = 0;
        for pixel in &pixels {
            assert_eq!(
                pixel[2], 0,
                "no blue texel may bleed into the region: {pixel:?}"
            );
            assert_eq!(pixel[3], 255, "the region is opaque: {pixel:?}");
            red += usize::from(pixel[0] > pixel[1]);
            green += usize::from(pixel[1] > pixel[0]);
        }
        assert!(red > 0 && green > 0, "the checker pattern is visible");
        assert_eq!(
            red + green,
            pixels.len(),
            "every pixel is inside the checker"
        );

        // At 1:1 scale the interior UVs are untouched: the centre pixels of the
        // 4x4 quad sample the region texel centres exactly.
        let list = DrawList {
            items: vec![quad(
                "contrast",
                Some([2, 2, 4, 4]),
                [4.0, 4.0],
                [4.0, 4.0],
                [0.0, 0.0, 1.0, 1.0],
                SlotColor::WHITE,
            )],
            clips: Vec::new(),
        };
        let pixels = host.render(&list, &atlas);
        let pixel = |x: usize, y: usize| pixels[y * TARGET as usize + x];
        assert_eq!(pixel(2, 2), [255, 0, 0, 255], "texel (2, 2) is red");
        assert_eq!(pixel(3, 2), [0, 255, 0, 255], "texel (3, 2) is green");
        assert_eq!(pixel(2, 3), [0, 255, 0, 255], "texel (2, 3) is green");
        assert_eq!(pixel(3, 3), [255, 0, 0, 255], "texel (3, 3) is red");
    }

    #[test]
    fn sprite_shader_separates_one_pixel_crops_and_mirrors_uvs() {
        let Some(mut host) = host() else {
            println!("skipped: no wgpu adapter is available on this host");
            return;
        };
        let atlas = column_atlas();
        // Two one-pixel crops side by side, each scaled to half the target. A
        // bilinear tap outside either crop would blend the other crop's colour.
        let list = DrawList {
            items: vec![
                quad(
                    "columns",
                    Some([0, 0, 1, 4]),
                    [2.0, 4.0],
                    [4.0, 8.0],
                    [0.0, 0.0, 1.0, 1.0],
                    SlotColor::WHITE,
                ),
                quad(
                    "columns",
                    Some([1, 0, 1, 4]),
                    [6.0, 4.0],
                    [4.0, 8.0],
                    [0.0, 0.0, 1.0, 1.0],
                    SlotColor::WHITE,
                ),
            ],
            clips: Vec::new(),
        };
        let pixels = host.render(&list, &atlas);
        assert_eq!(host.draws.len(), 2, "different regions never merge");
        for y in 0..TARGET as usize {
            for x in 0..4 {
                assert_eq!(
                    pixels[y * TARGET as usize + x],
                    [255, 0, 0, 255],
                    "left crop stays red"
                );
            }
            for x in 4..TARGET as usize {
                assert_eq!(
                    pixels[y * TARGET as usize + x],
                    [0, 255, 0, 255],
                    "right crop stays green"
                );
            }
        }

        // A mirrored two-texel crop swaps its columns: the atlas region is
        // columns 0 and 1, so the mirrored left half shows column 1.
        let list = DrawList {
            items: vec![quad(
                "columns",
                Some([0, 0, 2, 4]),
                [4.0, 4.0],
                [8.0, 8.0],
                [1.0, 0.0, 0.0, 1.0],
                SlotColor::WHITE,
            )],
            clips: Vec::new(),
        };
        let pixels = host.render(&list, &atlas);
        let pixel = |x: usize, y: usize| pixels[y * TARGET as usize + x];
        assert_eq!(
            pixel(1, 4),
            [0, 255, 0, 255],
            "mirrored left half shows column 1"
        );
        assert_eq!(
            pixel(6, 4),
            [255, 0, 0, 255],
            "mirrored right half shows column 0"
        );
        for pixel in &pixels {
            assert!(
                pixel[2] == 0 && pixel[3] == 255,
                "neither column 2 (blue) nor column 3 (white) may bleed: {pixel:?}"
            );
        }
    }

    #[test]
    fn sprite_shader_applies_tint_opacity_and_instance_order() {
        let Some(mut host) = host() else {
            println!("skipped: no wgpu adapter is available on this host");
            return;
        };
        let atlas = white_image();
        // One adjacent batch: the three instances keep their order, so the blue
        // square draws last and the half-transparent green covers the left half
        // of the opaque red.
        let list = DrawList {
            items: vec![
                quad(
                    "white",
                    None,
                    [4.0, 4.0],
                    [8.0, 8.0],
                    [0.0, 0.0, 1.0, 1.0],
                    SlotColor::new(1.0, 0.0, 0.0, 1.0),
                ),
                quad(
                    "white",
                    None,
                    [2.0, 4.0],
                    [4.0, 8.0],
                    [0.0, 0.0, 1.0, 1.0],
                    SlotColor::new(0.0, 1.0, 0.0, 0.5),
                ),
                quad(
                    "white",
                    None,
                    [4.0, 4.0],
                    [2.0, 2.0],
                    [0.0, 0.0, 1.0, 1.0],
                    SlotColor::new(0.0, 0.0, 1.0, 1.0),
                ),
            ],
            clips: Vec::new(),
        };
        let pixels = host.render(&list, &atlas);
        assert_eq!(host.draws.len(), 1, "one compatible adjacent batch");
        let pixel = |x: usize, y: usize| pixels[y * TARGET as usize + x];
        let left = pixel(1, 4);
        assert!(
            (i32::from(left[0]) - 127).abs() <= 2
                && (i32::from(left[1]) - 128).abs() <= 2
                && left[2] == 0,
            "half-alpha green over red in encoded space, got {left:?}"
        );
        assert_eq!(left[3], 255, "the backdrop keeps the target opaque");
        assert_eq!(
            pixel(7, 4),
            [255, 0, 0, 255],
            "the red backdrop outside the green stays"
        );
        assert_eq!(pixel(4, 4), [0, 0, 255, 255], "the blue square draws last");
    }

    #[test]
    fn orbit_frame_renders_through_the_host_pass_and_keeps_host_ownership() {
        let Some(mut host) = host() else {
            println!("skipped: no wgpu adapter is available on this host");
            return;
        };
        let document = AnimDocument::from_ron(ORBIT).expect("orbit parses");
        let request = SampleRequest::clip("wave", "orbit", 1.0);
        let viewport = Viewport::new(TARGET as f64, TARGET as f64, 1.0).expect("viewport");
        // Frame the shot from the identity conversion, which maps `(x, y)` to
        // `(x, -y)`, then build the same frame through the camera.
        let flat = Frame::from_document(&document, &request, Presentation::identity())
            .expect("orbit frame");
        let (mut min, mut max) = ([f32::MAX; 2], [f32::MIN; 2]);
        for item in &flat.list.items {
            let (low, high) = item.geometry.bounds_px().expect("bounds");
            min = [min[0].min(low[0]), min[1].min(low[1])];
            max = [max[0].max(high[0]), max[1].max(high[1])];
        }
        let camera = Camera::framed(
            Vec2::new(f64::from(min[0]), -f64::from(max[1])),
            Vec2::new(f64::from(max[0]), -f64::from(min[1])),
            viewport,
        )
        .expect("camera");
        let frame =
            Frame::from_document_with_camera(&document, &request, camera).expect("orbit frame");
        // The sprite host draws quads, so the axis-aligned Orbit slots are the
        // ones this pass covers; the rotated limb rects stay meshes and are
        // verified against the camera by the CPU test.
        let list = DrawList {
            items: frame
                .list
                .items
                .iter()
                .filter(|item| item.geometry.is_quad())
                .cloned()
                .collect(),
            clips: frame.list.clips.clone(),
        };
        assert!(list.items.len() >= 3, "Orbit has axis-aligned rect slots");
        let white = white_image();

        // Fill the target with a sentinel, record a pass into a discarded
        // encoder and read back: the adapter must not submit or clear.
        let view = host
            .texture
            .create_view(&wgpu::TextureViewDescriptor::default());
        let mut encoder = host
            .device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor {
                label: Some("animator sprite sentinel"),
            });
        {
            let _pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("animator sprite sentinel"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &view,
                    resolve_target: None,
                    depth_slice: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color {
                            r: 0.2,
                            g: 0.4,
                            b: 0.6,
                            a: 1.0,
                        }),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
                multiview_mask: None,
            });
        }
        host.queue.submit([encoder.finish()]);
        let sentinel = read_target(&host.device, &host.queue, &host.texture, TARGET);

        let discarded = host.record_without_submit(&view, &list, &white);
        drop(discarded);
        let unchanged = read_target(&host.device, &host.queue, &host.texture, TARGET);
        assert_eq!(
            unchanged, sentinel,
            "a discarded encoder must not change the target"
        );

        // Submit the same frame for real, through the host-owned pass.
        let pixels = host.render(&list, &white);
        assert!(
            !host.draws.is_empty(),
            "the adapter planned the Orbit draws"
        );
        let covered = pixels
            .iter()
            .filter(|pixel| pixel[3] > 0 && pixel[..3] != [0, 0, 0])
            .count();
        assert!(
            covered > 0,
            "Orbit draws visible pixels through the host pass"
        );
    }
}
