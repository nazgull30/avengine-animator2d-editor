//! Reproducible benchmark for large animator projects.
//!
//! Measures the costs a large project actually pays in this repository:
//! document open and validation, per-frame pose sampling, edit latency,
//! serialization, and the memory held by duplicated `MeshGeometryBinding`
//! snapshots across clips and by the undo/redo history. All work runs against
//! the committed WebAssembly package, which is the same Rust document store the
//! editor and MCP server use, so the numbers describe product code.
//!
//! Usage:
//!   node animator/bench/run.mjs                 # every scenario, JSON + table
//!   node animator/bench/run.mjs --json          # JSON only
//!   node animator/bench/run.mjs --scenario open --clips 8 --json
//!
//! Each top-level scenario runs in its own process so WebAssembly memory growth
//! belongs to one scenario only and cannot leak into the next measurement.
//! Bounded workloads, medians over repeats, no pass/fail thresholds: absolute
//! times depend on the machine, so the report records the environment and
//! contenders instead of asserting a CI limit.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { cpus, loadavg, totalmem } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { DEFAULT_WORKLOAD, buildLargeProject } from "./project.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../..");
const scriptPath = join(here, "run.mjs");
const wasmGluePath = join(repoRoot, "animator/crates/wasm/pkg/avengine_animator_wasm.js");
const wasmBinaryPath = join(repoRoot, "animator/crates/wasm/pkg/avengine_animator_wasm_bg.wasm");

/// Frames sampled in the frame-time scenario.
const FRAME_COUNT = 120;
/// Edits per operation kind in the edit-latency scenario.
const EDIT_REPEAT = 32;
/// History depths measured by the history scenario.
const HISTORY_DEPTHS = [1, 8, 16, 32, 64];
/// Clip counts measured by the duplication scenario.
const DUPLICATION_CLIPS = [1, 8, 32];

const now = () => performance.now();

function round(value, digits = 2) {
  return Number(value.toFixed(digits));
}

function percentile(sorted, fraction) {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
  return sorted[index];
}

/// Summarize millisecond samples: median, p95 and maximum.
function summarize(samples) {
  const sorted = [...samples].sort((left, right) => left - right);
  return {
    count: samples.length,
    median_ms: round(percentile(sorted, 0.5)),
    p95_ms: round(percentile(sorted, 0.95)),
    max_ms: round(sorted[sorted.length - 1]),
    total_ms: round(samples.reduce((total, value) => total + value, 0)),
  };
}

/// Exact WebAssembly linear memory of the committed Rust store, in bytes.
///
/// `initSync` returns the module exports, so the benchmark reads the real heap
/// the document store allocates from instead of estimating JavaScript memory.
function wasmMemoryProbe(glue, bytes) {
  const exports = glue.initSync({ module: bytes });
  return () => exports.memory.buffer.byteLength;
}

async function loadGlue() {
  const glue = await import(wasmGluePath);
  const bytes = readFileSync(wasmBinaryPath);
  return wasmMemoryProbe(glue, bytes);
}

async function openStore(tools, content) {
  const started = now();
  const result = await tools.call("animator_open", { content });
  const ms = now() - started;
  const envelope = JSON.parse(result.content[0].text);
  if (envelope.ok !== true) throw new Error(`open failed: ${result.content[0].text.slice(0, 300)}`);
  return { ms, envelope };
}

async function applyCommand(tools, baseRevision, command) {
  const result = await tools.call("animator_apply", { base_revision: baseRevision, command });
  const envelope = JSON.parse(result.content[0].text);
  if (envelope.ok !== true) throw new Error(`apply failed: ${result.content[0].text.slice(0, 300)}`);
  return envelope.revision;
}

async function undo(tools, baseRevision) {
  const envelope = JSON.parse((await tools.call("animator_undo", { base_revision: baseRevision })).content[0].text);
  if (envelope.ok !== true) throw new Error(`undo failed: ${JSON.stringify(envelope).slice(0, 300)}`);
  return envelope.revision;
}

async function redo(tools, baseRevision) {
  const envelope = JSON.parse((await tools.call("animator_redo", { base_revision: baseRevision })).content[0].text);
  if (envelope.ok !== true) throw new Error(`redo failed: ${JSON.stringify(envelope).slice(0, 300)}`);
  return envelope.revision;
}

/// Edit that writes one mesh deformation key on a generated track.
function meshEdit(clipIndex, meshIndex) {
  return {
    type: "set_mesh_deform_key",
    clip: `gen.clip.${clipIndex}`,
    attachment: `gen.mesh.${meshIndex}`,
    time_s: 0.5,
    offsets: [{ vertex: 1, offset: { x: 0.25, y: -0.5 } }],
  };
}

/// Edit that writes one rotation key on a generated transform track.
function transformEdit(clipIndex, nodeIndex) {
  return {
    type: "set_keyframe",
    clip: `gen.clip.${clipIndex}`,
    node: `gen.bone.${nodeIndex}`,
    channel: "rotation",
    time_s: 1.0,
    value: 0.1,
    interpolation: { mode: "linear" },
  };
}

// ---------------------------------------------------------------------------
// Scenarios
// ---------------------------------------------------------------------------

async function scenarioOpen(params) {
  const { createStandalone } = await import("../mcp/standalone.mjs");
  const memory = await loadGlue();
  const built = buildLargeProject(params);
  const contentBytes = Buffer.byteLength(built.content, "utf8");
  const before = memory();
  const tools = await createStandalone();
  const timings = [];
  let summary = null;
  let afterOpen = 0;
  let store = tools;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    if (attempt > 0) {
      await store.close();
      store = await createStandalone();
    }
    const opened = await openStore(store, built.content);
    timings.push(opened.ms);
    summary = opened.envelope.summary;
    if (attempt === 0) afterOpen = memory();
  }
  const snapshotStarted = now();
  const snapshot = await store.call("animator_inspect", { mode: "snapshot" });
  const snapshotMs = now() - snapshotStarted;
  const exportStarted = now();
  const ron = await store.call("animator_export", { format: "ron" });
  const ronMs = now() - exportStarted;
  const jsonStarted = now();
  const json = await store.call("animator_export", { format: "json" });
  const jsonMs = now() - jsonStarted;
  const result = {
    scenario: "open",
    workload: built.summary,
    content_bytes: contentBytes,
    snapshot_bytes: Buffer.byteLength(snapshot.content[0].text, "utf8"),
    ron_bytes: Buffer.byteLength(ron.content[0].text, "utf8"),
    json_bytes: Buffer.byteLength(json.content[0].text, "utf8"),
    open: summarize(timings),
    snapshot_ms: round(snapshotMs),
    ron_export_ms: round(ronMs),
    json_export_ms: round(jsonMs),
    wasm_memory_after_open_bytes: afterOpen,
    wasm_memory_increment_bytes: afterOpen - before,
    summary: {
      clips: summary.clip_count,
      nodes: summary.node_count,
      slots: summary.slot_count,
    },
  };
  await store.close();
  return result;
}

async function scenarioSample(params) {
  const { createStandalone } = await import("../mcp/standalone.mjs");
  const built = buildLargeProject(params);
  const tools = await createStandalone();
  await openStore(tools, built.content);
  const duration = built.summary.workload.durationS;
  const step = duration / (FRAME_COUNT - 1);
  const times = Array.from({ length: FRAME_COUNT }, (_, index) => round(index * step, 6));

  // One warm-up sample keeps module instantiation and argument parsing out of
  // the first measured frame.
  await tools.call("animator_sample", { skin: "orbit", clip: "gen.clip.0", time_s: 0 });
  const frameMs = [];
  for (const timeS of times) {
    const started = now();
    const result = await tools.call("animator_sample", { skin: "orbit", clip: "gen.clip.0", time_s: timeS });
    const ms = now() - started;
    if (result.isError) throw new Error(`sample failed: ${result.content[0].text.slice(0, 200)}`);
    const envelope = JSON.parse(result.content[0].text);
    if (envelope.ok !== true) throw new Error(`sample failed at ${timeS}: ${result.content[0].text.slice(0, 200)}`);
    frameMs.push(ms);
  }
  const stats = summarize(frameMs);

  // The editor calls the document store directly, so measure that path too and
  // keep the MCP envelope cost visible as a separate number.
  const glue = await import(wasmGluePath);
  glue.initSync({ module: readFileSync(wasmBinaryPath) });
  const core = new glue.Animator();
  const loadStarted = now();
  const loaded = JSON.parse(core.load_json(built.content));
  const coreLoadMs = now() - loadStarted;
  if (loaded.ok !== true) throw new Error(`core load failed: ${JSON.stringify(loaded).slice(0, 300)}`);
  const sampleRequest = (timeS) => JSON.stringify({ clip: "gen.clip.0", skin: "orbit", time_s: timeS });
  core.sample_json(sampleRequest(0));
  const coreFrameMs = [];
  for (const timeS of times) {
    const started = now();
    const envelope = JSON.parse(core.sample_json(sampleRequest(timeS)));
    if (envelope.ok !== true) throw new Error(`core sample failed at ${timeS}`);
    coreFrameMs.push(now() - started);
  }
  const coreStats = summarize(coreFrameMs);
  const result = {
    scenario: "sample",
    workload: built.summary,
    frames: FRAME_COUNT,
    clip_seconds: duration,
    frame: stats,
    frames_per_second_at_median: round(1000 / Math.max(stats.median_ms, 0.001), 1),
    core_frame: coreStats,
    core_frames_per_second_at_median: round(1000 / Math.max(coreStats.median_ms, 0.001), 1),
    core_load_ms: round(coreLoadMs),
  };
  await tools.close();
  return result;
}

async function scenarioEdit(params) {
  const { createStandalone } = await import("../mcp/standalone.mjs");
  const memory = await loadGlue();
  const built = buildLargeProject(params);
  const tools = await createStandalone();
  await openStore(tools, built.content);
  const afterOpen = memory();

  let revision = 0;
  const mesh = [];
  const transform = [];
  for (let index = 0; index < EDIT_REPEAT; index += 1) {
    const started = now();
    revision = await applyCommand(tools, revision, meshEdit(index % 8, index % 4));
    mesh.push(now() - started);
  }
  for (let index = 0; index < EDIT_REPEAT; index += 1) {
    const started = now();
    revision = await applyCommand(tools, revision, transformEdit(index % 8, index % 16));
    transform.push(now() - started);
  }
  const undoMs = [];
  for (let index = 0; index < EDIT_REPEAT; index += 1) {
    const started = now();
    revision = await undo(tools, revision);
    undoMs.push(now() - started);
  }
  const redoMs = [];
  for (let index = 0; index < EDIT_REPEAT; index += 1) {
    const started = now();
    revision = await redo(tools, revision);
    redoMs.push(now() - started);
  }
  const snapshotStarted = now();
  const snapshot = await tools.call("animator_inspect", { mode: "snapshot" });
  const snapshotMs = now() - snapshotStarted;
  const afterEdits = memory();
  const result = {
    scenario: "edit",
    workload: built.summary,
    mesh_key: summarize(mesh),
    transform_key: summarize(transform),
    undo: summarize(undoMs),
    redo: summarize(redoMs),
    revisions: revision,
    snapshot_ms: round(snapshotMs),
    snapshot_bytes: Buffer.byteLength(snapshot.content[0].text, "utf8"),
    wasm_memory_after_open_bytes: afterOpen,
    wasm_memory_after_edits_bytes: afterEdits,
    wasm_memory_increment_bytes: afterEdits - afterOpen,
  };
  await tools.close();
  return result;
}

async function scenarioHistory(params, depth) {
  const { createStandalone } = await import("../mcp/standalone.mjs");
  const memory = await loadGlue();
  const built = buildLargeProject(params);
  const tools = await createStandalone();
  await openStore(tools, built.content);
  const afterOpen = memory();
  let revision = 0;
  for (let index = 0; index < depth; index += 1) {
    revision = await applyCommand(tools, revision, meshEdit(index % 8, index % 4));
  }
  const afterEdits = memory();
  const snapshotStarted = now();
  const snapshot = await tools.call("animator_inspect", { mode: "snapshot" });
  const snapshotMs = now() - snapshotStarted;
  const result = {
    scenario: "history",
    depth,
    workload: built.summary,
    revisions: revision,
    wasm_memory_after_open_bytes: afterOpen,
    wasm_memory_after_edits_bytes: afterEdits,
    wasm_memory_increment_bytes: afterEdits - afterOpen,
    wasm_memory_per_history_state_bytes: Math.round((afterEdits - afterOpen) / depth),
    snapshot_ms: round(snapshotMs),
    snapshot_bytes: Buffer.byteLength(snapshot.content[0].text, "utf8"),
  };
  await tools.close();
  return result;
}

// ---------------------------------------------------------------------------
// Child process entry
// ---------------------------------------------------------------------------

function environmentReport() {
  return {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    cpu: cpus()[0]?.model ?? "unknown",
    cpu_count: cpus().length,
    total_memory_bytes: totalmem(),
    load_average_1m: round(loadavg()[0], 2),
  };
}

async function runChild(scenario, params, depth) {
  const started = now();
  let result;
  if (scenario === "open") result = await scenarioOpen(params);
  else if (scenario === "sample") result = await scenarioSample(params);
  else if (scenario === "edit") result = await scenarioEdit(params);
  else if (scenario === "history") result = await scenarioHistory(params, depth);
  else throw new Error(`unknown scenario ${scenario}`);
  result.wall_ms = round(now() - started);
  return { ...result, environment: environmentReport() };
}

function spawnScenario(scenario, params, depth) {
  const args = [scriptPath, "--scenario", scenario, "--params", JSON.stringify(params)];
  if (depth !== undefined) args.push("--depth", String(depth));
  const stdout = execFileSync(process.execPath, args, {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  const line = stdout
    .split("\n")
    .reverse()
    .find((candidate) => candidate.startsWith("{"));
  if (!line) throw new Error(`scenario ${scenario} produced no JSON line:\n${stdout.slice(0, 1000)}`);
  return JSON.parse(line);
}

function workloadParams(overrides) {
  return { ...DEFAULT_WORKLOAD, ...overrides };
}

function formatTable(report) {
  const lines = [];
  lines.push(`node ${report.environment.node} ${report.environment.platform}/${report.environment.arch}`);
  lines.push(`cpu ${report.environment.cpu} x${report.environment.cpu_count}, load ${report.environment.load_average_1m}`);
  const open = report.results.project;
  lines.push("");
  lines.push(`Large project: ${open.workload.clips} clips, ${open.workload.nodes} nodes, ${open.workload.meshTracks} mesh tracks, ${open.workload.meshVertices} rest vertices`);
  lines.push(`Document JSON ${(open.content_bytes / 1048576).toFixed(2)} MiB, RON ${(open.ron_bytes / 1048576).toFixed(2)} MiB, snapshot ${(open.snapshot_bytes / 1048576).toFixed(2)} MiB`);
  lines.push("");
  lines.push("| Cost | Median | p95 | Max |");
  lines.push("| --- | --- | --- | --- |");
  lines.push(`| open project | ${open.open.median_ms} ms | ${open.open.p95_ms} ms | ${open.open.max_ms} ms |`);
  for (const result of report.results.scaling) {
    lines.push(`| open ${result.workload.clips} clips | ${result.open.median_ms} ms | ${result.open.p95_ms} ms | ${result.open.max_ms} ms |`);
  }
  const sample = report.results.sample;
  lines.push(`| frame sample (${sample.frames} frames) | ${sample.frame.median_ms} ms | ${sample.frame.p95_ms} ms | ${sample.frame.max_ms} ms |`);
  lines.push(`| frame sample, in-process (${sample.frames} frames) | ${sample.core_frame.median_ms} ms | ${sample.core_frame.p95_ms} ms | ${sample.core_frame.max_ms} ms |`);
  const edit = report.results.edit;
  lines.push(`| mesh deform key edit | ${edit.mesh_key.median_ms} ms | ${edit.mesh_key.p95_ms} ms | ${edit.mesh_key.max_ms} ms |`);
  lines.push(`| transform key edit | ${edit.transform_key.median_ms} ms | ${edit.transform_key.p95_ms} ms | ${edit.transform_key.max_ms} ms |`);
  lines.push(`| undo | ${edit.undo.median_ms} ms | ${edit.undo.p95_ms} ms | ${edit.undo.max_ms} ms |`);
  lines.push(`| redo | ${edit.redo.median_ms} ms | ${edit.redo.p95_ms} ms | ${edit.redo.max_ms} ms |`);
  lines.push(`| snapshot serialize | ${open.snapshot_ms} ms | | |`);
  lines.push(`| RON export | ${open.ron_export_ms} ms | | |`);
  lines.push(`| JSON export | ${open.json_export_ms} ms | | |`);
  lines.push("");
  lines.push("| Clips | Duplicated geometry | Wasm heap after open | Heap increment |");
  lines.push("| --- | --- | --- | --- |");
  for (const result of report.results.scaling) {
    lines.push(`| ${result.workload.clips} | ${(result.workload.duplicatedGeometryBytes / 1048576).toFixed(2)} MiB | ${(result.wasm_memory_after_open_bytes / 1048576).toFixed(2)} MiB | ${(result.wasm_memory_increment_bytes / 1048576).toFixed(2)} MiB |`);
  }
  lines.push("");
  lines.push("| History depth | Wasm heap after edits | Per history state |");
  lines.push("| --- | --- | --- |");
  for (const result of report.results.history) {
    lines.push(`| ${result.depth} | ${(result.wasm_memory_after_edits_bytes / 1048576).toFixed(2)} MiB | ${(result.wasm_memory_per_history_state_bytes / 1048576).toFixed(2)} MiB |`);
  }
  return lines.join("\n");
}

async function main() {
  const argv = process.argv.slice(2);
  const valueOf = (flag) => {
    const index = argv.indexOf(flag);
    return index === -1 ? undefined : argv[index + 1];
  };

  const scenario = valueOf("--scenario");
  const params = valueOf("--params") ? JSON.parse(valueOf("--params")) : workloadParams();
  const depth = valueOf("--depth") ? Number(valueOf("--depth")) : undefined;
  if (scenario) {
    process.stdout.write(`${JSON.stringify(await runChild(scenario, params, depth))}\n`);
    return;
  }

  const report = {
    generated_at: new Date().toISOString(),
    environment: environmentReport(),
    workload: params,
  };
  report.results = {
    project: spawnScenario("open", params),
    sample: spawnScenario("sample", params),
    edit: spawnScenario("edit", params),
    scaling: DUPLICATION_CLIPS.map((clips) => spawnScenario("open", workloadParams({ clips }))),
    history: HISTORY_DEPTHS.map((historyDepth) => spawnScenario("history", params, historyDepth)),
  };
  if (argv.includes("--json")) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(`${formatTable(report)}\n\n${JSON.stringify(report.results)}\n`);
  }
}

await main();
