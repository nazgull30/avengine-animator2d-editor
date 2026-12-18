// Browser acceptance for the bundled path-following ribbon example.
//
//   node tests/ribbon-demo.mjs <capture-dir> [dist-dir]
//
// The example is original art plus a six-bone chain pinned to an authored cubic
// path by one `bone_path` constraint: `examples/ribbon/` holds the schema v8
// rig document and the three generated PNGs its own `textures` map names. Its
// path position is a keyed `start` channel, so the chain slides along the curve
// instead of cross-fading several pinned copies. This test opens it the way a
// user does, from the **Examples** picker, and reads text metrics from the
// stage pixels rather than comparing an image:
//
//   1. texture binding: the stage shows the mint and coral ribbon and the gold
//      and ember lantern, colours that only the generated PNGs contain, so an
//      unbound texture cannot pass;
//   2. travel along the curve: the **Travel** clip keys `start` at five arc
//      lengths, so the ribbon centroid must move right along the path while its
//      height rises and then falls, which a straight slide or a frozen rig
//      cannot produce;
//   3. reopen: a page reload and a second open reproduce the frame-0 metrics,
//      so the project survives a round trip.
//
// Build the editor first (`npm run build`); a dev server carries the same
// `examples/` globs but the committed dist is what the captures describe.

import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
const dist = process.argv[3] ?? "dist";
assert(dir, "Usage: node tests/ribbon-demo.mjs <capture-dir> [dist-dir]");
await mkdir(dir, { recursive: true });

/** Authored PNG colours; the tolerance absorbs resampling on triangle edges. */
const MINT = [0x4b, 0xe2, 0xb5];
const CORAL = [0xff, 0x8a, 0x4c];
const GOLD = [0xff, 0xcf, 0x5c];
const EMBER = [0xff, 0x5a, 0x3c];
const INDIGO = [0x2b, 0x3a, 0x6b];
const SILVER = [0xcf, 0xd8, 0xff];
/** Four seconds of **Travel** at 24 fps. */
const TRAVEL_END_FRAME = 96;
/** Two seconds of **Hover** at 24 fps. */
const HOVER_END_FRAME = 48;
/** Frames at the five keyed arc-length stops. */
const STOPS = [0, 12, 24, 36, 48];

/** One stage capture reduced to colour counts and shape metrics. */
async function stageMetrics(page, canvas, path) {
  const png = await canvas.screenshot({ path });
  return page.evaluate(
    async ({ data, palette }) => {
      const bitmap = await createImageBitmap(await (await fetch(data)).blob());
      const { width, height } = bitmap;
      const context = new OffscreenCanvas(width, height).getContext("2d");
      context.drawImage(bitmap, 0, 0);
      const pixels = context.getImageData(0, 0, width, height).data;
      const near = (value, target, tolerance) => Math.abs(value - target) <= tolerance;
      const counts = [0, 0, 0, 0, 0, 0];
      let ribbon = 0;
      let lamp = 0;
      let sumX = 0;
      let sumY = 0;
      let lampX = 0;
      let lampY = 0;
      const bounds = [width, -1, height, -1];
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i + 3] < 128) continue;
        const at = i / 4;
        const x = at % width;
        const y = Math.floor(at / width);
        const [r, g, b] = [pixels[i], pixels[i + 1], pixels[i + 2]];
        const match = palette.findIndex(
          ([cr, cg, cb]) =>
            near(r, cr, 24) && near(g, cg, 28) && near(b, cb, 34),
        );
        // The stage canvas is transparent; anything that is not one of the six
        // authored colours is grid or overlay and must not dilute the shape.
        if (match < 0) continue;
        counts[match]++;
        bounds[0] = Math.min(bounds[0], x);
        bounds[1] = Math.max(bounds[1], x);
        bounds[2] = Math.min(bounds[2], y);
        bounds[3] = Math.max(bounds[3], y);
        if (match < 2) {
          ribbon++;
          sumX += x;
          sumY += y;
        } else if (match < 4) {
          lamp++;
          lampX += x;
          lampY += y;
        }
      }
      const centroid = (sum, count) =>
        count ? Math.round((sum / count) * 100) / 100 : null;
      return {
        width,
        height,
        mint: counts[0],
        coral: counts[1],
        gold: counts[2],
        ember: counts[3],
        indigo: counts[4],
        silver: counts[5],
        ribbon,
        lamp,
        centroid: [centroid(sumX, ribbon), centroid(sumY, ribbon)],
        lampCentroid: [centroid(lampX, lamp), centroid(lampY, lamp)],
        bounds,
      };
    },
    {
      data: `data:image/png;base64,${png.toString("base64")}`,
      palette: [MINT, CORAL, GOLD, EMBER, INDIGO, SILVER],
    },
  );
}

const server = await preview({
  build: { outDir: dist, emptyOutDir: false },
  preview: { outDir: dist, host: "127.0.0.1", port: 0, open: false },
});
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const canvas = page.locator(".stage canvas");
  const clip = page.getByRole("combobox", { name: "Clip", exact: true });
  const ruler = page.getByRole("slider", { name: "Frame", exact: true });

  const settle = (on = page) =>
    on.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );

  async function openRibbon(on) {
    await on.goto(server.resolvedUrls.local[0]);
    await on.locator(".stage canvas").waitFor();
    await on.getByRole("button", { name: "Examples", exact: true }).click();
    const item = on.getByRole("menuitem", { name: "Ribbon", exact: true });
    await item.waitFor();
    await item.click();
    await on.locator(".stage canvas").waitFor();
    const picker = on.getByRole("combobox", { name: "Clip", exact: true });
    await picker.locator('option[value="travel"]').waitFor({ state: "attached" });
    await on.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    assert.equal(await picker.inputValue(), "travel");
    assert.doesNotMatch(
      (await on.locator("footer").innerText()).replaceAll("\n", " "),
      /missing|Cannot/,
    );
  }

  /** Seek by clicking the shared ruler strip, the editor's own scrub path. */
  async function seek(frame, end = TRAVEL_END_FRAME) {
    const box = await ruler.boundingBox();
    assert(box && box.width > 0, "the frame ruler is visible");
    await page.mouse.click(
      box.x + (box.width * frame) / end,
      box.y + box.height / 2,
    );
    await settle();
    const now = Number(await ruler.getAttribute("aria-valuenow"));
    assert(Math.abs(now - frame) <= 2, `expected frame ${frame}, landed on ${now}`);
  }

  await openRibbon(page);
  const options = await clip
    .locator("option")
    .evaluateAll((entries) => entries.map((entry) => entry.value));
  assert.deepEqual(options, ["travel", "hover"], "the example carries both clips");

  const frames = [];
  for (const [index, frame] of STOPS.entries()) {
    if (index) await seek(frame);
    const metrics = await stageMetrics(
      page,
      canvas,
      `${dir}/ribbon-frame-${String(frame).padStart(2, "0")}.png`,
    );
    frames.push({ frame, metrics });
  }

  const [start, first, middle, third, last] = frames.map((entry) => entry.metrics);
  for (const [label, metrics] of [
    ["0", start],
    ["48", last],
  ]) {
    assert(metrics.ribbon > 2500, `frame ${label} shows a textured ribbon (${metrics.ribbon})`);
    assert(metrics.mint > 1200, `frame ${label} keeps mint ribbon pixels (${metrics.mint})`);
    assert(metrics.coral > 1200, `frame ${label} keeps coral ribbon pixels (${metrics.coral})`);
    assert(metrics.gold > 200, `frame ${label} keeps gold lantern pixels (${metrics.gold})`);
    assert(metrics.ember > 200, `frame ${label} keeps ember lantern pixels (${metrics.ember})`);
    assert(
      metrics.indigo > 20000,
      `frame ${label} keeps the indigo backdrop (${metrics.indigo})`
    );
    assert(metrics.silver > 3000, `frame ${label} keeps the moon (${metrics.silver})`);
  }

  // The keyed stops place the chain at increasing arc length, so the ribbon
  // walks right across the stage. A frozen rig or an unbound document fails here.
  const steps = [first, middle, third, last].map((metrics, index) => {
    const previous = frames[index].metrics;
    return Math.round((metrics.centroid[0] - previous.centroid[0]) * 100) / 100;
  });
  for (const [index, step] of steps.entries()) {
    assert(
      step > 40,
      `stop ${index + 1} must advance right along the path (moved ${step} px)`,
    );
  }

  // The authored path is an arch: travelling along it lifts the ribbon and then
  // drops it, which a straight line between the two ends could not do.
  assert(
    middle.centroid[1] < start.centroid[1] - 30,
    `the middle stop must sit above the first (${middle.centroid[1]} vs ${start.centroid[1]})`,
  );
  assert(
    middle.centroid[1] < last.centroid[1] - 30,
    `the middle stop must sit above the last (${middle.centroid[1]} vs ${last.centroid[1]})`,
  );

  // The lantern rides the chain tip and is keyed outside the pinned chain, so it
  // travels with the ribbon rather than staying at a fixed world point.
  assert(
    last.lampCentroid[0] - start.lampCentroid[0] > 300,
    `the lantern must ride the ribbon (${start.lampCentroid[0]} -> ${last.lampCentroid[0]})`,
  );
  assert(last.lamp > 300 && last.lamp < 6000, `the lantern stays one badge (${last.lamp})`);

  // The backdrop fills the view after the one fit the editor performs when the
  // example opens, so every stop has to land inside it.
  for (const [label, metrics] of [
    ["0", start],
    ["12", first],
    ["24", middle],
    ["36", third],
    ["48", last],
  ]) {
    const [left, right, top, bottom] = metrics.bounds;
    assert(
      right - left > metrics.width * 0.6 && bottom - top > metrics.height * 0.6,
      `frame ${label} shows the backdrop (${right - left}x${bottom - top})`
    );
  }

  // **Hover** holds the same keyed `start` at the top of the arch for its whole
  // two seconds, so the ribbon must stay put while the head key swings the
  // lantern. It reuses the stop frames at the shorter clip's own timeline.
  await clip.selectOption("hover");
  await settle();
  assert.equal(await clip.inputValue(), "hover");
  const hoverFrames = [];
  for (const [index, frame] of STOPS.entries()) {
    await seek(index ? frame : 0, HOVER_END_FRAME);
    const metrics = await stageMetrics(
      page,
      canvas,
      `${dir}/ribbon-hover-frame-${String(frame).padStart(2, "0")}.png`,
    );
    hoverFrames.push({ frame, metrics });
  }
  for (const { frame, metrics } of hoverFrames) {
    assert(
      metrics.ribbon > 2500 && metrics.gold > 200 && metrics.ember > 200,
      `hover frame ${frame} shows the ribbon and its lantern (${metrics.ribbon})`
    );
    assert(
      Math.abs(metrics.centroid[0] - middle.centroid[0]) < 8 &&
        Math.abs(metrics.centroid[1] - middle.centroid[1]) < 8,
      `hover frame ${frame} holds the arch top (${metrics.centroid} vs ${middle.centroid})`
    );
  }
  // Hover's head key rotates the lantern around its own pivot, so the badge keeps
  // one gold and ember centroid while its orientation changes, and the ribbon
  // above stays pinned by the keyed arc length.
  const lampPixels = hoverFrames.map((entry) => entry.metrics.lamp);
  assert(
    Math.min(...lampPixels) > 300 && Math.max(...lampPixels) < 6000,
    `Hover keeps one lantern badge (${lampPixels})`
  );

  const second = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  second.setDefaultTimeout(15000);
  second.on("pageerror", (error) => errors.push(error.message));
  await openRibbon(second);
  const reopened = await stageMetrics(
    second,
    second.locator(".stage canvas"),
    `${dir}/ribbon-reopened.png`,
  );
  assert.deepEqual(reopened, start, "a reload and a second open reproduce frame 0");
  const hoverClip = second.getByRole("combobox", { name: "Clip", exact: true });
  await hoverClip.selectOption("hover");
  await settle(second);
  const reopenedHover = await stageMetrics(
    second,
    second.locator(".stage canvas"),
    `${dir}/ribbon-hover-reopened.png`,
  );
  assert.deepEqual(
    reopenedHover,
    hoverFrames[0].metrics,
    "a second open reproduces Hover frame 0"
  );
  assert.deepEqual(errors, []);
  console.log({
    options,
    stops: frames.map((entry) => [entry.frame, entry.metrics.centroid]),
    steps,
    stepsToLamp: last.lampCentroid[0] - start.lampCentroid[0],
    hover: hoverFrames.map((entry) => [entry.frame, entry.metrics.centroid]),
    lampPixels,
  });
} finally {
  await browser?.close();
  await server.httpServer.close();
}
