// Reference-frame pixel regression over the real editor in loopback Chromium.
//
//   node tests/reference-pixels.mjs <capture-dir>
//
// Three products are compared against one committed text snapshot:
//   * the live stage canvas,
//   * a frame decoded from the lossless PNG sequence export,
//   * the same frame decoded from the lossy WebM export.
//
// Nothing here inspects an image by eye. Each product is reduced inside the
// browser to coverage, a painted bounding box, the mean painted colour and a
// 16x16 occupancy grid, and those numbers are compared to
// `reference/pixels.json` under the tolerances documented next to them.
// The same tolerances must reject a neighbouring frame, so a stale snapshot
// cannot pass silently.
//
// Regenerate the committed snapshot after an intended pose or renderer change:
//
//   UPDATE_REFERENCE_PIXELS=1 node tests/reference-pixels.mjs ../../runs/reference-pixels
//
// The stage pass needs no export. The PNG and video passes render the clip
// through the real Export Video dialog, so they also exercise its framing,
// scaling and encoder settings.

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { unzipSync } from "fflate";
import { createServer } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/reference-pixels.mjs <capture-dir>");
await mkdir(dir, { recursive: true });

const editorRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(editorRoot, "../..");
const referencePath = join(repoRoot, "reference/pixels.json");
const update = process.env.UPDATE_REFERENCE_PIXELS === "1";

/**
 * Explicit tolerances, per product, and why each one is defensible.
 *
 * `stage` — the same SwiftShader rasteriser in the same Chromium builds the
 *   same document at the same fitted zoom, so only a driver-level rounding
 *   difference is admissible: a fraction of a percent of the coverage, one
 *   pixel of grid drift and two levels of mean colour.
 * `png` — the sequence export is lossless RGBA at a fixed preset, so the same
 *   tight bound applies; it can differ from the stage only through the
 *   different framing, which each product compares against its own snapshot.
 * `video` — VP8 is lossy and quantises 8x8 blocks, so coverage drifts by a few
 *   percent, cell occupancy by a similar share, the bounding box by up to two
 *   pixels on a block edge and the mean colour by up to twelve levels.
 */
const TOLERANCE = {
  stage: { coverage: 0.004, gridL1: 0.01, bbox: 0, mean: 2 },
  png: { coverage: 0.004, gridL1: 0.01, bbox: 0, mean: 2 },
  video: { coverage: 0.04, gridL1: 0.08, bbox: 2, mean: 12 },
};

const FPS = 24;

/** Stage frames per project, plus which projects export PNG and WebM. */
const SAMPLES = [
  {
    id: "mesh",
    name: "Mesh Banner",
    file: "reference/mesh/animator.ron",
    frames: [0, 12, 24],
    // The mesh has no texture, so the stage draws its tinted fallback but the
    // video exporter refuses it. Mesh pixels are covered by the stage pass.
    export: false,
  },
  {
    id: "gate",
    name: "Gate",
    file: "reference/gate/animator.ron",
    frames: [0, 12, 24],
    export: true,
  },
  {
    id: "chain",
    name: "Chain",
    file: "reference/chain/animator.ron",
    frames: [0, 24, 48],
    export: true,
  },
  {
    id: "marionette",
    name: "Marionette",
    file: "reference/marionette/animator.ron",
    frames: [0, 18, 36],
    export: false,
  },
];

/**
 * Exported reel frames are 1-based; the three probes split the clip. The last
 * reel frame is avoided on purpose: playback clears the surface at the end, so
 * a probe there cannot be read back reliably.
 */
const exportFrames = (count) => {
  const middle = Math.round(count / 2);
  return [1, middle, Math.min(count - 1, middle + 2)];
};

function reasonsFor(actual, expected, tolerance) {
  const reasons = [];
  const coverage = Math.max(3, Math.round(tolerance.coverage * expected.coverage));
  if (Math.abs(actual.coverage - expected.coverage) > coverage)
    reasons.push(`coverage ${actual.coverage} != ${expected.coverage} (${coverage} allowed)`);
  const grid = Math.max(4, Math.round(tolerance.gridL1 * expected.coverage));
  const drift = actual.grid.reduce(
    (sum, cell, index) => sum + Math.abs(cell - expected.grid[index]),
    0,
  );
  if (drift > grid) reasons.push(`grid L1 ${drift} > ${grid}`);
  if (expected.bbox) {
    assert(actual.bbox, "painted frame lost its extent");
    for (let edge = 0; edge < 4; edge += 1) {
      const delta = Math.abs(actual.bbox[edge] - expected.bbox[edge]);
      if (delta > tolerance.bbox) reasons.push(`bbox edge ${edge} off by ${delta}`);
    }
  } else {
    assert.equal(actual.bbox, null, "unpainted frame gained an extent");
  }
  const worst = Math.max(
    ...[0, 1, 2].map((channel) => Math.abs(actual.mean[channel] - expected.mean[channel])),
  );
  if (worst > tolerance.mean) reasons.push(`mean colour off by ${worst}`);
  return reasons;
}

const committed = update
  ? { format: 1, grid: [16, 16], tolerance: TOLERANCE, samples: {} }
  : JSON.parse(await readFile(referencePath, "utf8"));
assert.equal(committed.format, 1, "unknown reference snapshot format");
assert.equal(committed.grid[0], 16, "reference grid width changed");
assert.equal(committed.grid[1], 16, "reference grid height changed");
assert.deepEqual(committed.tolerance, TOLERANCE, "committed tolerances drifted from the code");

const server = await createServer({
  root: editorRoot,
  server: { host: "127.0.0.1", port: 0, open: false, hmr: false },
  logLevel: "error",
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    // Forcing ANGLE through SwiftShader breaks video seeking and
    // video-to-canvas readback; software WebGL alone is enough for the stage.
    args: ["--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && !message.text().includes("404 (Not Found)"))
      errors.push(message.text());
  });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const canvas = page.locator("canvas").first();

  const metrics = (base64) =>
    page.evaluate(
      async (text) => (await import("/tests/reference-pixels.browser.ts")).metricsFromPng(text),
      base64,
    );
  const videoMetrics = (base64, background, times) =>
    page.evaluate(
      async ({ text, rgb, at }) =>
        (await import("/tests/reference-pixels.browser.ts")).metricsFromVideo(
          text,
          rgb,
          at,
        ),
      { text: base64, rgb: background, at: times },
    );

  const open = async (file, name) => {
    const bytes = await readFile(join(repoRoot, file));
    await page.getByLabel("Project file").setInputFiles({
      name: "animator.ron",
      mimeType: "application/x-ron",
      buffer: bytes,
    });
    const title = page.locator('footer .documentName[title="animator.ron"]');
    await title.waitFor();
    assert.equal(await title.innerText(), name, `${file}: unexpected document`);
    await canvas.waitFor({ state: "attached" });
    // Overlays are screen-space decorations; the snapshot records artwork only.
    for (const label of ["Show grid", "Show skeleton"]) {
      const tool = button(label);
      if ((await tool.getAttribute("aria-pressed")) === "true") await tool.click();
    }
  };

  const setFrame = async (frame) => {
    const slider = page.getByRole("slider", { name: "Frame" });
    const end = Number(await slider.getAttribute("aria-valuemax"));
    const box = await slider.boundingBox();
    await slider.click({ position: { x: (box.width * frame) / end, y: 8 } });
    for (let step = 0; step < 6; step += 1) {
      const value = Number(await slider.getAttribute("aria-valuenow"));
      if (value === frame) return;
      await button(value < frame ? "Next frame" : "Previous frame").click();
    }
    assert.equal(Number(await slider.getAttribute("aria-valuenow")), frame);
  };

  const stageOf = async () => metrics((await canvas.screenshot()).toString("base64"));

  const download = async (name, target) => {
    const pending = page.waitForEvent("download");
    await page.getByRole("link", { name }).click();
    const file = await pending;
    await file.saveAs(target);
    return readFile(target);
  };

  await page.goto(server.resolvedUrls.local[0]);
  await canvas.waitFor({ state: "attached", timeout: 60000 });
  await button("Animate").click();

  const measured = {};
  const presented = [];
  const determinism = [];
  for (const sample of SAMPLES) {
    await open(sample.file, sample.name);
    const first = {};
    for (const frame of sample.frames) {
      await setFrame(frame);
      first[frame] = await stageOf();
      measured[`stage:${sample.id}@${frame}`] = first[frame];
    }
    // Seek away and back: a repeat capture must reproduce the same numbers.
    for (const frame of [sample.frames.at(-1), sample.frames[0]]) {
      await setFrame(frame + 1 > sample.frames.at(-1) ? frame - 1 : frame + 1);
      await setFrame(frame);
      const again = await stageOf();
      determinism.push({ key: `${sample.id}@${frame}`, same: JSON.stringify(again) === JSON.stringify(first[frame]) });
    }

    if (!sample.export) continue;

    const tag = `${dir}/${sample.id}`;
    await button("Export Video").click();
    const dialog = page.getByRole("dialog", { name: "Export Video" });
    // Composite both products over the same backdrop, so a coverage delta can
    // only come from lossy encoding and not from PNG's clear-alpha default.
    const transparent = dialog.getByLabel("Transparent", { exact: true });
    if (await transparent.isChecked()) await transparent.uncheck();
    await dialog.getByLabel("PNG sequence", { exact: true }).check();
    await button("Export PNG sequence").click();
    const pngLink = dialog.getByRole("link", { name: "Download PNG sequence" });
    await pngLink.or(dialog.getByRole("alert")).first().waitFor({ timeout: 180000 });
    assert(await pngLink.isVisible(), await dialog.innerText());
    const zip = unzipSync(await download("Download PNG sequence", `${tag}.zip`));
    const names = Object.keys(zip).sort();
    console.log(`${sample.id}: PNG sequence ${names.length} frames`);
    const probes = exportFrames(names.length);
    for (const frame of probes) {
      const bytes = zip[names[frame - 1]];
      assert(bytes, `${sample.id}: PNG frame ${frame} is missing`);
      measured[`png:${sample.id}#${frame}`] = await metrics(
        Buffer.from(bytes).toString("base64"),
      );
    }

    await dialog.getByLabel("WebM", { exact: true }).check();
    await button("Export WebM").click();
    const webmLink = dialog.getByRole("link", { name: "Download WebM" });
    await webmLink.or(dialog.getByRole("alert")).first().waitFor({ timeout: 180000 });
    assert(await webmLink.isVisible(), await dialog.innerText());
    const webm = await download("Download WebM", `${tag}.webm`);
    assert(webm.length > 0, `${sample.id}: empty WebM`);
    const swatch = await dialog.locator('input[type="color"]').inputValue();
    const background = [1, 3, 5].map((offset) =>
      Number.parseInt(swatch.slice(offset, offset + 2), 16),
    );
    // Reel frame k shows the pose at the middle of its 1/FPS slot.
    const times = probes.map((frame) => (frame - 0.5) / FPS);
    const decoded = await videoMetrics(webm.toString("base64"), background, times);
    probes.forEach((frame, index) => {
      const hit = decoded[index];
      assert(hit, `${sample.id}#${frame}: no decoded video frame`);
      const drift = Math.abs(hit.time - times[index]);
      assert(
        drift <= 1.5 / FPS,
        `${sample.id}#${frame}: presented ${hit.time.toFixed(3)}s, wanted ${times[index].toFixed(3)}s`,
      );
      measured[`video:${sample.id}#${frame}`] = hit.metrics;
      presented.push({ key: `video:${sample.id}#${frame}`, time: Number(hit.time.toFixed(3)) });
    });
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    console.log(`${sample.id}: WebM ${webm.length} bytes`);
  }

  for (const { key, same } of determinism) {
    assert(same, `stage metrics are not reproducible for ${key}`);
  }
  console.log("PASS stage capture is reproducible across repeated seeks");

  if (update) {
    await writeFile(
      referencePath,
      `${JSON.stringify({ format: 1, grid: [16, 16], tolerance: TOLERANCE, samples: measured }, null, 2)}\n`,
    );
    console.log(`updated ${referencePath}`);
  } else {
    assert.deepEqual(
      Object.keys(measured).sort(),
      Object.keys(committed.samples).sort(),
      "committed snapshot covers different samples",
    );
    for (const [key, value] of Object.entries(measured)) {
      const product = key.split(":")[0];
      const reasons = reasonsFor(value, committed.samples[key], TOLERANCE[product]);
      assert.deepEqual(reasons, [], `${key}: ${reasons.join("; ")}`);
    }
    console.log(`PASS ${Object.keys(measured).length} frames inside committed tolerances`);

    // Sensitivity: a neighbouring frame must fall outside the same bounds, so
    // a bad time mapping or a frozen renderer cannot pass by accident.
    const neighbours = [
      ["stage:mesh@0", measured["stage:mesh@12"]],
      ["stage:gate@0", measured["stage:gate@12"]],
      ["stage:chain@0", measured["stage:chain@24"]],
      ["stage:marionette@0", measured["stage:marionette@18"]],
    ];
    // Exported probes are named by their 1-based reel frame, so the middle
    // probe of each exporting project is the wrong frame for its first one.
    for (const key of Object.keys(measured).sort()) {
      const match = /^(png|video):([a-z]+)#(\d+)$/.exec(key);
      if (!match || match[3] !== "1") continue;
      const middle = Object.keys(measured).find((candidate) =>
        candidate.startsWith(`${match[1]}:${match[2]}#`) && candidate !== key,
      );
      if (middle) neighbours.push([key, measured[middle]]);
    }
    assert(neighbours.length >= 6, "too few wrong-frame probes");
    for (const [key, wrong] of neighbours) {
      const product = key.split(":")[0];
      assert(
        reasonsFor(wrong, committed.samples[key], TOLERANCE[product]).length > 0,
        `${key}: a neighbouring frame passed the ${product} tolerance`,
      );
    }
    console.log("PASS neighbouring frames are rejected by the same tolerances");

    // The lossless PNG and the lossy video frame of the same index must agree
    // with each other, not only with their own snapshot.
    for (const [key, png] of Object.entries(measured)) {
      const match = /^png:([a-z]+)#(\d+)$/.exec(key);
      if (!match) continue;
      const video = measured[`video:${match[1]}#${match[2]}`];
      if (!video) continue;
      const drift = Math.abs(png.coverage - video.coverage) / Math.max(1, png.coverage);
      assert(drift <= 0.08, `${key}: PNG and video coverage differ by ${drift}`);
      const shift = Math.max(
        ...[0, 1, 2].map((channel) => Math.abs(png.mean[channel] - video.mean[channel])),
      );
      assert(shift <= 16, `${key}: PNG and video mean colour differ by ${shift}`);
    }
    console.log("PASS lossless and lossy products agree on each other");
  }

  assert.deepEqual(errors, []);
  await writeFile(
    join(dir, "reference-pixels.json"),
    JSON.stringify(
      {
        tolerance: TOLERANCE,
        determinism,
        presented,
        samples: Object.fromEntries(
          Object.entries(measured).map(([key, value]) => [
            key,
            { coverage: value.coverage, bbox: value.bbox, mean: value.mean },
          ]),
        ),
      },
      null,
      2,
    ),
  );
  console.log("reference pixel regression verified");
} finally {
  await browser?.close();
  await server.close();
}
