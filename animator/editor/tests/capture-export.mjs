// Capture-backed editor exports: the PNG ZIP and sprite sheet actions.
//
//   node tests/capture-export.mjs
//
// The page imports the editor's own transpiled capture and export modules, the
// shared reel/sheet plans and the real ZIP writer, and replaces only the
// offscreen renderer with a deterministic stub through the documented `module`
// seam. Nothing here needs the built WebGPU package, so the export actions are
// still checked end to end in Chromium: the downloaded archive is real ZIP
// bytes, every entry decodes at the preset size, entry names come from the
// shared PNG naming, the sheet keeps the shared cell size, padding and fill, a
// repeated export is byte identical, and a cancelled export releases its
// session without producing a file.
//
// Without Playwright the run reports that gap and exits zero.

import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { unzipSync } from "fflate";
import { decodePng } from "./png-metrics.mjs";
import { compileModules } from "./transpile-modules.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const editor = resolve(HERE, "..");

let chromium;
try {
  ({ chromium } = createRequire(import.meta.url)("playwright"));
} catch (error) {
  console.log(`skip: playwright is unavailable (${error.message.split("\n")[0]})`);
  process.exit(0);
}

const scratch = await mkdtemp(join(tmpdir(), "capture-export-"));
process.once("exit", () => rm(scratch, { recursive: true, force: true }));

const compiled = await compileModules(editor, scratch, [
  "src/capture/request.ts",
  "src/capture/alpha.ts",
  "src/capture/frame.ts",
  "src/decodedImage.ts",
  "src/capture/fit.ts",
  "src/capture/png.ts",
  "src/capture/sheet.ts",
  "src/capture/export.ts",
  "src/capture/editor.ts",
  "src/renderer/choice.ts",
  "src/renderer/gpuPackage.ts",
  "src/renderer/backends.ts",
  "src/renderer/textures.ts",
  "src/decodedImage.ts",
  "src/video/render/plan.ts",
  "src/video/sheet/plan.ts",
  "src/video/codec/png.ts",
  "src/video/codec/names.ts",
  "src/video/codec/errors.ts",
  "src/portable/zip.ts",
  "src/portable/errors.ts",
  "src/video/render/fit.ts",
]);

const fflate = join(editor, "node_modules/fflate/esm/browser.js");

const harness = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Capture export harness</title>
    <script type="importmap">
      { "imports": { "fflate": "/vendor/fflate.js" } }
    </script>
  </head>
  <body>
    <script type="module">
      import {
        captureSelected,
        captureUnavailable,
        exportCapturePngZip,
        exportCaptureSheet,
      } from "/src/capture/export.mjs";
      import { CaptureRequestError } from "/src/capture/request.mjs";
      import { GpuPackageError } from "/src/renderer/gpuPackage.mjs";
      import { pngFrameNames } from "/src/video/codec/png.mjs";

      const CLEAR = [10, 13, 18, 255];

      /**
       * Deterministic offscreen renderer: the clear colour plus one 8x6 block
       * at the requested origin whose green channel follows the playhead. A
       * fitted camera therefore sees the same artwork at every probe, while two
       * different playheads still differ.
       */
      function stubModule(state) {
        return {
          BrowserRenderer: {
            async create(width, height) {
              state.opens += 1;
              let w = width;
              let h = height;
              let plan = null;
              let last = { time_s: 0, scale: 1, origin_x: 0, origin_y: 0 };
              return {
                get adapter_name() {
                  return "stub-adapter";
                },
                get resident_textures() {
                  return 0;
                },
                device_is_lost: false,
                device_lost_message: "",
                load_ron(text) {
                  state.ronLoads += 1;
                  state.ronLength = text.length;
                },
                upload_texture(id) {
                  state.uploads.push(id);
                },
                set_plan(text) {
                  plan = JSON.parse(text);
                },
                clear_frames() {},
                encode_plan_frame(time_s, scale, origin_x, origin_y) {
                  last = { time_s, scale, origin_x, origin_y };
                  state.frames.push({
                    time_s,
                    clip: plan && plan.clip ? plan.clip : null,
                  });
                  return {
                    items: 1,
                    quads: 1,
                    meshes: 0,
                    mesh_vertices: 0,
                    mesh_indices: 0,
                    planned_draws: 1,
                    time_s,
                  };
                },
                draw() {
                  return 0;
                },
                async read_pixels() {
                  state.reads += 1;
                  const rgba = new Uint8Array(w * h * 4);
                  for (let at = 0; at < rgba.length; at += 4) {
                    rgba[at] = CLEAR[0];
                    rgba[at + 1] = CLEAR[1];
                    rgba[at + 2] = CLEAR[2];
                    rgba[at + 3] = CLEAR[3];
                  }
                  const x0 = Math.max(0, Math.min(w - 1, Math.round(last.origin_x) - 4));
                  const y0 = Math.max(0, Math.min(h - 1, Math.round(last.origin_y) - 3));
                  const green = 20 + Math.round((last.time_s % 1) * 200);
                  for (let y = y0; y < Math.min(h, y0 + 6); y += 1) {
                    for (let x = x0; x < Math.min(w, x0 + 8); x += 1) {
                      const at = (y * w + x) * 4;
                      rgba[at] = 200;
                      rgba[at + 1] = green;
                      rgba[at + 2] = 40;
                      rgba[at + 3] = 255;
                    }
                  }
                  return rgba;
                },
                resize(nextWidth, nextHeight) {
                  w = nextWidth;
                  h = nextHeight;
                },
                free() {
                  state.frees += 1;
                },
              };
            },
          },
        };
      }

      const reelDocument = {
        clips: [
          { id: "wave", duration_s: 0.1 },
          { id: "settle", duration_s: 0.1 },
        ],
        skins: [{ id: "fabric" }],
        default_skin: "fabric",
      };
      const session = {
        disposed: false,
        loaded: true,
        revision: 7,
        snapshot() {
          return { document: reelDocument, revision: 7 };
        },
        exportRon() {
          return { revision: 7, format: "ron", document: "clips: []" };
        },
      };
      const images = {
        ids: () => ["fabric"],
        file: (id) => undefined,
        blob: (id) => undefined,
      };

      function base64(bytes) {
        let binary = "";
        const step = 0x8000;
        for (let at = 0; at < bytes.length; at += step) {
          binary += String.fromCharCode(...bytes.subarray(at, at + step));
        }
        return btoa(binary);
      }

      async function bytesOf(blob) {
        return new Uint8Array(await blob.arrayBuffer());
      }

      async function main() {
        const started = performance.now();
        const state = { opens: 0, frees: 0, reads: 0, ronLoads: 0, ronLength: 0, uploads: [], frames: [] };
        const pngState = { ...state, frames: [] };
        const module = stubModule(pngState);

        const gating = {
          queryWebgpu: captureSelected("?renderer=webgpu", undefined),
          queryPixi: captureSelected("?renderer=pixi", { getItem: () => "webgpu", setItem() {} }),
          storedWebgpu: captureSelected("", { getItem: () => "webgpu", setItem() {} }),
          storedPixi: captureSelected("", { getItem: () => "pixi", setItem() {} }),
          unreadable: captureSelected("", {
            getItem() {
              throw Error("blocked");
            },
            setItem() {},
          }),
          blank: captureSelected(""),
          unavailablePackage: captureUnavailable(new GpuPackageError("package", "no package")),
          unavailableDevice: captureUnavailable(
            new CaptureRequestError("device_lost", "device lost"),
          ),
          userError: captureUnavailable(
            new CaptureRequestError("invalid_request", "bad request"),
          ),
          plainError: captureUnavailable(Error("other")),
        };

        const pngSettings = {
          clip: null,
          skin: "fabric",
          format: "png",
          preset: "compact",
          stem: "orbit-wave",
          repeats: 1,
          background: "transparent",
        };
        const explicitCamera = { scale: 0.5, origin_px: [180, 180] };
        const pngProgress = [];
        const zip = await exportCapturePngZip(
          session,
          images,
          pngSettings,
          new AbortController().signal,
          (fraction) => pngProgress.push(fraction),
          { module, camera: explicitCamera },
        );
        const zipBytes = await bytesOf(zip);
        const pngFrames = pngState.frames.map((frame) => ({ ...frame }));
        const pngOpens = pngState.opens;
        const pngFrees = pngState.frees;
        const zipAgain = await exportCapturePngZip(
          session,
          images,
          pngSettings,
          new AbortController().signal,
          () => {},
          { module: stubModule({ ...pngState, frames: [] }), camera: explicitCamera },
        );
        const zipAgainBytes = await bytesOf(zipAgain);
        const fittedState = { opens: 0, frees: 0, reads: 0, ronLoads: 0, ronLength: 0, uploads: [], frames: [] };
        const fittedZip = await exportCapturePngZip(
          session,
          images,
          pngSettings,
          new AbortController().signal,
          () => {},
          { module: stubModule(fittedState) },
        );
        const fittedBytes = await bytesOf(fittedZip);

        const sheetState = { opens: 0, frees: 0, reads: 0, ronLoads: 0, ronLength: 0, uploads: [], frames: [] };
        const sheetSettings = {
          clip: null,
          skin: "fabric",
          preset: "compact",
          repeats: 1,
          background: "#203040",
          cellWidth: 32,
          cellHeight: 32,
          padding: 4,
          columns: 2,
        };
        const sheet = await exportCaptureSheet(
          session,
          images,
          sheetSettings,
          new AbortController().signal,
          () => {},
          { module: stubModule(sheetState), camera: { scale: 0.5, origin_px: [16, 16] } },
        );
        const sheetBytes = await bytesOf(sheet);
        const sheetFrames = sheetState.frames.map((frame) => ({ ...frame }));
        const sheetFrees = sheetState.frees;

        const transparentState = { opens: 0, frees: 0, reads: 0, ronLoads: 0, ronLength: 0, uploads: [], frames: [] };
        const transparentSheet = await exportCaptureSheet(
          session,
          images,
          { ...sheetSettings, background: "transparent" },
          new AbortController().signal,
          () => {},
          {
            module: stubModule(transparentState),
            camera: { scale: 0.5, origin_px: [16, 16] },
          },
        );
        const transparentBytes = await bytesOf(transparentSheet);

        const cancelState = { opens: 0, frees: 0, reads: 0, ronLoads: 0, ronLength: 0, uploads: [], frames: [] };
        const controller = new AbortController();
        let cancelled = null;
        try {
          await exportCapturePngZip(
            session,
            images,
            pngSettings,
            controller.signal,
            (fraction) => {
              if (fraction > 0.15) controller.abort();
            },
            { module: stubModule(cancelState), camera: explicitCamera },
          );
        } catch (error) {
          cancelled = { name: error.name, code: error.code || null };
        }

        const sheetCancelState = { opens: 0, frees: 0, reads: 0, ronLoads: 0, ronLength: 0, uploads: [], frames: [] };
        const sheetController = new AbortController();
        let sheetCancelled = null;
        try {
          await exportCaptureSheet(
            session,
            images,
            sheetSettings,
            sheetController.signal,
            (fraction) => {
              if (fraction > 0.15) sheetController.abort();
            },
            {
              module: stubModule(sheetCancelState),
              camera: { scale: 0.5, origin_px: [16, 16] },
            },
          );
        } catch (error) {
          sheetCancelled = { name: error.name, code: error.code || null };
        }

        return {
          gating,
          canvasElements: document.querySelectorAll("canvas").length,
          expectedNames: pngFrameNames("orbit-wave", 6),
          png: {
            zip: base64(zipBytes),
            repeated: base64(zipAgainBytes),
            names: zip.png ? [...zip.png.names] : [],
            frames: zip.png ? zip.png.frames : 0,
            captured: pngFrames,
            fitted: {
              zip: base64(fittedBytes),
              opens: fittedState.opens,
              frees: fittedState.frees,
            },
            opens: pngOpens,
            frees: pngFrees,
            progress: pngProgress,
            type: zip.type,
          },
          sheet: {
            png: base64(sheetBytes),
            info: sheet.sheet,
            frames: sheetFrames,
            frees: sheetFrees,
            type: sheet.type,
          },
          transparentSheet: {
            png: base64(transparentBytes),
            info: transparentSheet.sheet,
            frees: transparentState.frees,
          },
          cancelled,
          cancelFrames: cancelState.frames.length,
          cancelFrees: cancelState.frees,
          sheetCancelled,
          sheetCancelFrames: sheetCancelState.frames.length,
          sheetCancelFrees: sheetCancelState.frees,
          timings_ms: { total: Math.round(performance.now() - started) },
        };
      }

      try {
        window.__captureExport = await main();
      } catch (error) {
        window.__captureExport = {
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
};

function serveText(response, path) {
  return new Promise((done) => {
    response.writeHead(200, {
      "content-type": MIME[extname(path)] ?? "application/octet-stream",
    });
    createReadStream(path).pipe(response).on("close", done);
  });
}

const server = createServer((request, response) => {
  const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
  let path = null;
  if (pathname === "/" || pathname === "/harness.html") {
    path = join(scratch, "harness.html");
  } else if (pathname.startsWith("/src/")) {
    const name = pathname.slice("/src/".length);
    path = compiled.get(`src/${name.replace(/\.mjs$/, ".ts")}`);
  } else if (pathname === "/vendor/fflate.js") {
    path = fflate;
  }
  if (!path) {
    if (pathname === "/favicon.ico") {
      response.writeHead(204);
      response.end();
      return;
    }
    response.writeHead(404, { "content-type": "text/plain" });
    response.end("not found");
    return;
  }
  serveText(response, path).catch(() => {
    response.writeHead(500);
    response.end();
  });
});

await new Promise((done) => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${server.address().port}`;

const launchOptions = { headless: true };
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
  page.on("console", (message) => {
    if (message.type() === "error") console.log(`page console: ${message.text()}`);
  });
  page.on("pageerror", (error) => console.log(`page error: ${error.message}`));
  await page.goto(`${origin}/harness.html`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.__captureExport !== undefined, null, {
    timeout: 120_000,
  });
  const result = await page.evaluate(() => window.__captureExport);
  if (result.status === "error") {
    console.log(`failed: the export harness reported ${result.reason}`);
    process.exitCode = 1;
  } else {
    assert.deepEqual(result.gating, {
      queryWebgpu: true,
      queryPixi: false,
      storedWebgpu: true,
      storedPixi: false,
      unreadable: false,
      blank: false,
      unavailablePackage: true,
      unavailableDevice: true,
      userError: false,
      plainError: false,
    });
    check(result.canvasElements === 0, `the capture path exposes no canvas, got ${result.canvasElements}`);

    const zip = unzipSync(Buffer.from(result.png.zip, "base64"));
    const names = Object.keys(zip).sort();
    check(
      names.join(",") === result.expectedNames.join(","),
      `archive entries ${names.join(",")} != ${result.expectedNames.join(",")}`,
    );
    check(names.length === 6, `two 0.1 s clips at 24 fps produce 6 entries, got ${names.length}`);
    check(result.png.names.join(",") === names.join(","), "the download reports its own entry names");
    check(result.png.frames === names.length, `the download reports ${result.png.frames} frames`);
    check(result.png.type === "application/zip", `archive type ${result.png.type}`);
    const clipsCaptured = [...new Set(result.png.captured.map((frame) => frame.clip))].sort();
    check(
      clipsCaptured.join(",") === "settle,wave",
      `every clip of the reel is captured, got ${clipsCaptured.join(",")}`,
    );
    check(result.png.opens === 1, `one session for the whole archive, got ${result.png.opens}`);
    check(result.png.frees === 1, `the archive session is released, got ${result.png.frees}`);
    check(
      result.png.progress.length >= names.length && result.png.progress.at(-1) === 1,
      `progress reaches 1 over ${names.length} frames, got ${result.png.progress.join(",")}`,
    );
    check(
      result.png.progress.every((value, index) => index === 0 || value >= result.png.progress[index - 1]),
      "progress never goes backwards",
    );
    const fittedZip = unzipSync(Buffer.from(result.png.fitted.zip, "base64"));
    const fittedNames = Object.keys(fittedZip).sort();
    check(
      fittedNames.join(",") === names.join(","),
      "a fitted export keeps the same entry names",
    );
    check(result.png.fitted.opens === 1, `a fitted export still opens one session, got ${result.png.fitted.opens}`);
    check(result.png.fitted.frees === 1, "a fitted export releases its session");
    const fittedImages = fittedNames.map((name) => decodePng(Buffer.from(fittedZip[name])));
    check(
      fittedImages.every((image) => image.width === 360 && image.height === 360),
      "every fitted entry is 360x360",
    );
    const fittedArtwork = fittedImages.map((image) => {
      let covered = 0;
      for (let at = 0; at < image.pixels.length; at += 4) {
        if (image.pixels[at] !== 10 || image.pixels[at + 1] !== 13 || image.pixels[at + 2] !== 18) {
          covered += 1;
        }
      }
      return covered;
    });
    check(
      fittedArtwork.every((covered) => covered >= 8),
      `the fitted camera keeps artwork visible: ${fittedArtwork.join(",")}`,
    );
    const images = names.map((name) => decodePng(Buffer.from(zip[name])));
    check(
      images.every((image) => image.width === 360 && image.height === 360),
      `every entry is 360x360, got ${images.map((image) => `${image.width}x${image.height}`).join(",")}`,
    );
    const artwork = images.map((image) => {
      let covered = 0;
      let opaque = 0;
      for (let at = 0; at < image.pixels.length; at += 4) {
        if (image.pixels[at] !== 10 || image.pixels[at + 1] !== 13 || image.pixels[at + 2] !== 18) {
          covered += 1;
        }
        if (image.pixels[at + 3] > 0) opaque += 1;
      }
      return { covered, opaque };
    });
    check(
      artwork.every((entry) => entry.covered >= 8),
      `every frame draws artwork: ${artwork.map((entry) => entry.covered).join(",")}`,
    );
    check(
      artwork.every((entry) => entry.opaque < 360 * 360),
      "a transparent archive keeps a keyed background",
    );
    check(
      Buffer.compare(
        Buffer.from(result.png.zip, "base64"),
        Buffer.from(result.png.repeated, "base64"),
      ) === 0,
      "a repeated export produces the identical archive",
    );

    const sheetImage = decodePng(Buffer.from(result.sheet.png, "base64"));
    const info = result.sheet.info;
    assert.deepEqual(
      { width: info.width, height: info.height, columns: info.columns, rows: info.rows },
      { width: 2 * 32 + 3 * 4, height: 3 * 32 + 4 * 4, columns: 2, rows: 3 },
    );
    check(
      sheetImage.width === info.width && sheetImage.height === info.height,
      `sheet is ${sheetImage.width}x${sheetImage.height}, planned ${info.width}x${info.height}`,
    );
    check(info.padding === 4 && info.cellWidth === 32 && info.cellHeight === 32, "sheet reports its grid");
    const pixel = (x, y) => {
      const at = (y * sheetImage.width + x) * 4;
      return [...sheetImage.pixels.subarray(at, at + 4)];
    };
    assert.deepEqual(pixel(0, 0), [0x20, 0x30, 0x40, 255], "the outer padding is the requested fill");
    assert.deepEqual(pixel(info.width - 1, info.height - 1), [0x20, 0x30, 0x40, 255], "the last gutter is filled");
    check(result.sheet.type === "image/png", `sheet type ${result.sheet.type}`);
    check(result.sheet.frees === 1, "the sheet session is released");
    const sheetClips = [...new Set(result.sheet.frames.map((frame) => frame.clip))].sort();
    check(sheetClips.join(",") === "settle,wave", `sheet captures every clip, got ${sheetClips.join(",")}`);
    let sheetArtwork = 0;
    for (let at = 0; at < sheetImage.pixels.length; at += 4) {
      if (sheetImage.pixels[at] !== 0x20 || sheetImage.pixels[at + 1] !== 0x30) sheetArtwork += 1;
    }
    check(sheetArtwork > 0, "the sheet draws captured artwork over the fill");

    const transparentImage = decodePng(Buffer.from(result.transparentSheet.png, "base64"));
    let keyed = 0;
    for (let at = 3; at < transparentImage.pixels.length; at += 4) {
      if (transparentImage.pixels[at] === 0) keyed += 1;
    }
    check(keyed > 0, `a transparent sheet keeps ${keyed} keyed padding pixels`);
    check(
      transparentImage.pixels[3] === 0,
      "the first transparent padding pixel has no alpha",
    );

    check(result.cancelled?.name === "AbortError", `cancelled archive reports ${result.cancelled?.name}`);
    check(result.cancelFrames < 6, `cancellation stops at a frame boundary, got ${result.cancelFrames}`);
    check(result.cancelFrees === 1, `a cancelled archive releases its session, got ${result.cancelFrees}`);
    check(result.sheetCancelled?.name === "AbortError", `cancelled sheet reports ${result.sheetCancelled?.name}`);
    check(result.sheetCancelFrames < 6, `sheet cancellation stops early, got ${result.sheetCancelFrames}`);
    check(result.sheetCancelFrees === 1, "a cancelled sheet releases its session");

    if (failures.length === 0) {
      console.log(
        `capture export: ${names.length} archive entries, ${images[0].width}x${images[0].height} each, ` +
          `sheet ${sheetImage.width}x${sheetImage.height} with ${info.padding}px padding, ` +
          `repeated archive identical, cancellation released both sessions, ` +
          `${result.timings_ms.total} ms`,
      );
    }
  }
} finally {
  await browser.close();
  server.close();
}

if (failures.length > 0) {
  for (const failure of failures) console.log(`failed: ${failure}`);
  process.exitCode = 1;
} else {
  console.log("capture export: all checks passed");
}
