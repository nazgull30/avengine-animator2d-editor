// Regression for the tank example opening on a real stage.
//
//   node tests/tank-stage-recovery.mjs <capture-dir> [dist-dir]
//
// A rig hides an element by scaling its bone to zero - the tank rests its
// muzzle smoke that way until the clip fires - so the shared renderer used to
// reject the whole frame with "non-finite geometry" and the studio replaced the
// stage with the unexpected-stop sentence. This check opens the example the way
// a person does, after switching projects in both Setup and Animate, and reads
// text metrics from the canvas: the stage presents, the status line names the
// backend instead of a failure, and the band still travels when the playhead
// moves. No image enters the report.
//
// The WebGL2 leg runs the same document with `navigator.gpu` shadowed, which is
// the browser the fallback package exists for. Both GPU packages have to be
// built; without them the script reports the gap and exits zero.

import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
const dist = process.argv[3] ?? "dist";
assert(dir, "Usage: node tests/tank-stage-recovery.mjs <capture-dir> [dist-dir]");
await mkdir(dir, { recursive: true });

for (const required of ["webgpu/manifest.json", "webgl2/manifest.json"]) {
  const built = await readFile(`${dist}/${required}`, "utf8").catch(() => null);
  if (!built) {
    console.log(`skip: no ${dist}/${required}; build both GPU packages first`);
    process.exit(0);
  }
}

const settle = (page) =>
  page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => done())),
      ),
  );

/** What the stage and the status line say, as text only. */
const facts = (page) =>
  page.evaluate(() => {
    const stage = document.querySelector(".stage");
    const status = document.querySelector(".rendererStatus");
    return {
      presenting: stage !== null,
      backend: stage?.dataset.rendererBackend ?? "",
      paints: Number(stage?.dataset.paints ?? 0),
      items: Number(stage?.dataset.items ?? 0),
      drawCode: stage?.dataset.drawCode ?? "",
      status: status?.getAttribute("data-renderer-status") ?? "",
      detail: status?.getAttribute("data-renderer-detail") ?? "",
      message: status?.textContent?.trim() ?? "",
    };
  });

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
    let rig = 0;
    const mask = [];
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
    // Software WebGPU by default keeps the check deterministic; a real GPU run
    // passes its own flags through STAGE_ARGS.
    args: (process.env.STAGE_ARGS ?? "--use-angle=swiftshader --enable-unsafe-swiftshader").split(" "),
  });

  const errors = [];
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(20000);
  page.on("pageerror", (error) => errors.push(error.message));
  const canvas = page.locator(".stage canvas");
  const ruler = page.getByRole("slider", { name: "Frame", exact: true });

  const openExample = async (name) => {
    await page.getByRole("button", { name: "Examples", exact: true }).click();
    const item = page.getByRole("menuitem", { name: new RegExp(`^${name}`) });
    await item.waitFor();
    await item.click();
    await canvas.waitFor();
    await settle(page);
  };

  /** The stage presents the tank, on a live backend, without a fallback. */
  const expectTankStage = async (fallbackPage, label) => {
    // A browser that offers no WebGPU adapter is the WebGL2 audience, and the
    // stage has to reach that generation instead of failing.
    const expected = await fallbackPage.evaluate(async () => {
      const adapter = await navigator.gpu?.requestAdapter?.();
      return adapter ? "webgpu" : "webgl2";
    });
    const before = await facts(fallbackPage);
    assert.ok(before.presenting, `${label}: the stage is mounted`);
    assert.notEqual(
      before.status,
      "fallback",
      `${label}: the stage failed with "${before.message}" ${before.detail}`,
    );
    assert.equal(before.backend, expected, `${label}: the status names ${expected}`);
    assert.equal(before.detail, "", `${label}: no renderer message is carried`);
    assert.ok(before.items > 0, `${label}: the document produced draw items`);
    assert.equal(before.drawCode, "0", `${label}: the surface presented a frame`);
    for (let attempt = 0; attempt < 20 && before.paints < 1; attempt += 1) {
      await settle(fallbackPage);
      await fallbackPage.waitForTimeout(100);
    }
    const after = await facts(fallbackPage);
    assert.ok(after.paints >= 1, `${label}: the stage painted (${after.paints})`);
    return after;
  };

  await page.goto(server.resolvedUrls.local[0]);
  await canvas.waitFor();
  await settle(page);

  // The path the report describes: Spineboy in Setup, then Tank.
  await openExample("Spineboy");
  await page.getByRole("button", { name: "Setup", exact: true }).click();
  await openExample("Tank");
  const switched = await expectTankStage(page, "tank after spineboy in setup");

  // The same switch from Animate, and a second Tank open on the reused device.
  await openExample("Spineboy");
  await page.getByRole("button", { name: "Animate", exact: true }).click();
  await openExample("Tank");
  await expectTankStage(page, "tank after spineboy in animate");
  await openExample("Tank");
  await expectTankStage(page, "tank reopened");

  // The band still travels: the driven tread is keyed, so two playhead
  // positions have to differ across a large part of the canvas. The playhead
  // belongs to Animate, so the mode is selected instead of assumed.
  await page.getByRole("button", { name: "Animate", exact: true }).click();
  await ruler.waitFor();
  await settle(page);
  const box = await ruler.boundingBox();
  assert(box && box.width > 0, "the frame ruler is visible");
  await page.mouse.click(box.x + 2, box.y + box.height / 2);
  await settle(page);
  const start = await stageMask(page, canvas, `${dir}/tank-stage-start.png`);
  assert.ok(start.rig > 20000, `the tank fills the stage (${start.rig} pixels)`);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await settle(page);
  const moved = await stageMask(page, canvas, `${dir}/tank-stage-moved.png`);
  const travelled = differing(start, moved);
  assert.ok(travelled > 5000, `the tank moves (${travelled} pixels differ)`);

  // A fresh load of the example, which failed before the fix.
  const fresh = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  fresh.setDefaultTimeout(20000);
  fresh.on("pageerror", (error) => errors.push(error.message));
  await fresh.goto(server.resolvedUrls.local[0]);
  await fresh.locator(".stage canvas").waitFor();
  await fresh.getByRole("button", { name: "Examples", exact: true }).click();
  const tankItem = fresh.getByRole("menuitem", { name: /^Tank/ });
  await tankItem.waitFor();
  await tankItem.click();
  await fresh.locator(".stage canvas").waitFor();
  await settle(fresh);
  const freshFacts = await facts(fresh);
  assert.ok(freshFacts.presenting, "fresh load: the stage is mounted");
  assert.notEqual(
    freshFacts.status,
    "fallback",
    `fresh load failed with "${freshFacts.message}" ${freshFacts.detail}`,
  );
  assert.equal(freshFacts.drawCode, "0", "fresh load: the surface presented a frame");

  // The same document on the WebGL2 generation, which a browser without
  // `navigator.gpu` reaches.
  const fallbackPage = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  fallbackPage.setDefaultTimeout(20000);
  fallbackPage.on("pageerror", (error) => errors.push(error.message));
  await fallbackPage.addInitScript(() => {
    Object.defineProperty(window.navigator, "gpu", { value: undefined, configurable: true });
  });
  await fallbackPage.goto(server.resolvedUrls.local[0]);
  await fallbackPage.locator(".stage canvas").waitFor();
  await fallbackPage.getByRole("button", { name: "Examples", exact: true }).click();
  const fallbackItem = fallbackPage.getByRole("menuitem", { name: /^Tank/ });
  await fallbackItem.waitFor();
  await fallbackItem.click();
  await fallbackPage.locator(".stage canvas").waitFor();
  await settle(fallbackPage);
  const fallbackFacts = await facts(fallbackPage);
  assert.ok(fallbackFacts.presenting, "webgl2: the stage is mounted");
  assert.notEqual(
    fallbackFacts.status,
    "fallback",
    `webgl2 failed with "${fallbackFacts.message}" ${fallbackFacts.detail}`,
  );
  assert.equal(fallbackFacts.backend, "webgl2", "webgl2: the status names the fallback backend");
  assert.equal(fallbackFacts.drawCode, "0", "webgl2: the surface presented a frame");
  const fallbackMask = await stageMask(
    fallbackPage,
    fallbackPage.locator(".stage canvas"),
    `${dir}/tank-stage-webgl2.png`,
  );
  assert.ok(fallbackMask.rig > 20000, `webgl2: the tank fills the stage (${fallbackMask.rig} pixels)`);

  assert.deepEqual(errors, []);
  console.log({
    webgpu: { backend: switched.backend, paints: (await facts(page)).paints, items: (await facts(page)).items, travelled },
    fresh: freshFacts.drawCode,
    webgl2: { backend: fallbackFacts.backend, rig: fallbackMask.rig },
  });
} finally {
  await browser?.close();
  await server.httpServer.close();
}
