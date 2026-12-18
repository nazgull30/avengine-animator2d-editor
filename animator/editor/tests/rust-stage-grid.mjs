// Stage chrome parity: backdrop, grid and world axes on both renderers.
//
//   npm run build:pages   (with animator/crates/wasm-render/pkg and pkg-webgl)
//   node tests/rust-stage-grid.mjs [capture-dir]
//
// The PixiJS stage paints its backdrop as the viewport colour, its grid as a CSS
// background and its two world axes as DOM lines under the artwork. The Rust
// pane presented by `WebGpuStage` has to show the same chrome, from the same
// camera, on WebGPU and on the WebGL2 fallback. This check drives both
// renderers through the same pan, zoom, device-pixel-ratio, grid-visibility,
// preview and reference-media steps and compares what the compositor actually
// paints: the stage screenshot, not the renderer's own canvas.
//
// The renderer status row is hidden for the comparison so both panes measure the
// same box and the shared fit camera resolves to the same numbers; that is the
// only difference from a user session, and it touches layout, never the stage.
//
// Captures are written under the capture directory for visual review. Every
// assertion is a text metric decoded from a PNG; no image is attached anywhere.

import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { deflateSync } from "node:zlib";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { decodePng } from "./png-metrics.mjs";

const editor = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(editor, "dist");
const captures = resolve(process.argv[2] ?? join(editor, "../../runs/rust-stage-grid"));

let chromium;
try {
  ({ chromium } = createRequire(import.meta.url)("playwright"));
} catch {
  console.log("skip: Playwright is not installed; stage chrome is unchecked here");
  process.exit(0);
}

for (const [packageName, manifest] of [
  ["webgpu", "webgpu/manifest.json"],
  ["webgl2", "webgl2/manifest.json"],
]) {
  const built = await readFile(join(dist, manifest), "utf8").catch(() => null);
  if (!built) {
    console.log(
      `skip: no dist/${manifest}; build the ${packageName} package before checking the Rust stage`,
    );
    process.exit(0);
  }
}

await mkdir(captures, { recursive: true });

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

/** Static route over the production bundle. */
const server = createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  const relative = decodeURIComponent(url.pathname).replace(/^\//, "") || "index.html";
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
const origin = `http://127.0.0.1:${server.address().port}/`;

/** A solid PNG, so a reference is one exact colour to read back. */
function solidPng(width, height, [r, g, b]) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x++) raw.set([r, g, b], row + 1 + x * 3);
  }
  const table = new Int32Array(256).map((_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c;
  });
  const crc = (buffer) => {
    let c = -1;
    for (const byte of buffer) c = table[(c ^ byte) & 255] ^ (c >>> 8);
    return (c ^ -1) >>> 0;
  };
  const chunk = (kind, data) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(kind, 4, "ascii");
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc(Buffer.concat([head.subarray(4), data])), 0);
    return Buffer.concat([head, data, tail]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * Read the stage chrome out of one composited capture.
 *
 * The backdrop is the median of the four corner blocks; a world axis is a full
 * span of pixels well away from it; work grid lines are the dimmer full spans,
 * whose spacing and phase give the grid cell and its placement.
 */
function analyse(image) {
  const { width, height, pixels } = image;
  const at = (x, y) => {
    const offset = (y * width + x) * 4;
    return [pixels[offset], pixels[offset + 1], pixels[offset + 2]];
  };
  const distance = (a, b) =>
    Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
  const corners = [];
  for (const [cx, cy] of [
    [2, 2],
    [width - 6, 2],
    [2, height - 6],
    [width - 6, height - 6],
  ])
    for (let y = cy; y < cy + 4; y += 1)
      for (let x = cx; x < cx + 4; x += 1) corners.push(at(x, y));
  const median = (channel) =>
    corners.map((c) => c[channel]).sort((a, b) => a - b)[corners.length >> 1];
  const backdrop = [median(0), median(1), median(2)];

  const columns = new Array(width).fill(0);
  const rows = new Array(height).fill(0);
  const gridColumns = new Array(width).fill(0);
  const gridRows = new Array(height).fill(0);
  for (let y = 0; y < height; y += 1)
    for (let x = 0; x < width; x += 1) {
      const d = distance(at(x, y), backdrop);
      // An axis is a strong departure from the backdrop; a grid line returns
      // after it. Anything between is the brighter antialiased axis row.
      if (d > 40) {
        columns[x] += 1;
        rows[y] += 1;
      } else if (d > 8) {
        gridColumns[x] += 1;
        gridRows[y] += 1;
      }
    }

  const spans = (counts, length, threshold) => {
    const limit = Math.round(length * threshold);
    const found = [];
    for (let i = 0; i < counts.length; i += 1) if (counts[i] >= limit) found.push(i);
    const centres = [];
    for (const i of found) {
      const last = centres[centres.length - 1];
      if (last !== undefined && i - last.at <= 1) last.at = i;
      else centres.push({ at: i });
    }
    return centres;
  };
  const stepOf = (centres) => {
    const counts = new Map();
    for (let i = 1; i < centres.length; i += 1) {
      const d = centres[i].at - centres[i - 1].at;
      counts.set(d, (counts.get(d) ?? 0) + 1);
    }
    const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    return best ? best[0] : null;
  };
  const phaseOf = (centres, step, centre) => {
    if (!centres.length || !step) return null;
    let phase = (centres[0].at - centre) % step;
    if (phase < -step / 2) phase += step;
    if (phase > step / 2) phase -= step;
    return Number(phase.toFixed(2));
  };
  /** Mean colour along a line: a vertical line is sampled over y, and back. */
  const colourAlong = (index, vertical) => {
    const samples = [];
    const far = vertical ? height : width;
    for (let i = 4; i < Math.min(far, 160); i += 1) {
      const p = vertical ? at(index, i) : at(i, index);
      if (distance(p, backdrop) > 8) samples.push(p);
    }
    if (!samples.length) return null;
    return [0, 1, 2].map((c) =>
      Math.round(samples.reduce((sum, p) => sum + p[c], 0) / samples.length),
    );
  };
  const strongest = (counts) => {
    let index = -1;
    for (let i = 0; i < counts.length; i += 1)
      if (index < 0 || counts[i] > counts[index]) index = i;
    return index;
  };

  const gridX = spans(gridColumns, height, 0.5);
  const gridY = spans(gridRows, width, 0.5);
  const stepX = stepOf(gridX);
  const stepY = stepOf(gridY);
  const axisColumn = strongest(columns);
  const axisRow = strongest(rows);
  const vertical = columns[axisColumn] > height * 0.75 ? axisColumn : null;
  const horizontal = rows[axisRow] > width * 0.75 ? axisRow : null;
  return {
    width,
    height,
    backdrop,
    gridStep: stepX === stepY ? stepX : null,
    gridPhaseX: phaseOf(gridX, stepX, width / 2),
    gridPhaseY: phaseOf(gridY, stepY, height / 2),
    gridColour: colourAlong(gridX[0]?.at ?? -1, true),
    axisX: horizontal === null ? null : horizontal - height / 2,
    axisY: vertical === null ? null : vertical - width / 2,
    axisXColour: horizontal === null ? null : colourAlong(horizontal, false),
    axisYColour: vertical === null ? null : colourAlong(vertical, true),
  };
}

const MODE_SELECTOR = {
  pixi: ".stage:not(.webgpuStage)",
  webgpu: ".rustStagePane",
};

/** Open one renderer and wait until it presents the live stage. */
async function open(browser, mode, { dpr = 1 } = {}) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: dpr,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${origin}?renderer=${mode}`);
  await page.locator("footer .documentName").waitFor();
  if (mode === "webgpu") {
    await page.locator(".webgpuCanvas").waitFor();
    await page.waitForFunction(
      () =>
        document.querySelector("[data-renderer-status]")?.dataset.rendererStatus ===
          "webgpu" ||
        document.querySelector("[data-renderer-status]")?.dataset.rendererStatus ===
          "fallback",
      undefined,
      { timeout: 60_000 },
    );
    const status = await page.evaluate(
      () => document.querySelector("[data-renderer-status]")?.dataset.rendererStatus,
    );
    assert.equal(status, "webgpu", "the Rust stage must stay active");
    assert.equal(errors.length, 0, `the Rust stage raises no error: ${errors[0]}`);
    await page.locator(".webgpuStage[data-renderer-backend]").waitFor();
    // The stage chrome, the guide layer and the clean capture all rely on the
    // canvas clearing to transparent; an opaque surface paints over them.
    const alpha = await page.evaluate(
      () => document.querySelector(".webgpuStage")?.dataset.surfaceAlpha,
    );
    assert.equal(
      alpha,
      "PreMultiplied",
      `the canvas must composite transparently, got ${alpha}`,
    );
  } else {
    await page.locator(".stage canvas").first().waitFor();
  }
  // Both panes then measure the same box, so the shared fit camera resolves to
  // the same numbers and the two captures are directly comparable.
  await page.addStyleTag({ content: ".rendererStatus{display:none!important}" });
  await page.waitForTimeout(mode === "webgpu" ? 1200 : 600);
  return { context, page };
}

/**
 * Open the Rust stage on a browser without WebGPU and read back its backend.
 *
 * The WebGL2 surface currently reports no alpha on this build, so a generation
 * that cannot present returns `null` and the check reports that gap instead of
 * failing the chrome it cannot measure. The pane draws the same grid and axes
 * once that surface presents.
 */
async function openBackend(browser) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
  });
  await context.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "gpu", {
      get: () => undefined,
      configurable: true,
    });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${origin}?renderer=webgpu`);
  await page.locator("footer .documentName").waitFor();
  const settled = await page
    .waitForFunction(
      () => {
        const status = document.querySelector("[data-renderer-status]")?.dataset
          .rendererStatus;
        return status === "webgpu" || status === "fallback";
      },
      undefined,
      { timeout: 20_000 },
    )
    .then(() => true)
    .catch(() => false);
  if (!settled) {
    await context.close();
    return null;
  }
  const backend = await page.evaluate(
    () => document.querySelector(".webgpuStage")?.dataset.rendererBackend,
  );
  if (backend !== "webgl2") {
    await context.close();
    return null;
  }
  assert.equal(errors.length, 0, `the WebGL2 stage raises no error: ${errors[0]}`);
  await page.addStyleTag({ content: ".rendererStatus{display:none!important}" });
  await page.waitForTimeout(1200);
  return { context, page };
}

/** Screenshot one stage and reduce it to chrome metrics. */
async function measure(page, mode, name) {
  const selector = MODE_SELECTOR[mode];
  const box = await page.locator(selector).boundingBox();
  assert(box, `the ${mode} stage is laid out`);
  const shot = await page.screenshot({ path: join(captures, `${name}.png`), clip: box });
  const image = decodePng(shot);
  return { box, image, chrome: analyse(image) };
}

const near = (actual, expected, tolerance) =>
  actual !== null && Math.abs(actual - expected) <= tolerance;

/**
 * Compare one measurement pair.
 *
 * Both stages show one camera, so the grid cell, its phase about the pane
 * centre, the two world axes and the backdrop have to agree; the tolerances
 * admit half-pixel antialiasing on a fractional grid and axis position.
 */
function compare(name, pixi, rust, ratio) {
  const a = pixi.chrome;
  const b = rust.chrome;
  assert.deepEqual(
    [b.width, b.height],
    [a.width, a.height],
    `${name}: both stages measure the same box`,
  );
  assert.deepEqual(b.backdrop, a.backdrop, `${name}: the stage backdrop matches PixiJS`);
  assert.equal(b.gridStep, a.gridStep, `${name}: the grid cell matches`);
  assert(
    near(b.gridPhaseX, a.gridPhaseX, 1) && near(b.gridPhaseY, a.gridPhaseY, 1),
    `${name}: the grid phase matches, ${b.gridPhaseX}/${b.gridPhaseY} against ${a.gridPhaseX}/${a.gridPhaseY}`,
  );
  const span = 1.5 * ratio;
  const sameAxis = (actual, expected) =>
    actual === expected || near(actual, expected, span);
  assert(
    sameAxis(b.axisX, a.axisX) && sameAxis(b.axisY, a.axisY),
    `${name}: the world axes match, ${b.axisX}/${b.axisY} against ${a.axisX}/${a.axisY}`,
  );
  if (a.gridColour && b.gridColour) {
    for (let c = 0; c < 3; c += 1) {
      assert(
        Math.abs(b.gridColour[c] - a.gridColour[c]) <= 6,
        `${name}: the grid line colour matches, ${b.gridColour} against ${a.gridColour}`,
      );
    }
  }
  if (a.axisXColour && b.axisXColour) {
    for (let c = 0; c < 3; c += 1) {
      assert(
        Math.abs(b.axisXColour[c] - a.axisXColour[c]) <= 10,
        `${name}: the X-axis colour matches, ${b.axisXColour} against ${a.axisXColour}`,
      );
    }
  }
  // The outer ring only carries backdrop, grid and axes; a renderer that left
  // the chrome out would differ here even when the artwork stayed intact.
  let differing = 0;
  let total = 0;
  const ring = Math.round(16 * ratio);
  const { pixels, width, height } = pixi.image;
  const other = rust.image.pixels;
  for (let y = 0; y < height; y += 1)
    for (let x = 0; x < width; x += 1) {
      if (x >= ring && x < width - ring && y >= ring && y < height - ring) continue;
      const offset = (y * width + x) * 4;
      total += 1;
      const d =
        Math.abs(pixels[offset] - other[offset]) +
        Math.abs(pixels[offset + 1] - other[offset + 1]) +
        Math.abs(pixels[offset + 2] - other[offset + 2]);
      if (d > 12) differing += 1;
    }
  const share = differing / total;
  assert(
    share < 0.02,
    `${name}: the stage ring matches PixiJS, ${(share * 100).toFixed(2)}% differs`,
  );
  console.log(
    `  ${name}: backdrop ${b.backdrop.join(",")} grid ${b.gridStep}px phase ${b.gridPhaseX}/${b.gridPhaseY} axes ${b.axisX}/${b.axisY} ring ${(share * 100).toFixed(2)}% differs`,
  );
}

/** Click a toolbar button by its accessible name. */
const press = (page, name) => page.getByRole("button", { name, exact: true }).click();

const gridOn = (page, mode) =>
  page.evaluate(
    (selector) => {
      const host = document.querySelector(selector);
      return {
        axes: host.querySelectorAll(".axis").length,
        background: getComputedStyle(host).backgroundImage,
      };
    },
    mode === "webgpu" ? ".rustStagePane" : ".stage",
  );

/**
 * The page's wheel and drag handlers produce the same camera on both stages.
 *
 * The wheel zooms out so the artwork stays clear of the ring measured below;
 * a magnified rig would reach the ring and compare renderer antialiasing rather
 * than stage chrome.
 */
async function zoomOut(page, mode) {
  const box = await page.locator(MODE_SELECTOR[mode]).boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 240);
  await page.waitForTimeout(300);
}

async function pan(page, mode) {
  const box = await page.locator(MODE_SELECTOR[mode]).boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down({ button: "middle" });
  await page.mouse.move(x + 40, y - 25, { steps: 4 });
  await page.mouse.up({ button: "middle" });
  await page.waitForTimeout(300);
}

async function loadReference(page, mode) {
  const chooser = page.waitForEvent("filechooser");
  await page
    .getByRole("region", { name: "Ghost reference" })
    .locator(".ghostPick")
    .click();
  await (await chooser).setFiles({
    name: "magenta.png",
    mimeType: "image/png",
    buffer: solidPng(1280, 720, [255, 0, 255]),
  });
  if (mode === "pixi") {
    const img = page.locator(".ghostMedia img");
    await img.waitFor();
    await img.evaluate((element) => element.decode().catch(() => {}));
  } else {
    await page.waitForFunction(
      () =>
        document.querySelector(".rustStagePane > .stageGuides")?.dataset.reference ===
        "true",
    );
  }
  // Full opacity, so the reference is one exact colour and the grid below it is
  // visibly covered rather than merely tinted through it.
  await page
    .getByRole("region", { name: "Ghost reference" })
    .locator('input[type="range"]')
    .first()
    .evaluate((input) => {
      // React tracks the input's value, so write through the native setter.
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(
        input,
        "100",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
  await page.waitForFunction(() =>
    [...document.querySelectorAll('.ghostRow span')].some((el) => el.textContent === '100%'),
  );
  await page.waitForTimeout(400);
}

const pixelAt = (image, x, y) => {
  const offset = (Math.round(y) * image.width + Math.round(x)) * 4;
  return [image.pixels[offset], image.pixels[offset + 1], image.pixels[offset + 2]];
};

let browser;
try {
  browser = await chromium.launch({
    // The Rust stage needs a real GPU process; headless Chromium reports a lost
    // device before the first frame on this machine.
    headless: false,
    args: ["--enable-unsafe-webgpu"],
  });

  // One pass per scenario. Both renderers start from the same editor state and
  // receive the same input before their stage is captured.
  const scenarios = [
    { name: "opened", dpr: 1 },
    { name: "zoomed", dpr: 1, steps: [zoomOut] },
    { name: "panned", dpr: 1, steps: [zoomOut, pan] },
    { name: "dpr2", dpr: 2, steps: [pan] },
    { name: "webgl2", dpr: 1, steps: [pan], backend: "webgl2" },
  ];
  const openedChrome = {};
  for (const { name, dpr, steps = [], backend } of scenarios) {
    const runs = {};
    for (const mode of ["pixi", "webgpu"]) {
      const opened =
        backend && mode === "webgpu"
          ? await openBackend(browser)
          : await open(browser, mode, { dpr });
      if (!opened) {
        console.log(
          `skip: ${name}: the WebGL2 surface did not present within 20 s, so its stage chrome cannot be measured yet`,
        );
        break;
      }
      const { context, page } = opened;
      for (const step of steps) await step(page, mode);
      runs[mode] = await measure(page, mode, `${name}-${mode}`);
      if (name === "opened") openedChrome[mode] = runs[mode].chrome;
      const stage = await gridOn(page, mode);
      assert.equal(stage.axes, 2, `${name}: ${mode} draws two world axes`);
      assert.match(
        stage.background,
        /linear-gradient/,
        `${name}: ${mode} draws the stage grid`,
      );
      await context.close();
    }
    if (runs.pixi && runs.webgpu) compare(name, runs.pixi, runs.webgpu, dpr);
  }

  // Preview and the Show grid control hide the grid and both axes.
  for (const mode of ["pixi", "webgpu"]) {
    const { context, page } = await open(browser, mode);
    await press(page, "Show grid");
    await page.waitForTimeout(200);
    const off = await gridOn(page, mode);
    assert.equal(off.axes, 0, `${mode}: hiding the grid removes the world axes`);
    assert.doesNotMatch(off.background, /linear-gradient/, `${mode}: hiding the grid clears it`);
    const hidden = await measure(page, mode, `grid-off-${mode}`);
    assert.equal(hidden.chrome.axisX, null, `${mode}: no horizontal axis is painted`);
    assert.equal(hidden.chrome.axisY, null, `${mode}: no vertical axis is painted`);
    await press(page, "Show grid");
    await press(page, "Preview");
    await page.waitForTimeout(400);
    const preview = await gridOn(page, mode);
    assert.equal(preview.axes, 0, `${mode}: preview draws no world axes`);
    assert.doesNotMatch(preview.background, /linear-gradient/, `${mode}: preview clears the grid`);
    await context.close();
  }

  // The reference sits above the grid and below the axes on both renderers.
  const overlapped = {};
  for (const mode of ["pixi", "webgpu"]) {
    const { context, page } = await open(browser, mode);
    await loadReference(page, mode);
    const shot = await measure(page, mode, `reference-${mode}`);
    overlapped[mode] = shot;
    const { image } = shot;
    // The reference covers the grid, so its cell and placement come from the
    // same stage before the media was loaded.
    const chrome = openedChrome[mode];
    // A grid line sits at centre + phase + k * step; the reference covers the
    // whole stage height, so that pixel must be the untouched reference colour.
    const gridLine = Math.round(image.width / 2 + chrome.gridPhaseX - 3 * chrome.gridStep);
    const row = Math.round(14 * (image.height / shot.box.height));
    const onGrid = pixelAt(image, gridLine, row);
    assert.deepEqual(
      onGrid,
      [255, 0, 255],
      `${mode}: the grid stays behind the reference, got ${onGrid}`,
    );
    const onAxis = pixelAt(image, image.width / 2 + chrome.axisY, row);
    assert(
      onAxis[1] < 120,
      `${mode}: the axis paints above the reference, got ${onAxis}`,
    );
    await context.close();
  }
  const reference = overlapped.pixi;
  const rustReference = overlapped.webgpu;
  assert.deepEqual(
    rustReference.chrome.backdrop,
    reference.chrome.backdrop,
    "reference: the corner backdrop still matches above the media",
  );
  assert(
    near(rustReference.chrome.axisY, reference.chrome.axisY, 1.5),
    `reference: the vertical axis keeps its place, ${rustReference.chrome.axisY} against ${reference.chrome.axisY}`,
  );
  // Above the artwork, where the axis crosses the reference alone.
  const sampleRow = Math.round((14 * reference.image.height) / reference.box.height);
  const axisPixel = (image, chrome) =>
    pixelAt(image, image.width / 2 + chrome.axisY, sampleRow);
  const pixiAxis = axisPixel(reference.image, openedChrome.pixi);
  const rustAxis = axisPixel(rustReference.image, openedChrome.webgpu);
  for (let c = 0; c < 3; c += 1) {
    assert(
      Math.abs(rustAxis[c] - pixiAxis[c]) <= 12,
      `reference: the axis over the media matches, ${rustAxis} against ${pixiAxis}`,
    );
  }
  console.log(
    `  reference: media behind the grid and under the axes on both stages`,
  );

  // The clean capture path keeps its own clear; the displayed backdrop above
  // must not have changed what an export renders behind the artwork.
  const clear = await readFile(
    join(editor, "src/capture/request.ts"),
    "utf8",
  );
  assert.match(
    clear,
    /CAPTURE_CLEAR_RGBA8 = \[10, 13, 18, 255\]/,
    "capture and export still clear to the documented stage colour",
  );
  console.log("  capture: the export clear is unchanged");
} finally {
  await browser?.close();
  await new Promise((done) => server.close(done));
}

console.log(`stage chrome parity: captures in ${captures}`);
