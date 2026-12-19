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
//
// A presented frame is not a synchronous answer to an edit. The stage keeps no
// clock and paints on demand, and opening a project replaces the stage element,
// whose replacement reports no receipt until its first paint. Each capture
// therefore waits for one stage element to hold a complete receipt and then
// repeats the real check until the frame it decodes is the frame that edit
// produced; the numbers themselves stay strict.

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

/** The camera receipt the stage publishes with each presented frame. */
const camera = async (page) =>
  JSON.parse(await page.locator(".stage").getAttribute("data-view"));

const revision = async (page) =>
  Number(await page.locator(".stage").getAttribute("data-revision"));

/**
 * The playhead the presented frame was painted for, in seconds.
 *
 * The stage owns no clock, so this is the time the receipt describes. Every
 * capture of one paused project must report the same value: a frame painted for
 * another time is another pose, whatever its revision says.
 */
const frameTime = async (page) =>
  Number(await page.locator(".stage").getAttribute("data-frame-time"));

/**
 * Whether the present stage carries a complete receipt, and for how long.
 *
 * The wait runs inside the page so the receipt it returns and the element it
 * inspected are one observation; a second round trip could land after a project
 * open replaced that element. The replacement starts with no receipt, so one
 * element has to keep a painted, textured, successfully presented frame before
 * the caller reads it.
 */
const settledStage = (expectation) => {
  const stage = document.querySelector(".stage");
  const now = performance.now();
  const settle = (window.__stageSettle ??= { node: null, since: 0 });
  if (settle.node !== stage) {
    settle.node = stage;
    settle.since = now;
  }
  const ready =
    stage !== null &&
    Number(stage.dataset.paints) > 0 &&
    stage.dataset.drawCode === "0" &&
    Number(stage.dataset.items) > 0 &&
    stage.dataset.missingTextures === "0" &&
    (expectation.revision === undefined ||
      Number(stage.dataset.revision) === expectation.revision);
  if (!ready) {
    settle.since = now;
    return false;
  }
  if (now - settle.since < 300) return false;
  return {
    items: Number(stage.dataset.items),
    paints: Number(stage.dataset.paints),
    revision: Number(stage.dataset.revision),
    time: Number(stage.dataset.frameTime),
    backend: stage.dataset.rendererBackend ?? "",
  };
};

const stageSettled = async (page) => {
  const handle = await page.waitForFunction(settledStage, {});
  const receipt = await handle.jsonValue();
  await handle.dispose();
  return receipt;
};

/**
 * Stage pixels that differ from the canvas background, as a coarse mask.
 *
 * The screenshot is written for the visual pass and then decoded inside the
 * page, so the numbers below never depend on an image tool outside the browser.
 *
 * The editor's button hint is a popover above the canvas, so a capture taken
 * under one measures the hint instead of the frame. The hint is reported
 * around the screenshot rather than waited for with a delay: a capture it
 * covers is not a frame the check may compare.
 */
async function stageMask(page, canvas, path) {
  const hint = await page.locator("#animator-button-hint").count();
  const png = await canvas.screenshot({ path });
  const covered = hint + (await page.locator("#animator-button-hint").count()) > 0;
  const pixels = await page.evaluate(async (data) => {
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
  return { ...pixels, covered };
}

/** How many sampled pixels the two frames disagree on; 0 is identical. */
function differing(left, right) {
  assert.equal(left.mask.length, right.mask.length, "the captures have one size");
  let count = 0;
  for (let at = 0; at < left.mask.length; at += 1)
    if (left.mask[at] !== right.mask[at]) count += 1;
  return count;
}

/**
 * Capture the stage once the decoded frame answers to the edit.
 *
 * `ok` returns true, or the metrics that still say no. The frame after an edit
 * arrives one presentation later, so the loop is how the check waits for it
 * without weakening the numbers it compares.
 */
async function frameWhen(page, canvas, path, ok, what) {
  const deadline = Date.now() + 12_000;
  let verdict = "no frame";
  for (;;) {
    const capture = await stageMask(page, canvas, path);
    verdict = capture.covered ? "a button hint covers the stage" : ok(capture);
    if (verdict === true) return capture;
    if (Date.now() > deadline) assert.fail(`${what} did not settle: ${verdict}`);
    await new Promise((done) => setTimeout(done, 50));
  }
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

    // A painted, textured frame is the stage this check speaks about. The wait
    // comes before the panel opens: an example still settling replaces both the
    // stage and the panel, and both would be detached under the first click.
    const presented = await stageSettled(page);
    assert.ok(presented.items > 0, "the example produced draw items");
    assert.ok(presented.paints > 0, "the stage presented a frame");

    // Opening the panel pauses playback, so every capture is one fixed frame.
    await closeDialog(await openDialog());

    const before = await frameWhen(
      page,
      canvas,
      join(captures, "assembly-stage-before.png"),
      (capture) => capture.painted > 2000 || `the stage shows ${capture.painted} pixels`,
      "the stage shows the rig",
    );
    const cameraBefore = await camera(page);
    const revisionBefore = await revision(page);
    assert.equal(revisionBefore, presented.revision, "the receipt describes the frame captured");
    const timeBefore = await frameTime(page);
    assert.equal(
      timeBefore,
      presented.time,
      "the captured frame is the paused playhead the example settled on",
    );

    // The slot default attachment is the pair the panel names in its warning and
    // the attachment the stage is actually drawing for that slot.
    const dialog = await openDialog();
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

    const after = await frameWhen(
      page,
      canvas,
      join(captures, "assembly-stage-after.png"),
      (capture) => {
        const moved = differing(before, capture);
        return moved > 200 || `the placement changed ${moved} pixels`;
      },
      "the placement edit reaches the stage",
    );
    const cameraAfter = await camera(page);
    assert.deepEqual(cameraAfter, cameraBefore, "the camera did not move with the edit");
    assert.equal(await frameTime(page), timeBefore, "the edit did not move the playhead");
    const moved = differing(before, after);
    assert.ok(moved > 200, `the placement change moved the stage (${moved} pixels)`);

    // Undo is one editor step, and it has to restore the presented frame.
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    const undone = await frameWhen(
      page,
      canvas,
      join(captures, "assembly-stage-undo.png"),
      (capture) => {
        const left = differing(before, capture);
        return left === 0 || `undo still differs from the first frame on ${left} pixels`;
      },
      "undo restores the presented frame",
    );
    const cameraUndone = await camera(page);
    assert.deepEqual(cameraUndone, cameraBefore, "undo did not move the camera");
    assert.equal(await frameTime(page), timeBefore, "undo did not move the playhead");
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
