//! In-Chromium WebAssembly metrics for the large fixture.
//!
//! Loaded by `browser-metrics.mjs` as an ES module from the committed
//! `animator/crates/wasm/pkg` package, which is the same Rust document store,
//! sampler and history the editor bundle uses. Everything reports exact
//! WebAssembly linear memory; `capacity` is the reserved page count and
//! `increment` is the growth a load or a history state forced, so the two are
//! never conflated with a heap usage estimate.

import { initSync } from "../crates/wasm/pkg/avengine_animator_wasm.js";

const WASM_BINARY = new URL("../crates/wasm/pkg/avengine_animator_wasm_bg.wasm", import.meta.url);

let exportsPromise = null;

function exports() {
  if (!exportsPromise) {
    exportsPromise = (async () => {
      const bytes = await (await fetch(WASM_BINARY)).arrayBuffer();
      return initSync({ module: bytes });
    })();
  }
  return exportsPromise;
}

const round = (value) => Math.round(value * 100) / 100;

function percentile(sorted, fraction) {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
  return sorted[index];
}

export function summarize(samples) {
  const sorted = [...samples].sort((left, right) => left - right);
  return {
    count: samples.length,
    median_ms: round(percentile(sorted, 0.5)),
    p95_ms: round(percentile(sorted, 0.95)),
    max_ms: round(sorted[sorted.length - 1]),
  };
}

async function openStore(content) {
  const glue = await import("../crates/wasm/pkg/avengine_animator_wasm.js");
  const store = new glue.Animator();
  const started = performance.now();
  const loaded = JSON.parse(store.load_json(content));
  const loadMs = performance.now() - started;
  if (loaded.ok !== true) throw new Error(`load failed: ${JSON.stringify(loaded).slice(0, 300)}`);
  return { store, loadMs };
}

function meshEdit(clipIndex, meshIndex) {
  return {
    type: "set_mesh_deform_key",
    clip: `gen.clip.${clipIndex}`,
    attachment: `gen.mesh.${meshIndex}`,
    time_s: 0.5,
    offsets: [{ vertex: 1, offset: { x: 0.25, y: -0.5 } }],
  };
}

/// In-Chromium store numbers: load, frame sampling, edits and serialization.
export async function measureStore(contentUrl, sampleCount = 120) {
  const wasmExports = await exports();
  const capacity = () => wasmExports.memory.buffer.byteLength;
  const content = await (await fetch(contentUrl)).text();

  const baseCapacity = capacity();
  const { store, loadMs } = await openStore(content);
  const afterLoad = capacity();
  const sizes = {
    content_bytes: new TextEncoder().encode(content).length,
    snapshot_bytes: new TextEncoder().encode(store.snapshot_json()).length,
    export_ron_bytes: new TextEncoder().encode(store.export_ron()).length,
  };

  const sample = (timeS) => store.sample_json(JSON.stringify({ clip: "gen.clip.0", skin: "orbit", time_s: timeS }));
  sample(0);
  const frameMs = [];
  for (let index = 0; index < sampleCount; index += 1) {
    const timeS = (index / (sampleCount - 1)) * 2;
    const started = performance.now();
    const envelope = JSON.parse(sample(timeS));
    if (envelope.ok !== true) throw new Error(`sample failed at ${timeS}`);
    frameMs.push(performance.now() - started);
  }

  // Edits run after sampling so the pose path is measured on a clean store.
  let revision = 0;
  const editMs = [];
  for (let index = 0; index < 32; index += 1) {
    const started = performance.now();
    const envelope = JSON.parse(
      store.apply_command_json(
        JSON.stringify({ base_revision: revision, command: meshEdit(index % 8, index % 4) }),
      ),
    );
    if (envelope.ok !== true) throw new Error(`edit failed: ${JSON.stringify(envelope).slice(0, 300)}`);
    revision = envelope.revision;
    editMs.push(performance.now() - started);
  }
  const afterEdits = capacity();
  const snapshotStarted = performance.now();
  store.snapshot_json();
  const snapshotMs = performance.now() - snapshotStarted;
  store.free();

  return {
    load_ms: round(loadMs),
    sizes,
    capacity_before_bytes: baseCapacity,
    capacity_after_load_bytes: afterLoad,
    load_increment_bytes: afterLoad - baseCapacity,
    capacity_after_edits_bytes: afterEdits,
    edits_increment_bytes: afterEdits - afterLoad,
    frame: summarize(frameMs),
    frames_per_second_at_median: round(1000 / Math.max(percentile([...frameMs].sort((a, b) => a - b), 0.5), 0.001)),
    edit: summarize(editMs),
    snapshot_ms: round(snapshotMs),
  };
}

/// History memory at one depth, in a fresh store of this page.
export async function measureHistory(contentUrl, depth) {
  const wasmExports = await exports();
  const capacity = () => wasmExports.memory.buffer.byteLength;
  const baseCapacity = capacity();
  const content = await (await fetch(contentUrl)).text();
  const { store } = await openStore(content);
  const afterLoad = capacity();
  let revision = 0;
  const editMs = [];
  for (let index = 0; index < depth; index += 1) {
    const started = performance.now();
    const envelope = JSON.parse(
      store.apply_command_json(
        JSON.stringify({ base_revision: revision, command: meshEdit(index % 8, index % 4) }),
      ),
    );
    if (envelope.ok !== true) throw new Error(`history edit failed at ${index}`);
    revision = envelope.revision;
    editMs.push(performance.now() - started);
  }
  const afterEdits = capacity();
  // A full undo stack must not grow any further than its own clones.
  for (let index = 0; index < depth; index += 1) {
    const envelope = JSON.parse(store.undo(revision));
    if (envelope.ok !== true) throw new Error(`undo failed at ${index}`);
    revision = envelope.revision;
  }
  const afterUndo = capacity();
  store.free();
  return {
    depth,
    edit: summarize(editMs),
    capacity_before_bytes: baseCapacity,
    capacity_after_load_bytes: afterLoad,
    capacity_after_edits_bytes: afterEdits,
    capacity_after_undo_bytes: afterUndo,
    history_increment_bytes: afterEdits - afterLoad,
    per_state_bytes: Math.round((afterEdits - afterLoad) / depth),
    undo_release_bytes: afterEdits - afterUndo,
  };
}
