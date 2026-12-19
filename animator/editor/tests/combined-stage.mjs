// The combined project in the browser: animated range mask, constrained shear,
// keyed path deformation and the two-color slot tint, rendered and exported.
//
//   node tests/combined-stage.mjs
//   AVENGINE_CAPTURE_BACKEND=webgl2 node tests/combined-stage.mjs
//
// The project is authored through the standalone MCP server (`mcp` in this
// repository) and exported as RON, so the browser renders exactly the document
// an agent edits: the same masks, shear keys, path tracks and tint ends. The
// offscreen Rust renderer then plays the clip at seven times and reports text
// metrics only:
//
// - the mask triangle covers the body slot while the mask is active, the same
//   probe shows the slot's tint while the mask is inactive, and the keyed
//   one-unit offset pushes the reactivated triangle off a corner probe;
// - the tint itself moves from the blue start to the red end across the clip;
// - the slot on the constrained joint moves with the path placement and bends
//   with the deformation key, and its silhouette differs when the authored
//   chain shear is removed from the same project;
// - a seek away and back returns the identical frame, and the PNG sequence and
//   sprite sheet re-encode the same probes.
//
// Every value below is judged as text. The script prints one `skipped:` line and
// exits 0 when the renderer package, Playwright or Chromium is unavailable, and
// exits 1 only for a failed assertion on a run that really presented pixels.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { composeTargets } from "../../mcp/server.mjs";
import { createStandalone } from "../../mcp/standalone.mjs";
import {
  combinedBatch,
  createMask,
  document as combinedDocument,
} from "../../mcp/tests/combined-project.mjs";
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
      `CARGO_PROFILE_DEV_DEBUG=0 animator/crates/wasm-render/build.sh "$PWD/animator/crates/wasm-render/pkg"`;

const ENTRY = "avengine_animator_wasm_render.js";
const WASM = "avengine_animator_wasm_render_bg.wasm";

try {
  await stat(join(pkg, ENTRY));
} catch {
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

/// Author the combined project over MCP and return its RON export. The three
/// variants share the mask and every keyed channel except the one each check
/// isolates.
async function authorRon(commands) {
  const tools = composeTargets(await createStandalone());
  try {
    const body = (call) => {
      assert.equal(call.isError, false, call.content[0].text);
      return JSON.parse(call.content[0].text);
    };
    const opened = body(
      await tools.call("animator_open", { content: JSON.stringify(combinedDocument()) }),
    );
    assert.equal(opened.ok, true);
    const created = body(
      await tools.call("animator_patch", { base_revision: 0, operations: [createMask] }),
    );
    assert.equal(created.revision, 1);
    const applied = body(
      await tools.call("animator_apply", {
        base_revision: 1,
        command: { type: "batch", commands },
      }),
    );
    assert.equal(applied.revision, 2);
    const exported = body(await tools.call("animator_export", { format: "ron" }));
    assert.equal(exported.ok, true);
    const json = body(await tools.call("animator_export", { format: "json" }));
    assert.equal(json.ok, true);
    return {
      ron: exported.document,
      json: json.document,
      bytes: Buffer.byteLength(exported.document, "utf8"),
    };
  } finally {
    await tools.close();
  }
}

const full = await authorRon(combinedBatch());
const noShear = await authorRon(combinedBatch().filter((command) => command.node !== "mid"));
const noDeform = await authorRon(
  combinedBatch().filter((command) => command.type !== "set_path_deform_key"),
);

const scratch = await mkdtemp(join(tmpdir(), "combined-stage-"));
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
  <head><meta charset="utf-8" /><title>Combined features</title></head>
  <body>
    <script type="module">
      import { openCapture } from "/src/capture/frame.mjs";
      import { capturePngSequence } from "/src/capture/png.mjs";
      import { captureSpriteSheet } from "/src/capture/sheet.mjs";

      const WIDTH = 128;
      const HEIGHT = 128;
      // Document space -> presentation pixels at scale 12 around (64, 64), so
      // the body's 8x8 rect covers pixels 16..112 and the mask triangle
      // (-4,-4) (4,-4) (0,4) sits inside it.
      const CAMERA = { scale: 12, origin_px: [64, 64] };
      const CLEAR = [10, 13, 18, 255];
      const PROBES = {
        // Inside the triangle at every time: the body slot always draws here.
        inside: [64, 100],
        // Inside the rect but outside the triangle: only an inactive mask draws.
        outside: [28, 28],
        // Inside the triangle before the keyed +1 X offset, outside afterwards.
        shifted: [25, 109],
      };
      const TIMES = [0, 0.9, 1, 1.4, 1.5, 1.9];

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

      // The slot on the constrained joint keeps its default white tint, so its
      // silhouette is separable from the body's authored blue-to-red tint.
      function whiteBox(rgba) {
        let count = 0;
        let minX = WIDTH;
        let maxX = -1;
        let minY = HEIGHT;
        let maxY = -1;
        for (let y = 0; y < HEIGHT; y += 1) {
          for (let x = 0; x < WIDTH; x += 1) {
            const at = (y * WIDTH + x) * 4;
            if (rgba[at] > 200 && rgba[at + 1] > 200 && rgba[at + 2] > 200) {
              count += 1;
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
        }
        return { count, minX, maxX, minY, maxY };
      }

      function checksum(bytes) {
        let hash = 0x811c9dc5;
        for (let at = 0; at < bytes.length; at += 1) {
          hash ^= bytes[at];
          hash = Math.imul(hash, 0x01000193) >>> 0;
        }
        return hash >>> 0;
      }

      async function sourceOf(name) {
        const ron = await (await fetch("/" + name + ".ron")).text();
        return { ron, assets: { ids: () => [], file: () => undefined } };
      }

      async function main() {
        const names = ["full", "noShear", "noDeform"];
        const rons = {};
        for (const name of names) rons[name] = await sourceOf(name);
        const session = await openCapture(rons.full, { width: WIDTH, height: HEIGHT });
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
            probes: probes(frame.rgba),
            box: whiteBox(frame.rgba),
            checksum: checksum(frame.rgba),
          };
        };
        const adapter = session.adapter;
        const backend = session.backend;
        const first = await frameAt("wave", 0);
        const frames = [];
        for (const time_s of TIMES) frames.push(await frameAt("wave", time_s));
        const seeked = await frameAt("wave", 1.5);
        const back = await frameAt("wave", 0);

        await session.reload(rons.noShear);
        const sheared = await frameAt("wave", 1.5);
        await session.reload(rons.noDeform);
        const deformed = await frameAt("wave", 1);
        await session.reload(rons.full);

        const sequence = await capturePngSequence(rons.full, {
          width: WIDTH,
          height: HEIGHT,
          skin: "default",
          clip: "wave",
          camera: CAMERA,
          times_s: [0, 1, 1.5],
        });
        const sheet = await captureSpriteSheet(rons.full, {
          width: WIDTH,
          height: HEIGHT,
          skin: "default",
          clip: "wave",
          camera: CAMERA,
          background: "transparent",
          columns: 3,
          times_s: [0, 1, 1.5],
        });
        session.close();
        return {
          adapter,
          backend,
          clear: CLEAR,
          first: first.checksum,
          frames,
          seeked: seeked.checksum,
          back: back.checksum,
          sheared,
          deformed,
          sequence: {
            entries: sequence.entries,
            bytes: sequence.entries.map((entry) =>
              Math.floor((entry.png.length * 3) / 4),
            ),
          },
          sheet: {
            png: sheet.png,
            layout: sheet.layout,
            times_s: sheet.times_s,
          },
          ronBytes: { full: rons.full.ron.length },
        };
      }

      try {
        window.__combinedResult = { status: "ok", value: await main() };
      } catch (error) {
        window.__combinedResult = {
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
for (const [name, fixture] of [
  ["full", full],
  ["noShear", noShear],
  ["noDeform", noDeform],
]) {
  await writeFile(join(scratch, `${name}.ron`), fixture.ron);
}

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
  } else if (pathname.endsWith(".ron")) {
    path = join(scratch, pathname.slice(1));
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
  await page.waitForFunction(() => window.__combinedResult !== undefined, null, {
    timeout: 180_000,
  });
  const result = await page.evaluate(() => window.__combinedResult);
  if (result.status === "error") {
    console.log(`failed: the capture harness reported ${result.reason}`);
    process.exitCode = 1;
  } else {
    const value = result.value;
    assert.equal(value.backend, BACKEND, `the capture opened ${value.backend}`);
    assert.ok(value.ronBytes.full > 0, "the authored project exported as RON");

    // Stepped activation: active, inactive between 1 s and 1.5 s, reactivated
    // with the authored one-unit X offset.
    const activation = new Map([
      [0, true],
      [0.9, true],
      [1, false],
      [1.4, false],
      [1.5, true],
      [1.9, true],
    ]);
    const tinted = (pixel) => pixel.some((channel, index) => channel !== value.clear[index]);
    for (const frame of value.frames) {
      assert.equal(
        frame.time_s,
        frame.requested_s,
        `the sampler reported ${frame.time_s} for a ${frame.requested_s} s request`,
      );
      assert.ok(tinted(frame.probes.inside), `the triangle is covered at ${frame.requested_s} s`);
      const active = activation.get(frame.requested_s);
      assert.equal(
        tinted(frame.probes.outside),
        !active,
        `the rect corner at ${frame.requested_s} s follows the mask activation`,
      );
      assert.equal(
        tinted(frame.probes.shifted),
        frame.requested_s !== 1.5 && frame.requested_s !== 1.9,
        `the keyed offset moves the triangle off the corner at ${frame.requested_s} s`,
      );
    }

    // The active tint moves from the blue start to the red end.
    const start = value.frames.find((frame) => frame.requested_s === 0).probes.inside;
    const end = value.frames.find((frame) => frame.requested_s === 1.9).probes.inside;
    assert.ok(start[2] > start[0], `the start tint is blue (${start.join(",")})`);
    assert.ok(end[0] > end[2], `the end tint is red (${end.join(",")})`);

    // A seek away and back returns the identical frame.
    assert.equal(value.back, value.first, "a seek changed the returned frame");
    assert.equal(
      value.seeked,
      value.frames.find((frame) => frame.requested_s === 1.5).checksum,
      "the seeked frame differs from the same time before the seek",
    );

    // The slot on the constrained joint follows the path, bends with the
    // deformation key and changes silhouette when the chain shear is removed.
    const fullLate = value.frames.find((frame) => frame.requested_s === 1.5);
    const fullOne = value.frames.find((frame) => frame.requested_s === 1);
    const fullEarly = value.frames.find((frame) => frame.requested_s === 0);
    for (const frame of [fullEarly, fullOne, fullLate]) {
      assert.ok(frame.box.count > 0, `the joint slot is visible at ${frame.requested_s} s`);
    }
    assert.notDeepEqual(fullLate.box, fullEarly.box, "the path placement moves the joint slot");
    assert.notDeepEqual(fullOne.box, fullEarly.box, "the deformation key bends the chain");
    assert.notDeepEqual(
      value.sheared.box,
      fullLate.box,
      "removing the authored chain shear changes the joint silhouette",
    );
    assert.notDeepEqual(
      value.deformed.box,
      fullOne.box,
      "removing the deformation key changes the bent chain silhouette",
    );

    // The PNG sequence and sprite sheet re-encode the same probes.
    assert.equal(value.sequence.entries.length, 3, "sequence frames");
    const sequenceImages = value.sequence.entries.map((entry) =>
      decodePng(Buffer.from(entry.png, "base64")),
    );
    const sequenceProbes = sequenceImages.map((image) => ({
      inside: samplePng(image, 64, 100),
      outside: samplePng(image, 28, 28),
      shifted: samplePng(image, 25, 109),
    }));
    // Exported pixels may keep the opaque clear colour or key the shared
    // background out, so an uncovered probe accepts either; covered probes must
    // carry exactly the tint the capture reported.
    const uncovered = (pixel) =>
      pixel.every((channel, index) => channel === value.clear[index]) ||
      pixel.every((channel) => channel === 0);
    const assertProbes = (actual, frame, label) => {
      assert.deepEqual(actual.inside, frame.probes.inside, `${label} inside`);
      for (const probe of ["outside", "shifted"]) {
        if (tinted(frame.probes[probe])) {
          assert.deepEqual(actual[probe], frame.probes[probe], `${label} ${probe}`);
        } else {
          assert.ok(uncovered(actual[probe]), `${label} ${probe}`);
        }
      }
    };
    for (const [index, time] of [0, 1, 1.5].entries()) {
      const frame = value.frames.find((entry) => entry.requested_s === time);
      assertProbes(sequenceProbes[index], frame, `encoded PNG sequence frame ${index}`);
      assert.ok(value.sequence.bytes[index] > 0, `sequence frame ${index} has bytes`);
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
    for (const [index, time] of [0, 1, 1.5].entries()) {
      const frame = value.frames.find((entry) => entry.requested_s === time);
      assertProbes(sheetProbes[index], frame, `sprite sheet cell ${index}`);
    }

    console.log(
      `ok: ${value.backend} combined project ${value.frames
        .map((frame) => `${frame.time_s}s`)
        .join(" ")} tint ${start.join(",")} -> ${end.join(",")} ` +
        `sequence ${value.sequence.entries.length} sheet ${layout.width}x${layout.height} ` +
        `ron ${value.ronBytes.full} bytes`,
    );
  }
} finally {
  await browser.close();
  server.close();
}

// Native playback of the same project. The isolated sidecar renders the JSON
// export through the production Rust draw list on its own GPU backend, so the
// combined document has to hold on the native path as well as in the browser.
// The sheet is reduced to per-cell text metrics here; no image is attached.
const nativeBin =
  process.env.AVENGINE_NATIVE_PREVIEW_BIN ??
  join(root, "runs/target/release/avengine-animator-native-preview");
if (!existsSync(nativeBin)) {
  console.log(
    `native: skipped because ${nativeBin} is missing; build it with ` +
      `CARGO_TARGET_DIR="$PWD/runs/target" cargo build --offline --release ` +
      `--manifest-path consumers/native-preview/Cargo.toml`,
  );
} else {
  const request = {
    project_root: root,
    document: full.json,
    clip: "wave",
    skin: "default",
    times_s: [0, 1, 1.5],
    cell_width: 64,
    cell_height: 64,
    columns: 3,
  };
  const runNative = () => {
    const run = spawnSync(nativeBin, [], {
      input: JSON.stringify(request),
      maxBuffer: 32 * 1024 * 1024,
      env: {
        ...process.env,
        AVENGINE_ANIMATOR_NATIVE_PREVIEW_BACKEND:
          process.env.AVENGINE_ANIMATOR_NATIVE_PREVIEW_BACKEND ?? "metal",
      },
    });
    assert.equal(
      run.status,
      0,
      `native preview exited ${run.status}: ${String(run.stderr ?? "").slice(0, 200)}`,
    );
    return run.stdout;
  };
  const png = runNative();
  assert.equal(png.readUInt32BE(0), 0x89504e47, "the native preview is a PNG");
  const image = decodePng(png);
  assert.equal(image.width, 3 * 64, "native sheet width");
  assert.equal(image.height, 64, "native sheet height");
  const cell = (column) => {
    let painted = 0;
    const sums = [0, 0, 0];
    for (let y = 0; y < 64; y += 1) {
      for (let x = column * 64; x < (column + 1) * 64; x += 1) {
        const at = (y * image.width + x) * 4;
        const pixel = [image.pixels[at], image.pixels[at + 1], image.pixels[at + 2]];
        if (image.pixels[at + 3] < 8) continue;
        if (pixel[0] + pixel[1] + pixel[2] < 24) continue;
        painted += 1;
        for (const channel of [0, 1, 2]) sums[channel] += pixel[channel];
      }
    }
    assert.ok(painted > 0, `native cell ${column} painted something`);
    return {
      painted,
      mean: sums.map((sum) => Math.round(sum / painted)),
    };
  };
  const cells = [cell(0), cell(1), cell(2)];
  // An active mask clips the triangle out of the 8x8 rect, so the inactive
  // frame paints strictly more of the same slot; the reactivated frame paints
  // less again.
  assert.ok(cells[0].painted < cells[1].painted, "the inactive mask paints the full rect");
  assert.ok(cells[2].painted < cells[1].painted, "the reactivated mask clips again");
  // The tint moves from blue to red across the clip.
  assert.ok(cells[0].mean[2] > cells[0].mean[0], `native start tint ${cells[0].mean.join(",")}`);
  assert.ok(cells[2].mean[0] > cells[2].mean[2], `native end tint ${cells[2].mean.join(",")}`);
  // Replay is deterministic.
  assert.ok(runNative().equals(png), "a repeated native preview differs");
  console.log(
    `ok: native combined project mask ${cells[0].painted}/${cells[1].painted}/${cells[2].painted} ` +
      `px tint ${cells[0].mean.join(",")} -> ${cells[2].mean.join(",")}`,
  );
}

/** One encoded PNG pixel as RGBA. */
function samplePng(image, x, y) {
  const at = (y * image.width + x) * 4;
  return [...image.pixels.subarray(at, at + 4)];
}
