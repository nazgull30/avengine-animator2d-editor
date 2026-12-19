// The atlas correction sequence in real Chromium: one unmarked page is
// segmented, then a proposal is re-bounded to a single 18 x 14 crop, another is
// split, the split halves are merged through checked rows, and the merged one is
// rejected. Nothing is written until Apply, and the apply writes exactly the
// corrected geometry as one revision, one batch and one undo step.
//
//   NODE_PATH=<playwright-modules> node --test tests/atlas-corrections.mjs
//
// Captures are written under TEST_CAPTURE_DIR (default
// ../../runs/atlas-corrections) for the visual review: the selected controls,
// the corrected preview, the corrected apply and the scrolled Russian rows.

import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const editor = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const captures =
  process.env.TEST_CAPTURE_DIR ??
  resolve(editor, "../../runs/atlas-corrections");

function watch(errors, page) {
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && !/WebSocket|\[vite\]/.test(message.text()))
      errors.push(message.text());
  });
}

/** The rectangular rows the preview offers, sorted so row order is not asserted. */
async function proposals(panel) {
  const listed = await panel
    .locator(".atlasSuggestionsList [role=option] .atlasSuggestionsRect")
    .allTextContents();
  return [...listed].sort();
}

/** One row's checkbox, addressed by the rectangle the row reports. */
function rowCheckbox(panel, rect) {
  return panel
    .locator(".atlasSuggestionsRow")
    .filter({ hasText: rect })
    .locator('input[type="checkbox"]');
}

test("a corrected crop applies once and undo/redo carry it", async () => {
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
      viewport: { width: 1280, height: 900 },
      deviceScaleFactor: 1,
    });
    page.setDefaultTimeout(20000);
    const errors = [];
    watch(errors, page);
    await page.route("**/atlas-corrections-test.html", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><body><script type="module" src="/tests/atlas-corrections.browser.jsx"></script></body>`,
      }),
    );
    await page.goto(origin + "atlas-corrections-test.html");
    await page.waitForFunction(() => window.fixture);
    await page.evaluate(() => window.fixture.load());
    await page.evaluate(() => window.fixture.mount());
    const dialog = page.getByRole("dialog", { name: "Texture atlas viewer" });
    await dialog.waitFor();

    // ---- An unmarked page starts with no region and no history ------------
    await dialog
      .getByRole("combobox", { name: "Atlas page" })
      .selectOption("unmarked");
    const panel = page.locator(".atlasSuggestions");
    await panel.waitFor();
    assert.equal(await page.evaluate(() => window.fixture.view().regions), 0);
    const before = await page.evaluate(() => window.fixture.documentJson());
    const revisionBefore = await page.evaluate(() =>
      window.fixture.revision(),
    );

    // ---- Segment: two proposals, one filtered, no correction yet ----------
    await panel.getByRole("button", { name: "Suggest regions" }).click();
    await page.waitForFunction(
      () => window.fixture.view().suggestions === "2",
    );
    // The count line is addressed by its label, not by a plural, so a single
    // accepted region still finds it.
    const counts = panel.getByRole("status").filter({ hasText: /\bproposals?\b/ });
    assert.equal(
      await counts.textContent(),
      "2 proposals · 1 filtered · 0 corrections",
    );
    assert.deepEqual(await proposals(panel), [
      "40, 6, 14 × 14",
      "8, 8, 20 × 14",
    ]);

    // ---- Select the crop target and read the editable bounds -------------
    const rows = panel.locator(".atlasSuggestionsList [role=option]");
    await rows.filter({ hasText: "8, 8, 20 × 14" }).click();
    assert.notEqual(
      await page.evaluate(() => window.fixture.view().active),
      "",
      "selecting a proposal makes it active",
    );
    const fields = panel.locator(".atlasSuggestionFields input[type=number]");
    assert.deepEqual(
      await fields.evaluateAll((inputs) => inputs.map((input) => input.value)),
      ["8", "8", "20", "14"],
      "the bounds follow the active proposal",
    );
    const cropHint = panel.getByText(
      "The rectangle keeps the ink inside it; type whole page pixels.",
    );
    await cropHint.waitFor();

    // ---- Re-bounds to the single 18 x 14 crop, still a correction --------
    await fields.nth(2).fill("18");
    await page.screenshot({
      path: join(captures, "atlas-corrections-controls.png"),
    });
    await panel.getByRole("button", { name: "Apply bounds" }).click();
    await page.waitForFunction(() =>
      [...document.querySelectorAll(".atlasSuggestionsRect")].some((node) =>
        node.textContent?.includes("8, 8, 18 × 14"),
      ),
    );
    assert.deepEqual(await proposals(panel), [
      "40, 6, 14 × 14",
      "8, 8, 18 × 14",
    ]);
    assert.equal(
      await counts.textContent(),
      "2 proposals · 1 filtered · 1 correction",
    );

    // ---- Split the faint proposal at page pixel 47 -----------------------
    await rows.filter({ hasText: "40, 6, 14 × 14" }).click();
    const splitAt = panel.locator(
      '.atlasSuggestionsField input[type="number"]',
    );
    assert.equal(await splitAt.inputValue(), "47");
    await panel.getByRole("button", { name: "Split", exact: true }).click();
    await page.waitForFunction(
      () => window.fixture.view().suggestions === "3",
    );
    assert.deepEqual(await proposals(panel), [
      "40, 6, 7 × 14",
      "47, 6, 7 × 14",
      "8, 8, 18 × 14",
    ]);
    assert.equal(
      await counts.textContent(),
      "3 proposals · 1 filtered · 2 corrections",
    );

    // ---- Merge the split halves through the checked rows -----------------
    await rowCheckbox(panel, "40, 6, 7 × 14").check();
    await rowCheckbox(panel, "47, 6, 7 × 14").check();
    assert.equal(await page.evaluate(() => window.fixture.view().checked), "2");
    const merge = panel.getByRole("button", { name: "Merge 2" });
    assert.equal(await merge.isEnabled(), true);
    await merge.click();
    await page.waitForFunction(
      () => window.fixture.view().suggestions === "2",
    );
    assert.deepEqual(await proposals(panel), [
      "40, 6, 14 × 14",
      "8, 8, 18 × 14",
    ]);
    assert.equal(
      await counts.textContent(),
      "2 proposals · 1 filtered · 3 corrections",
    );
    const mergedText = await rows
      .filter({ hasText: "40, 6, 14 × 14" })
      .textContent();
    assert.match(mergedText ?? "", /merged/);
    assert.equal(
      await page.evaluate(() => window.fixture.view().checked),
      "0",
      "a merge consumes the checked rows",
    );

    // ---- Reject the merged proposal: the crop is the only one left -------
    await rows.filter({ hasText: "40, 6, 14 × 14" }).click();
    await panel.getByRole("button", { name: "Reject" }).click();
    await page.waitForFunction(
      () => window.fixture.view().suggestions === "1",
    );
    assert.deepEqual(await proposals(panel), ["8, 8, 18 × 14"]);
    assert.equal(
      await counts.textContent(),
      "1 proposal · 2 filtered · 4 corrections",
    );
    assert.match(
      (await panel.textContent()) ?? "",
      /Nothing is written until Apply\./,
    );

    // Every correction so far left the document and its revision untouched.
    assert.equal(
      await page.evaluate(() => window.fixture.documentJson()),
      before,
      "a correction never writes",
    );
    assert.equal(
      await page.evaluate(() => window.fixture.revision()),
      revisionBefore,
    );
    await page.screenshot({
      path: join(captures, "atlas-corrections-preview.png"),
    });

    // ---- Apply writes the corrected geometry as one batch, one revision --
    await panel.getByRole("button", { name: "Apply 1 region" }).click();
    await page.waitForFunction(() =>
      window.fixture
        .attachments()
        .some((entry) => entry.id === "body_slot.unmarked.region_1"),
    );
    const created = await page.evaluate(() =>
      window.fixture
        .attachments()
        .filter((entry) => entry.id.includes("unmarked")),
    );
    assert.deepEqual(
      created.map((entry) => [entry.id, entry.asset, entry.region]),
      [["body_slot.unmarked.region_1", "unmarked", [8, 8, 18, 14]]],
      "the apply carries the corrected 18 x 14 crop, not the original two rectangles",
    );
    assert.equal(created[0].kind, "image");
    assert.deepEqual(created[0].size, { x: 18, y: 14 });
    assert.equal(
      await page.evaluate(() => window.fixture.revision()),
      revisionBefore + 1,
      "one apply is one revision",
    );
    const batches = await page.evaluate(() =>
      window.fixture.commands.filter((command) => command.type === "batch"),
    );
    assert.equal(batches.length, 1);
    assert.equal(batches[0].commands.length, 1);
    await page
      .getByText("Written in one revision.", { exact: true })
      .waitFor();
    await page.waitForFunction(
      () => document.querySelectorAll(".atlasSuggestions").length === 0,
    );
    await page.screenshot({
      path: join(captures, "atlas-corrections-applied.png"),
    });

    // ---- Undo removes the batch; redo restores the corrected crop --------
    // The undo and redo controls live in the authoring panel's edit mode.
    await page.locator(".atlasAuthoringToggle").click();
    await page
      .locator(".atlasAuthoring")
      .getByRole("button", { name: "Undo", exact: true })
      .click();
    await page.waitForFunction(
      () =>
        window.fixture
          .attachments()
          .filter((entry) => entry.id.includes("unmarked")).length === 0,
    );
    assert.equal(
      await page.evaluate(() => window.fixture.documentJson()),
      before,
      "undo returns the document byte for byte",
    );
    // An undo is itself a revision: the document moves forward, byte for byte
    // back to the state before the apply.
    assert.equal(
      await page.evaluate(() => window.fixture.revision()),
      revisionBefore + 2,
    );
    await dialog.waitFor();
    await page
      .locator(".atlasAuthoring")
      .getByRole("button", { name: "Redo", exact: true })
      .click();
    await page.waitForFunction(
      () =>
        window.fixture
          .attachments()
          .filter((entry) => entry.id.includes("unmarked")).length === 1,
    );
    const restored = await page.evaluate(() =>
      window.fixture
        .attachments()
        .find((entry) => entry.id === "body_slot.unmarked.region_1"),
    );
    assert.deepEqual(restored.region, [8, 8, 18, 14]);
    assert.deepEqual(restored.size, { x: 18, y: 14 });
    assert.equal(
      await page.evaluate(() => window.fixture.revision()),
      revisionBefore + 3,
    );

    // ---- The Russian interface names the same corrected controls ---------
    await page.evaluate(() => window.fixture.load());
    await page.evaluate(() => window.fixture.setLanguage("ru"));
    await page.evaluate(() => window.fixture.mount());
    const russian = page.getByRole("dialog", {
      name: "Просмотр текстурного атласа",
    });
    await russian
      .getByRole("combobox", { name: "Страница атласа" })
      .selectOption("unmarked");
    const russianPanel = page.locator(".atlasSuggestions");
    await russianPanel
      .getByRole("button", { name: "Предложить области" })
      .click();
    await page.waitForFunction(
      () => window.fixture.view().suggestions === "2",
    );
    await russianPanel
      .getByText("Предложенные области")
      .first()
      .waitFor();
    const russianRows = russianPanel.locator(
      ".atlasSuggestionsList [role=option]",
    );
    await russianRows.filter({ hasText: "8, 8, 20 × 14" }).click();
    const russianFields = russianPanel.locator(
      ".atlasSuggestionFields input[type=number]",
    );
    await russianFields.nth(2).fill("18");
    await russianPanel
      .getByRole("button", { name: "Применить границы" })
      .click();
    await page.waitForFunction(() =>
      [...document.querySelectorAll(".atlasSuggestionsRect")].some((node) =>
        node.textContent?.includes("8, 8, 18 × 14"),
      ),
    );
    await russianRows.filter({ hasText: "40, 6, 14 × 14" }).click();
    await russianPanel.getByRole("button", { name: "Отклонить" }).click();
    await page.waitForFunction(
      () => window.fixture.view().suggestions === "1",
    );
    assert.equal(
      await russianPanel
        .getByRole("status")
        .filter({ hasText: "предложений" })
        .textContent(),
      "Предложений: 1 · отфильтровано: 2 · правок: 2",
    );
    const russianApply = russianPanel.getByRole("button", {
      name: "Применить областей: 1",
    });
    await russianApply.waitFor();
    await russianApply.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: join(captures, "atlas-corrections-ru.png"),
    });
    assert.match(
      (await russianPanel.textContent()) ?? "",
      /До «Применить» ничего не записывается\./,
    );

    assert.deepEqual(errors, [], "no page or console errors");
  } finally {
    await browser?.close();
    await server.close();
  }
});
