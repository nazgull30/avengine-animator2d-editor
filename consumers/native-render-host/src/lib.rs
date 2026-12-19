//! An isolated native host for the animator renderer.
//!
//! This crate lives outside the animator Cargo workspace and consumes the
//! published `schema`, `runtime` and `render` crates the way an unrelated engine
//! would: it parses a real project document, samples a real clip, decodes the
//! project's own image, uploads it, prepares two frames and records them into a
//! pass it owns. It creates one `wgpu` instance, adapter and device, owns the
//! colour target and the submission, and reads the pixels back to verify them.
//! There is no React, no Node, no browser and no window anywhere in the path,
//! and the renderer keeps no device, pass or submission of its own.
//!
//! The host is also the rebind receipt: after the first readback it releases the
//! texture cache for a recreated device generation, re-uploads on a second
//! device and re-renders, so the caller-owned cache lifecycle is measured on the
//! same bytes the first device produced.
//!
//! The project is `examples/fabric`, one of the repository's original example
//! rigs, so its art needs no third-party attribution and the binary can read it
//! straight from the checkout. The host decodes the PNG itself because the
//! render crate never opens a file.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use avengine_animator_render::{
    BatchKey, BatchTexture, DrawKind, Frame, GpuAtlas, HostBatches, MESH_VERTEX_ATTRIBUTES,
    MESH_VERTEX_BYTES, MESH_WGSL, MeshUniforms, PreparedFrame, Presentation, QuadInstance,
    RenderResources, SPRITE_WGSL, SpriteUniforms, TargetFormat, TextureColorSpace, TextureImage,
    batch_texture_inputs, blend_state, placeholder_texel,
};
use avengine_animator_runtime::SampleRequest;
use avengine_animator_schema::{AnimDocument, BlendMode};

/// Colour-target width in pixels: two disjoint 160-pixel instance halves.
pub const TARGET_WIDTH: u32 = 320;

/// Colour-target height in pixels.
pub const TARGET_HEIGHT: u32 = 160;

/// Clear colour the host loads its caller-owned pass with, as RGBA8 bytes.
pub const CLEAR_RGBA8: [u8; 4] = [10, 13, 18, 255];

/// Clear colour the host loads its caller-owned pass with.
pub const CLEAR: wgpu::Color = wgpu::Color {
    r: 10.0 / 255.0,
    g: 13.0 / 255.0,
    b: 18.0 / 255.0,
    a: 1.0,
};

/// Presentation scale for one instance inside its 160-pixel half.
const INSTANCE_SCALE: f64 = 0.4;

/// Presentation origin of the left instance in target pixels.
const LEFT_ORIGIN_PX: [f64; 2] = [80.0, 100.0];

/// Presentation origin of the right instance in target pixels.
const RIGHT_ORIGIN_PX: [f64; 2] = [240.0, 100.0];

/// One real clip of the example project sampled by a host instance.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Instance {
    /// Clip id in the project document.
    pub clip: &'static str,
    /// Sample time in seconds, inside the clip's duration.
    pub time_s: f64,
    /// Presentation origin in target pixels.
    pub origin_px: [f64; 2],
}

/// The two host instances: the same project, two real clips, one target.
pub const INSTANCES: [Instance; 2] = [
    Instance {
        clip: "breeze",
        time_s: 0.5,
        origin_px: LEFT_ORIGIN_PX,
    },
    Instance {
        clip: "gust",
        time_s: 0.5,
        origin_px: RIGHT_ORIGIN_PX,
    },
];

/// Metrics and evidence from one isolated host run.
#[derive(Clone, Debug)]
pub struct Report {
    /// Renderer adapter name, for example `Apple M1`.
    pub adapter: String,
    /// Backend the host selected, for example `Metal`.
    pub backend: String,
    /// Adapter driver description.
    pub driver: String,
    /// Colour-target size in pixels.
    pub target_px: [u32; 2],
    /// Project path relative to the repository root.
    pub project: String,
    /// Clips and times the two instances sampled.
    pub instances: [String; 2],
    /// Batches the adapter recorded across both instances in one pass.
    pub draws: usize,
    /// Quad batches (untextured rectangles) recorded.
    pub quad_batches: usize,
    /// Triangle batches (textured meshes) recorded.
    pub triangle_batches: usize,
    /// Covered pixels in the left and right halves.
    pub coverage: [usize; 2],
    /// Pixels matching the example cloth's light palette family per half.
    pub bright: [usize; 2],
    /// Pixels matching the example cloth's dark palette family per half.
    pub dark: [usize; 2],
    /// Pixels that differ between the two halves.
    pub differing_pixels: usize,
    /// Pixel count of the target.
    pub pixels: usize,
    /// Uploads the cache recorded for the first device.
    pub uploads: u64,
    /// Textures resident after the first device's upload.
    pub live: u64,
    /// Whether a repeat render of the same prepared frames is byte identical.
    pub repeat_identical: bool,
    /// Whether the cache released its uploads for the recreated device.
    pub rebind_invalidated: bool,
    /// Evictions the cache recorded by the rebind.
    pub rebind_evictions: u64,
    /// Textures resident after re-uploading on the second device.
    pub rebind_live: u64,
    /// Whether the second device's readback matches the first device's bytes.
    pub rebind_pixels_identical: bool,
}

impl Report {
    /// Human-readable evidence, one fact per line.
    #[must_use]
    pub fn summary(&self) -> String {
        [
            "isolated native host".to_owned(),
            format!(
                "adapter: {} ({}, driver {})",
                self.adapter, self.backend, self.driver
            ),
            format!("target: {}x{}", self.target_px[0], self.target_px[1]),
            format!("project: {}", self.project),
            format!("instances: {}, {}", self.instances[0], self.instances[1]),
            format!(
                "batches: {} ({} quads, {} triangles)",
                self.draws, self.quad_batches, self.triangle_batches
            ),
            format!(
                "coverage: {} / {} covered pixels",
                self.coverage[0], self.coverage[1]
            ),
            format!(
                "palette: {} / {} light and {} / {} dark pixels",
                self.bright[0], self.bright[1], self.dark[0], self.dark[1]
            ),
            format!(
                "instances differ: {} of {} pixels",
                self.differing_pixels, self.pixels
            ),
            format!("repeat render identical: {}", self.repeat_identical),
            format!(
                "first device: {} uploads, {} resident, {} pixels",
                self.uploads, self.live, self.pixels
            ),
            format!(
                "rebind: invalidated {}, evictions {}, resident {}, pixels identical {}",
                self.rebind_invalidated,
                self.rebind_evictions,
                self.rebind_live,
                self.rebind_pixels_identical
            ),
        ]
        .join("\n")
    }
}

/// Run the isolated host end to end and verify every measured claim.
///
/// Returns an error that starts with `no Metal adapter` when this machine has no
/// Metal device, so a test can skip while every other failure is fatal.
///
/// # Errors
///
/// Returns a description of the first failed step: device creation, document or
/// image loading, frame preparation, readback, a pixel expectation, or the
/// rebind receipt.
pub fn verify() -> Result<Report, String> {
    let instance = metal_instance();
    let host = DeviceHost::new(&instance, "first")?;
    let adapter = host.adapter.clone();
    ensure(
        adapter.backend == wgpu::Backend::Metal,
        format!("expected a Metal adapter, got {:?}", adapter.backend),
    )?;

    let document = load_document()?;
    let image = load_image()?;
    let mut resources = RenderResources::new(1);
    resources.load(&host.device, &host.queue, [&image]);
    let loaded = resources.stats();
    ensure(loaded.live == 1, "the project has one resident texture")?;
    ensure(loaded.uploads == 1, "one asset uploads once")?;

    let frames = instance_frames(&document, &host)?;
    let first = host.render(&frames, &resources)?;
    let draws = &first.draws;
    ensure(
        draws.len() == 4,
        format!("two instances record four batches, got {}", draws.len()),
    )?;
    let quad_batches = draws
        .iter()
        .filter(|(_, kind)| *kind == DrawKind::InstancedQuads)
        .count();
    let triangle_batches = draws
        .iter()
        .filter(|(_, kind)| *kind == DrawKind::Triangles)
        .count();
    ensure(
        quad_batches == 2 && triangle_batches == 2,
        format!(
            "each instance records one of each kind, got {quad_batches} quads and {triangle_batches} triangles"
        ),
    )?;

    let pixels = &first.pixels;
    let size = TARGET_WIDTH as usize;
    let half = size / 2;
    let coverage = [
        count(pixels, 0..half, is_covered),
        count(pixels, half..size, is_covered),
    ];
    for (index, covered) in coverage.iter().enumerate() {
        ensure(
            *covered > 1_000,
            format!("instance {index} covers more than 1000 pixels, got {covered}"),
        )?;
    }
    let bright = [
        count(pixels, 0..half, is_bright),
        count(pixels, half..size, is_bright),
    ];
    let dark = [
        count(pixels, 0..half, is_dark),
        count(pixels, half..size, is_dark),
    ];
    for index in 0..2 {
        ensure(
            bright[index] > 200,
            format!(
                "instance {index} samples the cloth's light palette, got {} pixels",
                bright[index]
            ),
        )?;
        ensure(
            dark[index] > 200,
            format!(
                "instance {index} samples the cloth's dark palette, got {} pixels",
                dark[index]
            ),
        )?;
    }
    ensure(
        pixels[0] == CLEAR_RGBA8 && pixels[pixels.len() - 1] == CLEAR_RGBA8,
        "the host's clear colour survives at both target corners",
    )?;
    let differing_pixels = differing_halves(pixels, size);
    ensure(
        differing_pixels > 200,
        format!("the two real clips differ, got {differing_pixels} differing pixels"),
    )?;

    let repeat = host.render(&frames, &resources)?;
    ensure(
        repeat.pixels.as_slice() == pixels.as_slice(),
        "a repeat render of the same prepared frames is byte identical",
    )?;

    let mut resources = resources;
    let rebound = resources.rebind(2);
    ensure(
        rebound,
        "the rebind invalidates the first device generation",
    )?;
    let cleared = resources.stats();
    ensure(
        cleared.live == 0 && cleared.evictions >= 1,
        format!(
            "the rebind releases every texture, got {} resident and {} evictions",
            cleared.live, cleared.evictions
        ),
    )?;

    let replacement = DeviceHost::new(&instance, "second")?;
    resources.load(&replacement.device, &replacement.queue, [&image]);
    let reloaded = resources.stats();
    ensure(
        reloaded.live == 1 && reloaded.uploads == 2,
        format!(
            "the recreated device re-uploads once, got {} resident and {} uploads",
            reloaded.live, reloaded.uploads
        ),
    )?;
    let replacement_frames = instance_frames(&document, &replacement)?;
    let second = replacement.render(&replacement_frames, &resources)?;
    ensure(
        second.draws.len() == draws.len(),
        "the recreated device records the same batches",
    )?;
    ensure(
        second.pixels.as_slice() == pixels.as_slice(),
        "the recreated device reproduces the first device's pixels",
    )?;

    Ok(Report {
        adapter: adapter.name.clone(),
        backend: format!("{:?}", adapter.backend),
        driver: adapter.driver.clone(),
        target_px: [TARGET_WIDTH, TARGET_HEIGHT],
        project: "examples/fabric".to_owned(),
        instances: INSTANCES.map(|instance| format!("{}@{}s", instance.clip, instance.time_s)),
        draws: draws.len(),
        quad_batches,
        triangle_batches,
        coverage,
        bright,
        dark,
        differing_pixels,
        pixels: pixels.len(),
        uploads: loaded.uploads,
        live: loaded.live as u64,
        repeat_identical: repeat.pixels.as_slice() == pixels.as_slice(),
        rebind_invalidated: rebound,
        rebind_evictions: cleared.evictions,
        rebind_live: reloaded.live as u64,
        rebind_pixels_identical: second.pixels.as_slice() == pixels.as_slice(),
    })
}

/// Pixels and draw log from one host pass.
struct Rendered {
    pixels: Vec<[u8; 4]>,
    draws: Vec<(BatchKey, DrawKind)>,
}

/// One host device generation: adapter, device, pipelines and target.
struct DeviceHost {
    device: wgpu::Device,
    queue: wgpu::Queue,
    adapter: wgpu::AdapterInfo,
    target: wgpu::Texture,
    target_view: wgpu::TextureView,
    sampler: wgpu::Sampler,
    pipelines: Pipelines,
    white: wgpu::TextureView,
}

impl DeviceHost {
    fn new(instance: &wgpu::Instance, label: &str) -> Result<Self, String> {
        let adapter = pollster(instance.request_adapter(&wgpu::RequestAdapterOptions {
            power_preference: wgpu::PowerPreference::HighPerformance,
            force_fallback_adapter: false,
            compatible_surface: None,
            ..Default::default()
        }))
        .map_err(|error| format!("no Metal adapter: {error}"))?;
        let info = adapter.get_info();
        if info.backend != wgpu::Backend::Metal {
            return Err(format!(
                "no Metal adapter: {:?} is the only adapter",
                info.backend
            ));
        }
        let (device, queue) = pollster(adapter.request_device(&wgpu::DeviceDescriptor {
            label: Some("animator native host device"),
            required_features: wgpu::Features::empty(),
            required_limits: wgpu::Limits::downlevel_defaults(),
            ..Default::default()
        }))
        .map_err(|error| format!("{label} device request failed: {error}"))?;
        let target = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("animator native host target"),
            size: wgpu::Extent3d {
                width: TARGET_WIDTH,
                height: TARGET_HEIGHT,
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
        let target_view = target.create_view(&wgpu::TextureViewDescriptor::default());
        let sampler = GpuAtlas::sampler(&device);
        let pipelines = Pipelines::new(&device, &queue);
        let white = pipelines.white_view();
        Ok(Self {
            device,
            queue,
            adapter: info,
            target,
            target_view,
            sampler,
            pipelines,
            white,
        })
    }

    /// Record every prepared frame into one caller-owned pass, submit it and
    /// read the caller-owned target back as top-down RGBA.
    fn render(
        &self,
        frames: &[PreparedFrame],
        resources: &RenderResources,
    ) -> Result<Rendered, String> {
        let draws = Mutex::new(Vec::new());
        let host = BatchHost {
            device: &self.device,
            pipelines: &self.pipelines,
            sampler: &self.sampler,
            resources,
            white: &self.white,
            target_px: [TARGET_WIDTH as f32, TARGET_HEIGHT as f32],
            draws: &draws,
        };
        let mut encoder = self
            .device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor {
                label: Some("animator native host encoder"),
            });
        {
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("animator native host pass"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &self.target_view,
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
            for frame in frames {
                frame.draw(&mut pass, &host);
            }
        }
        self.queue.submit([encoder.finish()]);
        let pixels = copy_target_to_pixels(&self.device, &self.queue, &self.target)?;
        let drawn = draws.into_inner().expect("draw log");
        Ok(Rendered {
            pixels,
            draws: drawn,
        })
    }
}

/// Host-owned pipelines built from the renderer's published shader text.
struct Pipelines {
    uniform_layout: wgpu::BindGroupLayout,
    texture_layout: wgpu::BindGroupLayout,
    sprite: [wgpu::RenderPipeline; 4],
    mesh: [wgpu::RenderPipeline; 4],
    white: wgpu::Texture,
}

impl Pipelines {
    fn new(device: &wgpu::Device, queue: &wgpu::Queue) -> Self {
        let uniform_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("animator native host uniform layout"),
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
            label: Some("animator native host texture layout"),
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
            label: Some("animator native host pipeline layout"),
            bind_group_layouts: &[Some(&uniform_layout), Some(&texture_layout)],
            immediate_size: 0,
        });
        let sprite_shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("animator native host sprite shader"),
            source: wgpu::ShaderSource::Wgsl(SPRITE_WGSL.into()),
        });
        let mesh_shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("animator native host mesh shader"),
            source: wgpu::ShaderSource::Wgsl(MESH_WGSL.into()),
        });
        const CORNERS: [wgpu::VertexAttribute; 1] = wgpu::vertex_attr_array![0 => Float32x2];
        const INSTANCE: [wgpu::VertexAttribute; 5] = wgpu::vertex_attr_array![
            1 => Float32x2, 2 => Float32x2, 3 => Float32x4, 4 => Float32x4, 5 => Float32x4
        ];
        let mesh_attributes: [wgpu::VertexAttribute; 2] =
            MESH_VERTEX_ATTRIBUTES.map(|(shader_location, offset, components)| {
                debug_assert_eq!(components, 2, "mesh vertex components");
                wgpu::VertexAttribute {
                    format: wgpu::VertexFormat::Float32x2,
                    offset,
                    shader_location,
                }
            });
        let build = |label: &'static str,
                     shader: &wgpu::ShaderModule,
                     vertex_entry: &'static str,
                     fragment_entry: &'static str,
                     buffers: &[Option<wgpu::VertexBufferLayout<'_>>],
                     mode: BlendMode|
         -> wgpu::RenderPipeline {
            device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                label: Some(label),
                layout: Some(&layout),
                vertex: wgpu::VertexState {
                    module: shader,
                    entry_point: Some(vertex_entry),
                    compilation_options: wgpu::PipelineCompilationOptions::default(),
                    buffers,
                },
                primitive: wgpu::PrimitiveState::default(),
                depth_stencil: None,
                multisample: wgpu::MultisampleState::default(),
                fragment: Some(wgpu::FragmentState {
                    module: shader,
                    entry_point: Some(fragment_entry),
                    compilation_options: wgpu::PipelineCompilationOptions::default(),
                    targets: &[Some(wgpu::ColorTargetState {
                        format: wgpu::TextureFormat::Rgba8Unorm,
                        blend: blend_state(mode),
                        write_mask: wgpu::ColorWrites::ALL,
                    })],
                }),
                multiview_mask: None,
                cache: None,
            })
        };
        let sprite: [wgpu::RenderPipeline; 4] = std::array::from_fn(|index| {
            build(
                "animator native host sprite pipeline",
                &sprite_shader,
                "vs_sprite",
                "fs_sprite",
                &[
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
                blend_mode(index),
            )
        });
        let mesh: [wgpu::RenderPipeline; 4] = std::array::from_fn(|index| {
            build(
                "animator native host mesh pipeline",
                &mesh_shader,
                "vs_mesh",
                "fs_mesh",
                &[Some(wgpu::VertexBufferLayout {
                    array_stride: MESH_VERTEX_BYTES as u64,
                    step_mode: wgpu::VertexStepMode::Vertex,
                    attributes: &mesh_attributes,
                })],
                blend_mode(index),
            )
        });
        let white = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("animator native host placeholder texel"),
            size: wgpu::Extent3d {
                width: 1,
                height: 1,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::Rgba8Unorm,
            usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
            view_formats: &[],
        });
        queue.write_texture(
            wgpu::TexelCopyTextureInfo {
                texture: &white,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            &placeholder_texel(wgpu::TextureFormat::Rgba8Unorm),
            wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(4),
                rows_per_image: Some(1),
            },
            wgpu::Extent3d {
                width: 1,
                height: 1,
                depth_or_array_layers: 1,
            },
        );
        Self {
            uniform_layout,
            texture_layout,
            sprite,
            mesh,
            white,
        }
    }

    fn white_view(&self) -> wgpu::TextureView {
        self.white
            .create_view(&wgpu::TextureViewDescriptor::default())
    }

    fn uniform(&self, device: &wgpu::Device, bytes: &[u8]) -> wgpu::BindGroup {
        let buffer = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("animator native host uniform"),
            size: bytes.len() as u64,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: true,
        });
        buffer
            .slice(..)
            .get_mapped_range_mut()
            .expect("mapped uniform")
            .copy_from_slice(bytes);
        buffer.unmap();
        device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("animator native host uniform group"),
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
            label: Some("animator native host texture group"),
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

/// The host's answer to the adapter's per-batch request.
struct BatchHost<'a> {
    device: &'a wgpu::Device,
    pipelines: &'a Pipelines,
    sampler: &'a wgpu::Sampler,
    resources: &'a RenderResources,
    white: &'a wgpu::TextureView,
    target_px: [f32; 2],
    draws: &'a Mutex<Vec<(BatchKey, DrawKind)>>,
}

impl HostBatches for BatchHost<'_> {
    fn begin_batch(
        &self,
        pass: &mut wgpu::RenderPass<'_>,
        key: &BatchKey,
        kind: DrawKind,
        tint: [f32; 4],
        dark: [f32; 4],
    ) {
        self.draws
            .lock()
            .expect("draw log")
            .push((key.clone(), kind));
        let (view, inputs) = match &key.texture {
            Some(asset) => match self.resources.batch_texture(asset) {
                BatchTexture::Resident(texture) => (
                    texture.view(),
                    batch_texture_inputs(key.region, Some(texture.size())),
                ),
                BatchTexture::Missing(_) => {
                    (self.white, batch_texture_inputs(key.region, None))
                }
            },
            None => (self.white, batch_texture_inputs(key.region, None)),
        };
        let uniforms = match kind {
            DrawKind::InstancedQuads => SpriteUniforms::new(
                self.target_px,
                inputs.region,
                inputs.texture_px,
            )
            .expect("valid sprite uniform")
            .to_le_bytes()
            .to_vec(),
            DrawKind::Triangles => MeshUniforms::new(
                self.target_px,
                inputs.region,
                inputs.texture_px,
                tint,
                dark,
            )
            .expect("valid mesh uniform")
            .to_le_bytes()
            .to_vec(),
        };
        let pipeline = match kind {
            DrawKind::InstancedQuads => &self.pipelines.sprite[blend_index(key.blend)],
            DrawKind::Triangles => &self.pipelines.mesh[blend_index(key.blend)],
        };
        let uniform = self.pipelines.uniform(self.device, &uniforms);
        let texture = self.pipelines.texture(self.device, view, self.sampler);
        pass.set_pipeline(pipeline);
        pass.set_bind_group(0, &uniform, &[]);
        pass.set_bind_group(1, &texture, &[]);
    }
}

/// Build one prepared frame per host instance from the real document.
fn instance_frames(
    document: &AnimDocument,
    host: &DeviceHost,
) -> Result<Vec<PreparedFrame>, String> {
    let format = TargetFormat::new(wgpu::TextureFormat::Rgba8Unorm)
        .map_err(|error| format!("target format: {error}"))?;
    let skin = document
        .skins
        .first()
        .ok_or_else(|| "the project has no skin".to_owned())?
        .id
        .clone();
    INSTANCES
        .iter()
        .map(|instance| {
            let request = SampleRequest::clip(instance.clip, skin.clone(), instance.time_s);
            let presentation = Presentation::new(
                document.units.pixels_per_unit,
                INSTANCE_SCALE,
                instance.origin_px,
                f64::from(TARGET_HEIGHT),
            );
            let frame = Frame::from_document(document, &request, presentation)
                .map_err(|error| format!("frame for {}: {error}", instance.clip))?;
            PreparedFrame::prepare(&host.device, &host.queue, format, &frame.list)
                .map_err(|error| format!("prepare {}: {error}", instance.clip))
        })
        .collect()
}

/// The example project document, validated before any pixel is drawn.
fn load_document() -> Result<AnimDocument, String> {
    let path = project_path("animator.ron");
    let source = std::fs::read_to_string(&path)
        .map_err(|error| format!("read {}: {error}", path.display()))?;
    let document = AnimDocument::from_ron(&source)
        .map_err(|error| format!("parse {}: {error}", path.display()))?;
    document
        .validate()
        .map_err(|error| format!("validate {}: {error}", path.display()))?;
    Ok(document)
}

/// Decode the project's own PNG into straight-alpha RGBA8 bytes.
fn load_image() -> Result<TextureImage, String> {
    let path = project_path("parts/fabric.png");
    let file =
        std::fs::File::open(&path).map_err(|error| format!("open {}: {error}", path.display()))?;
    let mut reader = png::Decoder::new(std::io::BufReader::new(file))
        .read_info()
        .map_err(|error| format!("decode {}: {error}", path.display()))?;
    let size = reader
        .output_buffer_size()
        .ok_or_else(|| format!("{} reports no output size", path.display()))?;
    let mut buffer = vec![0; size];
    let info = reader
        .next_frame(&mut buffer)
        .map_err(|error| format!("decode {}: {error}", path.display()))?;
    let bytes = &buffer[..info.buffer_size()];
    let rgba = match info.color_type {
        png::ColorType::Rgba => bytes.to_vec(),
        png::ColorType::Rgb => bytes
            .as_chunks::<3>()
            .0
            .iter()
            .flat_map(|pixel| [pixel[0], pixel[1], pixel[2], 255])
            .collect(),
        other => {
            return Err(format!(
                "{} decodes to {other:?}, which this host does not expand",
                path.display()
            ));
        }
    };
    TextureImage::from_rgba8(
        "fabric",
        info.width,
        info.height,
        TextureColorSpace::Srgb,
        rgba,
    )
    .map_err(|error| format!("{:?}", error))
}

fn project_path(relative: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../examples/fabric")
        .join(relative)
}

/// Copy the caller-owned target into a host staging buffer and read it back.
fn copy_target_to_pixels(
    device: &wgpu::Device,
    queue: &wgpu::Queue,
    texture: &wgpu::Texture,
) -> Result<Vec<[u8; 4]>, String> {
    // A 320-pixel RGBA row is 1280 bytes, already a 256-byte multiple.
    let bytes_per_row = (TARGET_WIDTH * 4).div_ceil(256) * 256;
    let staging = device.create_buffer(&wgpu::BufferDescriptor {
        label: Some("animator native host readback"),
        size: u64::from(bytes_per_row) * u64::from(TARGET_HEIGHT),
        usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
        mapped_at_creation: false,
    });
    let mut encoder = device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
        label: Some("animator native host readback"),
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
                rows_per_image: Some(TARGET_HEIGHT),
            },
        },
        wgpu::Extent3d {
            width: TARGET_WIDTH,
            height: TARGET_HEIGHT,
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
        .map_err(|error| format!("poll readback: {error}"))?;
    receiver
        .recv()
        .map_err(|error| format!("map callback: {error}"))?
        .map_err(|error| format!("map readback: {error}"))?;
    let mapped = staging
        .slice(..)
        .get_mapped_range()
        .map_err(|error| format!("mapped range: {error}"))?;
    let pixels = mapped
        .chunks_exact(bytes_per_row as usize)
        .take(TARGET_HEIGHT as usize)
        .flat_map(|row| {
            row[..(TARGET_WIDTH as usize) * 4]
                .as_chunks::<4>()
                .0
                .iter()
                .map(|pixel| [pixel[0], pixel[1], pixel[2], pixel[3]])
                .collect::<Vec<_>>()
        })
        .collect();
    drop(mapped);
    staging.unmap();
    Ok(pixels)
}

fn metal_instance() -> wgpu::Instance {
    let mut descriptor = wgpu::InstanceDescriptor::new_without_display_handle();
    descriptor.backends = wgpu::Backends::METAL;
    wgpu::Instance::new(descriptor)
}

fn is_covered(pixel: [u8; 4]) -> bool {
    pixel != CLEAR_RGBA8
}

/// The example cloth's light palette family (cream) at any blend result.
fn is_bright(pixel: [u8; 4]) -> bool {
    pixel != CLEAR_RGBA8 && pixel[3] > 200 && pixel[0] > 150 && pixel[1] > 150 && pixel[2] > 120
}

/// The example cloth's dark palette family (navy) at any blend result.
fn is_dark(pixel: [u8; 4]) -> bool {
    pixel != CLEAR_RGBA8 && pixel[3] > 200 && pixel[0] < 90 && pixel[1] < 90 && pixel[2] < 120
}

fn count(
    pixels: &[[u8; 4]],
    columns: std::ops::Range<usize>,
    predicate: impl Fn([u8; 4]) -> bool,
) -> usize {
    let size = TARGET_WIDTH as usize;
    let rows = TARGET_HEIGHT as usize;
    columns
        .flat_map(|x| (0..rows).map(move |y| x_of(x, y, size)))
        .filter(|index| predicate(pixels[*index]))
        .count()
}

/// Pixels that differ between the two instance halves, compared per row.
fn differing_halves(pixels: &[[u8; 4]], size: usize) -> usize {
    let half = size / 2;
    (0..TARGET_HEIGHT as usize)
        .flat_map(|y| (0..half).map(move |x| (x, y)))
        .filter(|(x, y)| pixels[x_of(*x, *y, size)] != pixels[x_of(half + *x, *y, size)])
        .count()
}

fn x_of(x: usize, y: usize, size: usize) -> usize {
    y * size + x
}

fn blend_index(mode: BlendMode) -> usize {
    match mode {
        BlendMode::Normal => 0,
        BlendMode::Additive => 1,
        BlendMode::Multiply => 2,
        BlendMode::Screen => 3,
    }
}

fn blend_mode(index: usize) -> BlendMode {
    match index {
        0 => BlendMode::Normal,
        1 => BlendMode::Additive,
        2 => BlendMode::Multiply,
        _ => BlendMode::Screen,
    }
}

fn ensure(condition: bool, message: impl Into<String>) -> Result<(), String> {
    if condition {
        Ok(())
    } else {
        Err(message.into())
    }
}

/// Drive one wgpu future to completion on this thread, without a runtime.
fn pollster<F: std::future::Future>(future: F) -> F::Output {
    use std::pin::pin;
    use std::sync::{Arc, Condvar};
    use std::task::{Context, Poll, Wake, Waker};

    struct Parker {
        ready: Mutex<bool>,
        signal: Condvar,
    }
    impl Wake for Parker {
        fn wake(self: Arc<Self>) {
            self.wake_by_ref();
        }
        fn wake_by_ref(self: &Arc<Self>) {
            *self.ready.lock().expect("parker lock") = true;
            self.signal.notify_one();
        }
    }

    let mut future = pin!(future);
    let parker = Arc::new(Parker {
        ready: Mutex::new(false),
        signal: Condvar::new(),
    });
    let waker = Waker::from(Arc::clone(&parker));
    let mut context = Context::from_waker(&waker);
    loop {
        match future.as_mut().poll(&mut context) {
            Poll::Ready(value) => return value,
            Poll::Pending => {
                let mut ready = parker.ready.lock().expect("parker lock");
                while !*ready {
                    ready = parker.signal.wait(ready).expect("parker wait");
                }
                *ready = false;
            }
        }
    }
}
