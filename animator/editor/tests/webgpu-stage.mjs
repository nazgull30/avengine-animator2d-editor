// Production Rust renderer: real canvas pixels on first launch, preference
// migration from the removed PixiJS stage, an unsupported browser, an adapter
// failure, a lost device that is replaced, a device that cannot be, and a nested
// path.
//
//   npm run build:pages
//   node tests/webgpu-stage.mjs
//
// The page is served from `animator/editor/dist` under a nested HTTP path, so
// the lazy `webgpu/` package has to resolve relatively exactly as it does on a
// Pages release. Every check is a text metric captured from the page; the
// canvas is copied into a 2D canvas in the page, never attached here.
//
// Requires Playwright's Chromium with WebGPU. Without a built package the run
// reports that gap and exits zero: the studio then has no stage to present.

import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { captureMetrics, decodePng } from "./png-metrics.mjs";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");
const editor = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(editor, "dist");
const nested = "/releases/v0.1.0/";

const MANIFEST = join(dist, "webgpu", "manifest.json");
const built = await readFile(MANIFEST, "utf8").catch(() => null);
if (!built) {
  console.log(
    "skip: no dist/webgpu/manifest.json; run npm run build:pages with a built animator/crates/wasm-render/pkg",
  );
  process.exit(0);
}
const manifest = JSON.parse(built);
assert.equal(manifest.format, 1, "the package manifest is understood");
for (const file of manifest.files) {
  const info = await stat(join(dist, "webgpu", file.name));
  assert.equal(info.size, file.bytes, `${file.name} ships its manifest size`);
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

/** Static server mounting the bundle under `/releases/v0.1.0/`. */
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
const origin = `http://127.0.0.1:${port}`;
const entry = `${origin}${nested}`;

/**
 * Screenshot the isolated canvas and require a real drawing.
 *
 * The capture is retaken for a few frames because a headed compositor presents
 * one frame behind; the returned metrics are text only.
 */
async function waitForPixels(canvas, page) {
  let metrics;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(done)));
    metrics = captureMetrics(decodePng(await canvas.screenshot()));
    if (metrics.opaque > 0.95 && metrics.nonUniform > 0.02) return metrics;
    await page.waitForTimeout(100);
  }
  assert.fail(
    `the WebGPU canvas stayed blank: ${JSON.stringify(metrics)}`,
  );
}

let browser;
const requests = [];

/** Each failure mode runs with the GPU path broken on purpose. */
async function failurePage(init, expected, query = "") {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  if (init) await page.addInitScript(init);
  await page.goto(`${entry}?renderer=webgpu${query}`);
  await page.waitForFunction(
    () =>
      document.querySelector("[data-renderer-status]")?.dataset.rendererStatus ===
      "fallback",
    undefined,
    { timeout: 40_000 },
  );
  const status = await page.locator("[data-renderer-status]").innerText();
  assert.match(status, expected, `fallback copy: ${status}`);
  assert.equal(await page.locator('[data-renderer="webgpu"]').count(), 0);
  await page.getByRole("button", { name: "Try Rust" }).waitFor();
  assert.deepEqual(errors, [], "a fallback raises no page error");
  await context.close();
  return status;
}

/**
 * A page whose WebGPU attempt cannot work: the fallback has to take over.
 *
 * The status line must name WebGL2 and the presenting canvas must belong to the
 * stage, so a browser without a GPU adapter still gets a Rust frame.
 */
async function fallbackBackend(init) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  page.setDefaultTimeout(40_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(init);
  await page.goto(`${entry}?renderer=webgpu`);
  await page.locator('[data-renderer="webgpu"] canvas').waitFor();
  const line = page.locator("[data-renderer-status]");
  await line.filter({ hasText: "WebGL2" }).waitFor();
  assert.equal(
    await line.getAttribute("data-renderer-backend"),
    "webgl2",
    "the fallback backend presents",
  );
  assert.deepEqual(errors, [], "a fallback backend raises no page error");
  const status = await line.innerText();
  await context.close();
  return status;
}

try {
  // A real GPU compositor is required: a headless SwiftShader WebGPU canvas
  // presents nothing readable, which would make a blank canvas indistinguishable
  // from a broken renderer. Headed Chromium on the host GPU exposes the pixels.
  browser = await chromium.launch({
    headless: process.env.AVENGINE_WEBGPU_HEADLESS === "1" ? false : false,
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--enable-unsafe-webgpu"],
  });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => requests.push(request.url()));

  const gpuRequests = () => requests.filter((url) => url.includes("/webgpu/"));
  const status = () => page.locator("[data-renderer-status]");

  // 1. First launch with nothing stored: the Rust stage is the default, and the
  // package arrives lazily from beside the bundle.
  await page.goto(entry);
  const gpuCanvas = page.locator('[data-renderer="webgpu"] canvas');
  await gpuCanvas.waitFor();
  await status().filter({ hasText: "WebGPU" }).waitFor();
  assert.equal(
    await page.getByLabel("Renderer").inputValue(),
    "webgpu",
    "the default choice is the Rust renderer",
  );
  assert.equal(
    await page.locator('[data-renderer="webgpu"]').getAttribute("data-draw-code"),
    "0",
    "the surface presented",
  );
  assert.ok(gpuRequests().length >= 2, "the manifest and the module were fetched lazily");
  assert.equal(
    gpuRequests().filter((url) => url.endsWith("_bg.wasm")).length,
    1,
    "the wasm module is fetched once",
  );
  const first = await waitForPixels(gpuCanvas, page);
  const documentName = await page.locator(".documentName").innerText();

  // 2. An unsaved edit that must survive every switch.
  await page.getByRole("button", { name: "Add note" }).click();
  await page.getByLabel("Note text").fill("webgpu migration check");
  await page.getByRole("button", { name: "Save note" }).click();
  await page.waitForFunction(
    () => document.body.innerText.includes("Unsaved changes"),
    undefined,
    { timeout: 10_000 },
  );

  // 3. The renderer control names the only renderer the studio carries, and no
  // switch back to a removed stage is offered.
  assert.deepEqual(
    await page.getByLabel("Renderer").locator("option").allInnerTexts(),
    ["Rust (WebGPU, then WebGL2)"],
    "the renderer control carries no second renderer",
  );
  assert.equal(
    await page.getByRole("button", { name: "Use PixiJS" }).count(),
    0,
    "no control offers the removed PixiJS stage",
  );
  assert.equal(await page.locator('[data-renderer="webgpu"]').count(), 1);
  assert.equal(await page.locator(".documentName").innerText(), documentName);
  assert.match(await page.locator(".documentName").locator("..").innerText(), /Unsaved changes/);

  // The export proves the unsaved edit is still in the session.
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Save JSON", exact: true }).click();
  const saved = JSON.parse(await readFile(await (await download).path(), "utf8"));
  assert.match(JSON.stringify(saved), /webgpu migration check/);

  // 4. A preference written by a build that still offered PixiJS migrates: the
  // reload presents the Rust stage, rewrites the stored value and fetches the
  // package again.
  const beforeReload = gpuRequests().length;
  await page.evaluate(() =>
    globalThis.localStorage.setItem("avengine.animator.renderer", "pixi"),
  );
  await page.reload();
  await page.locator('[data-renderer="webgpu"] canvas').waitFor();
  await page.waitForFunction(
    () =>
      globalThis.localStorage.getItem("avengine.animator.renderer") === "webgpu",
    undefined,
    { timeout: 20_000 },
  );
  assert.ok(
    gpuRequests().length > beforeReload,
    "a migrated preference still loads the Rust package",
  );
  assert.equal(await page.getByLabel("Renderer").inputValue(), "webgpu");

  // 5. A legacy `?renderer=pixi` link resolves to the same Rust stage instead of
  // leaving the page without one.
  await page.goto(`${entry}?renderer=pixi`);
  await page.locator('[data-renderer="webgpu"] canvas').waitFor();
  assert.equal(await page.getByLabel("Renderer").inputValue(), "webgpu");
  const second = await waitForPixels(
    page.locator('[data-renderer="webgpu"] canvas'),
    page,
  );
  assert.deepEqual(errors, [], "no page errors during the migration");
  console.log(
    `webgpu canvas pixels: ${first.width}x${first.height} ${first.colours} colours, ${(first.nonUniform * 100).toFixed(1)}% non-uniform, ${(first.opaque * 100).toFixed(1)}% opaque; repeat ${second.colours} colours ${(second.nonUniform * 100).toFixed(1)}%`,
  );
  await context.close();

  // 6. The browser exposes neither Rust backend: WebGPU and WebGL2 are both
  // impossible, so the studio reports that no stage can start in one localized
  // sentence and offers the retry.
  const unsupported = await failurePage(
    () => {
      // Shadow the instance, never the native accessor: patching the prototype
      // breaks every other reader of `navigator.gpu` in the page.
      Object.defineProperty(window.navigator, "gpu", {
        value: undefined,
        configurable: true,
      });
      const getContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
        if (type === "webgl2") return null;
        return getContext.call(this, type, ...rest);
      };
    },
    /offers neither WebGPU nor WebGL2/,
  );

  // 7. No WebGPU, but WebGL2: the fallback package presents the stage.
  const noWebgpu = await fallbackBackend(
    () => {
      Object.defineProperty(window.navigator, "gpu", {
        value: undefined,
        configurable: true,
      });
    },
  );

  // 8. An adapter request that fails also hands the stage to WebGL2.
  const noAdapter = await fallbackBackend(
    () => {
      Object.defineProperty(window.navigator, "gpu", {
        value: {
          requestAdapter: async () => null,
          getPreferredCanvasFormat: () => "bgra8unorm",
          wgslLanguageFeatures: new Set(),
        },
        configurable: true,
      });
    },
  );

  // 9. A lost device is replaced: the stage asks for exactly one new device,
  // replays the current document and presents real pixels again, and the
  // stored preference is left alone.
  const recovered = await (async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(() => {
      // A stored preference is what a loss must not rewrite.
      localStorage.setItem("avengine.animator.renderer", "webgpu");
      const gpu = navigator.gpu;
      if (!gpu) return;
      window.__webgpuDevices = [];
      const requestAdapter = gpu.requestAdapter.bind(gpu);
      gpu.requestAdapter = async (...args) => {
        const adapter = await requestAdapter(...args);
        if (!adapter) return adapter;
        const requestDevice = adapter.requestDevice.bind(adapter);
        adapter.requestDevice = async (...deviceArgs) => {
          const device = await requestDevice(...deviceArgs);
          window.__webgpuDevices.push(device);
          return device;
        };
        return adapter;
      };
    });
    await page.goto(`${entry}?renderer=webgpu`);
    const stageCanvas = () => page.locator('[data-renderer="webgpu"] canvas');
    await stageCanvas().waitFor();
    const before = await waitForPixels(stageCanvas(), page);
    await page.getByRole("button", { name: "Add note" }).click();
    await page.getByLabel("Note text").fill("device loss check");
    await page.getByRole("button", { name: "Save note" }).click();
    await page.waitForFunction(
      () => document.body.innerText.includes("Unsaved changes"),
      undefined,
      { timeout: 10_000 },
    );
    assert.equal(await page.evaluate(() => window.__webgpuDevices.length), 1);
    const host = page.locator('[data-renderer="webgpu"]');
    const generationBefore = Number(
      await host.getAttribute("data-renderer-generation"),
    );
    await page.evaluate(() => window.__webgpuDevices[0].destroy());
    await page.waitForFunction(
      (previous) =>
        Number(
          document
            .querySelector('[data-renderer="webgpu"]')
            ?.getAttribute("data-renderer-generation"),
        ) > previous,
      generationBefore,
      { timeout: 40_000 },
    );
    const status = page.locator("[data-renderer-status]");
    assert.equal(
      await status.getAttribute("data-renderer-status"),
      "recovered",
      "a lost device is replaced instead of handing the stage back to PixiJS",
    );
    assert.equal(await status.getAttribute("data-renderer-backend"), "webgpu");
    assert.equal(
      await page.evaluate(() => window.__webgpuDevices.length),
      2,
      "one lost device asks for exactly one replacement",
    );
    const after = await waitForPixels(stageCanvas(), page);
    assert.equal(
      await page.locator('[data-renderer="webgpu"]').getAttribute("data-draw-code"),
      "0",
      "the replacement presented",
    );
    assert.equal(
      await page.evaluate(() =>
        globalThis.localStorage.getItem("avengine.animator.renderer"),
      ),
      "webgpu",
      "the renderer preference survives a lost device",
    );
    assert.equal(
      await page.locator('[aria-label="Renderer"]').inputValue(),
      "webgpu",
      "the select still names the chosen renderer",
    );
    assert.match(
      await page.locator(".documentName").locator("..").innerText(),
      /Unsaved changes/,
    );
    assert.deepEqual(errors, [], "a lost device raises no page error");
    const line = (await status.innerText()).replace(/\s+/g, " ");
    await context.close();
    return { before, after, line };
  })();

  // 10. A device that cannot be replaced: no replacement adapter is offered and
  // this browser has no WebGL2 generation to hand the stage to, so the studio
  // reports no stage, keeps the preference for the retry and stays quiet.
  const unrecoverable = await (async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(() => {
      localStorage.setItem("avengine.animator.renderer", "webgpu");
      const getContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
        // With no WebGL2 generation a lost device has nowhere else to go.
        if (type === "webgl2") return null;
        return getContext.call(this, type, ...rest);
      };
      const gpu = navigator.gpu;
      if (!gpu) return;
      window.__webgpuDevices = [];
      window.__denyAdapter = false;
      const requestAdapter = gpu.requestAdapter.bind(gpu);
      gpu.requestAdapter = async (...args) => {
        if (window.__denyAdapter) return null;
        const adapter = await requestAdapter(...args);
        if (!adapter) return adapter;
        const requestDevice = adapter.requestDevice.bind(adapter);
        adapter.requestDevice = async (...deviceArgs) => {
          const device = await requestDevice(...deviceArgs);
          window.__webgpuDevices.push(device);
          return device;
        };
        return adapter;
      };
    });
    await page.goto(`${entry}?renderer=webgpu`);
    await page.locator('[data-renderer="webgpu"] canvas').waitFor();
    await waitForPixels(page.locator('[data-renderer="webgpu"] canvas'), page);
    await page.evaluate(() => {
      window.__denyAdapter = true;
      window.__webgpuDevices[0].destroy();
    });
    const status = page.locator("[data-renderer-status]");
    await status
      .filter({ hasText: "device was lost" })
      .waitFor({ timeout: 40_000 });
    assert.equal(await status.getAttribute("data-renderer-status"), "fallback");
    assert.equal(await page.locator('[data-renderer="webgpu"]').count(), 0);
    assert.equal(
      await page.locator(".stage canvas").count(),
      0,
      "a failed stage leaves no canvas behind",
    );
    assert.equal(
      await page.locator('[aria-label="Renderer"]').inputValue(),
      "webgpu",
      "a fallback keeps the chosen renderer for the retry",
    );
    assert.equal(
      await page.evaluate(() =>
        globalThis.localStorage.getItem("avengine.animator.renderer"),
      ),
      "webgpu",
      "a fallback does not overwrite the stored preference",
    );
    await page.getByRole("button", { name: "Try Rust" }).waitFor();
    assert.deepEqual(errors, [], "an unrecoverable loss raises no page error");
    const line = (await status.innerText()).replace(/\s+/g, " ");
    await context.close();
    return line;
  })();

  console.log(
    `fallback copy: ${unsupported.length} characters; ` +
    `WebGL2 took over without WebGPU (${noWebgpu.length}) and after a failed adapter ` +
    `(${noAdapter.length}); lost device: "${recovered.line}", replaced on ` +
    `${recovered.after.colours} colours ` +
    `${(recovered.after.nonUniform * 100).toFixed(1)}% non-uniform ` +
    `(was ${recovered.before.colours}); unrecoverable: "${unrecoverable}"`
  );
} finally {
  await browser?.close();
  server.close();
}
