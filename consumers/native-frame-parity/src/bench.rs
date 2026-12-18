//! Frame-cost benchmark over the parity fixtures and dense synthetic meshes.
//!
//! This module measures the native half of the render contract on a real host
//! device, one phase at a time: runtime sampling and draw-list build, CPU plan,
//! device preparation, pass recording, queue submission, GPU pass span and
//! readback. It reuses the production `avengine-animator-render` path and the
//! same committed projects, clips and times as the parity comparison, then adds
//! synthetic dense meshes so geometry upload and draw cost can be scaled
//! independently of a hand-authored fixture.
//!
//! Every measurement is a host wall-clock duration except the GPU span, which
//! comes from a timestamp query pair written inside the render pass. A host
//! without timestamp queries reports the GPU span as unavailable instead of
//! inferring it from a blocking readback.

use std::collections::BTreeMap;
use std::hint::black_box;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use avengine_animator_render::{
    Camera, DrawItem, DrawList, Frame, FramePlan, Geometry, MeshVertex, PreparedFrame,
    QuadInstance, RenderResources, TargetFormat, TextureBinding, TextureImage, Viewport,
};
use avengine_animator_runtime::SampleRequest;
use avengine_animator_schema::{
    AnimDocument, AssetId, AttachmentId, BlendMode, LayerId, SlotColor, SlotId, Vec2,
};
use serde_json::json;

use crate::{BatchHost, DeviceHost, copy_pixels, load_document, load_images};

/// Frames measured per case after warmup.
pub const DEFAULT_FRAMES: usize = 40;
/// Warmup frames discarded before the measured frames.
pub const DEFAULT_WARMUP: usize = 10;

/// One benchmark workload: a committed parity case or a dense synthetic mesh.
#[derive(Clone, Copy, Debug)]
pub struct CaseSpec {
    /// Case id used in the report.
    pub id: &'static str,
    /// Project directory relative to the repository root, when it is a rig.
    pub project: Option<&'static str>,
    /// Clip sampled for a rig, when it is a clip rather than a named pose.
    pub clip: Option<&'static str>,
    /// Clip time in seconds.
    pub time_s: f64,
    /// Output width and height in pixels.
    pub size: u32,
    /// Camera origin in rig units.
    pub center: [f64; 2],
    /// Camera zoom in pixels per rig unit.
    pub zoom: f64,
    /// Grid side for a synthetic dense mesh, `None` for a rig case.
    pub dense: Option<u32>,
}

/// The fixed workload set. The five rig cases use the parity projects, clips
/// and times; the two dense cases reuse `examples/fabric`'s committed texture on
/// a synthetic grid, so their cost is geometry and not artwork.
pub const CASES: [CaseSpec; 7] = [
    CaseSpec {
        id: "sprites",
        project: Some("examples/raptor"),
        clip: Some("walk"),
        time_s: 0.42,
        size: 512,
        center: [0.0, 180.0],
        zoom: 1.6,
        dense: None,
    },
    CaseSpec {
        id: "tint",
        project: Some("examples/raptor"),
        clip: Some("roar"),
        time_s: 0.7,
        size: 512,
        center: [0.0, 180.0],
        zoom: 1.6,
        dense: None,
    },
    CaseSpec {
        id: "mesh",
        project: Some("examples/fabric"),
        clip: Some("breeze"),
        time_s: 0.6,
        size: 512,
        center: [100.0, 40.0],
        zoom: 2.0,
        dense: None,
    },
    CaseSpec {
        id: "mask",
        project: Some("reference/marionette"),
        clip: Some("wave"),
        time_s: 0.75,
        size: 512,
        center: [0.0, 120.0],
        zoom: 1.5,
        dense: None,
    },
    CaseSpec {
        id: "motion",
        project: Some("examples/spineboy"),
        clip: Some("run"),
        time_s: 0.3,
        size: 512,
        center: [0.0, 180.0],
        zoom: 1.6,
        dense: None,
    },
    CaseSpec {
        id: "dense-4k",
        project: None,
        clip: None,
        time_s: 0.0,
        size: 512,
        center: [0.0, 0.0],
        zoom: 1.0,
        dense: Some(64),
    },
    CaseSpec {
        id: "dense-16k",
        project: None,
        clip: None,
        time_s: 0.0,
        size: 512,
        center: [0.0, 0.0],
        zoom: 1.0,
        dense: Some(128),
    },
];

/// Min, median, p95 and max of one phase over the measured frames.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct PhaseStats {
    /// Smallest sample in milliseconds.
    pub min_ms: f64,
    /// Median sample in milliseconds.
    pub median_ms: f64,
    /// Nearest-rank 95th percentile in milliseconds.
    pub p95_ms: f64,
    /// Largest sample in milliseconds.
    pub max_ms: f64,
    /// Number of samples.
    pub samples: usize,
}

impl PhaseStats {
    /// Build the summary of one millisecond series.
    #[must_use]
    pub fn new(mut samples: Vec<f64>) -> Self {
        if samples.is_empty() {
            return Self::default();
        }
        samples.sort_by(f64::total_cmp);
        let count = samples.len();
        let rank = ((count as f64) * 0.95).ceil() as usize;
        Self {
            min_ms: samples[0],
            median_ms: median(&samples),
            p95_ms: samples[rank.saturating_sub(1).min(count - 1)],
            max_ms: samples[count - 1],
            samples: count,
        }
    }
}

fn median(sorted: &[f64]) -> f64 {
    let middle = sorted.len() / 2;
    if sorted.len().is_multiple_of(2) {
        (sorted[middle - 1] + sorted[middle]) / 2.0
    } else {
        sorted[middle]
    }
}

/// The phases of one measured frame, in milliseconds.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct FrameTiming {
    /// Runtime sample and draw-list build, `None` for a synthetic mesh.
    pub sample_ms: Option<f64>,
    /// CPU frame plan, including clip application.
    pub plan_ms: f64,
    /// Device buffers, target texture and queued writes.
    pub prepare_ms: f64,
    /// Command encoding and draw recording.
    pub record_ms: f64,
    /// `Queue::submit` wall time; the GPU may still be running afterwards.
    pub submit_ms: f64,
    /// Staging copy, device poll and unmap, which include GPU completion.
    pub readback_ms: f64,
    /// GPU span between the two timestamp writes, when the adapter supports it.
    pub gpu_ms: Option<f64>,
    /// Whole frame from the caller's sample start to the end of readback.
    pub wall_ms: f64,
    /// Batches recorded in the pass.
    pub draws: usize,
    /// Instanced quad count.
    pub quad_instances: usize,
    /// Mesh vertex count.
    pub mesh_vertices: usize,
    /// Mesh index count.
    pub mesh_indices: usize,
}

impl FrameTiming {
    /// Bytes of per-frame CPU geometry the prepared buffers hold.
    #[must_use]
    pub fn geometry_bytes(&self) -> usize {
        self.quad_instances * QuadInstance::BYTE_SIZE
            + self.mesh_vertices * MeshVertex::BYTE_SIZE
            + self.mesh_indices * size_of::<u32>()
    }
}

/// Per-case result of the benchmark.
#[derive(Clone, Debug)]
pub struct CaseReport {
    /// Case id.
    pub id: String,
    /// Project directory, when the case is a rig.
    pub project: Option<String>,
    /// Clip, when the case samples one.
    pub clip: Option<String>,
    /// Clip time in seconds.
    pub time_s: f64,
    /// Target width and height.
    pub size: u32,
    /// Batches recorded in one warm frame.
    pub draws: usize,
    /// Instanced quads in one warm frame.
    pub quad_instances: usize,
    /// Mesh vertices in one warm frame.
    pub mesh_vertices: usize,
    /// Mesh triangles in one warm frame.
    pub mesh_triangles: usize,
    /// Resident textures after upload.
    pub textures: usize,
    /// Resident texture bytes (`width * height * 4` per uploaded image).
    pub texture_bytes: usize,
    /// CPU geometry bytes in one prepared frame.
    pub geometry_bytes: usize,
    /// Cold first-frame timing on a fresh device, including first pipeline use.
    pub cold: FrameTiming,
    /// Texture upload wall time on that fresh device.
    pub upload_ms: f64,
    /// Warm statistics per phase.
    pub sample: Option<PhaseStats>,
    /// CPU plan statistics.
    pub plan: PhaseStats,
    /// Device preparation statistics.
    pub prepare: PhaseStats,
    /// Recording statistics.
    pub record: PhaseStats,
    /// Submission statistics.
    pub submit: PhaseStats,
    /// Readback statistics.
    pub readback: PhaseStats,
    /// GPU pass statistics, absent without timestamp queries.
    pub gpu: Option<PhaseStats>,
    /// Whole warm frame statistics.
    pub wall: PhaseStats,
}

/// The complete benchmark receipt.
#[derive(Clone, Debug)]
pub struct BenchmarkReport {
    /// Adapter name, for example `Apple M1`.
    pub adapter: String,
    /// Adapter backend.
    pub backend: String,
    /// Adapter driver string as reported.
    pub driver: String,
    /// Whether the adapter exposed both timestamp query features.
    pub timestamps: bool,
    /// Timestamp period in nanoseconds, when available.
    pub timestamp_period_ns: Option<f64>,
    /// Warmup frames discarded per case.
    pub warmup: usize,
    /// Measured frames per case.
    pub frames: usize,
    /// One row per workload, in run order.
    pub cases: Vec<CaseReport>,
}

impl BenchmarkReport {
    /// Plain-text receipt for the terminal.
    #[must_use]
    pub fn summary(&self) -> String {
        let mut text = String::new();
        text.push_str("native frame benchmark\n");
        text.push_str(&format!(
            "adapter: {} ({}, driver {})\n",
            self.adapter, self.backend, self.driver
        ));
        text.push_str(&format!(
            "timestamps: {} (period {} ns), warmup {}, frames {}\n",
            if self.timestamps {
                "available"
            } else {
                "unavailable"
            },
            self.timestamp_period_ns
                .map_or_else(|| "n/a".to_owned(), |period| format!("{period:.3}")),
            self.warmup,
            self.frames
        ));
        for case in &self.cases {
            text.push_str(&format!(
                "\n{} ({}x{}, {})\n",
                case.id,
                case.size,
                case.size,
                case.project.as_deref().unwrap_or("synthetic dense mesh")
            ));
            text.push_str(&format!(
                "  draws {}, quads {}, mesh triangles {}, textures {} ({} B), geometry {} B\n",
                case.draws,
                case.quad_instances,
                case.mesh_triangles,
                case.textures,
                case.texture_bytes,
                case.geometry_bytes
            ));
            text.push_str(&format!(
                "  cold wall {:.3} ms, upload {:.3} ms{}\n",
                case.cold.wall_ms,
                case.upload_ms,
                case.cold
                    .gpu_ms
                    .map_or_else(String::new, |gpu| format!(", cold gpu {gpu:.3} ms"))
            ));
            let phase = |label: &str, stats: &PhaseStats| {
                format!("{label} {:.3}/{:.3}", stats.median_ms, stats.p95_ms)
            };
            let mut parts = Vec::new();
            if let Some(sample) = &case.sample {
                parts.push(phase("sample", sample));
            }
            parts.push(phase("plan", &case.plan));
            parts.push(phase("prepare", &case.prepare));
            parts.push(phase("record", &case.record));
            parts.push(phase("submit", &case.submit));
            parts.push(phase("readback", &case.readback));
            if let Some(gpu) = &case.gpu {
                parts.push(phase("gpu", gpu));
            }
            parts.push(format!(
                "wall {:.3}/{:.3}",
                case.wall.median_ms, case.wall.p95_ms
            ));
            text.push_str(&format!("  warm median/p95 ms: {}\n", parts.join(", ")));
        }
        if self.cases.iter().all(|case| case.gpu.is_none()) {
            text.push_str("\ngpu: unavailable on this adapter; readback includes GPU completion\n");
        }
        text
    }

    /// JSON receipt with every phase sample summary and the cold frame.
    #[must_use]
    pub fn to_json(&self) -> serde_json::Value {
        let stats = |stats: &PhaseStats| {
            json!({
                "min_ms": round(stats.min_ms),
                "median_ms": round(stats.median_ms),
                "p95_ms": round(stats.p95_ms),
                "max_ms": round(stats.max_ms),
                "samples": stats.samples,
            })
        };
        let timing = |timing: &FrameTiming| {
            json!({
                "sample_ms": timing.sample_ms.map(round),
                "plan_ms": round(timing.plan_ms),
                "prepare_ms": round(timing.prepare_ms),
                "record_ms": round(timing.record_ms),
                "submit_ms": round(timing.submit_ms),
                "readback_ms": round(timing.readback_ms),
                "gpu_ms": timing.gpu_ms.map(round),
                "wall_ms": round(timing.wall_ms),
                "draws": timing.draws,
                "quad_instances": timing.quad_instances,
                "mesh_vertices": timing.mesh_vertices,
                "mesh_indices": timing.mesh_indices,
            })
        };
        json!({
            "adapter": self.adapter,
            "backend": self.backend,
            "driver": self.driver,
            "timestamps": self.timestamps,
            "timestamp_period_ns": self.timestamp_period_ns,
            "warmup": self.warmup,
            "frames": self.frames,
            "cases": self.cases.iter().map(|case| json!({
                "id": case.id,
                "project": case.project,
                "clip": case.clip,
                "time_s": case.time_s,
                "size": [case.size, case.size],
                "draws": case.draws,
                "quad_instances": case.quad_instances,
                "mesh_vertices": case.mesh_vertices,
                "mesh_triangles": case.mesh_triangles,
                "textures": case.textures,
                "texture_bytes": case.texture_bytes,
                "geometry_bytes": case.geometry_bytes,
                "upload_ms": round(case.upload_ms),
                "cold": timing(&case.cold),
                "warm": {
                    "sample": case.sample.as_ref().map(stats),
                    "plan": stats(&case.plan),
                    "prepare": stats(&case.prepare),
                    "record": stats(&case.record),
                    "submit": stats(&case.submit),
                    "readback": stats(&case.readback),
                    "gpu": case.gpu.as_ref().map(stats),
                    "wall": stats(&case.wall),
                },
            })).collect::<Vec<_>>(),
        })
    }

    /// Markdown receipt with one row per case.
    #[must_use]
    pub fn to_markdown(&self) -> String {
        let mut text = String::from("# Native frame benchmark\n\n");
        text.push_str(&format!(
            "Adapter `{}`, backend `{}`, driver `{}`, timestamps {}, warmup {}, measured {} frames per case.\n\n",
            self.adapter,
            self.backend,
            self.driver,
            if self.timestamps { "available" } else { "unavailable" },
            self.warmup,
            self.frames
        ));
        text.push_str("All times are milliseconds, median/p95 over the measured frames. `gpu` is the timestamp-query span inside the render pass; every other column is host wall time.\n\n");
        text.push_str("| Case | Draws | Quads | Mesh tri | Cold wall | Upload | Sample | Plan | Prepare | Record | Submit | Readback | GPU | Wall |\n");
        text.push_str("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |\n");
        for case in &self.cases {
            let pair = |stats: &PhaseStats| format!("{:.3}/{:.3}", stats.median_ms, stats.p95_ms);
            text.push_str(&format!(
                "| `{}` | {} | {} | {} | {:.3} | {:.3} | {} | {} | {} | {} | {} | {} | {} | {} |\n",
                case.id,
                case.draws,
                case.quad_instances,
                case.mesh_triangles,
                case.cold.wall_ms,
                case.upload_ms,
                case.sample.as_ref().map_or_else(|| "n/a".to_owned(), pair),
                pair(&case.plan),
                pair(&case.prepare),
                pair(&case.record),
                pair(&case.submit),
                pair(&case.readback),
                case.gpu.as_ref().map_or_else(|| "n/a".to_owned(), pair),
                pair(&case.wall),
            ));
        }
        text.push_str("\nMemory rows are resident texture bytes (`width * height * 4` per uploaded image) and per-frame CPU geometry bytes; neither is an adapter allocator statistic.\n\n");
        text.push_str("| Case | Textures | Texture bytes | Frame geometry bytes |\n| --- | ---: | ---: | ---: |\n");
        for case in &self.cases {
            text.push_str(&format!(
                "| `{}` | {} | {} | {} |\n",
                case.id, case.textures, case.texture_bytes, case.geometry_bytes
            ));
        }
        text
    }
}

fn round(value: f64) -> f64 {
    (value * 1000.0).round() / 1000.0
}

/// Run every case once, cold then warm, and return the receipt.
///
/// # Errors
///
/// Returns an error when a project cannot be read, a frame cannot be prepared,
/// or the benchmark output cannot be written.
pub fn benchmark(
    repo_root: &Path,
    output: &Path,
    warmup: usize,
    frames: usize,
) -> Result<BenchmarkReport, String> {
    let instance = crate::metal_instance();
    let mut reports = Vec::with_capacity(CASES.len());
    let mut adapter = None;
    for spec in CASES {
        let case = run_case(&instance, repo_root, &spec, warmup, frames)?;
        if adapter.is_none() {
            adapter = Some(case.0.clone());
        }
        reports.push(case.1);
    }
    let (adapter, backend, driver, timestamps, period) =
        adapter.ok_or_else(|| "no benchmark case ran".to_owned())?;
    let report = BenchmarkReport {
        adapter,
        backend,
        driver,
        timestamps,
        timestamp_period_ns: period,
        warmup,
        frames,
        cases: reports,
    };
    std::fs::create_dir_all(output)
        .map_err(|error| format!("create {}: {error}", output.display()))?;
    let json_path = output.join("native-bench-report.json");
    std::fs::write(
        &json_path,
        serde_json::to_string_pretty(&report.to_json())
            .map_err(|error| format!("encode report: {error}"))?,
    )
    .map_err(|error| format!("write {}: {error}", json_path.display()))?;
    let markdown_path = output.join("native-bench-report.md");
    std::fs::write(&markdown_path, report.to_markdown())
        .map_err(|error| format!("write {}: {error}", markdown_path.display()))?;
    Ok(report)
}

type Images = BTreeMap<AssetId, TextureImage>;
type RigSource = (AnimDocument, SampleRequest, Camera);

type RunReceipt = (String, String, String, bool, Option<f64>);

fn run_case(
    instance: &wgpu::Instance,
    repo_root: &Path,
    spec: &CaseSpec,
    warmup: usize,
    frames: usize,
) -> Result<(RunReceipt, CaseReport), String> {
    let host = DeviceHost::new(instance)?;
    let adapter = (
        host.adapter.name.clone(),
        format!("{:?}", host.adapter.backend),
        host.adapter.driver.clone(),
        host.timestamps,
        host.timestamps
            .then(|| f64::from(host.queue.get_timestamp_period())),
    );
    let clock = TimestampClock::new(&host);
    let mut resources = RenderResources::new(1);
    let (images, list, frame_builder): (Images, Option<DrawList>, Option<RigSource>) =
        match (spec.project, spec.dense) {
            (Some(project), _) => {
                let root = repo_root.join(project);
                let document = load_document(&root)?;
                let images = load_images(&root, &document)?;
                let clip = spec
                    .clip
                    .ok_or_else(|| format!("{}: a rig case needs a clip", spec.id))?;
                let request = SampleRequest::clip(
                    clip.to_owned(),
                    document.default_skin.clone(),
                    spec.time_s,
                );
                let camera = Camera::new(
                    Viewport::new(f64::from(spec.size), f64::from(spec.size), 1.0)
                        .map_err(|error| format!("{}: viewport: {error}", spec.id))?,
                    Vec2::new(spec.center[0], spec.center[1]),
                    [0.5, 0.5],
                    spec.zoom,
                )
                .map_err(|error| format!("{}: camera: {error}", spec.id))?;
                (images, None, Some((document, request, camera)))
            }
            (None, Some(side)) => {
                let root = repo_root.join("examples/fabric");
                let document = load_document(&root)?;
                let images = load_images(&root, &document)?;
                let asset = images
                    .keys()
                    .next()
                    .cloned()
                    .ok_or_else(|| format!("{}: fabric has no texture asset", spec.id))?;
                let list = dense_mesh(asset, side);
                (images, Some(list), None)
            }
            (None, None) => return Err(format!("{}: case has no workload", spec.id)),
        };

    let upload_start = Instant::now();
    resources.load(&host.device, &host.queue, images.values());
    let upload_ms = elapsed_ms(upload_start);
    let texture_bytes: usize = images
        .values()
        .map(|image| image.width() as usize * image.height() as usize * 4)
        .sum();

    let build = |spec: &CaseSpec| -> Result<(Option<f64>, DrawList), String> {
        match (&frame_builder, &list) {
            (Some((document, request, camera)), _) => {
                let start = Instant::now();
                let frame = Frame::from_document_with_camera(document, request, *camera)
                    .map_err(|error| format!("{}: frame: {error}", spec.id))?;
                let sample_ms = elapsed_ms(start);
                Ok((Some(sample_ms), frame.list))
            }
            (None, Some(list)) => Ok((None, list.clone())),
            _ => Err(format!("{}: no frame source", spec.id)),
        }
    };

    let (cold_sample, cold_list) = build(spec)?;
    let cold = measure_frame(
        &host,
        &resources,
        &cold_list,
        spec.size,
        cold_sample,
        clock.as_ref(),
    )?;

    for _ in 0..warmup {
        let (sample, list) = build(spec)?;
        let _ = measure_frame(&host, &resources, &list, spec.size, sample, clock.as_ref())?;
    }

    let mut timings = Vec::with_capacity(frames);
    for _ in 0..frames {
        let (sample, list) = build(spec)?;
        timings.push(measure_frame(
            &host,
            &resources,
            &list,
            spec.size,
            sample,
            clock.as_ref(),
        )?);
    }
    if timings.is_empty() {
        return Err(format!("{}: no measured frames", spec.id));
    }
    let series = |pick: &dyn Fn(&FrameTiming) -> Option<f64>| -> Option<PhaseStats> {
        let values: Vec<f64> = timings.iter().filter_map(pick).collect();
        (values.len() == timings.len()).then(|| PhaseStats::new(values))
    };
    let sample = series(&|timing| timing.sample_ms);
    let plan = PhaseStats::new(timings.iter().map(|timing| timing.plan_ms).collect());
    let prepare = PhaseStats::new(timings.iter().map(|timing| timing.prepare_ms).collect());
    let record = PhaseStats::new(timings.iter().map(|timing| timing.record_ms).collect());
    let submit = PhaseStats::new(timings.iter().map(|timing| timing.submit_ms).collect());
    let readback = PhaseStats::new(timings.iter().map(|timing| timing.readback_ms).collect());
    let gpu = series(&|timing| timing.gpu_ms);
    let wall = PhaseStats::new(timings.iter().map(|timing| timing.wall_ms).collect());
    let last = timings[timings.len() - 1];
    let case = CaseReport {
        id: spec.id.to_owned(),
        project: spec.project.map(str::to_owned),
        clip: spec.clip.map(str::to_owned),
        time_s: spec.time_s,
        size: spec.size,
        draws: last.draws,
        quad_instances: last.quad_instances,
        mesh_vertices: last.mesh_vertices,
        mesh_triangles: last.mesh_indices / 3,
        textures: resources.len(),
        texture_bytes,
        geometry_bytes: last.geometry_bytes(),
        cold,
        upload_ms,
        sample,
        plan,
        prepare,
        record,
        submit,
        readback,
        gpu,
        wall,
    };
    Ok((adapter, case))
}

/// A grid mesh with the committed cloth texture, for dense geometry cost.
///
/// The grid spans 400x400 pixels inside a 512-pixel target. One item means one
/// batch, so the draw count reports the mesh path rather than the run merging
/// of a textured rig. Indices are the same two triangles per cell a document
/// mesh publishes.
#[must_use]
pub fn dense_mesh(asset: AssetId, side: u32) -> DrawList {
    let side = side.max(2);
    let count = (side * side) as usize;
    let mut positions_px = Vec::with_capacity(count);
    let mut uvs = Vec::with_capacity(count);
    let span = 400.0_f32;
    let step = span / (side - 1) as f32;
    for y in 0..side {
        for x in 0..side {
            positions_px.push([56.0 + x as f32 * step, 56.0 + y as f32 * step]);
            uvs.push([x as f32 / (side - 1) as f32, y as f32 / (side - 1) as f32]);
        }
    }
    let mut indices = Vec::with_capacity(count * 6);
    for y in 0..side - 1 {
        for x in 0..side - 1 {
            let base = y * side + x;
            indices.extend_from_slice(&[base, base + 1, base + side]);
            indices.extend_from_slice(&[base + 1, base + side + 1, base + side]);
        }
    }
    DrawList {
        items: vec![DrawItem {
            slot: SlotId::new("dense.slot"),
            attachment: AttachmentId::new("dense.mesh"),
            layer: LayerId::new("dense.layer"),
            draw_order: 0,
            blend: BlendMode::Normal,
            tint: SlotColor::WHITE,
            dark_tint: None,
            texture: Some(TextureBinding {
                asset,
                region: None,
            }),
            clip: None,
            geometry: Geometry::Mesh {
                positions_px,
                uvs,
                indices,
            },
        }],
        clips: Vec::new(),
    }
}

struct TimestampClock {
    query: wgpu::QuerySet,
    resolve: wgpu::Buffer,
    staging: wgpu::Buffer,
    period_ns: f64,
}

impl TimestampClock {
    fn new(host: &DeviceHost) -> Option<Self> {
        if !host.timestamps {
            return None;
        }
        let query = host.device.create_query_set(&wgpu::QuerySetDescriptor {
            label: Some("animator bench timestamps"),
            ty: wgpu::QueryType::Timestamp,
            count: 2,
        });
        let resolve = host.device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("animator bench timestamp resolve"),
            size: 16,
            usage: wgpu::BufferUsages::QUERY_RESOLVE | wgpu::BufferUsages::COPY_SRC,
            mapped_at_creation: false,
        });
        let staging = host.device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("animator bench timestamp staging"),
            size: 16,
            usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });
        Some(Self {
            query,
            resolve,
            staging,
            period_ns: f64::from(host.queue.get_timestamp_period()),
        })
    }

    fn read_ms(&self, device: &wgpu::Device) -> Result<f64, String> {
        let (sender, receiver) = std::sync::mpsc::channel();
        self.staging
            .slice(..)
            .map_async(wgpu::MapMode::Read, move |result| {
                let _ = sender.send(result);
            });
        device
            .poll(wgpu::PollType::wait_indefinitely())
            .map_err(|error| format!("poll timestamps: {error}"))?;
        receiver
            .recv()
            .map_err(|error| format!("timestamp map callback: {error}"))?
            .map_err(|error| format!("map timestamps: {error}"))?;
        let mapped = self
            .staging
            .slice(..)
            .get_mapped_range()
            .map_err(|error| format!("mapped timestamps: {error}"))?;
        let begin = u64::from_le_bytes(
            mapped[0..8]
                .try_into()
                .map_err(|_| "timestamp slice".to_owned())?,
        );
        let end = u64::from_le_bytes(
            mapped[8..16]
                .try_into()
                .map_err(|_| "timestamp slice".to_owned())?,
        );
        drop(mapped);
        self.staging.unmap();
        Ok(end.wrapping_sub(begin) as f64 * self.period_ns / 1_000_000.0)
    }
}

fn measure_frame(
    host: &DeviceHost,
    resources: &RenderResources,
    list: &DrawList,
    size: u32,
    sample_ms: Option<f64>,
    clock: Option<&TimestampClock>,
) -> Result<FrameTiming, String> {
    let start = sample_ms.map_or_else(Instant::now, |sample| {
        Instant::now() - Duration::from_secs_f64(sample / 1000.0)
    });
    let plan_start = Instant::now();
    let plan = FramePlan::from_draw_list(list).map_err(|error| format!("frame plan: {error}"))?;
    black_box(&plan);
    let plan_ms = elapsed_ms(plan_start);

    let format = TargetFormat::new(wgpu::TextureFormat::Rgba8Unorm)
        .map_err(|error| format!("target format: {error}"))?;
    let prepare_start = Instant::now();
    let prepared = PreparedFrame::prepare(&host.device, &host.queue, format, list)
        .map_err(|error| format!("prepare frame: {error}"))?;
    let texture = host.device.create_texture(&wgpu::TextureDescriptor {
        label: Some("animator bench target"),
        size: wgpu::Extent3d {
            width: size,
            height: size,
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
    let prepare_ms = elapsed_ms(prepare_start);

    let draws = std::sync::Mutex::new(Vec::new());
    let batch_host = BatchHost {
        device: &host.device,
        pipelines: &host.pipelines,
        sampler: &host.sampler,
        resources,
        white: &host.white,
        target_px: [size as f32, size as f32],
        draws: &draws,
    };
    let record_start = Instant::now();
    let mut encoder = host
        .device
        .create_command_encoder(&wgpu::CommandEncoderDescriptor {
            label: Some("animator bench encoder"),
        });
    {
        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("animator bench pass"),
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
            timestamp_writes: clock.map(|clock| wgpu::RenderPassTimestampWrites {
                query_set: &clock.query,
                beginning_of_pass_write_index: Some(0),
                end_of_pass_write_index: Some(1),
            }),
            occlusion_query_set: None,
            multiview_mask: None,
        });
        prepared.draw(&mut pass, &batch_host);
    }
    if let Some(clock) = clock {
        encoder.resolve_query_set(&clock.query, 0..2, &clock.resolve, 0);
        encoder.copy_buffer_to_buffer(&clock.resolve, 0, &clock.staging, 0, 16);
    }
    let command = encoder.finish();
    let record_ms = elapsed_ms(record_start);

    let submit_start = Instant::now();
    host.queue.submit([command]);
    let submit_ms = elapsed_ms(submit_start);

    let readback_start = Instant::now();
    let pixels = copy_pixels(&host.device, &host.queue, &texture, size, size)?;
    black_box(pixels.len());
    let readback_ms = elapsed_ms(readback_start);
    let gpu_ms = clock.map(|clock| clock.read_ms(&host.device)).transpose()?;

    let recorded = draws.lock().expect("draw log").clone();
    Ok(FrameTiming {
        sample_ms,
        plan_ms,
        prepare_ms,
        record_ms,
        submit_ms,
        readback_ms,
        gpu_ms,
        wall_ms: elapsed_ms(start),
        draws: recorded.len(),
        quad_instances: plan.quad_instances.len(),
        mesh_vertices: plan.mesh_vertices.len(),
        mesh_indices: plan.mesh_indices.len(),
    })
}

fn elapsed_ms(start: Instant) -> f64 {
    start.elapsed().as_secs_f64() * 1000.0
}

/// One output path for a benchmark run, used by the binary and tests.
#[must_use]
pub fn output_dir(repo_root: &Path) -> PathBuf {
    repo_root.join("runs/native-bench")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn phase_stats_use_nearest_rank_p95() {
        let stats = PhaseStats::new((1..=100).map(f64::from).collect());
        assert_eq!(stats.min_ms, 1.0);
        assert_eq!(stats.median_ms, 50.5);
        assert_eq!(stats.p95_ms, 95.0);
        assert_eq!(stats.max_ms, 100.0);
        assert_eq!(stats.samples, 100);
    }

    #[test]
    fn dense_mesh_has_one_batch_and_consistent_topology() {
        let list = dense_mesh(AssetId::new("fabric"), 4);
        assert_eq!(list.items.len(), 1);
        let plan = FramePlan::from_draw_list(&list).expect("dense plan");
        assert_eq!(plan.draws.len(), 1);
        assert_eq!(plan.mesh_vertices.len(), 16);
        assert_eq!(plan.mesh_indices.len(), 9 * 6);
        assert!(matches!(list.items[0].geometry, Geometry::Mesh { .. }));
    }

    #[test]
    fn geometry_bytes_follow_the_plan_layouts() {
        let timing = FrameTiming {
            quad_instances: 2,
            mesh_vertices: 3,
            mesh_indices: 4,
            ..FrameTiming::default()
        };
        assert_eq!(
            timing.geometry_bytes(),
            2 * QuadInstance::BYTE_SIZE + 3 * MeshVertex::BYTE_SIZE + 16
        );
    }

    #[test]
    fn one_dense_case_measures_every_phase_on_a_real_device() {
        let repo_root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../..")
            .canonicalize()
            .expect("repository root");
        let instance = crate::metal_instance();
        let spec = CASES[5];
        let (_, case) = match run_case(&instance, &repo_root, &spec, 1, 3) {
            Ok(result) => result,
            Err(error) if error.starts_with("no Metal adapter") => {
                eprintln!("skipped: {error}");
                return;
            }
            Err(error) => panic!("dense benchmark: {error}"),
        };
        assert_eq!(case.id, "dense-4k");
        assert_eq!(case.draws, 1);
        assert_eq!(case.textures, 1);
        assert!(case.wall.median_ms > 0.0);
        assert!(case.prepare.median_ms > 0.0);
        assert!(case.readback.median_ms > 0.0);
    }
}
