// Whole-texture locks in real Chromium: locking a page through the viewer's own
// control, the store refusing an edit of that page, the browser refusing to
// replace or drop bytes that a lock covers through an alias id, the localized
// refusal notice the viewer shows in place of that silent failure, the lock
// surviving a real save and reopen, unlocking, and the screenshots a visual
// pass reads.
//
//   NODE_PATH=/tmp/pw166/node_modules node --test tests/atlas-texture-lock.mjs
//
// Captures are written under TEST_CAPTURE_DIR (default
// ../../runs/atlas-texture-lock). Every assertion reads the shared WASM
// document store or the shared image registry the viewer wrote through, never
// an internal copy.

import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const editor = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const captures =
  process.env.TEST_CAPTURE_DIR ?? resolve(editor, "../../runs/atlas-texture-lock");

function watch(errors, page) {
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && !/WebSocket|\[vite\]/.test(message.text()))
      errors.push(message.text());
  });
}

test("a locked texture refuses edits, replacements and drops until unlocked", async () => {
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
    await page.route("**/atlas-texture-lock-test.html", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><body><script type="module" src="/tests/atlas-texture-lock.browser.jsx"></script></body>`,
      }),
    );
    await page.goto(origin + "atlas-texture-lock-test.html");
    await page.waitForFunction(() => window.fixture);
    await page.evaluate(() => window.fixture.load());
    await page.evaluate(() => window.fixture.mount());
    const dialog = page.getByRole("dialog", { name: "Texture atlas viewer" });
    await dialog.waitFor();
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );

    assert.deepEqual(
      await page.evaluate(() => window.fixture.lockedAssets()),
      [],
      "the fixture starts with no whole-texture lock",
    );
    assert.deepEqual(await page.evaluate(() => window.fixture.textureKeys()), [
      "body",
      "head",
      "torso",
    ]);
    assert.deepEqual(
      await page.evaluate(() => window.fixture.boundAssets()),
      ["body", "head", "torso"],
      "both ids of the shared file hold their own binding",
    );
    assert.equal(
      await dialog.getByRole("button", { name: "Lock texture", exact: true }).count(),
      1,
      "the viewer offers the whole-texture lock control",
    );
    assert.equal(
      await page.getByText(/whole texture is locked/).count(),
      0,
      "an unlocked page shows no lock note",
    );
    assert.equal(
      await dialog.getByRole("alert").count(),
      0,
      "an unlocked page has no refusal notice to read",
    );
    await page.screenshot({ path: join(captures, "atlas-texture-lock-before.png") });

    // ---- Lock the whole page texture ------------------------------------
    const beforeLock = await page.evaluate(() => ({
      document: window.fixture.documentJson(),
      revision: window.fixture.revision(),
    }));
    await dialog.getByRole("button", { name: "Lock texture", exact: true }).click();
    await page.waitForFunction(
      () => window.fixture.lockedAssets().length === 1,
    );
    assert.deepEqual(
      await page.evaluate(() => window.fixture.lockedAssets()),
      ["body"],
      "the control writes the page into the document's own lock list",
    );
    assert.equal(
      await page.evaluate(() => window.fixture.revision()),
      beforeLock.revision + 1,
      "one lock is one revision",
    );
    assert.deepEqual(
      await page.evaluate(() => window.fixture.commands.at(-1)),
      { type: "set_locked_assets", assets: ["body"] },
      "the viewer sent the real set_locked_assets command",
    );
    await page.getByText(/whole texture is locked/).waitFor();
    assert.equal(
      await dialog.getByRole("alert").count(),
      0,
      "a locked page states the lock and shows no refusal yet",
    );
    assert.equal(
      await page.evaluate(() => window.fixture.view().locked),
      "body",
      "the stage reports the lock of the page it paints",
    );
    assert.equal(
      await dialog
        .getByRole("button", { name: "Unlock texture", exact: true })
        .count(),
      1,
      "the control moves to the unlocking state",
    );
    assert.match(
      await dialog.getByLabel("Atlas page").locator("option:checked").innerText(),
      /locked/,
      "the page list names the lock",
    );
    const lockedDocument = await page.evaluate(() => window.fixture.documentJson());
    const lockedHistory = await page.evaluate(() => window.fixture.historyDepth());
    await page.screenshot({ path: join(captures, "atlas-texture-lock-locked.png") });

    // ---- The store refuses an edit of the locked texture ----------------
    const refusedEdit = await page.evaluate(() =>
      window.fixture.apply({
        type: "set_image_attachment_region",
        slot: "body_slot",
        attachment: "body_slot.body_part",
        region: { type: "region", region: [0, 0, 4, 4] },
      }),
    );
    assert.equal(refusedEdit.ok, false, "the store refuses a locked region edit");
    assert.match(refusedEdit.message, /locked/);
    assert.match(refusedEdit.message, /set_locked_assets/);
    assert.equal(
      await page.evaluate(() => window.fixture.revision()),
      beforeLock.revision + 1,
      "a refused edit commits no revision",
    );
    assert.equal(
      await page.evaluate(() => window.fixture.documentJson()),
      lockedDocument,
      "a refused edit writes no document byte",
    );
    assert.deepEqual(
      await page.evaluate(() => window.fixture.historyDepth()),
      lockedHistory,
      "a refused edit adds no undo entry and clears no redo",
    );
    // ---- The user reads a localized reason for the refused bytes ---------
    // A caller that replaces an image (the Setup panel, a dropped file) reaches
    // the same guard, and the viewer is where the user is: the refusal has to
    // be visible there, not only in the caller's return value.
    const refusedReplace = await page.evaluate(() => window.fixture.replace("body"));
    assert.equal(refusedReplace.ok, false, "a locked page refuses new bytes");
    const refusal = dialog.getByRole("alert");
    await refusal.waitFor();
    assert.equal(
      await refusal.isVisible(),
      true,
      "the refusal is a visible alert, not a silent failure",
    );
    assert.equal(
      await refusal.getAttribute("data-refusal"),
      "replace",
      "the notice names the refused action",
    );
    assert.match(
      await refusal.innerText(),
      /^Locked: body keeps its pixels, so the new image was not applied and nothing changed\.$/,
      "the reason is the interface copy, not a store message",
    );
    await page.screenshot({ path: join(captures, "atlas-texture-lock-refused.png") });
    assert.notDeepEqual(
      await readFile(join(captures, "atlas-texture-lock-refused.png")),
      await readFile(join(captures, "atlas-texture-lock-locked.png")),
      "the refusal capture shows the notice the locked capture lacks",
    );

    // ---- The same reason follows the interface language ------------------
    // The dialog's own accessible name follows the language, so the shell is
    // located by its class while the Russian copy is on screen.
    const shell = page.locator("dialog.atlasViewer");
    await page.evaluate(() =>
      window.dispatchEvent(
        new CustomEvent("animator-help-language", { detail: "ru" }),
      ),
    );
    const ruRefusal = shell.getByRole("alert");
    await ruRefusal.waitFor();
    assert.match(
      await ruRefusal.innerText(),
      /^Заблокировано: body сохраняет свои пиксели/,
      "the refusal is localized, not the store's English sentence",
    );
    await shell.getByText(/^Вся текстура заблокирована/).waitFor();
    await page.screenshot({
      path: join(captures, "atlas-texture-lock-refused-ru.png"),
    });
    await page.evaluate(() =>
      window.dispatchEvent(
        new CustomEvent("animator-help-language", { detail: "en" }),
      ),
    );
    await dialog.getByText(/^Locked: body/).waitFor();

    // ---- An id that shares the locked file is refused by name ------------
    await dialog.getByLabel("Atlas page").selectOption("torso");
    await page.getByText(/body locks the same file as torso/).waitFor();
    const aliasReplaceAttempt = await page.evaluate(() =>
      window.fixture.replace("torso"),
    );
    assert.equal(
      aliasReplaceAttempt.ok,
      false,
      "the alias of the locked file keeps its bytes",
    );
    const aliasRefusal = dialog.getByRole("alert");
    await aliasRefusal.waitFor();
    assert.match(
      await aliasRefusal.innerText(),
      /^Locked: torso keeps its pixels/,
      "the alias refusal speaks about the image the user tried to change",
    );
    assert.match(
      await aliasRefusal.innerText(),
      /body locks the same file as torso/,
      "the reason names the lock that covers it",
    );
    await page.screenshot({
      path: join(captures, "atlas-texture-lock-refused-alias.png"),
    });

    // Dropping the bytes is refused with the same localized reason.
    const dropped = await page.evaluate(() => window.fixture.remove("torso"));
    assert.equal(dropped.ok, false, "a locked alias cannot lose its bytes");
    const dropRefusal = dialog.getByRole("alert");
    await dropRefusal.waitFor();
    assert.equal(await dropRefusal.getAttribute("data-refusal"), "remove");
    assert.match(
      await dropRefusal.innerText(),
      /^Locked: torso keeps its pixels, so its image was not dropped/,
    );
    await page.screenshot({
      path: join(captures, "atlas-texture-lock-refused-remove.png"),
    });
    await dialog.getByLabel("Atlas page").selectOption("body");
    await page
      .getByText("This whole texture is locked: every region that samples body")
      .waitFor();

    // ---- The browser refuses to replace or drop the locked bytes --------
    const lockedBindings = await page.evaluate(() => window.fixture.bindings());
    const directReplace = await page.evaluate(() => window.fixture.replace("body"));
    assert.equal(directReplace.ok, false, "a locked texture keeps its own bytes");
    assert.match(directReplace.message, /texture body is locked/);
    // A second id that declares the same file is one texture: replacing its
    // bytes would overwrite the locked sheet on disk.
    const aliasReplace = await page.evaluate(() => window.fixture.replace("torso"));
    assert.equal(aliasReplace.ok, false, "an alias of a locked file keeps its bytes");
    assert.match(aliasReplace.message, /texture body is locked/);
    assert.match(aliasReplace.message, /same file as torso/);
    const aliasRemove = await page.evaluate(() => window.fixture.remove("torso"));
    assert.equal(aliasRemove.ok, false, "an alias of a locked file cannot be dropped");
    assert.match(aliasRemove.message, /texture body is locked/);
    assert.deepEqual(
      await page.evaluate(() => window.fixture.bindings()),
      lockedBindings,
      "a refused byte change publishes nothing and keeps every binding",
    );
    assert.deepEqual(
      await page.evaluate(() => window.fixture.boundAssets()),
      ["body", "head", "torso"],
      "both ids of the locked file still hold their bytes",
    );
    assert.equal(
      await page.evaluate(() => window.fixture.revision()),
      beforeLock.revision + 1,
      "a refused byte change commits no revision",
    );
    // A sheet the lock does not name stays replaceable.
    const otherReplace = await page.evaluate(() => window.fixture.replace("head"));
    assert.equal(otherReplace.ok, true, "an unlocked sheet still takes new bytes");

    // ---- Unlocking one page keeps every unrelated lock ------------------
    await page.evaluate(() =>
      window.fixture.apply({
        type: "set_locked_assets",
        assets: ["body", "head"],
      }),
    );
    await page.evaluate(() => window.fixture.mount());
    await dialog.getByLabel("Atlas page").selectOption("body");
    await dialog.getByLabel("Atlas page").selectOption("head");
    await page.getByText(/whole texture is locked/).waitFor();
    await dialog.getByRole("button", { name: "Unlock texture", exact: true }).click();
    await page.waitForFunction(() => window.fixture.lockedAssets().length === 1);
    assert.deepEqual(
      await page.evaluate(() => window.fixture.lockedAssets()),
      ["body"],
      "unlocking one page leaves the other lock alone",
    );
    assert.deepEqual(
      await page.evaluate(() => window.fixture.commands.at(-1)),
      { type: "set_locked_assets", assets: ["body"] },
      "unlocking also writes the real set_locked_assets command",
    );

    // ---- Saving and reopening keeps the lock and the pixels -------------
    await page.evaluate(() => window.fixture.mount());
    await dialog.getByLabel("Atlas page").selectOption("body");
    await dialog.getByRole("button", { name: "Fit page" }).click();
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
    const opaqueBefore = await page.evaluate(() => window.fixture.stagePixel(48, 14));
    assert.equal(opaqueBefore[3], 255, "the locked page paints its pixels");
    const reopened = await page.evaluate(() => window.fixture.reopenFromBytes());
    assert.match(reopened.bytes, /"locked_assets"\s*:\s*\[\s*"body"\s*\]/);
    assert.deepEqual(
      await page.evaluate(() => window.fixture.lockedAssets()),
      ["body"],
      "the lock survives save and reopen",
    );
    await dialog.getByLabel("Atlas page").selectOption("body");
    await page.getByText(/whole texture is locked/).waitFor();
    await page.waitForFunction(() => window.fixture.boundAssets().includes("body"));
    await dialog.getByRole("button", { name: "Fit page" }).click();
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
    assert.deepEqual(
      await page.evaluate(() => window.fixture.stagePixel(48, 14)),
      opaqueBefore,
      "the reopened locked page paints the same pixels",
    );
    assert.deepEqual(
      await page.evaluate(() => window.fixture.bindings().held.body.length > 0),
      true,
      "the reopened file is still bound",
    );
    const reopenedRevision = await page.evaluate(() => window.fixture.revision());
    const reopenedDocument = await page.evaluate(() => window.fixture.documentJson());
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
      await page.evaluate(() => window.fixture.revision()),
      reopenedRevision,
      "a refusal after reopen commits no revision",
    );
    assert.equal(await page.evaluate(() => window.fixture.documentJson()), reopenedDocument);
    const reopenedReplace = await page.evaluate(() => window.fixture.replace("torso"));
    assert.equal(reopenedReplace.ok, false, "the reopened lock still covers the alias");
    await page.screenshot({
      path: join(captures, "atlas-texture-lock-reopened.png"),
    });

    // ---- Unlock the page and the same edits go through ------------------
    await dialog.getByRole("button", { name: "Unlock texture", exact: true }).click();
    await page.waitForFunction(() => window.fixture.lockedAssets().length === 0);
    assert.deepEqual(
      await page.evaluate(() => window.fixture.lockedAssets()),
      [],
      "unlocking the whole texture empties the lock list",
    );
    // The notice is state, so it leaves on the commit that follows the unlock.
    await page.waitForFunction(
      () => document.querySelectorAll("[role=alert]").length === 0,
      null,
      { timeout: 5000 },
    );
    assert.equal(
      await dialog.getByRole("alert").count(),
      0,
      "unlocking the texture clears the refusal it explained",
    );
    assert.equal(
      await page.getByText(/whole texture is locked/).count(),
      0,
      "an unlocked page shows no lock note",
    );
    const editAfterUnlock = await page.evaluate(() =>
      window.fixture.apply({
        type: "set_image_attachment_region",
        slot: "body_slot",
        attachment: "body_slot.body_part",
        region: { type: "region", region: [10, 10, 12, 10] },
      }),
    );
    assert.equal(editAfterUnlock.ok, true, "the same edit is accepted once unlocked");
    assert.deepEqual(
      await page.evaluate(() =>
        window.fixture
          .boundImage("body")
          .bytes > 0,
      ),
      true,
      "the page keeps its bytes through the unlock",
    );
    const replaceAfterUnlock = await page.evaluate(() => window.fixture.replace("torso"));
    assert.equal(replaceAfterUnlock.ok, true, "unlocking allows replacing the bytes again");
    await page.screenshot({ path: join(captures, "atlas-texture-lock-unlocked.png") });

    assert.deepEqual(errors, [], "no page or console errors");
  } finally {
    await browser?.close();
    await server.close();
  }
});
