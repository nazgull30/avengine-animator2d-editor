// Atlas authoring refusals in real Chromium: a write to a locked texture and a
// write to a locked attachment, both refused by the real WebAssembly store, and
// the panel's alert that explains them in Russian and in English.
//
//   NODE_PATH=/tmp/pw166/node_modules node --test tests/atlas-authoring-refusal.mjs
//
// Captures go to TEST_CAPTURE_DIR (default ../../runs/atlas-authoring-refusal).
// The panel is mounted on its own, so every assertion reads the store's own
// refusal text and the panel's own rendered alert, never a copy of either.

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
  resolve(editor, "../../runs/atlas-authoring-refusal");

/** The exact sentence the Rust store uses, so the check reads the real wire. */
const assetRefusal = (id) =>
  `asset "${id}" is locked; unlock it with set_locked_assets before editing`;
const attachmentRefusal = (id) =>
  `attachment "${id}" is locked; unlock it with set_locked_attachments before editing`;

test("a locked mutation is explained in both languages and unknown text survives", async () => {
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
      viewport: { width: 1100, height: 800 },
      deviceScaleFactor: 1,
    });
    page.setDefaultTimeout(20000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error" && !/WebSocket|\[vite\]/.test(message.text()))
        errors.push(message.text());
    });
    await page.route("**/atlas-authoring-refusal-test.html", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><body><script type="module" src="/tests/atlas-authoring-refusal.browser.jsx"></script></body>`,
      }),
    );
    await page.goto(origin + "atlas-authoring-refusal-test.html");
    await page.waitForFunction(() => window.fixture);
    await page.evaluate(() => window.fixture.load());
    const panel = page.locator(".atlasAuthoring");
    await panel.waitFor();

    assert.equal(
      await page.evaluate(() => window.fixture.alertText()),
      null,
      "a fresh panel has no refusal to show",
    );

    // ---- A locked whole texture refuses a drawn region -------------------
    const beforeLock = await page.evaluate(() => ({
      revision: window.fixture.revision(),
      document: window.fixture.documentJson(),
    }));
    assert.equal(
      await page.evaluate(() => window.fixture.lockAssets(["body"])),
      true,
      "the store accepts the whole-texture lock",
    );
    assert.equal(
      await page.evaluate(() => window.fixture.revision()),
      beforeLock.revision + 1,
      "one lock is one revision",
    );
    const lockedAt = await page.evaluate(() => window.fixture.revision());
    const refusedDraw = await page.evaluate(() =>
      window.fixture.applyDrawnRegion(),
    );
    assert.equal(
      refusedDraw,
      assetRefusal("body"),
      "the panel's own apply control reaches the store's refusal",
    );
    assert.deepEqual(
      await page.evaluate(() => window.fixture.applied.at(-1)),
      {
        type: "create_image_attachment",
        slot: "body_slot",
        id: "body_slot.drawn",
        name: "body_slot.drawn",
        asset: "body",
        region: [8, 8, 16, 16],
        pivot: null,
        size: { x: 4, y: 4 },
      },
      "the drawn region was the command the store refused",
    );
    assert.equal(
      await page.evaluate(() => window.fixture.revision()),
      lockedAt,
      "a refused locked write leaves the revision alone",
    );
    await page.waitForFunction(
      () => document.querySelector(".atlasAuthoringError") !== null,
    );
    const russian = await page.evaluate(() => window.fixture.alertText());
    assert.match(russian, /Текстура body заблокирована/);
    assert.match(russian, /ничего не изменилось/);
    assert.doesNotMatch(
      russian,
      /unlock it with|is locked;/,
      "no raw English Rust sentence is left in the Russian alert",
    );
    assert.equal(await page.evaluate(() => window.fixture.alertKind()), "asset");
    await page.screenshot({
      path: join(captures, "atlas-authoring-refusal-ru.png"),
    });

    await page.evaluate(() => window.fixture.setLanguage("en"));
    const english = await page.evaluate(() => window.fixture.alertText());
    assert.match(english, /Locked texture body: the edit was refused/);
    assert.doesNotMatch(english, /unlock it with/);
    await page.screenshot({
      path: join(captures, "atlas-authoring-refusal-en.png"),
    });

    // ---- A locked attachment refuses its region edit ---------------------
    assert.equal(
      await page.evaluate(() => window.fixture.lockAssets([])),
      true,
      "the whole-texture lock is released first",
    );
    assert.equal(
      await page.evaluate(() =>
        window.fixture.lockAttachments(["body_image"]),
      ),
      true,
      "the store accepts the per-attachment lock",
    );
    const refusedRegion = await page.evaluate(() =>
      window.fixture.editLockedAttachment(),
    );
    assert.equal(refusedRegion, attachmentRefusal("body_image"));
    await page.evaluate(() => window.fixture.setLanguage("ru"));
    await page.waitForFunction(
      () =>
        document.querySelector(".atlasAuthoringError")?.textContent?.includes(
          "Вложение body_image",
        ) ?? false,
    );
    const russianAttachment = await page.evaluate(() =>
      window.fixture.alertText(),
    );
    assert.match(russianAttachment, /Вложение body_image заблокировано/);
    assert.match(russianAttachment, /пивот/);
    assert.doesNotMatch(russianAttachment, /unlock it with|is locked;/);
    assert.equal(await page.evaluate(() => window.fixture.alertKind()), "attachment");

    // ---- A refusal the panel cannot name is still readable ---------------
    const unknown = "skin \"default\" has no slot \"arm_slot\"";
    await page.evaluate((text) => window.fixture.showDiagnostic(text), unknown);
    await page.waitForFunction(
      (text) => document.body.textContent?.includes(text) ?? false,
      unknown,
    );
    const diagnostic = await page.evaluate(() => window.fixture.alertText());
    assert.match(diagnostic, /Хранилище документа отклонило правку/);
    assert.match(
      diagnostic,
      /skin "default" has no slot "arm_slot"/,
      "an unknown diagnostic keeps its own words",
    );
    assert.equal(
      await page.evaluate(() => window.fixture.alertKind()),
      "unknown",
    );

    // ---- The recognizer itself, on both known sentences ------------------
    assert.deepEqual(
      await page.evaluate((text) => window.fixture.recognize(text), assetRefusal("body")),
      { kind: "asset", id: "body" },
    );
    assert.deepEqual(
      await page.evaluate(
        (text) => window.fixture.recognize(text),
        attachmentRefusal("body_slot.body_part"),
      ),
      { kind: "attachment", id: "body_slot.body_part" },
    );
    assert.deepEqual(
      await page.evaluate(() =>
        window.fixture.recognize('asset "body" is locked; unlock it'),
      ),
      null,
      "a sentence without the unlocking command stays unknown",
    );
    assert.deepEqual(
      await page.evaluate(() =>
        window.fixture.recognize(
          'asset "bo\\"dy" is locked; unlock it with set_locked_assets before editing',
        ),
      ),
      { kind: "asset", id: 'bo"dy' },
      "a quoted id is unescaped the way Rust printed it",
    );
    assert.deepEqual(errors, [], "the page reported no errors");
  } finally {
    await browser?.close();
    await server.close();
  }
});
