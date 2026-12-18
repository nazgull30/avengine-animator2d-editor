//! Native half of the aligned frame-parity comparison.
//!
//! The Chromium test (`animator/editor/tests/native-frame-parity.mjs`) captures
//! the production browser video stage for a few committed projects at fixed clip
//! times and writes `cases.json`, which carries the exact camera it fitted.
//! This host replays the same documents and times through the published
//! renderer on one host-owned Metal device and camera, then reduces both PNG
//! products with one metric implementation and compares them under committed
//! per-case tolerances.
//!
//! The comparison is differential evidence, not a reference frame: it claims a
//! documented agreement in coverage, painted extent, mean colour and a 16x16
//! colour grid, and it proves that the same tolerances reject a neighbouring
//! frame. Evidence PNGs and the report land in the ignored capture directory.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use avengine_animator_render::{
    BatchKey, BatchTexture, Camera, DrawKind, Frame, GpuAtlas, HostBatches, MESH_VERTEX_ATTRIBUTES,
    MESH_VERTEX_BYTES, MESH_WGSL, MeshUniforms, PreparedFrame, RenderResources, SPRITE_WGSL,
    SpriteUniforms, TargetFormat, TextureColorSpace, TextureImage, Viewport, blend_state,
};
use avengine_animator_runtime::SampleRequest;
use avengine_animator_schema::{AnimDocument, AssetId, BlendMode, Vec2};
use serde_json::{Map, Value, json};

pub mod bench;
pub mod browser;

/// Metric grid the comparison records, matching the editor's pixel reference.
pub const GRID: [usize; 2] = [16, 16];

/// L1 RGBA distance from the backdrop below which a pixel is not artwork.
const PAINT: i32 = 24;

/// One captured frame of one case.
#[derive(Clone, Debug)]
pub struct CapturedFrame {
    /// Clip time in seconds.
    pub time_s: f64,
    /// Browser PNG produced by the browser test, relative to the repository root.
    pub browser: PathBuf,
}

/// Camera the browser fitted, in document rig units (Y up).
#[derive(Clone, Copy, Debug)]
pub struct ParityCamera {
    /// Pixels per rig unit.
    pub zoom: f64,
    /// Document X that maps to the middle column.
    pub center_x: f64,
    /// Document Y that maps to the middle row.
    pub center_y: f64,
}

/// One comparison case: a project, a real clip and the times to replay.
#[derive(Clone, Debug)]
pub struct FrameCase {
    /// Case id, also the tolerance-table key.
    pub id: String,
    /// Project directory relative to the repository root.
    pub project: String,
    /// Clip id sampled in every frame.
    pub clip: String,
    /// Frame width in pixels.
    pub width: u32,
    /// Frame height in pixels.
    pub height: u32,
    /// The camera both products use.
    /// Whether the two products are compared on colour as well as geometry.
    /// Shape-only reference rigs have no document colour, so their case
    /// compares coverage, extent and occupancy only.
    pub colour: bool,
    pub camera: ParityCamera,
    /// Index (relative to the first frame) of the frame the case declares a
    /// wrong match for its first frame, because the document moves the pose.
    pub wrong_index: usize,
    /// Captured frames, in ascending document time.
    pub frames: Vec<CapturedFrame>,
}

/// Per-case acceptable difference between the two products.
///
/// The numbers are relative bounds, not pixel equality: the two rasterisers
/// resolve edges and sampling independently, so a documented bound on coverage,
/// extent and colour is the honest claim. A neighbouring frame of the same clip
/// exceeds every table entry, which the wrong-frame check enforces.
#[derive(Clone, Copy, Debug)]
pub struct Tolerance {
    /// Coverage difference as a fraction of the native coverage.
    pub coverage: f64,
    /// Painted bounding-box edge difference in pixels.
    pub bbox: u32,
    /// 16x16 occupancy L1 drift as a fraction of the native coverage.
    pub grid_l1: f64,
    /// Mean painted-RGB difference per channel, in 8-bit levels.
    pub mean: i32,
    /// Average per-cell mean-RGB difference, in 8-bit levels.
    pub colour: f64,
    /// Worst single cell/channel mean-RGB difference, in 8-bit levels.
    pub colour_max: i32,
}

impl Tolerance {
    /// Base entry for a case, before its own override.
    const BASE: Self = Self {
        coverage: 0.03,
        bbox: 3,
        grid_l1: 0.03,
        mean: 8,
        colour: 3.0,
        colour_max: 24,
    };

    /// Documented entry for one case id.
    ///
    /// Every entry is calibrated against the measured agreement of the aligned
    /// pair with margin, and stays tighter than the declared wrong frame of the
    /// same case, which the wrong-frame check enforces.
    #[must_use]
    pub fn for_case(id: &str) -> Self {
        match id {
            // Textured sprites at a small zoom: anti-aliased part edges are the
            // only difference, so a narrow bound covers it.
            "sprites" => Self {
                coverage: 0.02,
                grid_l1: 0.02,
                mean: 6,
                colour: 2.0,
                colour_max: 16,
                ..Self::BASE
            },
            // The exported Orbit parts are plain RGBA image quads drawn through
            // both hosts' upload path: the same pixels, so only anti-aliased
            // edges differ and a white-envelope fallback cannot pass the colour
            // bound.
            "orbit" => Self {
                coverage: 0.02,
                grid_l1: 0.02,
                mean: 6,
                colour: 2.0,
                colour_max: 16,
                ..Self::BASE
            },
            // The same rig with a keyed jaw tint: the multiplier and its alpha
            // reach the GPU in both products, so colour stays tight.
            "tint" => Self {
                coverage: 0.02,
                grid_l1: 0.02,
                mean: 6,
                colour: 2.0,
                colour_max: 16,
                ..Self::BASE
            },
            // Anti-aliased cloth edges plus bilinear stripe sampling: the cell
            // mean may move further at a stripe boundary, and the peak is the
            // stripe edge itself rather than a tint or blend disagreement.
            "meshes" => Self {
                coverage: 0.02,
                grid_l1: 0.02,
                mean: 8,
                colour: 4.0,
                colour_max: 64,
                ..Self::BASE
            },
            // The reference shapes are drawn by the editor's placeholder
            // palette with rounded corners, so only geometry and extent are
            // compared; a hard CPU clip edge against a Pixi stencil mask still
            // resolves the same silhouette within a few percent.
            "mask" => Self {
                coverage: 0.06,
                bbox: 4,
                grid_l1: 0.06,
                ..Self::BASE
            },
            _ => Self::BASE,
        }
    }
}

/// Text metrics of one product, computed by the same rules in this crate.
#[derive(Clone, Debug)]
pub struct Metrics {
    /// Frame width in pixels.
    pub width: u32,
    /// Frame height in pixels.
    pub height: u32,
    /// Pixels that differ from the backdrop by more than [`PAINT`].
    pub coverage: u64,
    /// Painted extent, `None` when nothing is painted.
    pub bbox: Option<[u32; 4]>,
    /// Mean straight-alpha RGB of the painted pixels.
    pub mean: [i32; 3],
    /// Painted counts per 16x16 cell, row-major.
    pub grid: Vec<u32>,
    /// Mean RGB over every pixel of each cell, three values per cell.
    pub colours: Vec<i32>,
}

impl Metrics {
    /// JSON form for the retained report.
    #[must_use]
    pub fn to_json(&self) -> Value {
        json!({
            "width": self.width,
            "height": self.height,
            "coverage": self.coverage,
            "bbox": self.bbox,
            "mean": self.mean,
            "grid": self.grid,
            "colours": self.colours,
        })
    }
}

/// One frame's comparison result.
#[derive(Clone, Debug)]
pub struct FrameComparison {
    /// Case id.
    pub case: String,
    /// Clip time in seconds.
    pub time_s: f64,
    /// Native metrics.
    pub native: Metrics,
    /// Browser metrics.
    pub browser: Metrics,
    /// Empty when the pair is inside the tolerance.
    pub reasons: Vec<String>,
    /// Browser PNG path, relative to the repository root.
    pub browser_path: PathBuf,
    /// Native PNG path, relative to the repository root.
    pub native_path: PathBuf,
}

/// The whole comparison.
#[derive(Clone, Debug)]
pub struct Report {
    /// Adapter name, for example `Apple M1`.
    pub adapter: String,
    /// Backend the host selected.
    pub backend: String,
    /// One entry per compared frame.
    pub frames: Vec<FrameComparison>,
    /// Wrong-frame pairs the tolerances rejected, as `case: t_native vs t_browser`.
    pub rejected: Vec<String>,
    /// Wrong-frame pairs that were wrongly accepted.
    pub accepted_wrong: Vec<String>,
    /// Misalignment controls the tolerances rejected, as `case: shifted camera`.
    pub rejected_controls: Vec<String>,
    /// Misalignment controls the tolerances wrongly accepted.
    pub accepted_controls: Vec<String>,
    /// Whether a repeat native render of the same frame is byte identical.
    pub repeat_identical: bool,
    /// Tolerances actually applied, per case.
    pub tolerances: BTreeMap<String, Tolerance>,
}

impl Report {
    /// Human-readable evidence, one fact per line.
    #[must_use]
    pub fn summary(&self) -> String {
        let mut lines = vec![
            "aligned native and browser frame parity".to_owned(),
            format!("adapter: {} ({})", self.adapter, self.backend),
            format!(
                "frames: {} in {} cases",
                self.frames.len(),
                self.tolerances.len()
            ),
        ];
        for frame in &self.frames {
            let tolerance = self.tolerances.get(&frame.case).copied();
            lines.push(format!(
                "{}@{:.3}s: coverage {} vs {} ({}), mean {:?} vs {:?}{}",
                frame.case,
                frame.time_s,
                frame.native.coverage,
                frame.browser.coverage,
                tolerance.map_or_else(
                    || "n/a".to_owned(),
                    |value| format!("{:.0}%", 100.0 * value.coverage)
                ),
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
            "misalignment controls rejected: {} of {}",
            self.rejected_controls.len(),
            self.rejected_controls.len() + self.accepted_controls.len()
        ));
        lines.push(format!(
            "repeat native render identical: {}",
            self.repeat_identical
        ));
        lines.join("\n")
    }
}

/// Read the browser capture manifest.
///
/// # Errors
///
/// Returns a description when the file is unreadable or does not have the
/// documented shape, because a malformed manifest is a harness bug.
pub fn load_cases(path: &Path) -> Result<Vec<FrameCase>, String> {
    let text = std::fs::read_to_string(path)
        .map_err(|error| format!("read {}: {error}", path.display()))?;
    let root: Value = serde_json::from_str(&text)
        .map_err(|error| format!("parse {}: {error}", path.display()))?;
    let cases = root
        .get("cases")
        .and_then(Value::as_array)
        .ok_or_else(|| format!("{}: no cases array", path.display()))?;
    let mut parsed = Vec::with_capacity(cases.len());
    for case in cases {
        let id = string(case, "id")?;
        let camera = case
            .get("camera")
            .ok_or_else(|| format!("{id}: no camera"))?;
        let frames = case
            .get("frames")
            .and_then(Value::as_array)
            .ok_or_else(|| format!("{id}: no frames"))?
            .iter()
            .map(|frame| {
                Ok(CapturedFrame {
                    time_s: number(frame, "time_s")?,
                    browser: PathBuf::from(string(frame, "browser")?),
                })
            })
            .collect::<Result<Vec<_>, String>>()?;
        parsed.push(FrameCase {
            id,
            project: string(case, "project")?,
            clip: string(case, "clip")?,
            width: u32::try_from(number(case, "width")? as u64)
                .map_err(|_| "case width".to_owned())?,
            height: u32::try_from(number(case, "height")? as u64)
                .map_err(|_| "case height".to_owned())?,
            camera: ParityCamera {
                zoom: number(camera, "zoom")?,
                center_x: number(camera, "centerX")?,
                center_y: number(camera, "centerY")?,
            },
            colour: case.get("colour").and_then(Value::as_bool).unwrap_or(true),
            wrong_index: case
                .get("wrong_index")
                .and_then(Value::as_u64)
                .map_or(0, |index| usize::try_from(index).unwrap_or(0)),
            frames,
        });
    }
    Ok(parsed)
}

fn string(value: &Value, key: &str) -> Result<String, String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(str::to_owned)
        .ok_or_else(|| format!("missing string field {key}"))
}

fn number(value: &Value, key: &str) -> Result<f64, String> {
    value
        .get(key)
        .and_then(Value::as_f64)
        .ok_or_else(|| format!("missing number field {key}"))
}

/// Metrics of one straight-alpha RGBA8 image, top row first.
///
/// Mirrors the editor's `metricsOf`: the backdrop is the per-channel median of
/// the four corner pixels, painted pixels are more than [`PAINT`] L1 away from
/// it, and each 16x16 cell records occupancy and its mean RGB over every pixel.
#[must_use]
pub fn metrics_of(width: u32, height: u32, rgba: &[u8]) -> Metrics {
    assert_eq!(
        rgba.len(),
        width as usize * height as usize * 4,
        "RGBA8 size for {width}x{height}"
    );
    let corners = [
        0,
        (width as usize - 1) * 4,
        (height as usize - 1) * width as usize * 4,
        ((height as usize - 1) * width as usize + width as usize - 1) * 4,
    ];
    let mut backdrop = [0_i32; 4];
    for channel in 0..4 {
        let mut values: Vec<i32> = corners
            .iter()
            .map(|offset| i32::from(rgba[offset + channel]))
            .collect();
        values.sort_unstable();
        backdrop[channel] = values[1];
    }
    let cells = GRID[0] * GRID[1];
    let mut grid = vec![0_u32; cells];
    let mut counts = vec![0_u64; cells];
    let mut colours = vec![0_i64; cells * 3];
    let mut coverage = 0_u64;
    let mut extent = [width, height, 0_u32, 0_u32];
    let mut sums = [0_i64; 3];
    for y in 0..height as usize {
        let row = (y * GRID[1] / height as usize).min(GRID[1] - 1);
        for x in 0..width as usize {
            let offset = (y * width as usize + x) * 4;
            let column = (x * GRID[0] / width as usize).min(GRID[0] - 1);
            let cell = row * GRID[0] + column;
            counts[cell] += 1;
            for channel in 0..3 {
                colours[cell * 3 + channel] += i64::from(rgba[offset + channel]);
            }
            let distance: i32 = (0..4)
                .map(|channel| (i32::from(rgba[offset + channel]) - backdrop[channel]).abs())
                .sum();
            if distance <= PAINT {
                continue;
            }
            coverage += 1;
            grid[cell] += 1;
            extent[0] = extent[0].min(x as u32);
            extent[1] = extent[1].min(y as u32);
            extent[2] = extent[2].max(x as u32);
            extent[3] = extent[3].max(y as u32);
            for (channel, sum) in sums.iter_mut().enumerate() {
                *sum += i64::from(rgba[offset + channel]);
            }
        }
    }
    let painted = coverage.max(1);
    Metrics {
        width,
        height,
        coverage,
        bbox: (coverage > 0).then_some(extent),
        mean: sums.map(|sum| i32::try_from(sum / painted as i64).unwrap_or(i32::MAX)),
        grid,
        colours: colours
            .iter()
            .enumerate()
            .map(|(index, total)| {
                i32::try_from(total / counts[index / 3].max(1) as i64).unwrap_or(i32::MAX)
            })
            .collect(),
    }
}

/// Reasons a browser frame is outside the native frame's tolerance, empty when it
/// is inside. The native metrics are the reference side.
#[must_use]
pub fn reasons(
    native: &Metrics,
    browser: &Metrics,
    tolerance: &Tolerance,
    colour: bool,
) -> Vec<String> {
    let mut reasons = Vec::new();
    let coverage = (tolerance.coverage * native.coverage as f64).max(3.0);
    let drift = (browser.coverage as f64 - native.coverage as f64).abs();
    if drift > coverage {
        reasons.push(format!(
            "coverage {:.0} vs {:.0} (allowed {coverage:.0})",
            browser.coverage, native.coverage
        ));
    }
    let grid_limit = (tolerance.grid_l1 * native.coverage as f64).max(4.0);
    let grid_drift: f64 = browser
        .grid
        .iter()
        .zip(&native.grid)
        .map(|(actual, expected)| f64::from(actual.abs_diff(*expected)))
        .sum();
    if grid_drift > grid_limit {
        reasons.push(format!("grid L1 {grid_drift:.0} > {grid_limit:.0}"));
    }
    match (native.bbox, browser.bbox) {
        (Some(expected), Some(actual)) => {
            for edge in 0..4 {
                let delta = actual[edge].abs_diff(expected[edge]);
                if delta > tolerance.bbox {
                    reasons.push(format!("bbox edge {edge} off by {delta}"));
                }
            }
        }
        (Some(_), None) => reasons.push("browser frame lost its painted extent".to_owned()),
        (None, Some(_)) => reasons.push("browser frame gained a painted extent".to_owned()),
        (None, None) => {}
    }
    if !colour {
        return reasons;
    }
    let worst = (0..3)
        .map(|channel| (browser.mean[channel] - native.mean[channel]).abs())
        .max()
        .unwrap_or(0);
    if worst > tolerance.mean {
        reasons.push(format!("mean colour off by {worst}"));
    }
    let colour_drift = browser
        .colours
        .iter()
        .zip(&native.colours)
        .map(|(actual, expected)| f64::from((actual - expected).abs()))
        .sum::<f64>()
        / browser.colours.len().max(1) as f64;
    if colour_drift > tolerance.colour {
        reasons.push(format!(
            "cell colour drift {colour_drift:.2} > {:.2}",
            tolerance.colour
        ));
    }
    let colour_worst = browser
        .colours
        .iter()
        .zip(&native.colours)
        .map(|(actual, expected)| (actual - expected).abs())
        .max()
        .unwrap_or(0);
    if colour_worst > tolerance.colour_max {
        reasons.push(format!(
            "cell colour peak {colour_worst} > {}",
            tolerance.colour_max
        ));
    }
    reasons
}

/// Run the comparison for every case in `cases`.
///
/// `repo_root` resolves project and evidence paths; `capture_dir` receives the
/// native PNGs and the reports.
///
/// # Errors
///
/// Returns an error that starts with `no Metal adapter` when this machine has no
/// Metal device, so a caller can skip, and otherwise the first failed step.
pub fn verify(repo_root: &Path, capture_dir: &Path, cases_path: &Path) -> Result<Report, String> {
    let cases = load_cases(cases_path)?;
    let instance = metal_instance();
    let host = DeviceHost::new(&instance)?;
    let adapter = host.adapter.clone();
    std::fs::create_dir_all(capture_dir.join("native"))
        .map_err(|error| format!("create {}: {error}", capture_dir.display()))?;

    let mut frames = Vec::new();
    let mut tolerances = BTreeMap::new();
    let mut colours: BTreeMap<String, bool> = BTreeMap::new();
    let mut repeat_identical = true;
    let mut rejected_controls = Vec::new();
    let mut accepted_controls = Vec::new();
    for case in &cases {
        let tolerance = Tolerance::for_case(&case.id);
        tolerances.insert(case.id.clone(), tolerance);
        colours.insert(case.id.clone(), case.colour);
        let document = load_document(&repo_root.join(&case.project))?;
        let mut resources = RenderResources::new(16);
        let images = load_images(&repo_root.join(&case.project), &document)?;
        resources.load(&host.device, &host.queue, images.values());
        let camera = Camera::new(
            Viewport::new(f64::from(case.width), f64::from(case.height), 1.0)
                .map_err(|error| format!("viewport: {error}"))?,
            Vec2::new(case.camera.center_x, case.camera.center_y),
            [0.5, 0.5],
            case.camera.zoom,
        )
        .map_err(|error| format!("camera: {error}"))?;
        for (frame_index, frame) in case.frames.iter().enumerate() {
            let request = SampleRequest::clip(
                case.clip.clone(),
                document.default_skin.clone(),
                frame.time_s,
            );
            let built = Frame::from_document_with_camera(&document, &request, camera)
                .map_err(|error| format!("{}@{}: frame: {error}", case.id, frame.time_s))?;
            let first = host.capture(&built.list, &resources, case.width, case.height)?;
            let second = host.capture(&built.list, &resources, case.width, case.height)?;
            repeat_identical &= first == second;

            let native_png = capture_dir
                .join("native")
                .join(format!("{}@{:.3}.png", case.id, frame.time_s));
            write_png(&native_png, case.width, case.height, &first)?;
            let native_metrics = metrics_of(case.width, case.height, &first);
            let browser_path = repo_root.join(&frame.browser);
            let (browser_width, browser_height, browser_rgba) = read_png(&browser_path)?;
            let browser_metrics = metrics_of(browser_width, browser_height, &browser_rgba);
            frames.push(FrameComparison {
                case: case.id.clone(),
                time_s: frame.time_s,
                native: native_metrics,
                browser: browser_metrics.clone(),
                reasons: Vec::new(),
                browser_path: frame.browser.clone(),
                native_path: native_png
                    .strip_prefix(repo_root)
                    .map_or_else(|_| native_png.clone(), Path::to_path_buf),
            });

            // Misalignment control: the same frame rendered with the camera
            // panned by 1/50 of the frame must be rejected against the aligned
            // browser frame. A comparison that accepted it would not be measuring
            // alignment at all.
            if frame_index == 0 {
                let shift = f64::from(case.width) / 50.0 / case.camera.zoom;
                let shifted = Camera::new(
                    camera.viewport(),
                    Vec2::new(case.camera.center_x + shift, case.camera.center_y),
                    [0.5, 0.5],
                    case.camera.zoom,
                )
                .map_err(|error| format!("control camera: {error}"))?;
                let control = Frame::from_document_with_camera(&document, &request, shifted)
                    .map_err(|error| format!("{}: control frame: {error}", case.id))?;
                let panned = host.capture(&control.list, &resources, case.width, case.height)?;
                let panned_metrics = metrics_of(case.width, case.height, &panned);
                let label = format!("{}: camera panned {shift:.2} rig units", case.id);
                if reasons(&panned_metrics, &browser_metrics, &tolerance, case.colour).is_empty() {
                    accepted_controls.push(label);
                } else {
                    rejected_controls.push(label);
                }
            }
        }
    }
    for frame in &mut frames {
        let tolerance = tolerances[&frame.case];
        frame.reasons = reasons(
            &frame.native,
            &frame.browser,
            &tolerance,
            colours[&frame.case],
        );
    }

    // Wrong-frame rejection: each case declares one other frame whose pose the
    // document moves clearly away from its first frame. Frame 0 of the native
    // product must be rejected against that browser frame by the same tolerance,
    // otherwise a frozen renderer or a broken time mapping could pass silently.
    let mut rejected = Vec::new();
    let mut accepted_wrong = Vec::new();
    let declared: BTreeMap<&str, (usize, usize)> = cases
        .iter()
        .map(|case| {
            let first = frames
                .iter()
                .position(|frame| frame.case == case.id)
                .unwrap_or(0);
            let wrong = case.wrong_index.min(case.frames.len().saturating_sub(1));
            (case.id.as_str(), (first, first + wrong))
        })
        .collect();
    for (case, (first, wrong_index)) in declared {
        if first == wrong_index || wrong_index >= frames.len() {
            continue;
        }
        let tolerance = tolerances[case];
        let wrong = reasons(
            &frames[first].native,
            &frames[wrong_index].browser,
            &tolerance,
            colours[case],
        );
        let label = format!(
            "{case}: native {:.3}s vs browser {:.3}s",
            frames[first].time_s, frames[wrong_index].time_s
        );
        if wrong.is_empty() {
            accepted_wrong.push(label);
        } else {
            rejected.push(label);
        }
    }

    Ok(Report {
        adapter: adapter.name.clone(),
        backend: format!("{:?}", adapter.backend),
        frames,
        rejected,
        accepted_wrong,
        rejected_controls,
        accepted_controls,
        repeat_identical,
        tolerances,
    })
}

/// Write the retained text report and the evidence index.
///
/// # Errors
///
/// Returns a description when the report file cannot be written.
pub fn write_report(capture_dir: &Path, report: &Report) -> Result<PathBuf, String> {
    let mut frames = Vec::with_capacity(report.frames.len());
    for frame in &report.frames {
        let tolerance = report.tolerances[&frame.case];
        frames.push(json!({
            "case": frame.case,
            "time_s": frame.time_s,
            "native": frame.native.to_json(),
            "browser": frame.browser.to_json(),
            "tolerance": {
                "coverage": tolerance.coverage,
                "bbox": tolerance.bbox,
                "grid_l1": tolerance.grid_l1,
                "mean": tolerance.mean,
                "colour": tolerance.colour,
                "colour_max": tolerance.colour_max,
            },
            "reasons": frame.reasons,
            "native_png": frame.native_path,
            "browser_png": frame.browser_path,
        }));
    }
    let mut cases = Map::new();
    for (case, tolerance) in &report.tolerances {
        cases.insert(
            case.clone(),
            json!({
                "coverage": tolerance.coverage,
                "bbox": tolerance.bbox,
                "grid_l1": tolerance.grid_l1,
                "mean": tolerance.mean,
                "colour": tolerance.colour,
                "colour_max": tolerance.colour_max,
            }),
        );
    }
    let body = json!({
        "format": 1,
        "adapter": report.adapter,
        "backend": report.backend,
        "repeat_native_identical": report.repeat_identical,
        "rejected_wrong_frames": report.rejected,
        "accepted_wrong_frames": report.accepted_wrong,
        "rejected_misalignment_controls": report.rejected_controls,
        "accepted_misalignment_controls": report.accepted_controls,
        "tolerances": cases,
        "frames": frames,
    });
    let path = capture_dir.join("native-parity-report.json");
    std::fs::write(
        &path,
        format!(
            "{}\n",
            serde_json::to_string_pretty(&body).map_err(|error| error.to_string())?
        ),
    )
    .map_err(|error| format!("write {}: {error}", path.display()))?;

    let mut markdown = String::from(
        "# Aligned native and browser frame parity\n\n\
         Text metrics only: coverage, painted extent, mean painted colour and a 16x16\n\
         colour grid. Tolerances are the committed per-case bounds; a neighbouring\n\
         frame of the same clip must fall outside them.\n\n\
         | Case | Time | Coverage native/browser | Mean native/browser | Reasons |\n\
         | --- | --- | --- | --- | --- |\n",
    );
    for frame in &report.frames {
        markdown.push_str(&format!(
            "| {} | {:.3}s | {:.0}/{:.0} | {:?}/{:?} | {} |\n",
            frame.case,
            frame.time_s,
            frame.native.coverage,
            frame.browser.coverage,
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
         Misalignment controls rejected: {} of {}.\n\
         Repeat native render identical: {}.\n",
        report.rejected.len(),
        report.rejected.len() + report.accepted_wrong.len(),
        report.rejected_controls.len(),
        report.rejected_controls.len() + report.accepted_controls.len(),
        report.repeat_identical
    ));
    let markdown_path = capture_dir.join("native-parity-report.md");
    std::fs::write(&markdown_path, markdown)
        .map_err(|error| format!("write {}: {error}", markdown_path.display()))?;
    Ok(path)
}

fn metal_instance() -> wgpu::Instance {
    let mut descriptor = wgpu::InstanceDescriptor::new_without_display_handle();
    descriptor.backends = wgpu::Backends::METAL;
    wgpu::Instance::new(descriptor)
}

fn load_document(project_root: &Path) -> Result<AnimDocument, String> {
    let path = project_root.join("animator.ron");
    let source = std::fs::read_to_string(&path)
        .map_err(|error| format!("read {}: {error}", path.display()))?;
    let document = AnimDocument::from_ron(&source)
        .map_err(|error| format!("parse {}: {error}", path.display()))?;
    document
        .validate()
        .map_err(|error| format!("validate {}: {error}", path.display()))?;
    Ok(document)
}

/// Decode every image the document's texture map names, keyed by asset id.
fn load_images(
    project_root: &Path,
    document: &AnimDocument,
) -> Result<BTreeMap<AssetId, TextureImage>, String> {
    let mut images = BTreeMap::new();
    for (asset, relative) in &document.textures {
        let path = project_root.join(relative);
        let (width, height, rgba) = read_png(&path)?;
        let image =
            TextureImage::from_rgba8(asset.clone(), width, height, TextureColorSpace::Srgb, rgba)
                .map_err(|error| format!("texture {}: {error:?}", asset))?;
        images.insert(asset.clone(), image);
    }
    Ok(images)
}

fn read_png(path: &Path) -> Result<(u32, u32, Vec<u8>), String> {
    let file =
        std::fs::File::open(path).map_err(|error| format!("open {}: {error}", path.display()))?;
    let mut decoder = png::Decoder::new(std::io::BufReader::new(file));
    decoder.set_transformations(
        png::Transformations::EXPAND | png::Transformations::ALPHA | png::Transformations::STRIP_16,
    );
    let mut reader = decoder
        .read_info()
        .map_err(|error| format!("decode {}: {error}", path.display()))?;
    let mut buffer = vec![0; reader.output_buffer_size().unwrap_or(0)];
    let info = reader
        .next_frame(&mut buffer)
        .map_err(|error| format!("decode {}: {error}", path.display()))?;
    buffer.truncate(info.buffer_size());
    if info.color_type != png::ColorType::Rgba || info.bit_depth != png::BitDepth::Eight {
        return Err(format!(
            "{} decodes to {:?} {:?}, expected 8-bit RGBA",
            path.display(),
            info.color_type,
            info.bit_depth
        ));
    }
    Ok((info.width, info.height, buffer))
}

fn write_png(path: &Path, width: u32, height: u32, rgba: &[u8]) -> Result<(), String> {
    let file = std::fs::File::create(path)
        .map_err(|error| format!("create {}: {error}", path.display()))?;
    let mut encoder = png::Encoder::new(std::io::BufWriter::new(file), width, height);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    encoder.set_compression(png::Compression::Balanced);
    let mut writer = encoder
        .write_header()
        .map_err(|error| format!("png header {}: {error}", path.display()))?;
    writer
        .write_image_data(rgba)
        .map_err(|error| format!("png data {}: {error}", path.display()))
}

/// One host device generation: adapter, device, queue, pipelines and sampler.
struct DeviceHost {
    device: wgpu::Device,
    queue: wgpu::Queue,
    adapter: wgpu::AdapterInfo,
    pipelines: Pipelines,
    sampler: wgpu::Sampler,
    white: wgpu::TextureView,
    /// Whether the adapter and device expose the timestamp query pair.
    timestamps: bool,
}

impl DeviceHost {
    fn new(instance: &wgpu::Instance) -> Result<Self, String> {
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
        let requested = wgpu::Features::TIMESTAMP_QUERY;
        let timestamps = adapter.features().contains(requested);
        let (device, queue) = pollster(adapter.request_device(&wgpu::DeviceDescriptor {
            label: Some("animator parity device"),
            required_features: if timestamps {
                requested
            } else {
                wgpu::Features::empty()
            },
            required_limits: wgpu::Limits::downlevel_defaults(),
            ..Default::default()
        }))
        .map_err(|error| format!("parity device request failed: {error}"))?;
        let pipelines = Pipelines::new(&device, &queue);
        let sampler = GpuAtlas::sampler(&device);
        let white = pipelines.white_view();
        Ok(Self {
            device,
            queue,
            adapter: info,
            pipelines,
            sampler,
            white,
            timestamps,
        })
    }

    /// Render one draw list into a fresh host target and read it back as
    /// straight-alpha RGBA8 rows, top row first.
    fn capture(
        &self,
        list: &avengine_animator_render::DrawList,
        resources: &RenderResources,
        width: u32,
        height: u32,
    ) -> Result<Vec<u8>, String> {
        self.capture_with_clear(list, resources, width, height, wgpu::Color::TRANSPARENT)
    }

    /// Render one draw list into a fresh host target cleared to `clear`.
    ///
    /// The aligned comparison clears transparent, so a PNG with the stage's own
    /// background shares one backdrop. The browser comparison passes the
    /// browser host's opaque backdrop instead, because both products then
    /// carry an identical alpha channel and the same clear colour.
    fn capture_with_clear(
        &self,
        list: &avengine_animator_render::DrawList,
        resources: &RenderResources,
        width: u32,
        height: u32,
        clear: wgpu::Color,
    ) -> Result<Vec<u8>, String> {
        let format = TargetFormat::new(wgpu::TextureFormat::Rgba8Unorm)
            .map_err(|error| format!("target format: {error}"))?;
        let prepared = PreparedFrame::prepare(&self.device, &self.queue, format, list)
            .map_err(|error| format!("prepare frame: {error}"))?;
        let texture = self.device.create_texture(&wgpu::TextureDescriptor {
            label: Some("animator parity target"),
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
                label: Some("animator parity encoder"),
            });
        {
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("animator parity pass"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &view,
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
            prepared.draw(&mut pass, &host);
        }
        self.queue.submit([encoder.finish()]);
        copy_pixels(&self.device, &self.queue, &texture, width, height)
    }
}

/// Copy the target into a host staging buffer and un-premultiply it, because
/// the contract has the target store associated colour and the browser PNG is
/// straight-alpha.
fn copy_pixels(
    device: &wgpu::Device,
    queue: &wgpu::Queue,
    texture: &wgpu::Texture,
    width: u32,
    height: u32,
) -> Result<Vec<u8>, String> {
    let bytes_per_row = (width * 4).div_ceil(256) * 256;
    let staging = device.create_buffer(&wgpu::BufferDescriptor {
        label: Some("animator parity readback"),
        size: u64::from(bytes_per_row) * u64::from(height),
        usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
        mapped_at_creation: false,
    });
    let mut encoder = device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
        label: Some("animator parity readback"),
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
        .map_err(|error| format!("poll readback: {error}"))?;
    receiver
        .recv()
        .map_err(|error| format!("map callback: {error}"))?
        .map_err(|error| format!("map readback: {error}"))?;
    let mapped = staging
        .slice(..)
        .get_mapped_range()
        .map_err(|error| format!("mapped range: {error}"))?;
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
            label: Some("animator parity uniform layout"),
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
            label: Some("animator parity texture layout"),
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
            label: Some("animator parity pipeline layout"),
            bind_group_layouts: &[Some(&uniform_layout), Some(&texture_layout)],
            immediate_size: 0,
        });
        let sprite_shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("animator parity sprite shader"),
            source: wgpu::ShaderSource::Wgsl(SPRITE_WGSL.into()),
        });
        let mesh_shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("animator parity mesh shader"),
            source: wgpu::ShaderSource::Wgsl(MESH_WGSL.into()),
        });
        const CORNERS: [wgpu::VertexAttribute; 1] = wgpu::vertex_attr_array![0 => Float32x2];
        const INSTANCE: [wgpu::VertexAttribute; 4] = wgpu::vertex_attr_array![
            1 => Float32x2, 2 => Float32x2, 3 => Float32x4, 4 => Float32x4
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
                "animator parity sprite pipeline",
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
                        array_stride: 48,
                        step_mode: wgpu::VertexStepMode::Instance,
                        attributes: &INSTANCE,
                    }),
                ],
                blend_mode(index),
            )
        });
        let mesh: [wgpu::RenderPipeline; 4] = std::array::from_fn(|index| {
            build(
                "animator parity mesh pipeline",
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
            label: Some("animator parity white texel"),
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
            &[255, 255, 255, 255],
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
            label: Some("animator parity uniform"),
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
            label: Some("animator parity uniform group"),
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
            label: Some("animator parity texture group"),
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
    ) {
        self.draws
            .lock()
            .expect("draw log")
            .push((key.clone(), kind));
        let (view, texture_px) = match &key.texture {
            Some(asset) => match self.resources.batch_texture(asset) {
                BatchTexture::Resident(texture) => (texture.view(), texture.size()),
                BatchTexture::Missing(_) => (self.white, [1, 1]),
            },
            None => (self.white, [1, 1]),
        };
        let uniforms = match kind {
            DrawKind::InstancedQuads => SpriteUniforms::new(self.target_px, key.region, texture_px)
                .expect("valid sprite uniform")
                .to_le_bytes()
                .to_vec(),
            DrawKind::Triangles => MeshUniforms::new(self.target_px, key.region, texture_px, tint)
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

#[cfg(test)]
mod tests {
    use super::*;

    /// A 4x4 image: clear border, one 2x2 opaque red block at (1,1).
    fn block() -> Vec<u8> {
        let mut rgba = vec![0_u8; 4 * 4 * 4];
        for y in 1..3 {
            for x in 1..3 {
                let offset = (y * 4 + x) * 4;
                rgba[offset..offset + 4].copy_from_slice(&[200, 40, 20, 255]);
            }
        }
        rgba
    }

    #[test]
    fn the_manifest_names_the_browser_capture_of_each_frame() {
        let path = std::env::temp_dir().join(format!(
            "native-frame-parity-cases-{}.json",
            std::process::id()
        ));
        let manifest = json!({
            "format": 1,
            "cases": [{
                "id": "sprites",
                "project": "examples/raptor",
                "clip": "walk",
                "width": 320,
                "height": 320,
                "camera": { "zoom": 0.25, "centerX": 0.0, "centerY": 0.0 },
                "frames": [{
                    "time_s": 0.0,
                    "browser": "runs/native-parity/browser/sprites@0.000.png",
                }],
            }],
        });
        std::fs::write(&path, manifest.to_string()).expect("write manifest");
        let cases = load_cases(&path).expect("the browser manifest parses");
        let _ = std::fs::remove_file(&path);
        assert_eq!(cases.len(), 1);
        assert_eq!(
            cases[0].frames[0].browser,
            PathBuf::from("runs/native-parity/browser/sprites@0.000.png")
        );
    }

    #[test]
    fn metrics_follow_the_documented_rules() {
        let metrics = metrics_of(4, 4, &block());
        assert_eq!(metrics.coverage, 4, "the four opaque pixels are painted");
        assert_eq!(metrics.bbox, Some([1, 1, 2, 2]));
        assert_eq!(metrics.mean, [200, 40, 20]);
        // A 4-pixel row spans four cell rows and columns, so each painted pixel
        // fills one cell of the 16x16 grid and every other cell stays empty.
        assert_eq!(metrics.grid.iter().sum::<u32>(), 4);
        let painted: Vec<usize> = metrics
            .grid
            .iter()
            .enumerate()
            .filter(|(_, count)| **count == 1)
            .map(|(cell, _)| cell)
            .collect();
        assert_eq!(painted, vec![68, 72, 132, 136]);
        for cell in painted {
            assert_eq!(&metrics.colours[cell * 3..cell * 3 + 3], &[200, 40, 20]);
        }
    }

    #[test]
    fn an_empty_frame_has_no_extent() {
        let metrics = metrics_of(4, 4, &vec![0_u8; 64]);
        assert_eq!(metrics.coverage, 0);
        assert_eq!(metrics.bbox, None);
        assert_eq!(metrics.mean, [0, 0, 0]);
    }

    #[test]
    fn reasons_reject_a_moved_extent_and_accept_an_equal_one() {
        let reference = metrics_of(4, 4, &block());
        let tolerance = Tolerance::for_case("sprites");
        assert!(reasons(&reference, &reference, &tolerance, true).is_empty());

        let mut moved = block();
        for pixel in moved.chunks_exact_mut(4) {
            pixel.copy_from_slice(&[0, 0, 0, 0]);
        }
        let target = (2 * 4 + 2) * 4;
        moved[target..target + 4].copy_from_slice(&[200, 40, 20, 255]);
        let shifted = metrics_of(4, 4, &moved);
        let flagged = reasons(&reference, &shifted, &tolerance, true);
        assert!(!flagged.is_empty(), "a moved silhouette must be rejected");
    }

    #[test]
    fn colour_is_skipped_when_a_case_declares_no_document_colour() {
        let dark = metrics_of(4, 4, &block());
        let mut bright = Vec::new();
        for value in block().chunks_exact(4) {
            bright.extend_from_slice(&[value[0].saturating_add(40), value[1], value[2], value[3]]);
        }
        let other = metrics_of(4, 4, &bright);
        let tolerance = Tolerance::for_case("mask");
        assert!(
            !reasons(&dark, &other, &tolerance, true).is_empty(),
            "geometry-only cases still compare geometry"
        );
        assert!(
            reasons(&dark, &other, &tolerance, false).is_empty(),
            "a shape-only case does not claim colour parity"
        );
    }

    #[test]
    fn a_white_envelope_is_rejected_for_the_orbit_artwork() {
        // The artwork case declares document colour, so the plain-white envelopes
        // the Rust stages drew before the parts shipped must fail on the same
        // geometry the real parts paint.
        let reference = metrics_of(4, 4, &block());
        let mut white = vec![0_u8; 4 * 4 * 4];
        for y in 1..3 {
            for x in 1..3 {
                let offset = (y * 4 + x) * 4;
                white[offset..offset + 4].copy_from_slice(&[255, 255, 255, 255]);
            }
        }
        let envelope = metrics_of(4, 4, &white);
        assert_eq!(envelope.coverage, reference.coverage);
        assert_eq!(envelope.bbox, reference.bbox);
        assert!(
            !reasons(&reference, &envelope, &Tolerance::for_case("orbit"), true).is_empty(),
            "a white envelope must not pass the orbit colour bound"
        );
    }

    #[test]
    fn every_case_tolerance_is_tighter_than_pixel_equality_claims() {
        for id in ["sprites", "tint", "meshes", "mask", "motion", "orbit"] {
            let tolerance = Tolerance::for_case(id);
            assert!(tolerance.coverage < 0.10, "{id}: coverage bound");
            assert!(tolerance.grid_l1 < 0.10, "{id}: grid bound");
            assert!(tolerance.bbox <= 4, "{id}: extent bound");
        }
    }

    #[test]
    fn unpremultiply_rounds_back_to_the_straight_value() {
        assert_eq!(unpremultiply([0, 0, 0, 0]), [0, 0, 0, 0]);
        assert_eq!(unpremultiply([10, 20, 30, 255]), [10, 20, 30, 255]);
        assert_eq!(unpremultiply([100, 50, 0, 128]), [199, 100, 0, 128]);
    }
}
