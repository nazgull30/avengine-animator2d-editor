// Layered assembly in real Chromium: placing a separate PNG from source pixels,
// a pose-preserving pivot edit, moving one attachment to another slot, dense
// draw order, a locked refusal, undo and redo, the Russian controls and the
// screenshots a visual pass reads.
//
//   NODE_PATH=<playwright-modules> node --test tests/assembly-panel.mjs
//
// Captures are written under TEST_CAPTURE_DIR (default
// ../../runs/assembly-placement). Every assertion reads the shared WASM
// document store the panel wrote through, never an internal copy.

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

test("layered assembly controls write one revision at a time", async () => {
  await mkdir(captures, { recursive: true });
  const server = await createServer({
    server: { host: "127.0.0.1", port: 0, open: false, hmr: false },
  });
  let browser;
  try {
    await server.listen();
    const origin = server.resolvedUrls.local[0];
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
    const page = await browser.newPage({
      viewport: { width: 1180, height: 900 },
    });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error" && !/WebSocket|\[vite\]/.test(message.text()))
        errors.push(message.text());
    });
    await page.route("**/assembly-panel-test.html", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><meta charset="utf-8"><title>Layered assembly</title>
        <script type="module" src="/tests/assembly-panel.browser.jsx"></script>`,
      }),
    );
    await page.goto(origin + "assembly-panel-test.html");
    await page.waitForFunction(() => window.fixture);
    await page.evaluate(() => window.fixture.load());
    await page.waitForSelector(".assemblyLaunch");

    // The launcher is discoverable on the stage toolbar by name.
    const launcher = page.getByRole("button", { name: "Layered assembly" });
    await launcher.click();
    const dialog = page.locator("dialog.assemblyPanel");
    await dialog.waitFor();
    assert.match(await dialog.textContent(), /Layered assembly/);
    assert.match(await dialog.textContent(), /reference overlay/);

    // A separate PNG is placed from source pixels and a source-pixel pivot.
    await page.getByLabel("Slot", { exact: true }).selectOption("hand_slot");
    await page.getByLabel("PNG asset", { exact: true }).selectOption("hand");
    await page.getByLabel("Pivot X px").fill("10");
    await page.getByLabel("Pivot Y px").fill("8");
    await page.waitForFunction(() =>
      (window.fixture.draft ?? "").includes("hand_slot.hand"),
    );
    const derived = await dialog.locator("output.assemblyDerived").textContent();
    assert.match(derived, /Size 40 x 32/);
    assert.match(derived, /offset 10, -8/);
    await page.screenshot({ path: join(captures, "assembly-place-png.png") });
    await page.getByRole("button", { name: "Place artwork" }).click();
    await page.waitForFunction(() => window.fixture.revision() === 1);
    const created = await page.evaluate(() =>
      window.fixture
        .attachments()
        .find((attachment) => attachment.id === "hand_slot.hand"),
    );
    assert.equal(created.slot, "hand_slot");
    assert.equal(created.kind, "image");
    assert.equal(created.asset, "hand");
    assert.deepEqual(created.region, null);
    assert.deepEqual(created.pivot.offset, { x: 10, y: -8 });
    assert.deepEqual(created.size, { x: 40, y: 32 });
    const placeCommand = await page.evaluate(
      () => window.fixture.commandsOf("create_image_attachment")[0],
    );
    assert.deepEqual(placeCommand.region, null);
    assert.deepEqual(placeCommand.size, { x: 40, y: 32 });
    assert.deepEqual(placeCommand.pivot, {
      offset: { x: 10, y: -8 },
      rotation_rad: 0,
    });
    const posed = await page.evaluate(() => window.fixture.poseBytes());

    // A pivot edit moves only the attachment: size, region and pose bytes stay.
    await page.getByLabel("Slot", { exact: true }).selectOption("body_slot");
    await page.getByLabel("Artwork", { exact: true }).selectOption("body_image");
    await page.getByLabel("Offset X").fill("0.5");
    await page.getByLabel("Offset Y").fill("-0.25");
    await page.getByLabel("Rotation °").fill("30");
    await page.getByRole("button", { name: "Update pivot" }).click();
    await page.waitForFunction(() => window.fixture.revision() === 2);
    const pivoted = await page.evaluate(() =>
      window.fixture
        .attachments()
        .find((attachment) => attachment.id === "body_image"),
    );
    assert.deepEqual(pivoted.pivot.offset, { x: 0.5, y: -0.25 });
    assert.equal(
      Number(((pivoted.pivot.rotation_rad * 180) / Math.PI).toFixed(6)),
      30,
    );
    assert.deepEqual(pivoted.size, { x: 1.2, y: 1.5 });
    assert.equal(pivoted.region, null);
    assert.equal(await page.evaluate(() => window.fixture.poseBytes()), posed);
    const pivotCommand = await page.evaluate(
      () => window.fixture.commandsOf("set_image_attachment_region")[0],
    );
    assert.deepEqual(pivotCommand.region, { type: "keep" });
    assert.equal("size" in pivotCommand, false);
    await page.screenshot({ path: join(captures, "assembly-pivot.png") });

    // Undo and redo keep one revision and one history step each.
    await page.evaluate(() => window.fixture.undo());
    await page.waitForFunction(() => window.fixture.revision() === 3);
    assert.deepEqual(
      await page.evaluate(
        () =>
          window.fixture
            .attachments()
            .find((attachment) => attachment.id === "body_image").pivot.offset,
      ),
      { x: 0, y: 0 },
    );
    await page.evaluate(() => window.fixture.redo());
    await page.waitForFunction(() => window.fixture.revision() === 4);
    assert.deepEqual(
      await page.evaluate(
        () =>
          window.fixture
            .attachments()
            .find((attachment) => attachment.id === "body_image").pivot.offset,
      ),
      { x: 0.5, y: -0.25 },
    );

    // A slot default refuses the move; the same attachment in a free slot moves
    // with its id, name, pivot and kind unchanged and every track intact.
    await page.getByLabel("Slot", { exact: true }).selectOption("body_slot");
    await page.getByLabel("Artwork", { exact: true }).selectOption("body_image");
    await page.getByLabel("Target slot").selectOption("hand_slot");
    await page.waitForSelector('.assemblyPanel [role="alert"]');
    assert.match(
      await page.locator('.assemblyPanel [role="alert"]').first().textContent(),
      /defaults to attachment/,
    );
    assert.equal(
      await page.getByRole("button", { name: "Move attachment" }).isDisabled(),
      true,
    );
    assert.equal(await page.evaluate(() => window.fixture.revision()), 4);

    await page.getByLabel("Slot", { exact: true }).selectOption("hand_slot");
    await page.getByLabel("Artwork", { exact: true }).selectOption("hand_slot.hand");
    const before = await page.evaluate(() =>
      window.fixture
        .attachments()
        .find((attachment) => attachment.id === "hand_slot.hand"),
    );
    await page.getByLabel("Target slot").selectOption("arm_slot");
    await page.getByRole("button", { name: "Move attachment" }).click();
    await page.waitForFunction(() => window.fixture.revision() === 5);
    const moved = await page.evaluate(() =>
      window.fixture
        .attachments()
        .find((attachment) => attachment.id === "hand_slot.hand"),
    );
    assert.equal(moved.slot, "arm_slot");
    assert.equal(moved.name, before.name);
    assert.deepEqual(moved.pivot, before.pivot);
    assert.deepEqual(moved.size, before.size);
    assert.deepEqual(moved.region, before.region);
    assert.equal(await page.evaluate(() => window.fixture.poseBytes()), posed);
    assert.deepEqual(
      await page.evaluate(() => window.fixture.commandsOf("set_attachment_slot")),
      [
        {
          type: "set_attachment_slot",
          slot: "hand_slot",
          attachment: "hand_slot.hand",
          target_slot: "arm_slot",
        },
      ],
    );

    // Draw order is dense and total, one command per move.
    await page.getByLabel("Move Arm Slot later").click();
    await page.waitForFunction(() => window.fixture.revision() === 6);
    const stacked = Object.fromEntries(
      (await page.evaluate(() => window.fixture.slots())).map((slot) => [slot.id, slot.order]),
    );
    assert.deepEqual(stacked, { body_slot: 0, hand_slot: 1, arm_slot: 2 });
    // The document slot list keeps its own order; only draw_order is written.
    assert.deepEqual(
      (await page.evaluate(() => window.fixture.slots())).map((slot) => slot.id),
      ["body_slot", "arm_slot", "hand_slot"],
    );
    assert.deepEqual(
      await page.evaluate(() => window.fixture.commandsOf("set_slot_draw_order")),
      [
        {
          type: "set_slot_draw_order",
          order: ["body_slot", "hand_slot", "arm_slot"],
        },
      ],
    );
    await page.getByLabel("Move Hand Slot earlier").click();
    await page.waitForFunction(() => window.fixture.revision() === 7);
    assert.deepEqual(
      Object.fromEntries(
        (await page.evaluate(() => window.fixture.slots())).map((slot) => [
          slot.id,
          slot.order,
        ]),
      ),
      { hand_slot: 0, body_slot: 1, arm_slot: 2 },
    );
    await page.screenshot({ path: join(captures, "assembly-order.png") });
    await page.evaluate(() => window.fixture.undo());
    await page.waitForFunction(() => window.fixture.revision() === 8);

    // A locked attachment refuses the very same pivot command and writes nothing.
    const lockedRevision = await page.evaluate(() => {
      window.fixture.apply({ type: "set_locked_attachments", attachments: ["body_image"] });
      return window.fixture.revision();
    });
    await page.getByLabel("Slot", { exact: true }).selectOption("body_slot");
    await page.getByLabel("Artwork", { exact: true }).selectOption("body_image");
    await page.getByLabel("Offset X").fill("1");
    await page.getByRole("button", { name: "Update pivot" }).click();
    await page.waitForSelector('.assemblyPanel [role="alert"]');
    assert.match(
      await page.locator('.assemblyPanel [role="alert"]').last().textContent(),
      /locked/i,
    );
    assert.equal(
      await page.evaluate(() => window.fixture.revision()),
      lockedRevision,
    );

    // The Russian controls name the same sections and actions.
    await page.evaluate(() => window.fixture.setLanguage("ru"));
    await page.getByText("Сборка слоёв").first().waitFor();
    assert.match(await dialog.textContent(), /Разместить графику/);
    assert.match(await dialog.textContent(), /Порядок отрисовки/);
    assert.match(await dialog.textContent(), /Пивот/);

    // The slot default still refuses the move, and the sentence is Russian
    // now: no English refusal is left in the localized panel.
    await page.getByLabel("Слот", { exact: true }).selectOption("hand_slot");
    await page.getByLabel("Слот", { exact: true }).selectOption("body_slot");
    await page.getByLabel("Вложение", { exact: true }).selectOption("body_image");
    const russianWarning = page.locator('.assemblyPanel [role="alert"]').first();
    await russianWarning.waitFor();
    assert.match(
      await russianWarning.textContent(),
      /Слот body_slot по умолчанию содержит вложение body_image/,
    );
    assert.doesNotMatch(await dialog.textContent(), /defaults to attachment/);
    await page.screenshot({ path: join(captures, "assembly-ru.png") });
    await page.getByRole("button", { name: "Закрыть сборку слоёв" }).click();
    assert.equal(await dialog.count(), 0);

    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await server.close();
  }
});
