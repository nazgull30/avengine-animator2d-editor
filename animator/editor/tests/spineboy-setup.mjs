// Browser acceptance for the Spineboy rest pose.
//
//   node tests/spineboy-setup.mjs <capture-dir> [dist-dir]
//
// Setup samples the bind pose instead of a clip, so nothing may carry over from
// the clip that was live before it. The bundled example's `portal` clip keys its
// aperture mask active only after the reveal starts, which used to clip the bind
// pose in half and leave the camera framed for the portal scene:
//
//   1. a fresh Setup draws the whole rig, measured as stage pixels and their
//      bounding box;
//   2. visiting the portal clip mid-reveal (where the aperture really clips) and
//      then entering Setup reproduces that same rest pose pixel for pixel, and
//      so does a detour through a clip whose mask stays inactive;
//   3. the portal reveal itself still happens in Animate, and returning to a
//      clip from Setup refits the stage to the same frame it had before, so the
//      fix does not freeze the camera.
//
// Build the editor first (`npm run build`); a dev server carries the same
// `examples/` globs but the committed dist is what the captures describe.

import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { preview } from "vite";

const { chromium, webkit } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
const dist = process.argv[3] ?? "dist";
assert(dir, "Usage: node tests/spineboy-setup.mjs <capture-dir> [dist-dir]");
await mkdir(dir, { recursive: true });

/**
 * Stage pixels that differ from the canvas background, plus the bounds of the
 * warm character pigment. The portal artwork covers the whole stage, so the
 * character's silhouette is measured by its warm skin and cloth instead of by
 * everything that is not the background.
 */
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
    let body = 0;
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    for (let at = 0; at < width * height; at += 1) {
      const i = at * 4;
      const differs =
        Math.abs(pixels[i] - background[0]) > 8 ||
        Math.abs(pixels[i + 1] - background[1]) > 8 ||
        Math.abs(pixels[i + 2] - background[2]) > 8 ||
        Math.abs(pixels[i + 3] - background[3]) > 8;
      mask.push(differs ? 1 : 0);
      if (!differs) continue;
      rig += 1;
      const warm = pixels[i] > 120 && pixels[i] - pixels[i + 2] > 25 && pixels[i + 1] > 60;
      if (!warm) continue;
      body += 1;
      const x = at % width;
      const y = (at - x) / width;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    return {
      width,
      height,
      rig,
      mask,
      body,
      bounds: body ? { minX, minY, maxX, maxY } : null,
    };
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
  // Chromium is the default capture browser; ANIMATOR_BROWSER=webkit runs the
  // same assertions in WebKit, which has no ANGLE flags to pass.
  const engine = process.env.ANIMATOR_BROWSER === "webkit" ? webkit : chromium;
  browser = await engine.launch(
    engine === chromium
      ? {
          executablePath: process.env.CHROMIUM_PATH,
          args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
        }
      : {},
  );
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const canvas = page.locator(".stage canvas");
  const clip = page.getByRole("combobox", { name: "Clip", exact: true });
  const ruler = page.getByRole("slider", { name: "Frame", exact: true });
  const mode = (name) => page.getByRole("button", { name, exact: true });

  const settle = () =>
    page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

  const openExample = async () => {
    await page.getByRole("button", { name: "Examples", exact: true }).click();
    const item = page.getByRole("menuitem", { name: /^Spineboy/ });
    await item.waitFor();
    await item.click();
    await canvas.waitFor();
    await clip.locator('option[value="portal"]').waitFor({ state: "attached" });
    await settle();
  };

  const lastFrame = async () => {
    const box = await ruler.boundingBox();
    assert(box && box.width > 0, "the frame ruler is visible");
    await page.mouse.click(box.x + box.width - 2, box.y + box.height / 2);
    await settle();
    return Number(await ruler.getAttribute("aria-valuenow"));
  };

  /** The transport keeps its time across clip changes, so pin it to frame 0. */
  const firstFrame = async () => {
    const box = await ruler.boundingBox();
    assert(box && box.width > 0, "the frame ruler is visible");
    await page.mouse.click(box.x + 1, box.y + box.height / 2);
    await settle();
    return Number(await ruler.getAttribute("aria-valuenow"));
  };

  /** A rig drawn away from the pane edges keeps its whole body on stage. */
  const assertWholeBody = (image, label) => {
    assert(image.bounds, `${label} draws the character`);
    assert(image.rig > 30000, `${label} draws the stage (${image.rig} pixels)`);
    assert(image.body > 4000, `${label} draws the whole character (${image.body} pixels)`);
    assert(image.bounds.maxY - image.bounds.minY > 250, `${label} draws head to feet`);
    assert(image.bounds.minX > 0, `${label} keeps the character off the left edge`);
    assert(image.bounds.minY > 0, `${label} keeps the character off the top edge`);
    assert(image.bounds.maxX < image.width - 1, `${label} keeps the character off the right edge`);
    assert(image.bounds.maxY < image.height - 1, `${label} keeps the character off the bottom edge`);
  };

  await page.goto(server.resolvedUrls.local[0]);
  await canvas.waitFor();
  await openExample();

  // A fresh Setup already draws the whole bind pose.
  await mode("Setup").click();
  await settle();
  const fresh = await stageMask(page, canvas, `${dir}/spineboy-setup-fresh.png`);
  assertWholeBody(fresh, "a fresh Setup");

  // The settled Setup is the rest reference: the automatic camera has already
  // fitted the example once, so it no longer preserves the open framing.
  await mode("Animate").click();
  const setupReference = async (label) => {
    await mode("Setup").click();
    await settle();
    return stageMask(page, canvas, `${dir}/spineboy-setup-${label}.png`);
  };
  const rest = await setupReference("rest");
  assertWholeBody(rest, "the settled Setup");

  // The portal clip still clips on purpose: its aperture lives in this clip.
  await mode("Animate").click();
  await clip.selectOption("portal");
  await settle();
  const portalEnd = await lastFrame();
  assert.ok(portalEnd > 60, `Portal spans the reveal (${portalEnd} frames)`);
  const portalStart = await stageMask(page, canvas, `${dir}/spineboy-setup-portal-000.png`);
  const rulerBox = await ruler.boundingBox();
  assert(rulerBox && rulerBox.width > 0, "the frame ruler is visible");
  await page.mouse.click(
    rulerBox.x + (rulerBox.width * Math.round(portalEnd * 0.75)) / portalEnd,
    rulerBox.y + rulerBox.height / 2,
  );
  await settle();
  const portalMid = await stageMask(page, canvas, `${dir}/spineboy-setup-portal-mid.png`);
  assert.ok(
    differing(portalStart, portalMid) > 20000,
    `the reveal still changes the stage (${differing(portalStart, portalMid)} pixels)`,
  );

  // Entering Setup must drop that clip's mask and refit the same rest camera.
  const afterPortal = await setupReference("after-portal");
  assertWholeBody(afterPortal, "Setup after the portal clip");
  assert.equal(differing(rest, afterPortal), 0, "Setup after the portal clip matches the rest Setup");
  assert.deepEqual(afterPortal.bounds, rest.bounds, "Setup after the portal clip keeps the rest camera");

  // A clip whose mask stays inactive carries nothing either, and leaving Setup
  // still animates the clip instead of freezing on the rest pose.
  await mode("Animate").click();
  await clip.selectOption("idle");
  await settle();
  await firstFrame();
  const idle = await stageMask(page, canvas, `${dir}/spineboy-setup-idle.png`);
  assertWholeBody(idle, "idle after Setup");
  assert.ok(
    differing(portalMid, idle) > 20000,
    "the idle clip draws its own frame instead of the rest pose",
  );
  const afterIdle = await setupReference("after-idle");
  assertWholeBody(afterIdle, "Setup after the idle clip");
  assert.equal(differing(rest, afterIdle), 0, "Setup after idle matches the rest Setup");

  assert.deepEqual(errors, []);
  console.log({ fresh: fresh.rig, rest: rest.rig, bounds: rest.bounds, portalEnd, idle: idle.rig });
} finally {
  await browser?.close();
  await server.httpServer.close();
}
