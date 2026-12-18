// Clean capture through the shared Rust offscreen renderer: real pixels, a real
// seek and an unchanged document, checked as text metrics only.
//
//   npm run build:pages   # or build animator/crates/wasm-render/pkg
//   node tests/capture-frame.mjs
//   AVENGINE_CAPTURE_BACKEND=webgl2 node tests/capture-frame.mjs
//
// The page loads the editor's own transpiled capture modules and the built
// package for the selected backend. With `AVENGINE_CAPTURE_BACKEND=webgl2`
// `navigator.gpu` is hidden before any page script, so the same PNG, sheet and
// seek checks run through the WebGL2 fallback package and its offscreen target. Every capture is read back from the renderer's colour target,
// so the checks assert what a seek actually produced: the same request twice is
// byte identical, a different time differs, a different camera differs, an
// opaque request is fully opaque, a transparent request clears only the shared
// background, and a sheet keeps its requested frame order. The page exposes no
// `<canvas>`, so nothing here can pass by snapshotting a presented surface.
//
// Without a built package, Playwright or a usable adapter the run reports that
// gap and exits zero: the capture path is opt-in and never breaks the studio.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { captureMetrics, decodePng } from "./png-metrics.mjs";
import { compileModules } from "./transpile-modules.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const editor = resolve(HERE, "..");
const root = resolve(editor, "../..");
const pkg = resolve(
  process.env.AVENGINE_WASM_RENDER_PKG ??
    join(
      root,
      process.env.AVENGINE_CAPTURE_BACKEND === "webgl2"
        ? "animator/crates/wasm-render/pkg-webgl"
        : "animator/crates/wasm-render/pkg",
    ),
);
const BACKEND = process.env.AVENGINE_CAPTURE_BACKEND === "webgl2" ? "webgl2" : "webgpu";
const project = join(root, "examples/fabric");

const BUILD_HINT =
  BACKEND === "webgl2"
    ? `CARGO_TARGET_DIR="$PWD/runs/target" AVENGINE_BUILD_SLOTS="$PWD/runs/build-slots" ` +
      `CARGO_PROFILE_DEV_DEBUG=0 animator/crates/wasm-render/build-webgl.sh "$PWD/animator/crates/wasm-render/pkg-webgl"`
    : `CARGO_TARGET_DIR="$PWD/runs/target" AVENGINE_BUILD_SLOTS="$PWD/runs/build-slots" ` +
      `CARGO_PROFILE_DEV_DEBUG=0 animator/crates/wasm-render/build.sh "$PWD/runs/wasm-render"`;

const ENTRY = "avengine_animator_wasm_render.js";
const WASM = "avengine_animator_wasm_render_bg.wasm";

let entryBytes;
try {
  entryBytes = await stat(join(pkg, ENTRY));
} catch {
  entryBytes = null;
}
if (!entryBytes) {
  console.log(`skip: the ${BACKEND === "webgl2" ? "WebGL2" : "WebGPU"} package is not built at ${pkg}`);
  console.log(`build it with: ${BUILD_HINT}`);
  process.exit(0);
}

let chromium;
try {
  ({ chromium } = createRequire(import.meta.url)("playwright"));
} catch (error) {
  console.log(`skip: playwright is unavailable (${error.message.split("\n")[0]})`);
  process.exit(0);
}

const scratch = await mkdtemp(join(tmpdir(), "capture-frame-"));
process.once("exit", () => rm(scratch, { recursive: true, force: true }));

const compiled = await compileModules(editor, scratch, [
  "src/capture/request.ts",
  "src/capture/alpha.ts",
  "src/capture/sheet.ts",
  "src/capture/png.ts",
  "src/video/codec/names.ts",
  "src/video/codec/errors.ts",
  "src/capture/frame.ts",
  "src/decodedImage.ts",
  "src/capture/fit.ts",
  "src/capture/handler.ts",
  "src/capture/preview.ts",
  "src/capture/bridge.ts",
  "src/capture/overlay.ts",
  "src/renderer/overlays/live.ts",
  "src/renderer/overlays/path.ts",
  "src/renderer/overlays/skeletal.ts",
  "src/renderer/overlays/canvas.ts",
  "src/renderer/overlays/primitives.ts",
  "src/renderer/overlays/transform.ts",
  "src/overlays.ts",
  "src/motionPath.ts",
  "src/sampleForStage.ts",
  "src/model.ts",
  "src/video/render/fit.ts",
  "src/video/capture/preview.ts",
  "src/video/sheet/plan.ts",
  "src/video/render/plan.ts",
  "src/renderer/gpuPackage.ts",
  "src/renderer/backends.ts",
  "src/renderer/textures.ts",
  "src/decodedImage.ts",
]);

async function manifest() {
  const files = [];
  for (const name of [ENTRY, WASM]) {
    const bytes = await readFile(join(pkg, name));
    files.push({ name, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
  }
  return { format: 1, entry: ENTRY, wasm: WASM, files };
}

const harness = `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Clean capture harness</title></head>
  <body>
    <script type="module">
      import { openCapture } from "/src/capture/frame.mjs";
      import { encodePngBase64 } from "/src/capture/png.mjs";
      import { capturePreviewPng } from "/src/capture/preview.mjs";
      import { capturePngSequence } from "/src/capture/png.mjs";
      import { captureSpriteSheet } from "/src/capture/sheet.mjs";

      const WIDTH = 320;
      const HEIGHT = 160;
      const CLEAR = [10, 13, 18, 255];
      const CAMERA = { scale: 0.4, origin_px: [160, 100] };

      function checksum(bytes) {
        let hash = 0x811c9dc5;
        for (let at = 0; at < bytes.length; at += 1) {
          hash ^= bytes[at];
          hash = Math.imul(hash, 0x01000193) >>> 0;
        }
        return hash >>> 0;
      }

      function differing(a, b) {
        let count = 0;
        for (let at = 0; at < a.length; at += 1) if (a[at] !== b[at]) count += 1;
        return count;
      }

      function coverage(rgba) {
        let covered = 0;
        let opaque = 0;
        for (let at = 0; at < rgba.length; at += 4) {
          if (
            rgba[at] !== CLEAR[0] ||
            rgba[at + 1] !== CLEAR[1] ||
            rgba[at + 2] !== CLEAR[2] ||
            rgba[at + 3] !== CLEAR[3]
          ) {
            covered += 1;
          }
          if (rgba[at + 3] === 255) opaque += 1;
        }
        return { covered, opaque };
      }

      function receipt(frame) {
        return {
          time_s: frame.time_s,
          items: frame.receipt.items,
          meshes: frame.receipt.meshes,
          planned_draws: frame.receipt.planned_draws,
          background: frame.background,
        };
      }

      async function main() {
        const started = performance.now();
        const projectRequests = [];
        const fetchTracked = async (path) => {
          projectRequests.push(path);
          const response = await fetch(path);
          return response;
        };
        const ron = await (await fetchTracked("/project/animator.ron")).text();
        const fabric = await (await fetchTracked("/project/parts/fabric.png")).blob();
        const assets = {
          ids: () => ["fabric"],
          file: (id) => (id === "fabric" ? fabric : undefined),
        };
        const source = { ron, assets };
        const base = {
          width: WIDTH,
          height: HEIGHT,
          clip: "breeze",
          skin: "fabric",
          camera: CAMERA,
        };
        const session = await openCapture(source, { width: WIDTH, height: HEIGHT });
        const first = await session.frame({ ...base, time_s: 0 });
        const firstCopy = first.rgba.slice();
        const second = await session.frame({ ...base, time_s: 0.5 });
        const back = await session.frame({ ...base, time_s: 0 });
        const near = await session.frame({
          ...base,
          time_s: 0,
          camera: { scale: 0.2, origin_px: [140, 90] },
        });
        const transparent = await session.frame({ ...base, time_s: 0.5, alpha: 0 });
        const opaquePng = await encodePngBase64({
          width: first.width,
          height: first.height,
          rgba: first.rgba,
        });
        const transparentPng = await encodePngBase64({
          width: transparent.width,
          height: transparent.height,
          rgba: transparent.rgba,
        });
        const adapter = session.adapter;
        const backend = session.backend;
        const resident = session.resident_textures;
        session.close();
        const sheet = await capturePreviewPng(source, {
          width: 160,
          height: 80,
          clip: "breeze",
          skin: "fabric",
          camera: { scale: 0.2, origin_px: [80, 40] },
          alpha: 0,
          times_s: [0, 0.5, 0],
          columns: 2,
        });
        const sequenceRequest = {
          width: 160,
          height: 80,
          clip: "breeze",
          skin: "fabric",
          camera: { scale: 0.2, origin_px: [80, 40] },
          alpha: 0,
          stem: "breeze",
          times_s: [0, 0.5, 0],
        };
        const sequence = await capturePngSequence(source, sequenceRequest);
        const sequenceAgain = await capturePngSequence(source, sequenceRequest);
        const spriteSheet = await captureSpriteSheet(source, {
          width: 160,
          height: 80,
          clip: "breeze",
          skin: "fabric",
          camera: { scale: 0.2, origin_px: [80, 40] },
          background: "#203040",
          padding: 4,
          columns: 2,
          times_s: [0, 0.5, 0],
        });
        const transparentSheet = await captureSpriteSheet(source, {
          width: 160,
          height: 80,
          clip: "breeze",
          skin: "fabric",
          camera: { scale: 0.2, origin_px: [80, 40] },
          background: "transparent",
          padding: 4,
          columns: 2,
          times_s: [0, 0.5, 0],
        });
        const progress = [];
        const progressRun = await capturePngSequence(source, {
          ...sequenceRequest,
          onProgress: (value) => progress.push(value),
        });
        const controller = new AbortController();
        let abortedAfter = 0;
        let cancelled = null;
        try {
          await capturePngSequence(source, {
            ...sequenceRequest,
            signal: controller.signal,
            onProgress: () => {
              abortedAfter += 1;
              controller.abort();
            },
          });
        } catch (error) {
          cancelled = { name: error.name, code: error.code || null, abortedAfter };
        }
        const afterCancel = await capturePngSequence(source, sequenceRequest);
        const pngBytes = atob(opaquePng).length;
        return {
          adapter,
          backend,
          resident,
          canvasElements: document.querySelectorAll("canvas").length,
          projectRequests,
          ronLength: ron.length,
          sourceUnchanged: source.ron === ron && source.assets.ids().length === 1,
          firstChecksum: checksum(first.rgba),
          firstCopyAfterLaterCaptures: checksum(firstCopy),
          backChecksum: checksum(back.rgba),
          firstVsSecond: differing(first.rgba, second.rgba),
          firstVsNear: differing(first.rgba, near.rgba),
          firstVsCopy: differing(first.rgba, firstCopy),
          coverage: coverage(first.rgba),
          opaque: { png: opaquePng, bytes: pngBytes },
          transparent: {
            png: transparentPng,
            background: transparent.background,
            opaquePixels: coverage(transparent.rgba).opaque,
          },
          receipts: [receipt(first), receipt(second), receipt(back)],
          sheet: {
            png: sheet.png,
            times_s: sheet.times_s,
            background: sheet.background,
            layout: sheet.layout,
          },
          progress,
          sequence: {
            names: sequence.names,
            width: sequence.width,
            height: sequence.height,
            frame_count: sequence.frame_count,
            entries: sequence.entries,
            repeated: sequenceAgain.entries.every(
              (entry, index) => entry.png === sequence.entries[index].png,
            ),
            progressCount: progressRun.entries.length,
            afterCancel: afterCancel.entries.every(
              (entry, index) => entry.png === sequence.entries[index].png,
            ),
          },
          spriteSheet: {
            png: spriteSheet.png,
            layout: spriteSheet.layout,
            times_s: spriteSheet.times_s,
            background: spriteSheet.background,
          },
          transparentSheet: {
            png: transparentSheet.png,
            layout: transparentSheet.layout,
          },
          cancelled,
          timings_ms: { total: Math.round(performance.now() - started) },
        };
      }

      try {
        window.__captureResult = await main();
      } catch (error) {
        window.__captureResult = { status: "error", reason: String(error && error.stack ? error.stack : error) };
      }
    </script>
  </body>
</html>
`;

await writeFile(join(scratch, "harness.html"), harness);
const manifestJson = await manifest();
await writeFile(join(scratch, "manifest.json"), JSON.stringify(manifestJson));

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".ron": "text/plain; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};

function serve(response, path) {
  return stat(path).then(
    (info) => {
      if (!info.isFile()) throw Error("not a file");
      response.writeHead(200, {
        "content-type": MIME[extname(path)] ?? "application/octet-stream",
        "content-length": info.size,
      });
      createReadStream(path).pipe(response);
    },
    () => {
      response.writeHead(404, { "content-type": "text/plain" });
      response.end("not found");
    },
  );
}

const server = createServer((request, response) => {
  const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
  let path;
  if (pathname === "/" || pathname === "/harness.html") {
    path = join(scratch, "harness.html");
  } else if (pathname.startsWith("/src/")) {
    const name = pathname.slice("/src/".length);
    path = compiled.get(`src/${name.replace(/\.mjs$/, ".ts")}`) ?? join(scratch, "src", name);
  } else if (pathname === `/${BACKEND}/manifest.json`) {
    path = join(scratch, "manifest.json");
  } else if (pathname.startsWith(`/${BACKEND}/`)) {
    path = join(pkg, pathname.slice(`/${BACKEND}/`.length));
  } else if (pathname.startsWith("/project/")) {
    path = join(project, pathname.slice("/project/".length));
  } else {
    path = join(scratch, pathname.slice(1));
  }
  serve(response, path).catch(() => {
    response.writeHead(500);
    response.end();
  });
});

await new Promise((done) => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${server.address().port}`;

const launchOptions = {
  headless: true,
  args:
    BACKEND === "webgl2"
      ? [
          "--use-angle=swiftshader",
          "--enable-unsafe-swiftshader",
        ]
      : ["--enable-unsafe-webgpu", "--enable-features=Vulkan"],
};
if (process.env.CHROMIUM_PATH) launchOptions.executablePath = process.env.CHROMIUM_PATH;

let browser;
try {
  browser = await chromium.launch(launchOptions);
} catch (error) {
  console.log(`skip: Chromium did not start (${error.message.split("\n")[0]})`);
  server.close();
  process.exit(0);
}

const failures = [];
function check(condition, message) {
  if (!condition) failures.push(message);
}

try {
  const page = await browser.newPage();
  if (BACKEND === "webgl2") {
    await page.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, "gpu", {
        configurable: true,
        get: () => undefined,
      });
    });
  }
  page.on("console", (message) => {
    if (message.type() === "error") console.log(`page console: ${message.text()}`);
  });
  await page.goto(`${origin}/harness.html`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.__captureResult !== undefined, null, {
    timeout: 180_000,
  });
  const result = await page.evaluate(() => window.__captureResult);
  if (result.status === "error") {
    console.log(`failed: the capture harness reported ${result.reason}`);
    process.exitCode = 1;
  } else {
    for (const field of ["opaque", "transparent", "sheet", "spriteSheet", "transparentSheet"]) {
      if (result[field] && typeof result[field].png === "string") {
        result[field].png = Buffer.from(result[field].png, "base64");
      }
    }
    for (const entry of result.sequence.entries) {
      entry.png = Buffer.from(entry.png, "base64");
    }
    check(result.canvasElements === 0, `the capture path exposes no canvas, got ${result.canvasElements}`);
    check(result.sourceUnchanged === true, "the capture source document is unchanged");
    check(result.projectRequests.length === 2, `two project fetches, got ${result.projectRequests.length}`);
    check(result.resident === 1, `one resident texture, got ${result.resident}`);
    check(result.firstChecksum === result.firstCopyAfterLaterCaptures, "an earlier frame keeps its own bytes");
    check(result.firstChecksum === result.backChecksum, "a seek back reproduces the frame byte for byte");
    check(result.firstVsCopy === 0, "a captured frame is not rewritten by later captures");
    check(result.firstVsSecond > 0, "a different playhead renders different pixels");
    check(result.firstVsNear > 0, "an explicit camera change renders different pixels");
    check(result.coverage.covered > 1000, `the clip covers ${result.coverage.covered} pixels`);
    check(result.receipts[0].time_s === 0, `receipt time expected 0, got ${result.receipts[0].time_s}`);
    check(
      Math.abs(result.receipts[1].time_s - 0.5) < 1e-9,
      `receipt time expected 0.5, got ${result.receipts[1].time_s}`,
    );
    check(result.receipts[0].items > 0, "the receipt reports draw-list items");
    check(result.transparent.background > 0, "a transparent capture reports background pixels");

    const opaque = decodePng(result.opaque.png);
    check(opaque.width === 320 && opaque.height === 160, `opaque PNG is ${opaque.width}x${opaque.height}`);
    let opaquePixels = 0;
    for (let at = 3; at < opaque.pixels.length; at += 4) {
      if (opaque.pixels[at] === 255) opaquePixels += 1;
    }
    check(opaquePixels === 320 * 160, "an opaque capture is fully opaque");
    const opaqueMetrics = captureMetrics(opaque);
    check(opaqueMetrics.nonUniform > 0.01, `opaque capture varies: ${opaqueMetrics.nonUniform}`);

    const transparent = decodePng(result.transparent.png);
    let cleared = 0;
    let solid = 0;
    for (let at = 3; at < transparent.pixels.length; at += 4) {
      if (transparent.pixels[at] === 0) cleared += 1;
      else if (transparent.pixels[at] === 255) solid += 1;
    }
    check(cleared === result.transparent.background, `cleared ${cleared} of ${result.transparent.background} background pixels`);
    check(cleared > 0 && solid > 0, "a transparent capture keeps artwork opaque");

    const sheetImage = decodePng(result.sheet.png);
    const layout = result.sheet.layout;
    check(
      sheetImage.width === layout.width && sheetImage.height === layout.height,
      `sheet is ${sheetImage.width}x${sheetImage.height}, laid out ${layout.width}x${layout.height}`,
    );
    check(result.sheet.times_s.length === 3, "the sheet reports three sampled times");
    assert.deepEqual(layout, { columns: 2, rows: 2, width: 320, height: 160, cell_width: 160, cell_height: 80 });
    const cell = (index) => {
      const column = index % layout.columns;
      const row = Math.floor(index / layout.columns);
      const pixels = [];
      for (let y = 0; y < layout.cell_height; y += 1) {
        for (let x = 0; x < layout.cell_width; x += 1) {
          const at = ((row * layout.cell_height + y) * sheetImage.width + column * layout.cell_width + x) * 4;
          pixels.push(...sheetImage.pixels.subarray(at, at + 4));
        }
      }
      return Uint8Array.from(pixels);
    };
    const firstCell = cell(0);
    const secondCell = cell(1);
    const repeatCell = cell(2);
    let cellDifferences = 0;
    let repeatDifferences = 0;
    for (let at = 0; at < firstCell.length; at += 1) {
      if (firstCell[at] !== secondCell[at]) cellDifferences += 1;
      if (firstCell[at] !== repeatCell[at]) repeatDifferences += 1;
    }
    check(cellDifferences > 0, "the sheet cells differ by requested timestamp");
    check(repeatDifferences === 0, "the sheet repeats a requested timestamp exactly");
    check(
      result.sheet.background.length === 3 && result.sheet.background.every((count) => count > 0),
      "every sheet cell captured a transparent background",
    );
    for (const [index, pixels] of [firstCell, secondCell, repeatCell].entries()) {
      let artwork = 0;
      for (let at = 3; at < pixels.length; at += 4) if (pixels[at] > 0) artwork += 1;
      check(artwork > 100, `sheet cell ${index} drew ${artwork} artwork pixels in an 80-pixel-high target`);
    }

    const sequenceImages = result.sequence.entries.map((entry) => decodePng(entry.png));
    check(result.sequence.frame_count === 3, `sequence frame count ${result.sequence.frame_count}`);
    check(
      result.sequence.names.join(",") === "breeze_0001.png,breeze_0002.png,breeze_0003.png",
      `sequence names ${result.sequence.names.join(",")}`
    );
    check(result.sequence.width === 160 && result.sequence.height === 80, "the sequence reports its target size");
    check(
      sequenceImages.every((image) => image.width === 160 && image.height === 80),
      "every sequence PNG is exactly 160x80"
    );
    check(
      Buffer.compare(sequenceImages[0].pixels, sequenceImages[2].pixels) === 0,
      "a repeated timestamp encodes the same sequence pixels"
    );
    check(
      Buffer.compare(sequenceImages[0].pixels, sequenceImages[1].pixels) !== 0,
      "a different timestamp encodes different sequence pixels"
    );
    check(result.sequence.repeated === true, "a repeated sequence export encodes byte-identical PNGs");
    check(result.sequence.afterCancel === true, "a cancelled sequence leaves the capture path usable");
    check(
      result.progress.length === 3 && result.progress[2] === 1 && result.progress[1] > result.progress[0],
      `sequence progress was ${result.progress.join(",")}`
    );
    check(
      result.cancelled !== null && result.cancelled.name === "AbortError" && result.cancelled.abortedAfter === 1,
      `cancellation ${JSON.stringify(result.cancelled)}`
    );

    const spriteImage = decodePng(result.spriteSheet.png);
    const spriteLayout = result.spriteSheet.layout;
    assert.deepEqual(spriteLayout, {
      frameCount: 3,
      columns: 2,
      rows: 2,
      cellWidth: 160,
      cellHeight: 80,
      padding: 4,
      width: 332,
      height: 172,
    });
    check(
      spriteImage.width === 332 && spriteImage.height === 172,
      `sprite sheet is ${spriteImage.width}x${spriteImage.height}`
    );
    const sheetPixel = (image, layout, x, y) => {
      const at = (y * layout.width + x) * 4;
      return [...image.pixels.subarray(at, at + 4)];
    };
    const fill = [32, 48, 64, 255];
    assert.deepEqual(sheetPixel(spriteImage, spriteLayout, 0, 0), fill, "outer padding fill");
    assert.deepEqual(sheetPixel(spriteImage, spriteLayout, 166, 10), fill, "gutter fill");
    assert.deepEqual(sheetPixel(spriteImage, spriteLayout, 168, 88), fill, "unused cell fill");
    const cellPixels = (image, layout, index) => {
      const column = index % layout.columns;
      const row = Math.floor(index / layout.columns);
      const x = layout.padding + column * (layout.cellWidth + layout.padding);
      const y0 = layout.padding + row * (layout.cellHeight + layout.padding);
      const out = Buffer.alloc(layout.cellWidth * layout.cellHeight * 4);
      for (let y = 0; y < layout.cellHeight; y += 1) {
        const from = ((y0 + y) * layout.width + x) * 4;
        image.pixels.copy(out, y * layout.cellWidth * 4, from, from + layout.cellWidth * 4);
      }
      return out;
    };
    const expectedCell = (source, background) => {
      const out = Buffer.from(source.pixels);
      if (!background) return out;
      for (let at = 0; at < out.length; at += 4) {
        if (out[at + 3] !== 0) continue;
        out[at] = background[0];
        out[at + 1] = background[1];
        out[at + 2] = background[2];
        out[at + 3] = 255;
      }
      return out;
    };
    for (const [index, source] of [0, 1, 0].entries()) {
      check(
        Buffer.compare(cellPixels(spriteImage, spriteLayout, index), expectedCell(sequenceImages[source], fill)) === 0,
        `opaque sheet cell ${index} matches sequence frame ${source} in request order`
      );
    }
    check(
      result.spriteSheet.background.length === 3 && result.spriteSheet.background.every((count) => count > 0),
      "every sheet cell captured a transparent background"
    );

    const transparentSheetImage = decodePng(result.transparentSheet.png);
    const transparentSheetLayout = result.transparentSheet.layout;
    check(
      transparentSheetImage.width === 332 && transparentSheetImage.height === 172,
      `transparent sheet is ${transparentSheetImage.width}x${transparentSheetImage.height}`
    );
    assert.deepEqual(sheetPixel(transparentSheetImage, transparentSheetLayout, 0, 0), [0, 0, 0, 0]);
    for (const [index, source] of [0, 1, 0].entries()) {
      check(
        Buffer.compare(
          cellPixels(transparentSheetImage, transparentSheetLayout, index),
          expectedCell(sequenceImages[source], null),
        ) === 0,
        `transparent sheet cell ${index} keeps sequence frame ${source} pixels`
      );
    }

    check(result.backend === BACKEND, `capture backend expected ${BACKEND}, got ${result.backend}`);
    console.log("clean capture receipt");
    console.log(`adapter: ${result.adapter}, backend: ${result.backend}`);
    console.log(
      `target 320x160, coverage ${result.coverage.covered}, opacity ${opaqueMetrics.opaque}, ` +
        `colours ${opaqueMetrics.colours}`,
    );
    console.log(
      `seek: identical ${result.firstChecksum === result.backChecksum}, ` +
        `time differing bytes ${result.firstVsSecond}, camera differing bytes ${result.firstVsNear}`,
    );
    console.log(
      `receipts: ${result.receipts
        .map((item) => `t=${item.time_s} items=${item.items} meshes=${item.meshes} draws=${item.planned_draws}`)
        .join("; ")}`,
    );
    console.log(
      `png: opaque ${result.opaque.png.length} B (${result.opaque.bytes} raw), ` +
        `transparent ${result.transparent.png.length} B, background pixels ${result.transparent.background}`,
    );
    console.log(
      `sheet: ${layout.width}x${layout.height} cells ${result.sheet.background.join("/")} ` +
        `background pixels, cell differences ${cellDifferences}, repeats identical`,
    );
    console.log(`canvas elements: ${result.canvasElements}, project fetches: ${result.projectRequests.length}`);
    console.log(`timings ms: ${result.timings_ms.total}`);

    if (failures.length > 0) {
      for (const failure of failures) console.log(`failed: ${failure}`);
      process.exitCode = 1;
    } else {
      console.log("ok: clean capture pixels, seek and document state passed");
    }
  }
} finally {
  await browser.close();
  server.close();
}
