// Animated slot-range mask activation through the clean capture path.
//
//   node tests/mask-activation.mjs
//   AVENGINE_CAPTURE_BACKEND=webgl2 node tests/mask-activation.mjs
//
// The fixture stores one triangle mask over a single red 8x8 rectangle and a
// wave clip with three keys: active at 0 s, inactive at 1 s and reactivated at
// 1.5 s with a one-unit X offset. Only the masked slot is in the mask range, so
// activation changes real pixels instead of being hidden by an identically
// shaped sibling. Every value below is read back from the offscreen renderer's
// colour target and judged as text: a covered probe is the slot's opaque red, an
// uncovered probe is the shared clear colour. The same frames are encoded as a
// PNG sequence and a sprite sheet so the packaging paths cannot drift from the
// frame the sampler drew. A second clip keeps its own inactive track, a repeat
// after a seek must be byte-identical, and the reel plan must never sample the
// exclusive end of a clip.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { decodePng } from "./png-metrics.mjs";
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

const scratch = await mkdtemp(join(tmpdir(), "mask-activation-"));
process.once("exit", () => rm(scratch, { recursive: true, force: true }));

const compiled = await compileModules(editor, scratch, [
  "src/capture/request.ts",
  "src/capture/alpha.ts",
  "src/capture/sheet.ts",
  "src/capture/png.ts",
  "src/video/codec/names.ts",
  "src/video/codec/errors.ts",
  "src/video/capture/preview.ts",
  "src/capture/frame.ts",
  "src/decodedImage.ts",
  "src/capture/fit.ts",
  "src/video/render/fit.ts",
  "src/video/sheet/plan.ts",
  "src/video/render/plan.ts",
  "src/renderer/gpuPackage.ts",
  "src/renderer/backends.ts",
  "src/renderer/textures.ts",
]);

const plan = await import(pathToFileURL(compiled.get("src/video/render/plan.ts")).href);

async function manifest() {
  const files = [];
  for (const name of [ENTRY, WASM]) {
    const bytes = await readFile(join(pkg, name));
    files.push({
      name,
      bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    });
  }
  return { format: 1, entry: ENTRY, wasm: WASM, files };
}

const harness = `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Animated mask activation</title></head>
  <body>
    <script type="module">
      import { openCapture } from "/src/capture/frame.mjs";
      import { capturePngSequence } from "/src/capture/png.mjs";
      import { captureSpriteSheet } from "/src/capture/sheet.mjs";

      const WIDTH = 128;
      const HEIGHT = 128;
      const CAMERA = { scale: 12, origin_px: [64, 64] };
      const CLEAR = [10, 13, 18, 255];
      const RED = [255, 0, 0, 255];
      // Document space -> presentation pixels: x = 64 + x * 12,
      // y = 64 - y * 12, and the triangle is (-4,-4) (4,-4) (0,4).
      const PROBES = {
        // Always inside the triangle, before and after the +1 X offset.
        inside: [64, 100],
        // Inside the rect but outside the triangle, inactive only.
        outside: [28, 28],
        // Inside the base triangle, pushed out by the reactivated offset.
        shifted: [25, 109],
      };
      const TIMES = [0, 0.9, 1, 1.4, 1.5, 1.9, 1.99];

      function pixel(rgba, [x, y]) {
        const at = (y * WIDTH + x) * 4;
        return [rgba[at], rgba[at + 1], rgba[at + 2], rgba[at + 3]];
      }

      function probes(rgba) {
        return {
          inside: pixel(rgba, PROBES.inside),
          outside: pixel(rgba, PROBES.outside),
          shifted: pixel(rgba, PROBES.shifted),
        };
      }

      function checksum(bytes) {
        let hash = 0x811c9dc5;
        for (let at = 0; at < bytes.length; at += 1) {
          hash ^= bytes[at];
          hash = Math.imul(hash, 0x01000193) >>> 0;
        }
        return hash >>> 0;
      }

      async function main() {
        const ron = await (await fetch("/fixture.ron")).text();
        const source = { ron, assets: { ids: () => [], file: () => undefined } };
        const session = await openCapture(source, { width: WIDTH, height: HEIGHT });
        const frameAt = async (clip, time_s) => {
          const frame = await session.frame({
            width: WIDTH,
            height: HEIGHT,
            skin: "default",
            clip,
            time_s,
            camera: CAMERA,
          });
          return {
            requested_s: time_s,
            time_s: frame.time_s,
            adapter: session.adapter,
            backend: session.backend,
            probes: probes(frame.rgba),
            checksum: checksum(frame.rgba),
          };
        };
        const first = await frameAt("wave", 0);
        const firstPixels = first.checksum;
        const frames = [];
        for (const time_s of TIMES) frames.push(await frameAt("wave", time_s));
        // A seek away and back must present the same sampled mask state.
        const seeked = await frameAt("wave", 1.5);
        const back = await frameAt("wave", 0);
        const idle = [await frameAt("idle", 0), await frameAt("idle", 1.5)];
        session.close();

        const sequence = await capturePngSequence(source, {
          width: WIDTH,
          height: HEIGHT,
          skin: "default",
          clip: "wave",
          camera: CAMERA,
          times_s: [0, 1, 1.5],
        });
        const sheet = await captureSpriteSheet(source, {
          width: WIDTH,
          height: HEIGHT,
          skin: "default",
          clip: "wave",
          camera: CAMERA,
          background: "transparent",
          columns: 3,
          times_s: [0, 1, 1.5],
        });
        return {
          adapter: first.adapter,
          backend: first.backend,
          clear: CLEAR,
          red: RED,
          first: firstPixels,
          frames,
          postSeek: {
            seeked: seeked.checksum,
            back: back.checksum,
          },
          idle,
          sequence: {
            entries: sequence.entries,
            times_s: sequence.entries.map((entry) => entry.time_s),
          },
          sheet: {
            png: sheet.png,
            layout: sheet.layout,
            times_s: sheet.times_s,
          },
        };
      }

      try {
        window.__maskResult = { status: "ok", value: await main() };
      } catch (error) {
        window.__maskResult = {
          status: "error",
          reason: String(error && error.stack ? error.stack : error),
        };
      }
    </script>
  </body>
</html>
`;

await writeFile(join(scratch, "harness.html"), harness);
await writeFile(join(scratch, "manifest.json"), JSON.stringify(await manifest()));
await writeFile(
  join(scratch, "fixture.ron"),
  await readFile(join(HERE, "fixtures/animated-mask.ron")),
);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".wasm": "application/wasm",
  ".json": "application/json; charset=utf-8",
  ".ron": "text/plain; charset=utf-8",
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
  } else if (pathname === "/fixture.ron") {
    path = join(scratch, "fixture.ron");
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

const launchOptions = {
  headless: true,
  args:
    BACKEND === "webgl2"
      ? ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"]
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

const RED = [255, 0, 0, 255];
const CLEAR = [10, 13, 18, 255];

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
  await page.waitForFunction(() => window.__maskResult !== undefined, null, {
    timeout: 180_000,
  });
  const result = await page.evaluate(() => window.__maskResult);
  if (result.status === "error") {
    console.log(`failed: the capture harness reported ${result.reason}`);
    process.exitCode = 1;
  } else {
    const value = result.value;
    assert.equal(value.backend, BACKEND, `the capture opened ${value.backend}`);
    // Expected activation per requested time: active, inactive or reactivated
    // with the authored one-unit X offset.
    const expected = new Map([
      [0, { inside: RED, outside: CLEAR, shifted: RED }],
      [0.9, { inside: RED, outside: CLEAR, shifted: RED }],
      [1, { inside: RED, outside: RED, shifted: RED }],
      [1.4, { inside: RED, outside: RED, shifted: RED }],
      [1.5, { inside: RED, outside: CLEAR, shifted: CLEAR }],
      [1.9, { inside: RED, outside: CLEAR, shifted: CLEAR }],
      [1.99, { inside: RED, outside: CLEAR, shifted: CLEAR }],
    ]);
    for (const frame of value.frames) {
      assert.equal(
        frame.time_s,
        frame.requested_s,
        `the sampler reported ${frame.time_s} for a ${frame.requested_s} s request`,
      );
      assert.ok(frame.time_s < 2, `frame time ${frame.time_s} is inside the exclusive clip end`);
      const want = expected.get(frame.requested_s);
      assert.deepEqual(frame.probes.inside, want.inside, `covered pixel at ${frame.requested_s} s`);
      assert.deepEqual(
        frame.probes.outside,
        want.outside,
        `uncovered pixel at ${frame.requested_s} s`,
      );
      assert.deepEqual(
        frame.probes.shifted,
        want.shifted,
        `offset pixel at ${frame.requested_s} s`,
      );
    }
    assert.equal(value.postSeek.back, value.first, "a seek changed the returned frame");
    assert.equal(
      value.postSeek.seeked,
      value.frames.find((frame) => frame.requested_s === 1.5).checksum,
      "the seeked frame differs from the same time before the seek",
    );
    for (const frame of value.idle) {
      assert.deepEqual(frame.probes.outside, RED, `the idle clip at ${frame.requested_s} s`);
      assert.deepEqual(frame.probes.inside, RED, `the idle clip at ${frame.requested_s} s`);
    }

    assert.deepEqual(value.sequence.times_s, [0, 1, 1.5], "sequence sampled times");
    const sequenceImages = value.sequence.entries.map((entry) =>
      decodePng(Buffer.from(entry.png, "base64")),
    );
    const sequenceProbes = sequenceImages.map((image) => ({
      inside: samplePng(image, 64, 100),
      outside: samplePng(image, 28, 28),
      shifted: samplePng(image, 25, 109),
    }));
    for (const [index, want] of [expected.get(0), expected.get(1), expected.get(1.5)].entries()) {
      assert.deepEqual(sequenceProbes[index], want, `encoded PNG sequence frame ${index}`);
    }

    assert.equal(value.sheet.layout.columns, 3, "sheet columns");
    assert.equal(value.sheet.layout.rows, 1, "sheet rows");
    const sheetImage = decodePng(Buffer.from(value.sheet.png, "base64"));
    const layout = value.sheet.layout;
    const cellOrigin = (column) => [
      layout.padding + column * (layout.cellWidth + layout.padding),
      layout.padding,
    ];
    const sheetProbes = [0, 1, 2].map((column) => {
      const [left, top] = cellOrigin(column);
      return {
        inside: samplePng(sheetImage, left + 64, top + 100),
        outside: samplePng(sheetImage, left + 28, top + 28),
        shifted: samplePng(sheetImage, left + 25, top + 109),
      };
    });
    // A transparent sheet keeps the uncovered probes keyed, so the shared
    // clear colour is composited to fully transparent there.
    const transparent = (pixel) => (pixel === CLEAR ? [0, 0, 0, 0] : pixel);
    for (const [index, want] of [expected.get(0), expected.get(1), expected.get(1.5)].entries()) {
      assert.deepEqual(
        sheetProbes[index],
        {
          inside: transparent(want.inside),
          outside: transparent(want.outside),
          shifted: transparent(want.shifted),
        },
        `sprite sheet cell ${index}`
      );
    }

    // Every reel frame samples strictly inside the clip, never its exclusive
    // end, for the exact, fractional and rounded duration/fps pairs below.
    for (const duration_s of [2, 1.5, 0.1, 0.3, 1 / 3, 0.7, 5.25]) {
      for (const fps of [24, 30, 60]) {
        const reel = plan.planReel(
          { clips: [{ id: "c", duration_s }], skins: [], default_skin: "s" },
          "c",
          fps,
          1,
        );
        const last = plan.frameAt(reel, reel.frameCount - 1);
        const lastSlot = reel.segments[0].frames - 1;
        assert.equal(last.time_s, lastSlot / fps, `${duration_s} s at ${fps} fps last slot`);
        assert.ok(
          last.time_s < duration_s,
          `${duration_s} s at ${fps} fps sampled the exclusive end ${last.time_s}`,
        );
        assert.ok(
          plan.frameAt(reel, reel.frameCount) === null,
          `${duration_s} s at ${fps} fps accepted an index past the reel`,
        );
      }
    }

    console.log(
      `ok: ${value.backend} animated mask activation ${value.frames
        .map((frame) => `${frame.time_s}s`)
        .join(" ")} sequence ${value.sequence.entries.length} sheet ${layout.width}x${layout.height}`,
    );
  }
} finally {
  await browser.close();
  server.close();
}

/** One encoded PNG pixel as RGBA. */
function samplePng(image, x, y) {
  const at = (y * image.width + x) * 4;
  return [...image.pixels.subarray(at, at + 4)];
}
