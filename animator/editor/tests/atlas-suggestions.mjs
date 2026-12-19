// Atlas region suggestions in real Chromium: an unmarked page is segmented,
// the preview reports confidence, ambiguity and filtered counts, a proposal is
// re-bounded, rejected, merged and split without writing anything, and only
// the apply writes — as one revision that undo removes.
//
//   NODE_PATH=<playwright-modules> node --test tests/atlas-suggestions.mjs
//
// Captures are written under TEST_CAPTURE_DIR (default
// ../../runs/atlas-suggestions) for the visual review.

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
  resolve(editor, "../../runs/atlas-suggestions");

function watch(errors, page) {
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && !/WebSocket|\[vite\]/.test(message.text()))
      errors.push(message.text());
  });
}

test("alpha suggestions preview, correct and apply as one revision", async () => {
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
    await page.route("**/atlas-suggestions-test.html", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><body><script type="module" src="/tests/atlas-suggestions.browser.jsx"></script></body>`,
      }),
    );
    await page.goto(origin + "atlas-suggestions-test.html");
    await page.waitForFunction(() => window.fixture);
    await page.evaluate(() => window.fixture.load());
    await page.evaluate(() => window.fixture.mount());
    const dialog = page.getByRole("dialog", { name: "Texture atlas viewer" });
    await dialog.waitFor();

    // ---- An unmarked page is the only page that offers suggestions ------
    await dialog
      .getByRole("combobox", { name: "Atlas page" })
      .selectOption("unmarked");
    const panel = page.locator(".atlasSuggestions");
    await panel.waitFor();
    assert.equal(
      await page.evaluate(() => window.fixture.view().regions),
      0,
      "the page starts with no authored region",
    );
    const before = await page.evaluate(() => window.fixture.documentJson());

    // ---- Segment, then read confidence, ambiguity and filtered counts ---
    await panel.getByRole("button", { name: "Suggest regions" }).click();
    await page.waitForFunction(
      () => window.fixture.view().suggestions === "2",
    );
    const counts = await panel
      .getByRole("status")
      .filter({ hasText: "proposals" })
      .textContent();
    assert.match(counts ?? "", /2 proposals/);
    assert.match(counts ?? "", /1 filtered/);
    assert.match(counts ?? "", /0 corrections/);
    const rows = panel.locator(".atlasSuggestionsList [role=option]");
    assert.equal(await rows.count(), 2);
    await rows.filter({ hasText: "8, 8, 20 × 14" }).click();
    const optionText = await rows
      .filter({ hasText: "8, 8, 20 × 14" })
      .textContent();
    assert.match(optionText ?? "", /8, 8, 20 × 14/);
    assert.match(optionText ?? "", /Confidence \d+%/);
    assert.match(optionText ?? "", /Ambiguity/);
    await page.screenshot({
      path: join(captures, "atlas-suggestions-preview.png"),
    });

    // ---- Editable bounds stay a correction, not a write -----------------
    const fields = panel.locator(".atlasSuggestionFields input[type=number]");
    assert.equal(await fields.count(), 4);
    await fields.nth(2).fill("18");
    await panel.getByRole("button", { name: "Apply bounds" }).click();
    await page.waitForFunction(() =>
      [...document.querySelectorAll(".atlasSuggestionsRect")].some((node) =>
        node.textContent?.includes("8, 8, 18 × 14"),
      ),
    );
    assert.equal(
      await page.evaluate(() => window.fixture.view().suggestions),
      "2",
    );

    // ---- Reject one proposal, then reset the preview -------------------
    await rows.filter({ hasText: "40, 6, 14 × 14" }).click();
    await panel.getByRole("button", { name: "Reject" }).click();
    await page.waitForFunction(
      () => window.fixture.view().suggestions === "1",
    );
    await page.screenshot({
      path: join(captures, "atlas-suggestions-corrections.png"),
    });
    await panel.getByRole("button", { name: "Reset proposals" }).click();
    await page.waitForFunction(
      () => window.fixture.view().suggestions === "2",
    );

    // ---- Merge two proposals, then split the merged one ----------------
    const checks = panel.locator(
      '.atlasSuggestionsRow input[type="checkbox"]',
    );
    assert.equal(await checks.count(), 2);
    await checks.nth(0).check();
    await checks.nth(1).check();
    await panel.getByRole("button", { name: "Merge 2" }).click();
    await page.waitForFunction(
      () => window.fixture.view().suggestions === "1",
    );
    const mergedRow = panel.locator(".atlasSuggestionsList [role=option]");
    await page.waitForFunction(() =>
      [...document.querySelectorAll(".atlasSuggestionsRect")].some((node) =>
        node.textContent?.includes("8, 6, 46 × 16"),
      ),
    );
    assert.equal(await mergedRow.count(), 1);
    await mergedRow.click();
    const splitAt = panel.locator(
      '.atlasSuggestionsField input[type="number"]',
    );
    await splitAt.fill("32");
    await panel.getByRole("button", { name: "Split", exact: true }).click();
    await page.waitForFunction(
      () => window.fixture.view().suggestions === "2",
    );
    const merged = await page.evaluate(() => window.fixture.view().suggestions);
    assert.equal(merged, "2");

    // Every correction above left the document byte-identical.
    assert.equal(
      await page.evaluate(() => window.fixture.documentJson()),
      before,
      "previewing suggestions never writes",
    );

    // ---- Apply writes one atomic batch, one revision and one undo step --
    // A lock on an existing attachment survives the batch untouched: only new
    // attachments are created, so nothing locked is rewritten or unlocked.
    await page.evaluate(() =>
      window.fixture.apply({
        type: "set_locked_attachments",
        attachments: ["body_image"],
      }),
    );
    assert.deepEqual(
      await page.evaluate(() => window.fixture.lockedAttachments()),
      ["body_image"],
    );
    const revisionBefore = await page.evaluate(() => window.fixture.revision());
    await page
      .getByRole("button", { name: "Apply 2 regions" })
      .click();
    await page.waitForFunction(() =>
      window.fixture
        .attachments()
        .some((entry) => entry.id === "body_slot.unmarked.region_2"),
    );
    const applied = await page.evaluate(() =>
      window.fixture
        .attachments()
        .filter((entry) => entry.id.includes("unmarked")),
    );
    assert.deepEqual(
      applied.map((entry) => [entry.id, entry.asset, entry.region]),
      [
        ["body_slot.unmarked.region_1", "unmarked", [40, 6, 14, 14]],
        ["body_slot.unmarked.region_2", "unmarked", [8, 8, 20, 14]],
      ],
    );
    assert.equal(applied[0].kind, "image");
    assert.equal(
      await page.evaluate(() => window.fixture.revision()),
      revisionBefore + 1,
      "one batch is one revision",
    );
    const batch = await page.evaluate(() =>
      window.fixture.commands.filter((command) => command.type === "batch"),
    );
    assert.equal(batch.length, 1);
    assert.equal(batch[0].commands.length, 2);
    assert.deepEqual(
      await page.evaluate(() => window.fixture.lockedAttachments()),
      ["body_image"],
      "the batch leaves the lock list alone",
    );
    const bodyImage = await page.evaluate(() =>
      window.fixture.attachments().find((entry) => entry.id === "body_image"),
    );
    assert.equal(bodyImage.region, null, "a locked attachment keeps its kind");
    await page.screenshot({
      path: join(captures, "atlas-suggestions-applied.png"),
    });

    // The applied page is no longer unmarked, so the suggestion panel retires.
    await page.waitForFunction(
      () => document.querySelectorAll(".atlasSuggestions").length === 0,
    );

    // ---- Undo removes the batch; redo restores it ----------------------
    await page.evaluate(() => window.fixture.undo());
    await page.waitForFunction(
      () =>
        window.fixture
          .attachments()
          .filter((entry) => entry.id.includes("unmarked")).length === 0,
    );
    assert.deepEqual(
      await page.evaluate(() =>
        window.fixture.attachments().map((entry) => entry.id),
      ),
      ["body_image", "head_image"],
      "undo leaves the existing attachments alone",
    );
    await page.evaluate(() => window.fixture.redo());
    await page.waitForFunction(
      () =>
        window.fixture
          .attachments()
          .filter((entry) => entry.id.includes("unmarked")).length === 2,
    );

    // ---- The Russian interface labels the same controls ----------------
    // A fresh unmarked page, because the applied one is now marked.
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
    await russianPanel.getByText("Предложенные области").first().waitFor();
    await russianPanel
      .getByRole("button", { name: "Применить областей: 2" })
      .waitFor();
    await page.screenshot({
      path: join(captures, "atlas-suggestions-ru.png"),
    });

    assert.deepEqual(errors, [], "no page or console errors");
  } finally {
    await browser?.close();
    await server.close();
  }
});
