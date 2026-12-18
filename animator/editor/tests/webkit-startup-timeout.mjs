// WebKit startup timeout: a stalled renderer package must not hold the stage on
// "starting".
//
//   npm run build        (or build:pages)
//   NODE_PATH="$PWD/../../runs/node_modules" node tests/webkit-startup-timeout.mjs [capture-dir]
//
// The production bundle is served from `dist` under a nested path, exactly as a
// release serves it. The GPU packages are the one simulated part: a route
// answers the `webgl2/` manifest with a module whose init never settles, which
// is what a wasm host that panics inside an unsettled future looks like from the
// page. Everything else - the bundle, WebKit's own canvas and wasm support, the
// startup budget and the fallback sentence - is the real browser running the
// real studio.
//
// It records what WebKit actually did, and exits zero with a printed gap when
// no bundle or no Playwright WebKit is available. No system setting and no
// Safari session is touched.

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { captureMetrics, decodePng } from "./png-metrics.mjs";

const require = createRequire(import.meta.url);
let webkit;
try {
  ({ webkit } = require("playwright"));
} catch {
  console.log("skip: Playwright is not resolvable; set NODE_PATH to its node_modules");
  process.exit(0);
}

const editor = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(editor, "dist");
const nested = "/releases/v0.1.0/";

if (!(await readFile(join(dist, "index.html"), "utf8").catch(() => null))) {
  console.log("skip: no dist/index.html; run npm run build");
  process.exit(0);
}

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ron": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".webp": "image/webp",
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

const HANGING_MODULE = [
  "export default function init() { return new Promise(() => {}); }",
  "export function webgl2_available() { return true; }",
  "export function webgpu_available() { return true; }",
  "export const BrowserRenderer = {",
  "  create_webgl2_for_canvas() { return new Promise(() => {}); },",
  "  create_webgl2() { return new Promise(() => {}); },",
  "  create_for_canvas() { return new Promise(() => {}); },",
  "  create() { return new Promise(() => {}); },",
  "};",
].join("\n");

let browser;
try {
  browser = await webkit.launch({ headless: true });
} catch (error) {
  console.log(`skip: Playwright WebKit is not installed (${error.message.split("\n")[0]})`);
  server.close();
  process.exit(0);
}

const evidence = { browser: browser.version(), coverage: {} };
const note = (line) => console.log(line);
const errors = [];

try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  page.setDefaultTimeout(90_000);
  page.on("pageerror", (error) => errors.push(error.message));

  // WebGPU absent (a real Safari 18 shape) and the WebGL2 package accepting
  // the request but never settling its init. Both GPU packages are routed so a
  // checkout without built wasm still exercises the startup path.
  await page.addInitScript(() => {
    delete Navigator.prototype.gpu;
    delete window.navigator.gpu;
  });
  await page.route("**/*/webgl2/manifest.json", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ format: 1, entry: "hang.js", wasm: "hang.wasm", files: [] }),
    }),
  );
  await page.route("**/*/webgl2/hang.js", (route) =>
    route.fulfill({ contentType: "text/javascript", body: HANGING_MODULE }),
  );
  await page.route("**/*/webgpu/manifest.json", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ format: 1, entry: "hang.js", wasm: "hang.wasm", files: [] }),
    }),
  );
  await page.route("**/*/webgpu/hang.js", (route) =>
    route.fulfill({ contentType: "text/javascript", body: HANGING_MODULE }),
  );

  const started = Date.now();
  await page.goto(`${entry}?renderer=webgpu`);
  await page.waitForFunction(
    () =>
      document.querySelector("[data-renderer-status]")?.dataset.rendererStatus === "fallback",
    undefined,
    { timeout: 40_000 },
  );
  const elapsedMs = Date.now() - started;
  const status = await page.evaluate(() => {
    const line = document.querySelector("[data-renderer-status]");
    return {
      kind: line?.dataset.rendererStatus ?? null,
      text: line?.textContent ?? null,
      // The Rust host unmounts when the stage fails, so the receipt the stage
      // wrote before it left is not available here; the sentence is. No second
      // renderer takes the pane, and the status line offers the retry.
      rustHost: Boolean(document.querySelector('[data-renderer="webgpu"]')),
      stageCanvas: Boolean(document.querySelector(".stage canvas")),
      retry: Boolean(
        [...document.querySelectorAll("[data-renderer-status] button")].some(
          (button) => button.textContent?.trim() === "Try Rust",
        ),
      ),
    };
  });
  assert.ok(elapsedMs < 25_000, `the stalled package resolves promptly: ${elapsedMs} ms`);
  assert.ok(elapsedMs >= 7_000, `the startup budget was awaited: ${elapsedMs} ms`);
  assert.equal(status.kind, "fallback");
  assert.match(status.text, /did not start in time/);
  assert.equal(status.rustHost, false, "the stalled Rust stage is gone, not hidden");
  assert.equal(status.stageCanvas, false, "no second renderer takes the pane");
  assert.equal(status.retry, true, "the status line offers the retry");
  assert.deepEqual(errors, [], "no page error from the abandoned attempt");

  evidence.coverage.stalledPackage = { ...status, elapsedMs };
  note(
    `webkit ${evidence.browser}: WebGPU absent, stalled WebGL2 package -> ` +
      `fallback after ${(elapsedMs / 1000).toFixed(1)} s; ` +
      `"${status.text.replace(/\s+/g, " ").trim()}"`,
  );

  // 2. WebGPU exposed but its adapter request never settles: the budget is
  // spent on WebGPU, then the stage asks WebGL2. WebKit has no WebGPU, so the
  // WebGPU package is the routed hanging module; `dist` here has no WebGL2
  // package, so the run ends on the package sentence instead of a stall.
  {
    const second = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await second.newPage();
    page.setDefaultTimeout(90_000);
    const seen = [];
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.on("request", (request) => {
      if (/\/(webgpu|webgl2)\//.test(request.url())) seen.push(request.url());
    });
    await page.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, "gpu", {
        configurable: true,
        get: () => ({}),
      });
    });
    await page.route("**/webgpu/manifest.json", (route) =>
      route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ format: 1, entry: "hang.js", wasm: "hang.wasm", files: [] }),
      }),
    );
    await page.route("**/webgpu/hang.js", (route) =>
      route.fulfill({ contentType: "text/javascript", body: HANGING_MODULE }),
    );
    const started = Date.now();
    await page.goto(`${entry}?renderer=webgpu`);
    await page.waitForFunction(
      () => {
        const line = document.querySelector("[data-renderer-status]");
        return (
          line?.dataset.rendererStatus === "fallback" ||
          line?.dataset.rendererBackend === "webgl2"
        );
      },
      undefined,
      { timeout: 40_000 },
    );
    const elapsedMs = Date.now() - started;
    const result = await page.evaluate(() => {
      const line = document.querySelector("[data-renderer-status]");
      return {
        kind: line?.dataset.rendererStatus ?? null,
        backend: line?.dataset.rendererBackend ?? null,
        text: line?.textContent ?? null,
      };
    });
    assert.ok(elapsedMs >= 7_000, `WebGPU got its start budget: ${elapsedMs} ms`);
    assert.ok(elapsedMs < 25_000, `the stalled WebGPU attempt resolves: ${elapsedMs} ms`);
    assert.ok(
      result.kind === "fallback" || result.backend === "webgl2",
      `the WebGL2 attempt presents or falls back: ${JSON.stringify(result)}`,
    );
    assert.match(seen[0] ?? "", /\/webgpu\//, "the WebGPU package was requested first");
    assert.ok(
      seen.some((url) => url.includes("/webgl2/")),
      `WebGL2 was attempted after the stall: ${JSON.stringify(seen)}`,
    );
    evidence.coverage.stalledWebgpu = { ...result, elapsedMs, requests: seen.length };
    note(
      `webkit ${evidence.browser}: stalled WebGPU -> ${result.backend ?? "fallback"} after ` +
        `${(elapsedMs / 1000).toFixed(1)} s; "${String(result.text).replace(/\s+/g, " ").trim()}"; ` +
        `page errors ${pageErrors.length}`,
    );
    // WebKit may raise its own page error from the real wasm host; the ordering
    // and the bounded finish are what this case checks.
    await second.close();
  }

  // 3. The built WebGL2 package on WebKit, when this checkout has one. WebKit
  // has no WebGPU, so this is the fallback path a real Safari 18 takes. Either
  // the Rust host presents real pixels, or its init panics and the budget falls
  // back; a third state - still starting - fails the run.
  const builtWebgl2 = await readFile(join(dist, "webgl2", "manifest.json"), "utf8")
    .then(() => true)
    .catch(() => false);
  if (!builtWebgl2) {
    evidence.coverage.realWebgl2 = { gap: "dist/webgl2 is not built" };
    note("webkit real WebGL2: gap, dist/webgl2 is not built");
  } else {
    const third = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await third.newPage();
    page.setDefaultTimeout(90_000);
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.addInitScript(() => {
      delete Navigator.prototype.gpu;
      delete window.navigator.gpu;
    });
    const started = Date.now();
    await page.goto(`${entry}?renderer=webgpu`);
    await page.waitForFunction(
      () => {
        const line = document.querySelector("[data-renderer-status]");
        return (
          line?.dataset.rendererStatus === "fallback" ||
          line?.dataset.rendererBackend === "webgl2"
        );
      },
      undefined,
      { timeout: 40_000 },
    );
    const elapsedMs = Date.now() - started;
    const result = await page.evaluate(() => {
      const line = document.querySelector("[data-renderer-status]");
      const host = document.querySelector('[data-renderer="webgpu"]');
      return {
        kind: line?.dataset.rendererStatus ?? null,
        backend: line?.dataset.rendererBackend ?? null,
        text: line?.textContent ?? null,
        drawCode: host?.getAttribute("data-draw-code") ?? null,
        items: Number(host?.getAttribute("data-items") ?? 0),
        canvases: host?.querySelectorAll("canvas").length ?? 0,
      };
    });
    assert.ok(elapsedMs < 25_000, `the real package resolves within budget: ${elapsedMs} ms`);
    assert.ok(
      result.kind === "fallback" || result.backend === "webgl2",
      `WebKit neither presented nor fell back: ${JSON.stringify(result)}`,
    );
    // Real WebKit pixels, not a receipt: the presented canvas is read back as
    // text metrics from a screenshot, so a blank or garbage surface fails here
    // instead of being inferred from draw code and item count.
    let metrics = null;
    if (result.kind !== "fallback") {
      const canvas = page.locator('[data-renderer="webgpu"] canvas').first();
      await canvas.waitFor();
      for (let attempt = 0; attempt < 25; attempt += 1) {
        await page.evaluate(
          () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
        );
        metrics = captureMetrics(decodePng(await canvas.screenshot()));
        if (metrics.opaque > 0.9 && metrics.nonUniform > 0.02) break;
        await page.waitForTimeout(200);
      }
      assert.ok(metrics.opaque > 0.9, `the WebKit canvas is opaque: ${JSON.stringify(metrics)}`);
      assert.ok(
        metrics.nonUniform > 0.02,
        `the WebKit canvas presents artwork: ${JSON.stringify(metrics)}`,
      );
    }
    evidence.coverage.realWebgl2 = { ...result, elapsedMs, metrics, pageErrors };
    note(
      `webkit ${evidence.browser} real WebGL2 package: ${result.backend ?? "fallback"} after ` +
        `${(elapsedMs / 1000).toFixed(1)} s; draw ${result.drawCode}, ${result.items} items, ` +
        `${result.canvases} canvas; ` +
        (metrics
          ? `${metrics.colours} colours ${(metrics.nonUniform * 100).toFixed(1)}% non-uniform; `
          : "no pixels presented; ") +
        `page errors ${pageErrors.length}`,
    );
    await third.close();
  }

  const capture = process.argv[2] ? resolve(process.argv[2]) : undefined;
  if (capture) {
    const { mkdir, writeFile } = await import("node:fs/promises");
    await mkdir(capture, { recursive: true });
    await writeFile(
      join(capture, "webkit-startup-timeout.json"),
      JSON.stringify(evidence, null, 2),
    );
    note(`evidence written to ${join(capture, "webkit-startup-timeout.json")}`);
  }
  await context.close();
} finally {
  await browser.close();
  server.close();
}
