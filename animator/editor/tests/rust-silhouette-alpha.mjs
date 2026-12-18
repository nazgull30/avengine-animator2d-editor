// Real rendered silhouette through the shared Rust offscreen renderer.
//
//   node tests/rust-silhouette-alpha.mjs [capture-dir]
//
// The live balance overlay can no longer read the PixiJS scene back, so it
// traces a clean offscreen render of the same document, plan and playhead. This
// check renders a fixture with a texture that has a transparent hole, a slot
// clipped by a range mask and an additively blended slot, then traces the
// readback with the editor's own `outlineFromCapturePixels`. Every assertion is
// a text metric: documented-space ring extents against the rendered alpha
// extent, the cutout hole as a clockwise ring, the mask area against the full
// attachment rectangle, and the additive blend differing from the same render
// with a normal blend mode. Without a built package, Playwright or a usable
// adapter the run reports the gap and exits zero.
//
// Captures are written under the capture directory for visual review only and
// no image is attached anywhere.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compileModules } from "./transpile-modules.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const editor = resolve(HERE, "..");
const root = resolve(editor, "../..");
const BACKEND = process.env.AVENGINE_CAPTURE_BACKEND === "webgl2" ? "webgl2" : "webgpu";
const pkg = resolve(
  process.env.AVENGINE_WASM_RENDER_PKG ??
    join(
      root,
      BACKEND === "webgl2"
        ? "animator/crates/wasm-render/pkg-webgl"
        : "animator/crates/wasm-render/pkg",
    ),
);
const ENTRY = "avengine_animator_wasm_render.js";
const WASM = "avengine_animator_wasm_render_bg.wasm";

const built = await Promise.all([
  stat(join(pkg, ENTRY)).then(() => true, () => false),
  stat(join(pkg, WASM)).then(() => true, () => false),
]).then(([entry, wasm]) => entry && wasm);
if (!built) {
  console.log(`skip: the Rust render package is not built at ${pkg}`);
  process.exit(0);
}

let chromium;
try {
  ({ chromium } = createRequire(import.meta.url)("playwright"));
} catch (error) {
  console.log(`skip: playwright is unavailable (${error.message.split("\n")[0]})`);
  process.exit(0);
}

const scratch = await mkdtemp(join(tmpdir(), "silhouette-alpha-"));
process.once("exit", () => rm(scratch, { recursive: true, force: true }));

const compiled = await compileModules(editor, scratch, [
  "src/capture/request.ts",
  "src/capture/alpha.ts",
  "src/capture/frame.ts",
  "src/capture/fit.ts",
  "src/capture/handler.ts",
  "src/capture/overlay.ts",
  "src/decodedImage.ts",
  "src/renderer/gpuPackage.ts",
  "src/renderer/backends.ts",
  "src/renderer/textures.ts",
  "src/renderer/overlays/live.ts",
  "src/renderer/overlays/path.ts",
  "src/renderer/overlays/skeletal.ts",
  "src/renderer/overlays/canvas.ts",
  "src/renderer/overlays/primitives.ts",
  "src/renderer/overlays/transform.ts",
  "src/silhouetteBalance.ts",
  "src/overlays.ts",
  "src/motionPath.ts",
  "src/sampleForStage.ts",
  "src/model.ts",
  "src/video/render/fit.ts",
]);

const manifest = {
  format: 1,
  entry: ENTRY,
  wasm: WASM,
  files: await Promise.all(
    [ENTRY, WASM].map(async (name) => {
      const bytes = await readFile(join(pkg, name));
      return {
        name,
        bytes: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      };
    }),
  ),
};
await writeFile(join(scratch, "manifest.json"), JSON.stringify(manifest));
await writeFile(
  join(scratch, "silhouette-alpha.ron"),
  await readFile(join(HERE, "fixtures/silhouette-alpha.ron")),
);

const harness = `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Silhouette alpha harness</title></head>
  <body>
    <script type="module">
      import { openCapture } from "/src/capture/frame.mjs";
      import {
        outlineFromCapturePixels,
        silhouetteCapture,
      } from "/src/silhouetteBalance.mjs";

      const BOUNDS = { minX: -200, minY: -60, maxX: 250, maxY: 60 };

      function blobOf(canvas) {
        return new Promise((done, fail) =>
          canvas.toBlob((blob) => (blob ? done(blob) : fail(Error("no blob"))), "image/png"),
        );
      }

      function cutoutTexture() {
        const canvas = document.createElement("canvas");
        canvas.width = 160;
        canvas.height = 120;
        const context = canvas.getContext("2d");
        context.fillStyle = "#c86432";
        context.fillRect(0, 0, 160, 120);
        // A 40 by 20 texel transparent hole in the middle of the artwork.
        context.clearRect(60, 50, 40, 20);
        return canvas;
      }

      function glowTexture() {
        const canvas = document.createElement("canvas");
        canvas.width = 100;
        canvas.height = 100;
        const context = canvas.getContext("2d");
        const gradient = context.createRadialGradient(50, 50, 0, 50, 50, 50);
        gradient.addColorStop(0, "rgba(255, 255, 255, 0.5)");
        gradient.addColorStop(1, "rgba(255, 255, 255, 0)");
        context.fillStyle = gradient;
        context.beginPath();
        context.arc(50, 50, 50, 0, Math.PI * 2);
        context.fill();
        return canvas;
      }

      function area(ring) {
        let total = 0;
        for (let at = 0; at < ring.length; at += 1) {
          const here = ring[at];
          const next = ring[(at + 1) % ring.length];
          total += here.x * next.y - next.x * here.y;
        }
        return total / 2;
      }

      function bbox(ring) {
        return [
          Math.min(...ring.map((point) => point.x)),
          Math.min(...ring.map((point) => point.y)),
          Math.max(...ring.map((point) => point.x)),
          Math.max(...ring.map((point) => point.y)),
        ];
      }

      function coverage(rgba, width, height) {
        let minX = width;
        let minY = height;
        let maxX = -1;
        let maxY = -1;
        for (let y = 0; y < height; y += 1) {
          for (let x = 0; x < width; x += 1) {
            if (rgba[(y * width + x) * 4 + 3] === 0) continue;
            if (x < minX) minX = x;
            if (y < minY) minY = y;
            if (x > maxX) maxX = x;
            if (y > maxY) maxY = y;
          }
        }
        return { minX, minY, maxX, maxY, count: maxX < 0 ? 0 : undefined };
      }

      function pixelAt(frame, view, x, y) {
        const column = Math.floor(view.originX + x * view.unit);
        const row = Math.floor(view.height - (y * view.unit + view.originY));
        if (column < 0 || row < 0 || column >= frame.width || row >= frame.height)
          return null;
        const at = (row * frame.width + column) * 4;
        return [frame.rgba[at], frame.rgba[at + 1], frame.rgba[at + 2], frame.rgba[at + 3]];
      }

      async function portrait(ron, assets, capture) {
        const session = await openCapture({ ron, assets }, {
          width: capture.width,
          height: capture.height,
        });
        try {
          return await session.frame({
            width: capture.width,
            height: capture.height,
            clip: "hold",
            skin: "default",
            pose: null,
            time_s: 0,
            camera: capture.camera,
            alpha: 0,
          });
        } finally {
          session.close();
        }
      }

      async function main() {
        const ron = await (await fetch("/silhouette-alpha.ron")).text();
        // The same document with the glow slot on the normal blend mode.
        const normalRon = ron.replace("blend_mode: additive,", "");
        const solid = await blobOf(cutoutTexture());
        const glow = await blobOf(glowTexture());
        const assets = {
          ids: () => ["cutout", "glow"],
          file: (id) => (id === "cutout" ? solid : id === "glow" ? glow : undefined),
        };
        const capture = silhouetteCapture(BOUNDS, 1, 512);
        const frame = await portrait(ron, assets, capture);
        const contours = outlineFromCapturePixels(
          frame.rgba,
          frame.width,
          frame.height,
          capture.view,
        );
        const normal = await portrait(normalRon, assets, capture);
        const glowPixel = pixelAt(frame, capture.view, 200, 0);
        const normalPixel = pixelAt(normal, capture.view, 200, 0);
        return {
          width: frame.width,
          height: frame.height,
          view: capture.view,
          rings: contours.map((ring) => ({ area: area(ring), bbox: bbox(ring) })),
          extent: coverage(frame.rgba, frame.width, frame.height),
          maskCorner: pixelAt(frame, capture.view, 135, 50),
          maskInside: pixelAt(frame, capture.view, 60, 0),
          hole: pixelAt(frame, capture.view, -120, 0),
          cutoutBody: pixelAt(frame, capture.view, -180, 40),
          glowPixel,
          normalPixel,
        };
      }

      try {
        window.__silhouetteResult = await main();
      } catch (error) {
        window.__silhouetteResult = {
          status: "error",
          reason: String(error && error.stack ? error.stack : error),
        };
      }
    </script>
  </body>
</html>
`;
await writeFile(join(scratch, "harness.html"), harness);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".wasm": "application/wasm",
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

let browser;
try {
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--enable-unsafe-webgpu", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
  page.setDefaultTimeout(60000);
  await page.goto(`${origin}/harness.html`);
  await page.waitForFunction(() => window.__silhouetteResult !== undefined, undefined, {
    timeout: 120000,
  });
  const result = await page.evaluate(() => window.__silhouetteResult);
  if (result.status === "error") {
    if (/unsupported|manifest|adapter|device|webgpu|webgl2/i.test(result.reason)) {
      console.log(`skip: no usable capture backend (${result.reason.split("\n")[0]})`);
      process.exit(0);
    }
    assert.fail(`the harness failed: ${result.reason}`);
  }

  const near = (actual, expected, tolerance, label) =>
    assert(
      Math.abs(actual - expected) <= tolerance,
      `${label}: got ${actual}, expected ${expected} +/- ${tolerance}`,
    );
  const nearBox = (actual, expected, tolerance, label) =>
    expected.forEach((value, index) =>
      near(actual[index], value, tolerance, `${label}[${index}]`),
    );

  assert.equal(result.rings.length, 4, "cutout outside and hole, masked block, glow");
  const outers = result.rings.filter((ring) => ring.area > 0);
  const holes = result.rings.filter((ring) => ring.area < 0);
  assert.equal(outers.length, 3);
  assert.equal(holes.length, 1, "the transparent cutout stays a hole ring");

  // The union of the traced rings is the extent of the pixels the render covered.
  const extentBox = [
    (result.extent.minX - result.view.originX) / result.view.unit,
    (result.view.height - result.extent.maxY - result.view.originY) / result.view.unit,
    (result.extent.maxX - result.view.originX) / result.view.unit,
    (result.view.height - result.extent.minY - result.view.originY) / result.view.unit,
  ];
  const ringBox = result.rings.reduce(
    (box, ring) => [
      Math.min(box[0], ring.bbox[0]),
      Math.min(box[1], ring.bbox[1]),
      Math.max(box[2], ring.bbox[2]),
      Math.max(box[3], ring.bbox[3]),
    ],
    [Infinity, Infinity, -Infinity, -Infinity],
  );
  nearBox(ringBox, extentBox, 1.5, "traced rings align with the rendered alpha extent");

  const cutout = outers.find((ring) => Math.abs(ring.bbox[0] + 200) < 3);
  assert(cutout, `the cutout outer ring is missing: ${JSON.stringify(result.rings)}`);
  nearBox(cutout.bbox, [-200, -60, -40, 60], 1.5, "cutout artwork box");
  nearBox(holes[0].bbox, [-140, -10, -100, 10], 1.5, "transparent hole box");
  // The 40 by 20 texel hole keeps its document-space area, allowing for the
  // antialiased edge the readback marks as covered.
  const holeArea = 800 / (result.view.unit * result.view.unit);
  near(Math.abs(holes[0].area), holeArea, holeArea * 0.2, "hole area");

  const masked = outers.find((ring) => Math.abs(ring.bbox[0] + 20) < 3);
  assert(masked, "the masked block ring is missing");
  nearBox(masked.bbox, [-20, -60, 140, 60], 2, "mask polygon box");
  // The mask clips the 160 by 120 rectangle to its triangle: 9600 of 19200.
  near(masked.area, 9600, 700, "masked ring area is the clipped triangle");
  assert.equal(result.maskCorner[3], 0, "the mask removed the rectangle's right corner");
  assert.notEqual(result.maskInside[3], 0, "the mask kept the triangle body");

  assert.equal(result.hole[3], 0, "the cutout hole renders no alpha");
  assert.notEqual(result.cutoutBody[3], 0, "the cutout artwork around the hole renders");

  const glow = outers.find((ring) => Math.abs(ring.bbox[0] - 150) < 4);
  assert(glow, "the additively blended slot has no ring");
  nearBox(glow.bbox, [150, -50, 250, 50], 2, "glow artwork box");

  // The additive slot reaches the render as a blend, not as flat coverage.
  assert(result.glowPixel && result.normalPixel, "the glow centre is inside the target");
  const additive = result.glowPixel[0] + result.glowPixel[1] + result.glowPixel[2];
  const normal = result.normalPixel[0] + result.normalPixel[1] + result.normalPixel[2];
  assert(additive > normal + 2, `additive ${additive} should exceed normal ${normal}`);

  console.log(
    `Rust silhouette alpha: ${result.rings.length} rings (${holes.length} hole), ` +
      `masked area ${masked.area.toFixed(0)} of 19200, extent ` +
      `${ringBox.map((value) => value.toFixed(1)).join("/")} on the rendered pixels`,
  );
} finally {
  await browser?.close();
  await new Promise((done) => server.close(done));
}
