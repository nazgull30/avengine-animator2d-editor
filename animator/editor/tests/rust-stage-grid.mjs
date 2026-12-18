// Stage chrome reference: backdrop, grid and world axes on the Rust stage.
//
//   npm run build:pages   (with animator/crates/wasm-render/pkg and pkg-webgl)
//   node tests/rust-stage-grid.mjs [capture-dir]
//
// The editor paints its backdrop, its work grid and its two world axes as DOM
// chrome under the Rust canvas: the pane carries the backdrop colour and a CSS
// grid, and the world axes are two absolutely positioned lines. This check
// drives the WebGPU stage and the WebGL2 fallback through the same pan, zoom,
// device-pixel-ratio, grid-visibility, preview and reference-media steps and
// compares what the compositor actually paints with two independent references:
//
// - the approved default stage in `tests/fixtures/stage-chrome.json`, read from
//   an accepted capture, so a white or paneless pane fails on its own;
// - the chrome the DOM declares for the current camera, so pan, zoom and device
//   scaling are checked against the shared camera rather than a second renderer.
//
// The renderer status row is hidden for the comparison so the pane measures the
// same box as the approved capture; that touches layout, never the stage.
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
const approved = JSON.parse(
  await readFile(join(editor, "tests/fixtures/stage-chrome.json"), "utf8"),
);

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
  let white = 0;
  for (let y = 0; y < height; y += 1)
    for (let x = 0; x < width; x += 1) {
      const colour = at(x, y);
      if (colour[0] === 255 && colour[1] === 255 && colour[2] === 255) white += 1;
      const d = distance(colour, backdrop);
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
    white: white / (width * height),
    gridStep: stepX === stepY ? stepX : null,
    gridPhaseX: phaseOf(gridX, stepX, width / 2),
    gridPhaseY: phaseOf(gridY, stepY, height / 2),
    gridColour: colourAlong(gridX[0]?.at ?? -1, true),
    gridLines: [gridX.length, gridY.length],
    axisX: horizontal === null ? null : horizontal - height / 2,
    axisY: vertical === null ? null : vertical - width / 2,
    axisXColour: horizontal === null ? null : colourAlong(horizontal, false),
    axisYColour: vertical === null ? null : colourAlong(vertical, true),
  };
}

/** Open the Rust stage and wait until it presents the live stage. */
async function open(browser, { dpr = 1, fallback = false } = {}) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: dpr,
  });
  if (fallback) {
    await context.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, "gpu", {
        get: () => undefined,
        configurable: true,
      });
    });
  }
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
      { timeout: 60_000 },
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
  if (backend !== (fallback ? "webgl2" : "webgpu")) {
    await context.close();
    return null;
  }
  assert.equal(errors.length, 0, `the ${backend} stage raises no error: ${errors[0]}`);
  await page.locator(".webgpuStage[data-renderer-backend]").waitFor();
  // The stage chrome, the guide layer and the clean capture all rely on the
  // canvas compositing with the surface it reports.
  const alpha = await page.evaluate(
    () => document.querySelector(".webgpuStage")?.dataset.surfaceAlpha,
  );
  assert.equal(
    alpha,
    fallback ? "Opaque" : "PreMultiplied",
    `the ${backend} canvas must composite the way its surface allows, got ${alpha}`,
  );
  // Both backends then measure the same box the approved capture was taken on,
  // so the shared fit camera resolves to the same numbers.
  await page.addStyleTag({ content: ".rendererStatus{display:none!important}" });
  await page.waitForTimeout(1200);
  return { context, page, backend };
}

/** Screenshot one stage and reduce it to chrome metrics. */
async function measure(page, name) {
  const box = await page.locator(".rustStagePane").boundingBox();
  assert(box, "the Rust stage is laid out");
  const shot = await page.screenshot({ path: join(captures, `${name}.png`), clip: box });
  const image = decodePng(shot);
  return { box, image, chrome: analyse(image) };
}

const near = (actual, expected, tolerance) =>
  actual !== null && Math.abs(actual - expected) <= tolerance;

/** A phase is one position inside a grid cell, so it compares around the cell. */
const around = (actual, expected, step, tolerance) => {
  if (actual === null || !step) return false;
  const distance = Math.abs(actual - expected) % step;
  return Math.min(distance, step - distance) <= tolerance;
};

/** Click a toolbar button by its accessible name. */
const press = (page, name) => page.getByRole("button", { name, exact: true }).click();

const chromeDom = (page) =>
  page.evaluate(() => {
    const host = document.querySelector(".rustStagePane");
    const offsetOf = (el) => {
      const match = /calc\(50%\s*([-+])\s*([\d.]+)px\)/.exec(
        el.getAttribute("style") ?? "",
      );
      return match ? Number(match[2]) * (match[1] === "-" ? -1 : 1) : NaN;
    };
    const offsets = [...host.querySelectorAll(".axis")].map(offsetOf);
    const style = getComputedStyle(host);
    return {
      axes: offsets.length,
      offsets,
      size: style.backgroundSize,
      position: style.backgroundPosition,
      background: style.backgroundImage,
    };
  });

/** The grid cell and its placement, as the pane's CSS background declares them. */
function declaredGrid(declared) {
  const step = Number.parseFloat(declared.size);
  const [x, y] = declared.position.match(/[-+]?[\d.]+px/g) ?? [];
  // A background offset places the tile origin, and the painted line sits half
  // a cell before it, so the phase folds back into one cell.
  const fold = (value) => {
    let phase = (value - step / 2) % step;
    if (phase > step / 2) phase -= step;
    if (phase < -step / 2) phase += step;
    return phase;
  };
  return {
    step,
    phaseX: fold(Number.parseFloat(x)),
    phaseY: fold(Number.parseFloat(y)),
  };
}

/**
 * The default stage against its approved capture, scaled by the device ratio.
 *
 * The backdrop is the pane colour, not the capture clear: an opaque or white
 * canvas replaces it, which is the white-artwork regression. The grid and both
 * axes are read out of the composite, so a pane that paints neither fails here.
 */
function compareApproved(name, result, dpr) {
  const { chrome, image } = result;
  assert.deepEqual(
    [image.width / dpr, image.height / dpr],
    [approved.box.width, approved.box.height],
    `${name}: the stage pane measures the approved box`,
  );
  assert.deepEqual(
    chrome.backdrop,
    approved.backdrop,
    `${name}: the stage backdrop is the approved pane colour`,
  );
  assert(
    chrome.white < 0.02,
    `${name}: the stage paints ${(chrome.white * 100).toFixed(2)}% pure white`,
  );
  const expected = approved.opened;
  assert.equal(chrome.gridStep, expected.step * dpr, `${name}: the grid cell matches`);
  assert(
    around(chrome.gridPhaseX, expected.phaseX * dpr, chrome.gridStep, 3.5) &&
      around(chrome.gridPhaseY, expected.phaseY * dpr, chrome.gridStep, 3.5),
    `${name}: the grid phase matches, ${chrome.gridPhaseX}/${chrome.gridPhaseY} against ${expected.phaseX}/${expected.phaseY}`,
  );
  assert(
    near(chrome.axisX, expected.axisX * dpr, 2.5) &&
      near(chrome.axisY, expected.axisY * dpr, 2.5),
    `${name}: both world axes are painted where the approved camera places them, ${chrome.axisX}/${chrome.axisY} against ${expected.axisX}/${expected.axisY}`,
  );
}

/**
 * The chrome the DOM declares for the current camera, against what is painted.
 *
 * This is the pan and zoom reference: the pane positions the grid and both axes
 * from the shared camera, and the composite has to follow those exact numbers.
 */
function compareDeclared(name, result, declared, dpr) {
  const { chrome } = result;
  assert.equal(declared.axes, 2, `${name}: the stage declares two world axes`);
  assert.match(declared.background, /linear-gradient/, `${name}: the stage declares the grid`);
  const grid = declaredGrid(declared);
  assert(
    near(chrome.gridStep * 1, grid.step * dpr, 1),
    `${name}: the painted grid cell matches the declared one, ${chrome.gridStep} against ${grid.step * dpr}`,
  );
  assert(
    around(chrome.gridPhaseX, grid.phaseX * dpr, chrome.gridStep, 4.5 * dpr) &&
      around(chrome.gridPhaseY, grid.phaseY * dpr, chrome.gridStep, 4.5 * dpr),
    `${name}: the painted grid phase matches the declared one, ${chrome.gridPhaseX}/${chrome.gridPhaseY} against ${grid.phaseX * dpr}/${grid.phaseY * dpr}`,
  );
  assert(
    near(chrome.axisX, declared.offsets[0] * dpr, 2.5) &&
      near(chrome.axisY, declared.offsets[1] * dpr, 2.5),
    `${name}: the painted axes match the declared offsets, ${chrome.axisX}/${chrome.axisY} against ${declared.offsets[0] * dpr}/${declared.offsets[1] * dpr}`,
  );
  // A grid line is the pane colour lifted by a dim line, never a solid colour.
  if (chrome.gridColour) {
    for (let c = 0; c < 3; c += 1) {
      assert(
        chrome.gridColour[c] >= approved.backdrop[c] &&
          chrome.gridColour[c] <= approved.gridLineFull[c] + 8,
        `${name}: the grid line is a dim line over the backdrop, got ${chrome.gridColour}`,
      );
    }
  }
  console.log(
    `  ${name}: backdrop ${chrome.backdrop.join(",")} grid ${chrome.gridStep}px phase ${chrome.gridPhaseX}/${chrome.gridPhaseY} axes ${chrome.axisX}/${chrome.axisY}, declared ${grid.step.toFixed(2)}px ${grid.phaseX.toFixed(2)}/${grid.phaseY.toFixed(2)} ${declared.offsets.map((v) => v.toFixed(2)).join("/")}`,
  );
}

/**
 * The page's wheel and drag handlers move the shared camera; the chrome has to
 * follow it. The wheel zooms out so the artwork stays clear of the sampled
 * chrome, and a drag pans by a known CSS offset.
 */
async function zoomOut(page) {
  const box = await page.locator(".rustStagePane").boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 240);
  await page.waitForTimeout(300);
}

async function pan(page) {
  const box = await page.locator(".rustStagePane").boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down({ button: "middle" });
  await page.mouse.move(x + approved.pan.dx, y + approved.pan.dy, { steps: 4 });
  await page.mouse.up({ button: "middle" });
  await page.waitForTimeout(300);
}

async function loadReference(page) {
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
  await page.waitForFunction(
    () => document.querySelector(".stageGuides")?.dataset.reference === "true",
  );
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
    [...document.querySelectorAll(".ghostRow span")].some(
      (el) => el.textContent === "100%",
    ),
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
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--enable-unsafe-webgpu"],
  });

  // One pass per camera step. Both backends start from the same editor state and
  // receive the same input before their stage is captured.
  const scenarios = [
    { name: "opened", dpr: 1 },
    { name: "zoomed", dpr: 1, steps: [zoomOut] },
    { name: "panned", dpr: 1, steps: [zoomOut, pan] },
    { name: "dpr2", dpr: 2, steps: [pan] },
    { name: "webgl2", dpr: 1, steps: [pan], fallback: true },
  ];
  const measured = {};
  for (const { name, dpr, steps = [], fallback = false } of scenarios) {
    const opened = await open(browser, { dpr, fallback });
    assert.ok(
      opened,
      `${name}: the ${fallback ? "WebGL2" : "WebGPU"} stage presents, so its chrome can be measured`,
    );
    const { context, page, backend } = opened;
    for (const step of steps) await step(page);
    const result = await measure(page, `${name}-${backend}`);
    measured[name] = { ...result, dpr, backend, declared: await chromeDom(page) };
    compareDeclared(name, result, measured[name].declared, dpr);
    await context.close();
  }

  // The default stage, against the approved capture.
  compareApproved("opened", measured.opened, 1);

  // Pan and zoom move the one shared camera the chrome is derived from.
  const { opened, zoomed, panned, dpr2, webgl2 } = measured;
  const zoomFactor = opened.chrome.axisX / zoomed.chrome.axisX;
  assert(
    zoomFactor > 1.05 && zoomFactor < 2.5,
    `the wheel zooms the stage camera out, ${zoomFactor.toFixed(2)}x`,
  );
  assert(
    zoomed.declared.size !== opened.declared.size,
    `the zoom redraws the grid cell, ${zoomed.declared.size} against ${opened.declared.size}`,
  );
  assert(
    Math.abs(zoomed.chrome.axisX) < Math.abs(opened.chrome.axisX),
    `zooming out pulls the X axis toward the pane centre, ${zoomed.chrome.axisX} against ${opened.chrome.axisX}`,
  );
  assert(
    near(
      panned.chrome.axisX - zoomed.chrome.axisX,
      approved.pan.dy,
      2.5,
    ),
    `the drag moves the X axis by ${approved.pan.dy} px, got ${(panned.chrome.axisX - zoomed.chrome.axisX).toFixed(2)}`,
  );
  assert(
    near(
      panned.chrome.axisY - zoomed.chrome.axisY,
      approved.pan.dx,
      2.5,
    ),
    `the drag moves the Y axis by ${approved.pan.dx} px, got ${(panned.chrome.axisY - zoomed.chrome.axisY).toFixed(2)}`,
  );
  assert(
    near(panned.chrome.gridStep, zoomed.chrome.gridStep, 1),
    `panning keeps the grid cell, ${panned.chrome.gridStep} against ${zoomed.chrome.gridStep}`,
  );
  // A device-pixel-ratio of two presents the same camera in twice the pixels.
  assert.equal(
    dpr2.chrome.gridStep,
    webgl2.chrome.gridStep * 2,
    `the 2x stage keeps the same grid cell in device pixels, ${dpr2.chrome.gridStep} against ${webgl2.chrome.gridStep}`,
  );
  assert(
    near(dpr2.chrome.axisX, webgl2.chrome.axisX * 2, 3) &&
      near(dpr2.chrome.axisY, webgl2.chrome.axisY * 2, 3),
    `the 2x stage keeps both axes in device pixels, ${dpr2.chrome.axisX}/${dpr2.chrome.axisY} against ${webgl2.chrome.axisX}/${webgl2.chrome.axisY}`,
  );
  // The same camera on the WebGPU stage and on the WebGL2 fallback is the same
  // chrome: this is the cross-backend check that replaces the second renderer.
  assert(
    near(webgl2.chrome.axisX, opened.chrome.axisX + approved.pan.dy, 2.5) &&
      near(webgl2.chrome.axisY, opened.chrome.axisY + approved.pan.dx, 2.5),
    `the WebGL2 fallback paints the panned axes, ${webgl2.chrome.axisX}/${webgl2.chrome.axisY}`,
  );
  assert.deepEqual(
    webgl2.chrome.backdrop,
    opened.chrome.backdrop,
    "the WebGL2 fallback paints the same backdrop",
  );
  console.log("  camera: pan, zoom and device scaling move the painted chrome");

  // Preview and the Show grid control hide the grid and both axes.
  for (const fallback of [false, true]) {
    const openedStage = await open(browser, { fallback });
    if (!openedStage) continue;
    const { context, page, backend } = openedStage;
    await press(page, "Show grid");
    await page.waitForTimeout(200);
    const off = await chromeDom(page);
    assert.equal(off.axes, 0, `${backend}: hiding the grid removes the world axes`);
    assert.doesNotMatch(off.background, /linear-gradient/, `${backend}: hiding the grid clears it`);
    const hidden = await measure(page, `grid-off-${backend}`);
    assert.deepEqual(
      hidden.chrome.backdrop,
      approved.backdrop,
      `${backend}: the backdrop stays without the grid`,
    );
    assert.equal(hidden.chrome.gridStep, null, `${backend}: no grid is painted`);
    assert.equal(hidden.chrome.axisX, null, `${backend}: no horizontal axis is painted`);
    assert.equal(hidden.chrome.axisY, null, `${backend}: no vertical axis is painted`);
    await press(page, "Show grid");
    await press(page, "Preview");
    await page.waitForTimeout(400);
    const preview = await chromeDom(page);
    assert.equal(preview.axes, 0, `${backend}: preview draws no world axes`);
    assert.doesNotMatch(preview.background, /linear-gradient/, `${backend}: preview clears the grid`);
    await context.close();
  }
  console.log("  chrome: hiding the grid and preview remove the grid and both axes");

  // The reference sits above the grid and below the axes on both backends.
  for (const fallback of [false, true]) {
    const openedStage = await open(browser, { fallback });
    if (!openedStage) continue;
    const { context, page, backend } = openedStage;
    await loadReference(page);
    const shot = await measure(page, `reference-${backend}`);
    const { image } = shot;
    const chrome = await chromeDom(page);
    // The reference covers the whole stage height, so a grid line pixel must be
    // the untouched reference colour, and an axis pixel must still be darkened.
    const step = declaredGrid(chrome).step;
    const gridLine = Math.round(
      image.width / 2 + declaredGrid(chrome).phaseX - 3 * step,
    );
    const row = Math.round(14 * (image.height / shot.box.height));
    const onGrid = pixelAt(image, gridLine, row);
    assert.deepEqual(
      onGrid,
      [255, 0, 255],
      `${backend}: the grid stays behind the reference, got ${onGrid}`,
    );
    const onAxis = pixelAt(image, image.width / 2 + chrome.offsets[1], row);
    assert(
      onAxis[1] < 120 && onAxis[0] < 255,
      `${backend}: the axis paints above the reference, got ${onAxis}`,
    );
    await context.close();
  }
  console.log("  reference: media behind the grid and under the axes on both backends");

  // The clean capture path keeps its own clear; the displayed backdrop above
  // must not have changed what an export renders behind the artwork.
  const clear = await readFile(join(editor, "src/capture/request.ts"), "utf8");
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
console.log(`stage chrome reference: captures in ${captures}`);
