// Atlas region authoring in real Chromium: drawing a rectangle, adjusting it,
// cropping without moving the artwork, renaming an asset, importing a packed
// sheet with a preview, the locked whole-image attachment, undo and redo, the
// Russian controls and the screenshots a vision pass reads.
//
//   NODE_PATH=/tmp/pw166/node_modules node --test tests/atlas-authoring.mjs
//
// Captures are written under TEST_CAPTURE_DIR (default
// ../../runs/atlas-authoring). Every assertion reads the shared WASM document
// store the viewer wrote through, never an internal copy.

import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const editor = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const captures =
  process.env.TEST_CAPTURE_DIR ?? resolve(editor, "../../runs/atlas-authoring");

function watch(errors, page) {
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && !/WebSocket|\[vite\]/.test(message.text()))
      errors.push(message.text());
  });
}

/** A version 2 record that trims one region and rotates it a quarter turn. */
function packedRecord(extra = []) {
  return {
    format: "avengine.texture-atlas",
    version: 2,
    image: "body.atlas.png",
    size: { width: 64, height: 48 },
    padding: 1,
    regions: [
      {
        asset: "hand",
        path: "parts/hand.png",
        x: 40,
        y: 30,
        width: 8,
        height: 6,
        source: { width: 6, height: 8 },
        trim: { x: 1, y: 1, width: 4, height: 6 },
        rotated: 90,
        pivot: { x: 2, y: 3 },
      },
      {
        asset: "glove",
        path: "parts/glove.png",
        x: 4,
        y: 36,
        width: 6,
        height: 6,
      },
      ...extra,
    ],
  };
}

test("atlas regions are drawn, adjusted, cropped, renamed and imported", async () => {
  await mkdir(captures, { recursive: true });
  // The shared valid record is written before its first use: the assertion at
  // the refusal step reads it, and a clean capture directory holds no leftover
  // copy from an earlier run.
  const validPath = join(captures, "atlas-valid.atlas.json");
  await writeFile(validPath, JSON.stringify(packedRecord(), null, 2));
  const server = await createServer({
    server: { host: "127.0.0.1", port: 0, open: false, hmr: false },
  });
  let browser;
  try {
    await server.listen();
    const origin = server.resolvedUrls.local[0];
    browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH,
      args: ["--enable-unsafe-webgpu", "--use-angle=metal"],
    });
    const page = await browser.newPage({
      viewport: { width: 1280, height: 860 },
      deviceScaleFactor: 1,
    });
    page.setDefaultTimeout(20000);
    const errors = [];
    watch(errors, page);
    await page.route("**/atlas-authoring-test.html", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><body><script type="module" src="/tests/atlas-authoring.browser.jsx"></script></body>`,
      }),
    );
    await page.goto(origin + "atlas-authoring-test.html");
    await page.waitForFunction(() => window.fixture);
    await page.evaluate(() => window.fixture.load());
    await page.evaluate(() => window.fixture.mount());
    const dialog = page.getByRole("dialog", { name: "Texture atlas viewer" });
    await dialog.waitFor();

    const canvas = page.locator(".atlasViewerStage canvas");
    const box = await canvas.boundingBox();
    /** Drag between two page pixels on the sheet. */
    async function drag(from, to) {
      const start = await page.evaluate(
        ([x, y]) => window.fixture.toCss(x, y),
        [from.x, from.y],
      );
      const end = await page.evaluate(
        ([x, y]) => window.fixture.toCss(x, y),
        [to.x, to.y],
      );
      await page.mouse.move(box.x + start.x, box.y + start.y);
      await page.mouse.down();
      await page.mouse.move(box.x + end.x, box.y + end.y, { steps: 6 });
      await page.mouse.up();
    }

    // ---- Draw a new rectangle -------------------------------------------
    const revisionBefore = await page.evaluate(() => window.fixture.revision());
    await dialog.getByRole("checkbox", { name: "Edit regions" }).check();
    await dialog.getByRole("button", { name: "Draw region" }).click();
    await drag({ x: 4, y: 26 }, { x: 20, y: 40 });
    const draft = await page.evaluate(() => window.fixture.view().draft);
    assert.match(draft, /^4,26,16,14$/, `the drag produces a draft, got ${draft}`);
    await page.screenshot({
      path: join(captures, "atlas-authoring-draw-draft.png"),
    });
    const panel = page.locator(".atlasAuthoring");
    await panel.getByRole("button", { name: "Apply", exact: true }).click();
    await page.waitForFunction(
      () => window.fixture.attachments().some((entry) => entry.id === "body_slot.body"),
    );
    let drawn = await page.evaluate(() =>
      window.fixture.attachments().find((entry) => entry.id === "body_slot.body"),
    );
    assert.deepEqual(drawn.region, [4, 26, 16, 14]);
    assert.equal(drawn.kind, "image");
    assert.equal(drawn.asset, "body");
    assert.ok(
      (await page.evaluate(() => window.fixture.revision())) > revisionBefore,
      "the draw is one revision",
    );
    await page.screenshot({
      path: join(captures, "atlas-authoring-draw-applied.png"),
    });
    // Drawing and adjusting are separate gestures: the next drag must move the
    // selected rectangle's handle, not paint another one.
    await dialog.getByRole("button", { name: "Draw region" }).click();
    assert.equal(
      await dialog
        .getByRole("button", { name: "Draw region" })
        .getAttribute("aria-pressed"),
      "false",
    );

    // ---- Undo and redo ---------------------------------------------------
    await panel.getByRole("button", { name: "Undo" }).click();
    await page.waitForFunction(
      () => !window.fixture.attachments().some((entry) => entry.id === "body_slot.body"),
    );
    // Undo restores the document in a new revision; the drawn attachment is
    // gone and the document is back to the state before the draw.
    assert.ok(
      (await page.evaluate(() => window.fixture.revision())) > revisionBefore,
      "undo appends a revision",
    );
    await panel.getByRole("button", { name: "Redo" }).click();
    await page.waitForFunction(
      () => window.fixture.attachments().some((entry) => entry.id === "body_slot.body"),
    );
    assert.ok(
      (await page.evaluate(() => window.fixture.revision())) > revisionBefore,
      "redo restores the drawn attachment",
    );

    // ---- Adjust the existing region by its south-east handle ------------
    await dialog
      .getByRole("option", { name: /body part/ })
      .click();
    await page.waitForFunction(
      () => window.fixture.view().selected === "default/body_slot/body_slot.body_part",
    );
    await page.evaluate(() => window.fixture.mount());
    await dialog.getByRole("checkbox", { name: "Edit regions" }).check();
    await dialog
      .getByRole("option", { name: /body part/ })
      .click();
    await drag({ x: 32, y: 24 }, { x: 40, y: 32 });
    const adjustDraft = await page.evaluate(() => window.fixture.view().draft);
    assert.equal(adjustDraft, "8,8,32,24");
    await page.screenshot({
      path: join(captures, "atlas-authoring-adjust-draft.png"),
    });
    await panel.getByRole("button", { name: "Apply", exact: true }).click();
    await page.waitForFunction(() =>
      window.fixture
        .attachments()
        .some((entry) => entry.id === "body_slot.body_part" &&
          entry.region?.[2] === 32),
    );
    const adjusted = await page.evaluate(() =>
      window.fixture
        .attachments()
        .find((entry) => entry.id === "body_slot.body_part"),
    );
    assert.deepEqual(adjusted.region, [8, 8, 32, 24]);
    assert.equal(
      adjusted.pivot.rotation_rad,
      -Math.PI / 2,
      "adjusting a rectangle leaves the pivot rotation alone",
    );
    await page.screenshot({
      path: join(captures, "atlas-authoring-adjust-applied.png"),
    });

    // ---- Crop the region without moving the artwork ---------------------
    await page.evaluate(() => window.fixture.mount());
    await dialog.getByRole("checkbox", { name: "Edit regions" }).check();
    await dialog
      .getByRole("option", { name: /body part/ })
      .click();
    const cropBlock = page
      .locator(".atlasAuthoringBlock")
      .filter({ hasText: "Crop region" });
    const cropFields = cropBlock.locator("input[type=number]");
    await cropFields.nth(0).fill("10");
    await cropFields.nth(1).fill("10");
    await cropFields.nth(2).fill("12");
    await cropFields.nth(3).fill("10");
    await cropBlock.getByRole("button", { name: "Crop", exact: true }).click();
    await page.waitForFunction(() =>
      window.fixture
        .attachments()
        .some((entry) => entry.id === "body_slot.body_part" && entry.region?.[2] === 12),
    );
    const cropped = await page.evaluate(() =>
      window.fixture
        .attachments()
        .find((entry) => entry.id === "body_slot.body_part"),
    );
    assert.deepEqual(cropped.region, [10, 10, 12, 10]);
    assert.equal(
      cropped.pivot.rotation_rad,
      -Math.PI / 2,
      "a crop keeps the rotation",
    );
    assert.notDeepEqual(
      cropped.pivot.offset,
      adjusted.pivot.offset,
      "a crop compensates the pivot so the artwork stays put",
    );
    await page.screenshot({
      path: join(captures, "atlas-authoring-crop-applied.png"),
    });

    // ---- The whole-image attachment stays locked ------------------------
    await page.evaluate(() => window.fixture.mount());
    await dialog.getByRole("checkbox", { name: "Edit regions" }).check();
    await dialog
      .getByRole("option", { name: /Body Image/ })
      .click();
    await page.getByText(/samples the whole image/).waitFor();
    assert.equal(
      await page
        .locator(".atlasAuthoringBlock")
        .filter({ hasText: "Crop region" })
        .count(),
      0,
      "a whole-image attachment offers no crop control",
    );
    assert.equal(
      await page
        .locator(".atlasAuthoringBlock")
        .filter({ hasText: "Adjust region" })
        .count(),
      0,
      "a whole-image attachment offers no adjust control",
    );
    await page.screenshot({
      path: join(captures, "atlas-authoring-locked-whole-image.png"),
    });

    // ---- A real attachment lock protects one record only ----------------
    // The lock commands run against the shared WebAssembly store, so every
    // assertion below reads what the store actually kept.
    await page.evaluate(() => window.fixture.mount());
    await dialog.getByLabel("Atlas page").selectOption("body");
    await dialog.getByRole("checkbox", { name: "Edit regions" }).check();
    await dialog.getByRole("option", { name: /body part/ }).click();
    await panel.getByRole("button", { name: "Lock attachment" }).click();
    await page.waitForFunction(
      () => window.fixture.lockedAttachments().includes("body_slot.body_part"),
    );
    assert.deepEqual(
      await page.evaluate(() => window.fixture.lockedAttachments()),
      ["body_slot.body_part"],
      "locking writes the selected attachment into the document",
    );
    // The store refuses a region edit on the locked record and keeps the
    // document byte-identical, which the panel reports as a refusal.
    const lockedBefore = await page.evaluate(() => ({
      document: window.fixture.documentJson(),
      revision: window.fixture.revision(),
    }));
    const refusedEdit = await page.evaluate(() =>
      window.fixture.apply({
        type: "set_image_attachment_region",
        slot: "body_slot",
        attachment: "body_slot.body_part",
        region: { type: "region", region: [0, 0, 4, 4] },
      }),
    );
    assert.equal(refusedEdit.ok, false, "the store refuses a locked region edit");
    assert.match(refusedEdit.message, /lock/i);
    assert.equal(
      await page.evaluate(() => window.fixture.revision()),
      lockedBefore.revision,
    );
    assert.equal(
      await page.evaluate(() => window.fixture.documentJson()),
      lockedBefore.document,
      "a refused locked edit writes nothing",
    );
    // A shared asset rename rewrites every attachment that samples it, so it
    // cannot quietly bypass the lock on texture metadata either.
    const refusedRename = await page.evaluate(() =>
      window.fixture.apply({ type: "rename_asset", from: "body", to: "torso" }),
    );
    assert.equal(
      refusedRename.ok,
      false,
      "a rename that would rewrite a locked attachment is refused",
    );
    // A batch cannot smuggle a locked edit past the lock either: the whole
    // batch is refused, so neither the region nor the texture map moves.
    const refusedBatch = await page.evaluate(() =>
      window.fixture.apply({
        type: "batch",
        commands: [
          {
            type: "set_image_attachment_region",
            slot: "body_slot",
            attachment: "body_slot.body_part",
            region: { type: "region", region: [0, 0, 4, 4] },
          },
          { type: "rename_asset", from: "body", to: "torso" },
        ],
      }),
    );
    assert.equal(refusedBatch.ok, false, "a locked batch is refused");
    assert.equal(
      await page.evaluate(() => window.fixture.documentJson()),
      lockedBefore.document,
      "a refused batch leaves the document byte-identical",
    );
    assert.deepEqual(
      await page.evaluate(() => window.fixture.lockedAttachments()),
      ["body_slot.body_part"],
      "a refused batch keeps the lock list",
    );
    await dialog.getByRole("option", { name: /body part/ }).click();
    await page.getByText(/is locked, so its region/).waitFor();
    await page.screenshot({
      path: join(captures, "atlas-authoring-lock-toggle.png"),
    });

    // A sibling that samples the same sheet stays editable.
    await dialog.getByRole("checkbox", { name: "Edit regions" }).check();
    await dialog.getByRole("button", { name: "Fit page" }).click();
    await dialog.getByRole("button", { name: "Draw region" }).click();
    await drag({ x: 44, y: 2 }, { x: 52, y: 10 });
    await panel.getByRole("button", { name: "Apply", exact: true }).click();
    await page.waitForFunction(() =>
      window.fixture
        .attachments()
        .some((entry) => entry.region?.[0] === 44 && entry.region?.[1] === 2),
    );
    await dialog.getByRole("button", { name: "Draw region" }).click();
    await page.screenshot({
      path: join(captures, "atlas-authoring-lock-unrelated-edit.png"),
    });

    // Undo and redo carry the lock with the rest of the document.
    const lockedDocument = await page.evaluate(() => window.fixture.documentJson());
    await panel.getByRole("button", { name: "Undo" }).click();
    await page.waitForFunction(
      () =>
        !window.fixture
          .attachments()
          .some((entry) => entry.region?.[0] === 44 && entry.region?.[1] === 2),
    );
    assert.deepEqual(
      await page.evaluate(() => window.fixture.lockedAttachments()),
      ["body_slot.body_part"],
      "undo restores the document, not the lock list",
    );
    await panel.getByRole("button", { name: "Redo" }).click();
    await page.waitForFunction(() =>
      window.fixture
        .attachments()
        .some((entry) => entry.region?.[0] === 44 && entry.region?.[1] === 2),
    );

    // Saving and reopening keeps the lock and every region.
    const reopened = await page.evaluate(() => window.fixture.reopenFromBytes());
    assert.deepEqual(
      await page.evaluate(() => window.fixture.lockedAttachments()),
      ["body_slot.body_part"],
      "the lock survives save and reopen",
    );
    assert.equal(reopened.bytes, lockedDocument, "reopening keeps the bytes");

    await dialog.waitFor();
    await dialog.getByRole("option", { name: /body part/ }).click();
    await dialog.getByRole("checkbox", { name: "Edit regions" }).check();
    await page.getByText(/is locked, so its region/).waitFor();
    const stillRefused = await page.evaluate(() =>
      window.fixture.apply({
        type: "set_image_attachment_region",
        slot: "body_slot",
        attachment: "body_slot.body_part",
        region: { type: "region", region: [0, 0, 4, 4] },
      }),
    );
    assert.equal(stillRefused.ok, false, "the reopened lock still refuses");
    assert.equal(
      await page.evaluate(() => window.fixture.view().selected),
      "default/body_slot/body_slot.body_part",
      "the reopened page keeps the selected region",
    );
    await page.screenshot({
      path: join(captures, "atlas-authoring-lock-reopened.png"),
    });

    // Unlocking only removes the selected id and leaves other locks alone.
    await page.evaluate(() =>
      window.fixture.apply({
        type: "set_locked_attachments",
        attachments: ["body_image", "body_slot.body_part"],
      }),
    );
    await page.evaluate(() => window.fixture.mount());
    await dialog.getByLabel("Atlas page").selectOption("body");
    await dialog.getByRole("checkbox", { name: "Edit regions" }).check();
    await dialog.getByRole("option", { name: /body part/ }).click();
    await panel.getByRole("button", { name: "Unlock attachment" }).click();
    await page.waitForFunction(
      () => !window.fixture.lockedAttachments().includes("body_slot.body_part"),
    );
    assert.deepEqual(
      await page.evaluate(() => window.fixture.lockedAttachments()),
      ["body_image"],
      "unlocking preserves every unrelated lock",
    );

    // ---- A refused write leaves the project and the record untouched ---
    await page.evaluate(() => window.fixture.mount());
    await dialog.getByLabel("Atlas page").selectOption("body");
    // Open a record first: a refusal must not disturb the preview either.
    await page
      .locator(".atlasAuthoring input[type=file]")
      .setInputFiles(join(captures, "atlas-valid.atlas.json"));
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll(".atlasAuthoringTable tbody tr")].length === 2,
    );
    const beforeRefusal = await page.evaluate(() => ({
      document: window.fixture.documentJson(),
      revision: window.fixture.revision(),
    }));
    await dialog.getByRole("checkbox", { name: "Edit regions" }).check();
    await dialog.getByRole("button", { name: "Fit page" }).click();
    await dialog.getByRole("button", { name: "Draw region" }).click();
    await drag({ x: 54, y: 36 }, { x: 62, y: 44 });
    // The store refuses a non-positive drawn size; the surface reports it and
    // writes nothing, so the draft is the only thing that disappears.
    await panel.getByLabel("Rig size X").fill("0");
    await panel.getByRole("button", { name: "Apply", exact: true }).click();
    await page.locator(".atlasAuthoringError").first().waitFor();
    assert.equal(
      await page.evaluate(() => window.fixture.revision()),
      beforeRefusal.revision,
      "a refused write leaves the revision alone",
    );
    assert.equal(
      await page.evaluate(() => window.fixture.documentJson()),
      beforeRefusal.document,
      "a refused write leaves the document untouched",
    );
    assert.equal(
      await page.evaluate(
        () =>
          [...document.querySelectorAll(".atlasAuthoringTable tbody tr")].length,
      ),
      2,
      "a refused write leaves the opened record preview untouched",
    );
    await page.screenshot({
      path: join(captures, "atlas-authoring-refusal-untouched.png"),
    });
    await panel.getByRole("button", { name: "Cancel" }).click();
    await dialog.getByRole("button", { name: "Draw region" }).click();

    // ---- A consumed import cannot be applied twice ---------------------
    await page.evaluate(() => window.fixture.mount());
    await dialog.getByLabel("Atlas page").selectOption("body");
    const beforeImport = await page.evaluate(() => ({
      document: window.fixture.documentJson(),
      revision: window.fixture.revision(),
    }));
    await page
      .locator(".atlasAuthoring input[type=file]")
      .setInputFiles(join(captures, "atlas-valid.atlas.json"));
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll(".atlasAuthoringTable tbody tr")].length > 0,
    );
    await panel.getByRole("button", { name: /Import \d+ regions/ }).click();
    await page.waitForFunction(() =>
      window.fixture
        .attachments()
        .some((entry) => entry.id === "body_slot.hand"),
    );
    // The record is consumed: the preview is cleared and the same rows cannot
    // be applied again, so a second run cannot mint suffixed duplicate ids.
    await page.getByText(/Imported \d+ regions in one revision/).waitFor();
    assert.equal(
      await page.locator(".atlasAuthoringTable").count(),
      0,
      "a consumed record leaves no preview behind",
    );
    assert.equal(
      await panel.getByRole("button", { name: /Import \d+ regions/ }).count(),
      0,
      "a consumed record offers no second apply",
    );
    const importedIds = await page.evaluate(() =>
      window.fixture
        .attachments()
        .map((entry) => entry.id)
        .filter((id) => id.startsWith("body_slot.hand") || id.startsWith("body_slot.glove"))
        .sort(),
    );
    await page.screenshot({
      path: join(captures, "atlas-authoring-import-consumed.png"),
    });
    // Undo removes the placements the import made, in one step.
    await panel.getByRole("button", { name: "Undo" }).click();
    await page.waitForFunction(
      () => !window.fixture.attachments().some((entry) => entry.id === "body_slot.hand"),
    );
    assert.equal(
      await page.evaluate(() => window.fixture.documentJson()),
      beforeImport.document,
      "undo restores the document the import replaced",
    );
    await page.screenshot({
      path: join(captures, "atlas-authoring-import-undone.png"),
    });
    // Re-previewing and importing the same file again is idempotent: it
    // updates the same attachments instead of creating suffixed siblings.
    await page
      .locator(".atlasAuthoring input[type=file]")
      .setInputFiles(join(captures, "atlas-valid.atlas.json"));
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll(".atlasAuthoringTable tbody tr")].length > 0,
    );
    await panel.getByRole("button", { name: /Import \d+ regions/ }).click();
    await page.waitForFunction(() =>
      window.fixture
        .attachments()
        .some((entry) => entry.id === "body_slot.hand"),
    );
    assert.deepEqual(
      await page.evaluate(() =>
        window.fixture
          .attachments()
          .map((entry) => entry.id)
          .filter((id) => id.startsWith("body_slot.hand") || id.startsWith("body_slot.glove"))
          .sort(),
      ),
      importedIds,
      "re-importing the same record creates no duplicate attachment ids",
    );
    // Saving and reopening keeps the placed regions, their trim-resolved cells
    // and their undone packing turns.
    await page.evaluate(() => window.fixture.reopenFromBytes());
    assert.deepEqual(
      await page.evaluate(() =>
        window.fixture
          .attachments()
          .filter((entry) => ["body_slot.hand", "body_slot.glove"].includes(entry.id))
          .map((entry) => [entry.id, entry.region, entry.pivot.rotation_rad]),
      ),
      [
        ["body_slot.hand", [41, 31, 6, 4], Math.PI / 2],
        ["body_slot.glove", [4, 36, 6, 6], 0],
      ],
      "the imported regions survive save and reopen",
    );

    // ---- Rename the page asset ------------------------------------------
    // A rename rewrites every attachment that samples the asset, so it is
    // refused while one of them is locked; unlock first, which is also the
    // path that proves explicit unlocking always stays possible.
    await page.evaluate(() =>
      window.fixture.apply({ type: "set_locked_attachments", attachments: [] }),
    );
    await page.evaluate(() => window.fixture.mount());
    await dialog.getByLabel("Atlas page").selectOption("body");
    await dialog.getByRole("checkbox", { name: "Edit regions" }).check();
    await dialog
      .getByRole("option", { name: /body part/ })
      .click();
    await dialog
      .getByRole("option", { name: /Body Image/ })
      .waitFor();
    /**
     * A deterministic sample: fit the page first, so a rename or a history
     * step that recentres the view cannot turn the comparison into a no-op.
     */
    async function fittedGreen() {
      await dialog.getByRole("button", { name: "Fit page" }).click();
      await page.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          ),
      );
      const pixel = await page.evaluate(() => window.fixture.stagePixel(48, 14));
      return pixel;
    }
    const spotBefore = await fittedGreen();
    assert.equal(spotBefore[3], 255, "the page pixel is opaque before the rename");
    assert.ok(
      spotBefore[1] > 100 &&
        spotBefore[1] > spotBefore[0] &&
        spotBefore[1] > spotBefore[2],
      `the page shows its green block before the rename, got ${spotBefore}`,
    );
    await page.screenshot({
      path: join(captures, "atlas-authoring-rename-before.png"),
    });
    await panel.getByLabel("Rename asset").fill("torso");
    await panel.getByRole("button", { name: "Rename", exact: true }).click();
    await page.waitForFunction(() =>
      window.fixture.textureKeys().includes("torso"),
    );
    assert.deepEqual(await page.evaluate(() => window.fixture.textureKeys()), [
      "head",
      "torso",
    ]);
    assert.deepEqual(
      await page.evaluate(() => window.fixture.boundAssets()),
      ["head", "torso"],
      "the browser binding moves to the renamed asset id",
    );
    const torsoImage = await page.evaluate(() =>
      window.fixture.boundImage("torso"),
    );
    assert.equal(torsoImage.problem, undefined);
    assert.equal(torsoImage.width, 64, "the renamed page keeps its width");
    assert.equal(torsoImage.height, 48, "the renamed page keeps its height");
    assert.ok(torsoImage.bytes > 0, "the renamed page keeps its bytes");
    const renamed = await page.evaluate(() =>
      window.fixture
        .attachments()
        .filter((entry) => entry.asset === "torso")
        .map((entry) => entry.id),
    );
    // Every attachment that sampled the old asset followed the rename, and
    // none was added or dropped on the way.
    assert.ok(renamed.includes("body_image"));
    assert.ok(renamed.includes("body_slot.body_part"));
    assert.equal(
      renamed.length,
      await page.evaluate(
        () => window.fixture.attachments().filter((entry) => entry.asset === "torso").length,
      ),
    );
    assert.equal(
      await page.evaluate(
        () => window.fixture.attachments().filter((entry) => entry.asset === "body").length,
      ),
      0,
      "no attachment keeps sampling the old asset id",
    );
    // The renamed page keeps its regions and the selection follows the asset,
    // so the capture shows the list, the outline and the details, not an empty
    // page left over from the old asset id.
    await dialog.getByLabel("Atlas page").selectOption("torso");
    await dialog.getByRole("option", { name: /body part/ }).click();
    assert.ok(
      (await page.locator(".atlasViewerList [role=option]").count()) >= 2,
      "the renamed page still lists its regions",
    );
    assert.equal(
      await page.evaluate(() => window.fixture.view().selected),
      "default/body_slot/body_slot.body_part",
      "the renamed page keeps the selected region linked to its attachment",
    );
    await page.screenshot({
      path: join(captures, "atlas-authoring-rename.png"),
    });
    await page.waitForFunction(() =>
      window.fixture.boundAssets().includes("torso"),
    );
    const renamedRed = await fittedGreen();
    assert.deepEqual(
      renamedRed,
      spotBefore,
      "the renamed stage keeps the same visible pixels",
    );
    assert.equal(renamedRed[3], 255, "the renamed page is not blank");
    // Undo and redo carry the rename; the bound bytes must follow the name in
    // both directions or the same page turns blank in history.
    await panel.getByRole("button", { name: "Undo" }).click();
    await page.waitForFunction(() => window.fixture.textureKeys().includes("body"));
    await page.waitForFunction(() => window.fixture.boundAssets().includes("body"));
    assert.deepEqual(
      await fittedGreen(),
      spotBefore,
      "undo keeps the page pixels",
    );
    await panel.getByRole("button", { name: "Redo" }).click();
    await page.waitForFunction(() => window.fixture.textureKeys().includes("torso"));
    await page.waitForFunction(() => window.fixture.boundAssets().includes("torso"));
    assert.deepEqual(
      await fittedGreen(),
      spotBefore,
      "redo keeps the page pixels",
    );
    // Saving and reopening keeps both the renamed id and the unchanged path,
    // so the reopened stage paints the same bytes instead of a blank page.
    const renameReopened = await page.evaluate(() => window.fixture.reopenFromBytes());
    await page.waitForFunction(() => window.fixture.boundAssets().includes("torso"));
    assert.match(renameReopened.bytes, /"torso"\s*:\s*"parts\/body\.png"/);
    assert.deepEqual(
      await fittedGreen(),
      spotBefore,
      "save and reopen keeps the page pixels",
    );
    // Renaming back keeps the fixture predictable for the import below. The
    // page asset has changed, so the viewer is re-mounted on the renamed page.
    await page.evaluate(() => window.fixture.mount());
    await dialog.getByLabel("Atlas page").selectOption("torso");
    await dialog.getByRole("checkbox", { name: "Edit regions" }).check();
    await dialog
      .getByRole("option", { name: /body part/ })
      .click();
    await panel.getByLabel("Rename asset").fill("body");
    await panel.getByRole("button", { name: "Rename", exact: true }).click();
    await page.waitForFunction(
      () =>
        window.fixture.textureKeys().includes("body") &&
        !window.fixture.textureKeys().includes("torso"),
    );

    // ---- Import a packed sheet, previewed before it is applied ----------
    await page.evaluate(() => window.fixture.mount());
    await dialog.getByLabel("Atlas page").selectOption("body");
    const file = page.locator(".atlasAuthoring input[type=file]");
    const invalidPath = join(captures, "atlas-invalid.atlas.json");
    await writeFile(
      invalidPath,
      JSON.stringify(
        packedRecord([
          { asset: "boot", x: 60, y: 40, width: 8, height: 8 },
        ]),
        null,
        2,
      ),
    );
    await file.setInputFiles(invalidPath);
    await page.getByRole("table").waitFor();
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll(".atlasAuthoringTable tbody tr")].filter(
          (row) => row.dataset.status === "invalid",
        ).length === 1,
    );
    const rows = page.locator(".atlasAuthoringTable tbody tr");
    assert.equal(await rows.count(), 3);
    assert.match(await rows.nth(2).innerText(), /boot[\s\S]*invalid/);
    assert.equal(
      await panel.getByRole("button", { name: /Import \d+ regions/ }).isDisabled(),
      true,
      "an invalid entry blocks the whole import",
    );
    await page.screenshot({
      path: join(captures, "atlas-authoring-import-invalid.png"),
    });
    await writeFile(validPath, JSON.stringify(packedRecord(), null, 2));
    await file.setInputFiles(validPath);
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll(".atlasAuthoringTable tbody tr")].every(
          (row) => row.dataset.status !== "invalid",
        ),
    );
    assert.match(await rows.nth(0).innerText(), /hand[\s\S]*90°/);
    assert.match(await rows.nth(0).innerText(), /create/);
    // The loaded record is named, not implied.
    const loaded = page.locator(".atlasAuthoringLoaded");
    await loaded.waitFor();
    const loadedText = await loaded.innerText();
    assert.match(loadedText, /atlas-valid\.atlas\.json/);
    assert.match(loadedText, /avengine\.texture-atlas · v2/);
    assert.match(loadedText, /Regions[\s\S]*2/);
    await page.screenshot({
      path: join(captures, "atlas-authoring-import-preview.png"),
    });
    await panel.getByRole("button", { name: "Import 2 regions" }).click();
    await page.waitForFunction(() =>
      window.fixture
        .attachments()
        .some((entry) => entry.id === "body_slot.hand"),
    );
    const imported = await page.evaluate(() =>
      window.fixture.attachments().filter((entry) =>
        ["body_slot.hand", "body_slot.glove"].includes(entry.id),
      ),
    );
    assert.equal(imported.length, 2);
    const hand = imported.find((entry) => entry.id === "body_slot.hand");
    // Trim and the quarter turn are resolved by the store: the region is the
    // visible cell and the size is that cell, with the packing turn undone.
    // A 90° turn maps the trim's source corners into the cell: the visible
    // rectangle is the cell origin plus the rotated inset.
    assert.deepEqual(hand.region, [41, 31, 6, 4]);
    assert.equal(hand.pivot.rotation_rad, Math.PI / 2);
    const glove = imported.find((entry) => entry.id === "body_slot.glove");
    assert.deepEqual(glove.region, [4, 36, 6, 6]);
    assert.equal(glove.pivot.rotation_rad, 0);
    await page.screenshot({
      path: join(captures, "atlas-authoring-import-applied.png"),
    });

    // ---- A long record stays reachable when the panel scrolls ----------
    await page.evaluate(() => window.fixture.mount());
    await dialog.getByLabel("Atlas page").selectOption("body");
    const manyPath = join(captures, "atlas-many.atlas.json");
    await writeFile(
      manyPath,
      JSON.stringify({
        format: "avengine.texture-atlas",
        version: 1,
        image: "body.atlas.png",
        size: { width: 64, height: 48 },
        regions: Array.from({ length: 8 }, (_, index) => ({
          asset: `part_${index + 1}`,
          x: index * 8,
          y: 0,
          width: 8,
          height: 8,
        })),
      }),
    );
    await page
      .locator(".atlasAuthoring input[type=file]")
      .setInputFiles(manyPath);
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll(".atlasAuthoringTable tbody tr")].length === 8,
    );
    const side = page.locator(".atlasViewerSide");
    await side.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    const importAction = panel.getByRole("button", { name: "Import 8 regions" });
    await importAction.focus();
    assert.equal(
      await page.evaluate(() => document.activeElement?.textContent),
      "Import 8 regions",
      "the import action is reachable from the keyboard",
    );
    assert.equal(await importAction.isVisible(), true);
    await page.screenshot({
      path: join(captures, "atlas-authoring-import-scrolled.png"),
    });
    // Scrolling back up reaches the first row, so a long preview is readable
    // from either end without losing the table.
    await side.evaluate((element) => {
      element.scrollTop = 0;
    });
    await page.locator(".atlasAuthoringTable tbody tr").first().scrollIntoViewIfNeeded();
    assert.equal(
      await page.locator(".atlasAuthoringTable tbody tr").first().isVisible(),
      true,
      "the first region row is reachable",
    );
    // A truncated path and slot keep their full text as a tooltip.
    await page.evaluate(() => window.fixture.mount());
    await dialog.getByRole("option", { name: /body part/ }).click();
    assert.equal(
      await page.locator(".atlasViewerDetails dd").nth(1).getAttribute("title"),
      "Body Slot (body_slot)",
    );
    await page
      .locator(".atlasAuthoring")
      .getByRole("button", { name: "Clear file" })
      .click();

    // ---- A version 1 record still imports unchanged --------------------
    await page.evaluate(() => window.fixture.mount());
    await dialog.getByLabel("Atlas page").selectOption("body");
    const legacyPath = join(captures, "atlas-legacy.atlas.json");
    await writeFile(
      legacyPath,
      JSON.stringify({
        format: "avengine.texture-atlas",
        version: 1,
        image: "body.atlas.png",
        size: { width: 64, height: 48 },
        padding: 1,
        regions: [
          { asset: "boot_a", path: "parts/a.png", x: 2, y: 2, width: 5, height: 5 },
          { asset: "boot_b", path: "parts/b.png", x: 8, y: 2, width: 5, height: 4 },
        ],
      }),
    );
    await page.locator(".atlasAuthoring input[type=file]").setInputFiles(legacyPath);
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll(".atlasAuthoringTable tbody tr")].length === 2,
    );
    await page.screenshot({
      path: join(captures, "atlas-authoring-import-legacy-preview.png"),
    });
    await panel.getByRole("button", { name: "Import 2 regions" }).click();
    await page.waitForFunction(() =>
      window.fixture
        .attachments()
        .some((entry) => entry.id === "body_slot.boot_b"),
    );
    const legacy = await page.evaluate(() =>
      window.fixture.attachments().filter((entry) =>
        ["body_slot.boot_a", "body_slot.boot_b"].includes(entry.id),
      ),
    );
    // Version 1 names no source, trim or turn: the cell is the region and the
    // attachment carries no rotation.
    assert.deepEqual(
      legacy.map((entry) => [entry.id, entry.region, entry.pivot.rotation_rad]),
      [
        ["body_slot.boot_a", [2, 2, 5, 5], 0],
        ["body_slot.boot_b", [8, 2, 5, 4], 0],
      ],
    );

    // ---- A whole-texture lock refuses an unused placement first --------
    await page.evaluate(() => window.fixture.mount());
    await dialog.getByLabel("Atlas page").selectOption("body");
    // Lock the sheet through the same document command the viewer's own
    // control writes, then import into a slot that holds no `body` yet: a
    // naive plan would mint a dummy attachment the store then refuses.
    await page.evaluate(() =>
      window.fixture.apply({ type: "set_locked_assets", assets: ["body"] }),
    );
    await page.evaluate(() => window.fixture.mount());
    const lockedPath = join(captures, "atlas-locked-sheet.atlas.json");
    await writeFile(
      lockedPath,
      JSON.stringify({
        format: "avengine.texture-atlas",
        version: 2,
        image: "body.atlas.png",
        size: { width: 64, height: 48 },
        padding: 1,
        regions: [
          { asset: "body", path: "parts/body.png", x: 2, y: 2, width: 6, height: 6 },
        ],
      }),
    );
    await page
      .locator(".atlasAuthoring input[type=file]")
      .setInputFiles(lockedPath);
    await panel.getByLabel("Target slot").selectOption("arm_slot");
    await page.waitForFunction(
      () =>
        document.querySelectorAll('.atlasAuthoringTable tbody tr[data-status="invalid"]')
          .length === 1,
    );
    const lockedRow = page.locator(
      '.atlasAuthoringTable tbody tr[data-status="invalid"]',
    );
    assert.match(await lockedRow.innerText(), /body[\s\S]*invalid/);
    assert.match(await lockedRow.getAttribute("title"), /texture body is locked/);
    assert.equal(
      await panel.getByRole("button", { name: /Import \d+ regions/ }).isDisabled(),
      true,
      "a locked texture blocks the atomic import before it is attempted",
    );
    // No dummy attachment appears in the target slot for the unused region.
    assert.equal(
      await page.evaluate(() =>
        window.fixture
          .attachments()
          .some((entry) => entry.id === "arm_slot.body"),
      ),
      false,
    );
    await page.screenshot({
      path: join(captures, "atlas-authoring-import-locked-sheet.png"),
    });
    // Unlocking the same sheet makes the same record placeable again.
    await page.evaluate(() =>
      window.fixture.apply({ type: "set_locked_assets", assets: [] }),
    );
    await page.evaluate(() => window.fixture.mount());
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll(".atlasAuthoringTable tbody tr")].every(
          (row) => row.dataset.status !== "invalid",
        ),
    );
    assert.equal(
      await panel.getByRole("button", { name: "Import 1 region" }).isDisabled(),
      false,
    );
    await page.screenshot({
      path: join(captures, "atlas-authoring-import-locked-sheet-unlocked.png"),
    });
    await page
      .locator(".atlasAuthoring")
      .getByRole("button", { name: "Clear file" })
      .click();

    // ---- Explicit unplaced declarations stay declarations ---------------
    await page.evaluate(() => window.fixture.mount());
    await dialog.getByLabel("Atlas page").selectOption("body");
    const unplacedPath = join(captures, "atlas-unplaced.atlas.json");
    await writeFile(
      unplacedPath,
      JSON.stringify({
        format: "avengine.texture-atlas",
        version: 2,
        image: "body.atlas.png",
        size: { width: 64, height: 48 },
        padding: 1,
        regions: [
          { asset: "boot_c", path: "parts/c.png", x: 2, y: 2, width: 5, height: 5 },
        ],
        // `scarf` is declared but packs no region, so it is explicitly
        // unplaced; the echo of `boot_c` matches a real region.
        assets: [
          { asset: "scarf", path: "parts/scarf.png", note: "a member this reader does not model" },
          { asset: "boot_c" },
        ],
      }),
    );
    await page
      .locator(".atlasAuthoring input[type=file]")
      .setInputFiles(unplacedPath);
    await page.waitForFunction(
      () =>
        document.querySelectorAll(".atlasAuthoringTable tbody tr").length === 2,
    );
    const unplacedRows = page.locator(
      '.atlasAuthoringTable tbody tr[data-status="unplaced"]',
    );
    assert.equal(await unplacedRows.count(), 1, "one unplaced declaration");
    assert.match(await unplacedRows.innerText(), /scarf/);
    // An unplaced declaration names no attachment and invents no rectangle.
    assert.match(await unplacedRows.innerText(), /—/);
    // The record's unknown member travels in the one command the import sends.
    await page.screenshot({
      path: join(captures, "atlas-authoring-import-unplaced.png"),
    });
    await panel.getByRole("button", { name: "Import 1 region" }).click();
    await page.waitForFunction(() =>
      window.fixture
        .attachments()
        .some((entry) => entry.id === "body_slot.boot_c"),
    );
    const unplaced = await page.evaluate(() => ({
      attachments: window.fixture.attachments(),
      commands: window.fixture.commands,
    }));
    // No dummy attachment appears for the declaration: nothing samples scarf.
    assert.equal(
      unplaced.attachments.some((entry) => entry.asset === "scarf"),
      false,
      "an unplaced declaration gets no attachment",
    );
    const unplacedCommand = unplaced.commands.findLast(
      (command) => command.type === "import_atlas_metadata",
    );
    assert.equal(unplacedCommand.atlas.assets[0].note, "a member this reader does not model");
    await page.screenshot({
      path: join(captures, "atlas-authoring-import-unplaced-applied.png"),
    });

    // ---- The controls follow the interface language ---------------------
    await page.evaluate(() => window.fixture.mount());
    await dialog.getByRole("checkbox", { name: "Edit regions" }).check();
    await page.evaluate(() => window.fixture.setLanguage("ru"));
    // The whole dialog re-labels, including its accessible name.
    const russian = page.getByRole("dialog", {
      name: "Просмотр текстурного атласа",
    });
    await russian.getByRole("checkbox", { name: "Правка областей" }).waitFor();
    await russian.getByRole("button", { name: "Нарисовать область" }).waitFor();
    await russian.getByRole("option", { name: /body part/ }).click();
    await page.getByText("Обрезать область").waitFor();
    await page.screenshot({
      path: join(captures, "atlas-authoring-ru.png"),
    });
    // The write status follows the interface language too: an edit made in
    // Russian reports in Russian, and the earlier one is not frozen in English.
    await page.evaluate(() => window.fixture.mount());
    await russian.getByRole("checkbox", { name: "Правка областей" }).check();
    await russian.getByRole("button", { name: "Вписать страницу" }).click();
    const russianDraw = russian.getByRole("button", {
      name: "Нарисовать область",
    });
    if ((await russianDraw.getAttribute("aria-pressed")) !== "true")
      await russianDraw.click();
    await drag({ x: 2, y: 40 }, { x: 10, y: 46 });
    await panel.getByRole("button", { name: "Применить" }).click();
    await russian.getByText("Записано одной ревизией.").waitFor();
    await page.screenshot({
      path: join(captures, "atlas-authoring-ru-status.png"),
    });
    await russianDraw.click();
    await page.evaluate(() => window.fixture.setLanguage("en"));
    await dialog.getByRole("checkbox", { name: "Edit regions" }).waitFor();
    await page
      .getByRole("dialog", { name: "Texture atlas viewer" })
      .waitFor();

    assert.deepEqual(errors, [], "no page or console errors");
  } finally {
    await browser?.close();
    await server.close();
  }
});
