//! A bounded, window-free native preview host for the animator renderer.
//!
//! The Node MCP server owns the document and sends one revision's JSON here.
//! This crate parses and validates that document with the shared schema, reads
//! only the textures the document names under one caller-chosen project root,
//! samples the requested times, draws them through the production
//! `avengine-animator-render` draw list and returns one PNG grid.
//!
//! The renderer still owns no device, queue, pass or submission: this host
//! chooses the backend, creates the adapter and device, builds the pipelines
//! from the published WGSL, records each cell and composites the grid. It never
//! opens the document file, never writes a project and never mutates the
//! caller's state.
//!
//! Bounds are part of the contract: 1..=12 samples, 64..=512 pixels per cell
//! side, 1..=6 columns, and therefore at most 12 * 512 * 512 sheet pixels.
//! Texture reads are confined to the canonical project root after symlink
//! resolution, so an unsafe relative path or a symlink escape is refused.

use std::collections::BTreeMap;
use std::io::{Cursor, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

use avengine_animator_render::{
    BatchKey, BatchTexture, BlendSupport, Camera, Capabilities, DrawKind, DrawList, Frame,
    GpuAtlas, HostBatches, MESH_VERTEX_ATTRIBUTES, MESH_VERTEX_BYTES, MESH_WGSL, MeshUniforms,
    PreparedFrame, QuadInstance, RenderResources, SPRITE_WGSL, SpriteUniforms, TargetFormat,
    TextureColorSpace, TextureImage, Viewport, batch_texture_inputs, blend_state, placeholder_texel,
};
use avengine_animator_runtime::SampleRequest;
use avengine_animator_schema::{AnimDocument, AssetId, BlendMode, ClipId, SkinId};
use serde::{Deserialize, Serialize};

/// Smallest accepted cell side in pixels.
pub const MIN_CELL_PX: u32 = 64;
/// Largest accepted cell side in pixels.
pub const MAX_CELL_PX: u32 = 512;
/// Largest accepted number of samples in one sheet.
pub const MAX_SAMPLES: usize = 12;
/// Largest accepted number of grid columns.
pub const MAX_COLUMNS: u32 = 6;
/// Largest accepted sheet pixel count, 12 cells of 512 x 512.
pub const MAX_SHEET_PIXELS: u64 = 12 * 512 * 512;
/// Largest accepted request body from the caller, 64 MiB.
pub const MAX_REQUEST_BYTES: u64 = 64 * 1024 * 1024;
/// Largest accepted PNG response, 32 MiB.
pub const MAX_PNG_BYTES: usize = 32 * 1024 * 1024;
/// Frame rate the `frames` argument is expressed in, matching the editor.
pub const TIMELINE_FPS: f64 = 24.0;

/// One native preview request from the MCP server.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct PreviewRequest {
    /// Canonical project directory the document's texture paths resolve under.
    pub project_root: String,
    /// The exact document JSON the private store holds at this revision.
    pub document: String,
    /// Optional clip id; absent samples the base pose.
    #[serde(default)]
    pub clip: Option<String>,
    /// Optional skin id; absent uses the document default.
    #[serde(default)]
    pub skin: Option<String>,
    /// One to twelve finite nonnegative sample times in seconds.
    pub times_s: Vec<f64>,
    /// Cell width in pixels, 64..=512.
    pub cell_width: u32,
    /// Cell height in pixels, 64..=512.
    pub cell_height: u32,
    /// Grid columns, 1..=6.
    pub columns: u32,
    /// Optional framing: `clip` (the default) fits the samples this request
    /// names, while `document` fits one camera over every clip of the
    /// document. Two rows of one comparison sheet pass `document`, so both
    /// rows keep one camera and one scale instead of fitting their own pose.
    #[serde(default)]
    pub framing: Option<String>,
}

/// One rendered PNG and the sheet dimensions that bound it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Preview {
    /// Sheet width in pixels.
    pub width: u32,
    /// Sheet height in pixels.
    pub height: u32,
    /// Encoded 8-bit RGBA PNG bytes.
    pub png: Vec<u8>,
}

/// Why a preview request was refused before or during rendering.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PreviewError {
    /// The request itself is outside the documented bounds.
    InvalidRequest(String),
    /// The document does not parse or does not validate.
    InvalidDocument(String),
    /// A texture path is unsafe, outside the project root or unreadable.
    UnsafeAsset(String),
    /// No adapter is available for the selected backend.
    Unavailable(String),
    /// The adapter, device, frame preparation or readback failed.
    Render(String),
}

impl PreviewError {
    /// Stable MCP-facing code for this failure.
    #[must_use]
    pub const fn code(&self) -> &'static str {
        match self {
            Self::InvalidRequest(_) => "invalid_argument",
            Self::InvalidDocument(_) => "invalid_document",
            Self::UnsafeAsset(_) => "unsafe_asset",
            Self::Unavailable(_) => "native_preview_unavailable",
            Self::Render(_) => "native_preview_failed",
        }
    }

    /// Human-readable detail with no host paths beyond the caller's root.
    #[must_use]
    pub fn message(&self) -> &str {
        match self {
            Self::InvalidRequest(message)
            | Self::InvalidDocument(message)
            | Self::UnsafeAsset(message)
            | Self::Unavailable(message)
            | Self::Render(message) => message,
        }
    }
}

impl std::fmt::Display for PreviewError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{}: {}", self.code(), self.message())
    }
}

/// Parse one request body from JSON, then render it with the default backend.
///
/// # Errors
///
/// Returns [`PreviewError`] for an oversized or malformed body, a document or
/// asset the schema rejects, a missing adapter or a render failure.
pub fn preview_from_json(input: &str) -> Result<Preview, PreviewError> {
    if input.len() as u64 > MAX_REQUEST_BYTES {
        return Err(PreviewError::InvalidRequest(format!(
            "request is longer than {MAX_REQUEST_BYTES} bytes"
        )));
    }
    let request: PreviewRequest = serde_json::from_str(input)
        .map_err(|error| PreviewError::InvalidRequest(format!("parse request: {error}")))?;
    preview(&request)
}

/// Render one validated request to an RGBA PNG grid.
///
/// # Errors
///
/// As [`preview_from_json`].
pub fn preview(request: &PreviewRequest) -> Result<Preview, PreviewError> {
    preview_with_backends(request, backend_from_env())
}

/// Render one validated request with an explicit backend family.
///
/// A host that wants to pin or probe a backend calls this instead of
/// [`preview`]; an empty mask is the deterministic "no adapter" case tests use.
///
/// # Errors
///
/// As [`preview_from_json`].
pub fn preview_with_backends(
    request: &PreviewRequest,
    backends: wgpu::Backends,
) -> Result<Preview, PreviewError> {
    validate_request(request)?;
    let document = AnimDocument::from_json(&request.document)
        .map_err(|error| PreviewError::InvalidDocument(format!("validate document: {error}")))?;
    let root = canonical_root(&request.project_root)?;
    let images = load_images(&root, &document)?;
    render(request, &document, &images, backends)
}

/// Parse a backend name from the trusted host configuration.
///
/// Unset keeps the measured Metal host; `primary` asks wgpu for its platform
/// default; `metal`, `vulkan`, `dx12`, `gl` and `gles` select one family.
#[must_use]
pub fn backend_from_env() -> wgpu::Backends {
    let raw = std::env::var("AVENGINE_ANIMATOR_NATIVE_PREVIEW_BACKEND").unwrap_or_default();
    match raw.trim().to_ascii_lowercase().as_str() {
        "" | "metal" => wgpu::Backends::METAL,
        "primary" => wgpu::Backends::PRIMARY,
        "vulkan" => wgpu::Backends::VULKAN,
        "dx12" => wgpu::Backends::DX12,
        "gl" | "gles" => wgpu::Backends::GL,
        other => {
            let _ = other;
            wgpu::Backends::METAL
        }
    }
}

/// Protocol revision answered by one capability probe.
pub const SIDECAR_PROTOCOL: u32 = 1;

/// Binary name discovery looks for when no override is configured.
pub const SIDECAR_NAME: &str = "avengine-animator-native-preview";

/// One adapter the configured backend family enumerates.
#[derive(Clone, Debug, Serialize)]
pub struct AdapterReport {
    /// Backend family that reported the adapter.
    pub backend: String,
    /// Adapter name as the driver reports it.
    pub name: String,
    /// Adapter class such as `integrated-gpu` or `discrete-gpu`.
    pub device_type: String,
}

/// The bounded request contract, repeated so a client can check its own inputs.
#[derive(Clone, Debug, Serialize)]
pub struct SidecarLimits {
    /// Largest accepted request body.
    pub max_request_bytes: u64,
    /// Largest accepted PNG response.
    pub max_png_bytes: usize,
    /// Smallest accepted cell side.
    pub min_cell_px: u32,
    /// Largest accepted cell side.
    pub max_cell_px: u32,
    /// Largest accepted number of samples.
    pub max_samples: usize,
    /// Largest accepted number of grid columns.
    pub max_columns: u32,
    /// Largest accepted sheet pixel count.
    pub max_sheet_pixels: u64,
    /// Frame rate the `frames` argument is expressed in.
    pub timeline_fps: f64,
}

/// Static bounds and live adapter availability for one trusted host probe.
#[derive(Clone, Debug, Serialize)]
pub struct SidecarCapabilities {
    /// Sidecar binary name discovery looks for.
    pub name: &'static str,
    /// Probe protocol revision.
    pub protocol: u32,
    /// Backend family this host is configured to use.
    pub backend: &'static str,
    /// Adapters the configured family enumerates without creating a device.
    pub adapters: Vec<AdapterReport>,
    /// The bounded request contract.
    pub limits: SidecarLimits,
    /// Accepted framing values.
    pub framings: [&'static str; 2],
    /// Encoded response format.
    pub png: &'static str,
}

/// The backend family name the host environment selects.
///
/// It mirrors [`backend_from_env`] so a probe can report the choice without
/// duplicating the parsing rules.
#[must_use]
pub fn configured_backend() -> &'static str {
    let raw = std::env::var("AVENGINE_ANIMATOR_NATIVE_PREVIEW_BACKEND").unwrap_or_default();
    match raw.trim().to_ascii_lowercase().as_str() {
        "primary" => "primary",
        "vulkan" => "vulkan",
        "dx12" => "dx12",
        "gl" | "gles" => "gl",
        _ => "metal",
    }
}

fn backend_name(backend: wgpu::Backend) -> String {
    match backend {
        wgpu::Backend::Metal => "metal",
        wgpu::Backend::Vulkan => "vulkan",
        wgpu::Backend::Dx12 => "dx12",
        wgpu::Backend::Gl => "gl",
        wgpu::Backend::BrowserWebGpu => "webgpu",
        _ => "other",
    }
    .to_owned()
}

fn device_type_name(device_type: wgpu::DeviceType) -> String {
    match device_type {
        wgpu::DeviceType::IntegratedGpu => "integrated-gpu",
        wgpu::DeviceType::DiscreteGpu => "discrete-gpu",
        wgpu::DeviceType::VirtualGpu => "virtual-gpu",
        wgpu::DeviceType::Cpu => "cpu",
        _ => "other",
    }
    .to_owned()
}

/// Probe the trusted host configuration without rendering or reading a project.
///
/// The adapters are enumerated without a device, so a host can report whether
/// a backend family resolves before asking for a render.
#[must_use]
pub fn probe_capabilities(backends: wgpu::Backends) -> SidecarCapabilities {
    let instance = instance(backends);
    let adapters = pollster(instance.enumerate_adapters(backends))
        .into_iter()
        .map(|adapter| {
            let info = adapter.get_info();
            AdapterReport {
                backend: backend_name(info.backend),
                name: info.name,
                device_type: device_type_name(info.device_type),
            }
        })
        .collect();
    SidecarCapabilities {
        name: SIDECAR_NAME,
        protocol: SIDECAR_PROTOCOL,
        backend: configured_backend(),
        adapters,
        limits: SidecarLimits {
            max_request_bytes: MAX_REQUEST_BYTES,
            max_png_bytes: MAX_PNG_BYTES,
            min_cell_px: MIN_CELL_PX,
            max_cell_px: MAX_CELL_PX,
            max_samples: MAX_SAMPLES,
            max_columns: MAX_COLUMNS,
            max_sheet_pixels: MAX_SHEET_PIXELS,
            timeline_fps: TIMELINE_FPS,
        },
        framings: ["clip", "document"],
        png: "8-bit RGBA",
    }
}

/// One capability probe body: exactly `{"capabilities": true}`.
#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct CapabilityProbe {
    capabilities: bool,
}

/// Parse one optional capability probe from a request body.
///
/// `Ok(None)` means the body is an ordinary preview request, including a body
/// this crate cannot parse; the render path reports that error itself. `Ok(Some(_))`
/// answers a probe. `Err` refuses a body that shaped a probe but asked for
/// something else.
///
/// # Errors
///
/// Returns [`PreviewError::InvalidRequest`] for an oversized body or a probe
/// that is not exactly `{"capabilities": true}`.
pub fn probe_from_json(input: &str) -> Result<Option<SidecarCapabilities>, PreviewError> {
    if input.len() as u64 > MAX_REQUEST_BYTES {
        return Err(PreviewError::InvalidRequest(format!(
            "request is longer than {MAX_REQUEST_BYTES} bytes"
        )));
    }
    let Ok(value) = serde_json::from_str::<serde_json::Value>(input) else {
        return Ok(None);
    };
    let Some(object) = value.as_object() else {
        return Ok(None);
    };
    if !object.contains_key("capabilities") {
        return Ok(None);
    }
    let probe: CapabilityProbe = serde_json::from_value(value).map_err(|error| {
        PreviewError::InvalidRequest(format!("parse capability probe: {error}"))
    })?;
    if !probe.capabilities {
        return Err(PreviewError::InvalidRequest(
            "capability probe needs capabilities: true".to_owned(),
        ));
    }
    Ok(Some(probe_capabilities(backend_from_env())))
}

fn validate_request(request: &PreviewRequest) -> Result<(), PreviewError> {
    if !(MIN_CELL_PX..=MAX_CELL_PX).contains(&request.cell_width) {
        return Err(PreviewError::InvalidRequest(format!(
            "cell_width must be {MIN_CELL_PX}..={MAX_CELL_PX}"
        )));
    }
    if !(MIN_CELL_PX..=MAX_CELL_PX).contains(&request.cell_height) {
        return Err(PreviewError::InvalidRequest(format!(
            "cell_height must be {MIN_CELL_PX}..={MAX_CELL_PX}"
        )));
    }
    if !(1..=MAX_COLUMNS).contains(&request.columns) {
        return Err(PreviewError::InvalidRequest(format!(
            "columns must be 1..={MAX_COLUMNS}"
        )));
    }
    if request.times_s.is_empty() || request.times_s.len() > MAX_SAMPLES {
        return Err(PreviewError::InvalidRequest(format!(
            "times_s must contain 1..={MAX_SAMPLES} times"
        )));
    }
    for time in &request.times_s {
        if !time.is_finite() || *time < 0.0 {
            return Err(PreviewError::InvalidRequest(
                "times_s must contain finite nonnegative numbers".to_owned(),
            ));
        }
    }
    if let Some(framing) = request.framing.as_deref()
        && framing != "clip"
        && framing != "document"
    {
        return Err(PreviewError::InvalidRequest(
            "framing must be clip or document".to_owned(),
        ));
    }
    let rows = (request.times_s.len() as u32).div_ceil(request.columns);
    let width = u64::from(request.columns) * u64::from(request.cell_width);
    let height = u64::from(rows) * u64::from(request.cell_height);
    if width * height > MAX_SHEET_PIXELS {
        return Err(PreviewError::InvalidRequest(format!(
            "sheet is {width}x{height}, above {MAX_SHEET_PIXELS} pixels"
        )));
    }
    Ok(())
}

fn canonical_root(value: &str) -> Result<PathBuf, PreviewError> {
    let root = std::fs::canonicalize(value)
        .map_err(|error| PreviewError::UnsafeAsset(format!("project root: {error}")))?;
    if !root.is_dir() {
        return Err(PreviewError::UnsafeAsset(
            "project root is not a directory".to_owned(),
        ));
    }
    Ok(root)
}

fn load_images(
    root: &Path,
    document: &AnimDocument,
) -> Result<BTreeMap<AssetId, TextureImage>, PreviewError> {
    let mut images = BTreeMap::new();
    for (asset, relative) in &document.textures {
        let path = safe_asset_path(root, relative)
            .map_err(|message| PreviewError::UnsafeAsset(format!("texture {asset}: {message}")))?;
        let (width, height, rgba) = read_texture(&path)?;
        let image =
            TextureImage::from_rgba8(asset.clone(), width, height, TextureColorSpace::Srgb, rgba)
                .map_err(|error| PreviewError::Render(format!("texture {asset}: {error:?}")))?;
        images.insert(asset.clone(), image);
    }
    Ok(images)
}

fn safe_asset_path(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let candidate = Path::new(relative);
    if candidate.is_absolute() {
        return Err("absolute texture paths are refused".to_owned());
    }
    let mut depth = 0_i32;
    for component in candidate.components() {
        match component {
            Component::Normal(_) => depth += 1,
            Component::CurDir => {}
            Component::ParentDir => {
                depth -= 1;
                if depth < 0 {
                    return Err("texture paths may not leave the project root".to_owned());
                }
            }
            Component::RootDir | Component::Prefix(_) => {
                return Err("absolute texture paths are refused".to_owned());
            }
        }
    }
    if depth == 0 {
        return Err("texture path names no file".to_owned());
    }
    let joined = root.join(candidate);
    let canonical = std::fs::canonicalize(&joined)
        .map_err(|error| format!("resolve {}: {error}", joined.display()))?;
    if !canonical.starts_with(root) {
        return Err("texture path resolves outside the project root".to_owned());
    }
    Ok(canonical)
}

fn read_texture(path: &Path) -> Result<(u32, u32, Vec<u8>), PreviewError> {
    if path.extension().and_then(|extension| extension.to_str()) == Some("webp") {
        read_webp(path)
    } else {
        read_png(path)
    }
}

fn read_webp(path: &Path) -> Result<(u32, u32, Vec<u8>), PreviewError> {
    let file = std::fs::File::open(path)
        .map_err(|error| PreviewError::UnsafeAsset(format!("open {}: {error}", path.display())))?;
    let mut bytes = Vec::new();
    file.take(avengine_animator_image::MAX_WEBP_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| PreviewError::UnsafeAsset(format!("read {}: {error}", path.display())))?;
    let image = avengine_animator_image::decode_webp(&bytes).map_err(|error| {
        PreviewError::UnsafeAsset(format!(
            "decode {}: {} ({})",
            path.display(),
            error,
            error.code()
        ))
    })?;
    Ok((image.width, image.height, image.rgba))
}
fn read_png(path: &Path) -> Result<(u32, u32, Vec<u8>), PreviewError> {
    let file = std::fs::File::open(path)
        .map_err(|error| PreviewError::UnsafeAsset(format!("open {}: {error}", path.display())))?;
    let mut decoder = png::Decoder::new(std::io::BufReader::new(file));
    decoder.set_transformations(
        png::Transformations::EXPAND | png::Transformations::ALPHA | png::Transformations::STRIP_16,
    );
    let mut reader = decoder.read_info().map_err(|error| {
        PreviewError::UnsafeAsset(format!("decode {}: {error}", path.display()))
    })?;
    let mut buffer = vec![0; reader.output_buffer_size().unwrap_or(0)];
    let info = reader.next_frame(&mut buffer).map_err(|error| {
        PreviewError::UnsafeAsset(format!("decode {}: {error}", path.display()))
    })?;
    buffer.truncate(info.buffer_size());
    if info.color_type != png::ColorType::Rgba || info.bit_depth != png::BitDepth::Eight {
        return Err(PreviewError::UnsafeAsset(format!(
            "{} decodes to {:?} {:?}, expected 8-bit RGBA",
            path.display(),
            info.color_type,
            info.bit_depth
        )));
    }
    Ok((info.width, info.height, buffer))
}

fn render(
    request: &PreviewRequest,
    document: &AnimDocument,
    images: &BTreeMap<AssetId, TextureImage>,
    backends: wgpu::Backends,
) -> Result<Preview, PreviewError> {
    let instance = instance(backends);
    let host = DeviceHost::new(&instance)?;
    let mut resources = RenderResources::new(1);
    resources.load(&host.device, &host.queue, images.values());

    let clip: Option<ClipId> = request
        .clip
        .clone()
        .map(ClipId::from)
        .or_else(|| document.clips.first().map(|clip| clip.id.clone()));
    let skin: SkinId = request
        .skin
        .clone()
        .map(SkinId::from)
        .unwrap_or_else(|| document.default_skin.clone());
    let camera = fitted_camera(document, &request.times_s, clip.as_ref(), &skin, request)?;
    let capabilities = Capabilities {
        blends: BlendSupport::ALL,
        max_texture_dimension_2d: avengine_animator_render::MAX_TEXTURE_DIMENSION,
    };

    let rows = (request.times_s.len() as u32).div_ceil(request.columns);
    let width = request.columns * request.cell_width;
    let height = rows * request.cell_height;
    let mut sheet = vec![0_u8; width as usize * height as usize * 4];
    for (index, time) in request.times_s.iter().enumerate() {
        let sample = SampleRequest {
            clip: clip.clone(),
            pose: None,
            skin: skin.clone(),
            time_s: *time,
        };
        let built = Frame::from_document_with_camera(document, &sample, camera)
            .map_err(|error| PreviewError::Render(format!("frame {time}: {error}")))?;
        built
            .list
            .validate(&capabilities)
            .map_err(|error| PreviewError::Render(format!("frame {time}: {error:?}")))?;
        let cell = host.capture(
            &built.list,
            &resources,
            request.cell_width,
            request.cell_height,
        )?;
        let column = index as u32 % request.columns;
        let row = index as u32 / request.columns;
        blit_cell(
            &mut sheet,
            width,
            &cell,
            request.cell_width,
            request.cell_height,
            column * request.cell_width,
            row * request.cell_height,
        );
    }
    let png = encode_png(width, height, &sheet)?;
    Ok(Preview { width, height, png })
}

/// Normalized phases probed in every clip for document-wide framing.
const SHARED_FRAMING_PHASES: [f64; 5] = [0.0, 0.25, 0.5, 0.75, 1.0];
/// Largest number of clips one document-wide framing probes.
const MAX_SHARED_FRAMING_CLIPS: usize = 6;

/// The clip and time pairs whose poses bound the camera.
///
/// `document` framing answers the same list for every request on one document,
/// because it never reads the requested clip or times: each clip contributes
/// the shared phase grid scaled into its own duration. Every other request
/// keeps the sampled times of its own clip.
fn landmark_samples(
    document: &AnimDocument,
    times: &[f64],
    clip: Option<&ClipId>,
    request: &PreviewRequest,
) -> Vec<(Option<ClipId>, f64)> {
    if request.framing.as_deref() != Some("document") {
        return times.iter().map(|time| (clip.cloned(), *time)).collect();
    }
    let mut probes = Vec::new();
    for probe_clip in document.clips.iter().take(MAX_SHARED_FRAMING_CLIPS) {
        let duration = if probe_clip.duration_s.is_finite() && probe_clip.duration_s > 0.0 {
            probe_clip.duration_s
        } else {
            0.0
        };
        for phase in SHARED_FRAMING_PHASES {
            probes.push((Some(probe_clip.id.clone()), duration * phase));
        }
    }
    probes
}

/// Fit one camera over the samples this request names, or over every clip.
///
/// With framing `document` the landmark set is the same for every request on
/// one document: each clip is probed at the shared phase grid, so two rows of a
/// comparison sheet cannot drift apart in camera or scale. Otherwise the
/// requested clip's own samples are fitted as before. One camera serves all
/// cells, keeping the poses inside a sheet comparable.
pub fn fitted_camera(
    document: &AnimDocument,
    times: &[f64],
    clip: Option<&ClipId>,
    skin: &SkinId,
    request: &PreviewRequest,
) -> Result<Camera, PreviewError> {
    let probe = Viewport::new(1.0, 1.0, 1.0)
        .map_err(|error| PreviewError::Render(format!("probe viewport: {error}")))?;
    let provisional = Camera::new(
        probe,
        avengine_animator_schema::Vec2::new(0.0, 0.0),
        [0.5, 0.5],
        1.0,
    )
    .map_err(|error| PreviewError::Render(format!("probe camera: {error}")))?;
    let mut min: Option<avengine_animator_schema::Vec2> = None;
    let mut max: Option<avengine_animator_schema::Vec2> = None;
    for (probe_clip, time) in landmark_samples(document, times, clip, request) {
        let sample = SampleRequest {
            clip: probe_clip,
            pose: None,
            skin: skin.clone(),
            time_s: time,
        };
        let built = Frame::from_document(document, &sample, provisional.presentation())
            .map_err(|error| PreviewError::Render(format!("probe frame {time}: {error}")))?;
        for item in &built.list.items {
            if let Some((item_min, item_max)) = item.geometry.bounds_px() {
                for point in [
                    [f64::from(item_min[0]), f64::from(item_min[1])],
                    [f64::from(item_max[0]), f64::from(item_max[1])],
                ] {
                    if let Some(world) = provisional.unproject(point) {
                        min = Some(match min {
                            Some(current) => avengine_animator_schema::Vec2::new(
                                current.x.min(world.x),
                                current.y.min(world.y),
                            ),
                            None => world,
                        });
                        max = Some(match max {
                            Some(current) => avengine_animator_schema::Vec2::new(
                                current.x.max(world.x),
                                current.y.max(world.y),
                            ),
                            None => world,
                        });
                    }
                }
            }
        }
    }
    let viewport = Viewport::new(
        f64::from(request.cell_width),
        f64::from(request.cell_height),
        1.0,
    )
    .map_err(|error| PreviewError::Render(format!("viewport: {error}")))?;
    let Some((min, max)) = min.zip(max) else {
        return Camera::new(
            viewport,
            avengine_animator_schema::Vec2::new(0.0, 0.0),
            [0.5, 0.5],
            1.0,
        )
        .map_err(|error| PreviewError::Render(format!("empty camera: {error}")));
    };
    let width = (max.x - min.x).max(0.000_001);
    let height = (max.y - min.y).max(0.000_001);
    let margin = 16.0;
    let zoom = ((f64::from(request.cell_width) - margin).max(1.0) / width)
        .min((f64::from(request.cell_height) - margin).max(1.0) / height);
    Camera::new(
        viewport,
        avengine_animator_schema::Vec2::new(min.x + width * 0.5, min.y + height * 0.5),
        [0.5, 0.5],
        if zoom.is_finite() && zoom > 0.0 {
            zoom
        } else {
            1.0
        },
    )
    .map_err(|error| PreviewError::Render(format!("camera: {error}")))
}

fn blit_cell(
    sheet: &mut [u8],
    sheet_width: u32,
    cell: &[u8],
    cell_width: u32,
    cell_height: u32,
    x: u32,
    y: u32,
) {
    let row_bytes = cell_width as usize * 4;
    for row in 0..cell_height as usize {
        let source = row * row_bytes;
        let target = ((y as usize + row) * sheet_width as usize + x as usize) * 4;
        sheet[target..target + row_bytes].copy_from_slice(&cell[source..source + row_bytes]);
    }
}

fn encode_png(width: u32, height: u32, rgba: &[u8]) -> Result<Vec<u8>, PreviewError> {
    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut out, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_compression(png::Compression::Balanced);
        let mut writer = encoder
            .write_header()
            .map_err(|error| PreviewError::Render(format!("png header: {error}")))?;
        writer
            .write_image_data(rgba)
            .map_err(|error| PreviewError::Render(format!("png data: {error}")))?;
    }
    if out.len() > MAX_PNG_BYTES {
        return Err(PreviewError::Render(format!(
            "png response is {} bytes, above {MAX_PNG_BYTES}",
            out.len()
        )));
    }
    Ok(out)
}

fn instance(backends: wgpu::Backends) -> wgpu::Instance {
    let mut descriptor = wgpu::InstanceDescriptor::new_without_display_handle();
    descriptor.backends = backends;
    wgpu::Instance::new(descriptor)
}

/// One host device generation: adapter, device, queue, pipelines and sampler.
struct DeviceHost {
    device: wgpu::Device,
    queue: wgpu::Queue,
    pipelines: Pipelines,
    sampler: wgpu::Sampler,
    white: wgpu::TextureView,
}

impl DeviceHost {
    fn new(instance: &wgpu::Instance) -> Result<Self, PreviewError> {
        let adapter = pollster(instance.request_adapter(&wgpu::RequestAdapterOptions {
            power_preference: wgpu::PowerPreference::HighPerformance,
            force_fallback_adapter: false,
            compatible_surface: None,
            ..Default::default()
        }))
        .map_err(|error| PreviewError::Unavailable(format!("no adapter: {error}")))?;
        let (device, queue) = pollster(adapter.request_device(&wgpu::DeviceDescriptor {
            label: Some("animator native preview device"),
            required_features: wgpu::Features::empty(),
            required_limits: wgpu::Limits::downlevel_defaults(),
            ..Default::default()
        }))
        .map_err(|error| PreviewError::Unavailable(format!("device request failed: {error}")))?;
        let pipelines = Pipelines::new(&device, &queue);
        let sampler = GpuAtlas::sampler(&device);
        let white = pipelines.white_view();
        Ok(Self {
            device,
            queue,
            pipelines,
            sampler,
            white,
        })
    }

    /// Render one draw list into a fresh host target and read it back as
    /// straight-alpha RGBA8 rows, top row first.
    fn capture(
        &self,
        list: &DrawList,
        resources: &RenderResources,
        width: u32,
        height: u32,
    ) -> Result<Vec<u8>, PreviewError> {
        let format = TargetFormat::new(wgpu::TextureFormat::Rgba8Unorm)
            .map_err(|error| PreviewError::Render(format!("target format: {error}")))?;
        let prepared = PreparedFrame::prepare(&self.device, &self.queue, format, list)
            .map_err(|error| PreviewError::Render(format!("prepare frame: {error}")))?;
        let texture = self.device.create_texture(&wgpu::TextureDescriptor {
            label: Some("animator native preview target"),
            size: wgpu::Extent3d {
                width,
                height,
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
        let draws = Mutex::new(Vec::new());
        let host = BatchHost {
            device: &self.device,
            pipelines: &self.pipelines,
            sampler: &self.sampler,
            resources,
            white: &self.white,
            target_px: [width as f32, height as f32],
            draws: &draws,
        };
        let mut encoder = self
            .device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor {
                label: Some("animator native preview encoder"),
            });
        {
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("animator native preview pass"),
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
        self.queue.submit([encoder.finish()]);
        copy_pixels(&self.device, &self.queue, &texture, width, height)
    }
}

fn copy_pixels(
    device: &wgpu::Device,
    queue: &wgpu::Queue,
    texture: &wgpu::Texture,
    width: u32,
    height: u32,
) -> Result<Vec<u8>, PreviewError> {
    let bytes_per_row = (width * 4).div_ceil(256) * 256;
    let staging = device.create_buffer(&wgpu::BufferDescriptor {
        label: Some("animator native preview readback"),
        size: u64::from(bytes_per_row) * u64::from(height),
        usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
        mapped_at_creation: false,
    });
    let mut encoder = device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
        label: Some("animator native preview readback"),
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
                rows_per_image: Some(height),
            },
        },
        wgpu::Extent3d {
            width,
            height,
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
        .map_err(|error| PreviewError::Render(format!("poll readback: {error}")))?;
    receiver
        .recv()
        .map_err(|error| PreviewError::Render(format!("map callback: {error}")))?
        .map_err(|error| PreviewError::Render(format!("map readback: {error}")))?;
    let mapped = staging
        .slice(..)
        .get_mapped_range()
        .map_err(|error| PreviewError::Render(format!("mapped range: {error}")))?;
    let row_bytes = (width as usize) * 4;
    let mut rgba = Vec::with_capacity(row_bytes * height as usize);
    for row in mapped
        .chunks_exact(bytes_per_row as usize)
        .take(height as usize)
    {
        for pixel in row[..row_bytes].as_chunks::<4>().0 {
            rgba.extend_from_slice(&unpremultiply(*pixel));
        }
    }
    drop(mapped);
    staging.unmap();
    Ok(rgba)
}

fn unpremultiply([r, g, b, a]: [u8; 4]) -> [u8; 4] {
    if a == 0 || a == 255 {
        return [r, g, b, a];
    }
    let alpha = u32::from(a);
    let straight = |value: u8| {
        let scaled = (u32::from(value) * 255 + alpha / 2) / alpha;
        u8::try_from(scaled.min(255)).unwrap_or(255)
    };
    [straight(r), straight(g), straight(b), a]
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
            label: Some("animator native preview uniform layout"),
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
            label: Some("animator native preview texture layout"),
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
            label: Some("animator native preview pipeline layout"),
            bind_group_layouts: &[Some(&uniform_layout), Some(&texture_layout)],
            immediate_size: 0,
        });
        let sprite_shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("animator native preview sprite shader"),
            source: wgpu::ShaderSource::Wgsl(SPRITE_WGSL.into()),
        });
        let mesh_shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("animator native preview mesh shader"),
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
                "animator native preview sprite pipeline",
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
                "animator native preview mesh pipeline",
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
            label: Some("animator native preview placeholder texel"),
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
            label: Some("animator native preview uniform"),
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
            label: Some("animator native preview uniform group"),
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
            label: Some("animator native preview texture group"),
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
                // A document may name artwork no host received; the shared
                // resolver reports it so the batch draws on the placeholder
                // instead of failing the frame.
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

/// Read a request from stdin, render it and write one PNG to stdout.
///
/// The process exits 0 with PNG bytes on success and 1 with a JSON error object
/// on stdout on failure. Diagnostics never go to stdout.
pub fn run_sidecar() -> std::process::ExitCode {
    let mut request = String::new();
    if let Err(error) = std::io::stdin()
        .take(MAX_REQUEST_BYTES + 1)
        .read_to_string(&mut request)
    {
        return fail(PreviewError::InvalidRequest(format!(
            "read request: {error}"
        )));
    }
    if request.len() as u64 > MAX_REQUEST_BYTES {
        return fail(PreviewError::InvalidRequest(format!(
            "request is longer than {MAX_REQUEST_BYTES} bytes"
        )));
    }
    match probe_from_json(&request) {
        Ok(Some(capabilities)) => {
            let body = serde_json::json!({ "ok": true, "capabilities": capabilities });
            let mut stdout = std::io::stdout().lock();
            if let Err(error) = writeln!(stdout, "{body}") {
                return fail(PreviewError::Render(format!("write capabilities: {error}")));
            }
            std::process::ExitCode::SUCCESS
        }
        Ok(None) => match preview_from_json(&request) {
            Ok(preview) => {
                let mut stdout = std::io::stdout().lock();
                if let Err(error) = stdout.write_all(&preview.png) {
                    return fail(PreviewError::Render(format!("write png: {error}")));
                }
                std::process::ExitCode::SUCCESS
            }
            Err(error) => fail(error),
        },
        Err(error) => fail(error),
    }
}

fn fail(error: PreviewError) -> std::process::ExitCode {
    let body = serde_json::json!({
        "ok": false,
        "error": { "code": error.code(), "message": error.message() },
    });
    let _ = writeln!(std::io::stdout(), "{body}");
    std::process::ExitCode::FAILURE
}

/// Decode one PNG buffer into 8-bit RGBA rows, for tests and receipt checks.
///
/// # Errors
///
/// Returns a description when the bytes are not an 8-bit RGBA PNG.
pub fn decode_png(bytes: &[u8]) -> Result<(u32, u32, Vec<u8>), String> {
    let mut decoder = png::Decoder::new(Cursor::new(bytes));
    decoder.set_transformations(
        png::Transformations::EXPAND | png::Transformations::ALPHA | png::Transformations::STRIP_16,
    );
    let mut reader = decoder.read_info().map_err(|error| error.to_string())?;
    let mut buffer = vec![0; reader.output_buffer_size().unwrap_or(0)];
    let info = reader
        .next_frame(&mut buffer)
        .map_err(|error| error.to_string())?;
    buffer.truncate(info.buffer_size());
    if info.color_type != png::ColorType::Rgba || info.bit_depth != png::BitDepth::Eight {
        return Err(format!(
            "PNG decodes to {:?} {:?}, expected 8-bit RGBA",
            info.color_type, info.bit_depth
        ));
    }
    Ok((info.width, info.height, buffer))
}
