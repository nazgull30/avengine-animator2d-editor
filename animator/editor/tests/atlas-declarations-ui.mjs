// Accepted atlas regions saved as unplaced declarations, in real Chromium.
//
// One real store and an unmarked page whose project declares no slot: applying
// is impossible, so the only handoff is the project's atlas record. The test
// stages the accepted proposals, asserts the record shape and cells, proves the
// document, its revision and its attachments are untouched, re-stages into a
// record that already holds members, and checks the Russian labels plus a
// narrow panel where every field caption stays with its input and the actions
// remain reachable.
//
//   NODE_PATH=<playwright-modules> node --test tests/atlas-declarations-ui.mjs
//
// Captures are written under TEST_CAPTURE_DIR (default
// ../../runs/atlas-declarations) for visual review.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const editor = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const captures =
  process.env.TEST_CAPTURE_DIR ??
  resolve(editor, "../../runs/atlas-declarations");
const serverScript = resolve(editor, "../mcp/server.mjs");

/** One animator_atlas reply from the shipped standalone server over stdio. */
function atlasCall(root, id, args) {
  const env = { ...process.env, AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: root };
  delete env.AVENGINE_ANIMATOR_MCP_BRIDGE;
  const result = spawnSync(process.execPath, [serverScript], {
    input: [
      JSON.stringify({
        jsonrpc: "2.0",
        id: 0,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "atlas-declarations", version: "1" },
        },
      }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "animator_atlas", arguments: args },
      }),
    ].join("\n") + "\n",
    encoding: "utf8",
    env,
    timeout: 60_000,
  });
  assert.equal(result.status, 0, result.stderr);
  const reply = result.stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .find((message) => message.id === 1);
  return JSON.parse(reply.result.content[0].text);
}

function watch(errors, page) {
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && !/WebSocket|\[vite\]/.test(message.text()))
      errors.push(message.text());
  });
}

async function open(origin, browser, setup) {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 900 },
    deviceScaleFactor: 1,
  });
  page.setDefaultTimeout(20000);
  const errors = [];
  watch(errors, page);
  await page.route("**/atlas-declarations-test.html", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><body><script type="module" src="/tests/atlas-declarations-ui.browser.jsx"></script></body>`,
    }),
  );
  await page.goto(origin + "atlas-declarations-test.html");
  await page.waitForFunction(() => window.fixture);
  await page.evaluate((options) => window.fixture.load(options), setup ?? {});
  const dialog = page.getByRole("dialog", { name: "Texture atlas viewer" });
  await dialog.waitFor();
  await dialog
    .getByRole("combobox", { name: "Atlas page" })
    .selectOption("unmarked");
  const panel = page.locator(".atlasSuggestions");
  await panel.waitFor();
  return { page, dialog, panel, errors };
}

test("accepted regions are declared, not placed, and survive a merge", async () => {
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
    const { page, panel, errors } = await open(origin, browser, {});
    const before = await page.evaluate(() => {
      const fixture = window.fixture;
      return { document: fixture.documentJson(), revision: fixture.revision() };
    });

    // ---- No slot: apply is impossible, the declaration path is the handoff
    await panel.getByRole("button", { name: "Suggest regions" }).click();
    await page.waitForFunction(() => window.fixture.view().suggestions === "2");
    const noSlot = panel.getByText(
      "This project declares no slot, so accepted regions can only be saved as declarations.",
    );
    await noSlot.waitFor();
    const apply = panel.locator(".atlasSuggestionsApply button");
    assert.equal(await apply.isDisabled(), true, "apply needs a slot");
    await page.screenshot({
      path: join(captures, "declarations-no-slot.png"),
    });

    // ---- Stage the two accepted proposals as one record
    await panel.getByRole("button", { name: "Save as declarations" }).click();
    const status = panel.getByRole("status").filter({ hasText: "Staged declarations" });
    await status.waitFor();
    assert.equal(
      await status.textContent(),
      "Staged declarations: 2 in fixtures/textured/rig.atlas.json; nothing was placed.",
    );
    // The staged state explains its own write path instead of repeating that
    // nothing is written: the rows wait in the record the project save writes,
    // and Apply is what places and attaches them.
    const stagedNote = panel.getByText(
      "The staged declarations stay in the project atlas record as unplaced rows: Apply is what places and attaches regions, and saving the project is what writes that record to disk.",
    );
    await stagedNote.waitFor();
    assert.equal(
      await panel.getByText(/Nothing is written until Apply/).count(),
      0,
      "a staged batch no longer claims nothing was written",
    );
    const [record] = await page.evaluate(() => window.fixture.stagedRecords());
    assert.equal(record.path, "fixtures/textured/rig.atlas.json");
    const parsed = JSON.parse(record.text);
    assert.equal(parsed.format, "avengine.texture-atlas");
    assert.equal(parsed.version, 2);
    assert.equal(parsed.image, "fixtures/textured/rig.atlas.png");
    assert.deepEqual(parsed.size, { width: 64, height: 48 });
    assert.deepEqual(
      parsed.regions.map((region) => [
        region.asset,
        region.x,
        region.y,
        region.width,
        region.height,
      ]),
      [
        ["unmarked.region_1", 40, 6, 14, 14],
        ["unmarked.region_2", 8, 8, 20, 14],
      ],
    );
    // A declaration carries no pivot, adds no attachment and changes no revision.
    assert.equal(record.text.includes("pivot"), false);
    const after = await page.evaluate(() => {
      const fixture = window.fixture;
      return { document: fixture.documentJson(), revision: fixture.revision() };
    });
    assert.equal(after.revision, before.revision);
    assert.equal(after.document, before.document);
    // The capture centres the staged explanation, so the side column shows the
    // whole sentence above the footer instead of clipping its last line.
    await stagedNote.evaluate((element) =>
      element.scrollIntoView({ block: "center" }),
    );
    const stagedSide = panel.locator("xpath=ancestor::aside[1]");
    const stagedNoteBox = await stagedNote.boundingBox();
    const stagedSideBox = await stagedSide.boundingBox();
    assert.ok(
      stagedNoteBox &&
        stagedSideBox &&
        stagedNoteBox.y >= stagedSideBox.y - 1 &&
        stagedNoteBox.y + stagedNoteBox.height <=
          stagedSideBox.y + stagedSideBox.height + 1,
      `the staged explanation is fully visible: ${JSON.stringify({ stagedNoteBox, stagedSideBox })}`,
    );
    await page.screenshot({
      path: join(captures, "declarations-staged.png"),
    });

    // ---- Russian labels name the same record neutrally
    await page.evaluate(() => window.fixture.setLanguage("ru"));
    const russianStatus = panel
      .getByRole("status")
      .filter({ hasText: "Объявлений:" });
    await russianStatus.waitFor();
    assert.equal(
      await russianStatus.textContent(),
      "Объявлений: 2 в fixtures/textured/rig.atlas.json; ничего не размещено.",
    );
    const russianApply = panel.getByRole("button", {
      name: "Применить областей: 2",
    });
    assert.equal(await russianApply.isDisabled(), true, "no slot in Russian either");
    await panel
      .getByText(
        "Объявленные области остаются в атласном файле проекта как неразмещённые строки: «Применить» размещает и привязывает области, а на диск файл записывает сохранение проекта.",
      )
      .waitFor();
    await panel
      .getByRole("button", { name: "Скачать файл" })
      .waitFor();
    await page.screenshot({
      path: join(captures, "declarations-russian.png"),
    });

    // ---- A narrow viewer stacks the page above the controls: the stage keeps
    //      the whole body width instead of the 80 px strip a fixed side column
    //      left it, the artwork refits inside it, every field caption stays with
    //      its input and the side column scrolls to the whole staged status.
    await page.setViewportSize({ width: 420, height: 520 });
    await page.waitForFunction(() => {
      const canvas = document.querySelector(".atlasViewerStage canvas");
      const box = canvas?.getBoundingClientRect();
      if (!canvas || !box || !canvas.dataset.view) return false;
      const [zoom] = canvas.dataset.view.split(",").map(Number);
      return (
        box.width > 300 &&
        64 * zoom <= box.width + 1 &&
        48 * zoom <= box.height + 1
      );
    });
    const body = page.locator(".atlasViewerBody");
    const bodyBox = await body.boundingBox();
    const stage = page.locator(".atlasViewerStage");
    const stageBox = await stage.boundingBox();
    const side = panel.locator("xpath=ancestor::aside[1]");
    const sideBox = await side.boundingBox();
    assert.ok(bodyBox && stageBox && sideBox, "the narrow viewer is laid out");
    assert.equal(
      await body.evaluate((element) => getComputedStyle(element).flexDirection),
      "column",
      "the narrow viewer stacks the page above its controls",
    );
    assert.ok(
      stageBox.width >= bodyBox.width - 2,
      `the stage spans the body instead of a blank strip: ${stageBox.width} of ${bodyBox.width}`,
    );
    assert.ok(
      stageBox.y + stageBox.height <= sideBox.y + 1,
      "the page sits above the controls",
    );
    assert.ok(stageBox.height >= 140, `the stage keeps a usable height: ${stageBox.height}`);
    const fitted = await page
      .locator(".atlasViewerStage canvas")
      .evaluate((canvas) => {
        const [zoom, x, y] = (canvas.dataset.view ?? "").split(",").map(Number);
        const box = canvas.getBoundingClientRect();
        return { zoom, x, y, width: box.width, height: box.height };
      });
    const sheetWidth = 64 * fitted.zoom;
    const sheetHeight = 48 * fitted.zoom;
    assert.ok(
      fitted.x >= -1 &&
        fitted.y >= -1 &&
        fitted.x + sheetWidth <= fitted.width + 1 &&
        fitted.y + sheetHeight <= fitted.height + 1,
      `the fitted sheet stays inside the stage: ${JSON.stringify(fitted)}`,
    );
    assert.ok(
      Math.max(sheetWidth / fitted.width, sheetHeight / fitted.height) >= 0.5,
      `the fitted sheet fills the stage instead of a strip: ${sheetWidth}x${sheetHeight} in ${fitted.width}x${fitted.height}`,
    );
    const rows = panel.locator(".atlasSuggestionsList [role=option]");
    await rows.first().click();
    const fields = panel.locator(".atlasSuggestionFields input[type=number]");
    await fields.first().waitFor();
    assert.equal(await fields.count(), 4);
    const paired = await fields.evaluateAll((inputs) =>
      inputs.map((input) => {
        const label = input.closest("label");
        const caption = label?.querySelector("span");
        const field = input.getBoundingClientRect();
        const text = caption?.getBoundingClientRect();
        return {
          caption: caption?.textContent ?? "",
          above: text !== undefined && text.height > 0 && text.bottom <= field.top + 1,
          inside: label?.contains(input) === true,
        };
      }),
    );
    assert.deepEqual(
      paired.map((entry) => entry.caption),
      ["X", "Y", "Ш", "В"],
    );
    for (const entry of paired) assert.equal(entry.above && entry.inside, true, JSON.stringify(entry));
    const download = panel.getByRole("button", { name: "Скачать файл" });
    await download.scrollIntoViewIfNeeded();
    const box = await download.boundingBox();
    assert.ok(box && box.height > 0, "the download action stays reachable");
    assert.ok(
      (await side.evaluate((element) => element.scrollHeight >= element.clientHeight)) === true,
    );
    // The staged status is a whole sentence with a long record path, so the
    // capture scrolls until all of it is visible above the footer rather than
    // cutting it off at the bottom edge.
    const stagedStatus = panel.getByRole("status").filter({ hasText: "Объявлений:" });
    await stagedStatus.scrollIntoViewIfNeeded();
    const statusBox = await stagedStatus.boundingBox();
    const scrolledSide = await side.boundingBox();
    assert.ok(statusBox && scrolledSide, "the staged status is laid out");
    assert.ok(
      statusBox.y >= scrolledSide.y - 1 &&
        statusBox.y + statusBox.height <= scrolledSide.y + scrolledSide.height + 1,
      `the whole staged status is visible above the footer: ${JSON.stringify({ statusBox, scrolledSide })}`,
    );
    await page.screenshot({
      path: join(captures, "declarations-narrow-ru.png"),
    });
    // ---- Save and reopen: the same sidecar the save writes is read back
    //      without an import, by the editor summary and by the standalone
    //      server, and both see the declarations and their own cells.
    const replay = await page.evaluate(
      (text) => window.fixture.reopenSummary(text),
      record.text,
    );
    assert.equal(replay.length, 1);
    assert.equal(replay[0].path, "fixtures/textured/rig.atlas.json");
    assert.equal(replay[0].regions, 2);
    assert.deepEqual(
      replay[0].declarations.map((entry) => [entry.asset, entry.status, entry.bounds]),
      [
        ["unmarked.region_1", "placed", { x: 40, y: 6, width: 14, height: 14 }],
        ["unmarked.region_2", "placed", { x: 8, y: 8, width: 20, height: 14 }],
      ],
    );
    const scratch = await mkdtemp(join(tmpdir(), "atlas-declarations-"));
    try {
      await mkdir(join(scratch, "fixtures/textured"), { recursive: true });
      await writeFile(join(scratch, "fixtures/textured/rig.atlas.json"), record.text);
      const png = await page.evaluate(() => window.fixture.pagePng());
      await writeFile(
        join(scratch, "fixtures/textured/rig.atlas.png"),
        Buffer.from(png.split(",")[1], "base64"),
      );
      const pages = atlasCall(scratch, 1, {
        operation: "pages",
        path: "fixtures/textured/rig.atlas.json",
      });
      assert.equal(pages.ok, true, JSON.stringify(pages));
      assert.equal(pages.pages[0].page, "fixtures/textured/rig.atlas.json");
      assert.deepEqual(pages.pages[0].size, { width: 64, height: 48 });
      const regions = atlasCall(scratch, 1, {
        operation: "regions",
        path: "fixtures/textured/rig.atlas.json",
      });
      assert.equal(regions.ok, true, JSON.stringify(regions));
      assert.deepEqual(
        regions.rows.map((row) => [row.asset, row.x, row.y, row.width, row.height]),
        [
          ["unmarked.region_1", 40, 6, 14, 14],
          ["unmarked.region_2", 8, 8, 20, 14],
        ],
      );
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await server.close();
  }
});

test("a project record keeps its members and declarations through a stage", async () => {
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
    const existing = `${JSON.stringify(
      {
        format: "avengine.texture-atlas",
        version: 2,
        image: "fixtures/textured/rig.atlas.png",
        size: { width: 64, height: 48 },
        padding: 2,
        generator: { build: 7 },
        page_layout: "shelf",
        regions: [
          {
            asset: "unmarked.kept",
            x: 0,
            y: 0,
            width: 4,
            height: 4,
            source: { width: 4, height: 4 },
          },
        ],
        assets: [{ asset: "unmarked.unused", license: "CC0" }],
      },
      null,
      2,
    )}\n`;
    const { page, panel } = await open(origin, browser, {
      existingRecord: existing,
    });
    await panel.getByRole("button", { name: "Suggest regions" }).click();
    await page.waitForFunction(() => window.fixture.view().suggestions === "2");
    await panel.getByRole("button", { name: "Save as declarations" }).click();
    await panel
      .getByRole("status")
      .filter({ hasText: "Staged declarations: 2" })
      .waitFor();
    const [record] = await page.evaluate(() => window.fixture.stagedRecords());
    const parsed = JSON.parse(record.text);
    // Members this editor does not model survive, the record's own declaration
    // is untouched and only the accepted rows are appended in asset order.
    assert.equal(parsed.padding, 2);
    assert.equal(parsed.page_layout, "shelf");
    assert.deepEqual(parsed.generator, { build: 7 });
    assert.deepEqual(parsed.assets, [
      { asset: "unmarked.unused", license: "CC0" },
      {
        asset: "unmarked.region_1",
        source: { width: 14, height: 14 },
        path: "parts/unmarked.png",
      },
      {
        asset: "unmarked.region_2",
        source: { width: 20, height: 14 },
        path: "parts/unmarked.png",
      },
    ]);
    assert.deepEqual(
      parsed.regions.map((region) => region.asset),
      ["unmarked.kept", "unmarked.region_1", "unmarked.region_2"],
    );
    assert.deepEqual(parsed.regions[0], JSON.parse(existing).regions[0]);
    await page.screenshot({
      path: join(captures, "declarations-merge.png"),
    });
  } finally {
    await browser?.close();
    await server.close();
  }
});
