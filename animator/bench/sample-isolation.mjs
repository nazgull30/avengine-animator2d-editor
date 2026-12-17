//! Isolate what one sampled frame actually costs.
//!
//! The mesh-load sweep reports `sample_json` followed by `JSON.parse`, which
//! mixes pose evaluation, the modifier stack, mesh skinning, Rust serialization
//! and the JavaScript parse of the whole envelope. This script measures the
//! separable parts and the payload composition, and reports what the public store
//! API cannot separate instead of guessing.
//!
//! Per load, each in a fresh store on the same frame grid:
//!
//! - `sample_json` call time and `JSON.parse` time separately, plus envelope
//!   bytes per frame and the parts of that envelope: drawable vertices (the only
//!   per-frame computed data), drawable UVs and triangles (invariant per
//!   attachment), the duplicate geometry carried in each slot's `kind`, and the
//!   rest;
//! - `mesh_json`, which skins the same meshes and returns positions, UVs and
//!   indices without the rest of the sample envelope;
//! - `no-deform`, `no-tracks` and `rigid`, which remove deformation tracks, all
//!   tracks, or weighted blending while leaving the envelope shape nearly
//!   unchanged, so their deltas are compute at a constant payload;
//! - `diagnose_mesh_triangles_json`, which evaluates the same per-frame `sample`
//!   with a bounded report but also checks every triangle, so it is an upper
//!   bound for pose plus skinning and never a lower one;
//! - `snapshot_json`, the store's own document serializer, which prices how fast
//!   this crate turns a large document into JSON.
//!
//! Skinning and serialization cannot be separated through this API: every sample
//! call returns a JSON string, so there is no call that skins without
//! serializing. The script therefore reports the whole call, the parts the
//! controls remove, and the payload composition, and the README derives a
//! bracket from them rather than claiming an isolated skinning figure.
//!
//! Usage:
//!   node animator/bench/sample-isolation.mjs [--frames 120] [--json]

import { readFileSync } from "node:fs";
import { loadavg } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { buildLargeProject } from "./project.mjs";
import { summarize } from "./wasm-browser.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../..");
const wasmGluePath = join(repoRoot, "animator/crates/wasm/pkg/avengine_animator_wasm.js");
const wasmBinaryPath = join(repoRoot, "animator/crates/wasm/pkg/avengine_animator_wasm_bg.wasm");

const now = () => performance.now();
const round = (value, digits = 2) => Number(value.toFixed(digits));
const MiB = 1048576;
const bytesOf = (value) => JSON.stringify(value).length;

/// Twelve meshes at three grid densities, one wide load at the same vertex count
/// as `grid-384`, and the largest load the mesh sweep uses.
const LOADS = [
  { name: "grid-96", params: { meshes: 12, meshColumns: 12, meshRows: 8 } },
  { name: "grid-384", params: { meshes: 12, meshColumns: 24, meshRows: 16 } },
  { name: "grid-768", params: { meshes: 12, meshColumns: 32, meshRows: 24 } },
  { name: "wide-96", params: { meshes: 48, meshColumns: 12, meshRows: 8 } },
  { name: "wide-768", params: { meshes: 48, meshColumns: 32, meshRows: 24 } },
];

/// Copy of the generated document with one aspect of the frame removed.
function control(document, kind) {
  const copy = structuredClone(document);
  for (const clip of copy.clips) {
    if (kind === "no-deform" || kind === "no-tracks") clip.mesh_deform_tracks = [];
    if (kind === "no-tracks") clip.transform_tracks = [];
  }
  if (kind === "rigid") {
    for (const skin of copy.skins) {
      for (const slot of skin.slots) {
        for (const attachment of slot.attachments) {
          if (attachment.kind?.kind !== "mesh") continue;
          const weightCount = attachment.kind.vertices.length;
          attachment.kind.bone_influences = [{ bone: slot.bone ?? "root", weights: Array(weightCount).fill(1) }];
        }
      }
    }
  }
  return copy;
}

function open(glue, content) {
  const store = new glue.Animator();
  const loaded = JSON.parse(store.load_json(content));
  if (loaded.ok !== true) throw new Error(`load failed: ${JSON.stringify(loaded).slice(0, 300)}`);
  return store;
}

const sampleRequest = (timeS) => JSON.stringify({ clip: "gen.clip.0", skin: "orbit", time_s: timeS });

/// Sample every time on the grid, timing the call and, optionally, the parse.
function measureSample(glue, content, times, parse) {
  const store = open(glue, content);
  try {
    store.sample_json(sampleRequest(0));
    const callMs = [];
    const parseMs = [];
    let bytes = 0;
    for (const timeS of times) {
      const started = now();
      const text = store.sample_json(sampleRequest(timeS));
      callMs.push(now() - started);
      bytes += text.length;
      if (!parse) continue;
      const parseStarted = now();
      const envelope = JSON.parse(text);
      parseMs.push(now() - parseStarted);
      if (envelope.ok !== true) throw new Error(`sample failed at ${timeS}`);
    }
    return {
      call: summarize(callMs),
      parse: parse ? summarize(parseMs) : null,
      bytes_per_frame: Math.round(bytes / times.length),
    };
  } finally {
    store.free();
  }
}

/// Matched control with the same skinning work and a smaller payload.
function measureMeshJson(glue, content, times) {
  const store = open(glue, content);
  try {
    store.mesh_json(sampleRequest(0));
    const callMs = [];
    let bytes = 0;
    for (const timeS of times) {
      const started = now();
      const text = store.mesh_json(sampleRequest(timeS));
      callMs.push(now() - started);
      bytes += text.length;
      const envelope = JSON.parse(text);
      if (envelope.ok !== true) throw new Error(`mesh_json failed at ${timeS}`);
    }
    return { call: summarize(callMs), bytes_per_frame: Math.round(bytes / times.length) };
  } finally {
    store.free();
  }
}

/// The same per-frame `sample` with a bounded report instead of the envelope.
function measureDiagnose(glue, content, frames, trianglesPerFrame) {
  // The runtime caps triangle evaluations per call, so the sample count is
  // clamped inside the budget and the evaluated count is reported.
  const samples = Math.max(2, Math.min(frames, Math.floor(3_500_000 / Math.max(1, trianglesPerFrame))));
  const store = open(glue, content);
  try {
    const request = JSON.stringify({ clip: "gen.clip.0", skin: "orbit", sample_count: samples });
    const started = now();
    const envelope = JSON.parse(store.diagnose_mesh_triangles_json(request));
    const totalMs = now() - started;
    if (envelope.ok !== true) throw new Error(`diagnose failed: ${JSON.stringify(envelope).slice(0, 300)}`);
    const evaluated = envelope.report.samples_evaluated;
    return {
      samples_evaluated: evaluated,
      per_frame_ms: round(totalMs / evaluated),
      triangle_evaluations_per_frame: Math.round(envelope.report.triangle_evaluations / evaluated),
    };
  } finally {
    store.free();
  }
}

/// What one frame envelope is made of, in bytes.
function measureComposition(glue, content) {
  const store = open(glue, content);
  try {
    const text = store.sample_json(sampleRequest(0.5));
    const sample = JSON.parse(text).sample;
    const parts = { vertices: 0, uvs: 0, triangles: 0, slot_kind: 0, slot_rest: 0, nodes: 0, other: 0 };
    for (const drawable of sample.drawables) {
      if (drawable.kind.kind !== "mesh") continue;
      parts.vertices += bytesOf(drawable.kind.vertices);
      parts.uvs += bytesOf(drawable.kind.uvs);
      parts.triangles += bytesOf(drawable.kind.triangles);
    }
    for (const slot of sample.slots) {
      parts.slot_kind += bytesOf(slot.kind);
      parts.slot_rest += bytesOf({ ...slot, kind: null });
    }
    parts.nodes = bytesOf(sample.nodes);
    parts.other = text.length - parts.vertices - parts.uvs - parts.triangles - parts.slot_kind - parts.slot_rest - parts.nodes;
    return { total: text.length, parts };
  } finally {
    store.free();
  }
}

/// Bytes per second the same crate emits through `snapshot_json`.
function measureDocumentSerializer(glue, content) {
  const store = open(glue, content);
  try {
    const times = [];
    let bytes = 0;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const started = now();
      bytes = store.snapshot_json().length;
      times.push(now() - started);
    }
    const median = summarize(times).median_ms;
    return { bytes, ms: median, mib_per_second: round(bytes / MiB / (median / 1000), 1) };
  } finally {
    store.free();
  }
}

let glueModule = null;

async function loadGlue() {
  const glue = await import(wasmGluePath);
  glue.initSync({ module: readFileSync(wasmBinaryPath) });
  glueModule = glue;
  return glue;
}

function buildTimes(frames) {
  return Array.from({ length: frames }, (_, index) => round((index / Math.max(1, frames - 1)) * 2, 6));
}

async function measureLoad(load, frames) {
  const built = buildLargeProject(load.params);
  const times = buildTimes(frames);
  const glue = glueModule;
  const parsed = JSON.parse(built.content);
  const full = measureSample(glue, built.content, times, true);
  const variantContent = (kind) => JSON.stringify(control(parsed, kind));
  const noDeform = measureSample(glue, variantContent("no-deform"), times, false);
  const noTracks = measureSample(glue, variantContent("no-tracks"), times, false);
  const rigid = measureSample(glue, variantContent("rigid"), times, false);
  const meshJson = measureMeshJson(glue, built.content, times);
  const trianglesPerFrame = built.summary.workload.meshes * 2 * (built.summary.workload.meshColumns - 1) * (built.summary.workload.meshRows - 1);
  const diagnose = measureDiagnose(glue, built.content, frames, trianglesPerFrame);
  const composition = measureComposition(glue, built.content);
  const serializer = measureDocumentSerializer(glue, built.content);
  const sizeDelta = (variant) => round(Math.abs(variant.bytes_per_frame - full.bytes_per_frame) / Math.max(1, full.bytes_per_frame), 4);
  const perVertexUs = built.summary.meshVertices > 0 ? round(((full.call.median_ms + full.parse.median_ms) / built.summary.meshVertices) * 1000, 2) : null;
  return {
    name: load.name,
    params: load.params,
    summary: built.summary,
    frames,
    envelope_bytes_per_frame: full.bytes_per_frame,
    mesh_bytes_per_frame: meshJson.bytes_per_frame,
    sample_call: full.call,
    sample_parse: full.parse,
    mesh_json: meshJson.call,
    variants: { no_deform: noDeform.call, no_tracks: noTracks.call, rigid: rigid.call },
    control_size_delta: { no_deform: sizeDelta(noDeform), no_tracks: sizeDelta(noTracks), rigid: sizeDelta(rigid) },
    diagnose,
    composition,
    serializer,
    derived: {
      deform_tracks_ms: round(full.call.median_ms - noDeform.call.median_ms),
      pose_tracks_ms: round(noDeform.call.median_ms - noTracks.call.median_ms),
      weighted_blending_ms: round(full.call.median_ms - rigid.call.median_ms),
      call_and_parse_ms: round(full.call.median_ms + full.parse.median_ms),
      us_per_vertex_call_and_parse: perVertexUs,
      computed_share_of_envelope: round(composition.parts.vertices / composition.total, 4),
    },
  };
}

async function main() {
  const argv = process.argv.slice(2);
  const valueOf = (flag) => {
    const index = argv.indexOf(flag);
    return index === -1 ? undefined : argv[index + 1];
  };
  const frames = Number(valueOf("--frames") ?? 120);
  await loadGlue();
  const report = { generated_at: new Date().toISOString(), node: process.version, frames, load_average_1m: round(loadavg()[0], 2), loads: [] };
  for (const load of LOADS) report.loads.push(await measureLoad(load, frames));
  const lines = [
    "| Load | Vertices | `sample_json` | Parse | Call + parse | Deform tracks | Pose tracks | Weighted blend | `mesh_json` | Envelope | Computed share |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const entry of report.loads) {
    lines.push(
      `| ${entry.name} | ${entry.summary.meshVertices} | ${entry.sample_call.median_ms} ms | ${entry.sample_parse.median_ms} ms | ${entry.derived.call_and_parse_ms} ms | ${entry.derived.deform_tracks_ms} ms | ${entry.derived.pose_tracks_ms} ms | ${entry.derived.weighted_blending_ms} ms | ${entry.mesh_json.median_ms} ms | ${(entry.envelope_bytes_per_frame / MiB).toFixed(2)} MiB | ${(entry.derived.computed_share_of_envelope * 100).toFixed(1)}% |`,
    );
  }
  process.stdout.write(argv.includes("--json") ? `${JSON.stringify(report, null, 2)}\n` : `${lines.join("\n")}\n\n${JSON.stringify(report, null, 2)}\n`);
}

await main();
