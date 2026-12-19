// Texture atlas viewer in real Chromium: pages, zoom, alpha, outlines, names,
// search, details, empty and error states, and the Russian interface.
//
//   NODE_PATH=/tmp/pw166/node_modules node --test tests/atlas-viewer.mjs
//
// Captures are written under the directory given as TEST_CAPTURE_DIR (or
// ../../runs/atlas-viewer) for a human or vision pass; no bitmap is read back
// into a model here.

import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const editor = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const captures =
  process.env.TEST_CAPTURE_DIR ?? resolve(editor, "../../runs/atlas-viewer");

/** Fails the test on any page error or console error. */
function watch(errors, page) {
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && !/WebSocket|\[vite\]/.test(message.text()))
      errors.push(message.text());
  });
}

test("atlas viewer shows pages, regions, alpha and names without editing", async () => {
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
      // Real GPU path on the Metal host: no forced SwiftShader. The viewer
      // itself paints on a 2D canvas, so the adapter is probed and logged
      // rather than required by every machine that runs this check.
      args: ["--enable-unsafe-webgpu", "--use-angle=metal"],
    });
    const page = await browser.newPage({
      viewport: { width: 1280, height: 820 },
      deviceScaleFactor: 1,
    });
    page.setDefaultTimeout(15000);
    const errors = [];
    watch(errors, page);
    await page.route("**/atlas-viewer-test.html", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><body><script type="module" src="/tests/atlas-viewer.browser.jsx"></script></body>`,
      }),
    );
    await page.goto(origin + "atlas-viewer-test.html");
    await page.waitForFunction(() => window.fixture);
    // Probe the real adapter before the viewer paints anything.
    const gpu = await page.evaluate(async () => {
      if (!navigator.gpu) return { webgpu: false, adapter: null };
      const adapter = await navigator.gpu.requestAdapter();
      return {
        webgpu: true,
        adapter: adapter ? (adapter.info?.vendor ?? "present") : null,
        architecture: adapter?.info?.architecture ?? null,
      };
    });
    console.log(`GPU ${JSON.stringify(gpu)}`);
    if (process.env.ATLAS_REQUIRE_WEBGPU) {
      assert.equal(gpu.webgpu, true, "navigator.gpu is available");
      assert.ok(gpu.adapter, `a real WebGPU adapter, got ${JSON.stringify(gpu)}`);
    }
    await page.evaluate(() => window.fixture.load());

    // The Project menu is the discovery path a person uses.
    await page.evaluate(() => window.fixture.mountMenu());
    await page.getByRole("button", { name: "Project", exact: true }).click();
    await page
      .getByRole("menuitem", { name: "Inspect texture atlas…", exact: true })
      .click();
    assert.equal(await page.evaluate(() => window.fixture.inspected), 1);

    await page.evaluate(() => window.fixture.mountViewer());
    const dialog = page.getByRole("dialog", { name: "Texture atlas viewer" });
    await dialog.waitFor();

    // Two pages, each with the regions that sample it. The list starts on the
    // first page by asset id, so the packed sheet is one page switch away.
    const pages = page.getByRole("combobox", { name: "Atlas page" });
    const options = await pages.locator("option").allTextContents();
    assert.equal(options.length, 2);
    assert.match(options[0], /^loose — 12×10 · 1 regions$/);
    assert.match(options[1], /^sheet — 64×48 · 3 regions$/);
    await page.getByRole("option", { name: /plain/ }).waitFor();
    await pages.selectOption("sheet");
    await page.getByRole("option", { name: /left hand/ }).waitFor();
    assert.match(await dialog.getByRole("status").first().textContent(), /3 of 3 regions · 2 rectangles/);

    // Outlines and names are painted; the default view fits the whole page.
    const fit = await page.evaluate(() => window.fixture.view());
    assert.equal(fit.regions, 3);
    assert.equal(fit.alpha, "off");
    assert.ok(fit.zoom > 1, `fit zoom ${fit.zoom}`);
    await page.screenshot({ path: `${captures}/atlas-viewer-en.png` });

    // Selecting a list entry zooms to that region and shows its details.
    await page.getByRole("option", { name: /left hand/ }).click();
    const details = page.getByLabel("Region details");
    await details.waitFor();
    assert.match(await details.textContent(), /hand\.left/);
    assert.match(await details.textContent(), /Hand/);
    assert.match(await details.textContent(), /8, 8, 24 × 16/);
    assert.match(await details.textContent(), /12 × 8 u/);
    const zoomed = await page.evaluate(() => window.fixture.view());
    assert.ok(zoomed.zoom > fit.zoom, `zoom to region ${zoomed.zoom}`);

    // Minimizing steps the page aside without dropping the selection, so the
    // stage and hierarchy behind the viewer stay usable while it is open.
    const highlighted = await page.evaluate(() => window.fixture.atlasHighlight);
    assert.ok(highlighted, "the region published a highlight first");
    await dialog.getByRole("button", { name: "Minimize atlas viewer" }).click();
    assert.equal(await dialog.getAttribute("data-compact"), "on");
    assert.equal(await page.locator(".atlasViewerBody").isVisible(), false);
    assert.equal(await page.locator(".atlasViewerStage canvas").isVisible(), false);
    assert.deepEqual(
      await page.evaluate(() => window.fixture.atlasHighlight),
      highlighted,
      "minimizing keeps the stage highlight",
    );
    await dialog.getByRole("button", { name: "Restore atlas viewer" }).click();
    assert.equal(await dialog.getAttribute("data-compact"), "off");
    assert.equal(await page.locator(".atlasViewerStage canvas").isVisible(), true);
    assert.equal(
      (await page.evaluate(() => window.fixture.view())).selected,
      zoomed.selected,
      "restoring keeps the focused region",
    );
    assert.deepEqual(await page.evaluate(() => window.fixture.atlasHighlight), highlighted);
    // The outline of the selected region is drawn in the selection colour.
    // The name box covers the top-left corner, so the bottom edge is sampled.
    const outlineX = zoomed.x + 8 * zoomed.zoom + 2;
    const outlineY = zoomed.y + (8 + 16) * zoomed.zoom - 1;
    assert.equal(
      await page.evaluate(
        ({ x, y }) => window.fixture.hasColourNear(x, y, [255, 209, 102]),
        { x: outlineX, y: outlineY },
      ),
      true,
      "selection outline along the region bottom edge",
    );

    // Names are painted over the region, and the toggle removes them again.
    const labelPoint = {
      x: zoomed.x + 8 * zoomed.zoom + 10,
      y: zoomed.y + 8 * zoomed.zoom + 6,
    };
    const underLabel = () =>
      page.evaluate(
        ({ x, y }) => window.fixture.readCanvas(x, y),
        labelPoint,
      );
    const labelled = await underLabel();
    await page.getByRole("button", { name: "Names" }).click();
    await page.waitForTimeout(120);
    const unlabelled = await underLabel();
    assert.notDeepEqual(unlabelled, labelled, "the name box is painted");
    assert.ok(unlabelled[0] > 170 && unlabelled[1] < 110, unlabelled.join(","));
    await page.getByRole("button", { name: "Names" }).click();

    // Outlines toggle the same way: without them the region border is artwork.
    await page.getByRole("button", { name: "Outlines" }).click();
    await page.waitForTimeout(120);
    const bare = await page.evaluate(
      ({ x, y }) => window.fixture.readCanvas(x, y),
      { x: outlineX, y: outlineY },
    );
    assert.ok(bare[0] > 170 && bare[1] < 110, bare.join(","));
    await page.getByRole("button", { name: "Outlines" }).click();

    // The cursor readout reports the page pixel and its alpha.
    const centre = await page.evaluate(() => {
      const view = window.fixture.view();
      return {
        x: view.x + 8 * view.zoom + (24 * view.zoom) / 2,
        y: view.y + 8 * view.zoom + (16 * view.zoom) / 2,
      };
    });
    const box = await page.locator(".atlasViewerStage canvas").boundingBox();
    await page.mouse.move(box.x + centre.x, box.y + centre.y);
    await page
      .locator(".atlasViewerStatus")
      .getByText(/alpha 255/)
      .waitFor();

    // Alpha-only paints coverage, so an opaque pixel turns white and a clear
    // one turns black instead of showing the checkerboard.
    await page.getByRole("button", { name: "Alpha only" }).click();
    await page.waitForFunction(
      () => window.fixture.view().alpha === "on",
      undefined,
      { timeout: 5000 },
    );
    // Fit first, so every sampled page pixel is on screen.
    await page.getByRole("button", { name: "Fit page" }).click();
    // The selected region carries a translucent selection fill, so the opaque
    // readout is asserted as "near white" and a half-transparent pixel is
    // asserted at its exact coverage.
    const opaque = await page.evaluate(() => {
      const view = window.fixture.view();
      return window.fixture.readCanvas(
        view.x + 20 * view.zoom,
        view.y + 16 * view.zoom,
      );
    });
    assert.ok(opaque.slice(0, 3).every((value) => value >= 235), opaque.join(","));
    assert.equal(opaque[3], 255);
    const half = await page.evaluate(() => {
      const view = window.fixture.view();
      return window.fixture.readCanvas(
        view.x + 50 * view.zoom,
        view.y + 14 * view.zoom,
      );
    });
    assert.ok(
      half.slice(0, 3).every((value) => Math.abs(value - 128) <= 2),
      `half-transparent coverage ${half.join(",")}`,
    );
    const fitted = await page.evaluate(() => window.fixture.view());
    const clear = await page.evaluate(() => {
      const view = window.fixture.view();
      return window.fixture.readCanvas(
        view.x + 60 * view.zoom,
        view.y + 44 * view.zoom,
      );
    });
    assert.deepEqual(clear, [0, 0, 0, 255], "transparent page pixel");
    await page.screenshot({ path: `${captures}/atlas-viewer-alpha.png` });
    await page.getByRole("button", { name: "Alpha only" }).click();
    await page.waitForFunction(() => window.fixture.view().alpha === "off");

    // Regression: one packed rectangle, two alias rows. `hand.left` (hand
    // slot, image) and `body.torso` (body slot, mesh) share 8, 8, 24 × 16, so
    // the caption, outline and details must follow the row a person selected
    // instead of the first alias in document order. Neither selection may
    // mutate the project the viewer was handed.
    const documentBefore = await page.evaluate(() => window.fixture.documentState());
    await page.getByRole("button", { name: "Fit page" }).click();
    await page.getByRole("option", { name: /left hand/ }).click();
    await page.waitForFunction(() =>
      window.fixture.view().captions?.startsWith("left hand"),
    );
    let alias = await page.evaluate(() => window.fixture.view());
    assert.equal(alias.selected, "default/hand/hand.left");
    assert.match(await page.getByLabel("Region details").textContent(), /hand\.left/);
    assert.doesNotMatch(
      await page.getByLabel("Region details").textContent(),
      /body\.torso/,
    );
    await page.screenshot({ path: `${captures}/atlas-viewer-alias-left.png` });

    await page.getByRole("option", { name: /torso/ }).click();
    await page.waitForFunction(() => window.fixture.view().captions?.startsWith("torso"));
    alias = await page.evaluate(() => window.fixture.view());
    assert.equal(alias.selected, "default/body/body.torso");
    assert.match(await page.getByLabel("Region details").textContent(), /body\.torso/);
    assert.doesNotMatch(
      await page.getByLabel("Region details").textContent(),
      /hand\.left/,
    );
    await page.screenshot({ path: `${captures}/atlas-viewer-alias-torso.png` });

    // The alpha view keeps the same caption priority for the selected row.
    await page.getByRole("button", { name: "Alpha only" }).click();
    await page.waitForFunction(() => window.fixture.view().alpha === "on");
    await page.waitForFunction(() => window.fixture.view().captions?.startsWith("torso"));
    await page.screenshot({ path: `${captures}/atlas-viewer-alias-alpha.png` });
    await page.getByRole("button", { name: "Alpha only" }).click();
    await page.waitForFunction(() => window.fixture.view().alpha === "off");

    // Rows on a shared rectangle carry slot and skin, so duplicates differ in
    // the list without relying on a potentially identical name.
    const leftRow = page.getByRole("option", { name: /left hand/ });
    assert.match(await leftRow.textContent(), /Hand/);
    assert.match(await leftRow.getAttribute("title"), /hand\.left · Hand · Default/);
    assert.match(
      await page.getByRole("option", { name: /torso/ }).textContent(),
      /Body/,
    );

    assert.equal(
      await page.evaluate(() => window.fixture.documentState()),
      documentBefore,
      "selecting both aliases left the project untouched",
    );

    // Bidirectional links: a row pick sends its bone to the editor and marks
    // every sharing row; a bone picked outside marks its rows here.
    await page.evaluate(() =>
      window.fixture.mountViewer({
        document: window.fixture.linkedDocument,
        skin: "default",
      }),
    );
    await page
      .getByRole("combobox", { name: "Atlas page" })
      .selectOption("sheet");
    await page.getByRole("option", { name: /open hand/ }).click();
    await page.waitForFunction(
      () => window.fixture.selectedBone === "hand.bone",
    );
    assert.deepEqual(await page.evaluate(() => window.fixture.atlasHighlight), {
      bone: "hand.bone",
      attachments: ["hand.open", "hand.fist"],
    });
    const fistRow = page.getByRole("option", { name: /fist/ });
    assert.equal(await fistRow.getAttribute("data-link"), "rectangle");
    assert.equal(await fistRow.getAttribute("data-unused"), "on");
    assert.match(await fistRow.textContent(), /shared rectangle/);
    assert.match(await fistRow.textContent(), /unused in this skin/);
    assert.equal(
      await page.getByRole("option", { name: /torso/ }).getAttribute("data-link"),
      null,
    );
    assert.match(
      await page.getByLabel("Region details").textContent(),
      /1 shared rectangle/,
    );
    await page.screenshot({ path: `${captures}/atlas-viewer-links.png` });

    // Reverse: a bone chosen in the hierarchy highlights its regions here.
    await page.evaluate(() =>
      window.fixture.mountViewer({
        document: window.fixture.linkedDocument,
        skin: "default",
        selectedBone: "body.bone",
      }),
    );
    await page.waitForFunction(() =>
      document
        .querySelector('[role="option"][data-followed="on"]')
        ?.textContent?.includes("torso"),
    );
    assert.equal(
      await page
        .getByRole("option", { name: /torso/ })
        .getAttribute("data-followed"),
      "on",
    );
    assert.deepEqual(await page.evaluate(() => window.fixture.atlasHighlight), {
      bone: "body.bone",
      attachments: ["body.torso"],
    });
    assert.equal(
      await page.evaluate(() => window.fixture.view().followed),
      "1",
    );
    await page.screenshot({ path: `${captures}/atlas-viewer-follow.png` });

    // Back to the base fixture for the interactions that follow.
    await page.evaluate(() => window.fixture.mountViewer());
    await page
      .getByRole("combobox", { name: "Atlas page" })
      .selectOption("sheet");

    // Clicking the shared cell walks its aliases, so the page reaches both.
    await page.getByRole("option", { name: /torso/ }).click();
    await page.getByRole("button", { name: "Fit page" }).click();
    const sharedPoint = await page.evaluate(() => {
      const view = window.fixture.view();
      return { x: view.x + 20 * view.zoom, y: view.y + 16 * view.zoom };
    });
    const sharedBox = await page.locator(".atlasViewerStage canvas").boundingBox();
    await page.mouse.click(sharedBox.x + sharedPoint.x, sharedBox.y + sharedPoint.y);
    await page.waitForFunction(
      () => window.fixture.view().selected === "default/hand/hand.left",
    );
    const afterFirstClick = await page.evaluate(() => window.fixture.view());
    await page.getByRole("button", { name: "Fit page" }).click();
    await page.mouse.click(sharedBox.x + sharedPoint.x, sharedBox.y + sharedPoint.y);
    await page.waitForFunction(
      () => window.fixture.view().selected === "default/body/body.torso",
    );
    await page.waitForFunction(() => window.fixture.view().captions?.startsWith("torso"));
    // The painted caption names this alias row, not the packed first alias.
    assert.equal(
      (await page.evaluate(() => window.fixture.view())).caption,
      "torso · Body",
      "a shared cell captions the selected alias",
    );
    await page.screenshot({ path: `${captures}/atlas-viewer-alias-cycle.png` });
    assert.notEqual(
      (await page.evaluate(() => window.fixture.view())).selected,
      afterFirstClick.selected,
    );

    // Wheel zoom keeps the pointer anchored, and dragging pans the page.
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, -240);
    await page.waitForFunction(
      (before) => window.fixture.view().zoom > before,
      fitted.zoom,
    );
    const beforeDrag = await page.evaluate(() => window.fixture.view());
    await page.mouse.move(box.x + 40, box.y + 40);
    await page.mouse.down();
    await page.mouse.move(box.x + 130, box.y + 100, { steps: 6 });
    await page.mouse.up();
    const afterDrag = await page.evaluate(() => window.fixture.view());
    assert.ok(
      afterDrag.x > beforeDrag.x + 60 && afterDrag.y > beforeDrag.y + 40,
      `panned ${beforeDrag.x},${beforeDrag.y} → ${afterDrag.x},${afterDrag.y}`,
    );
    await page.getByRole("button", { name: "Fit page" }).click();

    // Clicking the sheet selects the region under the pointer and shows it.
    const clickPoint = await page.evaluate(() => {
      const view = window.fixture.view();
      return { x: view.x + 45 * view.zoom, y: view.y + 10 * view.zoom };
    });
    await page
      .locator(".atlasViewerStage canvas")
      .click({ position: clickPoint });
    await page.waitForFunction(
      () => !!document.querySelector('[aria-label="Region details"]')?.textContent?.includes("hand.right"),
    );

    // Search narrows the list; a page switch reloads it.
    await page.getByRole("searchbox", { name: "Search regions" }).fill("right");
    await page.waitForFunction(
      () => document.querySelectorAll(".atlasViewerList [role=option]").length === 1,
    );
    assert.match(
      await page.locator(".atlasViewerCount").textContent(),
      /1 of 3 regions/,
    );
    await page.getByRole("searchbox", { name: "Search regions" }).fill("nothing");
    await page.getByText("No region matches this search.").waitFor();
    await page.getByRole("searchbox", { name: "Search regions" }).fill("");
    await pages.selectOption("loose");
    await page.getByRole("option", { name: /plain/ }).waitFor();
    assert.equal(
      await page.locator(".atlasViewerList [role=option]").count(),
      1,
    );
    assert.match(
      await page.locator(".atlasViewerCount").textContent(),
      /1 of 1 regions · 1 rectangles/,
    );
    await pages.selectOption("sheet");
    await page.getByRole("option", { name: /left hand/ }).waitFor();
    await page.getByRole("button", { name: "Fit page" }).click();

    // The same dialog in Russian, through the shared Help language setting.
    await page.evaluate(() => window.fixture.setLanguage("ru"));
    const russian = page.getByRole("dialog", {
      name: "Просмотр текстурного атласа",
    });
    await russian.waitFor();
    await page.getByRole("button", { name: "Только альфа" }).waitFor();
    await page.getByRole("combobox", { name: "Страница атласа" }).waitFor();
    await page.getByLabel("Поиск областей").waitFor();
    await page.screenshot({ path: `${captures}/atlas-viewer-ru.png` });
    await page.evaluate(() => window.fixture.setLanguage("en"));
    await page
      .getByRole("dialog", { name: "Texture atlas viewer" })
      .waitFor();

    // A declared page with no bytes names the asset and the recovery step.
    await page.evaluate(() => {
      window.fixture.images.clear("sheet");
      window.fixture.images.clear("loose");
      window.fixture.mountViewer({
        textures: { ghost: "parts/ghost.png" },
        document: { skins: [], slots: [] },
      });
    });
    const alert = page.getByRole("alert");
    await alert.waitFor();
    assert.match(await alert.textContent(), /ghost \(parts\/ghost\.png\)/);
    assert.match(await alert.textContent(), /rebind the file in Setup/);
    await page.screenshot({ path: `${captures}/atlas-viewer-error.png` });

    // With no textures and no bound images the viewer explains the empty state.
    await page.evaluate(() =>
      window.fixture.mountViewer({
        textures: {},
        document: { skins: [], slots: [] },
      }),
    );
    await page.getByText("No textures to show").waitFor();
    assert.match(
      await page.locator(".atlasViewerEmpty").textContent(),
      /Bind an image in Setup or open the Spineboy example/,
    );
    await page.screenshot({ path: `${captures}/atlas-viewer-empty.png` });

    // Closing is the only action, and no document state changed.
    await page.evaluate(() => window.fixture.mountViewer());
    await dialog.waitFor();
    await page.getByRole("button", { name: "Close atlas viewer" }).click();
    await page.waitForFunction(() => window.fixture.closed === true);

    // The viewer is non-modal so the editor stays usable; Escape still closes
    // it from inside the dialog, where a modal would have raised `cancel`.
    await page.evaluate(() => window.fixture.mountViewer());
    await dialog.waitFor();
    await page.getByRole("button", { name: "Fit page" }).focus();
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => window.fixture.closed === true);

    assert.deepEqual(errors, []);
    console.log(
      "PASS atlas viewer menu, pages, fit zoom, page switch, search, outline, names, selection details, alpha view and readout, wheel zoom, pan, Russian interface, missing-bytes and empty states",
    );
  } finally {
    await browser?.close();
    await server.close();
  }
});
