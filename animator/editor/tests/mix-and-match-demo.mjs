// Browser acceptance for the bundled mix-and-match example.
//
//   node tests/mix-and-match-demo.mjs <capture-dir> [dist-dir]
//
// The rig used to carry no attachment track, so **Blink** never hid the eyes.
// The eye parts sit on top of the eyelids, so painted coverage does not change
// when they vanish: this test compares stage colour inside the eye box the
// first blink moves. It opens the example the way a user does, from the
// **Examples** picker, and reads text metrics from the stage pixels rather than
// comparing an image:
//
//   1. the six clips are there and **Blink** changes the eye colours for its
//      keyed interval, then shows the same parts again, so a frozen face cannot
//      pass;
//   2. all twelve outfits blink the same way, so skin switching repaints the
//      artwork the tracks name instead of pinning one outfit;
//   3. play advances the playhead and pause leaves a still frame;
//   4. a page reload and a second open produce the same first frame, so the
//      project survives a round trip.
//
// **Dress-up** hides the eyes for a fourth of a frame while the whole body
// moves, so its four keys are checked as exact sampled attachments by
// `scripts/mix-and-match-example.test.mjs` instead of through pixels.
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
assert(dir, "Usage: node tests/mix-and-match-demo.mjs <capture-dir> [dist-dir]");
await mkdir(dir, { recursive: true });

const CLIPS = ["aware", "blink", "dance", "dress-up", "idle", "walk"];
/** The character covers tens of thousands of stage pixels. */
const MIN_RIG = 20000;
/** A whole blink moves more than the eyelid motion one frame apart. */
const MIN_BLINK_DIFF = 500;
const MIN_BLINK_DIFF_OTHER_OUTFIT = 300;
/** The returning eyes must be closer to the open frame than the closed one. */
const RETURN_MARGIN = 100;
/** A colour channel this far apart is a different pixel, not resampling noise. */
const COLOUR_DELTA = 24;

/**
 * Stage capture: decodes the canvas screenshot inside the browser, reduces it
 * to a painted-pixel count and a SHA-256 of every pixel, and keeps it as the
 * reference for later colour comparisons. No image enters the report.
 */
async function stageSnapshot(page, canvas, path) {
  const png = await canvas.screenshot(path ? { path } : undefined);
  return page.evaluate(
    async ({ data, keep }) => {
      const bitmap = await createImageBitmap(await (await fetch(data)).blob());
      const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
      context.drawImage(bitmap, 0, 0);
      const pixels = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
      const background = [pixels[0], pixels[1], pixels[2], pixels[3]];
      let rig = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (
          Math.abs(pixels[i] - background[0]) > 8 ||
          Math.abs(pixels[i + 1] - background[1]) > 8 ||
          Math.abs(pixels[i + 2] - background[2]) > 8 ||
          Math.abs(pixels[i + 3] - background[3]) > 8
        ) rig += 1;
      }
      if (keep) window.__mmReference = pixels;
      const digest = await crypto.subtle.digest("SHA-256", pixels);
      const hash = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
      return { rig, hash, width: bitmap.width, height: bitmap.height };
    },
    { data: `data:image/png;base64,${png.toString("base64")}`, keep: true },
  );
}

/**
 * Pixels whose colour moved away from the kept snapshot, plus their bounding
 * box, or only those inside `box` when the caller narrows the comparison.
 */
async function colourDiff(page, canvas, box) {
  const png = await canvas.screenshot();
  return page.evaluate(
    async ({ data, delta, box }) => {
      const reference = window.__mmReference;
      const bitmap = await createImageBitmap(await (await fetch(data)).blob());
      const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
      context.drawImage(bitmap, 0, 0);
      const pixels = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
      if (reference.length !== pixels.length) throw new Error("canvas size changed");
      const [left, top, right, bottom] = box ?? [0, 0, bitmap.width, bitmap.height];
      let changed = 0;
      const bounds = [Infinity, Infinity, -1, -1];
      for (let y = top; y < bottom; y += 1) {
        for (let x = left; x < right; x += 1) {
          const i = (y * bitmap.width + x) * 4;
          const distance =
            Math.abs(pixels[i] - reference[i]) +
            Math.abs(pixels[i + 1] - reference[i + 1]) +
            Math.abs(pixels[i + 2] - reference[i + 2]) +
            Math.abs(pixels[i + 3] - reference[i + 3]);
          if (distance <= delta) continue;
          changed += 1;
          bounds[0] = Math.min(bounds[0], x);
          bounds[1] = Math.min(bounds[1], y);
          bounds[2] = Math.max(bounds[2], x);
          bounds[3] = Math.max(bounds[3], y);
        }
      }
      return { changed, box: changed === 0 ? null : bounds };
    },
    { data: `data:image/png;base64,${png.toString("base64")}`, delta: COLOUR_DELTA, box },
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
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const canvas = page.locator(".stage canvas");
  const clip = page.getByRole("combobox", { name: "Clip", exact: true });
  const skin = page.getByRole("combobox", { name: "Skin", exact: true });
  const ruler = page.getByRole("slider", { name: "Frame", exact: true });
  const play = page.getByRole("button", { name: "Play", exact: true });
  const pause = page.getByRole("button", { name: "Pause", exact: true });

  const settle = () =>
    page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

  const openExample = async () => {
    await page.getByRole("button", { name: "Examples", exact: true }).click();
    const item = page.getByRole("menuitem", { name: /^Mix and Match/ });
    await item.waitFor();
    await item.click();
    await canvas.waitFor();
    await clip.locator('option[value="blink"]').waitFor({ state: "attached" });
    await settle();
  };

  /** The ruler spans the whole clip, so its far end is the last frame. */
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
    const landed = Number(await ruler.getAttribute("aria-valuenow"));
    assert.equal(landed, frame, `expected frame ${frame}, landed on ${landed}`);
    return landed;
  };

  await page.goto(server.resolvedUrls.local[0]);
  await canvas.waitFor();
  await openExample();

  const clips = await clip.locator("option").evaluateAll((entries) => entries.map((entry) => entry.value));
  assert.deepEqual(clips, CLIPS, "the example carries all six clips");
  const outfits = await skin.locator("option").evaluateAll((entries) => entries.map((entry) => entry.value));
  assert.equal(outfits.length, 12, "the example carries twelve outfits");

  // Blink hides between 0.033 s and 0.073 s, which is frame 1 of 24 fps clips.
  await clip.selectOption("blink");
  await settle();
  const blinkEnd = await lastFrame();
  assert.ok(blinkEnd >= 24, `Blink spans the whole loop (${blinkEnd} frames)`);

  await seek(0, blinkEnd);
  const blinkOpen = await stageSnapshot(page, canvas, `${dir}/blink-open.png`);
  assert.ok(blinkOpen.rig > MIN_RIG, `expected the character on stage, got ${blinkOpen.rig} pixels`);

  await seek(1, blinkEnd);
  const shut = await colourDiff(page, canvas);
  await canvas.screenshot({ path: `${dir}/blink-shut.png` });
  assert.ok(shut.changed > MIN_BLINK_DIFF, `blink hides the eye colours (${shut.changed} pixels differ)`);
  const [left, top, right, bottom] = shut.box;
  assert.ok(
    (right - left) * (bottom - top) < blinkOpen.width * blinkOpen.height * 0.05,
    `the blink stays in the eye box (${right - left}x${bottom - top} pixels)`,
  );

  await seek(2, blinkEnd);
  const reopened = await colourDiff(page, canvas);
  await canvas.screenshot({ path: `${dir}/blink-open-2.png` });
  assert.ok(
    reopened.changed < shut.changed - RETURN_MARGIN,
    `the eyes return after the blink (${reopened.changed} vs ${shut.changed})`,
  );

  // Every outfit draws its own art and hides the same eye parts in that box.
  const eyeBox = [left - 8, top - 8, right + 9, bottom + 9];
  const outfitMetrics = [];
  for (const [index, id] of outfits.entries()) {
    await skin.selectOption(id);
    await settle();
    await seek(0, blinkEnd);
    const open = await stageSnapshot(page, canvas, `${dir}/outfit-${String(index + 1).padStart(2, "0")}-open.png`);
    await seek(1, blinkEnd);
    const hidden = await colourDiff(page, canvas, eyeBox);
    await canvas.screenshot({ path: `${dir}/outfit-${String(index + 1).padStart(2, "0")}-blink.png` });
    assert.ok(open.rig > MIN_RIG, `${id} draws the character (${open.rig} pixels)`);
    assert.ok(hidden.changed > MIN_BLINK_DIFF_OTHER_OUTFIT, `${id} blinks (${hidden.changed} pixels differ)`);
    outfitMetrics.push({ id, rig: open.rig, hash: open.hash, hidden: hidden.changed });
  }
  assert.equal(
    new Set(outfitMetrics.map((entry) => entry.hash)).size,
    outfits.length,
    "each outfit renders its own art",
  );

  // Playback: play advances the playhead, pause leaves a still frame.
  await skin.selectOption(outfits[0]);
  await settle();
  await seek(0, blinkEnd);
  await play.click();
  await page.waitForTimeout(400);
  const advanced = Number(await ruler.getAttribute("aria-valuenow"));
  await pause.click();
  await settle();
  const paused = Number(await ruler.getAttribute("aria-valuenow"));
  await page.waitForTimeout(200);
  const still = Number(await ruler.getAttribute("aria-valuenow"));
  assert.ok(advanced > 2, `play advances the playhead (frame ${advanced})`);
  assert.ok(paused >= advanced, `pause keeps the reached frame (${paused} after ${advanced})`);
  assert.equal(still, paused, "a paused playhead does not drift");

  // Reopen: a reload and a second open reproduce the first frame exactly.
  await seek(0, blinkEnd);
  const beforeReload = await stageSnapshot(page, canvas, `${dir}/reopen-before.png`);
  await page.reload();
  await canvas.waitFor();
  await openExample();
  await clip.selectOption("blink");
  await skin.selectOption(outfits[0]);
  await settle();
  await seek(0, blinkEnd);
  const afterReload = await stageSnapshot(page, canvas, `${dir}/reopen-after.png`);
  const reopenDiff = await colourDiff(page, canvas);
  assert.equal(reopenDiff.changed, 0, "the first frame survives a reload and reopen");
  assert.equal(afterReload.rig, beforeReload.rig, "the reopened frame paints the same coverage");

  assert.deepEqual(errors, []);
  console.log({ blinkEnd, shut: shut.changed, reopened: reopened.changed, eyeBox, advanced, paused, outfits: outfitMetrics.map((entry) => `${entry.id}:${entry.hidden}`) });
} finally {
  await browser?.close();
  await server.httpServer.close();
}
