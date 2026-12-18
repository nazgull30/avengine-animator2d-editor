//! External-consumer checks for the published indexed-mesh pass.
//!
//! This test imports only the crate's public API plus the generic test host in
//! `common`; it deliberately does not name the mesh test host, the culling
//! pipelines or the pre-production shader, so it fails if the production mesh
//! shader, its vertex layout or the adapter's triangle draw stop being reachable
//! from outside the crate.

#![cfg(feature = "wgpu")]

use avengine_animator_render::{
    BatchKey, DrawItem, DrawKind, DrawList, Geometry, GpuAtlas, HostBatches, MESH_UNIFORM_BYTES,
    MESH_VERTEX_ATTRIBUTES, MESH_VERTEX_BYTES, MESH_WGSL, MeshUniforms, MeshVertex, PreparedFrame,
    SpriteUniforms, TargetFormat, TextureBinding, TextureColorSpace, TextureImage, blend_state,
};
use avengine_animator_schema::{AttachmentId, BlendMode, LayerId, SlotColor, SlotId};

mod common;

/// The published shader and vertex layout are plain data, so a consumer can
/// read them without a device and without any test module.
#[test]
fn published_mesh_shader_and_layout_are_reachable() {
    for entry in ["fn vs_mesh", "fn fs_mesh", "fn region_uv", "textureSample"] {
        assert!(
            MESH_WGSL.contains(entry),
            "published mesh shader has `{entry}`"
        );
    }
    assert_eq!(MESH_VERTEX_BYTES, 16, "published mesh vertex stride");
    assert_eq!(MESH_VERTEX_BYTES, MeshVertex::BYTE_SIZE);
    assert_eq!(
        MESH_VERTEX_ATTRIBUTES,
        [(0, 0, 2), (1, 8, 2)],
        "position and UV are the only mesh attributes"
    );
    let vertex = MeshVertex {
        position_px: [1.0, 2.0],
        uv: [0.25, 0.75],
    };
    assert_eq!(vertex.to_le_bytes().len(), MESH_VERTEX_BYTES);
}

/// A host builds its own triangle pipeline from the published shader and
/// layouts, records one indexed draw through the adapter and reads the atlas
/// pixel back with the region clamp, without touching a crate test module.
#[test]
fn published_mesh_pass_draws_through_the_adapter() {
    let Some((device, queue)) = common::host_device() else {
        println!("published mesh pass: no host adapter, skipped");
        return;
    };
    let size = 4_u32;
    let target = common::target(&device, size);
    let view = target.create_view(&wgpu::TextureViewDescriptor::default());

    // Two texel columns: the left one red, the right one blue. The item samples
    // only the left column, so a missing region clamp would mix the blue in.
    let mut bytes = Vec::with_capacity(2 * 2 * 4);
    for _row in 0..2 {
        bytes.extend_from_slice(&[255, 0, 0, 255]);
        bytes.extend_from_slice(&[0, 0, 255, 255]);
    }
    let image = TextureImage::from_rgba8("mesh-atlas", 2, 2, TextureColorSpace::Srgb, bytes)
        .expect("atlas image");
    let mut atlas = GpuAtlas::new();
    let (entry, _) = atlas.ensure(&device, &queue, &image);
    let sampler = GpuAtlas::sampler(&device);

    let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
        label: Some("external mesh consumer shader"),
        source: wgpu::ShaderSource::Wgsl(MESH_WGSL.into()),
    });
    let uniform_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
        label: Some("external mesh uniform layout"),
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
    let texture_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
        label: Some("external mesh texture layout"),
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
        label: Some("external mesh layout"),
        bind_group_layouts: &[Some(&uniform_layout), Some(&texture_layout)],
        immediate_size: 0,
    });
    let attributes = MESH_VERTEX_ATTRIBUTES.map(|(shader_location, offset, components)| {
        assert_eq!(components, 2, "mesh vertex components");
        wgpu::VertexAttribute {
            format: wgpu::VertexFormat::Float32x2,
            offset,
            shader_location,
        }
    });
    let pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
        label: Some("external mesh pipeline"),
        layout: Some(&layout),
        vertex: wgpu::VertexState {
            module: &shader,
            entry_point: Some("vs_mesh"),
            compilation_options: wgpu::PipelineCompilationOptions::default(),
            buffers: &[Some(wgpu::VertexBufferLayout {
                array_stride: MESH_VERTEX_BYTES as u64,
                step_mode: wgpu::VertexStepMode::Vertex,
                attributes: &attributes,
            })],
        },
        primitive: wgpu::PrimitiveState::default(),
        depth_stencil: None,
        multisample: wgpu::MultisampleState::default(),
        fragment: Some(wgpu::FragmentState {
            module: &shader,
            entry_point: Some("fs_mesh"),
            compilation_options: wgpu::PipelineCompilationOptions::default(),
            targets: &[Some(wgpu::ColorTargetState {
                format: wgpu::TextureFormat::Rgba8Unorm,
                blend: blend_state(BlendMode::Normal),
                write_mask: wgpu::ColorWrites::ALL,
            })],
        }),
        multiview_mask: None,
        cache: None,
    });

    let item = DrawItem {
        slot: SlotId::from("slot"),
        attachment: AttachmentId::from("attachment"),
        layer: LayerId::from("layer"),
        draw_order: 0,
        blend: BlendMode::Normal,
        tint: SlotColor::WHITE,
        dark_tint: None,
        texture: Some(TextureBinding {
            asset: "mesh-atlas".into(),
            region: Some([0, 0, 1, 2]),
        }),
        clip: None,
        geometry: Geometry::Mesh {
            positions_px: vec![[0.0, 0.0], [size as f32, 0.0], [0.0, size as f32]],
            uvs: vec![[0.5, 0.5], [0.5, 0.5], [0.5, 0.5]],
            indices: vec![0, 1, 2],
        },
    };
    let list = DrawList {
        items: vec![item],
        clips: Vec::new(),
    };
    let format = TargetFormat::new(wgpu::TextureFormat::Rgba8Unorm).expect("format");
    let prepared = PreparedFrame::prepare(&device, &queue, format, &list).expect("prepared");

    let uniforms =
        SpriteUniforms::new([size as f32, size as f32], Some([0, 0, 1, 2]), entry.size())
            .expect("uniform");
    let host = ExternalMeshHost {
        device: &device,
        pipeline: &pipeline,
        uniform_layout: &uniform_layout,
        texture_layout: &texture_layout,
        view: entry.view(),
        sampler: &sampler,
        target_px: [size as f32, size as f32],
        atlas_px: entry.size(),
    };

    let mut encoder = device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
        label: Some("external mesh capture"),
    });
    {
        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("external mesh pass"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: &view,
                resolve_target: None,
                depth_slice: None,
                ops: wgpu::Operations {
                    load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT),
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
    queue.submit([encoder.finish()]);

    let pixels = common::read_target(&device, &queue, &target, size);
    assert_eq!(
        pixels[size as usize + 1],
        [255, 0, 0, 255],
        "the triangle samples the left atlas column inside the region"
    );
    assert_eq!(
        pixels[3 * size as usize + 3],
        [0, 0, 0, 0],
        "outside the triangle the pass leaves the host clear untouched"
    );
    assert_eq!(
        uniforms.atlas_uv([0.5, 0.5]),
        [0.25, 0.5],
        "the CPU mirror of the region clamp samples the same texel"
    );
}

/// Minimal host: one pipeline, one per-draw region uniform, one atlas group.
struct ExternalMeshHost<'a> {
    device: &'a wgpu::Device,
    pipeline: &'a wgpu::RenderPipeline,
    uniform_layout: &'a wgpu::BindGroupLayout,
    texture_layout: &'a wgpu::BindGroupLayout,
    view: &'a wgpu::TextureView,
    sampler: &'a wgpu::Sampler,
    target_px: [f32; 2],
    atlas_px: [u32; 2],
}

impl HostBatches for ExternalMeshHost<'_> {
    fn begin_batch(
        &self,
        pass: &mut wgpu::RenderPass<'_>,
        key: &BatchKey,
        kind: DrawKind,
        tint: [f32; 4],
        dark: [f32; 4],
    ) {
        assert_eq!(
            kind,
            DrawKind::Triangles,
            "mesh batches are indexed triangles"
        );
        let uniforms = MeshUniforms::new(self.target_px, key.region, self.atlas_px, tint, dark)
            .expect("region uniform");
        let bytes = uniforms.to_le_bytes();
        assert_eq!(bytes.len(), MESH_UNIFORM_BYTES);
        let buffer = self.device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("external mesh uniform"),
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
        pass.set_pipeline(self.pipeline);
        let uniform = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("external mesh uniform group"),
            layout: self.uniform_layout,
            entries: &[wgpu::BindGroupEntry {
                binding: 0,
                resource: buffer.as_entire_binding(),
            }],
        });
        let texture = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("external mesh texture group"),
            layout: self.texture_layout,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: wgpu::BindingResource::TextureView(self.view),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: wgpu::BindingResource::Sampler(self.sampler),
                },
            ],
        });
        pass.set_bind_group(0, &uniform, &[]);
        pass.set_bind_group(1, &texture, &[]);
    }
}
