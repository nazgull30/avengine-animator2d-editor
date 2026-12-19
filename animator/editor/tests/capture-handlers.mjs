// Hosted clean capture handlers: fitted camera, immediate seek and edit
// freshness, checked through one offscreen session and text metrics only.
//
//   node tests/capture-handlers.mjs
//
// The page serves the editor's own transpiled capture modules and the built
// WebGPU package. It never exposes a canvas: the preview and screenshot handlers
// are exercised against one fake editor host whose revision and document text can
// change, so a fit, a seek and an edit are all measured from decoded pixels.
// Without a built package, Playwright or a usable adapter the run reports that
// gap and exits zero: clean capture is opt-in and never breaks the studio.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { decodePng } from "./png-metrics.mjs";
import { compileModules } from "./transpile-modules.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const editor = resolve(HERE, "..");
const root = resolve(editor, "../..");
const pkg = resolve(process.env.AVENGINE_WASM_RENDER_PKG ?? join(root, "animator/crates/wasm-render/pkg"));
const project = join(root, "examples/fabric");

const BUILD_HINT =
  `CARGO_TARGET_DIR="$PWD/runs/target" AVENGINE_BUILD_SLOTS="$PWD/runs/build-slots" ` +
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
  console.log(`skip: the WebGPU package is not built at ${pkg}`);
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

const scratch = await mkdtemp(join(tmpdir(), "capture-handlers-"));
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
  "src/video/sheet/plan.ts",
  "src/video/render/plan.ts",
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
  "src/renderer/overlays/balance.ts",
  "src/renderer/overlays/transform.ts",
  "src/overlays.ts",
  "src/motionPath.ts",
  "src/sampleForStage.ts",
  "src/model.ts",
  "src/renderer/gpuPackage.ts",
  "src/renderer/backends.ts",
  "src/renderer/textures.ts",
  "src/decodedImage.ts",
  "src/video/render/fit.ts",
  "src/video/capture/preview.ts",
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
  <head><meta charset="utf-8" /><title>Clean capture handlers harness</title></head>
  <body>
    <script type="module">
      import { createPreviewHandler } from "/src/capture/preview.mjs";
      import { createScreenshotHandler, bridgePreviewCapture } from "/src/capture/bridge.mjs";

      const WIDTH = 320;
      const HEIGHT = 160;
      const CLEAR = [10, 13, 18, 255];
      const PADDING = Math.max(8, Math.round(Math.min(WIDTH, HEIGHT) / 32));
      const EDITED = { from: "(time_s: 0.5, value: 0.1, interpolation: (mode: \\"linear\\"))", to: "(time_s: 0.5, value: 0.8, interpolation: (mode: \\"linear\\"))" };

      function artworkBox(rgba, width, height) {
        let minX = width;
        let minY = height;
        let maxX = -1;
        let maxY = -1;
        for (let y = 0; y < height; y += 1) {
          for (let x = 0; x < width; x += 1) {
            const at = (y * width + x) * 4;
            if (
              rgba[at] === CLEAR[0] && rgba[at + 1] === CLEAR[1] &&
              rgba[at + 2] === CLEAR[2] && rgba[at + 3] === CLEAR[3]
            ) continue;
            if (x < minX) minX = x;
            if (y < minY) minY = y;
            if (x > maxX) maxX = x;
            if (y > maxY) maxY = y;
          }
        }
        if (maxX < minX) return null;
        return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
      }

      function differing(a, b) {
        let count = 0;
        for (let at = 0; at < a.length; at += 1) if (a[at] !== b[at]) count += 1;
        return count;
      }

      async function main() {
        const started = performance.now();
        const original = await (await fetch("/project/animator.ron")).text();
        const fabric = await (await fetch("/project/parts/fabric.png")).blob();
        const assets = {
          ids: () => ["fabric"],
          file: (id) => (id === "fabric" ? fabric : undefined),
        };
        let ron = original;
        let revision = 1;
        const host = {
          source: () => ({ ron, assets }),
          revision: () => revision,
          current: () => ({ clip: "breeze", skin: "fabric" }),
        };
        const preview = createPreviewHandler(host);
        const at0 = await preview.preview({ width: WIDTH, height: HEIGHT, times_s: [0] });
        const afterFirst = preview.stats;
        const at05 = await preview.preview({ width: WIDTH, height: HEIGHT, times_s: [0.5] });
        const afterSeek = preview.stats;
        const back = await preview.preview({ width: WIDTH, height: HEIGHT, times_s: [0] });
        const afterBack = preview.stats;
        const beforeEdit = { png: at05.png, times_s: at05.times_s, camera: at05.camera };

        if (!ron.includes(EDITED.from)) throw Error("the edit fixture text is not in the project");
        ron = ron.replace(EDITED.from, EDITED.to);
        revision += 1;
        const editApplied = ron !== original;
        const edited = await preview.preview({ width: WIDTH, height: HEIGHT, times_s: [0.5] });
        const afterEdit = preview.stats;
        preview.close();

        const screenshot = createScreenshotHandler(host);
        const shot = await screenshot.screenshot({ width: WIDTH, height: HEIGHT, time_s: 0.5 });
        const afterShot = screenshot.stats;
        ron = original;
        revision += 1;
        const shotRestored = await screenshot.screenshot({ width: WIDTH, height: HEIGHT, time_s: 0.5 });
        const afterShotFresh = screenshot.stats;
        const shot0 = await screenshot.screenshot({ width: WIDTH, height: HEIGHT, time_s: 0 });
        const afterShotSeek = screenshot.stats;
        screenshot.close();

        let bones = null;
        try {
          bridgePreviewCapture(
            { times_s: [0], cell_width: WIDTH, cell_height: HEIGHT, columns: 1, bones: true },
            { scale: 1, origin_px: [WIDTH / 2, HEIGHT / 2] },
          );
        } catch (error) {
          bones = { code: error.code, message: error.message };
        }
        let overlays = null;
        try {
          bridgePreviewCapture(
            { times_s: [0], cell_width: WIDTH, cell_height: HEIGHT, columns: 1, bones: false, overlays: ["bones"] },
            { scale: 1, origin_px: [WIDTH / 2, HEIGHT / 2] },
          );
        } catch (error) {
          overlays = { code: error.code, message: error.message };
        }

        return {
          padding: PADDING,
          canvasElements: document.querySelectorAll("canvas").length,
          sourceUnchanged: original === ron.replace(EDITED.to, EDITED.from),
          editApplied,
          at0,
          afterFirst,
          at05,
          afterSeek,
          back,
          afterBack,
          beforeEdit,
          edited,
          afterEdit,
          shot: { result: shot, stats: afterShot },
          shotRestored: { result: shotRestored, stats: afterShotFresh },
          shot0: { result: shot0, stats: afterShotSeek },
          bones,
          overlays,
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
  } else if (pathname === "/webgpu/manifest.json") {
    path = join(scratch, "manifest.json");
  } else if (pathname.startsWith("/webgpu/")) {
    path = join(pkg, pathname.slice("/webgpu/".length));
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
  args: ["--enable-unsafe-webgpu", "--enable-features=Vulkan"],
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

function png(payload) {
  return decodePng(Buffer.from(payload, "base64"));
}

function differing(a, b) {
  let count = 0;
  for (let at = 0; at < a.length; at += 1) if (a[at] !== b[at]) count += 1;
  return count;
}

function margins(image) {
  const box = (() => {
    let minX = image.width;
    let minY = image.height;
    let maxX = -1;
    let maxY = -1;
    const rgba = image.pixels;
    for (let y = 0; y < image.height; y += 1) {
      for (let x = 0; x < image.width; x += 1) {
        const at = (y * image.width + x) * 4;
        if (rgba[at] === 10 && rgba[at + 1] === 13 && rgba[at + 2] === 18 && rgba[at + 3] === 255) continue;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
    if (maxX < minX) return null;
    return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
  })();
  if (!box) return null;
  return {
    box,
    left: box.x,
    top: box.y,
    right: image.width - 1 - (box.x + box.width - 1),
    bottom: image.height - 1 - (box.y + box.height - 1),
  };
}

try {
  const page = await browser.newPage();
  page.on("console", (message) => {
    if (message.type() === "error") console.log(`page console: ${message.text()}`);
  });
  await page.goto(`${origin}/harness.html`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.__captureResult !== undefined, null, {
    timeout: 240_000,
  });
  const result = await page.evaluate(() => window.__captureResult);
  if (result.status === "error") {
    console.log(`failed: the handler harness reported ${result.reason}`);
    process.exitCode = 1;
  } else {
    const first = png(result.at0.png);
    const seeked = png(result.at05.png);
    const repeated = png(result.back.png);
    const edited = png(result.edited.png);
    const shot = result.shot.result;
    const shotImage = png(shot.content[1].data);
    const shotRestoredImage = png(result.shotRestored.result.content[1].data);

    check(result.canvasElements === 0, `the capture path exposes no canvas, got ${result.canvasElements}`);
    check(result.sourceUnchanged === true, "the fake editor document text is only changed by the edit");
    check(result.editApplied === true, "the edit fixture changed the document text");

    // Camera fitting: the fitted sheet centres artwork and leaves the preview
    // padding on its tight axis.
    const pad = result.padding;
    const fitted = margins(first);
    check(fitted !== null, "the fitted preview drew artwork");
    check(first.width === 320 && first.height === 160, `preview is ${first.width}x${first.height}`);
    check(result.at0.camera.scale > 0 && Number.isFinite(result.at0.camera.scale), "the handler fitted a finite camera scale");
    if (fitted) {
      const horizontal = Math.min(fitted.left, fitted.right);
      const vertical = Math.min(fitted.top, fitted.bottom);
      check(
        Math.abs(horizontal - pad) <= 2 || Math.abs(vertical - pad) <= 2,
        `fit leaves ${pad}px padding on one axis (left ${fitted.left}, right ${fitted.right}, top ${fitted.top}, bottom ${fitted.bottom})`,
      );
      const centerX = fitted.box.x + fitted.box.width / 2;
      const centerY = fitted.box.y + fitted.box.height / 2;
      check(Math.abs(centerX - 160) <= 2 && Math.abs(centerY - 80) <= 2, `fit centres artwork at ${centerX},${centerY}`);
    }

    // Immediate seek: one device, no reload, exact receipt time, new pixels.
    check(result.afterFirst.opens === 1, `one session after the first preview, got ${result.afterFirst.opens}`);
    check(result.afterSeek.opens === 1, `a seek reused the session, opens ${result.afterSeek.opens}`);
    check(result.afterSeek.reloads === 0, `a seek did not reload, reloads ${result.afterSeek.reloads}`);
    check(
      Math.abs(result.at05.times_s[0] - 0.5) < 1e-9,
      `the seek receipt is 0.5, got ${result.at05.times_s[0]}`,
    );
    check(result.back.times_s[0] === 0, "a seek back reports time 0");
    check(differing(first.pixels, seeked.pixels) > 0, "a different playhead renders different pixels immediately");
    check(
      result.at0.png === result.back.png,
      "seeking back through the same session reproduces the frame exactly",
    );
    check(result.afterBack.opens === 1 && result.afterBack.reloads === 0, "seeking back reused the session");

    // Edit freshness: the next request reloads the changed text on that same
    // device and captures the new pose.
    check(result.afterEdit.opens === 1, `an edit reused the session, opens ${result.afterEdit.opens}`);
    check(result.afterEdit.reloads === 1, `an edit reloaded the document once, reloads ${result.afterEdit.reloads}`);
    check(
      Math.abs(result.edited.times_s[0] - 0.5) < 1e-9,
      `the edited capture reports 0.5, got ${result.edited.times_s[0]}`,
    );
    check(differing(seeked.pixels, edited.pixels) > 0, "an edit changes the next captured frame");

    // Screenshot handler: same envelope, same pixels as the preview at that
    // time, one device across calls.
    const envelope = JSON.parse(shot.content[0].text);
    check(shot.isError === false, "the screenshot result is a success envelope");
    check(envelope.ok === true && envelope.mode === "stage", `screenshot envelope ${shot.content[0].text}`);
    check(envelope.width === 320 && envelope.height === 160, `screenshot envelope is ${envelope.width}x${envelope.height}`);
    check(envelope.revision === 2, `screenshot revision is 2, got ${envelope.revision}`);
    check(shotImage.width === 320 && shotImage.height === 160, `screenshot PNG is ${shotImage.width}x${shotImage.height}`);
    check(
      differing(shotImage.pixels, edited.pixels) === 0,
      "the screenshot handler captures the same pixels as the preview at that time",
    );
    check(
      result.shot.stats.opens === 1 && result.shot.stats.reloads === 0,
      `the screenshot handler opened once for the edited document, ${JSON.stringify(result.shot.stats)}`,
    );
    const restored = JSON.parse(result.shotRestored.result.content[0].text);
    check(restored.revision === 3, `the restored screenshot revision is 3, got ${restored.revision}`);
    check(
      result.shotRestored.stats.opens === 1 && result.shotRestored.stats.reloads === 1,
      `the screenshot handler reloaded the restored document, ${JSON.stringify(result.shotRestored.stats)}`,
    );
    check(
      differing(shotRestoredImage.pixels, edited.pixels) > 0,
      "the screenshot handler captures the restored document immediately",
    );
    check(
      differing(shotRestoredImage.pixels, seeked.pixels) === 0,
      "the restored screenshot matches the pre-edit preview pixels",
    );
    check(
      result.shot0.stats.opens === 1 && result.shot0.stats.reloads === 1,
      `a screenshot seek reused the device, ${JSON.stringify(result.shot0.stats)}`,
    );
    check(result.shot0.result.isError === false, "a second screenshot also succeeds");

    // Unsupported overlay requests keep the canvas path authoritative.
    check(result.bones?.code === "unsupported", `bones stay unsupported, got ${JSON.stringify(result.bones)}`);
    check(result.overlays?.code === "unsupported", `overlays stay unsupported, got ${JSON.stringify(result.overlays)}`);

    console.log("clean capture handlers receipt");
    console.log(
      `fit: camera scale ${result.at0.camera.scale.toFixed(4)} origin ` +
        `${result.at0.camera.origin_px.map((value) => value.toFixed(1)).join(",")}, ` +
        `margins l/t/r/b ${fitted ? [fitted.left, fitted.top, fitted.right, fitted.bottom].join("/") : "none"}, padding ${pad}`,
    );
    console.log(
      `seek: opens ${result.afterSeek.opens}, reloads ${result.afterSeek.reloads}, ` +
        `t=0 checksum stable ${result.at0.png === result.back.png}, t=0.5 differing bytes ` +
        `${differing(first.pixels, seeked.pixels)}`,
    );
    console.log(
      `edit: revision 2 reloads ${result.afterEdit.reloads} on opens ${result.afterEdit.opens}, ` +
        `edited frame differing bytes ${differing(seeked.pixels, edited.pixels)}`,
    );
    console.log(
      `screenshot: ${envelope.mode} ${envelope.width}x${envelope.height} revision ${envelope.revision}, ` +
        `png ${shot.content[1].data.length} base64 chars, opens ${result.shot.stats.opens}, ` +
        `restored reloads ${result.shotRestored.stats.reloads}`,
    );
    console.log(`canvas elements: ${result.canvasElements}, timings ms: ${result.timings_ms.total}`);

    if (failures.length > 0) {
      for (const failure of failures) console.log(`failed: ${failure}`);
      process.exitCode = 1;
    } else {
      console.log("ok: fitted camera, immediate seek, edit freshness and screenshot envelope passed");
    }
  }
} finally {
  await browser.close();
  server.close();
}

assert.ok(true);
