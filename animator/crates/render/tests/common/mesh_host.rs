//! Host stand-in mesh pipeline shared by the mesh GPU tests.
//!
//! The crate under test never creates a pipeline or a shader. This test-only
//! host builds one from a reference mesh shader so every pixel claim below is
//! made through a real indexed-triangle draw on the same device, target and
//! caller-owned pass a production host owns.
//!
//! The shader is deliberately local to the tests: the crate publishes
//! [`avengine_animator_render::SPRITE_WGSL`], while a per-draw mesh tint is
//! still open work, so a mesh reference shader stays inside the test host
//! until that wire exists.
//!
//! Vertex slot 0 is the 16-byte [`avengine_animator_render::MeshVertex`] layout:
//! `Float32x2` position at offset 0 and `Float32x2` region-relative UV at
//! offset 8. Group 0 reuses the published 32-byte
//! [`avengine_animator_render::SpriteUniforms`], so the region clamp is the same
//! CPU-mirrored math the sprite pass uses.

use std::sync::Mutex;

use avengine_animator_render::{BatchKey, DrawKind, HostBatches, SpriteUniforms};

use super::sprite_host::SpritePipeline;

/// Reference indexed-mesh shader: skinned pixels in, clamped atlas UV out.
pub const MESH_WGSL: &str = r#"
struct MeshFrame {
    target_px: vec2f,
    region_min: vec2f,
    region_max: vec2f,
    texel_size: vec2f,
};

@group(0) @binding(0) var<uniform> frame: MeshFrame;

@group(1) @binding(0) var atlas: texture_2d<f32>;
@group(1) @binding(1) var atlas_sampler: sampler;

struct VertexOut {
    @builtin(position) position: vec4f,
    @location(0) uv: vec2f,
};

fn to_clip(pixel: vec2f) -> vec4f {
    return vec4f(pixel / frame.target_px * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0);
}

@vertex
fn vs_mesh(
    @location(0) position_px: vec2f,
    @location(1) uv: vec2f,
) -> VertexOut {
    var out: VertexOut;
    out.position = to_clip(position_px);
    out.uv = uv;
    return out;
}

fn region_uv(uv: vec2f) -> vec2f {
    let inset = frame.texel_size * 0.5;
    let low = frame.region_min + inset;
    let high = max(frame.region_max - inset, low);
    return clamp(mix(frame.region_min, frame.region_max, uv), low, high);
}

@fragment
fn fs_mesh(in: VertexOut) -> @location(0) vec4f {
    return textureSample(atlas, atlas_sampler, region_uv(in.uv));
}
"#;

/// The triangle pipelines: one that draws both windings, one that culls.
///
/// The host owns the culling choice. The draw list flips Y once at
/// presentation and the vertex stage flips it back into clip space, so a
/// document-space counter-clockwise triangle is counter-clockwise in clip space
/// and survives `FrontFace::Ccw` with back-face culling. The negative control
/// selects `FrontFace::Cw`, which drops the same triangles.
pub struct MeshPipelines {
    /// Cull mode none: the pipeline the animator's flipped geometry needs.
    pub pipeline: wgpu::RenderPipeline,
    /// `FrontFace::Cw` with back-face culling, as a negative control.
    pub culling: wgpu::RenderPipeline,
    /// `FrontFace::Ccw` with back-face culling, as a positive control.
    pub ccw_culling: wgpu::RenderPipeline,
    /// Sprite pipeline reused for its uniform and texture layouts.
    sprite: SpritePipeline,
}

impl MeshPipelines {
    /// Build both pipelines for an `Rgba8Unorm` target from [`MESH_WGSL`].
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
        const MESH: [wgpu::VertexAttribute; 2] =
            wgpu::vertex_attr_array![0 => Float32x2, 1 => Float32x2];
        let build = |label: &'static str, primitive: wgpu::PrimitiveState| {
            device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                label: Some(label),
                layout: Some(&layout),
                vertex: wgpu::VertexState {
                    module: &shader,
                    entry_point: Some("vs_mesh"),
                    compilation_options: wgpu::PipelineCompilationOptions::default(),
                    buffers: &[Some(wgpu::VertexBufferLayout {
                        array_stride: 16,
                        step_mode: wgpu::VertexStepMode::Vertex,
                        attributes: &MESH,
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
                        blend: avengine_animator_render::blend_state(
                            avengine_animator_schema::BlendMode::Normal,
                        ),
                        write_mask: wgpu::ColorWrites::ALL,
                    })],
                }),
                multiview_mask: None,
                cache: None,
            })
        };
        let pipeline = build(
            "animator mesh test pipeline",
            wgpu::PrimitiveState::default(),
        );
        let culling = build(
            "animator mesh test culling pipeline",
            wgpu::PrimitiveState {
                front_face: wgpu::FrontFace::Cw,
                cull_mode: Some(wgpu::Face::Back),
                ..wgpu::PrimitiveState::default()
            },
        );
        let ccw_culling = build(
            "animator mesh test ccw culling pipeline",
            wgpu::PrimitiveState {
                front_face: wgpu::FrontFace::Ccw,
                cull_mode: Some(wgpu::Face::Back),
                ..wgpu::PrimitiveState::default()
            },
        );
        Self {
            pipeline,
            culling,
            ccw_culling,
            sprite,
        }
    }

    /// Upload one draw's 32-byte region uniform and return its bind group.
    pub fn uniform(&self, device: &wgpu::Device, uniforms: SpriteUniforms) -> wgpu::BindGroup {
        self.sprite.uniform(device, uniforms)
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
    fn begin_batch(&self, pass: &mut wgpu::RenderPass<'_>, key: &BatchKey, kind: DrawKind) {
        assert_eq!(kind, DrawKind::Triangles, "mesh host draws triangles");
        self.draws.lock().expect("draw log").push(key.clone());
        let uniforms =
            SpriteUniforms::new(self.target_px, key.region, self.atlas_px).expect("uniform");
        let uniform = self.pipelines.uniform(self.device, uniforms);
        let texture = self.pipelines.texture(self.device, self.view, self.sampler);
        let pipeline = match self.cull {
            Some(true) => &self.pipelines.culling,
            Some(false) => &self.pipelines.ccw_culling,
            None => &self.pipelines.pipeline,
        };
        pass.set_pipeline(pipeline);
        pass.set_bind_group(0, &uniform, &[]);
        pass.set_bind_group(1, &texture, &[]);
    }
}
