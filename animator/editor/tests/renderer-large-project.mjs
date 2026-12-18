// The generated large project through the Rust stage on both backends.
//
//   npm --prefix animator/editor run build
//   node tests/renderer-large-project.mjs
//
// The bench fixture is not a stress test of the document store here: it is the
// project that used to trap the Rust stage. One of its mesh attachments names an
// artwork asset that no host ever uploads, and the browser host answered that
// with a panic, which surfaced as a WASM trap (`unreachable`) and a silent
// fallback to PixiJS. This check opens the same generated document in the
// production bundle, once on WebGPU and once on the forced WebGL2 fallback, and
// requires the Rust stage to keep presenting it: a matching backend, real paint
// receipts, the placeholder batch count that explains the absent artwork and
// non-empty canvas pixels. Every number is text; no image is attached anywhere.
//
// Without a built `webgpu/` or `webgl2/` package the runtime half reports the
// gap and exits zero: the studio is still correct with PixiJS only.

import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { basename, dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { buildLargeProject } from "../../bench/project.mjs";
import { stageRequest, stageUrl } from "../../bench/stage.mjs";
import { captureMetrics, decodePng } from "./png-metrics.mjs";

const editor = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(editor, "../..");
const dist = join(editor, "dist");
const runs = join(repoRoot, "runs");
const fixture = join(runs, "renderer-large-project.json");

const packages = [];
for (const name of ["webgpu", "webgl2"]) {
  const manifest = await readFile(join(dist, name, "manifest.json"), "utf8").catch(() => null);
  if (manifest) packages.push(name);
}
if (packages.length < 2) {
  console.log(
    `skip: dist has ${packages.join(", ") || "no GPU packages"}; build both animator/crates/wasm-render packages and rerun npm --prefix animator/editor run build`,
  );
  process.exit(0);
}

// The same deterministic document the bench measures, written where a file
// chooser can open it. Nothing is shrunk: the trap is a property of this size.
const built = buildLargeProject();
assert.ok(
  built.summary.meshTracks > 0 && built.summary.clips > 0,
  "the fixture is not empty",
);
await mkdir(runs, { recursive: true });
await writeFile(fixture, built.content);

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

/** Static server for the production bundle, at the site root. */
const server = createServer((request, response) => {
  const pathname = decodeURIComponent(new URL(request.url ?? "/", "http://127.0.0.1").pathname);
  const relative = pathname === "/" ? "index.html" : pathname.slice(1);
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
const entry = `http://127.0.0.1:${server.address().port}/`;

const { chromium } = createRequire(import.meta.url)("playwright");

/**
 * Screenshot one canvas until it shows a real drawing.
 *
 * The compositor presents one frame behind, so a single capture is not proof;
 * the metrics that come back are text only.
 */
async function waitForPixels(canvas, page) {
  let metrics;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(done)));
    metrics = captureMetrics(decodePng(await canvas.screenshot()));
    if (metrics.opaque > 0.9 && metrics.nonUniform > 0.02) return metrics;
    await page.waitForTimeout(100);
  }
  assert.fail(`the Rust canvas stayed blank: ${JSON.stringify(metrics)}`);
}

/** Open the large fixture on one requested backend and return its receipts. */
async function measure(browser, requested) {
  const request = stageRequest(requested);
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  page.setDefaultTimeout(180_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  if (request.shadow_webgpu) {
    // A browser without `navigator.gpu`, which is the fallback's own audience.
    await page.addInitScript(() => {
      Object.defineProperty(window.navigator, "gpu", { value: undefined, configurable: true });
    });
  }
  await page.goto(stageUrl(entry, requested));
  const host = page.locator('[data-renderer="webgpu"]');
  await host.locator("canvas").waitFor();
  await page.waitForFunction(
    () => document.querySelector('[data-renderer="webgpu"]')?.dataset.rendererBackend !== undefined,
  );

  const picker = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await (await picker).setFiles(fixture);
  await page.waitForFunction(
    (name) => document.querySelector(".documentName")?.getAttribute("title") === name,
    basename(fixture),
  );
  // A stage that fell back removes its container: wait for the Rust receipts
  // instead of accepting the PixiJS canvas that took the pane.
  await page.waitForFunction(
    () => Number(document.querySelector('[data-renderer="webgpu"]')?.dataset.paints ?? 0) > 0,
  );
  const status = page.locator("[data-renderer-status]");
  const facts = await host.evaluate((element) => ({
    backend: element.dataset.rendererBackend,
    paints: Number(element.dataset.paints),
    draw_code: element.dataset.drawCode,
    items: Number(element.dataset.items),
    meshes: Number(element.dataset.meshes),
    missing_textures: Number(element.dataset.missingTextures),
  }));
  const line = {
    status_kind: await status.getAttribute("data-renderer-status"),
    status_backend: await status.getAttribute("data-renderer-backend"),
    status_text: await status.innerText(),
  };
  const pixels = await waitForPixels(host.locator("canvas"), page);
  await context.close();
  return { request, facts, line, pixels, errors };
}

let browser;
try {
  browser = await chromium.launch({
    headless: process.env.AVENGINE_HEADLESS === "1",
    executablePath: process.env.CHROMIUM_PATH,
    args: [
      "--enable-unsafe-webgpu",
      "--enable-unsafe-swiftshader",
      "--use-angle=metal",
      "--enable-gpu",
      "--ignore-gpu-blocklist",
    ],
  });
  const lines = [];
  for (const requested of ["webgpu", "webgl2"]) {
    const measured = await measure(browser, requested);
    const { request, facts, line, pixels, errors } = measured;
    assert.equal(
      line.status_kind,
      "webgpu",
      `${request.label}: the stage presented instead of falling back: ${line.status_text}`,
    );
    assert.equal(
      line.status_backend,
      request.expects,
      `${request.label}: the status line names the presenting backend`,
    );
    assert.equal(facts.backend, request.expects, `${request.label}: the container names its backend`);
    assert.equal(facts.draw_code, "0", `${request.label}: every frame presented`);
    assert.ok(facts.paints > 0, `${request.label}: the stage painted`);
    assert.ok(facts.items > 0, `${request.label}: the frame carries draw items`);
    assert.ok(facts.meshes > 0, `${request.label}: the frame carries mesh draws`);
    // The generated document names `gen.asset.*` artwork that no host uploads;
    // the placeholder count is what proves that path drew instead of trapping.
    assert.ok(
      facts.missing_textures > 0,
      `${request.label}: the absent artwork drew on the placeholder texel`,
    );
    assert.ok(pixels.nonUniform > 0.02, `${request.label}: the canvas is not blank`);
    assert.ok(pixels.opaque > 0.9, `${request.label}: the canvas surface is opaque`);
    assert.deepEqual(errors, [], `${request.label}: no page errors`);
    lines.push(
      `${request.label}: ${facts.items} items, ${facts.meshes} meshes, ${facts.paints} paints, ` +
        `${facts.missing_textures} placeholder batches, ${pixels.colours} colours, ` +
        `${(pixels.nonUniform * 100).toFixed(1)}% non-uniform, ${(pixels.opaque * 100).toFixed(1)}% opaque`,
    );
  }
  console.log(`large project on the Rust stage (${built.summary.nodes} nodes, ${built.summary.clips} clips)`);
  for (const line of lines) console.log(line);
} finally {
  await browser?.close().catch(() => {});
  await new Promise((done) => server.close(done));
}
