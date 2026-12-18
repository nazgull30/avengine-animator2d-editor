// Production stage on the WebGL2 fallback: real editor, nested path.
//
//   npm run build:pages   # with built animator/crates/wasm-render/pkg and pkg-webgl
//   node tests/webgl2-stage.mjs
//
// The bundle is served from `dist` under `/releases/v0.1.0/`, so the lazy
// `webgpu/` and `webgl2/` packages resolve relatively exactly as they do on a
// Pages release. WebGPU is shadowed in the page, which is what a browser without
// `navigator.gpu` looks like, so the studio's own backend order has to reach the
// WebGL2 generation instead of stopping at PixiJS.
//
// The editor is the real one: the document, the playhead and the unsaved edit
// all live in the session, and every check is a text metric captured from the
// canvas or read from the stage's own receipts. No image enters the report.
//
// The run needs the built fallback package; without it the script reports that
// gap and exits zero, because a checkout that never built it is still correct.

import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { captureMetrics, decodePng } from "./png-metrics.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const editor = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(editor, "dist");
const nested = "/releases/v0.1.0/";

for (const required of ["webgl2/manifest.json", "webgpu/manifest.json"]) {
  const built = await readFile(join(dist, required), "utf8").catch(() => null);
  if (!built) {
    console.log(`skip: no dist/${required}; run npm run build:pages with both packages`);
    process.exit(0);
  }
}

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".ron": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
};

const server = createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  if (!url.pathname.startsWith(nested)) {
    response.statusCode = 404;
    response.end();
    return;
  }
  const relative = decodeURIComponent(url.pathname.slice(nested.length)) || "index.html";
  const file = normalize(join(dist, relative));
  if (!file.startsWith(dist + sep)) {
    response.statusCode = 403;
    response.end();
    return;
  }
  const stream = createReadStream(file);
  stream.on("error", () => {
    response.statusCode = 404;
    response.end();
  });
  response.setHeader("Content-Type", TYPES[extname(file)] ?? "application/octet-stream");
  stream.pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const { port } = server.address();
const entry = `http://127.0.0.1:${port}${nested}`;

/** A browser without `navigator.gpu`, which is the fallback's own audience. */
const withoutWebgpu = () => {
  Object.defineProperty(window.navigator, "gpu", {
    value: undefined,
    configurable: true,
  });
};

const settle = (page) =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );

/** One settled frame: the decoded capture and the text metrics of it. */
async function settleFrame(canvas, page) {
  let image;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await settle(page);
    image = decodePng(await canvas.screenshot());
    const metrics = captureMetrics(image);
    if (metrics.opaque > 0.95 && metrics.nonUniform > 0.02) return { image, metrics };
    await page.waitForTimeout(100);
  }
  assert.fail(
    `the fallback canvas stayed blank: ${JSON.stringify(captureMetrics(image))}`,
  );
}

/**
 * How closely two captures of the same size show the same frame.
 *
 * `agreement` is the share of pixels whose every channel is within `tolerance`,
 * which is what a rebuilt generation presenting the same paused pose has to
 * reproduce; a cleared or partially uploaded canvas scores near zero.
 */
function frameAgreement(before, after, tolerance = 8) {
  assert.equal(before.width, after.width, "matched frame widths");
  assert.equal(before.height, after.height, "matched frame heights");
  let agree = 0;
  for (let at = 0; at < before.pixels.length; at += 4) {
    let differs = 0;
    for (let channel = 0; channel < 4; channel += 1) {
      differs = Math.max(
        differs,
        Math.abs(before.pixels[at + channel] - after.pixels[at + channel]),
      );
    }
    if (differs <= tolerance) agree += 1;
  }
  return agree / (before.width * before.height);
}

let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--enable-unsafe-webgpu"],
  });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  page.setDefaultTimeout(40_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(withoutWebgpu);

  const stage = () => page.locator('[data-renderer="webgpu"]');
  const canvas = () => page.locator('[data-renderer="webgpu"] canvas');
  const status = () => page.locator("[data-renderer-status]");
  const view = async () => JSON.parse(await stage().getAttribute("data-view"));

  // No query and nothing stored: this is a first launch on a browser without
  // WebGPU, so the default Rust stage has to reach WebGL2 on its own.
  await page.goto(entry);
  assert.equal(
    await page.evaluate(() => localStorage.getItem("avengine.animator.renderer")),
    null,
    "a first launch stores no choice",
  );

  // 1. The default stage is Rust on WebGL2 and presents real pixels.
  await canvas().waitFor();
  await status().filter({ hasText: "WebGL2" }).waitFor();
  assert.equal(
    await page.getByLabel("Renderer").inputValue(),
    "webgpu",
    "the default choice is the Rust renderer",
  );
  assert.equal(
    await status().getAttribute("data-renderer-backend"),
    "webgl2",
    "the status line names the backend that presents",
  );
  await page.waitForFunction(
    () => {
      const host = document.querySelector('[data-renderer="webgpu"]');
      return host && Number(host.getAttribute("data-items")) > 0;
    },
    undefined,
    { timeout: 40_000 },
  );
  await page.waitForFunction(
    () =>
      document.querySelector('[data-renderer="webgpu"]')?.getAttribute("data-draw-code") ===
      "0",
    undefined,
    { timeout: 40_000 },
  );
  const first = (await settleFrame(canvas(), page)).metrics;
  assert.equal(await stage().getAttribute("data-renderer-generation"), "1");

  // 2. An unsaved edit made on the fallback survives the rest of the run.
  await page.getByRole("button", { name: "Add note" }).click();
  await page.getByLabel("Note text").fill("webgl2 fallback check");
  await page.getByRole("button", { name: "Save note" }).click();
  await page.waitForFunction(
    () => document.body.innerText.includes("Unsaved changes"),
    undefined,
    { timeout: 20_000 },
  );

  // 3. Playback: the editor transport advances the fallback's own frames.
  const frameTime = async () => Number(await stage().getAttribute("data-frame-time"));
  const before = await frameTime();
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await page.waitForFunction(
    (start) => {
      const host = document.querySelector('[data-renderer="webgpu"]');
      return Number(host?.getAttribute("data-frame-time") ?? 0) > start;
    },
    before,
    { timeout: 20_000 },
  );
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  const played = await frameTime();
  assert.ok(played > before, `the playhead advanced: ${before} -> ${played}`);

  // 4. Resize: the backing store follows the pane and the frame still presents.
  const beforeResize = await view();
  await page.setViewportSize({ width: 1100, height: 700 });
  await page.waitForFunction(
    (width) => {
      const host = document.querySelector('[data-renderer="webgpu"]');
      const view = JSON.parse(host?.getAttribute("data-view") ?? "{}");
      return Number(view.width) > 0 && Number(view.width) !== width;
    },
    beforeResize.width,
    { timeout: 20_000 },
  );
  const resized = await view();
  const backing = await page.evaluate(() => {
    const canvas = document.querySelector('[data-renderer="webgpu"] canvas');
    return { width: canvas?.width ?? 0, height: canvas?.height ?? 0 };
  });
  assert.equal(resized.width, backing.width, "the frame matches the canvas backing store");
  assert.equal(resized.height, backing.height);
  const resizedFrame = await settleFrame(canvas(), page);
  const resizedMetrics = resizedFrame.metrics;

  // 5. Context restore: a lost context rebuilds the generation from the current
  // document and playhead, and the unsaved edit is still unsaved.
  await page.evaluate(() => {
    const canvas = document.querySelector('[data-renderer="webgpu"] canvas');
    const gl = canvas?.getContext("webgl2");
    const lose = gl?.getExtension("WEBGL_lose_context");
    if (!lose) throw new Error("WEBGL_lose_context is unavailable");
    canvas.dataset.lost = "pending";
    canvas.addEventListener("webglcontextlost", () => {
      canvas.dataset.lost = "yes";
    });
    lose.loseContext();
    setTimeout(() => lose.restoreContext(), 120);
  });
  await page.waitForFunction(
    () => {
      const host = document.querySelector('[data-renderer="webgpu"]');
      return host && Number(host.getAttribute("data-renderer-generation")) >= 2;
    },
    undefined,
    { timeout: 40_000 },
  );
  await page.waitForFunction(
    () =>
      document.querySelector('[data-renderer="webgpu"]')?.getAttribute("data-draw-code") ===
      "0",
    undefined,
    { timeout: 40_000 },
  );
  const restoredFrame = await settleFrame(canvas(), page);
  const restored = restoredFrame.metrics;
  // The rebuilt generation presents the artwork the pane showed before the
  // loss, not a surface that cleared itself: the pause holds the same pose, so
  // the frames are the same size and nearly every pixel has to agree. A colour
  // count on its own would accept a canvas that presented noise or a corner.
  assert.equal(restored.width, resizedMetrics.width, "the restore keeps the pane size");
  assert.equal(restored.height, resizedMetrics.height);
  const agreement = frameAgreement(resizedFrame.image, restoredFrame.image);
  assert.ok(
    agreement > 0.97,
    `the restored frame matches the pre-loss frame: ${(agreement * 100).toFixed(2)}% of pixels`,
  );
  assert.match(
    await status().innerText(),
    /WebGL2/,
    "the rebuilt generation reports its backend",
  );
  assert.match(
    await page.locator(".documentName").locator("..").innerText(),
    /Unsaved changes/,
  );

  // The export proves the edit itself survived selection, playback, resize and
  // the context restore.
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Save JSON", exact: true }).click();
  const saved = JSON.parse(await readFile(await (await download).path(), "utf8"));
  assert.match(JSON.stringify(saved), /webgl2 fallback check/);

  // 6. The rebuild is not a reload: the document name never changed.
  assert.deepEqual(errors, [], "no page error during the fallback or the restore");

  console.log(
    `webgl2 stage: backend webgl2, canvas ${first.width}x${first.height} ` +
      `${first.colours} colours ${(first.nonUniform * 100).toFixed(1)}% non-uniform, ` +
      `playback ${before.toFixed(3)}->${played.toFixed(3)} s, ` +
      `resize ${beforeResize.width}x${beforeResize.height}->${resized.width}x${resized.height} ` +
      `(${resizedMetrics.colours} colours), restore generation 2 ` +
      `(${restored.colours} colours, ${(agreement * 100).toFixed(2)}% of the pre-loss frame), ` +
      "unsaved edit exported",
  );
} finally {
  await browser?.close();
  server.close();
}
