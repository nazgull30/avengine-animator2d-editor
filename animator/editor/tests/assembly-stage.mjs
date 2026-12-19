// Layered assembly on the real editor stage: the panel is a dialog over the
// same stage the studio presents, so a committed placement edit has to move
// artwork on that canvas, leave the camera exactly where it was, and come back
// pixel for pixel when the edit is undone.
//
//   NODE_PATH=<playwright-modules> node --test tests/assembly-stage.mjs
//
// The editor is the real one with its Rust renderer: the example is opened the
// way a person opens it, the assembly dialog is dismissed before every stage
// capture, and the checks are text metrics read from the canvas, the stage's
// own camera receipt and two screenshots saved for the visual pass. No PNG tool
// reads the captures: the browser decodes its own canvas.

import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const editor = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const captures =
  process.env.TEST_CAPTURE_DIR ?? resolve(editor, "../../runs/assembly-placement");

const settle = (page) =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );

/** The camera receipt the stage publishes with each presented frame. */
const camera = async (page) =>
  JSON.parse(await page.locator(".stage").getAttribute("data-view"));

/**
 * Stage pixels that differ from the canvas background, as a coarse mask.
 *
 * The screenshot is written for the visual pass and then decoded inside the
 * page, so the numbers below never depend on an image tool outside the browser.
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
    let painted = 0;
    const mask = [];
    for (let at = 0; at < width * height; at += 1) {
      const i = at * 4;
      const differs =
        Math.abs(pixels[i] - background[0]) > 8 ||
        Math.abs(pixels[i + 1] - background[1]) > 8 ||
        Math.abs(pixels[i + 2] - background[2]) > 8 ||
        Math.abs(pixels[i + 3] - background[3]) > 8;
      mask.push(differs ? 1 : 0);
      if (differs) painted += 1;
    }
    return { width, height, painted, mask };
  }, `data:image/png;base64,${png.toString("base64")}`);
}

/** How many sampled pixels the two frames disagree on; 0 is identical. */
function differing(left, right) {
  assert.equal(left.mask.length, right.mask.length, "the captures have one size");
  let count = 0;
  for (let at = 0; at < left.mask.length; at += 1)
    if (left.mask[at] !== right.mask[at]) count += 1;
  return count;
}

test("a placement edit moves the stage, keeps the camera and undoes exactly", async () => {
  await mkdir(captures, { recursive: true });
  const server = await createServer({
    server: { host: "127.0.0.1", port: 0, open: false, hmr: false },
    logLevel: "silent",
  });
  let browser;
  try {
    await server.listen();
    const origin = server.resolvedUrls.local[0];
    browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH,
      // Software WebGPU keeps the run deterministic; a real GPU passes STAGE_ARGS.
      args: (
        process.env.STAGE_ARGS ??
        "--use-angle=swiftshader --enable-unsafe-swiftshader"
      ).split(" "),
    });
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.setDefaultTimeout(20000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));

    const canvas = page.locator(".stage canvas");
    await page.goto(origin);
    await canvas.waitFor();
    await page.getByRole("button", { name: "Examples", exact: true }).click();
    const orbit = page.getByRole("menuitem", { name: /^Orbit/ });
    await orbit.waitFor();
    await orbit.click();
    await canvas.waitFor();

    // A painted, textured frame is the stage this check speaks about.
    await page.waitForFunction(() => {
      const stage = document.querySelector(".stage");
      return (
        stage !== null &&
        Number(stage.dataset.paints) > 0 &&
        stage.dataset.drawCode === "0" &&
        Number(stage.dataset.items) > 0 &&
        stage.dataset.missingTextures === "0"
      );
    });
    const presented = await page.evaluate(() => {
      const stage = document.querySelector(".stage");
      return {
        presenting: stage !== null,
        backend: stage?.dataset.rendererBackend ?? "",
        items: Number(stage?.dataset.items ?? 0),
        paints: Number(stage?.dataset.paints ?? 0),
      };
    });
    assert.ok(presented.presenting, "the stage is mounted");
    assert.ok(presented.items > 0, "the example produced draw items");
    assert.ok(presented.paints > 0, "the stage presented a frame");

    const openDialog = async () => {
      await page.getByRole("button", { name: "Layered assembly", exact: true }).click();
      const dialog = page.locator("dialog.assemblyPanel");
      await dialog.waitFor();
      return dialog;
    };
    const closeDialog = async (dialog) => {
      await dialog.getByRole("button", { name: "Close layered assembly", exact: true }).click();
      assert.equal(await dialog.count(), 0, "the dialog is dismissed before a stage capture");
    };

    // Opening the panel pauses playback, so every capture is one fixed frame.
    let dialog = await openDialog();
    await closeDialog(dialog);
    await settle(page);
    const before = await stageMask(page, canvas, join(captures, "assembly-stage-before.png"));
    assert.ok(before.painted > 2000, `the stage shows the rig (${before.painted} pixels)`);
    const cameraBefore = await camera(page);
    const revisionBefore = Number(await page.locator(".stage").getAttribute("data-revision"));

    // The slot default attachment is the pair the panel names in its warning and
    // the attachment the stage is actually drawing for that slot.
    dialog = await openDialog();
    const slotSelect = dialog.getByLabel("Slot", { exact: true });
    const artworkSelect = dialog.getByLabel("Artwork", { exact: true });
    const slots = await slotSelect
      .locator("option")
      .evaluateAll((options) => options.map((option) => option.value));
    let chosen;
    for (const slot of slots) {
      await slotSelect.selectOption(slot);
      const artworks = await artworkSelect
        .locator("option")
        .evaluateAll((options) => options.map((option) => option.value).filter(Boolean));
      for (const artwork of artworks) {
        await artworkSelect.selectOption(artwork);
        const warning = await dialog
          .locator('[role="alert"]')
          .first()
          .textContent()
          .catch(() => "");
        if (/defaults to attachment/.test(warning ?? "")) {
          chosen = { slot, artwork };
          break;
        }
      }
      if (chosen) break;
    }
    assert.ok(chosen, "a slot default attachment is offered");
    // The warning still names the store's rule before the placement is changed.
    assert.match(
      await dialog.locator('[role="alert"]').first().textContent(),
      /defaults to attachment/,
    );

    const pivotX = dialog.getByLabel("Pivot X px", { exact: true });
    const pivot = Number(await pivotX.inputValue());
    await pivotX.fill(String(pivot + 8));
    await dialog.getByRole("button", { name: "Update placement", exact: true }).click();
    await page.waitForFunction(
      (previous) => Number(document.querySelector(".stage")?.dataset.revision) === previous + 1,
      revisionBefore,
    );
    await closeDialog(dialog);
    await settle(page);
    await settle(page);

    const after = await stageMask(page, canvas, join(captures, "assembly-stage-after.png"));
    const cameraAfter = await camera(page);
    assert.deepEqual(cameraAfter, cameraBefore, "the camera did not move with the edit");
    const moved = differing(before, after);
    assert.ok(moved > 200, `the placement change moved the stage (${moved} pixels)`);

    // Undo is one editor step, and it has to restore the presented frame.
    const paintsAfter = Number(await page.locator(".stage").getAttribute("data-paints"));
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await page.waitForFunction(
      (previous) => Number(document.querySelector(".stage")?.dataset.paints) > previous,
      paintsAfter,
    );
    await settle(page);
    const undone = await stageMask(page, canvas, join(captures, "assembly-stage-undo.png"));
    const cameraUndone = await camera(page);
    assert.deepEqual(cameraUndone, cameraBefore, "undo did not move the camera");
    assert.equal(differing(before, undone), 0, "undo restores the frame pixel for pixel");
    console.log(
      `assembly stage on ${presented.backend}: ${before.painted} painted, ${moved} changed by the placement edit, ${differing(before, undone)} after undo`
    );

    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await server.close();
  }
});
