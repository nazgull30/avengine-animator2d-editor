//! An isolated Android host for the animator renderer.
//!
//! This crate lives outside the animator Cargo workspace and consumes the
//! published `schema`, `runtime` and `render` crates the way an unrelated
//! engine would: it parses a real project document, samples a real clip,
//! decodes the project's own image, uploads it, prepares frames and records
//! them into a pass it owns. It creates one `wgpu` instance, adapter and
//! device, owns the colour target and the submission, and reads the pixels
//! back over a real mapping so every claim below is about bytes the device
//! produced. There is no React, no Node, no browser and no window in the path,
//! and the renderer keeps no device, pass or submission of its own.
//!
//! The host is built for `armv7-linux-androideabi` with the Android NDK and is
//! run from an `adb shell` process on a physical device. It selects exactly one
//! backend per run: Vulkan or GLES. A run that cannot open a Vulkan adapter
//! reports that as an adapter error instead of falling back silently, because a
//! Vulkan 1.1 driver claim is not evidence that this process opened a Vulkan
//! device.
//!
//! Three passes are recorded from the same project and the same decoded image:
//!
//! - the opaque pass draws two real clips side by side into one caller-owned
//!   target, which proves meshes, quads, texture sampling, the clear operation
//!   and per-instance presentation;
//! - the alpha pass sets one slot's straight-alpha tint to `0.5` and loads a
//!   transparent clear, so premultiplied alpha can only be right if the tint,
//!   the blend state and the readback all carry alpha;
//! - the clip pass attaches one `SlotRangeMask` to the cloth slot in the loaded
//!   document (the file is untouched) and checks that the masked-away region
//!   really becomes background.
//!
//! Each pass also records wall-clock time for preparation, submission plus
//! readback, and the process resident set at three points, because a 32-bit
//! Android process has both a latency and a memory budget.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use avengine_animator_render::{
    BatchKey, BatchTexture, DrawKind, DrawList, Frame, GpuAtlas, HostBatches,
    MESH_VERTEX_ATTRIBUTES, MESH_VERTEX_BYTES, MESH_WGSL, MeshUniforms, PreparedFrame,
    Presentation, QuadInstance, RenderResources, SPRITE_WGSL, SpriteUniforms, TargetFormat,
    TextureColorSpace, TextureImage, batch_texture_inputs, blend_state, check_adapter,
    downlevel_limits, placeholder_texel,
};
use avengine_animator_runtime::SampleRequest;
use avengine_animator_schema::{AnimDocument, BlendMode, SlotRange, SlotRangeMask, Vec2};

/// Colour-target width in pixels: two disjoint 160-pixel instance halves.
pub const TARGET_WIDTH: u32 = 320;

/// Colour-target height in pixels.
pub const TARGET_HEIGHT: u32 = 160;

/// Opaque clear colour the host loads its caller-owned pass with, as RGBA8.
pub const OPAQUE_CLEAR_RGBA8: [u8; 4] = [10, 13, 18, 255];

/// Opaque clear colour the host loads its caller-owned pass with.
pub const OPAQUE_CLEAR: wgpu::Color = wgpu::Color {
    r: 10.0 / 255.0,
    g: 13.0 / 255.0,
    b: 18.0 / 255.0,
    a: 1.0,
};

/// Transparent clear colour the alpha pass loads, so source alpha survives into
/// the readback instead of being composited over an opaque destination.
pub const TRANSPARENT_CLEAR: wgpu::Color = wgpu::Color {
    r: 0.0,
    g: 0.0,
    b: 0.0,
    a: 0.0,
};

/// Presentation scale for one instance inside its 160-pixel half.
const INSTANCE_SCALE: f64 = 0.4;

/// Presentation origin of the left instance in target pixels.
const LEFT_ORIGIN_PX: [f64; 2] = [80.0, 100.0];

/// Presentation origin of the right instance in target pixels.
const RIGHT_ORIGIN_PX: [f64; 2] = [240.0, 100.0];

/// Project path relative to the repository root, kept in the receipt.
pub const PROJECT: &str = "examples/fabric";

/// Slot whose straight-alpha tint the alpha pass halves.
const ALPHA_SLOT: &str = "cloth";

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

/// Which backend one run forces.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Backend {
    /// Vulkan only; no fallback to GLES.
    Vulkan,
    /// OpenGL ES only; no fallback to Vulkan.
    Gles,
}

impl Backend {
    /// The single backend bit this run enables on the instance.
    #[must_use]
    pub fn wgpu(self) -> wgpu::Backends {
        match self {
            Self::Vulkan => wgpu::Backends::VULKAN,
            Self::Gles => wgpu::Backends::GL,
        }
    }

    /// Parse the command-line spelling, which is also the receipt spelling.
    #[must_use]
    pub fn parse(name: &str) -> Option<Self> {
        match name {
            "vulkan" => Some(Self::Vulkan),
            "gles" => Some(Self::Gles),
            _ => None,
        }
    }

    /// Lowercase name for reports and command lines.
    #[must_use]
    pub fn name(self) -> &'static str {
        match self {
            Self::Vulkan => "vulkan",
            Self::Gles => "gles",
        }
    }
}

/// Wall-clock milliseconds for one phase, best and median over the passes.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Timings {
    /// Frame preparation: sampling, draw list and GPU buffers.
    pub prepare_ms: [f64; 2],
    /// Submission plus the mapped readback.
    pub render_ms: [f64; 2],
}

/// Metrics and evidence from one isolated host run.
#[derive(Clone, Debug)]
pub struct Report {
    /// Backend this run forced.
    pub backend: wgpu::Backends,
    /// Renderer adapter name, for example `Mali-G71`.
    pub adapter: String,
    /// Backend the adapter itself reports.
    pub adapter_backend: String,
    /// Adapter driver description.
    pub driver: String,
    /// Adapter driver info, a second, shorter description when present.
    pub driver_info: String,
    /// Adapter device type.
    pub device_type: String,
    /// Adapters this backend enumerated before the request.
    pub adapters: Vec<String>,
    /// Whether the renderer's mobile limit baseline accepts the adapter.
    pub baseline: Result<(), String>,
    /// Adapter texture dimension of dimension 2, the one limit the draw list
    /// actually consumes.
    pub max_texture_2d: u32,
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
    /// Covered pixels in the left and right halves of the opaque pass.
    pub coverage: [usize; 2],
    /// Pixels matching the example cloth's light palette family per half.
    pub bright: [usize; 2],
    /// Pixels matching the example cloth's dark palette family per half.
    pub dark: [usize; 2],
    /// Pixels that differ between the two halves.
    pub differing_pixels: usize,
    /// Pixel count of the target.
    pub pixels: usize,
    /// Whether a repeat render of the same prepared frames is byte identical.
    pub repeat_identical: bool,
    /// Pixels whose alpha is strictly between transparent and opaque.
    pub alpha_partial: usize,
    /// Pixels that stayed fully opaque in the alpha pass.
    pub alpha_opaque: usize,
    /// Whether every partial-alpha pixel respects `rgb <= a` premultiplication.
    pub alpha_premultiplied: bool,
    /// Covered pixels in the opaque pass before the clip mask.
    pub mask_base: usize,
    /// Covered pixels in the same half after the clip mask.
    pub mask_clipped: usize,
    /// Whether the masked-away rectangle became background in the readback.
    pub mask_region_cleared: bool,
    /// Uploads the cache recorded.
    pub uploads: u64,
    /// Textures resident after the upload.
    pub live: u64,
    /// Receive-side timing of preparation and submission.
    pub timings: Timings,
    /// Process resident set in KiB before any device was created.
    pub rss_before_kib: u64,
    /// Process resident set in KiB after the texture upload.
    pub rss_uploaded_kib: u64,
    /// Process resident set in KiB after every pass and readback.
    pub rss_after_kib: u64,
}

impl Report {
    /// Human-readable evidence, one fact per line.
    #[must_use]
    pub fn summary(&self) -> String {
        let baseline = match &self.baseline {
            Ok(()) => "accepted".to_owned(),
            Err(shortfall) => format!("rejected: {shortfall}"),
        };
        [
            format!("backend: {}", backend_name(self.backend)),
            format!("adapter: {}", self.adapter),
            format!("adapter-backend: {}", self.adapter_backend),
            format!("driver: {}", self.driver),
            format!("driver-info: {}", self.driver_info),
            format!("device-type: {}", self.device_type),
            format!("adapters: {}", self.adapters.join(" | ")),
            format!("baseline: {baseline}"),
            format!("max-texture-2d: {}", self.max_texture_2d),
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
                "instances-differ: {} of {} pixels",
                self.differing_pixels, self.pixels
            ),
            format!("repeat-identical: {}", self.repeat_identical),
            format!(
                "alpha: {} partial, {} opaque, premultiplied {}",
                self.alpha_partial, self.alpha_opaque, self.alpha_premultiplied
            ),
            format!(
                "clip-mask: {} covered before, {} after, region cleared {}",
                self.mask_base, self.mask_clipped, self.mask_region_cleared
            ),
            format!("textures: {} uploads, {} resident", self.uploads, self.live),
            format!(
                "timing-ms: prepare {:.2} best / {:.2} median, render {:.2} best / {:.2} median",
                self.timings.prepare_ms[0],
                self.timings.prepare_ms[1],
                self.timings.render_ms[0],
                self.timings.render_ms[1]
            ),
            format!(
                "rss-kib: {} before, {} uploaded, {} after",
                self.rss_before_kib, self.rss_uploaded_kib, self.rss_after_kib
            ),
        ]
        .join("\n")
    }
}

/// Frames and measurements that the three passes share.
struct Fixture {
    image: TextureImage,
    frames: Vec<PreparedFrame>,
    lists: Vec<DrawList>,
    alpha_frames: Vec<PreparedFrame>,
    mask_frames: Vec<PreparedFrame>,
}

impl Fixture {
    fn load(host: &DeviceHost, project: &Path) -> Result<Self, String> {
        let document = load_document(project)?;
        let image = load_image(project)?;
        let (lists, frames) = instance_frames(&document, host)?;

        let mut alpha_document = document.clone();
        // Slot tints are a schema v7 feature; the loaded example declares v2.
        alpha_document.schema_version = 7;
        set_slot_alpha(&mut alpha_document, ALPHA_SLOT, 0.5)?;
        alpha_document
            .validate()
            .map_err(|error| format!("validate alpha document: {error}"))?;
        let (_, alpha_frames) = instance_frames(&alpha_document, host)?;

        let mask_document = masked_document(&document)?;
        let (_, mask_frames) = instance_frames(&mask_document, host)?;

        Ok(Self {
            image,
            frames,
            lists,
            alpha_frames,
            mask_frames,
        })
    }
}

/// Run the isolated host end to end on one forced backend and verify every
/// measured claim.
///
/// Returns an error that starts with `no adapter` when the forced backend
/// enumerates nothing, so a caller can report an adapter error separately from
/// a failed pixel expectation.
///
/// # Errors
///
/// Returns a description of the first failed step: adapter or device creation,
/// document or image loading, frame preparation, readback, or a pixel
/// expectation.
pub fn verify(backend: Backend, project: &Path, iterations: usize) -> Result<Report, String> {
    let rss_before_kib = resident_kib();
    let instance = backend_instance(backend);
    let adapters = pollster(async { instance.enumerate_adapters(backend.wgpu()).await })
        .into_iter()
        .map(|adapter| describe_adapter(&adapter))
        .collect::<Vec<_>>();

    let host = DeviceHost::new(&instance, backend)?;
    let info = host.adapter.clone();
    let baseline = check_adapter(&host.adapter_limits, host.adapter_features)
        .map_err(|error| format!("{error}"));

    let fixture = Fixture::load(&host, project)?;
    let mut resources = RenderResources::new(1);
    resources.load(&host.device, &host.queue, [&fixture.image]);
    let loaded = resources.stats();
    ensure(loaded.live == 1, "the project has one resident texture")?;
    ensure(loaded.uploads == 1, "one asset uploads once")?;
    let rss_uploaded_kib = resident_kib();

    let first = host.render(&fixture.frames, &resources, OPAQUE_CLEAR)?;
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
        pixels[0] == OPAQUE_CLEAR_RGBA8 && pixels[pixels.len() - 1] == OPAQUE_CLEAR_RGBA8,
        "the host's opaque clear colour survives at both target corners",
    )?;
    let differing_pixels = differing_halves(pixels, size);
    ensure(
        differing_pixels > 200,
        format!("the two real clips differ, got {differing_pixels} differing pixels"),
    )?;

    let repeat = host.render(&fixture.frames, &resources, OPAQUE_CLEAR)?;
    ensure(
        repeat.pixels.as_slice() == pixels.as_slice(),
        "a repeat render of the same prepared frames is byte identical",
    )?;

    let alpha = host.render(&fixture.alpha_frames, &resources, TRANSPARENT_CLEAR)?;
    let alpha_partial = alpha
        .pixels
        .iter()
        .filter(|pixel| pixel[3] > 0 && pixel[3] < 255)
        .count();
    let alpha_opaque = alpha.pixels.iter().filter(|pixel| pixel[3] == 255).count();
    ensure(
        alpha_partial > 500,
        format!("a half-alpha tint produces partial alpha, got {alpha_partial} pixels"),
    )?;
    ensure(
        alpha.pixels.iter().all(|pixel| {
            pixel[3] == 255 || pixel[0].max(pixel[1]).max(pixel[2]) <= pixel[3].saturating_add(2)
        }),
        "every partial-alpha pixel carries premultiplied colour",
    )?;

    let masked = host.render(&fixture.mask_frames, &resources, OPAQUE_CLEAR)?;
    ensure(
        masked.draws.len() == draws.len(),
        "clipping keeps the batch count of the frame",
    )?;
    let mask_base = coverage[0];
    let mask_clipped = count(&masked.pixels, 0..half, is_covered);
    ensure(
        mask_clipped + 300 < mask_base && mask_clipped > 300,
        format!(
            "the clip mask removes part of the left instance, got {mask_clipped} covered pixels from {mask_base}"
        ),
    )?;
    let (mask_removed, mask_span) = masked_band(pixels, &masked.pixels, size);
    let mask_region_cleared = mask_removed > 300 && (12..=half).contains(&mask_span);
    ensure(
        mask_region_cleared,
        format!(
            "the clip mask clears the panel it covers, removed {mask_removed} pixels across {mask_span} columns"
        ),
    )?;

    let (timings, rss_after_kib) = measure(&host, &fixture.lists, &resources, iterations)?;

    Ok(Report {
        backend: backend.wgpu(),
        adapter: info.name,
        adapter_backend: format!("{:?}", info.backend),
        driver: info.driver,
        driver_info: info.driver_info,
        device_type: format!("{:?}", info.device_type),
        adapters,
        baseline,
        max_texture_2d: host.adapter_limits.max_texture_dimension_2d,
        target_px: [TARGET_WIDTH, TARGET_HEIGHT],
        project: PROJECT.to_owned(),
        instances: INSTANCES.map(|instance| format!("{}@{}s", instance.clip, instance.time_s)),
        draws: draws.len(),
        quad_batches,
        triangle_batches,
        coverage,
        bright,
        dark,
        differing_pixels,
        pixels: pixels.len(),
        repeat_identical: repeat.pixels.as_slice() == pixels.as_slice(),
        alpha_partial,
        alpha_opaque,
        alpha_premultiplied: true,
        mask_base,
        mask_clipped,
        mask_region_cleared,
        uploads: loaded.uploads,
        live: loaded.live as u64,
        timings,
        rss_before_kib,
        rss_uploaded_kib,
        rss_after_kib,
    })
}

/// Measure preparation and submission on the recorded draw lists.
fn measure(
    host: &DeviceHost,
    lists: &[DrawList],
    resources: &RenderResources,
    iterations: usize,
) -> Result<(Timings, u64), String> {
    let format = TargetFormat::new(wgpu::TextureFormat::Rgba8Unorm)
        .map_err(|error| format!("target format: {error}"))?;
    let mut prepare = Vec::new();
    let mut render = Vec::new();
    for _ in 0..iterations.max(1) {
        let start = Instant::now();
        let rebuilt = prepare_all(host, format, lists)?;
        prepare.push(start.elapsed());
        let start = Instant::now();
        host.render(&rebuilt, resources, OPAQUE_CLEAR)?;
        render.push(start.elapsed());
        drop(rebuilt);
    }
    Ok((
        Timings {
            prepare_ms: pair(&prepare),
            render_ms: pair(&render),
        },
        resident_kib(),
    ))
}

/// Prepare one frame per recorded draw list.
fn prepare_all(
    host: &DeviceHost,
    format: TargetFormat,
    lists: &[DrawList],
) -> Result<Vec<PreparedFrame>, String> {
    lists
        .iter()
        .map(|list| {
            PreparedFrame::prepare(&host.device, &host.queue, format, list)
                .map_err(|error| format!("prepare for timing: {error}"))
        })
        .collect()
}

/// Best and median of a duration sample, in milliseconds.
fn pair(samples: &[Duration]) -> [f64; 2] {
    let mut millis = samples
        .iter()
        .map(|sample| sample.as_secs_f64() * 1_000.0)
        .collect::<Vec<_>>();
    let best = millis.iter().copied().fold(f64::MAX, f64::min);
    millis.sort_by(|a, b| a.total_cmp(b));
    let median = millis[millis.len() / 2];
    [best, median]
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
    adapter_limits: wgpu::Limits,
    adapter_features: wgpu::Features,
    target: wgpu::Texture,
    target_view: wgpu::TextureView,
    sampler: wgpu::Sampler,
    pipelines: Pipelines,
    white: wgpu::TextureView,
}

impl DeviceHost {
    fn new(instance: &wgpu::Instance, backend: Backend) -> Result<Self, String> {
        let adapter = pollster(instance.request_adapter(&wgpu::RequestAdapterOptions {
            power_preference: wgpu::PowerPreference::HighPerformance,
            force_fallback_adapter: false,
            compatible_surface: None,
            ..Default::default()
        }))
        .map_err(|error| format!("no adapter: {} backend requested, {error}", backend.name()))?;
        let info = adapter.get_info();
        if !backend.wgpu().contains(info.backend.into()) {
            return Err(format!(
                "no adapter: {:?} backend requested, {:?} returned",
                backend.wgpu(),
                info.backend
            ));
        }
        let adapter_limits = adapter.limits();
        let adapter_features = adapter.features();
        let (device, queue) = pollster(adapter.request_device(&wgpu::DeviceDescriptor {
            label: Some("animator android host device"),
            required_features: wgpu::Features::empty(),
            required_limits: downlevel_limits(&adapter_limits),
            ..Default::default()
        }))
        .map_err(|error| format!("device request failed: {error}"))?;
        let target = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("animator android host target"),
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
            adapter_limits,
            adapter_features,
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
        clear: wgpu::Color,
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
                label: Some("animator android host encoder"),
            });
        {
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("animator android host pass"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &self.target_view,
                    resolve_target: None,
                    depth_slice: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(clear),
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
            label: Some("animator android host uniform layout"),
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
            label: Some("animator android host texture layout"),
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
            label: Some("animator android host pipeline layout"),
            bind_group_layouts: &[Some(&uniform_layout), Some(&texture_layout)],
            immediate_size: 0,
        });
        let sprite_shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("animator android host sprite shader"),
            source: wgpu::ShaderSource::Wgsl(SPRITE_WGSL.into()),
        });
        let mesh_shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("animator android host mesh shader"),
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
                "animator android host sprite pipeline",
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
                "animator android host mesh pipeline",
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
            label: Some("animator android host placeholder texel"),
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
            label: Some("animator android host uniform"),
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
            label: Some("animator android host uniform group"),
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
            label: Some("animator android host texture group"),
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
) -> Result<(Vec<DrawList>, Vec<PreparedFrame>), String> {
    let format = TargetFormat::new(wgpu::TextureFormat::Rgba8Unorm)
        .map_err(|error| format!("target format: {error}"))?;
    let skin = document
        .skins
        .first()
        .ok_or_else(|| "the project has no skin".to_owned())?
        .id
        .clone();
    let mut lists = Vec::new();
    let mut frames = Vec::new();
    for instance in INSTANCES {
        let request = SampleRequest::clip(instance.clip, skin.clone(), instance.time_s);
        let presentation = Presentation::new(
            document.units.pixels_per_unit,
            INSTANCE_SCALE,
            instance.origin_px,
            f64::from(TARGET_HEIGHT),
        );
        let frame = Frame::from_document(document, &request, presentation)
            .map_err(|error| format!("frame for {}: {error}", instance.clip))?;
        let prepared = PreparedFrame::prepare(&host.device, &host.queue, format, &frame.list)
            .map_err(|error| format!("prepare {}: {error}", instance.clip))?;
        lists.push(frame.list);
        frames.push(prepared);
    }
    Ok((lists, frames))
}

/// Half the straight-alpha tint of one slot, in memory only.
fn set_slot_alpha(document: &mut AnimDocument, slot: &str, alpha: f64) -> Result<(), String> {
    let slot = document
        .slots
        .iter_mut()
        .find(|candidate| candidate.id.as_str() == slot)
        .ok_or_else(|| format!("the project has no slot {slot}"))?;
    slot.tint.a = alpha;
    Ok(())
}

/// The loaded document with one slot range mask over the cloth slot.
///
/// The document is cloned and lifted to schema version 4 in memory only; no
/// file on the device or in the checkout changes. The rectangle is carried by
/// the cloth's own bone, counter-clockwise, and covers x in `-60..0` of the
/// panel in rig units, so the runtime clips one half of it. Which target
/// columns that becomes depends on the presentation transform, so the receipt
/// measures the removed pixels rather than assuming a side.
fn masked_document(document: &AnimDocument) -> Result<AnimDocument, String> {
    let mut masked = document.clone();
    masked.schema_version = 4;
    masked.slot_range_masks.push(SlotRangeMask {
        id: "host_clip".into(),
        name: "Host clip".to_owned(),
        bone: "anchor".into(),
        polygon: vec![
            Vec2::new(-60.0, 10.0),
            Vec2::new(-60.0, -160.0),
            Vec2::new(0.0, -160.0),
            Vec2::new(0.0, 10.0),
        ],
        range: SlotRange {
            first: "cloth".into(),
            last: "cloth".into(),
        },
        invert: false,
        clip_tracks: Vec::new(),
    });
    masked
        .validate()
        .map_err(|error| format!("validate the masked document: {error}"))?;
    Ok(masked)
}

/// The example project document, validated before any pixel is drawn.
fn load_document(project: &Path) -> Result<AnimDocument, String> {
    let path = project.join("animator.ron");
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
fn load_image(project: &Path) -> Result<TextureImage, String> {
    let path = project.join("parts/fabric.png");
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
    .map_err(|error| format!("{error:?}"))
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
        label: Some("animator android host readback"),
        size: u64::from(bytes_per_row) * u64::from(TARGET_HEIGHT),
        usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
        mapped_at_creation: false,
    });
    let mut encoder = device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
        label: Some("animator android host readback"),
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

fn backend_instance(backend: Backend) -> wgpu::Instance {
    let mut descriptor = wgpu::InstanceDescriptor::new_without_display_handle();
    descriptor.backends = backend.wgpu();
    wgpu::Instance::new(descriptor)
}

fn describe_adapter(adapter: &wgpu::Adapter) -> String {
    let info = adapter.get_info();
    format!(
        "{} [{} {}]",
        info.name,
        format!("{:?}", info.backend),
        match info.device_type {
            wgpu::DeviceType::IntegratedGpu => "integrated".to_owned(),
            wgpu::DeviceType::DiscreteGpu => "discrete".to_owned(),
            wgpu::DeviceType::VirtualGpu => "virtual".to_owned(),
            wgpu::DeviceType::Cpu => "cpu".to_owned(),
            wgpu::DeviceType::Other => "other".to_owned(),
        }
    )
}

/// Process resident set in KiB, or zero when the platform does not expose it.
///
/// Android and Linux both publish `/proc/self/statm`; the second field is the
/// resident page count and the page size is 4096 on every Android device this
/// host targets.
fn resident_kib() -> u64 {
    let Ok(statm) = std::fs::read_to_string("/proc/self/statm") else {
        return 0;
    };
    statm
        .split_whitespace()
        .nth(1)
        .and_then(|pages| pages.parse::<u64>().ok())
        .map(|pages| pages.saturating_mul(4))
        .unwrap_or(0)
}

/// The backend spelling used in the receipt.
#[must_use]
pub fn backend_name(backends: wgpu::Backends) -> String {
    match backends {
        wgpu::Backends::VULKAN => "vulkan".to_owned(),
        wgpu::Backends::GL => "gles".to_owned(),
        other => format!("{other:?}"),
    }
}

fn is_covered(pixel: [u8; 4]) -> bool {
    pixel != OPAQUE_CLEAR_RGBA8
}

/// The example cloth's light palette family (cream) at any blend result.
fn is_bright(pixel: [u8; 4]) -> bool {
    pixel != OPAQUE_CLEAR_RGBA8
        && pixel[3] > 200
        && pixel[0] > 150
        && pixel[1] > 150
        && pixel[2] > 120
}

/// The example cloth's dark palette family (navy) at any blend result.
fn is_dark(pixel: [u8; 4]) -> bool {
    pixel != OPAQUE_CLEAR_RGBA8
        && pixel[3] > 200
        && pixel[0] < 90
        && pixel[1] < 90
        && pixel[2] < 120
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

/// Where the clip mask removed coverage: pixel count and column span.
///
/// The mask covers one half of the cloth panel in rig units. The presentation
/// transform decides which target columns that is, so the receipt measures the
/// removed pixels instead of assuming a side: only the left instance half is
/// searched, the removed set must be large enough to be the panel rather than
/// an edge artefact, and its column span stays inside one half.
fn masked_band(base: &[[u8; 4]], masked: &[[u8; 4]], size: usize) -> (usize, usize) {
    let half = size / 2;
    let mut removed = 0;
    let mut min_x = usize::MAX;
    let mut max_x = 0;
    for y in 0..TARGET_HEIGHT as usize {
        for x in 0..half {
            let index = x_of(x, y, size);
            if base[index] != OPAQUE_CLEAR_RGBA8 && masked[index] == OPAQUE_CLEAR_RGBA8 {
                removed += 1;
                min_x = min_x.min(x);
                max_x = max_x.max(x);
            }
        }
    }
    let span = if removed == 0 { 0 } else { max_x - min_x + 1 };
    (removed, span)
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

/// The project directory of the checkout, for tests and the default CLI run.
#[must_use]
pub fn project_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .join(PROJECT)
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
