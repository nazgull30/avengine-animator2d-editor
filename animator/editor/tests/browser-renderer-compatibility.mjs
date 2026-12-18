// Browser renderer compatibility matrix: the real production bundle on every
// backend this machine can offer, under one harness.
//
//   npm run build:pages
//   node tests/browser-renderer-compatibility.mjs [capture-dir]
//
// The run covers WebGPU, WebGPU present but refusing an adapter, WebGPU shadowed
// so the WebGL2 fallback presents, neither backend (PixiJS), a lost WebGPU
// device, a lost and restored WebGL2 context, repeated example (project)
// switching on both Rust backends, a burst of superseded opens, and a
// frame-timing and heap-growth sample on each backend.
//
// It records the actual browser build and the adapter strings it found, so the
// evidence says which engine and GPU the result belongs to. Each switching run
// counts the GPU devices the stage created and the JS heap it grew, and any
// uncaught page error fails the run: a known wasm-bindgen message is no longer
// tolerated. Every measurement is
// text captured from the page or computed from a canvas screenshot in Node; no
// image is attached to the report.
//
// The bundle is served from `dist` under `/releases/v0.1.0/`, so the lazy
// `webgpu/` and `webgl2/` packages resolve relatively exactly as they do on a
// Pages release. A checkout without the built packages reports that gap and
// exits zero: the PixiJS stage is still a correct studio.

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createReadStream } from "node:fs";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { captureMetrics, decodePng } from "./png-metrics.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const editor = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(editor, "dist");
const nested = "/releases/v0.1.0/";
const capture = process.argv[2] ? resolve(process.argv[2]) : undefined;

for (const required of ["webgpu/manifest.json", "webgl2/manifest.json"]) {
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
  ".webp": "image/webp",
  ".ron": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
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
const entry = `http://127.0.0.1:${server.address().port}${nested}`;

const evidence = { browser: {}, coverage: {}, limitations: [] };
const notes = [];
const note = (line) => {
  notes.push(line);
  console.log(line);
};

/** Browser build and the renderer strings this page can actually reach. */
async function probePage(page) {
  return page.evaluate(async () => {
    const result = {
      userAgent: navigator.userAgent,
      webgpu: "gpu" in navigator,
      adapter: null,
      webgl2: null,
    };
    const glCanvas = document.createElement("canvas");
    const gl = glCanvas.getContext("webgl2");
    if (gl) {
      const debug = gl.getExtension("WEBGL_debug_renderer_info");
      result.webgl2 = {
        renderer: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : null,
        vendor: debug ? gl.getParameter(debug.UNMASKED_VENDOR_WEBGL) : null,
        version: gl.getParameter(gl.VERSION),
        maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE),
      };
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
    if (navigator.gpu) {
      try {
        const adapter = await navigator.gpu.requestAdapter();
        if (adapter) {
          const info = adapter.info ?? {};
          result.adapter = {
            vendor: info.vendor ?? null,
            architecture: info.architecture ?? null,
            device: info.device ?? null,
            description: info.description ?? null,
            maxTextureDimension2D: adapter.limits?.maxTextureDimension2D ?? null,
            features: adapter.features ? [...adapter.features].length : 0,
          };
        }
      } catch (error) {
        result.adapter = { error: String(error) };
      }
    }
    return result;
  });
}

const settle = (page) =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );

/** Choosing between Canvas2D capture and a blank canvas by text metrics only. */
async function pixels(canvas, page) {
  let metrics;
  for (let attempt = 0; attempt < 25; attempt += 1) {
    await settle(page);
    metrics = captureMetrics(decodePng(await canvas.screenshot()));
    if (metrics.opaque > 0.9 && metrics.nonUniform > 0.02) return metrics;
    await page.waitForTimeout(100);
  }
  assert.fail(`canvas stayed blank: ${JSON.stringify(metrics)}`);
}

/** Whether the PixiJS canvas is the one on screen; the Rust stage hides it. */
async function pixiHidden(page) {
  return page.evaluate(() => {
    const stage = document.querySelector(".viewport > .stage:not(.webgpuStage)");
    if (!stage) return null;
    return getComputedStyle(stage).visibility === "hidden";
  });
}

const waitRenderer = (page, kind) =>
  page.waitForFunction(
    (expected) =>
      document.querySelector("[data-renderer-status]")?.dataset.rendererStatus === expected,
    kind,
    { timeout: 90_000 },
  );

const waitStage = (page) =>
  page.waitForFunction(
    () => {
      const host = document.querySelector('[data-renderer="webgpu"]');
      return (
        host &&
        host.getAttribute("data-draw-code") === "0" &&
        Number(host.getAttribute("data-items")) > 0
      );
    },
    undefined,
    { timeout: 90_000 },
  );

/** rAF interval quantiles while the editor is idle or playing. */
async function frameTiming(page, frames = 120) {
  const stamps = await page.evaluate(
    (count) =>
      new Promise((done) => {
        const times = [];
        const tick = (time) => {
          times.push(time);
          if (times.length < count + 1) requestAnimationFrame(tick);
          else done(times);
        };
        requestAnimationFrame(tick);
      }),
    frames,
  );
  const deltas = [];
  for (let index = 1; index < stamps.length; index += 1) {
    deltas.push(stamps[index] - stamps[index - 1]);
  }
  deltas.sort((left, right) => left - right);
  const quantile = (q) => deltas[Math.min(deltas.length - 1, Math.floor(q * deltas.length))];
  return {
    frames: deltas.length,
    medianMs: Number(quantile(0.5).toFixed(2)),
    p95Ms: Number(quantile(0.95).toFixed(2)),
    worstMs: Number(deltas[deltas.length - 1].toFixed(2)),
  };
}

const heap = (page) =>
  page.evaluate(() => globalThis.performance?.memory?.usedJSHeapSize ?? null);

/** A browser without `navigator.gpu`, which is the fallback's own audience. */
const withoutWebgpu = () => {
  delete Navigator.prototype.gpu;
  delete window.navigator.gpu;
};

/**
 * Count the devices the stage creates, per backend.
 *
 * One presenting generation is one device: the WebGL2 fallback asks the
 * canvas the stage classed `webgpuCanvas` for a context, and WebGPU asks an
 * adapter for one. The throwaway canvases used to probe capabilities carry no
 * such class, so a probe never inflates the count.
 */
const countDevices = () => {
  const counters = { webgl2: 0, webgpu: 0 };
  globalThis.__compatDevices = counters;
  const getContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
    const context = getContext.call(this, type, ...rest);
    if (type === "webgl2" && context && String(this.className).includes("webgpuCanvas")) {
      counters.webgl2 += 1;
    }
    return context;
  };
  const gpu = navigator.gpu;
  if (!gpu) return;
  const requestAdapter = gpu.requestAdapter.bind(gpu);
  gpu.requestAdapter = async (...args) => {
    const adapter = await requestAdapter(...args);
    if (!adapter) return adapter;
    const requestDevice = adapter.requestDevice.bind(adapter);
    adapter.requestDevice = async (...rest) => {
      counters.webgpu += 1;
      return requestDevice(...rest);
    };
    return adapter;
  };
};

/** Device creations counted so far in the page that counted them. */
const devices = (page) =>
  page.evaluate(() => ({ ...(globalThis.__compatDevices ?? { webgl2: 0, webgpu: 0 }) }));

/** The six opens every switching run performs, alternating three examples. */
const skins = ["orbit", "fabric", "ribbon", "orbit", "fabric", "ribbon"];
const exampleLabels = { orbit: "Orbit", fabric: "Fabric", ribbon: "Ribbon" };

/** Click one example in the Examples menu; the caller waits for its stage. */
async function openExample(page, skin) {
  await page.getByRole("button", { name: "Examples", exact: true }).click();
  const menu = page.getByRole("menu", { name: "Examples" });
  await menu.waitFor();
  const items = menu.getByRole("menuitem");
  const count = await items.count();
  for (let item = 0; item < count; item += 1) {
    if ((await items.nth(item).innerText()).startsWith(exampleLabels[skin])) {
      await items.nth(item).click();
      return;
    }
  }
  assert.fail(`example ${skin} is listed in the menu`);
}

/** One presented project open, read from the stage's own receipts. */
const stageFacts = (page, skin) =>
  page.evaluate((name) => {
    const host = document.querySelector('[data-renderer="webgpu"]');
    return {
      skin: name,
      generation: Number(host?.getAttribute("data-renderer-generation")),
      paints: Number(host?.getAttribute("data-paints")),
      items: Number(host?.getAttribute("data-items")),
      canvases: host?.querySelectorAll("canvas").length ?? 0,
      // The workspace remounts the editor per opened project, so the host node
      // and its Rust device are replaced while the generation number restarts.
      remounted: host?.dataset.compatTag !== "kept",
    };
  }, skin);

/** Open every listed example in order and measure what the run cost. */
async function switchProjects(page, order) {
  const countsBefore = await devices(page);
  const before = await heap(page);
  await page.evaluate(() => {
    const host = document.querySelector('[data-renderer="webgpu"]');
    if (host) host.dataset.compatTag = "kept";
  });
  const stages = [];
  for (const skin of order) {
    await openExample(page, skin);
    await page.waitForFunction(
      (value) => document.querySelector('select[aria-label="Skin"]')?.value === value,
      skin,
      { timeout: 90_000 },
    );
    await waitStage(page);
    stages.push(await stageFacts(page, skin));
  }
  const after = await heap(page);
  const countsAfter = await devices(page);
  return { stages, before, after, countsBefore, countsAfter };
}

/**
 * Assert one switching run and return what it measured.
 *
 * A remounted editor builds a fresh generation, so the device count grows by
 * one per remount rather than staying fixed. Recording both numbers is what
 * makes that cost visible; nothing here pretends the device is reused.
 */
function checkSwitching(measured, wasm, backend) {
  const { stages, before, after, countsBefore, countsAfter } = measured;
  const created = {
    webgl2: countsAfter.webgl2 - countsBefore.webgl2,
    webgpu: countsAfter.webgpu - countsBefore.webgpu,
  };
  assert.ok(stages.length >= 6, `at least six project opens: ${stages.length}`);
  for (const stage of stages) {
    assert.ok(stage.generation >= 1, `a generation presents after opening ${stage.skin}`);
    assert.equal(stage.canvases, 1, `one Rust canvas presents for ${stage.skin}`);
    assert.ok(stage.items > 0, `${stage.skin} draws items`);
    assert.ok(stage.paints > 0, `${stage.skin} paints at least one frame`);
  }
  assert.equal(wasm, 1, "one wasm fetch for all switches");
  assert.ok(
    created[backend] >= 1 && created[backend] <= stages.length,
    `one ${backend} device per project open: ${JSON.stringify(created)}`,
  );
  const growthMb = before === null || after === null ? null : (after - before) / 1048576;
  if (growthMb !== null) assert.ok(growthMb < 64, `heap growth stays bounded: ${growthMb.toFixed(1)} MiB`);
  return {
    backend,
    switches: stages.length,
    freshHosts: stages.filter((stage) => stage.remounted).length,
    devicesCreated: created,
    heapBefore: before,
    heapAfter: after,
    growthMb,
  };
}

/** The heap sentence of one switching run, or the gap it left. */
function heapNote(summary) {
  if (summary.growthMb === null) return "heap unmeasured";
  return (
    `heap ${(summary.heapBefore / 1048576).toFixed(1)} -> ` +
    `${(summary.heapAfter / 1048576).toFixed(1)} MiB ` +
    `(${summary.growthMb >= 0 ? "+" : ""}${summary.growthMb.toFixed(1)})`
  );
}

let browser;
try {
  // A real compositor is required for readable GPU pixels: launch headed, as the
  // existing WebGPU stage checks do. Headed Chromium also presents the Metal
  // adapter this machine exposes.
  browser = await chromium.launch({
    headless: false,
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--enable-unsafe-webgpu", "--enable-precise-memory-info"],
  });
  evidence.browser = { version: browser.version(), chromium: browser.version() };

  const errors = [];
  const open = async (...inits) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    page.setDefaultTimeout(90_000);
    const own = [];
    page.on("pageerror", (error) => {
      errors.push(error.message);
      own.push(error.message);
    });
    page.on("request", (request) => request.url());
    for (const init of inits.flat()) await page.addInitScript(init);
    return { context, page, own };
  };

  // 1. The actual engine and adapter this run measured.
  {
    const { context, page } = await open();
    await page.goto(entry);
    await page.locator(".stage canvas").first().waitFor();
    const probe = await probePage(page);
    evidence.browser = { ...evidence.browser, ...probe };
    note(
      `browser ${evidence.browser.version}: WebGPU ${probe.webgpu ? "present" : "absent"}; ` +
        `adapter ${JSON.stringify(probe.adapter)}; ` +
        `WebGL2 ${JSON.stringify(probe.webgl2)}`,
    );
    await context.close();
  }

  // 2. WebGPU: real adapter, status names it, the package is fetched once and
  // the WebGL2 package is never downloaded on this path.
  {
    const { context, page, own } = await open();
    const requests = [];
    page.on("request", (request) => requests.push(request.url()));
    await page.goto(`${entry}?renderer=webgpu`);
    const canvas = page.locator('[data-renderer="webgpu"] canvas');
    await canvas.waitFor();
    await waitStage(page);
    const kind = await page.locator("[data-renderer-status]").getAttribute("data-renderer-status");
    const backend = await page
      .locator("[data-renderer-status]")
      .getAttribute("data-renderer-backend");
    const statusText = await page.locator("[data-renderer-status]").innerText();
    if (backend === "webgl2") {
      evidence.limitations.push("WebGPU adapter was unavailable to Chromium; ran the WebGL2 path");
      note("webgpu path: Chromium exposed no adapter, so the fallback presented instead");
      const metrics = await pixels(canvas, page);
      evidence.coverage.webgl2 = { kind, backend, statusText, metrics };
      await context.close();
    } else {
      assert.equal(kind, "webgpu");
      assert.equal(backend, "webgpu", `status: ${statusText}`);
      assert.equal(await pixiHidden(page), true, "the PixiJS canvas is hidden behind the Rust stage");
      const metrics = await pixels(canvas, page);
      const gpu = requests.filter((url) => url.includes("/webgpu/"));
      assert.equal(
        gpu.filter((url) => url.endsWith("_bg.wasm")).length,
        1,
        "the WebGPU wasm is fetched once",
      );
      assert.equal(
        requests.filter((url) => url.includes("/webgl2/")).length,
        0,
        "the WebGL2 package is not downloaded when WebGPU presents",
      );
      const timing = await frameTiming(page);
      assert.ok(timing.p95Ms < 100, `WebGPU frames stay responsive: ${JSON.stringify(timing)}`);
      evidence.coverage.webgpu = { kind, backend, statusText, metrics, timing, requests: gpu.length };
      note(
        `webgpu: ${statusText}; ${metrics.colours} colours ${(metrics.nonUniform * 100).toFixed(1)}% non-uniform; ` +
          `frames p50 ${timing.medianMs} ms p95 ${timing.p95Ms} ms; wasm fetched once`,
      );
      assert.deepEqual(own, [], "no page error on the WebGPU path");
      await context.close();
    }
  }

  // 3. WebGPU present but every adapter request fails: WebGL2 takes over, the
  // WebGPU package is attempted but no PixiJS sentence appears.
  {
    const { context, page } = await open(() => {
      if (!navigator.gpu) return;
      const gpu = navigator.gpu;
      Object.defineProperty(navigator, "gpu", {
        configurable: true,
        value: {
          requestAdapter: async () => {
            throw new Error("compatibility matrix: adapter request failed");
          },
          getPreferredCanvasFormat: (...args) => gpu.getPreferredCanvasFormat(...args),
          wgslLanguageFeatures: gpu.wgslLanguageFeatures,
        },
      });
    });
    await page.goto(`${entry}?renderer=webgpu`);
    await page.locator('[data-renderer="webgpu"] canvas').waitFor();
    await waitStage(page);
    const backend = await page
      .locator("[data-renderer-status]")
      .getAttribute("data-renderer-backend");
    const metrics = await pixels(page.locator('[data-renderer="webgpu"] canvas'), page);
    if (backend === "webgl2") {
      const statusText = await page.locator("[data-renderer-status]").innerText();
      assert.match(statusText, /WebGL2/);
      evidence.coverage.adapterFailure = { backend, statusText, metrics };
      note(`adapter failure: ${statusText}; ${metrics.colours} colours`);
    } else {
      // A machine without a real WebGPU adapter cannot reach this branch; record
      // it rather than pretending the ordered fallback was exercised.
      evidence.limitations.push("adapter-failure path needs a working WebGPU adapter");
    }
    await context.close();
  }

  // 4. WebGPU shadowed: the WebGL2 package presents, no WebGPU code is fetched,
  // the PixiJS canvas stays hidden, and the frame survives resize.
  {
    const { context, page, own } = await open(() => {
      // A real browser without WebGPU has no property at all, so delete it
      // instead of shadowing the value: capability detection checks presence.
      delete Navigator.prototype.gpu;
      delete window.navigator.gpu;
    });
    const requests = [];
    page.on("request", (request) => requests.push(request.url()));
    await page.goto(`${entry}?renderer=webgpu`);
    await page.locator('[data-renderer="webgpu"] canvas').waitFor();
    await waitStage(page);
    const status = page.locator("[data-renderer-status]");
    await status.filter({ hasText: "WebGL2" }).waitFor();
    assert.equal(await status.getAttribute("data-renderer-backend"), "webgl2");
    assert.equal(await pixiHidden(page), true, "the Rust stage covers the PixiJS canvas");
    const original = await pixels(page.locator('[data-renderer="webgpu"] canvas'), page);
    assert.equal(
      requests.filter((url) => url.includes("/webgpu/")).length,
      0,
      "a browser without WebGPU downloads no WebGPU package",
    );
    assert.equal(
      requests.filter((url) => url.includes("/webgl2/") && url.endsWith("_bg.wasm")).length,
      1,
      "the WebGL2 wasm is fetched once",
    );

    // Resize keeps the camera and the pixels.
    const backingBefore = await page.evaluate(() => {
      const canvas = document.querySelector('[data-renderer="webgpu"] canvas');
      return { width: canvas?.width ?? 0, height: canvas?.height ?? 0 };
    });
    await page.setViewportSize({ width: 1100, height: 700 });
    await page.waitForFunction(
      (width) => {
        const canvas = document.querySelector('[data-renderer="webgpu"] canvas');
        return Boolean(canvas) && canvas.width !== width && canvas.width > 0;
      },
      backingBefore.width,
      { timeout: 30_000 },
    );
    const resized = await pixels(page.locator('[data-renderer="webgpu"] canvas'), page);

    // Context loss and restore rebuild the generation without a reload.
    const documentName = await page.locator(".documentName").innerText();
    await page.evaluate(() => {
      const canvas = document.querySelector('[data-renderer="webgpu"] canvas');
      const gl = canvas?.getContext("webgl2");
      const lose = gl?.getExtension("WEBGL_lose_context");
      if (!lose) throw new Error("WEBGL_lose_context is unavailable");
      lose.loseContext();
      setTimeout(() => lose.restoreContext(), 150);
    });
    await page.waitForFunction(
      () =>
        Number(
          document.querySelector('[data-renderer="webgpu"]')?.getAttribute(
            "data-renderer-generation",
          ),
        ) >= 2,
      undefined,
      { timeout: 90_000 },
    );
    await waitStage(page);
    const restored = await pixels(page.locator('[data-renderer="webgpu"] canvas'), page);
    assert.equal(await page.locator(".documentName").innerText(), documentName);
    assert.equal(
      await status.getAttribute("data-renderer-status"),
      "recovered",
      "the rebuilt generation is reported as recovered",
    );

    const timing = await frameTiming(page);
    evidence.coverage.webgl2 = {
      backend: "webgl2",
      statusText: await status.innerText(),
      metrics: original,
      resized,
      restored,
      generation: 2,
      timing,
    };
    note(
      `webgl2: ${original.colours} colours ${(original.nonUniform * 100).toFixed(1)}% non-uniform, ` +
        `resize ${resized.colours} colours, restore ${restored.colours} colours; ` +
        `frames p50 ${timing.medianMs} ms p95 ${timing.p95Ms} ms; no WebGPU download`,
    );
    assert.deepEqual(own, [], "no page error on the fallback or the restore");
    await context.close();
  }

  // 5. Neither backend: the localized PixiJS sentence, and the working stage.
  {
    const { context, page } = await open(() => {
      // A real browser without WebGPU has no property at all, so delete it
      // instead of shadowing the value: capability detection checks presence.
      delete Navigator.prototype.gpu;
      delete window.navigator.gpu;
      const getContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
        if (type === "webgl2") return null;
        return getContext.call(this, type, ...rest);
      };
    });
    await page.goto(`${entry}?renderer=webgpu`);
    await waitRenderer(page, "fallback");
    const statusText = await page.locator("[data-renderer-status]").innerText();
    assert.match(statusText, /no WebGPU/i);
    assert.equal(await page.locator('[data-renderer="webgpu"]').count(), 0);
    const stage = page.locator(".stage canvas").first();
    await stage.waitFor();
    const metrics = await pixels(stage, page);
    assert.equal(await pixiHidden(page), false, "PixiJS presents when no Rust backend exists");
    evidence.coverage.pixi = { statusText, metrics };
    note(`neither backend: ${statusText}; PixiJS ${metrics.colours} colours`);
    await context.close();
  }

  // 6. A lost WebGPU device: the documented fallback returns to PixiJS and the
  // unsaved edit survives; the WebGL2 package is not silently rebuilt.
  {
    const { context, page, own } = await open(() => {
      const gpu = navigator.gpu;
      if (!gpu) return;
      const requestAdapter = gpu.requestAdapter.bind(gpu);
      gpu.requestAdapter = async (...args) => {
        const adapter = await requestAdapter(...args);
        if (!adapter) return adapter;
        const requestDevice = adapter.requestDevice.bind(adapter);
        adapter.requestDevice = async (...deviceArgs) => {
          const device = await requestDevice(...deviceArgs);
          window.__compatDevice = device;
          return device;
        };
        return adapter;
      };
    });
    await page.goto(`${entry}?renderer=webgpu`);
    let handled = false;
    page.on("dialog", async (dialog) => {
      handled = true;
      await dialog.accept();
    });
    await page.locator('[data-renderer="webgpu"] canvas').waitFor();
    await waitStage(page);
    const connected = await page.evaluate(() => Boolean(window.__compatDevice));
    if (connected) {
      await page.getByRole("button", { name: "Add note" }).click();
      await page.getByLabel("Note text").fill("compatibility device loss note");
      await page.getByRole("button", { name: "Save note" }).click();
      await page.waitForFunction(() => document.body.innerText.includes("Unsaved changes"));
      await page.evaluate(() => window.__compatDevice?.destroy());
      await waitRenderer(page, "fallback");
      const statusText = await page.locator("[data-renderer-status]").innerText();
      assert.match(statusText, /device was lost/i);
      assert.equal(await page.locator('[data-renderer="webgpu"]').count(), 0);
      await page.locator(".stage canvas").first().waitFor();
      assert.equal(await pixiHidden(page), false, "PixiJS presents after the device loss");
      assert.match(
        await page.locator(".documentName").locator("..").innerText(),
        /Unsaved changes/,
      );
      const download = page.waitForEvent("download");
      await page.getByRole("button", { name: "Save JSON", exact: true }).click();
      const saved = JSON.parse(await readFile(await (await download).path(), "utf8"));
      assert.match(JSON.stringify(saved), /compatibility device loss note/);
      evidence.coverage.deviceLost = { statusText, dialog: handled };
      note(`device lost: ${statusText}; unsaved edit exported`);
      assert.deepEqual(own, [], "a lost device raises no page error");
    } else {
      evidence.limitations.push("device-loss path needs a real WebGPU device");
    }
    await context.close();
  }

  // 7. Repeated example (project) switching on the forced WebGL2 fallback: every
  // open presents one canvas, fetches the wasm once, builds one device, keeps the
  // heap bounded and raises no page error; then a burst of opens is superseded
  // before any of them presents, and one stage remains.
  {
    const { context, page, own } = await open(countDevices, withoutWebgpu);
    const requests = [];
    page.on("request", (request) => requests.push(request.url()));
    page.on("dialog", async (dialog) => dialog.accept());
    await page.goto(`${entry}?renderer=webgpu`);
    await page.locator('[data-renderer="webgpu"] canvas').waitFor();
    await waitStage(page);

    const measured = await switchProjects(page, skins);
    const wasm = requests.filter((url) => url.includes("/webgl2/") && url.endsWith("_bg.wasm"));
    const summary = checkSwitching(measured, wasm.length, "webgl2");
    if (summary.growthMb === null) {
      evidence.limitations.push("heap growth not measured: performance.memory unavailable");
    }
    evidence.coverage.switching = summary;
    note(
      `switching (WebGL2 fallback): ${summary.switches} project opens, one wasm fetch, ` +
        `${summary.freshHosts} fresh host node(s), ` +
        `${summary.devicesCreated.webgl2} WebGL2 device(s), ${heapNote(summary)}`,
    );
    assert.deepEqual(own, [], "no page error while the WebGL2 stage is remounted");

    // Cancellation: three opens requested before the first one presents. The
    // lifecycle drops the superseded host instead of adopting it, so one canvas
    // and one presenting device remain.
    const burstBefore = await devices(page);
    await openExample(page, "orbit");
    await openExample(page, "fabric");
    await openExample(page, "ribbon");
    await page.waitForFunction(
      () => document.querySelector('select[aria-label="Skin"]')?.value === "ribbon",
      undefined,
      { timeout: 90_000 },
    );
    await waitStage(page);
    const burstAfter = await devices(page);
    const burstStage = await stageFacts(page, "ribbon");
    assert.equal(burstStage.canvases, 1, "one canvas after a burst of project opens");
    assert.ok(burstStage.paints > 0, "the burst presents a frame");
    const burstDevices = burstAfter.webgl2 - burstBefore.webgl2;
    assert.ok(
      burstDevices >= 1 && burstDevices <= 3,
      `a burst of three opens builds at most three devices: ${burstDevices}`,
    );
    evidence.coverage.rapidRemounts = {
      opens: 3,
      devices: burstDevices,
      canvases: burstStage.canvases,
      paints: burstStage.paints,
    };
    note(
      `rapid remounts: 3 opens in a burst, ${burstDevices} WebGL2 device(s), ` +
        `${burstStage.canvases} canvas, ${burstStage.paints} paint(s)`,
    );
    assert.deepEqual(own, [], "no page error on rapid remounts");

    // A surface restore racing a project switch: the presenting context is
    // lost, another project is opened before the restore lands, and the new
    // stage must present on WebGL2 rather than fall back to PixiJS. The
    // restored event belongs to a canvas the switched editor already
    // detached, so it must reach no freed closure and rebuild nothing.
    await page.evaluate(() => {
      const canvas = document.querySelector('[data-renderer="webgpu"] canvas');
      const gl = canvas?.getContext("webgl2");
      const lose = gl?.getExtension("WEBGL_lose_context");
      if (!lose) throw new Error("WEBGL_lose_context is unavailable");
      canvas.dataset.restore = "pending";
      canvas.addEventListener("webglcontextrestored", () => {
        canvas.dataset.restore = "yes";
      });
      lose.loseContext();
      setTimeout(() => lose.restoreContext(), 250);
    });
    await openExample(page, "fabric");
    await page.waitForFunction(
      () => document.querySelector('select[aria-label="Skin"]')?.value === "fabric",
      undefined,
      { timeout: 90_000 },
    );
    await waitStage(page);
    await page.waitForTimeout(600);
    const restoreStatus = page.locator("[data-renderer-status]");
    assert.equal(
      await restoreStatus.getAttribute("data-renderer-backend"),
      "webgl2",
      "a restore racing a project switch keeps presenting on WebGL2",
    );
    assert.match(await restoreStatus.innerText(), /WebGL2/);
    evidence.coverage.restoreDuringSwitch = {
      backend: await restoreStatus.getAttribute("data-renderer-backend"),
      statusText: await restoreStatus.innerText(),
    };
    note(`restore during a project switch: ${await restoreStatus.innerText()}`);
    assert.deepEqual(own, [], "no page error when a restore races a project switch");
    await context.close();
  }

  // 7b. The same switching run on a real WebGPU adapter, so a driver-level
  // device is counted on the path the studio prefers.
  {
    const { context, page, own } = await open(countDevices);
    const requests = [];
    page.on("request", (request) => requests.push(request.url()));
    page.on("dialog", async (dialog) => dialog.accept());
    await page.goto(`${entry}?renderer=webgpu`);
    await page.locator('[data-renderer="webgpu"] canvas').waitFor();
    await waitStage(page);
    const backend = await page
      .locator("[data-renderer-status]")
      .getAttribute("data-renderer-backend");
    if (backend !== "webgpu") {
      evidence.limitations.push("WebGPU switching needs a real WebGPU adapter");
      note("switching (WebGPU): no adapter, so only the WebGL2 run covered remounts");
    } else {
      const measured = await switchProjects(page, skins);
      const wasm = requests.filter((url) => url.includes("/webgpu/") && url.endsWith("_bg.wasm"));
      const summary = checkSwitching(measured, wasm.length, "webgpu");
      evidence.coverage.switchingWebgpu = summary;
      note(
        `switching (WebGPU): ${summary.switches} project opens, one wasm fetch, ` +
          `${summary.freshHosts} fresh host node(s), ` +
          `${summary.devicesCreated.webgpu} WebGPU device(s), ${heapNote(summary)}`,
      );
      // Cancellation on the preferred backend as well: one open supersedes
      // another before its device finishes presenting.
      const burstBefore = await devices(page);
      await openExample(page, "orbit");
      await openExample(page, "fabric");
      await page.waitForFunction(
        () => document.querySelector('select[aria-label="Skin"]')?.value === "fabric",
        undefined,
        { timeout: 90_000 },
      );
      await waitStage(page);
      const burstAfter = await devices(page);
      const burstStage = await stageFacts(page, "fabric");
      const burstDevices = burstAfter.webgpu - burstBefore.webgpu;
      assert.equal(burstStage.canvases, 1, "one canvas after a WebGPU burst");
      assert.ok(burstStage.paints > 0, "the WebGPU burst presents a frame");
      assert.ok(
        burstDevices >= 1 && burstDevices <= 2,
        `a two-open burst builds at most two WebGPU devices: ${burstDevices}`,
      );
      evidence.coverage.rapidRemountsWebgpu = {
        opens: 2,
        devices: burstDevices,
        canvases: burstStage.canvases,
        paints: burstStage.paints,
      };
    }
    assert.deepEqual(own, [], "no page error while the WebGPU stage is remounted");
    await context.close();
  }

  // 7c. The remembered choice survives a project switch. With `webgpu` stored
  // and no query override, opening another example remounts the editor on the
  // same Rust backend and leaves the stored preference alone; a page that never
  // stored anything starting on PixiJS is initialization, not preference loss.
  {
    const chooseRust = () => {
      try {
        globalThis.localStorage.setItem("avengine.animator.renderer", "webgpu");
      } catch {
        // The first document is about:blank, where storage is unavailable.
      }
    };
    const { context, page, own } = await open(countDevices, withoutWebgpu, chooseRust);
    page.on("dialog", async (dialog) => dialog.accept());
    await page.goto(entry);
    await page.locator('[data-renderer="webgpu"] canvas').waitFor();
    await waitStage(page);
    const status = page.locator("[data-renderer-status]");
    assert.equal(
      await status.getAttribute("data-renderer-backend"),
      "webgl2",
      "a stored choice opens on the Rust fallback without a query override",
    );

    const stored = () =>
      page.evaluate(() => globalThis.localStorage.getItem("avengine.animator.renderer"));
    const choiceBefore = await stored();
    await openExample(page, "fabric");
    await page.waitForFunction(
      () => document.querySelector('select[aria-label="Skin"]')?.value === "fabric",
      undefined,
      { timeout: 90_000 },
    );
    await waitStage(page);
    assert.equal(
      await status.getAttribute("data-renderer-backend"),
      "webgl2",
      "a project switch keeps presenting with the remembered Rust backend",
    );
    assert.equal(await stored(), choiceBefore, "a supported switch never rewrites the choice");
    evidence.coverage.rememberedChoice = {
      choice: await stored(),
      backend: await status.getAttribute("data-renderer-backend"),
      switches: 1,
    };
    note(`remembered choice: webgl2 kept across a project switch, storage ${await stored()}`);
    assert.deepEqual(own, [], "no page error while the remembered choice is kept");
    await context.close();
  }

  // 8. The default start downloads neither GPU package and stays on PixiJS.
  {
    const { context, page } = await open();
    const requests = [];
    page.on("request", (request) => requests.push(request.url()));
    await page.goto(entry);
    await page.locator(".stage canvas").first().waitFor();
    assert.equal(await page.locator("[data-renderer-status]").count(), 0);
    assert.equal(requests.filter((url) => /\/(webgpu|webgl2)\//.test(url)).length, 0);
    note("default start: PixiJS, no GPU package fetched");
    await context.close();
  }

  if (capture) {
    await mkdir(capture, { recursive: true });
    await writeFile(join(capture, "browser-compatibility.json"), JSON.stringify(evidence, null, 2));
    note(`evidence written to ${join(capture, "browser-compatibility.json")}`);
  }
} finally {
  await browser?.close();
  server.close();
}
