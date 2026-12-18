//! Browser-renderer half of the aligned frame comparison.
//!
//! The editor is retiring its PixiJS stage, so this module keeps a durable,
//! renderer-neutral comparison that does not depend on Pixi, its captures or
//! its build. A committed case manifest names a project, a clip, frame times,
//! a frame size and one camera; the native host renders those cases on Metal
//! and writes the committed baseline fixture, and the browser harness
//! (`animator/crates/wasm-render/tests/browser_frame_parity.mjs`) renders the
//! same cases with the shared Rust frame through the WebGPU and WebGL2
//! packages. Both products are reduced with [`crate::metrics_of`] and compared
//! under the same per-case tolerances as the Pixi comparison.
//!
//! The comparison shares the browser host's opaque backdrop so both products
//! carry the same alpha, and it keeps two controls: a neighbouring frame of the
//! same clip must be rejected, and a camera panned by 1/50 of the frame must be
//! rejected. The baseline fixture is text; no image enters a commit.

use std::path::{Path, PathBuf};

use avengine_animator_render::{
    Camera, DrawList, Frame, Geometry, Presentation, RenderResources, Viewport,
};
use avengine_animator_runtime::SampleRequest;
use avengine_animator_schema::{AnimDocument, Vec2};
use serde_json::{Value, json};

use crate::{
    DeviceHost, Metrics, ParityCamera, Tolerance, load_document, load_images, metal_instance,
    metrics_of, reasons, write_png,
};

/// Opaque backdrop both products clear to, as straight RGBA8.
///
/// This is the browser host's own clear colour (`recipe::CLEAR_RGBA8`), so the
/// native baseline and the browser captures share one background and an
/// identical alpha channel.
pub const BACKDROP: [u8; 4] = [10, 13, 18, 255];

/// One comparison case read from the committed manifest.
#[derive(Clone, Debug)]
pub struct BrowserCase {
    /// Case id, also the tolerance-table key.
    pub id: String,
    /// Project directory relative to the repository root.
    pub project: String,
    /// Clip sampled at every frame time.
    pub clip: String,
    /// Frame width in pixels.
    pub width: u32,
    /// Frame height in pixels.
    pub height: u32,
    /// Whether the case also compares colour, not only geometry.
    pub colour: bool,
    /// Index relative to the first frame that the tolerance must reject.
    pub wrong_index: usize,
    /// Skin the case samples, resolved once from the committed manifest.
    pub skin: Option<String>,
    /// The one camera both products use, already fitted.
    pub camera: ParityCamera,
    /// The browser presentation numbers that camera resolves to.
    pub presentation: Option<(f64, [f64; 2], f64)>,
    /// Frame times in seconds, in ascending order.
    pub frames: Vec<f64>,
}

/// A case with the browser host's presentation numbers resolved from the
/// camera, so JavaScript never derives a viewport transform of its own.
#[derive(Clone, Debug)]
pub struct ResolvedCase {
    /// The manifest case.
    pub case: BrowserCase,
    /// Skin the evaluation plan samples.
    pub skin: String,
    /// Presentation scale the browser host multiplies by the document units.
    pub scale: f64,
    /// Presentation offset in pixels, before the single Y flip.
    pub origin_px: [f64; 2],
    /// Target height used for the Y flip.
    pub frame_height: f64,
    /// The camera's own presentation numbers, recorded for the report.
    pub camera_presentation: Presentation,
}

/// Native metrics of one case: every frame plus its alignment control.
#[derive(Clone, Debug)]
pub struct BaselineCase {
    /// Case id.
    pub id: String,
    /// Frame width in pixels.
    pub width: u32,
    /// Frame height in pixels.
    pub height: u32,
    /// Declared wrong-frame index.
    pub wrong_index: usize,
    /// One entry per committed frame time.
    pub frames: Vec<(f64, Metrics)>,
    /// The camera panned by a fixed part of the frame, metrics only.
    pub pan_control: (f64, Metrics),
}

/// The committed baseline fixture, independent of Pixi and of the browser.
#[derive(Clone, Debug)]
pub struct Baseline {
    /// Adapter the native baseline was rendered on.
    pub adapter: String,
    /// Backend the native baseline used.
    pub backend: String,
    /// Every case in manifest order.
    pub cases: Vec<BaselineCase>,
}

/// One compared browser frame.
#[derive(Clone, Debug)]
pub struct BrowserFrame {
    /// Case id.
    pub id: String,
    /// Clip time in seconds.
    pub time_s: f64,
    /// Native metrics from the fixture.
    pub native: Metrics,
    /// Browser metrics from the capture.
    pub browser: Metrics,
    /// Empty when the pair is inside the tolerance.
    pub reasons: Vec<String>,
    /// PNG the browser harness wrote, relative to the repository root.
    pub png: PathBuf,
}

/// The whole browser comparison against the committed baseline.
#[derive(Clone, Debug)]
pub struct BrowserReport {
    /// Browser package label, `webgpu` or `webgl2`.
    pub renderer: String,
    /// One entry per compared frame.
    pub frames: Vec<BrowserFrame>,
    /// Wrong-frame pairs the tolerance rejected, as `case: t vs t`.
    pub rejected: Vec<String>,
    /// Wrong-frame pairs the tolerance wrongly accepted.
    pub accepted_wrong: Vec<String>,
    /// Alignment controls the tolerance rejected.
    pub rejected_controls: Vec<String>,
    /// Alignment controls the tolerance wrongly accepted.
    pub accepted_controls: Vec<String>,
}

impl BrowserReport {
    /// Human-readable evidence, one fact per line.
    #[must_use]
    pub fn summary(&self) -> String {
        let mut lines = vec![
            format!(
                "browser frames against the native baseline ({})",
                self.renderer
            ),
            format!("frames: {} in {} cases", self.frames.len(), self.cases()),
        ];
        for frame in &self.frames {
            lines.push(format!(
                "{}@{:.3}s: coverage native {} vs browser {} ({}), mean {:?} vs {:?}{}",
                frame.id,
                frame.time_s,
                frame.native.coverage,
                frame.browser.coverage,
                100.0 * Tolerance::for_case(&frame.id).coverage,
                frame.native.mean,
                frame.browser.mean,
                if frame.reasons.is_empty() {
                    ""
                } else {
                    " OUTSIDE"
                }
            ));
        }
        lines.push(format!(
            "wrong-frame pairs rejected: {} of {}",
            self.rejected.len(),
            self.rejected.len() + self.accepted_wrong.len()
        ));
        lines.push(format!(
            "alignment controls rejected: {} of {}",
            self.rejected_controls.len(),
            self.rejected_controls.len() + self.accepted_controls.len()
        ));
        lines.join("\n")
    }

    fn cases(&self) -> usize {
        let mut ids: Vec<&str> = self.frames.iter().map(|frame| frame.id.as_str()).collect();
        ids.dedup();
        ids.len()
    }
}

/// Read the committed case manifest.
///
/// # Errors
///
/// Returns a description when the file is unreadable or malformed, because a
/// malformed manifest is a harness bug rather than a skipped run.
pub fn load_cases(path: &Path) -> Result<Vec<BrowserCase>, String> {
    let text = std::fs::read_to_string(path)
        .map_err(|error| format!("read {}: {error}", path.display()))?;
    let root: Value = serde_json::from_str(&text)
        .map_err(|error| format!("parse {}: {error}", path.display()))?;
    let entries = root
        .get("cases")
        .and_then(Value::as_array)
        .ok_or_else(|| format!("{} has no cases array", path.display()))?;
    let mut cases = Vec::with_capacity(entries.len());
    for entry in entries {
        let id = string(entry, "id")?;
        let frames = entry
            .get("frames")
            .and_then(Value::as_array)
            .ok_or_else(|| format!("case {id}: frames must be an array"))?
            .iter()
            .map(|value| {
                value
                    .as_f64()
                    .ok_or_else(|| format!("case {id}: every frame time must be a number"))
            })
            .collect::<Result<Vec<f64>, String>>()?;
        if frames.is_empty() {
            return Err(format!("case {id}: at least one frame time is required"));
        }
        // A manifest without cameras is the input of the deliberate fit step;
        // a committed manifest always carries the fitted numbers.
        let camera = entry.get("camera").cloned().unwrap_or(Value::Null);
        let presentation = entry.get("presentation").and_then(|value| {
            Some((
                value.get("scale")?.as_f64()?,
                [
                    value.get("origin_x")?.as_f64()?,
                    value.get("origin_y")?.as_f64()?,
                ],
                value.get("frame_height")?.as_f64()?,
            ))
        });
        cases.push(BrowserCase {
            id,
            project: string(entry, "project")?,
            skin: entry
                .get("skin")
                .and_then(Value::as_str)
                .map(ToString::to_string),
            presentation,
            clip: string(entry, "clip")?,
            width: u32::try_from(number(entry, "width")? as i64)
                .map_err(|_| "width must be a positive integer".to_owned())?,
            height: u32::try_from(number(entry, "height")? as i64)
                .map_err(|_| "height must be a positive integer".to_owned())?,
            colour: entry.get("colour").and_then(Value::as_bool).unwrap_or(true),
            wrong_index: usize::try_from(
                entry
                    .get("wrong_index")
                    .and_then(Value::as_u64)
                    .unwrap_or(1),
            )
            .unwrap_or(1),
            camera: ParityCamera {
                zoom: camera.get("zoom").and_then(Value::as_f64).unwrap_or(1.0),
                center_x: camera
                    .get("center_x")
                    .and_then(Value::as_f64)
                    .unwrap_or(0.0),
                center_y: camera
                    .get("center_y")
                    .and_then(Value::as_f64)
                    .unwrap_or(0.0),
            },
            frames,
        });
    }
    Ok(cases)
}

fn string(value: &Value, key: &str) -> Result<String, String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(ToString::to_string)
        .ok_or_else(|| format!("case field {key} must be a string"))
}

fn number(value: &Value, key: &str) -> Result<f64, String> {
    value
        .get(key)
        .and_then(Value::as_f64)
        .ok_or_else(|| format!("case field {key} must be a number"))
}

/// Editor padding around a fitted frame, keyed to the shorter side.
#[must_use]
pub fn padding_for(width: u32, height: u32) -> f64 {
    f64::from(width.min(height).div_ceil(32).max(8))
}

fn document_of(repo_root: &Path, case: &BrowserCase) -> Result<AnimDocument, String> {
    load_document(&repo_root.join(&case.project))
}

/// Presentation numbers the browser host needs for one case.
///
/// The browser host multiplies the document's own `pixels_per_unit` in, so the
/// camera scale is divided by it; the offset and frame height are the camera's
/// own presentation numbers, which is why JavaScript never recomputes a flip.
fn presentation_for(
    camera: Camera,
    document: &AnimDocument,
) -> Result<(f64, [f64; 2], f64, Presentation), String> {
    let presentation = camera.presentation();
    let units = document.units.pixels_per_unit;
    if !(units.is_finite() && units > 0.0) {
        return Err(format!("document pixels_per_unit {units} is unusable"));
    }
    Ok((
        presentation.scale / units,
        presentation.offset_px,
        presentation.frame_height,
        presentation,
    ))
}

fn camera_for(case: &BrowserCase) -> Result<Camera, String> {
    Camera::new(
        Viewport::new(f64::from(case.width), f64::from(case.height), 1.0)
            .map_err(|error| format!("viewport: {error}"))?,
        Vec2::new(case.camera.center_x, case.camera.center_y),
        [0.5, 0.5],
        case.camera.zoom,
    )
    .map_err(|error| format!("camera: {error}"))
}

/// Resolve every case into the plan and presentation a browser host runs.
///
/// The result is also written to `<capture_dir>/resolved-cases.json`, which is
/// the only manifest the browser harness reads, so the camera-to-viewport math
/// exists in exactly one implementation.
///
/// # Errors
///
/// Returns the first unreadable project and otherwise the camera error.
pub fn resolve(repo_root: &Path, cases: &[BrowserCase]) -> Result<Vec<ResolvedCase>, String> {
    let mut resolved = Vec::with_capacity(cases.len());
    for case in cases {
        let document = document_of(repo_root, case)?;
        let camera = camera_for(case)?;
        let (scale, origin_px, frame_height, presentation) = presentation_for(camera, &document)?;
        if let Some(committed) = case.presentation {
            let expected = (scale, origin_px, frame_height);
            let same = (committed.0 - expected.0).abs() < 1e-9
                && (committed.1[0] - expected.1[0]).abs() < 1e-9
                && (committed.1[1] - expected.1[1]).abs() < 1e-9
                && (committed.2 - expected.2).abs() < 1e-9;
            if !same {
                return Err(format!(
                    "{}: the committed presentation {:?} does not match the camera {:?}",
                    case.id, committed, expected
                ));
            }
        }
        resolved.push(ResolvedCase {
            case: case.clone(),
            skin: document.default_skin.0.clone(),
            scale,
            origin_px,
            frame_height,
            camera_presentation: presentation,
        });
    }
    Ok(resolved)
}

/// Bounds of one draw list in document units (Y up), for the camera fit.
fn document_bounds(list: &DrawList, bounds: &mut Option<[f64; 4]>) {
    let mut point = |x: f32, y: f32| {
        let document = [f64::from(x), f64::from(-y)];
        *bounds = Some(match *bounds {
            None => [document[0], document[1], document[0], document[1]],
            Some([min_x, min_y, max_x, max_y]) => [
                min_x.min(document[0]),
                min_y.min(document[1]),
                max_x.max(document[0]),
                max_y.max(document[1]),
            ],
        });
    };
    for item in &list.items {
        match &item.geometry {
            Geometry::Quad {
                center_px, size_px, ..
            } => {
                let half = [size_px[0] * 0.5, size_px[1] * 0.5];
                point(center_px[0] - half[0], center_px[1] - half[1]);
                point(center_px[0] + half[0], center_px[1] + half[1]);
            }
            Geometry::Mesh { positions_px, .. } => {
                for [x, y] in positions_px {
                    point(*x, *y);
                }
            }
        }
    }
    for clip in &list.clips {
        for [x, y] in &clip.polygon_px {
            point(*x, *y);
        }
    }
}

/// Fit one camera over the painted geometry of every frame of a case.
///
/// The rule is the editor's exporter rule with the same padding: union the
/// painted bounds, then take the smaller axis fit into `size - 2 * padding`.
/// The camera is fitted once per case, not per frame, so a moving pose cannot
/// drift the viewport between matched times.
///
/// # Errors
///
/// Returns the first unreadable project, a frame build error or a camera error.
pub fn fit(repo_root: &Path, case: &BrowserCase) -> Result<ParityCamera, String> {
    let document = document_of(repo_root, case)?;
    let mut bounds = None;
    for time_s in &case.frames {
        let request =
            SampleRequest::clip(case.clip.clone(), document.default_skin.clone(), *time_s);
        let frame = Frame::from_document(&document, &request, Presentation::identity())
            .map_err(|error| format!("{}@{time_s}: frame: {error}", case.id))?;
        document_bounds(&frame.list, &mut bounds);
    }
    let Some([min_x, min_y, max_x, max_y]) = bounds else {
        return Err(format!("{}: the case paints nothing", case.id));
    };
    let size = (f64::from(case.width), f64::from(case.height));
    let inset = padding_for(case.width, case.height) * 2.0;
    let usable = [(size.0 - inset).max(1.0), (size.1 - inset).max(1.0)];
    let extent = [max_x - min_x, max_y - min_y];
    let zoom_x = if extent[0] > 0.0 {
        usable[0] / extent[0]
    } else {
        f64::INFINITY
    };
    let zoom_y = if extent[1] > 0.0 {
        usable[1] / extent[1]
    } else {
        f64::INFINITY
    };
    let zoom = zoom_x.min(zoom_y);
    Ok(ParityCamera {
        zoom: if zoom.is_finite() && zoom > 0.0 {
            zoom
        } else {
            1.0
        },
        center_x: (min_x + max_x) * 0.5,
        center_y: (min_y + max_y) * 0.5,
    })
}

/// Print a manifest with the fitted camera of every case filled in.
///
/// The output is what the committed `cases.json` carries; fitting is a
/// deliberate, reviewable step rather than something a run recomputes.
///
/// # Errors
///
/// Returns the manifest read error or the first fit error.
pub fn fitted_manifest(repo_root: &Path, cases_path: &Path) -> Result<Value, String> {
    let cases = load_cases(cases_path)?;
    let mut entries = Vec::with_capacity(cases.len());
    for case in &cases {
        let camera = fit(repo_root, case)?;
        let document = document_of(repo_root, case)?;
        let (scale, origin_px, frame_height, _) = presentation_for(
            camera_for(&BrowserCase {
                camera,
                ..case.clone()
            })?,
            &document,
        )?;
        entries.push(json!({
            "skin": document.default_skin.clone(),
            "id": case.id,
            "project": case.project,
            "clip": case.clip,
            "width": case.width,
            "height": case.height,
            "colour": case.colour,
            "wrong_index": case.wrong_index,
            "frames": case.frames,
            "camera": {
                "zoom": camera.zoom,
                "center_x": camera.center_x,
                "center_y": camera.center_y,
            },
            "presentation": {
                "scale": scale,
                "origin_x": origin_px[0],
                "origin_y": origin_px[1],
                "frame_height": frame_height,
            },
        }));
    }
    Ok(json!({
        "format": 1,
        "backdrop": BACKDROP,
        "cases": entries,
    }))
}

fn clear_color() -> wgpu::Color {
    wgpu::Color {
        r: f64::from(BACKDROP[0]) / 255.0,
        g: f64::from(BACKDROP[1]) / 255.0,
        b: f64::from(BACKDROP[2]) / 255.0,
        a: f64::from(BACKDROP[3]) / 255.0,
    }
}

/// Render every case natively and write the committed baseline fixture.
///
/// The run also proves its own controls: a repeat native render of the same
/// frame must be byte identical, the declared neighbouring frame must fall
/// outside its tolerance, and the panned camera must fall outside it too. Those
/// facts are recorded in the fixture so a later comparison run cannot silently
/// weaken them.
///
/// # Errors
///
/// Returns an error that starts with `no Metal adapter` when this machine has
/// no Metal device, so a caller can skip, and otherwise the first failed step.
pub fn write_baseline(
    repo_root: &Path,
    cases_path: &Path,
    fixture_path: &Path,
    capture_dir: &Path,
) -> Result<String, String> {
    let cases = load_cases(cases_path)?;
    let instance = metal_instance();
    let host = DeviceHost::new(&instance)?;
    std::fs::create_dir_all(capture_dir)
        .map_err(|error| format!("create {}: {error}", capture_dir.display()))?;
    let mut output = Vec::with_capacity(cases.len());
    for case in &cases {
        let document = document_of(repo_root, case)?;
        let camera = camera_for(case)?;
        let mut resources = RenderResources::new(16);
        let images = load_images(&repo_root.join(&case.project), &document)?;
        resources.load(&host.device, &host.queue, images.values());
        let mut frames = Vec::with_capacity(case.frames.len());
        for time_s in &case.frames {
            let request =
                SampleRequest::clip(case.clip.clone(), document.default_skin.clone(), *time_s);
            let built = Frame::from_document_with_camera(&document, &request, camera)
                .map_err(|error| format!("{}@{time_s}: frame: {error}", case.id))?;
            let first = host.capture_with_clear(
                &built.list,
                &resources,
                case.width,
                case.height,
                clear_color(),
            )?;
            let second = host.capture_with_clear(
                &built.list,
                &resources,
                case.width,
                case.height,
                clear_color(),
            )?;
            if first != second {
                return Err(format!(
                    "{}@{time_s}: a repeat native render is not byte identical",
                    case.id
                ));
            }
            let png = capture_dir
                .join("native")
                .join(format!("{}@{time_s:.3}.png", case.id));
            if let Some(parent) = png.parent() {
                std::fs::create_dir_all(parent)
                    .map_err(|error| format!("create {}: {error}", parent.display()))?;
            }
            write_png(&png, case.width, case.height, &first)?;
            frames.push((*time_s, metrics_of(case.width, case.height, &first)));
        }

        let tolerance = Tolerance::for_case(&case.id);
        let wrong_index = case.wrong_index.min(frames.len().saturating_sub(1));
        if wrong_index > 0 {
            let rejected = reasons(
                &frames[0].1,
                &frames[wrong_index].1,
                &tolerance,
                case.colour,
            );
            if rejected.is_empty() {
                return Err(format!(
                    "{}: the declared frame {wrong_index} is indistinguishable from frame 0",
                    case.id
                ));
            }
        }

        let shift = f64::from(case.width) / 50.0 / case.camera.zoom;
        let panned = Camera::new(
            camera.viewport(),
            Vec2::new(case.camera.center_x + shift, case.camera.center_y),
            [0.5, 0.5],
            case.camera.zoom,
        )
        .map_err(|error| format!("{}: control camera: {error}", case.id))?;
        let request = SampleRequest::clip(
            case.clip.clone(),
            document.default_skin.clone(),
            case.frames[0],
        );
        let built = Frame::from_document_with_camera(&document, &request, panned)
            .map_err(|error| format!("{}: control frame: {error}", case.id))?;
        let panned_rgba = host.capture_with_clear(
            &built.list,
            &resources,
            case.width,
            case.height,
            clear_color(),
        )?;
        let panned_metrics = metrics_of(case.width, case.height, &panned_rgba);
        if reasons(&frames[0].1, &panned_metrics, &tolerance, case.colour).is_empty() {
            return Err(format!(
                "{}: a camera panned {shift:.2} units is indistinguishable from the aligned one",
                case.id
            ));
        }
        output.push(BaselineCase {
            id: case.id.clone(),
            width: case.width,
            height: case.height,
            wrong_index,
            frames,
            pan_control: (shift, panned_metrics),
        });
    }

    let body = json!({
        "format": 1,
        "backdrop": BACKDROP,
        "adapter": host.adapter.name,
        "backend": format!("{:?}", host.adapter.backend),
        "cases": output.iter().map(baseline_case_json).collect::<Vec<Value>>(),
    });
    std::fs::write(
        fixture_path,
        format!(
            "{}\n",
            serde_json::to_string_pretty(&body).map_err(|error| error.to_string())?
        ),
    )
    .map_err(|error| format!("write {}: {error}", fixture_path.display()))?;
    Ok(body.to_string())
}

fn baseline_case_json(case: &BaselineCase) -> Value {
    json!({
        "id": case.id,
        "width": case.width,
        "height": case.height,
        "wrong_index": case.wrong_index,
        "frames": case.frames.iter().map(|(time_s, metrics)| json!({
            "time_s": time_s,
            "metrics": metrics.to_json(),
        })).collect::<Vec<Value>>(),
        "pan_control": {
            "shift_rig_units": case.pan_control.0,
            "metrics": case.pan_control.1.to_json(),
        },
    })
}

fn metrics_from(json: &Value) -> Result<Metrics, String> {
    let width = u32::try_from(json["width"].as_u64().unwrap_or(0))
        .map_err(|_| "metric width".to_owned())?;
    let height = u32::try_from(json["height"].as_u64().unwrap_or(0))
        .map_err(|_| "metric height".to_owned())?;
    let bbox = json["bbox"].as_array().map(|edges| {
        let mut out = [0_u32; 4];
        for (index, edge) in edges.iter().take(4).enumerate() {
            out[index] = u32::try_from(edge.as_u64().unwrap_or(0)).unwrap_or(0);
        }
        out
    });
    let channel = |value: &Value| -> Vec<i32> {
        value
            .as_array()
            .map(|values| {
                values
                    .iter()
                    .map(|value| i32::try_from(value.as_i64().unwrap_or(0)).unwrap_or(0))
                    .collect()
            })
            .unwrap_or_default()
    };
    Ok(Metrics {
        width,
        height,
        coverage: json["coverage"].as_u64().unwrap_or(0),
        bbox,
        mean: {
            let values = channel(&json["mean"]);
            let mut mean = [0_i32; 3];
            for (index, value) in values.iter().take(3).enumerate() {
                mean[index] = *value;
            }
            mean
        },
        grid: json["grid"]
            .as_array()
            .map(|values| {
                values
                    .iter()
                    .map(|value| u32::try_from(value.as_u64().unwrap_or(0)).unwrap_or(0))
                    .collect()
            })
            .unwrap_or_default(),
        colours: channel(&json["colours"]),
    })
}

/// Read the committed baseline fixture.
///
/// # Errors
///
/// Returns a description when the fixture is missing or malformed.
pub fn load_baseline(path: &Path) -> Result<Baseline, String> {
    let text = std::fs::read_to_string(path)
        .map_err(|error| format!("read {}: {error}", path.display()))?;
    let root: Value = serde_json::from_str(&text)
        .map_err(|error| format!("parse {}: {error}", path.display()))?;
    let cases = root["cases"]
        .as_array()
        .ok_or_else(|| format!("{} has no cases array", path.display()))?
        .iter()
        .map(|entry| {
            let id = entry["id"].as_str().unwrap_or_default().to_owned();
            let frames = entry["frames"]
                .as_array()
                .ok_or_else(|| format!("baseline {id}: frames must be an array"))?
                .iter()
                .map(|frame| {
                    Ok((
                        frame["time_s"].as_f64().unwrap_or_default(),
                        metrics_from(&frame["metrics"])?,
                    ))
                })
                .collect::<Result<Vec<(f64, Metrics)>, String>>()?;
            Ok(BaselineCase {
                id,
                width: u32::try_from(entry["width"].as_u64().unwrap_or(0)).unwrap_or(0),
                height: u32::try_from(entry["height"].as_u64().unwrap_or(0)).unwrap_or(0),
                wrong_index: usize::try_from(entry["wrong_index"].as_u64().unwrap_or(1))
                    .unwrap_or(1),
                frames,
                pan_control: (
                    entry["pan_control"]["shift_rig_units"]
                        .as_f64()
                        .unwrap_or_default(),
                    metrics_from(&entry["pan_control"]["metrics"])?,
                ),
            })
        })
        .collect::<Result<Vec<BaselineCase>, String>>()?;
    Ok(Baseline {
        adapter: root["adapter"].as_str().unwrap_or_default().to_owned(),
        backend: root["backend"].as_str().unwrap_or_default().to_owned(),
        cases,
    })
}

/// Compare one browser capture directory against the committed baseline.
///
/// `renderer` labels the browser package that produced the capture and selects
/// its subdirectory, `webgpu` or `webgl2`.
///
/// # Errors
///
/// Returns a description when the fixture, a capture or a pixel buffer is
/// unreadable, because a missing capture is a harness bug rather than a pass.
pub fn compare(
    repo_root: &Path,
    cases_path: &Path,
    fixture_path: &Path,
    capture_dir: &Path,
    renderer: &str,
) -> Result<BrowserReport, String> {
    let cases = load_cases(cases_path)?;
    let baseline = load_baseline(fixture_path)?;
    let mut frames = Vec::new();
    let mut rejected = Vec::new();
    let mut accepted_wrong = Vec::new();
    let mut rejected_controls = Vec::new();
    let mut accepted_controls = Vec::new();
    for case in &cases {
        let native = baseline
            .cases
            .iter()
            .find(|candidate| candidate.id == case.id)
            .ok_or_else(|| format!("{}: the baseline fixture has no such case", case.id))?;
        let tolerance = Tolerance::for_case(&case.id);
        let mut browser_frames = Vec::with_capacity(case.frames.len());
        for (time_s, _) in &native.frames {
            let path = repo_root
                .join(capture_dir)
                .join(renderer)
                .join(format!("{}@{time_s:.3}.png", case.id));
            let (width, height, rgba) = crate::read_png(&path)?;
            if width != case.width || height != case.height {
                return Err(format!(
                    "{}: capture is {width}x{height}, expected {}x{}",
                    case.id, case.width, case.height
                ));
            }
            browser_frames.push((*time_s, metrics_of(width, height, &rgba)));
        }
        for ((time_s, native_metrics), (_, browser_metrics)) in
            native.frames.iter().zip(&browser_frames)
        {
            frames.push(BrowserFrame {
                id: case.id.clone(),
                time_s: *time_s,
                native: native_metrics.clone(),
                browser: browser_metrics.clone(),
                reasons: reasons(native_metrics, browser_metrics, &tolerance, case.colour),
                png: PathBuf::from(format!("{renderer}/{}@{time_s:.3}.png", case.id)),
            });
        }
        let wrong_index = native
            .wrong_index
            .min(browser_frames.len().saturating_sub(1));
        if wrong_index > 0 {
            let label = format!(
                "{}: native {:.3}s vs browser {:.3}s",
                case.id, native.frames[0].0, native.frames[wrong_index].0
            );
            let wrong = reasons(
                &native.frames[0].1,
                &browser_frames[wrong_index].1,
                &tolerance,
                case.colour,
            );
            if wrong.is_empty() {
                accepted_wrong.push(label);
            } else {
                rejected.push(label);
            }
        }
        let control = format!(
            "{}: camera panned {:.2} units",
            case.id, native.pan_control.0
        );
        if reasons(
            &native.pan_control.1,
            &browser_frames[0].1,
            &tolerance,
            case.colour,
        )
        .is_empty()
        {
            accepted_controls.push(control);
        } else {
            rejected_controls.push(control);
        }
    }
    Ok(BrowserReport {
        renderer: renderer.to_owned(),
        frames,
        rejected,
        accepted_wrong,
        rejected_controls,
        accepted_controls,
    })
}

/// Write the browser comparison report as text and JSON.
///
/// # Errors
///
/// Returns a description when the report cannot be written.
pub fn write_report(capture_dir: &Path, report: &BrowserReport) -> Result<PathBuf, String> {
    std::fs::create_dir_all(capture_dir)
        .map_err(|error| format!("create {}: {error}", capture_dir.display()))?;
    let mut frames = Vec::with_capacity(report.frames.len());
    for frame in &report.frames {
        frames.push(json!({
            "case": frame.id,
            "time_s": frame.time_s,
            "native": frame.native.to_json(),
            "browser": frame.browser.to_json(),
            "reasons": frame.reasons,
            "png": frame.png,
        }));
    }
    let body = json!({
        "format": 1,
        "renderer": report.renderer,
        "rejected_wrong_frames": report.rejected,
        "accepted_wrong_frames": report.accepted_wrong,
        "rejected_alignment_controls": report.rejected_controls,
        "accepted_alignment_controls": report.accepted_controls,
        "frames": frames,
    });
    let path = capture_dir.join(format!("browser-parity-{}.json", report.renderer));
    std::fs::write(
        &path,
        format!(
            "{}\n",
            serde_json::to_string_pretty(&body).map_err(|error| error.to_string())?
        ),
    )
    .map_err(|error| format!("write {}: {error}", path.display()))?;

    let mut markdown = format!(
        "# Browser frames against the native baseline ({})\n\n\
         Text metrics only: coverage, painted extent, mean painted colour and a\n\
         16x16 colour grid on the browser host's own opaque backdrop.\n\n\
         | Case | Time | Coverage native/browser | Mean native/browser | Reasons |\n\
         | --- | --- | --- | --- | --- |\n",
        report.renderer
    );
    for frame in &report.frames {
        markdown.push_str(&format!(
            "| {} | {:.3}s | {}/{}{} | {:?}/{:?} | {} |\n",
            frame.id,
            frame.time_s,
            frame.native.coverage,
            frame.browser.coverage,
            if (frame.native.coverage as i128 - frame.browser.coverage as i128).abs()
                <= (Tolerance::for_case(&frame.id).coverage * frame.native.coverage as f64).max(3.0)
                    as i128
            {
                ""
            } else {
                " OUTSIDE"
            },
            frame.native.mean,
            frame.browser.mean,
            if frame.reasons.is_empty() {
                "inside".to_owned()
            } else {
                frame.reasons.join("; ")
            }
        ));
    }
    markdown.push_str(&format!(
        "\nWrong-frame pairs rejected: {} of {}.\n\
         Alignment controls rejected: {} of {}.\n",
        report.rejected.len(),
        report.rejected.len() + report.accepted_wrong.len(),
        report.rejected_controls.len(),
        report.rejected_controls.len() + report.accepted_controls.len()
    ));
    let markdown_path = capture_dir.join(format!("browser-parity-{}.md", report.renderer));
    std::fs::write(&markdown_path, markdown)
        .map_err(|error| format!("write {}: {error}", markdown_path.display()))?;
    Ok(path)
}
