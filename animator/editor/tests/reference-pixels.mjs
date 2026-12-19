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
 *
 * `colour`/`colourMax` bound the mean RGB of every 16x16 cell: the average
 * deviation across all cells and channels, and the worst single cell/channel.
 * They exist because a textured mesh can move inside an unchanged silhouette;
 * occupancy alone would not notice the fabric panel deforming.
 */
const TOLERANCE = {
  stage: { coverage: 0.004, gridL1: 0.01, bbox: 0, mean: 2, colour: 2, colourMax: 12 },
  png: { coverage: 0.004, gridL1: 0.01, bbox: 0, mean: 2, colour: 2, colourMax: 12 },
  video: { coverage: 0.04, gridL1: 0.08, bbox: 2, mean: 12, colour: 10, colourMax: 40 },
};

/**
 * Cross-product sanity bounds, deliberately looser than any per-product
 * tolerance. The WebM export presents its first frame one reel frame ahead of
 * the PNG sequence, fits the same clip with its own camera and passes through
 * limited-range YUV, so the two products of one index differ by roughly 10% of
 * coverage and up to ~30 levels on a saturated channel even when both are
 * correct. These bounds still reject a different clip, an empty encoder or a
 * frozen reel.
 */
const CROSS = { coverage: 0.18, mean: 40 };

const FPS = 24;

/** Stage frames per project, plus which projects export PNG and WebM. */
const SAMPLES = [
  {
    id: "mesh",
    name: "Mesh Banner",
    file: "reference/mesh/animator.ron",
    clip: "wave",
    frames: [0, 12, 24],
    // This mesh has no texture bytes, so the stage draws its tinted fallback
    // while the video exporter refuses it. Textured mesh export is covered by
    // the bundled `fabric` example below.
    export: false,
  },
  {
    id: "gate",
    name: "Gate",
    file: "reference/gate/animator.ron",
    clip: "swing",
    frames: [0, 12, 24],
    export: true,
  },
  {
    id: "chain",
    name: "Chain",
    file: "reference/chain/animator.ron",
    clip: "swing",
    frames: [0, 24, 48],
    export: true,
  },
  {
    id: "fabric",
    name: "Fabric",
    file: "examples/fabric/animator.ron",
    clip: "breeze",
    // Breeze passes through its rest pose at 0 s, 1 s and 2 s, so the stage and
    // reel probes pick the folded frames instead of three identical rest poses.
    frames: [0, 12, 36],
    probes: [13, 37, 25],
    // A weighted mesh bound to its own generated PNG through the document's
    // texture map, so both the stage and the exporters draw real mesh pixels.
    export: true,
  },
  {
    id: "marionette",
    name: "Marionette",
    file: "reference/marionette/animator.ron",
    clip: "wave",
    frames: [0, 18, 36],
    export: false,
  },
  {
    id: "shear",
    name: "Shear Fold",
    file: "reference/shear/animator.ron",
    clip: "fold",
    // 24 fps, so frames 0, 12 and 24 are the 0 s, 0.5 s and 1 s turn poses that
    // the browser/native parity case `shear` renders at the same timestamps. The
    // document keys X/Y shear on the torso and rotation on its child arm, and no
    // mesh or attachment keys, so these exported pixels show the skinned result.
    frames: [0, 12, 24],
    // The reel holds 24 frames and its last one cannot be read back reliably, so
    // the exported probes stop just before the 1 s end pose the stage records.
    probes: [1, 13, 23],
    export: true,
  },
];

/**
 * A focused run names its projects, e.g. `REFERENCE_PIXELS_SAMPLES=shear`, so
 * one changed fixture costs one project instead of the whole snapshot. The
 * committed snapshot still covers every project; a filtered verify only has to
 * find its own samples there, and a filtered update keeps the others.
 */
const selected = (process.env.REFERENCE_PIXELS_SAMPLES ?? "")
  .split(",")
  .map((id) => id.trim())
  .filter(Boolean);
for (const id of selected) {
  assert(SAMPLES.some((sample) => sample.id === id), `unknown sample ${id}`);
}
const focused = selected.length > 0;
const samples = focused ? SAMPLES.filter((sample) => selected.includes(sample.id)) : SAMPLES;

/**
 * Exported reel frames are 1-based; the three probes split the clip. The last
 * reel frame is avoided on purpose: playback clears the surface at the end, so
 * a probe there cannot be read back reliably.
 */
const exportFrames = (count) => {
  const middle = Math.round(count / 2);
  return [1, middle, Math.min(count - 1, middle + 2)];
};

/**
 * Pretty-print the snapshot but keep every numeric array on one line: a 16x16
 * colour grid per sample would otherwise add tens of thousands of lines.
 */
function compactJson(value) {
  return JSON.stringify(value, null, 2).replace(
    /\[\s*\n\s*([-\d.,\s\n]+?)\s*\]/g,
    (_match, body) => `[${body.replace(/\s+/g, " ").trim()}]`,
  );
}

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
  const colourDrift = actual.colors.reduce(
    (sum, value, index) => sum + Math.abs(value - expected.colors[index]),
    0,
  ) / actual.colors.length;
  if (colourDrift > tolerance.colour)
    reasons.push(`cell colour drift ${colourDrift.toFixed(2)} > ${tolerance.colour}`);
  const colourWorst = Math.max(
    ...actual.colors.map((value, index) => Math.abs(value - expected.colors[index])),
  );
  if (colourWorst > tolerance.colourMax)
    reasons.push(`cell colour peak ${colourWorst} > ${tolerance.colourMax}`);
  return reasons;
}

const previous = update ? await readFile(referencePath, "utf8").catch(() => null) : null;
const committed = update
  ? { format: 1, grid: [16, 16], tolerance: TOLERANCE, samples: previous ? JSON.parse(previous).samples : {} }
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
    // Every reference opens under the same file name, so wait for the document
    // name itself instead of the title attribute.
    await page.waitForFunction(
      (wanted) =>
        document.querySelector('footer .documentName[title="animator.ron"]')
          ?.textContent === wanted,
      name,
      { timeout: 30000 },
    );
    await canvas.waitFor({ state: "attached" });
    // Overlays are screen-space decorations; the snapshot records artwork only.
    for (const label of ["Show grid", "Show skeleton"]) {
      const tool = button(label);
      if ((await tool.getAttribute("aria-pressed")) === "true") await tool.click();
    }
    // The stage camera is fitted once per pane size, and the workspace settles
    // its panels shortly after a project open. Capturing before the canvas
    // backing store stops changing would record a transient fit, so wait for the
    // layout to settle and then hold until three frames present the same size.
    await page.waitForTimeout(500);
    await page.evaluate(async () => {
      const sizeOf = () => {
        const stage = document.querySelector("canvas");
        return stage
          ? `${stage.clientWidth}x${stage.clientHeight}:${stage.width}x${stage.height}`
          : "none";
      };
      let last = "";
      let stable = 0;
      for (let frame = 0; frame < 120 && stable < 3; frame += 1) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
        const size = sizeOf();
        stable = size === last ? stable + 1 : 0;
        last = size;
      }
    });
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

  const configure = async (dialog, clip) => {
    // The wrapping label also contains the current option text, so match the
    // label element itself rather than its computed accessible name.
    await dialog.locator("label").filter({ hasText: /Clip/ }).locator("select").selectOption(clip);
    const transparent = dialog.getByLabel("Transparent", { exact: true });
    if (await transparent.isChecked()) await transparent.uncheck();
  };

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
  const probesOf = {};
  const crossPairs = [];
  const drifts = [];
  const determinism = [];
  const repeats = [];
  for (const sample of samples) {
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
    // One dialog for the whole sample, as a user works: the PNG sequence keeps
    // alpha, so the following WebM inherits transparency, and a repeat export
    // reuses the same settings. Composite both products over the same backdrop,
    // so a coverage delta can only come from lossy encoding and not from PNG's
    // clear-alpha default.
    await configure(dialog, sample.clip);
    const swatch = await dialog.locator('input[type="color"]').inputValue();
    const background = [1, 3, 5].map((offset) =>
      Number.parseInt(swatch.slice(offset, offset + 2), 16),
    );
    await dialog.getByLabel("PNG sequence", { exact: true }).check();
    await button("Export PNG sequence").click();
    const pngLink = dialog.getByRole("link", { name: "Download PNG sequence" });
    await pngLink.or(dialog.getByRole("alert")).first().waitFor({ timeout: 180000 });
    assert(await pngLink.isVisible(), await dialog.innerText());
    const zip = unzipSync(await download("Download PNG sequence", `${tag}.zip`));
    const names = Object.keys(zip).sort();
    console.log(`${sample.id}: PNG sequence ${names.length} frames`);
    const probes = sample.probes ?? exportFrames(names.length);
    assert(
      probes.every((frame) => frame >= 1 && frame <= names.length),
      `${sample.id}: probe outside the ${names.length}-frame reel`,
    );
    probesOf[sample.id] = probes;
    for (const frame of probes) {
      const bytes = zip[names[frame - 1]];
      assert(bytes, `${sample.id}: PNG frame ${frame} is missing`);
      measured[`png:${sample.id}#${frame}`] = await metrics(
        Buffer.from(bytes).toString("base64"),
      );
    }

    /** Reel frame k shows the pose at the middle of its 1/FPS slot. */
    const times = probes.map((frame) => (frame - 0.5) / FPS);
    const decodeReel = async (webm, label) => {
      const decoded = await videoMetrics(webm.toString("base64"), background, times);
      probes.forEach((frame, index) => {
        const hit = decoded[index];
        assert(hit, `${sample.id}#${frame}: no decoded ${label} frame`);
        const drift = Math.abs(hit.time - times[index]);
        assert(
          drift <= 1.5 / FPS,
          `${sample.id}#${frame}: ${label} presented ${hit.time.toFixed(3)}s, wanted ${times[index].toFixed(3)}s`,
        );
      });
      // Distinct mtimes are not enough: a frozen reel presents motion times with
      // one picture. The probes must decode to different artwork.
      const pictures = decoded.map((hit) =>
        JSON.stringify([hit.metrics.grid, hit.metrics.colors]),
      );
      assert(
        new Set(pictures).size === pictures.length,
        `${sample.id}: ${label} decoded one picture for ${pictures.length} distinct reel times`,
      );
      return decoded;
    };

    await dialog.getByLabel("WebM", { exact: true }).check();
    await button("Export WebM").click();
    const webmLink = dialog.getByRole("link", { name: "Download WebM" });
    await webmLink.or(dialog.getByRole("alert")).first().waitFor({ timeout: 180000 });
    assert(await webmLink.isVisible(), await dialog.innerText());
    const webm = await download("Download WebM", `${tag}.webm`);
    assert(webm.length > 0, `${sample.id}: empty WebM`);
    const decoded = await decodeReel(webm, "WebM");
    probes.forEach((frame, index) => {
      const hit = decoded[index];
      measured[`video:${sample.id}#${frame}`] = hit.metrics;
      presented.push({ key: `video:${sample.id}#${frame}`, time: Number(hit.time.toFixed(3)) });
    });
    // Repeat the export from the same dialog. Switching the format is the
    // dialog's own reset for a second run: no reopen and no changed settings.
    await dialog.getByLabel("MP4", { exact: true }).check();
    await dialog.getByLabel("WebM", { exact: true }).check();
    await button("Export WebM").click();
    const repeatLink = dialog.getByRole("link", { name: "Download WebM" });
    await repeatLink.or(dialog.getByRole("alert")).first().waitFor({ timeout: 180000 });
    assert(await repeatLink.isVisible(), await dialog.innerText());
    const repeat = await download("Download WebM", `${tag}-repeat.webm`);
    const repeated = await decodeReel(repeat, "repeated WebM");
    probes.forEach((frame, index) => {
      const reasons = reasonsFor(repeated[index].metrics, decoded[index].metrics, TOLERANCE.video);
      assert.deepEqual(reasons, [], `${sample.id}#${frame}: repeated WebM differs: ${reasons.join("; ")}`);
    });
    repeats.push({ key: sample.id, frames: probes.length, bytes: repeat.length });
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    console.log(`${sample.id}: WebM ${webm.length} bytes, repeated ${repeat.length} bytes`);
  }

  for (const { key, same } of determinism) {
    assert(same, `stage metrics are not reproducible for ${key}`);
  }
  console.log("PASS stage capture is reproducible across repeated seeks");

  if (update) {
    await writeFile(
      referencePath,
      `${compactJson({
        format: 1,
        grid: [16, 16],
        tolerance: TOLERANCE,
        samples: { ...committed.samples, ...measured },
      })}\n`,
    );
    console.log(`updated ${referencePath}`);
  } else {
    const unmeasured = Object.keys(measured).filter((key) => !(key in committed.samples));
    assert.deepEqual(unmeasured, [], "the committed snapshot is missing measured samples");
    if (!focused) {
      assert.deepEqual(
        Object.keys(measured).sort(),
        Object.keys(committed.samples).sort(),
        "committed snapshot covers different samples",
      );
    }
    for (const [key, value] of Object.entries(measured)) {
      const product = key.split(":")[0];
      const expected = committed.samples[key];
      const reasons = reasonsFor(value, expected, TOLERANCE[product]);
      assert.deepEqual(reasons, [], `${key}: ${reasons.join("; ")}`);
      const colourDeviation =
        value.colors.reduce((sum, cell, index) => sum + Math.abs(cell - expected.colors[index]), 0) /
        value.colors.length;
      drifts.push({
        key,
        coverage: Number((Math.abs(value.coverage - expected.coverage) / Math.max(1, expected.coverage)).toFixed(5)),
        colour: Number(colourDeviation.toFixed(2)),
        colourPeak: Math.max(
          ...value.colors.map((cell, index) => Math.abs(cell - expected.colors[index])),
        ),
      });
    }
    console.log(`PASS ${Object.keys(measured).length} frames inside committed tolerances`);

    // Sensitivity: a neighbouring frame must fall outside the same bounds, so
    // a bad time mapping or a frozen renderer cannot pass by accident.
    const neighbours = [];
    for (const sample of samples) {
      const [first, second] = sample.frames;
      neighbours.push([
        `stage:${sample.id}@${first}`,
        measured[`stage:${sample.id}@${second}`],
      ]);
    }
    // Exported probes are named by their 1-based reel frame, so the second
    // probe of each exporting project is the wrong frame for its first one.
    for (const [id, probes] of Object.entries(probesOf)) {
      for (const product of ["png", "video"])
        neighbours.push([
          `${product}:${id}#${probes[0]}`,
          measured[`${product}:${id}#${probes[1]}`],
        ]);
    }
    assert(neighbours.length >= (focused ? 3 : 6), "too few wrong-frame probes");
    for (const [key, wrong] of neighbours) {
      const product = key.split(":")[0];
      assert(
        reasonsFor(wrong, committed.samples[key], TOLERANCE[product]).length > 0,
        `${key}: a neighbouring frame passed the ${product} tolerance`,
      );
    }
    console.log("PASS neighbouring frames are rejected by the same tolerances");

    // A loose cross-product sanity link: both exports of one reel frame must
    // show the same artwork, not the same pixels. The WebM path presents its
    // first frame one reel frame ahead, fits its camera independently and
    // converts through limited-range YUV, so a pixel-equality claim would be
    // false; a different clip or a blank encoder still fails these bounds.
    for (const [key, png] of Object.entries(measured)) {
      const match = /^png:([a-z]+)#(\d+)$/.exec(key);
      if (!match) continue;
      const video = measured[`video:${match[1]}#${match[2]}`];
      if (!video) continue;
      const drift = Math.abs(png.coverage - video.coverage) / Math.max(1, png.coverage);
      assert(
        drift <= CROSS.coverage,
        `${key}: PNG and video coverage differ by ${(100 * drift).toFixed(1)}%`,
      );
      const shift = Math.max(
        ...[0, 1, 2].map((channel) => Math.abs(png.mean[channel] - video.mean[channel])),
      );
      assert(shift <= CROSS.mean, `${key}: PNG and video mean colour differ by ${shift}`);
      crossPairs.push({ key, coverage: Number(drift.toFixed(4)), mean: shift });
    }
    console.log(
      `PASS ${crossPairs.length} PNG and WebM pairs show the same artwork within ${100 * CROSS.coverage}% coverage and ${CROSS.mean} colour levels`,
    );
  }

  assert.deepEqual(errors, []);
  await writeFile(
    join(dir, "reference-pixels.json"),
    JSON.stringify(
      {
        tolerance: TOLERANCE,
        cross: CROSS,
        determinism,
        presented,
        crossPairs,
        drifts,
        repeats,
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
