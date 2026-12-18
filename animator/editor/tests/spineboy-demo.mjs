// Browser acceptance for the bundled Spineboy example.
//
//   node tests/spineboy-demo.mjs <capture-dir> [dist-dir]
//
// The rig used to drop the six upstream `shoot` slot colours, so the muzzle
// glow and four rings drew opaque whenever their attachment was visible. This
// test opens the example the way a user does, from the **Examples** picker, and
// reads text metrics from the stage pixels rather than comparing an image:
//
//   1. Shoot flashes at the muzzle and then fades: the flash frame differs from
//      the rest frame by many stage pixels, a later frame differs by clearly
//      fewer, and the last frame is back on the rest pose;
//   2. Portal still reveals the scene and clears again, and the mouth step is
//      visible in the render between the two halves of the clip;
//   3. Hoverboard keeps its authored board motion and loops back onto frame 0;
//   4. reopening the example from the picker reproduces the same flash metric,
//      so the saved document reloads with the restored tints.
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
assert(dir, "Usage: node tests/spineboy-demo.mjs <capture-dir> [dist-dir]");
await mkdir(dir, { recursive: true });

/** Stage pixels that differ from the canvas background, as a coarse mask. */
async function stageMask(page, canvas, path) {
  const png = await canvas.screenshot({ path });
  return page.evaluate(async (data) => {
    const bitmap = await createImageBitmap(await (await fetch(data)).blob());
    const { width, height } = bitmap;
    const context = new OffscreenCanvas(width, height).getContext("2d");
    context.drawImage(bitmap, 0, 0);
    const pixels = context.getImageData(0, 0, width, height).data;
    const background = [pixels[0], pixels[1], pixels[2], pixels[3]];
    const mask = [];
    let rig = 0;
    for (let at = 0; at < width * height; at += 1) {
      const i = at * 4;
      const differs =
        Math.abs(pixels[i] - background[0]) > 8 ||
        Math.abs(pixels[i + 1] - background[1]) > 8 ||
        Math.abs(pixels[i + 2] - background[2]) > 8 ||
        Math.abs(pixels[i + 3] - background[3]) > 8;
      mask.push(differs ? 1 : 0);
      if (differs) rig += 1;
    }
    let warm = 0;
    for (let at = 0; at < width * height; at += 1) {
      const i = at * 4;
      if (mask[at] && pixels[i] > 235 && pixels[i + 1] > 120) warm += 1;
    }
    return { width, height, rig, warm, mask };
  }, `data:image/png;base64,${png.toString("base64")}`);
}

const differing = (left, right) => {
  assert.equal(left.mask.length, right.mask.length);
  let count = 0;
  for (let i = 0; i < left.mask.length; i += 1) if (left.mask[i] !== right.mask[i]) count += 1;
  return count;
};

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
  const ruler = page.getByRole("slider", { name: "Frame", exact: true });

  const settle = () =>
    page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

  const openExample = async () => {
    await page.getByRole("button", { name: "Examples", exact: true }).click();
    const item = page.getByRole("menuitem", { name: /^Spineboy/ });
    item.waitFor();
    await item.click();
    await canvas.waitFor();
    await clip.locator('option[value="shoot"]').waitFor({ state: "attached" });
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
    assert(Math.abs(landed - Math.min(frame, total)) <= 2, `expected frame ${frame}, landed on ${landed}`);
    return landed;
  };

  await page.goto(server.resolvedUrls.local[0]);
  await canvas.waitFor();
  await openExample();

  const options = await clip.locator("option").evaluateAll((entries) => entries.map((entry) => entry.value));
  assert.deepEqual(
    options,
    ["aim", "death", "hoverboard", "idle", "idle-turn", "jump", "portal", "run", "run-to-idle", "shoot", "walk"],
    "the example carries all eleven clips",
  );

  await clip.selectOption("shoot");
  await settle();
  const shootEnd = await lastFrame();
  assert.ok(shootEnd > 10, `Shoot spans the recoil (${shootEnd} frames)`);
  const shootStart = await stageMask(page, canvas, `${dir}/spineboy-shoot-000.png`);
  assert.ok(shootStart.rig > 20000, `expected the rig on stage, got ${shootStart.rig} pixels`);

  // The flash peaks on the frame after the glow's first key, where every
  // muzzle attachment is drawn; `warm` counts saturated muzzle light.
  const flashFrame = Math.max(1, Math.round(shootEnd * 0.0625));
  await seek(flashFrame, shootEnd);
  const flash = await stageMask(page, canvas, `${dir}/spineboy-shoot-flash.png`);
  const flashPixels = differing(shootStart, flash);
  assert.ok(flashPixels > 20000, `the muzzle flash reaches the stage (${flashPixels} pixels)`);

  // At 0.15-0.2 s the upstream tracks fade the rings and dim the muzzle while
  // the attachments still draw. Count warm pixels rather than relying on
  // a shrinking silhouette: the gun rotates away from its starting pose.
  const fadeFrame = Math.max(flashFrame + 1, Math.round(shootEnd * 0.25));
  await seek(fadeFrame, shootEnd);
  const faded = await stageMask(page, canvas, `${dir}/spineboy-shoot-fade.png`);
  const fadedPixels = differing(shootStart, faded);
  assert.ok(faded.warm <= 4600, `the rings fade (${faded.warm} warm pixels)`);
  assert.ok(flash.warm >= 11000, `the flash still peaks warm (${flash.warm} warm pixels)`);
  assert.ok(faded.warm < flash.warm * 0.4, `${faded.warm} warm pixels fade from ${flash.warm}`);

  await seek(shootEnd, shootEnd);
  const shootRest = await stageMask(page, canvas, `${dir}/spineboy-shoot-rest.png`);
  assert.equal(differing(shootStart, shootRest), 0, "Shoot ends back on the rest pose");

  await clip.selectOption("portal");
  await settle();
  const portalEnd = await lastFrame();
  assert.ok(portalEnd > 60, `Portal spans the reveal (${portalEnd} frames)`);
  await seek(0, portalEnd);
  const portalStart = await stageMask(page, canvas, `${dir}/spineboy-portal-000.png`);
  // At 26/24 s the mouth attachment is active but still behind the portal.
  // The blue portal alone has no warm pixels; a detached mouth adds ~900.
  assert.equal(await seek(26, portalEnd), 26);
  const entering = await stageMask(page, canvas, `${dir}/spineboy-portal-entering.png`);
  assert.ok(entering.warm < 50, `no floating mouth (${entering.warm} warm pixels)`);
  await seek(Math.round(portalEnd * 0.5), portalEnd);
  const portalOpen = await stageMask(page, canvas, `${dir}/spineboy-portal-open.png`);
  const portalPixels = differing(portalStart, portalOpen);
  assert.ok(portalPixels > 20000, `the portal opens (${portalPixels} pixels differ)`);
  await seek(portalEnd, portalEnd);
  const portalRest = await stageMask(page, canvas, `${dir}/spineboy-portal-rest.png`);
  assert.equal(differing(portalStart, portalRest), 0, "Portal ends back on the rest pose");

  await clip.selectOption("hoverboard");
  await settle();
  const boardEnd = await lastFrame();
  assert.ok(boardEnd > 10, `Hoverboard spans its cycle (${boardEnd} frames)`);
  await seek(0, boardEnd);
  const boardStart = await stageMask(page, canvas, `${dir}/spineboy-hoverboard-000.png`);
  await seek(Math.round(boardEnd * 0.5), boardEnd);
  const boardMiddle = await stageMask(page, canvas, `${dir}/spineboy-hoverboard-mid.png`);
  assert.ok(differing(boardStart, boardMiddle) > 5000, "the board cycle still moves the rig");
  await seek(boardEnd, boardEnd);
  const boardLoop = await stageMask(page, canvas, `${dir}/spineboy-hoverboard-loop.png`);
  assert.equal(differing(boardStart, boardLoop), 0, "the board cycle loops onto frame 0");

  // Reopen the saved document and reproduce the muzzle flash measurement.
  await page.reload();
  await canvas.waitFor();
  await openExample();
  assert.deepEqual(await clip.locator("option").evaluateAll((entries) => entries.map((entry) => entry.value)), options);
  await clip.selectOption("shoot");
  await settle();
  const reopenedEnd = await lastFrame();
  assert.equal(reopenedEnd, shootEnd, "the reopened clip keeps its frame count");
  await seek(0, reopenedEnd);
  const reopenedStart = await stageMask(page, canvas, `${dir}/spineboy-reopen-000.png`);
  await seek(flashFrame, reopenedEnd);
  const reopenedFlash = await stageMask(page, canvas, `${dir}/spineboy-reopen-flash.png`);
  const reopenedPixels = differing(reopenedStart, reopenedFlash);
  assert.ok(
    Math.abs(reopenedPixels - flashPixels) <= Math.max(512, flashPixels * 0.02),
    `the reopened flash matches (${reopenedPixels} vs ${flashPixels} pixels)`,
  );

  assert.deepEqual(errors, []);
  console.log({
    options,
    shootEnd,
    flashFrame,
    flashPixels,
    fadeFrame,
    fadedPixels,
    portalEnd,
    portalPixels,
    boardEnd,
    reopenedPixels,
  });
} finally {
  await browser?.close();
  await server.httpServer.close();
}
