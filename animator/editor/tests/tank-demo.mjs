// Browser acceptance for the bundled tank example.
//
//   node tests/tank-demo.mjs <capture-dir> [dist-dir]
//
// The tank rig carries thirty-six tread links on one keyed `bone_path`
// constraint. This test opens the example the way a user does, from the
// **Examples** picker, and reads text metrics from the stage pixels rather than
// comparing an image:
//
//   1. the band travels: frames across **Drive** differ from frame 0 by a large
//      number of stage pixels, so a frozen band cannot pass;
//   2. the loop closes in the render: the last frame of the clip draws the same
//      pixels as frame 0;
//   3. **Shoot** still flashes and smokes at the muzzle, and the stage returns
//      to the rest pose on its last frame.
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
assert(dir, "Usage: node tests/tank-demo.mjs <capture-dir> [dist-dir]");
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
    return { width, height, rig, mask };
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

  await page.goto(server.resolvedUrls.local[0]);
  await canvas.waitFor();
  await page.getByRole("button", { name: "Examples", exact: true }).click();
  const item = page.getByRole("menuitem", { name: /^Tank/ });
  await item.waitFor();
  await item.click();
  await canvas.waitFor();
  await clip.locator('option[value="drive"]').waitFor({ state: "attached" });
  await settle();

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

  const options = await clip.locator("option").evaluateAll((entries) => entries.map((entry) => entry.value));
  assert.deepEqual(options, ["drive", "shoot"], "the example carries both clips");

  const driveEnd = await lastFrame();
  assert.ok(driveEnd > 100, `Drive spans the whole loop (${driveEnd} frames)`);
  const driveStart = await stageMask(page, canvas, `${dir}/tank-drive-000.png`);
  assert.ok(driveStart.rig > 20000, `expected the rig on stage, got ${driveStart.rig} pixels`);

  const travelled = [];
  for (const fraction of [0.25, 0.5, 0.75]) {
    const frame = Math.round(driveEnd * fraction);
    await seek(frame, driveEnd);
    const mask = await stageMask(page, canvas, `${dir}/tank-drive-${String(frame).padStart(3, "0")}.png`);
    const moved = differing(driveStart, mask);
    assert.ok(moved > 5000, `frame ${frame} moves the band (${moved} pixels differ)`);
    travelled.push(moved);
  }

  await seek(driveEnd, driveEnd);
  const driveLoop = await stageMask(page, canvas, `${dir}/tank-drive-loop.png`);
  assert.equal(differing(driveStart, driveLoop), 0, "the last frame renders the first frame again");

  await clip.selectOption("shoot");
  await settle();
  const shootEnd = await lastFrame();
  assert.ok(shootEnd > 10, `Shoot spans the recoil (${shootEnd} frames)`);
  await seek(0, shootEnd);
  const shootStart = await stageMask(page, canvas, `${dir}/tank-shoot-000.png`);
  await seek(4, shootEnd);
  const flash = await stageMask(page, canvas, `${dir}/tank-shoot-flash.png`);
  const flashPixels = differing(shootStart, flash);
  assert.ok(flashPixels > 20000, `the muzzle flash reaches the stage (${flashPixels} pixels)`);
  await seek(shootEnd, shootEnd);
  const shootRest = await stageMask(page, canvas, `${dir}/tank-shoot-rest.png`);
  assert.equal(differing(shootStart, shootRest), 0, "Shoot ends back on the rest pose");

  assert.deepEqual(errors, []);
  console.log({ options, driveEnd, travelled, shootEnd, flashPixels });
} finally {
  await browser?.close();
  await server.httpServer.close();
}
