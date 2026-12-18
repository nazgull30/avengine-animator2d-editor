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
    // `toDataURL` snapshots the canvas's current presented image in the page,
    // while a Playwright screenshot goes through the compositor and can lag a
    // present. The element box still supplies the CSS size for probes.
    const text = await canvas.evaluate((element) => element.toDataURL("image/png"));
    const metrics = paintMetrics(
      decodePng(Buffer.from(text.slice(text.indexOf(",") + 1), "base64")),
    );
    const key = JSON.stringify([metrics.bbox, metrics.grid]);
    if (previous === key && metrics.coverage > 0) {
      return { metrics, attempts: attempts + 1, lagged };
    }
    if (previous !== undefined) lagged = true;
    previous = key;
  }
  assert.fail(`the WebGPU canvas never settled on a painted frame after ${attempts} captures`);
}

/** Painted-block drift between two text metrics; 0 is identical. */
function gridDrift(left, right) {
  return left.grid.reduce(
    (sum, value, index) => sum + Math.abs(value - right.grid[index]),
    0,
  );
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
      let representative = null;
      let best = 0;
      for (const dy of [0, 1]) {
        for (const dx of [0, 1]) {
          const index = (row * 2 + dy) * 16 + column * 2 + dx;
          const cell = metrics.cells[index];
          count += cell.count;
          if (cell.count > best && cell.representative) {
            best = cell.count;
            representative = cell.representative;
          }
        }
      }
      total = (width / 8) * (height / 8);
      probes.push({
        at: `${row},${column}`,
        fraction: total ? count / total : 0,
        x: representative ? representative[0] : (column + 0.5) * (width / 8),
        y: representative ? representative[1] : (row + 0.5) * (height / 8),
      });
    }
  }
  return probes;
}

async function checkAlignment(page, host, canvas, metrics, label) {
  // A presenting canvas can screenshot an older frame than the stage's own
  // receipts describe. Retry a mismatching capture after a fresh paint instead
  // of sleeping; only a stable mismatch is a real alignment failure.
  let last = "";
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await canvas.waitFor({ state: "visible" });
    await syncStage(page, host);
    metrics = (await stableCapture(canvas, page)).metrics;
    const box = await canvas.boundingBox();
    const factor = metrics.width ? box.width / metrics.width : 1;
    const probes = probesFrom(metrics, metrics.width, metrics.height).map((probe) => ({
      ...probe,
      x: probe.x * factor,
      y: probe.y * factor,
    }));
    const picks = await hitMap(page, host, canvas, probes);
    const missInfo = probes.map((probe, at) => [probe, picks[at]]).find(([probe, pick]) => probe.fraction > 0.03 && !pick.bone);
    let checked = 0;
    let painted = 0;
    let empties = 0;
    last = "";
    const bounds = metrics.bbox;
    for (let at = 0; at < probes.length; at += 1) {
      const probe = probes[at];
      if (probe.fraction > 0.03) {
        checked += 1;
        painted += 1;
        if (!picks[at].bone) {
          last =
            `${label}: painted block ${probe.at} picks nothing ` +
            `(world ${JSON.stringify(picks[at].world)}, painted ${probe.fraction.toFixed(3)}, ` +
            `extent ${JSON.stringify(await host.getAttribute("data-pick"))})`;
          break;
        }
      } else if (
        probe.fraction === 0 &&
        bounds &&
        (probe.x < bounds[0] - 4 ||
          probe.x > bounds[2] + 4 ||
          probe.y < bounds[1] - 4 ||
          probe.y > bounds[3] + 4)
      ) {
        // Outside the painted extent a click must pick nothing. Near the
        // silhouette a dark painted area can fall below the colour threshold,
        // so those cells are not used as negative evidence.
        checked += 1;
        empties += 1;
        if (picks[at].bone) {
          last = `${label}: empty block ${probe.at} picked ${picks[at].bone}`;
          break;
        }
      }
    }
    if (last) {
      const chars = " .:-=+*#%@";
      console.log("frame", label, attempt, metrics.coverage, JSON.stringify(metrics.bbox));
      for (let row = 0; row < 16; row += 1) {
        let line = "";
        for (let col = 0; col < 16; col += 1) {
          const v = metrics.grid[row * 16 + col];
          line += chars[Math.min(9, Math.floor(v * 10))];
        }
        console.log(line);
      }
    }
    if (last && attempt < 2) continue;
    assert.equal(last, "", last);
    assert.ok(checked >= 20, `${label}: enough classified blocks (${checked})`);
    assert.ok(painted > 0, `${label}: the frame is painted`);
    assert.ok(empties >= 4, `${label}: enough empty blocks (${empties})`);
    return { checked, painted, attempts: attempt + 1 };
  }
  assert.equal(last, "", last);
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
  await ruler.focus();
  await ruler.press("Home");
  for (let step = 0; step < Math.min(frame, total - 1); step += 1) {
    await ruler.press("ArrowRight");
  }
  await settle(page);
  assert.equal(
    Number(await ruler.getAttribute("aria-valuenow")),
    Math.min(frame, total - 1),
    "the frame mirror moves to the requested frame",
  );
  return Number(await ruler.getAttribute("aria-valuenow"));
}

async function openStage(page) {
  await page.goto(entry);
  await page.locator(".stage canvas").first().waitFor();
  await page.getByRole("button", { name: "Animate", exact: true }).first().click();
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
  return canvas;
}

const readView = async (host) => JSON.parse(await host.getAttribute("data-view"));

/**
 * Wait for a paint newer than `since` whose view receipt then stays put.
 *
 * A camera refit does not paint synchronously, so a screenshot or a pointer
 * position taken before that paint would describe the previous camera. This
 * uses the stage's own paint counter instead of a fixed sleep.
 */
async function syncStage(page, host) {
  const since = Number((await host.getAttribute("data-paints")) ?? 0);
  let view = null;
  let stable = 0;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    await settle(page);
    const paints = Number((await host.getAttribute("data-paints")) ?? 0);
    const next = await host.getAttribute("data-view");
    stable = next === view ? stable + 1 : 0;
    // A camera change paints; an idempotent Fit keeps the same camera and is
    // current after the existing frame has stayed put for several attempts.
    if (next !== null && ((paints > since && stable >= 1) || stable >= 6)) {
      return JSON.parse(next);
    }
    view = next;
  }
  assert.fail("the WebGPU stage did not settle after the view change");
}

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

    // 1b. The shared overlay canvas draws the live skeleton over the Rust
    //     frame, at the same camera and device pixel ratio. Its handle targets
    //     are positioned by the same projection, so a pointer lands on the
    //     painted gizmo rather than beside it.
    const overlay = page.locator(".stageOverlays");
    const overlayMetrics = await overlay.evaluate((el) => {
      const surface = el.querySelector("canvas");
      const context = surface.getContext("2d");
      const pixels = context.getImageData(0, 0, surface.width, surface.height).data;
      let painted = 0,
        minX = surface.width,
        minY = surface.height,
        maxX = -1,
        maxY = -1;
      for (let y = 0; y < surface.height; y += 1)
        for (let x = 0; x < surface.width; x += 1)
          if (pixels[(y * surface.width + x) * 4 + 3]) {
            painted += 1;
            minX = Math.min(minX, x);
            minY = Math.min(minY, y);
            maxX = Math.max(maxX, x);
            maxY = Math.max(maxY, y);
          }
      const grip = el.querySelector(".overlayHandle");
      let gripPainted = 0;
      if (grip) {
        const box = grip.getBoundingClientRect(),
          base = surface.getBoundingClientRect();
        const cx = ((box.left + box.width / 2 - base.left) / base.width) * surface.width;
        const cy = ((box.top + box.height / 2 - base.top) / base.height) * surface.height;
        for (let dy = -12; dy <= 12; dy += 1)
          for (let dx = -12; dx <= 12; dx += 1) {
            const x = Math.round(cx + dx),
              y = Math.round(cy + dy);
            if (x < 0 || y < 0 || x >= surface.width || y >= surface.height) continue;
            if (pixels[(y * surface.width + x) * 4 + 3]) gripPainted += 1;
          }
      }
      return {
        primitives: Number(el.dataset.primitives),
        ratio: Number(el.dataset.ratio),
        scale: Number(el.dataset.scale),
        css: [el.clientWidth, el.clientHeight],
        backing: [surface.width, surface.height],
        painted,
        bbox: [minX, minY, maxX, maxY],
        grips: el.querySelectorAll(".overlayHandle").length,
        gripPainted,
      };
    });
    assert.ok(overlayMetrics.primitives > 0, `${dpr} overlays carry primitives`);
    assert.ok(overlayMetrics.painted > 0, `${dpr} overlay pixels are painted`);
    assert.equal(overlayMetrics.ratio, deviceScaleFactor, `${dpr} overlay ratio`);
    assert.deepEqual(
      overlayMetrics.backing,
      [
        Math.round(overlayMetrics.css[0] * deviceScaleFactor),
        Math.round(overlayMetrics.css[1] * deviceScaleFactor),
      ],
      `${dpr} overlay backing follows the pane`,
    );
    assert.ok(
      Math.abs(overlayMetrics.scale - baseView.scale) < 1e-6,
      `${dpr} overlay scale equals the stage scale`,
    );
    // 1c. A gizmo drag previews the draft document through the Rust stage
    //     before the pointer is released, commits exactly one revision, and
    //     Escape or one Undo restores the original pose and revision.
    if (overlayMetrics.grips > 0) {
      assert.ok(
        overlayMetrics.gripPainted > 0,
        `${dpr} a gizmo handle target sits on painted overlay pixels`,
      );
      const autoKey = page.getByRole("button", { name: /Auto Key/ });
      if (
        (await autoKey.count()) &&
        (await autoKey.getAttribute("aria-pressed")) !== "true"
      )
        await autoKey.click();
      const targetGrip = page
        .locator('.overlayHandle.target:not([aria-disabled="true"])')
        .first();
      const grip = (await targetGrip.count())
        ? targetGrip
        : page.locator('.overlayHandle:not([aria-disabled="true"])').first();
      assert.ok(await grip.count(), `${dpr} an enabled gizmo handle is present`);
      const handleId = await grip.getAttribute("data-handle");
      const revisionBefore = Number(await host.getAttribute("data-revision"));
      const gripBox = await grip.boundingBox();
      const center = [
        gripBox.x + gripBox.width / 2,
        gripBox.y + gripBox.height / 2,
      ];
      await page.mouse.move(center[0], center[1]);
      await page.mouse.down();
      await page.mouse.move(center[0] + 28, center[1] - 20, { steps: 4 });
      await page.waitForFunction(
        () =>
          document.querySelector('[data-renderer="webgpu"]')?.dataset.draft === "1",
        undefined,
        { timeout: 10_000 },
      );
      assert.equal(
        Number(await host.getAttribute("data-revision")),
        revisionBefore,
        `${dpr} a live drag keeps the committed revision`,
      );
      const liveFrame = await stableCapture(canvas, page);
      assert.ok(
        gridDrift(baseline.metrics, liveFrame.metrics) > 4,
        `${dpr} the Rust artwork follows the live drag before release (${gridDrift(baseline.metrics, liveFrame.metrics).toFixed(2)})`,
      );
      const liveGripPainted = await overlay.evaluate((el, id) => {
        const surface = el.querySelector("canvas");
        const pixels = surface
          .getContext("2d")
          .getImageData(0, 0, surface.width, surface.height).data;
        const button = el.querySelector(`[data-handle="${id}"]`);
        if (!button) return 0;
        const box = button.getBoundingClientRect(),
          base = surface.getBoundingClientRect();
        const cx = ((box.left + box.width / 2 - base.left) / base.width) * surface.width;
        const cy = ((box.top + box.height / 2 - base.top) / base.height) * surface.height;
        let painted = 0;
        for (let dy = -12; dy <= 12; dy += 1)
          for (let dx = -12; dx <= 12; dx += 1) {
            const x = Math.round(cx + dx),
              y = Math.round(cy + dy);
            if (x < 0 || y < 0 || x >= surface.width || y >= surface.height) continue;
            if (pixels[(y * surface.width + x) * 4 + 3]) painted += 1;
          }
        return painted;
      }, handleId);
      assert.ok(
        liveGripPainted > 0,
        `${dpr} the dragged handle stays on painted overlay pixels`,
      );
      await page.mouse.up();
      await page.waitForFunction(
        (revision) =>
          Number(
            document.querySelector('[data-renderer="webgpu"]')?.dataset.revision,
          ) === revision &&
          document.querySelector('[data-renderer="webgpu"]')?.dataset.draft === "0",
        revisionBefore + 1,
        { timeout: 10_000 },
      );
      const committed = await stableCapture(canvas, page);
      assert.ok(
        gridDrift(liveFrame.metrics, committed.metrics) < 2,
        `${dpr} release keeps the previewed pose`,
      );
      const committedRevision = Number(await host.getAttribute("data-revision"));
      await page.locator('.toolbar button[aria-label="Undo"]').first().click();
      await page.waitForFunction(
        (revision) =>
          Number(
            document.querySelector('[data-renderer="webgpu"]')?.dataset.revision,
          ) > revision,
        committedRevision,
        { timeout: 10_000 },
      );
      assert.equal(
        Number(await host.getAttribute("data-revision")),
        committedRevision + 1,
        `${dpr} one Undo advances the history once`,
      );
      const undone = await stableCapture(canvas, page);
      assert.ok(
        gridDrift(baseline.metrics, undone.metrics) < 1,
        `${dpr} one undo restores the original pose (${gridDrift(baseline.metrics, undone.metrics).toFixed(2)})`,
      );
      // A second gesture cancelled with Escape must leave pose and revision alone.
      const cancelRevision = Number(await host.getAttribute("data-revision"));
      const cancelBox = await grip.boundingBox();
      await page.mouse.move(
        cancelBox.x + cancelBox.width / 2,
        cancelBox.y + cancelBox.height / 2,
      );
      await page.mouse.down();
      await page.mouse.move(
        cancelBox.x + cancelBox.width / 2 + 24,
        cancelBox.y + cancelBox.height / 2 - 16,
        { steps: 3 },
      );
      await page.waitForFunction(
        () =>
          document.querySelector('[data-renderer="webgpu"]')?.dataset.draft === "1",
        undefined,
        { timeout: 10_000 },
      );
      await page.keyboard.press("Escape");
      await page.mouse.up();
      await page.mouse.move(5, 5);
      await page.waitForFunction(
        () => !document.querySelector(".stageOverlays")?.dataset.hint,
        undefined,
        { timeout: 5_000 },
      );
      assert.equal(
        Number(await host.getAttribute("data-revision")),
        cancelRevision,
        `${dpr} Escape keeps the committed revision`,
      );
      const cancelled = await stableCapture(canvas, page);
      assert.ok(
        gridDrift(baseline.metrics, cancelled.metrics) < 1,
        `${dpr} Escape restores the original pose`,
      );
      // Overlays live on their own canvas: hiding them cannot change a
      // captured artwork frame, so a clean capture never carries gizmos.
      await overlay.evaluate((el) => (el.style.display = "none"));
      const cleanCapture = await stableCapture(canvas, page);
      await overlay.evaluate((el) => (el.style.display = ""));
      assert.ok(
        gridDrift(cancelled.metrics, cleanCapture.metrics) < 0.5,
        `${dpr} artwork captures carry no overlays (${gridDrift(cancelled.metrics, cleanCapture.metrics).toFixed(2)})`,
      );
    }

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
    await page.getByRole("button", { name: "Preview", exact: true }).click();
    await page.getByRole("button", { name: "Angle", exact: true }).click();
    await page.locator(".anglePanel").waitFor();
    await settle(page);
    const plainMirror = await stableCapture(canvas, page);
    const plainView = await readView(host);
    await page.getByRole("button", { name: "Mirror", exact: true }).click();
    await settle(page);
    const mirrorView = await readView(host);
    assert.equal(mirrorView.mirrored, true, "the preview is mirrored");
    assert.equal(mirrorView.pivotX, plainView.pivotX, "mirror keeps the pan position");
    assert.equal(mirrorView.pivotY, plainView.pivotY, "mirror keeps the pan position");
    assert.equal(mirrorView.unit, plainView.unit, "mirror keeps the zoom");
    const mirrored = await stableCapture(canvas, page);
    assert.ok(plainMirror.metrics.bbox && mirrored.metrics.bbox, "both frames painted");
    const axis = plainView.pivotX; // metrics are in device pixels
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
        Math.abs(mirroredBox[edge] - expected[edge]) <= 2 * deviceScaleFactor,
        `${dpr} mirror bbox edge ${edge}: ${mirroredBox[edge]} vs ${expected[edge]}`,
      );
    }
    assert.ok(
      Math.abs(mirrored.metrics.coverage - plainMirror.metrics.coverage) <=
        Math.max(8, plainMirror.metrics.coverage * 0.01),
      `${dpr} mirror keeps the painted coverage ${plainMirror.metrics.coverage} / ${mirrored.metrics.coverage}`,
    );
    await page.getByRole("button", { name: "Mirror", exact: true }).click();
    await settle(page);
    const restored = await stableCapture(canvas, page);
    assert.equal((await readView(host)).mirrored, false, "the mirror toggles back");
    const restoreDrift = plainMirror.metrics.grid.reduce(
      (sum, value, index) => sum + Math.abs(value - restored.metrics.grid[index]),
      0,
    );
    assert.ok(restoreDrift < 0.5, `${dpr} unmirror restores the frame (${restoreDrift.toFixed(3)})`);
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
      overlay: {
        primitives: overlayMetrics.primitives,
        painted: overlayMetrics.painted,
        ratio: overlayMetrics.ratio,
        grips: overlayMetrics.grips,
        gripPainted: overlayMetrics.gripPainted,
      },
    });
    await context.close();
  }

  // 7. High DPI: the same CSS frame at ratio 1 and 2, compared in CSS pixels.
  const [one, two] = report;
  assert.ok(one && two, "both device pixel ratios ran");
  assert.equal(one.baseline.width * 2, two.baseline.width, "backing doubles at 2x");
  // Each ratio picks against its own painted frame; the backing store doubles
  // while the CSS pane stays fixed, which is the high DPI contract.
  for (const entry of report) {
    assert.equal(entry.baseline.ratio, Number(entry.dpr.slice(3)), "ratio per run");
    assert.ok(entry.blocks > 0, `${entry.dpr} painted blocks classify`);
  }
  assert.ok(
    Math.abs(one.coverage - two.coverage / 4) <=
      Math.max(60, one.coverage * 0.03),
    `high DPI CSS coverage: ${one.coverage} vs ${(two.coverage / 4).toFixed(1)}`,
  );
  console.log(
    `webgpu viewport: ${report
      .map(
        (entry) =>
          `${entry.dpr} ratio=${entry.baseline.ratio} backing=${entry.baseline.width}x${entry.baseline.height} ` +
          `coverage=${entry.coverage} blocks=${entry.blocks}/${entry.classified} ` +
          `zoom=${entry.zoomScale}x pan=${entry.panPixels.join(",")} resize=${entry.resize.join("x")} ` +
          `seek=${entry.seek}s captureFrames=${entry.lagFrames} lagged=${entry.lagged} ` +
          `overlay=${entry.overlay.primitives}p/${entry.overlay.painted}px grips=${entry.overlay.grips}/${entry.overlay.gripPainted}`,
      )
      .join("; ")}`,
  );
} finally {
  await browser?.close();
  server.close();
}
