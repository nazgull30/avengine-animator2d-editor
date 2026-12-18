// Production WebGPU stage: plan switching and one transport clock.
//
//   npm run build:pages   # with a built animator/crates/wasm-render/pkg
//   NODE_PATH="$PWD/../../runs/node_modules" node tests/webgpu-playback.mjs
//
// The page is served from `animator/editor/dist` under a nested HTTP path so the
// lazy `webgpu/` package resolves exactly as it does on a Pages release. Canvas
// pixels are checked for a real drawing; skin, pose and mix identity are checked
// from the plan the stage loaded, and the receipt time proves the playhead is
// the only clock. Rendered per-plan pixels are measured in the WebGPU package
// readback harness (`animator/crates/wasm-render/tests/playback_pixels.mjs`),
// because a Chromium snapshot of a presenting canvas can lag its latest present.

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
const fps = 24;

const built = await readFile(join(dist, "webgpu", "manifest.json"), "utf8").catch(
  () => null,
);
if (!built) {
  console.log(
    "skip: no dist/webgpu/manifest.json; run npm run build:pages with a built animator/crates/wasm-render/pkg",
  );
  process.exit(0);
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
const origin = `http://127.0.0.1:${port}`;
const entry = `${origin}${nested}`;

async function waitForPixels(canvas, page) {
  let metrics;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    metrics = captureMetrics(decodePng(await canvas.screenshot()));
    // The stage now draws through the editor camera, so a fitted character
    // covers its real on-stage share instead of the old full-pane default.
    if (metrics.opaque > 0.95 && metrics.nonUniform > 0.002) return metrics;
    await page.waitForTimeout(100);
  }
  assert.fail(`the WebGPU canvas stayed blank: ${JSON.stringify(metrics)}`);
}

let browser;
try {
  browser = await chromium.launch({
    headless: false,
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--enable-unsafe-webgpu"],
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));

  const canvas = page.locator('[data-renderer="webgpu"] canvas');
  const host = page.locator('[data-renderer="webgpu"]');
  const clip = page.getByRole("combobox", { name: "Clip", exact: true });
  const skin = page.getByRole("combobox", { name: "Skin", exact: true });
  const ruler = page.getByRole("slider", { name: "Frame", exact: true });
  const play = page.getByRole("button", { name: "Play", exact: true });
  const pause = page.getByRole("button", { name: "Pause", exact: true });

  const settle = () =>
    page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
  const frameTime = async () => Number(await host.getAttribute("data-frame-time"));
  const openExample = async (name) => {
    await page.getByRole("button", { name: "Examples", exact: true }).click();
    const item = page.getByRole("menuitem", { name: new RegExp(`^${name}`) });
    await item.waitFor();
    await item.click();
    await page.locator(".stage canvas").first().waitFor();
  };
  const chooseWebgpu = async () => {
    await page.getByLabel("Renderer").selectOption("webgpu");
    await canvas.waitFor();
    await page
      .locator("[data-renderer-status]")
      .filter({ hasText: "WebGPU" })
      .waitFor();
    await page.waitForFunction(
      () => {
        const stage = document.querySelector('[data-renderer="webgpu"]');
        return stage && Number(stage.getAttribute("data-items")) > 0;
      },
      undefined,
      { timeout: 60_000 },
    );
    await settle();
  };
  const waitForPlan = (predicate, argument) =>
    page.waitForFunction(
      (id) => {
        const stage = document.querySelector('[data-renderer="webgpu"]');
        const plan = stage?.dataset.plan;
        if (!plan) return false;
        const parsed = JSON.parse(plan);
        return id ? parsed.skin === id : parsed.clip === null;
      },
      argument,
      { timeout: 30_000 },
    );
  const lastFrame = async () => {
    const box = await ruler.boundingBox();
    assert(box && box.width > 0, "the frame ruler is visible");
    await page.mouse.click(box.x + box.width - 2, box.y + box.height / 2);
    await settle();
    return Number(await ruler.getAttribute("aria-valuenow"));
  };
  const seek = async (frame, total) => {
    if (frame >= total) return lastFrame();
    const box = await ruler.boundingBox();
    await page.mouse.click(box.x + (box.width * frame) / total, box.y + box.height / 2);
    await settle();
    assert.equal(
      Number(await ruler.getAttribute("aria-valuenow")),
      frame,
      `the ruler landed on frame ${frame}`,
    );
  };

  // 1. Mix and Match: the active skin and setup pose travel through the plan.
  await page.goto(entry);
  await page.locator(".stage canvas").first().waitFor();
  await openExample("Mix and Match");
  await clip.locator('option[value="blink"]').waitFor({ state: "attached" });
  await clip.selectOption("blink");
  await chooseWebgpu();
  const outfits = await skin
    .locator("option")
    .evaluateAll((entries) => entries.map((entry) => entry.value));
  assert.equal(outfits.length, 12, "the example carries twelve outfits");
  const blinkEnd = await lastFrame();
  await seek(0, blinkEnd);
  const painted = await waitForPixels(canvas, page);
  assert.ok(painted.nonUniform > 0.002, "the blue outfit draws on the canvas");
  assert.equal(await host.getAttribute("data-draw-code"), "0", "the surface presented");
  assert.ok(Number(await host.getAttribute("data-meshes")) > 0, "mesh slots draw");
  assert.ok(Math.abs(await frameTime()) < 1e-9, "frame 0 samples 0 s");
  const blueItems = Number(await host.getAttribute("data-items"));

  await skin.selectOption(outfits[4]);
  await waitForPlan(outfits[4], outfits[4]);
  await settle();
  await waitForPixels(canvas, page);
  assert.ok(Number(await host.getAttribute("data-items")) > 0, "the new outfit draws");

  await page.getByRole("button", { name: "Setup", exact: true }).first().click();
  await waitForPlan(null);
  await settle();
  assert.ok(Math.abs(await frameTime()) < 1e-9, "the setup pose samples 0 s");
  await page.getByRole("button", { name: "Animate", exact: true }).first().click();
  await skin.selectOption(outfits[0]);
  await waitForPlan(outfits[0], outfits[0]);
  await settle();

  // 2. One clock: play advances, pause freezes, seek lands, loop wraps.
  await seek(0, blinkEnd);
  await play.click();
  await page.waitForTimeout(300);
  const first = await frameTime();
  const started = Date.now();
  await page.waitForTimeout(320);
  const second = await frameTime();
  const elapsed = (Date.now() - started) / 1000;
  assert.ok(second > first, `play advances the receipt time (${first} -> ${second})`);
  assert.ok(
    second - first <= elapsed * 1.6 + 0.1,
    `one clock advanced at most wall time (${(second - first).toFixed(3)} s in ${elapsed.toFixed(3)} s)`,
  );
  await pause.click();
  await settle();
  const paused = await frameTime();
  await page.waitForTimeout(320);
  assert.equal(await frameTime(), paused, "a paused playhead does not advance");

  const duration = blinkEnd / fps;
  await seek(3, blinkEnd);
  const seekTime = await frameTime();
  assert.ok(
    Math.abs(seekTime - 3 / fps) < 0.02,
    `seek samples frame 3 (${seekTime})`,
  );
  await seek(Math.max(0, blinkEnd - 2), blinkEnd);
  await play.click();
  await page.waitForTimeout(600);
  const wrapped = await frameTime();
  assert.ok(
    wrapped >= 0 && wrapped < duration - 0.02,
    `looping wrapped at the clip end (${wrapped} of ${duration})`,
  );
  await pause.click();
  await settle();

  // 3. Vine: the plan carries the path and colour clip as well.
  await page.goto(entry);
  await page.locator(".stage canvas").first().waitFor();
  await openExample("Vine");
  await clip.locator('option[value="grow"]').waitFor({ state: "attached" });
  await clip.selectOption("grow");
  await chooseWebgpu();
  const vineEnd = await lastFrame();
  await seek(Math.floor(vineEnd * 0.75), vineEnd);
  const vine = await waitForPixels(canvas, page);
  assert.ok(vine.nonUniform > 0.002, `the vine draws (${(vine.nonUniform * 100).toFixed(1)}%)`);
  assert.ok(Number(await host.getAttribute("data-items")) > 0, "the vine plan encodes");

  assert.deepEqual(errors, [], "no page errors during playback");
  console.log(
    `webgpu stage: ${outfits.length} outfits, ${blueItems} items, canvas ${painted.colours} colours; ` +
      `clock ${first.toFixed(3)}->${second.toFixed(3)} s, seek ${seekTime.toFixed(3)} s, loop ${wrapped.toFixed(3)} s; ` +
      `vine non-uniform ${(vine.nonUniform * 100).toFixed(1)}%`,
  );
  await context.close();
} finally {
  await browser?.close();
  server.close();
}
