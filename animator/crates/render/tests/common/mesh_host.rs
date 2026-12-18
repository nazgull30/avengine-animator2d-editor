//! Host stand-in mesh pipeline shared by the mesh GPU tests.
//!
//! The crate under test never creates a pipeline or a shader. This test-only
//! host builds one from a reference mesh shader so every pixel claim below is
//! made through a real indexed-triangle draw on the same device, target and
//! caller-owned pass a production host owns.
//!
//! The host builds
//! its triangle pipeline from the published [`avengine_animator_render::MESH_WGSL`]
//! and [`avengine_animator_render::MESH_VERTEX_ATTRIBUTES`], so every pixel claim
//! below is made through the production shader on the same device, target and
//! caller-owned pass a real host owns. Only the pipeline shapes, the culling
//! controls and the draw log stay test-only.
//!
//! Vertex slot 0 is the 16-byte [`avengine_animator_render::MeshVertex`] layout:
//! `Float32x2` position at offset 0 and `Float32x2` region-relative UV at
//! offset 8. Group 0 is the 64-byte [`avengine_animator_render::MeshUniforms`],
//! bound through the sprite pass's uniform layout, so the region clamp and the
//! one-time tint are the same CPU-mirrored math the sprite pass uses.

use std::sync::Mutex;

use avengine_animator_render::{
    BatchKey, DrawKind, HostBatches, MESH_UNIFORM_BYTES, MESH_VERTEX_ATTRIBUTES, MESH_VERTEX_BYTES,
    MESH_WGSL, MeshUniforms, SpriteUniforms,
};
use avengine_animator_schema::BlendMode;

use super::sprite_host::{SpritePipeline, blend_index};

/// Map the published mesh vertex layout onto `wgpu` vertex attributes.
fn mesh_attributes() -> [wgpu::VertexAttribute; 2] {
    MESH_VERTEX_ATTRIBUTES.map(|(shader_location, offset, components)| {
        debug_assert_eq!(components, 2, "mesh vertex components");
        wgpu::VertexAttribute {
            format: wgpu::VertexFormat::Float32x2,
            offset,
            shader_location,
        }
    })
}

/// The triangle pipelines: one per blend mode that draws both windings, plus
/// two Normal culling controls.
///
/// The host owns the culling choice. The draw list flips Y once at
/// presentation and the vertex stage flips it back into clip space, so a
/// document-space counter-clockwise triangle is counter-clockwise in clip space
/// and survives `FrontFace::Ccw` with back-face culling. The negative control
/// selects `FrontFace::Cw`, which drops the same triangles.
pub struct MeshPipelines {
    /// One draw-both pipeline per blend mode, indexed by [`blend_index`].
    pub blend_pipelines: [wgpu::RenderPipeline; 4],
    /// `FrontFace::Cw` with back-face culling, as a negative control.
    pub culling: wgpu::RenderPipeline,
    /// `FrontFace::Ccw` with back-face culling, as a positive control.
    pub ccw_culling: wgpu::RenderPipeline,
    /// Sprite pipeline reused for its uniform and texture layouts.
    sprite: SpritePipeline,
}

impl MeshPipelines {
    /// Build the pipelines for an `Rgba8Unorm` target from [`MESH_WGSL`].
    pub fn new(device: &wgpu::Device) -> Self {
        let sprite = SpritePipeline::new(device);
        let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("animator mesh test shader"),
            source: wgpu::ShaderSource::Wgsl(MESH_WGSL.into()),
        });
        let layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("animator mesh test layout"),
            bind_group_layouts: &[Some(&sprite.uniform_layout), Some(&sprite.texture_layout)],
            immediate_size: 0,
        });
        let mesh = mesh_attributes();
        let build = |label: &'static str, primitive: wgpu::PrimitiveState, blend: BlendMode| {
            device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                label: Some(label),
                layout: Some(&layout),
                vertex: wgpu::VertexState {
                    module: &shader,
                    entry_point: Some("vs_mesh"),
                    compilation_options: wgpu::PipelineCompilationOptions::default(),
                    buffers: &[Some(wgpu::VertexBufferLayout {
                        array_stride: MESH_VERTEX_BYTES as u64,
                        step_mode: wgpu::VertexStepMode::Vertex,
                        attributes: &mesh,
                    })],
                },
                primitive,
                depth_stencil: None,
                multisample: wgpu::MultisampleState::default(),
                fragment: Some(wgpu::FragmentState {
                    module: &shader,
                    entry_point: Some("fs_mesh"),
                    compilation_options: wgpu::PipelineCompilationOptions::default(),
                    targets: &[Some(wgpu::ColorTargetState {
                        format: wgpu::TextureFormat::Rgba8Unorm,
                        blend: avengine_animator_render::blend_state(blend),
                        write_mask: wgpu::ColorWrites::ALL,
                    })],
                }),
                multiview_mask: None,
                cache: None,
            })
        };
        let blend_pipelines = std::array::from_fn(|index| {
            let mode = match index {
                0 => BlendMode::Normal,
                1 => BlendMode::Additive,
                2 => BlendMode::Multiply,
                _ => BlendMode::Screen,
            };
            build(
                "animator mesh test pipeline",
                wgpu::PrimitiveState::default(),
                mode,
            )
        });
        let culling = build(
            "animator mesh test culling pipeline",
            wgpu::PrimitiveState {
                front_face: wgpu::FrontFace::Cw,
                cull_mode: Some(wgpu::Face::Back),
                ..wgpu::PrimitiveState::default()
            },
            BlendMode::Normal,
        );
        let ccw_culling = build(
            "animator mesh test ccw culling pipeline",
            wgpu::PrimitiveState {
                front_face: wgpu::FrontFace::Ccw,
                cull_mode: Some(wgpu::Face::Back),
                ..wgpu::PrimitiveState::default()
            },
            BlendMode::Normal,
        );
        Self {
            blend_pipelines,
            culling,
            ccw_culling,
            sprite,
        }
    }

    /// The draw-both pipeline for one blend mode.
    #[must_use]
    pub fn for_blend(&self, mode: BlendMode) -> &wgpu::RenderPipeline {
        &self.blend_pipelines[blend_index(mode)]
    }

    /// Upload one draw's 32-byte region uniform and return its bind group.
    pub fn uniform(&self, device: &wgpu::Device, uniforms: SpriteUniforms) -> wgpu::BindGroup {
        self.sprite.uniform(device, uniforms)
    }

    /// Upload one draw's 64-byte region and two tint ends uniform and return its bind
    /// group through the shared sprite uniform layout.
    pub fn mesh_uniform(&self, device: &wgpu::Device, uniforms: MeshUniforms) -> wgpu::BindGroup {
        let bytes = uniforms.to_le_bytes();
        debug_assert_eq!(bytes.len(), MESH_UNIFORM_BYTES);
        // The sprite uniform layout has one 64-byte-compatible uniform entry.
        let buffer = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("animator mesh test uniform"),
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
            label: Some("animator mesh test uniform group"),
            layout: &self.sprite.uniform_layout,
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
        self.sprite.texture(device, view, sampler)
    }
}

/// A host stand-in that draws triangle batches and rejects quad batches.
pub struct MeshHost<'a> {
    /// The host device the bind groups are created from.
    pub device: &'a wgpu::Device,
    /// The host triangle pipelines.
    pub pipelines: &'a MeshPipelines,
    /// The atlas view the batch samples.
    pub view: &'a wgpu::TextureView,
    /// The host's clamp-to-edge sampler.
    pub sampler: &'a wgpu::Sampler,
    /// Atlas size in source pixels, for the region uniform.
    pub atlas_px: [u32; 2],
    /// Colour target size in physical pixels.
    pub target_px: [f32; 2],
    /// Select a culling pipeline: `Some(true)` for `FrontFace::Cw`,
    /// `Some(false)` for `FrontFace::Ccw`, `None` for draw-both.
    pub cull: Option<bool>,
    /// Every batch the adapter recorded, in draw order.
    pub draws: Mutex<Vec<BatchKey>>,
}

impl HostBatches for MeshHost<'_> {
    fn begin_batch(
        &self,
        pass: &mut wgpu::RenderPass<'_>,
        key: &BatchKey,
        kind: DrawKind,
        tint: [f32; 4],
        dark: [f32; 4],
    ) {
        assert_eq!(kind, DrawKind::Triangles, "mesh host draws triangles");
        self.draws.lock().expect("draw log").push(key.clone());
        let uniforms = MeshUniforms::new(self.target_px, key.region, self.atlas_px, tint, dark)
            .expect("uniform");
        let uniform = self.pipelines.mesh_uniform(self.device, uniforms);
        let texture = self.pipelines.texture(self.device, self.view, self.sampler);
        let pipeline = match self.cull {
            Some(true) => &self.pipelines.culling,
            Some(false) => &self.pipelines.ccw_culling,
            None => self.pipelines.for_blend(key.blend),
        };
        pass.set_pipeline(pipeline);
        pass.set_bind_group(0, &uniform, &[]);
        pass.set_bind_group(1, &texture, &[]);
    }
}
