// Production WebGPU stage: camera alignment for drawing and pointer picking.
//
//   npm run build:pages   # with a built animator/crates/wasm-render/pkg
//   NODE_PATH="$PWD/../../runs/node_modules" node tests/webgpu-viewport.mjs
//
// The canvas is served from `dist` under a nested HTTP path so the lazy
// `webgpu/` package resolves exactly as it does on a Pages release, and the run
// is headed because a SwiftShader WebGPU canvas presents nothing readable.
//
// Every check is a text metric: painted coverage, painted bounding box and a
// 16x16 occupancy grid. No image enters the report. Picking is checked against
// those same cells, so a pointer selects where pixels are actually drawn.
//
// A Chromium snapshot can lag the latest present. The capture helper waits for
// the stage's own `data-frame-time` receipt, then takes frames until two agree;
// it reports whether the first frame differed (compositor lag) so a failure
// cannot be confused with a stale visible frame. No arbitrary sleeps are used
// for alignment or hit testing.

import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { decodePng, paintMetrics } from "./png-metrics.mjs";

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
const entry = `http://127.0.0.1:${port}${nested}`;

const settle = (page) =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );

/**
 * Next animation frames until two consecutive captures agree.
 *
 * A presenting canvas can lag the compositor, and a brand-new surface can
 * screenshot completely blank. Neither is a stale stage frame: `data-frame-time`
 * already proves the stage presented this playhead. The helper therefore waits
 * for a painted, settled capture instead of sleeping a fixed time, and reports
 * whether any earlier capture differed from the settled one.
 */
async function stableCapture(canvas, page) {
  await canvas.waitFor({ state: "visible" });
  const box = await canvas.boundingBox();
  assert.ok(box && box.width > 0 && box.height > 0, "the canvas has a box");
  let previous;
  let attempts = 0;
  let lagged = false;
  for (; attempts < 40; attempts += 1) {
    await settle(page);
    // A clipped page screenshot avoids Playwright's element-stability wait,
    // which a presenting canvas can hold open while frames are in flight.
    const shot = await page.screenshot({ clip: box });
    const metrics = paintMetrics(decodePng(shot));
    const key = JSON.stringify([metrics.bbox, metrics.grid]);
    if (previous === key && metrics.coverage > 0) {
      return { metrics, attempts: attempts + 1, lagged };
    }
    if (previous !== undefined) lagged = true;
    previous = key;
  }
  assert.fail(`the WebGPU canvas never settled on a painted frame after ${attempts} captures`);
}

/** Click each probe point and record which bone the stage picked. */
async function hitMap(page, host, canvas, probes) {
  await canvas.waitFor({ state: "visible" });
  const box = await canvas.boundingBox();
  assert.ok(box && box.width > 0, "the canvas has a box");
  const picks = [];
  for (const probe of probes) {
    await page.mouse.click(box.x + probe.x, box.y + probe.y);
    const receipt = JSON.parse(await host.getAttribute("data-pick"));
    if (!receipt.bone) {
      console.log(
        "miss", probe.at, "local", receipt.x.toFixed(1), receipt.y.toFixed(1),
        "world", receipt.world.map((v) => v.toFixed(1)).join(","),
        "kind", JSON.stringify(receipt.kind), "slot", JSON.stringify(receipt.slot),
        "originY", receipt.originY, "unit", receipt.unit, "zoom", receipt.zoom,
        "count", receipt.count, "time", receipt.time, "nearest", JSON.stringify(receipt.nearest),
      );
    }
    picks.push({ bone: receipt.bone, world: receipt.world });
  }
  return picks;
}

/**
 * Probe points from the painted pixels themselves.
 *
 * The metrics grid is 16x16; each probe aggregates a 2x2 block and uses the
 * block's painted-pixel centroid, so a click lands on artwork even when the
 * figure is much smaller than the cell. A clearly painted block must pick a
 * bone; a clearly empty one must not. Ambiguous edge blocks are skipped.
 */
function probesFrom(metrics, width, height) {
  const probes = [];
  for (let row = 0; row < 8; row += 1) {
    for (let column = 0; column < 8; column += 1) {
      let count = 0;
      let total = 0;
      let sumX = 0;
      let sumY = 0;
      for (const dy of [0, 1]) {
        for (const dx of [0, 1]) {
          const index = (row * 2 + dy) * 16 + column * 2 + dx;
          const cell = metrics.cells[index];
          count += cell.count;
          sumX += cell.x * cell.count;
          sumY += cell.y * cell.count;
        }
      }
      total = (width / 8) * (height / 8);
      probes.push({
        at: `${row},${column}`,
        fraction: total ? count / total : 0,
        x: count ? sumX / count : (column + 0.5) * (width / 8),
        y: count ? sumY / count : (row + 0.5) * (height / 8),
      });
    }
  }
  return probes;
}

async function checkAlignment(page, host, canvas, metrics, label) {
  await canvas.waitFor({ state: "visible" });
  const box = await canvas.boundingBox();
  const factor = metrics.width ? box.width / metrics.width : 1;
  const probes = probesFrom(metrics, metrics.width, metrics.height).map((probe) => ({
    ...probe,
    x: probe.x * factor,
    y: probe.y * factor,
  }));
  console.log(label, "before", await page.locator("footer .documentName").textContent().catch(() => "?"), await host.getAttribute("data-view"));
  const picks = await hitMap(page, host, canvas, probes);
  console.log(label, "after", await page.locator("footer .documentName").textContent().catch(() => "?"), await host.getAttribute("data-view"));
  let checked = 0;
  let painted = 0;
  for (let at = 0; at < probes.length; at += 1) {
    const probe = probes[at];
    if (probe.fraction > 0.03) {
      checked += 1;
      painted += 1;
      assert.ok(
        picks[at].bone,
        `${label}: painted block ${probe.at} picks nothing ` +
          `(world ${JSON.stringify(picks[at].world)}, painted ${probe.fraction.toFixed(3)})`,
      );
    } else if (probe.fraction < 0.005) {
      checked += 1;
      assert.ok(
        !picks[at].bone,
        `${label}: empty block ${probe.at} picked ${picks[at].bone}`,
      );
    }
  }
  assert.ok(checked >= 20, `${label}: enough classified blocks (${checked})`);
  assert.ok(painted > 0, `${label}: the frame is painted`);
  return { checked, painted };
}

const frameTimes = (page) =>
  page.waitForFunction(
    () => {
      const stage = document.querySelector('[data-renderer="webgpu"]');
      return stage && stage.dataset.frameTime !== undefined;
    },
    undefined,
    { timeout: 30_000 },
  );

async function seek(page, frame, total) {
  const ruler = page.getByRole("slider", { name: "Frame", exact: true });
  const box = await ruler.boundingBox();
  assert.ok(box && box.width > 0, "the frame ruler is visible");
  await page.mouse.click(
    box.x + (box.width * Math.min(frame, total - 1)) / total,
    box.y + box.height / 2,
  );
  await settle(page);
  return Number(await ruler.getAttribute("aria-valuenow"));
}

async function openStage(page) {
  await page.goto(entry);
  await page.locator(".stage canvas").first().waitFor();
  await page.getByRole("button", { name: "Examples", exact: true }).click();
  const item = page.getByRole("menuitem", { name: /^Mix and Match/ });
  await item.waitFor();
  await item.click();
  await page.locator(".stage canvas").first().waitFor();
  await page.getByLabel("Renderer").selectOption("webgpu");
  const canvas = page.locator('[data-renderer="webgpu"] canvas');
  await canvas.waitFor();
  await frameTimes(page);
  await page.waitForFunction(
    () => {
      const stage = document.querySelector('[data-renderer="webgpu"]');
      return stage && Number(stage.getAttribute("data-items")) > 0;
    },
    undefined,
    { timeout: 60_000 },
  );
  await settle(page);
  return canvas;
}

const readView = async (host) => JSON.parse(await host.getAttribute("data-view"));

const report = [];
let browser;
try {
  browser = await chromium.launch({
    headless: false,
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--enable-unsafe-webgpu"],
  });
  for (const deviceScaleFactor of [1, 2]) {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor,
    });
    const page = await context.newPage();
    page.setDefaultTimeout(60_000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) console.log("navigated", frame.url());
    });
    page.on("console", (message) => {
      if (message.type() === "error") console.log("console", message.text());
    });
    const canvas = await openStage(page);
    const host = page.locator('[data-renderer="webgpu"]');
    const dpr = `dpr${deviceScaleFactor}`;

    // 1. Baseline: the drawn frame matches the picking grid.
    const ruler = page.getByRole("slider", { name: "Frame", exact: true });
    const end = Number(await ruler.getAttribute("aria-valuemax"));
    assert.equal(await seek(page, 0, end), 0, "frame 0 is selected");
    await page.waitForFunction(
      () =>
        Math.abs(
          Number(document.querySelector('[data-renderer="webgpu"]')?.dataset.frameTime),
        ) < 1e-9,
      undefined,
      { timeout: 30_000 },
    );
    const baseline = await stableCapture(canvas, page);
    const baseChecks = await checkAlignment(page, host, canvas, baseline.metrics, dpr);
    const baseView = await readView(host);
    assert.equal(baseView.ratio, deviceScaleFactor, "the ratio feeds the backing store");
    assert.equal(
      baseView.width,
      Math.round((await host.boundingBox()).width * deviceScaleFactor),
      "the backing width follows the pane",
    );
    await page.screenshot({ clip: await canvas.boundingBox() });

    // 2. Paused seek: the receipt time and the picking grid agree with the new
    //    frame without a sleep.
    const target = Math.min(end - 1, 4);
    assert.equal(await seek(page, target, end), target, "seek lands on the frame");
    await page.waitForFunction(
      (frame) =>
        Math.abs(
          Number(document.querySelector('[data-renderer="webgpu"]')?.dataset.frameTime) -
            frame / 24,
        ) < 0.02,
      target,
      { timeout: 30_000 },
    );
    const seeked = await stableCapture(canvas, page);
    const seekChecks = await checkAlignment(page, host, canvas, seeked.metrics, `${dpr} seek`);

    // 3. Zoom: the shared transform scales the drawn frame about the pane.
    const box = await canvas.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, -320);
    await settle(page);
    const zoomedView = await readView(host);
    assert.ok(zoomedView.scale > baseView.scale * 1.05, "the wheel zooms the camera");
    const zoomed = await stableCapture(canvas, page);
    assert.ok(zoomed.metrics.bbox, "the zoomed frame is painted");
    const zoomChecks = await checkAlignment(page, host, canvas, zoomed.metrics, `${dpr} zoom`);

    // 4. Drag pan: pointer drag moves the camera and the drawn frame together.
    await page.keyboard.down("Alt");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2 - 40, {
      steps: 5,
    });
    await page.mouse.up();
    await page.keyboard.up("Alt");
    await settle(page);
    const pannedView = await readView(host);
    assert.ok(
      Math.abs(pannedView.originX - zoomedView.originX - 60) < 0.5,
      "drag pan moves the camera x in CSS pixels",
    );
    assert.ok(
      Math.abs(pannedView.originY - zoomedView.originY + 40) < 0.5,
      "drag pan moves the camera y in CSS pixels",
    );
    const panned = await stableCapture(canvas, page);
    const panChecks = await checkAlignment(page, host, canvas, panned.metrics, `${dpr} pan`);

    // 5. Resize: the backing store and the frame follow a smaller pane.
    await page.setViewportSize({ width: 1100, height: 700 });
    await page.waitForFunction(
      (ratio) => {
        const stage = document.querySelector('[data-renderer="webgpu"]');
        if (!stage) return false;
        const view = JSON.parse(stage.dataset.view || "{}");
        return view.ratio === ratio && view.width > 0;
      },
      deviceScaleFactor,
      { timeout: 30_000 },
    );
    await settle(page);
    const resizedView = await readView(host);
    const resizedCanvas = await canvas.boundingBox();
    assert.equal(
      resizedView.width,
      Math.round(resizedCanvas.width * deviceScaleFactor),
      "the resized backing store follows the pane",
    );
    const resized = await stableCapture(canvas, page);
    const resizeChecks = await checkAlignment(page, host, canvas, resized.metrics, `${dpr} resize`);

    // 6. Mirror: the preview reflection is the drawn frame reflected about the
    //    pan position; no overlay or second transform is involved.
    await page.getByRole("button", { name: "Angle", exact: true }).click();
    await settle(page);
    const plainMirror = await stableCapture(canvas, page);
    await page.getByRole("button", { name: "Mirror", exact: true }).click();
    await settle(page);
    const mirrorView = await readView(host);
    assert.equal(mirrorView.mirrored, true, "the preview is mirrored");
    const mirrored = await stableCapture(canvas, page);
    assert.ok(plainMirror.metrics.bbox && mirrored.metrics.bbox, "both frames painted");
    const axis = mirrorView.pivotX / deviceScaleFactor;
    const plainBox = plainMirror.metrics.bbox;
    const mirroredBox = mirrored.metrics.bbox;
    const expected = [
      2 * axis - plainBox[2],
      plainBox[1],
      2 * axis - plainBox[0],
      plainBox[3],
    ];
    for (let edge = 0; edge < 4; edge += 1) {
      assert.ok(
        Math.abs(mirroredBox[edge] - expected[edge]) <= 2,
        `${dpr} mirror bbox edge ${edge}: ${mirroredBox[edge]} vs ${expected[edge]}`,
      );
    }
    const reversed = plainMirror.metrics.grid.map((_, index) => {
      const row = Math.floor(index / 16);
      const column = index % 16;
      return plainMirror.metrics.grid[row * 16 + (15 - column)];
    });
    const drift = reversed.reduce(
      (sum, value, index) => sum + Math.abs(value - mirrored.metrics.grid[index]),
      0,
    );
    assert.ok(drift < 0.5, `${dpr} mirror grid drift ${drift.toFixed(3)}`);

    assert.deepEqual(errors, [], "no page errors during viewport checks");
    report.push({
      dpr,
      baseline: baseView,
      coverage: baseline.metrics.coverage,
      lagFrames: baseline.attempts,
      lagged: baseline.lagged || seeked.lagged || zoomed.lagged || panned.lagged,
      blocks: baseChecks.painted,
      classified: baseChecks.checked,
      seek: target / fps,
      seekCoverage: seeked.metrics.coverage,
      checks: {
        seek: seekChecks.checked,
        zoom: zoomChecks.checked,
        pan: panChecks.checked,
        resize: resizeChecks.checked,
      },
      zoomScale: Number((zoomedView.scale / baseView.scale).toFixed(3)),
      panPixels: [
        Number((pannedView.originX - zoomedView.originX).toFixed(2)),
        Number((pannedView.originY - zoomedView.originY).toFixed(2)),
      ],
      resize: [resizedView.width, resizedView.height],
      mirrorDrift: Number(drift.toFixed(4)),
    });
    await context.close();
  }

  // 7. High DPI: the same CSS frame at ratio 1 and 2, compared in CSS pixels.
  const [one, two] = report;
  assert.ok(one && two, "both device pixel ratios ran");
  assert.equal(one.baseline.width * 2, two.baseline.width, "backing doubles at 2x");
  console.log(
    `webgpu viewport: ${report
      .map(
        (entry) =>
          `${entry.dpr} ratio=${entry.baseline.ratio} backing=${entry.baseline.width}x${entry.baseline.height} ` +
          `coverage=${entry.coverage} blocks=${entry.blocks}/${entry.classified} ` +
          `zoom=${entry.zoomScale}x pan=${entry.panPixels.join(",")} resize=${entry.resize.join("x")} ` +
          `seek=${entry.seek}s mirrorDrift=${entry.mirrorDrift} captureFrames=${entry.lagFrames} lagged=${entry.lagged}`,
      )
      .join("; ")}`,
  );
} finally {
  await browser?.close();
  server.close();
}
