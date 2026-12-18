// Package size, instantiation time and unavailable handling in Node.
//
// This is the browser-free half of the phase-12 receipt: it measures both WASM
// packages, checks that the GPU package exports only narrow primitives per
// frame, and proves that the GPU module reports WebGPU as unavailable in Node
// instead of trapping. Pixels are verified in browser_readback.mjs.
//
//   node animator/crates/wasm-render/tests/package.mjs
//
// Set AVENGINE_WASM_RENDER_PKG to a built package directory. Without it the
// script looks in the crate and skips with the build command when absent.

import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

const HERE = dirname(fileURLToPath(import.meta.url));
const CRATE = resolve(HERE, "..");
const ROOT = resolve(CRATE, "../../..");
const GPU_PKG = resolve(process.env.AVENGINE_WASM_RENDER_PKG ?? join(CRATE, "pkg"));
const JSON_PKG = join(ROOT, "animator/crates/wasm/pkg");
const STAGE = join(ROOT, "runs/wasm-render-node");

const BUILD_HINT =
  `CARGO_TARGET_DIR="$PWD/runs/animator/target" AVENGINE_BUILD_SLOTS="$PWD/runs/build-slots" ` +
  `animator/crates/wasm-render/build.sh "$PWD/animator/crates/wasm-render/pkg"`;

const packages = [
  {
    name: "json-adapter",
    dir: JSON_PKG,
    glue: "avengine_animator_wasm.js",
    wasm: "avengine_animator_wasm_bg.wasm",
    types: "avengine_animator_wasm.d.ts",
  },
  {
    name: "webgpu-renderer",
    dir: GPU_PKG,
    glue: "avengine_animator_wasm_render.js",
    wasm: "avengine_animator_wasm_render_bg.wasm",
    types: "avengine_animator_wasm_render.d.ts",
  },
];

if (!existsSync(join(GPU_PKG, "avengine_animator_wasm_render.js"))) {
  console.log(`skipped: the WebGPU package is not built at ${GPU_PKG}`);
  console.log(`build it with: ${BUILD_HINT}`);
  process.exit(0);
}

const failures = [];
function check(condition, message) {
  if (!condition) failures.push(message);
}

function bytes(buffer) {
  return gzipSync(buffer).length;
}

async function stage(pkg, index) {
  const dir = join(STAGE, `${index}-${pkg.name}`);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  await copyFile(join(pkg.dir, pkg.glue), join(dir, pkg.glue));
  await copyFile(join(pkg.dir, pkg.wasm), join(dir, pkg.wasm));
  await writeFile(join(dir, "package.json"), JSON.stringify({ type: "module" }) + "\n");
  return dir;
}

async function load(pkg, index, runs) {
  const dir = await stage(pkg, index);
  const wasm = await readFile(join(dir, pkg.wasm));
  const timings = [];
  let module;
  for (let run = 0; run < runs; run += 1) {
    const start = performance.now();
    module = await import(`${pathToFileURL(join(dir, pkg.glue)).href}?run=${run}&t=${Date.now()}`);
    await module.default({ module_or_path: wasm });
    timings.push(performance.now() - start);
  }
  return { module, timings };
}

async function main() {
  await mkdir(STAGE, { recursive: true });

  const rows = [];
  for (const [index, pkg] of packages.entries()) {
    const glue = await readFile(join(pkg.dir, pkg.glue));
    const wasm = await readFile(join(pkg.dir, pkg.wasm));
    const types = await readFile(join(pkg.dir, pkg.types), "utf8");
    const { module, timings } = await load(pkg, index, 3);
    const sorted = [...timings].sort((a, b) => a - b);
    rows.push({
      name: pkg.name,
      glue_bytes: glue.length,
      glue_gzip: bytes(glue),
      wasm_bytes: wasm.length,
      wasm_gzip: bytes(wasm),
      types_bytes: types.length,
      startup_ms: Number(sorted[1].toFixed(1)),
      exports: Object.keys(module).sort(),
    });
    if (pkg.name === "webgpu-renderer") {
      check(module.webgpu_available() === false, "webgpu_available() is false in Node");
      check(
        typeof module.BrowserRenderer === "function",
        "the package exports the BrowserRenderer binding",
      );
      check(
        types.includes(
          "encode_frame(clip: string, time_s: number, scale: number, origin_x: number, origin_y: number): FrameReceipt;",
        ),
        "encode_frame takes only primitives and returns integer counts",
      );
      check(
        !types.includes("mesh_json") && !types.includes("vertices_json"),
        "the GPU package exposes no mesh JSON per frame",
      );
      check(
        /create_for_canvas\(canvas: HTMLCanvasElement, width: number, height: number\): Promise<BrowserRenderer>;/.test(
          types,
        ),
        "the package presents to a caller-owned canvas",
      );
      check(
        types.includes("recover_surface(): boolean;") &&
          types.includes("readonly device_is_lost: boolean;"),
        "the package reports surface recovery and a lost device",
      );
      let message = "";
      try {
        await module.BrowserRenderer.create(320, 160);
      } catch (error) {
        message = String(error && error.message ? error.message : error);
      }
      check(
        message.includes("navigator.gpu is unavailable"),
        `create() reports unavailable explicitly (got: ${message || "no error"})`,
      );
    }
  }

  console.log("wasm package receipt (Node, no device)");
  for (const row of rows) {
    console.log(
      `${row.name}: wasm ${row.wasm_bytes} B (gzip ${row.wasm_gzip} B), ` +
        `glue ${row.glue_bytes} B (gzip ${row.glue_gzip} B), ` +
        `types ${row.types_bytes} B, instantiate ${row.startup_ms} ms (median of 3)`,
    );
  }
  const [json, gpu] = rows;
  console.log(
    `webgpu-renderer vs json-adapter: wasm ${(gpu.wasm_bytes / json.wasm_bytes * 100).toFixed(0)}% raw, ` +
      `${(gpu.wasm_gzip / json.wasm_gzip * 100).toFixed(0)}% gzip, ` +
      `instantiate ${(gpu.startup_ms / json.startup_ms * 100).toFixed(0)}%`,
  );
  console.log(`webgpu-renderer exports: ${gpu.exports.join(", ")}`);
  console.log(`node WebGPU available: ${gpu.exports.includes("webgpu_available") ? "reported false" : "no probe"}`);

  if (failures.length > 0) {
    for (const failure of failures) console.log(`failed: ${failure}`);
    process.exitCode = 1;
  } else {
    console.log("ok: package size, startup and unavailable handling passed");
  }
  await rm(STAGE, { recursive: true, force: true });
}

await main();
