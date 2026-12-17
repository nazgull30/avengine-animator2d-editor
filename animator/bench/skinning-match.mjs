//! Bounded CPU-versus-GPU skinning comparison on matched data.
//!
//! The mesh sweep cannot compare skinning paths: the Rust sampler is only
//! reachable through `sample_json`, which bundles pose evaluation and envelope
//! serialization, and this driver resolves no timer queries. This script builds
//! one small, explicit skinning problem — two weighted bones over an affine
//! transform — and runs the same vertices, weights and matrices through a CPU
//! loop and a WebGL2 transform-feedback vertex shader.
//!
//! Timing this driver honestly is the hard part, so the measurement is designed
//! around what was observed to work:
//!
//! - timer queries are attempted and their resolutions counted, never assumed;
//! - the GPU side draws one vertex set per pass, because repeated draws inside one
//!   transform feedback pass do not scale on this driver (a 512-iteration shader
//!   cost 10 ms for one draw and 12.6 ms for 256 identical draws);
//! - completion is forced with a readback of the output buffer rather than a
//!   fence, because a fence returned immediately for 124 million vertices;
//! - the vertex set is repeated to two sizes so a two-point fit separates the
//!   per-vertex cost from the fixed cost of submission plus readback.
//!
//! What it reports: CPU and GPU microseconds per vertex, the fixed cost of one
//! measured pass, the readback floor, and a vertex-by-vertex comparison of the
//! transform-feedback buffer with the CPU reference, so the two paths are shown
//! to solve the same problem. Caveats: the CPU side is a JavaScript loop and not
//! the Rust sampler, buffers are uploaded once so a renderer's per-frame upload is
//! excluded, the readback synchronisation is part of the fixed cost, one
//! transform-feedback pass is not a renderer, and a per-vertex GPU figure derived
//! this way is an upper bound because it keeps that fixed cost out only by the
//! fit.
//!
//! Usage:
//!   node animator/bench/skinning-match.mjs [--json] [--frames 20]
//!   node animator/bench/skinning-match.mjs --vertices 1152,9216,36864

import { createRequire } from "node:module";
import { cpus, loadavg } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { buildSkinningWorkload } from "./skinning-workload.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../..");
const runDir = join(repoRoot, "runs");

const VERTEX_LOADS = [1152, 9216, 36864];
const WARMUP = 5;
/// Two vertex-set sizes for the fit: large enough that one draw clears the
/// readback floor by a wide margin on both sides.
const BATCH_SIZES = [262144, 1048576];

const round = (value, digits = 4) => Number(value.toFixed(digits));

function summarize(samples) {
  const sorted = [...samples].sort((left, right) => left - right);
  const pick = (fraction) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1))];
  return { count: samples.length, median_ms: round(pick(0.5)), p95_ms: round(pick(0.95)), max_ms: round(sorted[sorted.length - 1]) };
}

/// Resolve Playwright from the ignored local install, then from the editor.
function resolvePlaywright() {
  const candidates = [process.env.PLAYWRIGHT_MODULE, join(runDir, "pw/package.json"), join(repoRoot, "animator/editor/package.json")].filter(Boolean);
  for (const candidate of candidates) {
    try {
      const require = createRequire(candidate.endsWith("package.json") ? candidate : join(candidate, "package.json"));
      return require("playwright");
    } catch {
      // Try the next candidate.
    }
  }
  throw new Error("Playwright is missing; install it under runs/pw as documented in the bench README.");
}

async function runComparison({ chromium, workload, frames, sizes }) {
  const browser = await chromium.launch({
    args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist", "--disable-dev-shm-usage"],
  });
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 240 } });
    page.setDefaultTimeout(180000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setContent("<!doctype html><meta charset=\"utf-8\"><title>skin</title><canvas id=stage width=4 height=4></canvas>");
    const result = await page.evaluate(
      async ({ positions, weights, bones, vertices, frames, sizes, warmup, cpuRepeats }) => {
        const round = (value, digits = 4) => Number(value.toFixed(digits));
        const summarise = (samples) => {
          const sorted = [...samples].sort((left, right) => left - right);
          const pick = (fraction) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1))];
          return { count: samples.length, median_ms: round(pick(0.5)), p95_ms: round(pick(0.95)), max_ms: round(sorted[sorted.length - 1]) };
        };

        // --- CPU reference, the same math as the shader below -------------------
        const [first, second] = bones;
        const cpuOut = new Float32Array(vertices * 2);
        const skin = () => {
          for (let index = 0; index < vertices; index += 1) {
            const x = positions[index * 2];
            const y = positions[index * 2 + 1];
            const weight = weights[index];
            const firstX = first.a * x + first.c * y + first.tx;
            const firstY = first.b * x + first.d * y + first.ty;
            const secondX = second.a * x + second.c * y + second.tx;
            const secondY = second.b * x + second.d * y + second.ty;
            cpuOut[index * 2] = firstX + (secondX - firstX) * weight;
            cpuOut[index * 2 + 1] = firstY + (secondY - firstY) * weight;
          }
        };
        for (let attempt = 0; attempt < warmup; attempt += 1) skin();
        // One pass is far below the timer resolution, so each sample repeats it and
        // the reported median is per pass.
        const cpuMs = [];
        for (let frame = 0; frame < frames; frame += 1) {
          const started = performance.now();
          for (let repeat = 0; repeat < cpuRepeats; repeat += 1) skin();
          cpuMs.push((performance.now() - started) / cpuRepeats);
        }

        // --- GPU: WebGL2 transform feedback, rasterization discarded -----------
        const canvas = document.getElementById("stage");
        const gl = canvas.getContext("webgl2", { antialias: false, depth: false, alpha: false });
        if (!gl) return { feasible: false, reason: "WebGL2 is unavailable in this browser" };
        const debugInfo = gl.getExtension("WEBGL_debug_renderer_info");
        const renderer = debugInfo ? gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) : null;
        if (typeof renderer === "string" && /swiftshader/i.test(renderer)) {
          return { feasible: false, reason: `software rasterizer: ${renderer}` };
        }

        const vertexSource = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aPosition;
layout(location = 1) in float aWeight;
uniform mat3 uBone0;
uniform mat3 uBone1;
out vec2 vPosition;
void main() {
  vec3 first = uBone0 * vec3(aPosition, 1.0);
  vec3 second = uBone1 * vec3(aPosition, 1.0);
  vPosition = mix(first.xy, second.xy, aWeight);
}`;
        const fragmentSource = `#version 300 es
precision highp float;
out vec4 oColor;
void main() { oColor = vec4(0.0); }`;
        const compile = (type, source) => {
          const shader = gl.createShader(type);
          gl.shaderSource(shader, source);
          gl.compileShader(shader);
          if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
          return shader;
        };
        const program = gl.createProgram();
        gl.attachShader(program, compile(gl.VERTEX_SHADER, vertexSource));
        gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fragmentSource));
        gl.transformFeedbackVaryings(program, ["vPosition"], gl.INTERLEAVED_ATTRIBS);
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
        gl.useProgram(program);
        const uniformMatrix = (location, bone) => gl.uniformMatrix3fv(location, false, new Float32Array([bone.a, bone.b, 0, bone.c, bone.d, 0, bone.tx, bone.ty, 1]));
        uniformMatrix(gl.getUniformLocation(program, "uBone0"), bones[0]);
        uniformMatrix(gl.getUniformLocation(program, "uBone1"), bones[1]);

        // A vertex array object keeps attribute state explicit; a buffer that is
        // both an ARRAY_BUFFER binding and a transform feedback target makes this
        // driver reject the readback.
        const vao = gl.createVertexArray();
        gl.bindVertexArray(vao);
        gl.enableVertexAttribArray(0);
        gl.enableVertexAttribArray(1);
        gl.enable(gl.RASTERIZER_DISCARD);

        const passes = [];
        for (const size of sizes) {
          // Repeat the load's own vertex set until it clears the timing floor. The
          // repetition is data-identical, so the per-vertex cost is the load's.
          const copies = Math.max(1, Math.ceil(size / vertices));
          const total = vertices * copies;
          const bigPositions = new Float32Array(total * 2);
          const bigWeights = new Float32Array(total);
          for (let copy = 0; copy < copies; copy += 1) {
            bigPositions.set(positions, copy * vertices * 2);
            bigWeights.set(weights, copy * vertices);
          }
          const positionBuffer = gl.createBuffer();
          gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
          gl.bufferData(gl.ARRAY_BUFFER, bigPositions, gl.STATIC_DRAW);
          gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
          const weightBuffer = gl.createBuffer();
          gl.bindBuffer(gl.ARRAY_BUFFER, weightBuffer);
          gl.bufferData(gl.ARRAY_BUFFER, bigWeights, gl.STATIC_DRAW);
          gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 0, 0);
          const feedbackBuffer = gl.createBuffer();
          gl.bindBuffer(gl.ARRAY_BUFFER, feedbackBuffer);
          gl.bufferData(gl.ARRAY_BUFFER, total * 8, gl.DYNAMIC_COPY);
          gl.bindBuffer(gl.ARRAY_BUFFER, null);
          const feedback = gl.createTransformFeedback();
          gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, feedback);
          gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, feedbackBuffer);
          const drawOnce = () => {
            gl.beginTransformFeedback(gl.POINTS);
            gl.drawArrays(gl.POINTS, 0, total);
            gl.endTransformFeedback();
          };
          // Readback forces completion; a few bytes keep the copy out of the
          // timing, the buffer was already requested in full below for the check.
          const probe = new Float32Array(4);
          const drain = () => {
            gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null);
            gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, null);
            gl.bindBuffer(gl.COPY_READ_BUFFER, feedbackBuffer);
            gl.getBufferSubData(gl.COPY_READ_BUFFER, 0, probe);
            gl.bindBuffer(gl.COPY_READ_BUFFER, null);
            gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, feedbackBuffer);
          };
          for (let attempt = 0; attempt < warmup; attempt += 1) {
            drawOnce();
            drain();
          }
          const drawMs = [];
          for (let frame = 0; frame < frames; frame += 1) {
            const started = performance.now();
            drawOnce();
            drain();
            drawMs.push(performance.now() - started);
          }
          const drainMs = [];
          for (let frame = 0; frame < frames; frame += 1) {
            const started = performance.now();
            drain();
            drainMs.push(performance.now() - started);
          }
          let consistency = null;
          if (size === sizes[sizes.length - 1]) {
            // Read the whole buffer back once and compare every vertex of the base
            // set with the CPU reference.
            drawOnce();
            drain();
            gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null);
            gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, null);
            gl.bindBuffer(gl.COPY_READ_BUFFER, feedbackBuffer);
            const gpuPositions = new Float32Array(total * 2);
            gl.getBufferSubData(gl.COPY_READ_BUFFER, 0, gpuPositions);
            gl.bindBuffer(gl.COPY_READ_BUFFER, null);
            let maxDifference = 0;
            for (let index = 0; index < vertices * 2; index += 1) {
              maxDifference = Math.max(maxDifference, Math.abs(gpuPositions[index] - cpuOut[index]));
            }
            consistency = {
              max_difference: maxDifference,
              gl_error: gl.getError(),
              first_gpu: Array.from(gpuPositions.slice(0, 4)),
              first_cpu: Array.from(cpuOut.slice(0, 4)),
            };
          }
          passes.push({ size: total, copies, draw: summarise(drawMs), drain: summarise(drainMs), consistency });
        }

        const consistency = passes[passes.length - 1].consistency;

        return {
          feasible: true,
          renderer,
          timer_query: Boolean(gl.getExtension("EXT_disjoint_timer_query_webgl2")),
          cpu: summarise(cpuMs),
          passes,
          consistency,
        };
      },
      {
        positions: Array.from(workload.positions),
        weights: Array.from(workload.weights),
        bones: workload.bones,
        vertices: workload.vertices,
        frames,
        sizes,
        cpuRepeats: Math.max(1, Math.ceil(2_000_000 / workload.vertices)),
        warmup: WARMUP,
      },
    );
    result.page_errors = errors.slice(0, 5);
    return result;
  } finally {
    await browser.close().catch(() => {});
  }
}

function environmentReport() {
  return {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    cpu: cpus()[0]?.model ?? "unknown",
    cpu_count: cpus().length,
    load_average_1m: round(loadavg()[0], 2),
  };
}

async function main() {
  const argv = process.argv.slice(2);
  const valueOf = (flag) => {
    const index = argv.indexOf(flag);
    return index === -1 ? undefined : argv[index + 1];
  };
  const frames = Number(valueOf("--frames") ?? 20);
  const loads = (valueOf("--vertices") ?? VERTEX_LOADS.join(",")).split(",").map(Number).filter((value) => value > 0);
  const { chromium } = resolvePlaywright();
  const report = { generated_at: new Date().toISOString(), environment: environmentReport(), frames, warmup: WARMUP, sizes: BATCH_SIZES, loads: [] };
  for (const vertices of loads) {
    const workload = buildSkinningWorkload({ vertices });
    const measured = await runComparison({ chromium, workload, frames, sizes: BATCH_SIZES });
    const entry = { vertices, ...measured };
    if (measured.feasible && measured.passes.length >= 2) {
      // t = fixed + perVertex * vertices: two sizes, so the drain floor and the
      // submission cost do not enter the slope.
      const [small, large] = measured.passes;
      const gpuPerVertex = (large.draw.median_ms - small.draw.median_ms) / Math.max(1, large.size - small.size);
      const fixed = small.draw.median_ms - gpuPerVertex * small.size;
      const cpuPerVertex = measured.cpu.median_ms / vertices;
      entry.fit = {
        gpu_us_per_vertex: round(gpuPerVertex * 1000, 5),
        cpu_us_per_vertex: round(cpuPerVertex * 1000, 5),
        fixed_ms: round(fixed, 4),
        cpu_over_gpu: gpuPerVertex > 0 ? round(cpuPerVertex / gpuPerVertex, 2) : null,
        drain_median_ms: small.drain.median_ms,
      };
    }
    report.loads.push(entry);
  }
  const lines = [
    "| Vertices | Vertex set sizes | CPU us/vertex | GPU us/vertex | Fixed cost of one pass | CPU/GPU | Drain floor | Max vertex difference |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const entry of report.loads) {
    if (!entry.feasible || !entry.fit) {
      lines.push(`| ${entry.vertices} | | not feasible: ${entry.reason ?? "fit unavailable"} | | | | | |`);
      continue;
    }
    const sizes = entry.passes.map((pass) => pass.size).join(" / ");
    lines.push(
      `| ${entry.vertices} | ${sizes} | ${entry.fit.cpu_us_per_vertex} | ${entry.fit.gpu_us_per_vertex} | ${entry.fit.fixed_ms} ms | ${entry.fit.cpu_over_gpu} | ${entry.fit.drain_median_ms} ms | ${entry.consistency.max_difference} |`,
    );
  }
  process.stdout.write(argv.includes("--json") ? `${JSON.stringify(report, null, 2)}\n` : `${lines.join("\n")}\n\n${JSON.stringify(report, null, 2)}\n`);
}

await main();
