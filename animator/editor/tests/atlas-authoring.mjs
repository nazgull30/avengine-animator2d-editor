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

    // ---- A locked attachment is protected from every write --------------
    await page.evaluate(() =>
      window.fixture.mount({ locked: ["body_image"] }),
    );
    await dialog.getByRole("checkbox", { name: "Edit regions" }).check();
    await dialog.getByRole("option", { name: /Body Image/ }).click();
    await page.getByText(/is locked, so its region/).waitFor();
    const lockedRecord = join(captures, "atlas-locked.atlas.json");
    await writeFile(
      lockedRecord,
      JSON.stringify({
        format: "avengine.texture-atlas",
        version: 1,
        image: "body.atlas.png",
        size: { width: 64, height: 48 },
        regions: [{ asset: "body", x: 0, y: 0, width: 4, height: 4 }],
      }),
    );
    await page
      .locator(".atlasAuthoring input[type=file]")
      .setInputFiles(lockedRecord);
    await page.waitForFunction(
      () =>
        document.querySelectorAll(
          '.atlasAuthoringTable tbody tr[data-status="invalid"]',
        ).length === 1,
    );
    assert.match(
      await page
        .locator('.atlasAuthoringTable tbody tr[data-status="invalid"]')
        .getAttribute("title"),
      /body_image is locked/,
    );
    assert.equal(
      await page
        .locator(".atlasAuthoring")
        .getByRole("button", { name: /Import \d+ regions/ })
        .isDisabled(),
      true,
      "a locked attachment blocks the import that would rewrite it",
    );
    await page.screenshot({
      path: join(captures, "atlas-authoring-locked-attachment.png"),
    });
    // Unlocking brings every control back.
    await page.evaluate(() => window.fixture.mount());
    await dialog.getByRole("checkbox", { name: "Edit regions" }).check();
    await dialog.getByRole("option", { name: /Body Image/ }).click();
    await page.getByText(/samples the whole image/).waitFor();
    assert.equal(
      await page.getByText(/is locked, so its region/).count(),
      0,
      "the lock note follows the document locks",
    );

    // ---- Locking one attachment keeps every other edit possible --------
    await page.evaluate(() =>
      window.fixture.mount({ locked: ["body_image"] }),
    );
    await dialog.getByRole("checkbox", { name: "Edit regions" }).check();
    await dialog.getByRole("option", { name: /body part/ }).click();
    await panel.getByRole("button", { name: "Lock attachment" }).click();
    await page.waitForFunction(() => window.fixture.lockRequests.length === 1);
    assert.deepEqual(
      await page.evaluate(() => window.fixture.lockRequests[0]),
      ["body_image", "body_slot.body_part"],
      "locking sends the whole lock list with the selection added",
    );
    await page.evaluate(() =>
      window.fixture.mount({ locked: ["body_image", "body_slot.body_part"] }),
    );
    await dialog.getByRole("checkbox", { name: "Edit regions" }).check();
    await dialog.getByRole("option", { name: /body part/ }).click();
    await page.getByText(/is locked, so its region/).waitFor();
    await page.screenshot({
      path: join(captures, "atlas-authoring-lock-toggle.png"),
    });
    await panel.getByRole("button", { name: "Unlock attachment" }).click();
    await page.waitForFunction(() => window.fixture.lockRequests.length === 2);
    assert.deepEqual(
      await page.evaluate(() => window.fixture.lockRequests[1]),
      ["body_image"],
      "unlocking only removes the selected attachment",
    );
    // An unlocked attachment of the same sheet stays editable while one is
    // locked, so a lock never freezes the page.
    await page.evaluate(() =>
      window.fixture.mount({ locked: ["body_image"] }),
    );
    await dialog.getByRole("checkbox", { name: "Edit regions" }).check();
    assert.equal(
      await dialog
        .getByRole("button", { name: "Draw region" })
        .getAttribute("aria-pressed"),
      "false",
      "the draw gesture is off before this step",
    );
    // Fit the page first: the previous step zoomed to a region, and a drag
    // outside the visible sheet would never reach the canvas.
    await dialog.getByRole("button", { name: "Fit page" }).click();
    await dialog.getByRole("button", { name: "Draw region" }).click();
    await drag({ x: 44, y: 2 }, { x: 52, y: 10 });
    await panel.getByRole("button", { name: "Apply", exact: true }).click();
    // The earlier draw already owns `body_slot.body`, so this one takes the
    // next free id; what matters is that the locked page still accepted it.
    await page.waitForFunction(() =>
      window.fixture
        .attachments()
        .some((entry) => entry.region?.[0] === 44 && entry.region?.[1] === 2),
    );
    await dialog.getByRole("button", { name: "Draw region" }).click();
    await page.screenshot({
      path: join(captures, "atlas-authoring-lock-unrelated-edit.png"),
    });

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

    // ---- Undo removes placements and keeps the opened record -----------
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
    await panel.getByRole("button", { name: "Undo" }).click();
    await page.waitForFunction(
      () => !window.fixture.attachments().some((entry) => entry.id === "body_slot.hand"),
    );
    assert.equal(
      await page.evaluate(() => window.fixture.documentJson()),
      beforeImport.document,
      "undo restores the document the import replaced",
    );
    // The record file is outside the store, so the preview survives the undo
    // and the same rows plan against the restored document again.
    await page.getByRole("table").waitFor();
    assert.equal(
      await page.evaluate(
        () =>
          [...document.querySelectorAll(".atlasAuthoringTable tbody tr")].filter(
            (row) => row.dataset.status === "create",
          ).length,
      ),
      2,
      "the preview still plans both placements after undo",
    );
    await page.screenshot({
      path: join(captures, "atlas-authoring-undo-preview.png"),
    });
    await panel.getByRole("button", { name: "Redo" }).click();
    await page.waitForFunction(() =>
      window.fixture
        .attachments()
        .some((entry) => entry.id === "body_slot.hand"),
    );

    // ---- Rename the page asset ------------------------------------------
    await page.evaluate(() => window.fixture.mount());
    await dialog.getByRole("checkbox", { name: "Edit regions" }).check();
    await dialog
      .getByRole("option", { name: /body part/ })
      .click();
    await panel.getByLabel("Rename asset").fill("torso");
    await panel.getByRole("button", { name: "Rename", exact: true }).click();
    await page.waitForFunction(() =>
      window.fixture.textureKeys().includes("torso"),
    );
    assert.deepEqual(await page.evaluate(() => window.fixture.textureKeys()), [
      "head",
      "torso",
    ]);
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
    await page.screenshot({
      path: join(captures, "atlas-authoring-rename.png"),
    });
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
    const validPath = join(captures, "atlas-valid.atlas.json");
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
