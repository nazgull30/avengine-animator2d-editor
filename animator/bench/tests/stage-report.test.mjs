//! Backend and GPU-timing mapping for the browser probes.
//!
//! These checks pin the numbers the Chromium probes report without launching a
//! browser: which backend a requested stage resolves to, how the live Rust stage
//! is read from the DOM facts, and that GPU execution time is stated as
//! unavailable rather than guessed. The probe itself creates no canvas context, so a
//! regression that reintroduces one would also show up as a missing field here.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  GPU_TIMING_REASON,
  STAGE_RENDERERS,
  adapterFromStatus,
  formatStageLine,
  gpuTimingReport,
  paintDelta,
  stageReport,
  stageRequest,
  stageUrl,
} from "../stage.mjs";

test("requested renderers map to the editor's own query", () => {
  assert.deepEqual(Object.keys(STAGE_RENDERERS), ["auto", "webgpu", "webgl2"]);
  assert.equal(stageRequest("auto").query, null);
  assert.equal(stageRequest("auto").shadow_webgpu, false);
  assert.equal(stageRequest("webgpu").query, "webgpu");
  assert.equal(stageRequest("webgpu").shadow_webgpu, false);
  // The PixiJS stage is gone, so a request for it is rejected rather than measured.
  assert.throws(() => stageRequest("pixi"), /unknown renderer/);
  // The fallback runs only on a page without `navigator.gpu`, so the request
  // asks for the Rust renderer and shadows the GPU entry point.
  assert.equal(stageRequest("webgl2").query, "webgpu");
  assert.equal(stageRequest("webgl2").shadow_webgpu, true);
  assert.throws(() => stageRequest("gl"), /unknown renderer/);
});

test("stage URL carries only an explicit renderer", () => {
  const base = "http://127.0.0.1:4173/";
  assert.equal(stageUrl(base, "auto"), base);
  assert.equal(stageUrl(base, "webgpu"), "http://127.0.0.1:4173/?renderer=webgpu");
  assert.equal(stageUrl(base, "webgl2"), "http://127.0.0.1:4173/?renderer=webgpu");
  assert.throws(() => stageUrl(base, "pixi"), /unknown renderer/);
});

test("adapter comes from the status line, never from a context", () => {
  assert.equal(adapterFromStatus("WebGL2 stage · Apple M3 Pro"), "Apple M3 Pro");
  assert.equal(
    adapterFromStatus("WebGPU stage · recovered after a lost surface · Apple M3"),
    "Apple M3",
  );
  assert.equal(adapterFromStatus("WebGL2 stage"), null);
  assert.equal(adapterFromStatus(null), null);
  assert.equal(adapterFromStatus(""), null);
});

test("a page without the Rust stage reports no backend and unavailable GPU timing", () => {
  const report = stageReport({ requested: "auto", canvas: { width: 1280, height: 720 }, webgpu: true });
  // No renderer name is inferred: the missing stage stays visible as `null`.
  assert.equal(report.backend, null);
  assert.equal(report.backend_source, "no-rust-stage");
  assert.equal(report.backend_expected, null);
  assert.equal(report.canvas, true);
  assert.equal(report.width, 1280);
  assert.equal(report.webgpu_available, true);
  assert.equal(report.adapter_or_format, null);
  assert.equal(report.stage.present, false);
  assert.equal(report.gpu_timing.available, false);
  assert.equal(report.gpu_timing.reason, GPU_TIMING_REASON);
  assert.equal(report.gpu_timing.median_ms, null);
  assert.equal(report.gpu_timing.extension_advertised, null);
});

test("the Rust container names the presenting backend and its receipts", () => {
  const report = stageReport({
    requested: "webgl2",
    host: { backend: "webgl2", generation: "1", paints: "12", draws: "0", meshes: "48", missing_textures: "0", frame_time_s: "0.5" },
    canvas: { width: 1024, height: 768 },
    status: { backend: "webgl2", text: "WebGL2 stage · ANGLE (Apple, M3)" },
    webgpu: false,
  });
  assert.equal(report.backend, "webgl2");
  assert.equal(report.backend_source, "stage-container");
  assert.equal(report.backend_expected, "webgl2");
  assert.equal(report.adapter_or_format, "ANGLE (Apple, M3)");
  assert.deepEqual(report.stage, {
    present: true,
    backend: "webgl2",
    generation: 1,
    paints: 12,
    draws: 0,
    meshes: 48,
    frame_time_s: 0.5,
    missing_textures: 0,
  });
  assert.equal(report.gpu_timing.available, false);
});

test("the status line is enough when the container has no backend yet", () => {
  const report = stageReport({
    requested: "webgpu",
    host: { backend: null, paints: null },
    status: { backend: "webgpu", text: "WebGPU stage · Apple M3" },
  });
  assert.equal(report.backend, "webgpu");
  assert.equal(report.backend_source, "status-line");
  assert.equal(report.stage.paints, null);
});

test("a placeholder batch count is reported, never hidden", () => {
  // Artwork the document names but the page never received draws on the
  // host's white texel. The count is a receipt, so a probe can tell a
  // placeholder silhouette from a missing draw instead of guessing.
  const webgl2 = stageReport({
    requested: "webgl2",
    host: { backend: "webgl2", paints: "3", meshes: "23", missing_textures: "12" },
  });
  assert.equal(webgl2.stage.missing_textures, 12);
  assert.equal(webgl2.stage.meshes, 23);
  // No Rust container means no receipt: the field stays missing, not zero.
  const absent = stageReport({ requested: "webgpu", canvas: { width: 640, height: 480 } });
  assert.equal(absent.stage.present, false);
  assert.equal(absent.stage.missing_textures, null);
});

test("paint receipts give a delta or stay explicitly missing", () => {
  assert.equal(paintDelta(3, 8), 5);
  assert.equal(paintDelta("5", "9"), 4);
  assert.equal(paintDelta(0, 0), 0);
  assert.equal(paintDelta(null, 8), null);
  assert.equal(paintDelta(8, null), null);
  assert.equal(paintDelta(8, 3), null);
  assert.equal(paintDelta("", "3"), null);
});

test("the GPU-timing record is explicit, not zero-filled", () => {
  const timing = gpuTimingReport();
  assert.deepEqual(Object.keys(timing), [
    "available",
    "reason",
    "extension_advertised",
    "queries_resolved",
    "positive_ms",
    "median_ms",
  ]);
  assert.equal(timing.available, false);
  assert.match(timing.reason, /no GPU timestamp query/);
});

test("the readable line names the stage and the GPU-timing gap", () => {
  const line = formatStageLine(
    stageReport({
      requested: "webgpu",
      host: { backend: "webgpu", paints: "4" },
      canvas: { width: 800, height: 600 },
      status: { backend: "webgpu", text: "WebGPU stage · Apple M3" },
    }),
  );
  assert.match(line, /stage webgpu \(requested webgpu\)/);
  assert.match(line, /canvas 800x600/);
  assert.match(line, /adapter or format Apple M3/);
  assert.match(line, /GPU timing unavailable/);
  assert.match(line, /no GPU timestamp query/);
});
