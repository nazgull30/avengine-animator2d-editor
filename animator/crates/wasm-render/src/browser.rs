//! The browser host and its narrow bindings.
//!
//! One [`BrowserRenderer`] owns one device, one colour target, the host
//! pipelines built from the renderer's published WGSL, the texture cache and the
//! prepared frames. It never owns the document format or the draw list: both
//! come from the shared Rust crates, and the bindings only translate numbers.

use std::cell::Cell;
use std::sync::{Arc, Mutex};

use avengine_animator_render::{
    BatchKey, BatchTexture, DrawKind, Frame, FramePlan, GpuAtlas, HostBatches,
    MESH_VERTEX_ATTRIBUTES, MESH_VERTEX_BYTES, MESH_WGSL, MeshUniforms, PreparedFrame,
    Presentation, QuadInstance, RenderResources, SPRITE_WGSL, SpriteUniforms, TargetFormat,
    TextureColorSpace, TextureImage, batch_texture_inputs, blend_state, placeholder_texel,
};
use avengine_animator_schema::{AnimDocument, BlendMode};
#[cfg(feature = "webgl")]
use std::sync::atomic::{AtomicBool, Ordering};
#[cfg(feature = "webgl")]
use wasm_bindgen::JsCast;
#[cfg(feature = "webgl")]
use wasm_bindgen::closure::Closure;
use wasm_bindgen::prelude::*;
use wasm_bindgen_futures::JsFuture;
use wgpu::{
    BindGroupLayoutDescriptor, BindGroupLayoutEntry, BindingType, BlendState, BufferBindingType,
    CompositeAlphaMode, SamplerBindingType, ShaderStages, TextureSampleType, TextureViewDimension,
};

use crate::recipe::{self, Evaluation, Instance};

/// Whether the browser exposes WebGPU to this module.
///
/// A browser without `navigator.gpu` never needs to fetch the module; the
/// harness asks this only after it has imported it, and Node returns `false`
/// instead of throwing.
#[wasm_bindgen]
pub fn webgpu_available() -> bool {
    let global = js_sys::global();
    let Ok(navigator) = js_sys::Reflect::get(&global, &JsValue::from_str("navigator")) else {
        return false;
    };
    if !navigator.is_object() {
        return false;
    }
    match js_sys::Reflect::get(&navigator, &JsValue::from_str("gpu")) {
        Ok(gpu) => !gpu.is_undefined() && !gpu.is_null(),
        Err(_) => false,
    }
}

/// Whether the browser exposes a WebGL2 canvas context to this module.
///
/// A canvas only reports WebGL2 after `getContext` initializes it, so the probe
/// creates a throwaway element. A package built without the `webgl` feature
/// answers `false`: it links no GL entry point.
#[wasm_bindgen]
pub fn webgl2_available() -> bool {
    #[cfg(feature = "webgl")]
    {
        let Some(document) = web_sys::window().and_then(|window| window.document()) else {
            return false;
        };
        let Ok(element) = document.create_element("canvas") else {
            return false;
        };
        let Ok(canvas) = element.dyn_into::<web_sys::HtmlCanvasElement>() else {
            return false;
        };
        matches!(canvas.get_context("webgl2"), Ok(Some(_)))
    }
    #[cfg(not(feature = "webgl"))]
    {
        false
    }
}

/// Integer receipt for one encoded frame.
///
/// Every value comes from the shared Rust draw list and frame plan. No mesh,
/// UV, index or tint data is part of the receipt, so the per-frame cost of the
/// binding is a handful of numbers in both directions.
#[wasm_bindgen]
#[derive(Clone, Copy, Debug, Default)]
pub struct FrameReceipt {
    items: u32,
    quads: u32,
    meshes: u32,
    mesh_vertices: u32,
    mesh_indices: u32,
    planned_draws: u32,
    time_s: f64,
}

#[wasm_bindgen]
impl FrameReceipt {
    /// Draw-list items in back-to-front order.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn items(&self) -> u32 {
        self.items
    }

    /// Items drawn as an axis-aligned quad.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn quads(&self) -> u32 {
        self.quads
    }

    /// Items drawn as a triangle mesh.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn meshes(&self) -> u32 {
        self.meshes
    }

    /// Triangle vertices across every mesh item.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn mesh_vertices(&self) -> u32 {
        self.mesh_vertices
    }

    /// Triangle indices across every mesh item.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn mesh_indices(&self) -> u32 {
        self.mesh_indices
    }

    /// Contiguous draws the host adapter will record for this frame.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn planned_draws(&self) -> u32 {
        self.planned_draws
    }

    /// Playhead time the frame was actually sampled at.
    ///
    /// A looping clip wraps inside the shared sampler, so this is the
    /// normalized time for the same single advance the editor made.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn time_s(&self) -> f64 {
        self.time_s
    }
}

/// Presentation numbers a host sets once per pane resize or camera change.
///
/// The document's `pixels_per_unit` is applied by [`BrowserRenderer::encode_plan_frame`];
/// `scale` here is the camera zoom times the device ratio, and the offset, the
/// frame height and the two mirror signs are presentation pixels.
#[derive(Clone, Copy, Debug, PartialEq)]
struct PaneView {
    scale: f64,
    offset_px: [f64; 2],
    frame_height: f64,
    mirror_x: bool,
    mirror_y: bool,
}

/// One browser host generation: device, target, pipelines and prepared frames.
#[wasm_bindgen]
pub struct BrowserRenderer {
    device: wgpu::Device,
    queue: wgpu::Queue,
    info: wgpu::AdapterInfo,
    width: u32,
    height: u32,
    instance: wgpu::Instance,
    adapter: wgpu::Adapter,
    /// Offscreen colour target, or `None` when this generation presents to a canvas.
    target: Option<wgpu::Texture>,
    target_view: Option<wgpu::TextureView>,
    /// Canvas surface, or `None` when this generation renders offscreen for readback.
    surface: Option<wgpu::Surface<'static>>,
    canvas: Option<web_sys::HtmlCanvasElement>,
    surface_format: wgpu::TextureFormat,
    /// Alpha mode the canvas surface was configured with, or `None` offscreen.
    surface_alpha: Option<wgpu::CompositeAlphaMode>,
    /// Latched by the canvas `webglcontextlost` listener: a generation whose
    /// context went away never presents again, restored or not.
    #[cfg(feature = "webgl")]
    context_lost: Option<Arc<AtomicBool>>,
    /// Canvas listeners, kept alive for this generation's lifetime and detached
    /// with it: a canvas outlives the renderer that watched it, so a listener
    /// left registered would call a freed wasm-bindgen closure.
    #[cfg(feature = "webgl")]
    context_listeners: Vec<CanvasListener>,
    /// Reason the browser reported the device lost, set once by the host callback.
    device_lost: Arc<Mutex<Option<String>>>,
    sampler: wgpu::Sampler,
    pipelines: HostPipelines,
    resources: RenderResources,
    images: Vec<TextureImage>,
    document: Option<AnimDocument>,
    /// Draft document a live gizmo drag presents, or `None` for the committed one.
    preview: Option<AnimDocument>,
    /// Active evaluation plan: skin, pose, primary clip and optional mix.
    plan: Option<Evaluation>,
    /// Host presentation for the next plan frame, or `None` for the recipe default.
    view: Option<PaneView>,
    frames: Vec<PreparedFrame>,
    /// Batches the last [`BrowserRenderer::draw`] recorded.
    batches: Cell<u32>,
    /// Textured batches the last [`BrowserRenderer::draw`] drew on the white
    /// placeholder because their asset was never uploaded.
    missing: Cell<u32>,
}

/// One canvas event listener: its event name, so [`Drop`] can detach it, and the
/// wasm-bindgen closure the browser calls.
#[cfg(feature = "webgl")]
type CanvasListener = (&'static str, Closure<dyn FnMut(web_sys::Event)>);

#[cfg(feature = "webgl")]
impl Drop for BrowserRenderer {
    /// Detach the canvas listeners before their closures are freed.
    ///
    /// The stage removes the canvas and frees the generation in that order, and
    /// dropping the surface makes the browser report a lost context. A listener
    /// still registered at that point would call a closure wasm-bindgen has
    /// already dropped, which it rejects as "closure invoked recursively or
    /// after being dropped" instead of presenting a frame.
    fn drop(&mut self) {
        let Some(canvas) = self.canvas.as_ref() else {
            return;
        };
        let target: &web_sys::EventTarget = canvas.as_ref();
        for (name, listener) in self.context_listeners.drain(..) {
            let _ =
                target.remove_event_listener_with_callback(name, listener.as_ref().unchecked_ref());
        }
    }
}

#[wasm_bindgen]
impl BrowserRenderer {
    /// Create the host device and colour target on the browser's WebGPU backend.
    ///
    /// # Errors
    ///
    /// Returns a message when the browser exposes no WebGPU adapter or the
    /// device request fails, so a caller can fall back explicitly instead of
    /// catching a panic.
    pub async fn create(width: u32, height: u32) -> Result<BrowserRenderer, JsError> {
        let host = request_host().await?;
        if width == 0 || height == 0 {
            return Err(JsError::new("target dimensions must be non-zero"));
        }
        let target = host.device.create_texture(&wgpu::TextureDescriptor {
            label: Some("animator browser host target"),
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
        let target_view = target.create_view(&wgpu::TextureViewDescriptor::default());
        Ok(Self::from_host(
            host,
            width,
            height,
            Some(target),
            Some(target_view),
            None,
            None,
            wgpu::TextureFormat::Rgba8Unorm,
        ))
    }

    /// Create an offscreen host on the browser's WebGL2 backend.
    ///
    /// This is the fallback generation for a browser without `navigator.gpu`:
    /// the same shared Rust frame, pipelines and readback, drawn by wgpu's GL
    /// backend. The adapter needs a WebGL2 context, so the host creates a
    /// detached canvas for it and keeps the offscreen colour target.
    ///
    /// # Errors
    ///
    /// Returns a message when the package was built without the `webgl`
    /// feature, the browser offers no WebGL2 context, or the device request
    /// fails. A browser with no WebGL2 at all is rejected before wgpu touches
    /// a canvas, so the caller gets a message instead of a backend trap.
    pub async fn create_webgl2(width: u32, height: u32) -> Result<BrowserRenderer, JsError> {
        #[cfg(feature = "webgl")]
        {
            if !webgl2_available() {
                return Err(JsError::new("the browser offers no WebGL2 context"));
            }
            if width == 0 || height == 0 {
                return Err(JsError::new("target dimensions must be non-zero"));
            }
            let host = request_webgl2_host(width, height).await?;
            let (target, target_view) = offscreen_target(&host.device, width, height);
            Ok(Self::from_host(
                host,
                width,
                height,
                Some(target),
                Some(target_view),
                None,
                None,
                wgpu::TextureFormat::Rgba8Unorm,
            ))
        }
        #[cfg(not(feature = "webgl"))]
        {
            let _ = (width, height);
            Err(JsError::new(
                "this package was built without the webgl feature",
            ))
        }
    }

    /// Create a host that presents every frame to an isolated `<canvas>`.
    ///
    /// The surface is created from the canvas first, so the pipelines are built
    /// for the format the browser actually offers and a canvas that cannot be
    /// configured reports a message instead of presenting nothing. No frame is
    /// read back: [`Self::draw`] records into the surface texture and presents
    /// it.
    ///
    /// # Errors
    ///
    /// Returns a message when the browser exposes no WebGPU adapter, the device
    /// request fails or the canvas reports no usable surface format.
    pub async fn create_for_canvas(
        canvas: web_sys::HtmlCanvasElement,
        width: u32,
        height: u32,
    ) -> Result<BrowserRenderer, JsError> {
        let host = request_host().await?;
        if width == 0 || height == 0 {
            return Err(JsError::new("canvas dimensions must be non-zero"));
        }
        let (surface, surface_format, surface_alpha) = configure_surface(
            wgpu::Backend::BrowserWebGpu,
            &host.instance,
            &host.device,
            &host.adapter,
            canvas.clone(),
            width,
            height,
        )?;
        let mut renderer = Self::from_host(
            host,
            width,
            height,
            None,
            None,
            Some(surface),
            Some(canvas),
            surface_format,
        );
        renderer.surface_alpha = Some(surface_alpha);
        Ok(renderer)
    }
    /// Create a host that presents every WebGL2 frame to the caller's `<canvas>`.
    ///
    /// This is the fallback presentation path: the same shared Rust frame,
    /// pipelines and texture cache as [`Self::create_for_canvas`], drawn by
    /// wgpu's GL backend straight into the canvas surface. A frame costs one
    /// submission and one present and never copies a pixel back, so
    /// [`Self::read_pixels`] refuses on this generation. The canvas keeps
    /// WebGL2 context listeners for the lifetime of the renderer, so
    /// [`Self::context_lost`] and [`Self::draw`] report a context loss instead
    /// of presenting into a dead surface.
    ///
    /// # Errors
    ///
    /// Returns a message when the package was built without the `webgl`
    /// feature, the canvas offers no WebGL2 context, the device request fails
    /// or the canvas reports no usable surface format.
    pub async fn create_webgl2_for_canvas(
        canvas: web_sys::HtmlCanvasElement,
        width: u32,
        height: u32,
    ) -> Result<BrowserRenderer, JsError> {
        #[cfg(feature = "webgl")]
        {
            // A page with no WebGL2 at all is rejected here, before wgpu asks a
            // canvas for a context and the backend traps.
            if !webgl2_available() {
                return Err(JsError::new("the browser offers no WebGL2 context"));
            }
            if width == 0 || height == 0 {
                return Err(JsError::new("canvas dimensions must be non-zero"));
            }
            canvas.set_width(width);
            canvas.set_height(height);
            let instance = gl_instance();
            let surface = instance
                .create_surface(wgpu::SurfaceTarget::Canvas(canvas.clone()))
                .map_err(|error| JsError::new(&format!("no WebGL2 canvas surface: {error}")))?;
            let host = request_gl_device(instance, &surface).await?;
            let (surface_format, surface_alpha) = configure_existing_surface(
                wgpu::Backend::Gl,
                &surface,
                &host.device,
                &host.adapter,
                width,
                height,
            )?;
            let mut renderer = Self::from_host(
                host,
                width,
                height,
                None,
                None,
                Some(surface),
                Some(canvas.clone()),
                surface_format,
            );
            renderer.surface_alpha = Some(surface_alpha);
            let (lost, listeners) = watch_context_loss(&canvas)?;
            renderer.context_lost = Some(lost);
            renderer.context_listeners = listeners;
            Ok(renderer)
        }
        #[cfg(not(feature = "webgl"))]
        {
            let _ = (canvas, width, height);
            Err(JsError::new(
                "this package was built without the webgl feature",
            ))
        }
    }

    fn from_host(
        host: HostDevice,
        width: u32,
        height: u32,
        target: Option<wgpu::Texture>,
        target_view: Option<wgpu::TextureView>,
        surface: Option<wgpu::Surface<'static>>,
        canvas: Option<web_sys::HtmlCanvasElement>,
        surface_format: wgpu::TextureFormat,
    ) -> Self {
        let sampler = GpuAtlas::sampler(&host.device);
        let pipelines = HostPipelines::new(&host.device, &host.queue, surface_format);
        Self {
            device: host.device,
            queue: host.queue,
            info: host.info,
            width,
            height,
            instance: host.instance,
            adapter: host.adapter,
            target,
            target_view,
            surface,
            canvas,
            surface_format,
            device_lost: host.lost,
            sampler,
            pipelines,
            resources: RenderResources::new(0),
            images: Vec::new(),
            document: None,
            preview: None,
            plan: None,
            view: None,
            frames: Vec::new(),
            surface_alpha: None,
            #[cfg(feature = "webgl")]
            context_lost: None,
            #[cfg(feature = "webgl")]
            context_listeners: Vec::new(),
            batches: Cell::new(0),
            missing: Cell::new(0),
        }
    }

    /// Adapter name the host received, for the receipt.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn adapter_name(&self) -> String {
        self.info.name.clone()
    }

    /// Backend the host selected, for the receipt.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn adapter_backend(&self) -> String {
        format!("{:?}", self.info.backend)
    }

    /// Adapter driver description, for the receipt.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn adapter_driver(&self) -> String {
        self.info.driver.clone()
    }

    /// Colour-target width in pixels.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn width(&self) -> u32 {
        self.width
    }

    /// Colour-target height in pixels.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn height(&self) -> u32 {
        self.height
    }

    /// The device's texture dimension limit, which bounds uploaded assets.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn max_texture_dimension(&self) -> u32 {
        self.device.limits().max_texture_dimension_2d
    }

    /// Parse and validate a project once; replaces the document and cache.
    ///
    /// # Errors
    ///
    /// Returns the schema parse or validation message at the unchanged state.
    pub fn load_ron(&mut self, source: &str) -> Result<(), JsError> {
        let document =
            AnimDocument::from_ron(source).map_err(|error| JsError::new(&error.to_string()))?;
        document
            .validate()
            .map_err(|error| JsError::new(&error.to_string()))?;
        self.frames.clear();
        self.images.clear();
        self.resources.clear();
        self.plan = None;
        self.preview = None;
        self.document = Some(document);
        Ok(())
    }

    /// Load a draft document a live gizmo drag presents.
    ///
    /// The committed document, its revision, the resident textures and the
    /// evaluation plan stay as they are: every preview frame is built from the
    /// draft, and [`Self::clear_preview`] returns the next frame to the
    /// committed document without a reload or a re-upload.
    ///
    /// # Errors
    ///
    /// Returns the schema parse or validation message at the unchanged draft.
    pub fn preview_ron(&mut self, source: &str) -> Result<(), JsError> {
        let document =
            AnimDocument::from_ron(source).map_err(|error| JsError::new(&error.to_string()))?;
        document
            .validate()
            .map_err(|error| JsError::new(&error.to_string()))?;
        self.preview = Some(document);
        Ok(())
    }

    /// Drop the draft document; the next frame presents the committed one.
    pub fn clear_preview(&mut self) {
        self.preview = None;
    }

    /// Whether a draft document is presenting instead of the committed one.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn previewing(&self) -> bool {
        self.preview.is_some()
    }

    /// Upload one decoded asset as straight-alpha RGBA8 bytes.
    ///
    /// The host decodes the image; the render crate never opens a file. Images
    /// are cached by asset id, so calling this twice replaces the id instead of
    /// uploading a second texture.
    ///
    /// # Errors
    ///
    /// Returns the renderer's texture validation message for an empty, oversized
    /// or wrong-length image.
    pub fn upload_texture(
        &mut self,
        asset: &str,
        width: u32,
        height: u32,
        rgba8: &[u8],
    ) -> Result<(), JsError> {
        let image = TextureImage::from_rgba8(
            asset,
            width,
            height,
            TextureColorSpace::Srgb,
            rgba8.to_vec(),
        )
        .map_err(|error| JsError::new(&format!("{error:?}")))?;
        match self
            .images
            .iter()
            .position(|existing| existing.asset() == image.asset())
        {
            Some(index) => self.images[index] = image,
            None => self.images.push(image),
        }
        self.resources
            .load(&self.device, &self.queue, self.images.iter());
        Ok(())
    }

    /// Textures resident for the loaded project.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn resident_textures(&self) -> u32 {
        self.resources.len() as u32
    }

    /// Textures the cache created for this project.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn texture_uploads(&self) -> u32 {
        self.resources.stats().uploads as u32
    }

    /// Prepared frames waiting for the next [`BrowserRenderer::draw`].
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn prepared_frames(&self) -> u32 {
        self.frames.len() as u32
    }

    /// Batches the last [`BrowserRenderer::draw`] recorded.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn last_batches(&self) -> u32 {
        self.batches.get()
    }

    /// Textured batches the last [`BrowserRenderer::draw`] drew on the host's
    /// placeholder texel because their asset was never uploaded.
    ///
    /// A missing artwork file is reported here instead of failing the frame, so
    /// a placeholder silhouette is visible in the receipt rather than silent.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn missing_texture_batches(&self) -> u32 {
        self.missing.get()
    }

    /// Sample one clip, build its shared Rust frame and prepare its buffers.
    ///
    /// The document is sampled with the shared runtime and the draw list is
    /// built by the shared renderer; only integer counts come back to
    /// JavaScript. `scale` and the origin are presentation numbers in pixels,
    /// exactly like the native host recipe.
    ///
    /// # Errors
    ///
    /// Returns the renderer's build or prepare message for a bad clip, time,
    /// presentation, mask or device.
    pub fn encode_frame(
        &mut self,
        clip: &str,
        time_s: f64,
        scale: f64,
        origin_x: f64,
        origin_y: f64,
    ) -> Result<FrameReceipt, JsError> {
        let document = self
            .document
            .as_ref()
            .ok_or_else(|| JsError::new("no document is loaded"))?;
        let instance = Instance {
            clip,
            time_s,
            origin_px: [origin_x, origin_y],
        };
        let frame = recipe::frame_with_presentation(document, instance, scale)
            .map_err(|error| JsError::new(&error))?;
        self.prepare_frame(frame)
    }

    /// Load the evaluation plan a playhead-only frame uses.
    ///
    /// The JSON is validated against the loaded document once per skin, pose,
    /// clip or mix edit, never per frame. A plan carries no time: every layer
    /// offset is relative to the playhead passed to [`Self::encode_plan_frame`].
    ///
    /// # Errors
    ///
    /// Returns a message for a malformed plan or an id absent from the
    /// document, leaving the previous plan and the document unchanged.
    pub fn set_plan(&mut self, plan: &str) -> Result<(), JsError> {
        let evaluation = {
            let document = self
                .document
                .as_ref()
                .ok_or_else(|| JsError::new("no document is loaded"))?;
            let parsed: Evaluation = serde_json::from_str(plan)
                .map_err(|error| JsError::new(&format!("evaluation plan: {error}")))?;
            parsed
                .validate(document)
                .map_err(|error| JsError::new(&error))?;
            parsed
        };
        self.plan = Some(evaluation);
        Ok(())
    }

    /// Drop the evaluation plan; the next plan frame reports an error.
    pub fn clear_plan(&mut self) {
        self.plan = None;
    }

    /// Set the pane presentation a plan frame is built with.
    ///
    /// `scale` is the camera zoom times the device ratio; the document's own
    /// `pixels_per_unit` is multiplied in by [`Self::encode_plan_frame`].
    /// `frame_height` is the canvas backing height, so the single Y flip lands
    /// on the same pixels the host draws into. The offset and mirror signs
    /// are device pixels, already derived from the shared camera transform, so a
    /// pointer picker that inverts the same numbers cannot drift from the frame.
    ///
    /// # Errors
    ///
    /// Returns a message for a non-finite or non-positive scale, a non-finite
    /// offset or a negative frame height.
    pub fn set_presentation(
        &mut self,
        scale: f64,
        origin_x: f64,
        origin_y: f64,
        frame_height: f64,
        mirror_x: bool,
        mirror_y: bool,
    ) -> Result<(), JsError> {
        if !scale.is_finite() || scale <= 0.0 {
            return Err(JsError::new("presentation scale must be positive"));
        }
        if !origin_x.is_finite() || !origin_y.is_finite() {
            return Err(JsError::new("presentation offset must be finite"));
        }
        if !frame_height.is_finite() || frame_height < 0.0 {
            return Err(JsError::new(
                "presentation frame height must be non-negative",
            ));
        }
        self.view = Some(PaneView {
            scale,
            offset_px: [origin_x, origin_y],
            frame_height,
            mirror_x,
            mirror_y,
        });
        Ok(())
    }

    /// Sample the loaded plan at one playhead time and prepare its buffers.
    ///
    /// This is the per-frame call the studio makes: only the time and the
    /// presentation numbers cross the boundary, while skin switching, setup
    /// pose, mixing, path animation and slot colours all come from the plan
    /// and the shared runtime sampler.
    ///
    /// # Errors
    ///
    /// Returns a message when no plan or document is loaded, and the shared
    /// renderer's own build or prepare message otherwise.
    pub fn encode_plan_frame(
        &mut self,
        time_s: f64,
        scale: f64,
        origin_x: f64,
        origin_y: f64,
    ) -> Result<FrameReceipt, JsError> {
        let document = self
            .preview
            .as_ref()
            .or(self.document.as_ref())
            .ok_or_else(|| JsError::new("no document is loaded"))?;
        let evaluation = self
            .plan
            .as_ref()
            .ok_or_else(|| JsError::new("no evaluation plan is loaded"))?;
        let presentation = match self.view {
            Some(view) => Presentation::new(
                document.units.pixels_per_unit,
                view.scale,
                view.offset_px,
                view.frame_height,
            )
            .with_mirroring(view.mirror_x, view.mirror_y),
            None => Presentation::new(
                document.units.pixels_per_unit,
                scale,
                [origin_x, origin_y],
                f64::from(recipe::TARGET_HEIGHT),
            ),
        };
        let frame = recipe::frame_at(document, evaluation, time_s, presentation)
            .map_err(|error| JsError::new(&error))?;
        self.prepare_frame(frame)
    }

    /// Prepare one already built shared frame into host buffers.
    ///
    /// Frame time and counts are the only values that leave Rust; no draw
    /// list, mesh vertex, UV, index or tint is serialized.
    fn prepare_frame(&mut self, frame: Frame) -> Result<FrameReceipt, JsError> {
        // The adapter recomputes this plan while preparing; the extra CPU pass is
        // what lets the receipt report the planned draws before the pass opens.
        let plan = FramePlan::from_draw_list(&frame.list)
            .map_err(|error| JsError::new(&error.to_string()))?;
        let format = TargetFormat::new(wgpu::TextureFormat::Rgba8Unorm)
            .map_err(|error| JsError::new(&error.to_string()))?;
        let prepared = PreparedFrame::prepare(&self.device, &self.queue, format, &frame.list)
            .map_err(|error| JsError::new(&error.to_string()))?;
        let counts = recipe::geometry_counts(&frame.list);
        self.frames.push(prepared);
        Ok(FrameReceipt {
            time_s: frame.time_s,
            items: counts.items,
            quads: counts.quads,
            meshes: counts.meshes,
            mesh_vertices: counts.mesh_vertices,
            mesh_indices: counts.mesh_indices,
            planned_draws: plan.draws.len() as u32,
        })
    }

    /// Record every prepared frame into one host-owned pass, then submit it.
    ///
    /// The host keeps the load operation, the viewport and the submission; the
    /// shared adapter only records geometry, pipelines and bind groups per batch.
    /// A canvas generation presents the submitted frame straight to the surface,
    /// so no pixel is copied back; an offscreen generation leaves the frame in
    /// the colour target for [`Self::read_pixels`].
    ///
    /// Returns `0` when the pass was submitted, `1` when the browser reported a
    /// lost or outdated surface, `2` on a present timeout, `3` when no canvas
    /// texture could be acquired, `4` when the device itself was lost, and `5`
    /// when the canvas reported a lost WebGL2 context. The caller can
    /// reconfigure an outdated surface with [`Self::recover_surface`], or fall
    /// back explicitly.
    pub fn draw(&mut self) -> u32 {
        if self.device_is_lost() {
            return 4;
        }
        if self.context_lost() {
            // A lost canvas context took the GL device and its resources with
            // it; presenting into it would be an error, so report it plainly.
            return 5;
        }
        let mut presented = None;
        let view = if let Some(surface) = self.surface.as_ref() {
            match surface.get_current_texture() {
                wgpu::CurrentSurfaceTexture::Success(frame)
                | wgpu::CurrentSurfaceTexture::Suboptimal(frame) => {
                    let view = frame
                        .texture
                        .create_view(&wgpu::TextureViewDescriptor::default());
                    presented = Some(frame);
                    view
                }
                wgpu::CurrentSurfaceTexture::Lost | wgpu::CurrentSurfaceTexture::Outdated => {
                    return 1;
                }
                wgpu::CurrentSurfaceTexture::Timeout => return 2,
                wgpu::CurrentSurfaceTexture::Occluded | wgpu::CurrentSurfaceTexture::Validation => {
                    return 3;
                }
            }
        } else if let Some(view) = self.target_view.as_ref() {
            view.clone()
        } else {
            return 3;
        };
        self.batches.set(0);
        self.missing.set(0);
        let target_px = [self.width as f32, self.height as f32];
        let host = BatchHost {
            device: &self.device,
            queue: &self.queue,
            pipelines: &self.pipelines,
            sampler: &self.sampler,
            resources: &self.resources,
            target_px,
            batches: &self.batches,
            missing: &self.missing,
        };
        let mut encoder = self
            .device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor {
                label: Some("animator browser host encoder"),
            });
        {
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("animator browser host pass"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &view,
                    resolve_target: None,
                    depth_slice: None,
                    ops: wgpu::Operations {
                        // A canvas surface clears premultiplied transparent black
                        // so editing guides sit behind the artwork; an offscreen
                        // target keeps the opaque stage colour an export expects.
                        load: wgpu::LoadOp::Clear(if self.surface.is_some() {
                            wgpu::Color::TRANSPARENT
                        } else {
                            wgpu::Color {
                                r: recipe::CLEAR[0],
                                g: recipe::CLEAR[1],
                                b: recipe::CLEAR[2],
                                a: recipe::CLEAR[3],
                            }
                        }),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
                multiview_mask: None,
            });
            for frame in &self.frames {
                frame.draw(&mut pass, &host);
            }
        }
        self.queue.submit([encoder.finish()]);
        if let Some(frame) = presented {
            self.queue.present(frame);
        }
        0
    }

    /// Whether this generation presents to a canvas rather than an offscreen target.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn presents_to_canvas(&self) -> bool {
        self.surface.is_some()
    }

    /// Surface format the canvas was configured with, for the receipt.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn surface_format(&self) -> String {
        format!("{:?}", self.surface_format)
    }

    /// Alpha mode the canvas surface presents with, or an empty string offscreen.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn canvas_alpha_mode(&self) -> String {
        self.surface_alpha
            .map_or_else(String::new, |alpha| format!("{alpha:?}"))
    }

    /// Whether this generation's canvas lost its WebGL2 context.
    ///
    /// The flag is latched: a restored context is still a dead device, because
    /// the loss took every GL resource with it. A generation that reports `true`
    /// is finished, and its owner creates a new renderer for the canvas.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn context_lost(&self) -> bool {
        #[cfg(feature = "webgl")]
        {
            return self
                .context_lost
                .as_ref()
                .is_some_and(|flag| flag.load(Ordering::Relaxed));
        }
        #[cfg(not(feature = "webgl"))]
        {
            false
        }
    }

    /// Whether the browser reported the device lost; set once by the host callback.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn device_is_lost(&self) -> bool {
        self.lost_message().is_some()
    }

    /// Reason the device was lost, or an empty string while it is alive.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn device_lost_message(&self) -> String {
        self.lost_message().unwrap_or_default()
    }

    fn lost_message(&self) -> Option<String> {
        self.device_lost.lock().ok().and_then(|slot| slot.clone())
    }

    /// Recreate the canvas surface after a lost or outdated one.
    ///
    /// Prepared frames, resident textures and the document are kept, so an
    /// outdated swap chain does not cost an upload or a document reload. A
    /// generation without a canvas keeps its offscreen target and reports
    /// `false`. A lost WebGL2 context is not recoverable in place: the GL device
    /// and every resource it holds went with the context, so the owner creates a
    /// new renderer on the same canvas after the browser restores it.
    ///
    /// # Errors
    ///
    /// Returns a message when the WebGL2 context was lost, the stored canvas is
    /// gone or the new surface cannot be configured.
    pub fn recover_surface(&mut self) -> Result<bool, JsError> {
        if self.context_lost() {
            return Err(JsError::new(
                "the WebGL2 context was lost; create a new renderer",
            ));
        }
        if self.device_is_lost() {
            return Err(JsError::new("the device is lost; create a new renderer"));
        }
        let Some(canvas) = self.canvas.clone() else {
            return Ok(false);
        };
        self.surface = None;
        let (surface, format, alpha) = configure_surface(
            self.info.backend,
            &self.instance,
            &self.device,
            &self.adapter,
            canvas,
            self.width,
            self.height,
        )?;
        if format != self.surface_format {
            self.surface_format = format;
            self.pipelines = HostPipelines::new(&self.device, &self.queue, format);
        }
        self.surface = Some(surface);
        self.surface_alpha = Some(alpha);
        Ok(true)
    }

    /// Resize the presentation target without touching the document or frames.
    ///
    /// # Errors
    ///
    /// Returns a message when a canvas surface cannot be reconfigured after the
    /// canvas changed size.
    pub fn resize(&mut self, width: u32, height: u32) -> Result<(), JsError> {
        if width == 0 || height == 0 {
            return Err(JsError::new("target dimensions must be non-zero"));
        }
        if width == self.width && height == self.height {
            return Ok(());
        }
        self.width = width;
        self.height = height;
        if let Some(canvas) = self.canvas.clone() {
            // The canvas backing store follows the requested size, so the
            // browser sizes the drawing buffer the surface presents into.
            canvas.set_width(width);
            canvas.set_height(height);
            self.surface = None;
            let (surface, format, alpha) = configure_surface(
                self.info.backend,
                &self.instance,
                &self.device,
                &self.adapter,
                canvas,
                width,
                height,
            )?;
            self.surface = Some(surface);
            self.surface_alpha = Some(alpha);
            if format != self.surface_format {
                self.surface_format = format;
                self.pipelines = HostPipelines::new(&self.device, &self.queue, format);
            }
        } else {
            let target = self.device.create_texture(&wgpu::TextureDescriptor {
                label: Some("animator browser host target"),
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
            self.target_view = Some(target.create_view(&wgpu::TextureViewDescriptor::default()));
            self.target = Some(target);
        }
        Ok(())
    }

    /// Drop every prepared frame, keeping the document and resident textures.
    pub fn clear_frames(&mut self) {
        self.frames.clear();
        self.batches.set(0);
    }

    /// Copy the host target back and return top-down RGBA8 bytes.
    ///
    /// The row padding the copy needs is removed, so the buffer is exactly
    /// `width * height * 4` bytes and a caller can index it without a stride.
    ///
    /// # Errors
    ///
    /// Returns a message when the staging buffer cannot be mapped.
    pub async fn read_pixels(&self) -> Result<Vec<u8>, JsError> {
        let Some(target) = self.target.as_ref() else {
            return Err(JsError::new(
                "this renderer presents to a canvas; read_pixels needs an offscreen target",
            ));
        };
        let unpadded = (self.width as usize) * 4;
        let bytes_per_row = unpadded.div_ceil(256) * 256;
        let staging = self.device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("animator browser host readback"),
            size: (bytes_per_row * self.height as usize) as u64,
            usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });
        let mut encoder = self
            .device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor {
                label: Some("animator browser host readback"),
            });
        encoder.copy_texture_to_buffer(
            wgpu::TexelCopyTextureInfo {
                texture: target,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            wgpu::TexelCopyBufferInfo {
                buffer: &staging,
                layout: wgpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(bytes_per_row as u32),
                    rows_per_image: Some(self.height),
                },
            },
            wgpu::Extent3d {
                width: self.width,
                height: self.height,
                depth_or_array_layers: 1,
            },
        );
        self.queue.submit([encoder.finish()]);

        let promise = js_sys::Promise::new(&mut |resolve, reject| {
            let resolve = resolve.clone();
            let reject = reject.clone();
            staging
                .slice(..)
                .map_async(wgpu::MapMode::Read, move |result| match result {
                    Ok(()) => {
                        let _ = resolve.call0(&JsValue::NULL);
                    }
                    Err(error) => {
                        let _ = reject.call1(
                            &JsValue::NULL,
                            &JsValue::from_str(&format!("map readback: {error}")),
                        );
                    }
                });
        });
        // The WebGPU backend resolves the mapping promise from its own event
        // loop. wgpu-core, which owns the GL backend, only invokes the mapping
        // callback during a device poll, so the GL generation waits here.
        if self.info.backend == wgpu::Backend::Gl {
            self.device
                .poll(wgpu::PollType::wait_indefinitely())
                .map_err(|error| JsError::new(&format!("readback poll: {error}")))?;
        }
        JsFuture::from(promise).await.map_err(|error| {
            JsError::new(&format!(
                "readback failed: {}",
                error.as_string().unwrap_or_else(|| "unknown".to_owned())
            ))
        })?;

        let mapped = staging
            .slice(..)
            .get_mapped_range()
            .map_err(|error| JsError::new(&format!("mapped range: {error}")))?;
        let mut pixels = Vec::with_capacity(unpadded * self.height as usize);
        for row in mapped.chunks_exact(bytes_per_row) {
            pixels.extend_from_slice(&row[..unpadded]);
        }
        drop(mapped);
        staging.unmap();
        Ok(pixels)
    }
}

/// One requested device generation and the loss sink its callback writes to.
struct HostDevice {
    instance: wgpu::Instance,
    adapter: wgpu::Adapter,
    info: wgpu::AdapterInfo,
    device: wgpu::Device,
    queue: wgpu::Queue,
    lost: Arc<Mutex<Option<String>>>,
}

/// Request the browser adapter and device, reporting a loss through the sink.
async fn request_host() -> Result<HostDevice, JsError> {
    if !webgpu_available() {
        return Err(JsError::new("navigator.gpu is unavailable"));
    }
    let mut descriptor = wgpu::InstanceDescriptor::new_without_display_handle();
    descriptor.backends = wgpu::Backends::BROWSER_WEBGPU;
    let instance = wgpu::Instance::new(descriptor);
    let adapter = instance
        .request_adapter(&wgpu::RequestAdapterOptions {
            power_preference: wgpu::PowerPreference::HighPerformance,
            force_fallback_adapter: false,
            compatible_surface: None,
            ..Default::default()
        })
        .await
        .map_err(|error| JsError::new(&format!("no WebGPU adapter: {error}")))?;
    let info = adapter.get_info();
    let (device, queue) = adapter
        .request_device(&wgpu::DeviceDescriptor {
            label: Some("animator browser host device"),
            required_features: wgpu::Features::empty(),
            required_limits: wgpu::Limits::downlevel_defaults(),
            ..Default::default()
        })
        .await
        .map_err(|error| JsError::new(&format!("device request failed: {error}")))?;
    let lost: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
    let sink = Arc::clone(&lost);
    device.set_device_lost_callback(move |reason, message| {
        if let Ok(mut slot) = sink.lock() {
            *slot = Some(format!("{message} ({reason:?})"));
        }
    });
    Ok(HostDevice {
        instance,
        adapter,
        info,
        device,
        queue,
        lost,
    })
}

/// The wgpu instance a WebGL2 generation runs on.
///
/// WebGL has no fences, so a `poll(Wait)` can only complete when the GL backend
/// treats the submission as finished once its commands are flushed. wgpu
/// documents this option as required for `poll(Wait)` on WebGL.
#[cfg(feature = "webgl")]
fn gl_instance() -> wgpu::Instance {
    let mut descriptor = wgpu::InstanceDescriptor::new_without_display_handle();
    descriptor.backends = wgpu::Backends::GL;
    descriptor.backend_options.gl.fence_behavior = wgpu::GlFenceBehavior::AutoFinish;
    wgpu::Instance::new(descriptor)
}

/// Watch a canvas for WebGL2 context loss.
///
/// The flag is shared with the renderer, so `draw` reports a loss instead of
/// presenting into a context that no longer exists. It is latched: a loss takes
/// the GL device and every resource it holds with it, so the generation that saw
/// one never presents again, and the browser restoring the context does not make
/// that dead generation usable. The owner reads [`BrowserRenderer::context_lost`]
/// and builds a new renderer instead.
///
/// Only the loss listens: a restore belongs to the generation the owner builds
/// next, and a listener that cleared this flag would advertise a dead device as
/// presenting. The closure comes back to the caller, which keeps it alive for as
/// long as the listener should fire and hands it to [`BrowserRenderer`], which
/// detaches it when it is dropped.
#[cfg(feature = "webgl")]
fn watch_context_loss(
    canvas: &web_sys::HtmlCanvasElement,
) -> Result<(Arc<AtomicBool>, Vec<CanvasListener>), JsError> {
    let lost = Arc::new(AtomicBool::new(false));
    let target: &web_sys::EventTarget = canvas.as_ref();
    let name = "webglcontextlost";
    let flag = Arc::clone(&lost);
    let listener = Closure::<dyn FnMut(web_sys::Event)>::new(move |event: web_sys::Event| {
        // The default action of a loss keeps the context dead; asking the
        // browser to restore it is what makes a replacement generation possible.
        event.prevent_default();
        flag.store(true, Ordering::Relaxed);
    });
    target
        .add_event_listener_with_callback(name, listener.as_ref().unchecked_ref())
        .map_err(|error| JsError::new(&format!("no canvas {name} listener: {error:?}")))?;
    Ok((lost, vec![(name, listener)]))
}

/// Request a WebGL2 device for a surface that already exists.
///
/// wgpu's web GL backend obtains the adapter from a canvas WebGL2 context, so the
/// caller creates the surface first; the adapter is requested with it as the
/// compatible surface, which keeps the device on the same canvas.
#[cfg(feature = "webgl")]
async fn request_gl_device(
    instance: wgpu::Instance,
    surface: &wgpu::Surface<'static>,
) -> Result<HostDevice, JsError> {
    let adapter = instance
        .request_adapter(&wgpu::RequestAdapterOptions {
            power_preference: wgpu::PowerPreference::HighPerformance,
            force_fallback_adapter: false,
            compatible_surface: Some(surface),
            ..Default::default()
        })
        .await
        .map_err(|error| JsError::new(&format!("no WebGL2 adapter: {error}")))?;
    let info = adapter.get_info();
    let (device, queue) = adapter
        .request_device(&wgpu::DeviceDescriptor {
            label: Some("animator browser host WebGL2 device"),
            required_features: wgpu::Features::empty(),
            // The documented WebGL2 envelope; a larger request is rejected.
            required_limits: wgpu::Limits::downlevel_webgl2_defaults(),
            ..Default::default()
        })
        .await
        .map_err(|error| JsError::new(&format!("WebGL2 device request failed: {error}")))?;
    let lost: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
    let sink = Arc::clone(&lost);
    device.set_device_lost_callback(move |reason, message| {
        if let Ok(mut slot) = sink.lock() {
            *slot = Some(format!("{message} ({reason:?})"));
        }
    });
    Ok(HostDevice {
        instance,
        adapter,
        info,
        device,
        queue,
        lost,
    })
}

/// Request a WebGL2 device for an offscreen target.
///
/// The GL backend needs a WebGL2 context before it exposes an adapter, so this
/// creates a detached canvas and its surface, then drops the surface: only the
/// adapter needed it, and the colour target stays an offscreen texture, so
/// `read_pixels` works exactly as on WebGPU.
#[cfg(feature = "webgl")]
async fn request_webgl2_host(width: u32, height: u32) -> Result<HostDevice, JsError> {
    let document = web_sys::window()
        .and_then(|window| window.document())
        .ok_or_else(|| JsError::new("the browser exposes no document"))?;
    let element = document
        .create_element("canvas")
        .map_err(|error| JsError::new(&format!("no canvas element: {error:?}")))?;
    let canvas = element
        .dyn_into::<web_sys::HtmlCanvasElement>()
        .map_err(|_| JsError::new("created element is not a canvas"))?;
    canvas.set_width(width);
    canvas.set_height(height);
    let instance = gl_instance();
    let adapter_surface = instance
        .create_surface(wgpu::SurfaceTarget::Canvas(canvas))
        .map_err(|error| JsError::new(&format!("no WebGL2 surface: {error}")))?;
    let host = request_gl_device(instance, &adapter_surface).await?;
    drop(adapter_surface);
    Ok(host)
}

/// Create the offscreen colour target and its view for a host generation.
#[cfg(feature = "webgl")]
fn offscreen_target(
    device: &wgpu::Device,
    width: u32,
    height: u32,
) -> (wgpu::Texture, wgpu::TextureView) {
    let target = device.create_texture(&wgpu::TextureDescriptor {
        label: Some("animator browser host target"),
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
    let view = target.create_view(&wgpu::TextureViewDescriptor::default());
    (target, view)
}

/// Build and configure a canvas surface, choosing a format the browser offers.
fn configure_surface(
    backend: wgpu::Backend,
    instance: &wgpu::Instance,
    device: &wgpu::Device,
    adapter: &wgpu::Adapter,
    canvas: web_sys::HtmlCanvasElement,
    width: u32,
    height: u32,
) -> Result<
    (
        wgpu::Surface<'static>,
        wgpu::TextureFormat,
        CompositeAlphaMode,
    ),
    JsError,
> {
    let surface = instance
        .create_surface(wgpu::SurfaceTarget::Canvas(canvas))
        .map_err(|error| JsError::new(&format!("no canvas surface: {error}")))?;
    let (format, alpha) =
        configure_existing_surface(backend, &surface, device, adapter, width, height)?;
    Ok((surface, format, alpha))
}

/// Alpha mode to configure a canvas surface with, from what it offers.
///
/// Premultiplied alpha keeps the layer the editor draws behind the artwork -
/// reference media, onion skins, the grid and the world axes - composited by the
/// page through the cleared pixels. The WebGPU canvas presents that way by
/// default, but wgpu's web backend advertises only `Opaque` for it while still
/// accepting `PreMultiplied` when the surface is configured, so the WebGPU
/// generation asks for it directly instead of trusting the list.
///
/// A GL canvas is different: asking it for a mode the backend does not support
/// traps the wasm host instead of returning an error, and its reported `Opaque`
/// mode still composites the cleared alpha, so the first reported mode is used
/// there. `None` means the surface offered none.
fn surface_alpha_mode(
    backend: wgpu::Backend,
    modes: &[CompositeAlphaMode],
) -> Option<CompositeAlphaMode> {
    if backend == wgpu::Backend::Gl {
        return modes.first().copied();
    }
    Some(CompositeAlphaMode::PreMultiplied)
}

/// Configure a surface that already exists and report what it presents with.
///
/// The format and alpha mode are chosen from the capabilities the browser
/// reports for this exact canvas, so the caller's pipelines and the receipt
/// describe the surface the browser will composite.
fn configure_existing_surface(
    backend: wgpu::Backend,
    surface: &wgpu::Surface<'_>,
    device: &wgpu::Device,
    adapter: &wgpu::Adapter,
    width: u32,
    height: u32,
) -> Result<(wgpu::TextureFormat, CompositeAlphaMode), JsError> {
    let capabilities = surface.get_capabilities(adapter);
    // Prefer a non-srgb format the canvas offers, so the shader output is
    // presented without an extra conversion the shared pipelines do not model.
    let format = capabilities
        .formats
        .iter()
        .copied()
        .find(|format| !format.is_srgb())
        .or_else(|| capabilities.formats.first().copied())
        .ok_or_else(|| JsError::new("canvas reports no surface format"))?;
    let mut config = surface
        .get_default_config(adapter, width, height)
        .ok_or_else(|| JsError::new("canvas reports no default surface configuration"))?;
    config.format = format;
    config.present_mode = wgpu::PresentMode::Fifo;
    // A transparent canvas lets the editor draw reference guides, the grid and
    // the world axes behind the artwork: the page composites the cleared alpha.
    // The backend decides how that mode is chosen; see `surface_alpha_mode`.
    let alpha = surface_alpha_mode(backend, &capabilities.alpha_modes)
        .ok_or_else(|| JsError::new("canvas reports no surface alpha mode"))?;
    config.alpha_mode = alpha;
    surface.configure(device, &config);
    Ok((format, alpha))
}

/// Host-owned pipelines built from the renderer's published shader text.
struct HostPipelines {
    uniform_layout: wgpu::BindGroupLayout,
    texture_layout: wgpu::BindGroupLayout,
    sprite: [wgpu::RenderPipeline; 4],
    mesh: [wgpu::RenderPipeline; 4],
    white: wgpu::TextureView,
}

impl HostPipelines {
    fn new(device: &wgpu::Device, queue: &wgpu::Queue, format: wgpu::TextureFormat) -> Self {
        let uniform_layout = device.create_bind_group_layout(&BindGroupLayoutDescriptor {
            label: Some("animator browser host uniform layout"),
            entries: &[BindGroupLayoutEntry {
                binding: 0,
                visibility: ShaderStages::VERTEX_FRAGMENT,
                ty: BindingType::Buffer {
                    ty: BufferBindingType::Uniform,
                    has_dynamic_offset: false,
                    min_binding_size: None,
                },
                count: None,
            }],
        });
        let texture_layout = device.create_bind_group_layout(&BindGroupLayoutDescriptor {
            label: Some("animator browser host texture layout"),
            entries: &[
                BindGroupLayoutEntry {
                    binding: 0,
                    visibility: ShaderStages::FRAGMENT,
                    ty: BindingType::Texture {
                        sample_type: TextureSampleType::Float { filterable: true },
                        view_dimension: TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                BindGroupLayoutEntry {
                    binding: 1,
                    visibility: ShaderStages::FRAGMENT,
                    ty: BindingType::Sampler(SamplerBindingType::Filtering),
                    count: None,
                },
            ],
        });
        let layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("animator browser host pipeline layout"),
            bind_group_layouts: &[Some(&uniform_layout), Some(&texture_layout)],
            immediate_size: 0,
        });
        let sprite_shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("animator browser host sprite shader"),
            source: wgpu::ShaderSource::Wgsl(SPRITE_WGSL.into()),
        });
        let mesh_shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("animator browser host mesh shader"),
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
                     blend: Option<BlendState>|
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
                        format,
                        blend,
                        write_mask: wgpu::ColorWrites::ALL,
                    })],
                }),
                multiview_mask: None,
                cache: None,
            })
        };
        let sprite: [wgpu::RenderPipeline; 4] = std::array::from_fn(|index| {
            build(
                "animator browser host sprite pipeline",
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
                blend_state(blend_mode(index)),
            )
        });
        let mesh: [wgpu::RenderPipeline; 4] = std::array::from_fn(|index| {
            build(
                "animator browser host mesh pipeline",
                &mesh_shader,
                "vs_mesh",
                "fs_mesh",
                &[Some(wgpu::VertexBufferLayout {
                    array_stride: MESH_VERTEX_BYTES as u64,
                    step_mode: wgpu::VertexStepMode::Vertex,
                    attributes: &mesh_attributes,
                })],
                blend_state(blend_mode(index)),
            )
        });
        let white = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("animator browser host placeholder texel"),
            size: wgpu::Extent3d {
                width: 1,
                height: 1,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format,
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
            &placeholder_texel(format),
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
        let white = white.create_view(&wgpu::TextureViewDescriptor::default());
        Self {
            uniform_layout,
            texture_layout,
            sprite,
            mesh,
            white,
        }
    }

    /// Upload one uniform and bind it, independent of `mapped_at_creation`
    /// support in the browser backend.
    fn uniform(&self, device: &wgpu::Device, queue: &wgpu::Queue, bytes: &[u8]) -> wgpu::BindGroup {
        let buffer = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("animator browser host uniform"),
            size: bytes.len() as u64,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        queue.write_buffer(&buffer, 0, bytes);
        device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("animator browser host uniform group"),
            layout: &self.uniform_layout,
            entries: &[wgpu::BindGroupEntry {
                binding: 0,
                resource: buffer.as_entire_binding(),
            }],
        })
    }

    /// Bind one texture and the host sampler.
    fn texture(
        &self,
        device: &wgpu::Device,
        view: &wgpu::TextureView,
        sampler: &wgpu::Sampler,
    ) -> wgpu::BindGroup {
        device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("animator browser host texture group"),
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
    queue: &'a wgpu::Queue,
    pipelines: &'a HostPipelines,
    sampler: &'a wgpu::Sampler,
    resources: &'a RenderResources,
    target_px: [f32; 2],
    batches: &'a Cell<u32>,
    missing: &'a Cell<u32>,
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
        self.batches.set(self.batches.get() + 1);
        let (view, inputs) = match &key.texture {
            Some(asset) => match self.resources.batch_texture(asset) {
                BatchTexture::Resident(texture) => (
                    texture.view(),
                    batch_texture_inputs(key.region, Some(texture.size())),
                ),
                // A document may name artwork this host never received: bind
                // the host's own placeholder texel and count the batch instead of
                // trapping the whole frame.
                BatchTexture::Missing(_) => {
                    self.missing.set(self.missing.get() + 1);
                    (
                        &self.pipelines.white,
                        batch_texture_inputs(key.region, None),
                    )
                }
            },
            None => (
                &self.pipelines.white,
                batch_texture_inputs(key.region, None),
            ),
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
        let uniform = self.pipelines.uniform(self.device, self.queue, &uniforms);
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
