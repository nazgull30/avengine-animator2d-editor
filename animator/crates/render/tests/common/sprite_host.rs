//! Host stand-in sprite pipeline shared by the GPU tests.
//!
//! The crate under test never creates a pipeline. This test-only host builds one
//! per schema blend mode from the published [`SPRITE_WGSL`], so every pixel test
//! draws through the same shader and the same fixed-function state the reference
//! hosts use, and supplies the bind groups the adapter asks for per batch.

use std::sync::Mutex;

use avengine_animator_render::{
    BatchKey, DrawKind, HostBatches, QuadInstance, SPRITE_WGSL, SpriteUniforms,
};
use avengine_animator_schema::BlendMode;

/// Index of a blend mode in the host's four-element pipeline arrays.
#[must_use]
pub const fn blend_index(mode: BlendMode) -> usize {
    match mode {
        BlendMode::Normal => 0,
        BlendMode::Additive => 1,
        BlendMode::Multiply => 2,
        BlendMode::Screen => 3,
    }
}

/// The sprite pipelines: unit quad in vertex slot 0, instances in slot 1.
///
/// One pipeline per blend mode, so a batch selects the fixed-function state the
/// adapter's [`avengine_animator_render::blend_state`] maps for that mode.
pub struct SpritePipeline {
    /// The four render pipelines, indexed by [`blend_index`].
    pub pipelines: [wgpu::RenderPipeline; 4],
    /// Layout of the per-draw uniform bind group.
    pub uniform_layout: wgpu::BindGroupLayout,
    /// Layout of the atlas texture and sampler bind group.
    pub texture_layout: wgpu::BindGroupLayout,
}

impl SpritePipeline {
    /// Build the pipelines from [`SPRITE_WGSL`] for an `Rgba8Unorm` target.
    pub fn new(device: &wgpu::Device) -> Self {
        let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("animator sprite test shader"),
            source: wgpu::ShaderSource::Wgsl(SPRITE_WGSL.into()),
        });
        let uniform_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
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
        let texture_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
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
        const INSTANCE: [wgpu::VertexAttribute; 5] = wgpu::vertex_attr_array![
            1 => Float32x2, 2 => Float32x2, 3 => Float32x4, 4 => Float32x4, 5 => Float32x4
        ];
        let build = |mode| {
            device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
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
                            array_stride: QuadInstance::BYTE_SIZE as u64,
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
                        blend: avengine_animator_render::blend_state(mode),
                        write_mask: wgpu::ColorWrites::ALL,
                    })],
                }),
                multiview_mask: None,
                cache: None,
            })
        };
        let pipelines = std::array::from_fn(|index| {
            let mode = match index {
                0 => BlendMode::Normal,
                1 => BlendMode::Additive,
                2 => BlendMode::Multiply,
                _ => BlendMode::Screen,
            };
            build(mode)
        });
        Self {
            pipelines,
            uniform_layout,
            texture_layout,
        }
    }

    /// The pipeline for one blend mode.
    #[must_use]
    pub fn for_blend(&self, mode: BlendMode) -> &wgpu::RenderPipeline {
        &self.pipelines[blend_index(mode)]
    }

    /// Upload one draw's 32-byte uniform and return its bind group.
    pub fn uniform(&self, device: &wgpu::Device, uniforms: SpriteUniforms) -> wgpu::BindGroup {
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

    /// Bind one atlas view and sampler into the texture group.
    pub fn texture(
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
pub struct SpriteHost<'a> {
    /// The host device the bind groups are created from.
    pub device: &'a wgpu::Device,
    /// The host pipelines built from [`SPRITE_WGSL`].
    pub pipeline: &'a SpritePipeline,
    /// The atlas view the batch samples.
    pub view: &'a wgpu::TextureView,
    /// The host's clamp-to-edge sampler.
    pub sampler: &'a wgpu::Sampler,
    /// Atlas size in source pixels, for the region uniform.
    pub atlas_px: [u32; 2],
    /// Colour target size in physical pixels.
    pub target_px: [f32; 2],
    /// Every batch the adapter recorded, in draw order.
    pub draws: Mutex<Vec<BatchKey>>,
}

impl HostBatches for SpriteHost<'_> {
    fn begin_batch(
        &self,
        pass: &mut wgpu::RenderPass<'_>,
        key: &BatchKey,
        kind: DrawKind,
        _tint: [f32; 4],
        _dark: [f32; 4],
    ) {
        assert_eq!(kind, DrawKind::InstancedQuads, "sprite host draws quads");
        self.draws.lock().expect("draw log").push(key.clone());
        let uniforms =
            SpriteUniforms::new(self.target_px, key.region, self.atlas_px).expect("uniform");
        let uniform = self.pipeline.uniform(self.device, uniforms);
        let texture = self.pipeline.texture(self.device, self.view, self.sampler);
        pass.set_pipeline(self.pipeline.for_blend(key.blend));
        pass.set_bind_group(0, &uniform, &[]);
        pass.set_bind_group(1, &texture, &[]);
    }
}
