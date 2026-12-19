// The atlas viewer on the real Spineboy example, in real Chromium.
//
//   NODE_PATH=/tmp/pw166/node_modules node --test tests/atlas-viewer-spineboy.mjs
//
// The example's `animator.ron` is parsed by the committed WebAssembly document
// parser and its 1024 × 256 `parts/spineboy.png` is bound as the page, so this
// reads a real editable project rather than a fixture. Captures are written
// under TEST_CAPTURE_DIR (or ../../runs/atlas-viewer) for a human or vision
// pass; no bitmap is read back into a model here.

import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const editor = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const example = resolve(editor, "../../examples/spineboy");
const captures =
  process.env.TEST_CAPTURE_DIR ?? resolve(editor, "../../runs/atlas-viewer");

test("atlas viewer reads the shipped Spineboy page without editing it", async () => {
  await mkdir(captures, { recursive: true });
  const ron = await readFile(resolve(example, "animator.ron"));
  const png = await readFile(resolve(example, "parts/spineboy.png"));
  const server = await createServer({
    server: { host: "127.0.0.1", port: 0, open: false, hmr: false },
  });
  let browser;
  try {
    await server.listen();
    const origin = server.resolvedUrls.local[0];
    browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH,
      // Real GPU path on the Metal host, as in the fixture check.
      args: ["--enable-unsafe-webgpu", "--use-angle=metal"],
    });
    const page = await browser.newPage({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 1,
    });
    page.setDefaultTimeout(20000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error" && !/WebSocket|\[vite\]/.test(message.text()))
        errors.push(message.text());
    });
    await page.route("**/atlas-viewer-test.html", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><body><script type="module" src="/tests/atlas-viewer.browser.jsx"></script></body>`,
      }),
    );
    await page.route("**/fixture-spineboy.ron", (route) =>
      route.fulfill({ contentType: "text/plain", body: ron }),
    );
    await page.route("**/fixture-spineboy.png", (route) =>
      route.fulfill({ contentType: "image/png", body: png }),
    );
    await page.goto(origin + "atlas-viewer-test.html");
    await page.waitForFunction(() => window.fixture);
    await page.evaluate(() => window.fixture.openSpineboy());
    const before = await page.evaluate(() => window.fixture.projectState());
    assert.equal(before.revision, 0);

    await page.evaluate(() => window.fixture.mountProjectViewer());
    await page.getByRole("dialog", { name: "Texture atlas viewer" }).waitFor();
    await page.locator(".atlasViewerList [role=option]").first().waitFor();

    // One page: the whole 1024 × 256 sheet, all 78 attachments on 40 rectangles.
    const options = await page
      .getByRole("combobox", { name: "Atlas page" })
      .locator("option")
      .allTextContents();
    assert.equal(options.length, 1);
    assert.match(options[0], /^spineboy — 1024×256 · 78 regions$/);
    const count = await page.locator(".atlasViewerCount").textContent();
    assert.match(count, /78 of 78 regions · 40 rectangles/);
    const view = await page.evaluate(() => window.fixture.view());
    assert.equal(view.regions, 78);
    // The whole sheet is on screen after the default fit.
    assert.ok(view.zoom > 0.5 && view.zoom <= 8, `fit zoom ${view.zoom}`);
    await page.screenshot({ path: `${captures}/atlas-viewer-spineboy.png` });

    // Search narrows to one family of art the sheet carries.
    await page.getByRole("searchbox", { name: "Search regions" }).fill("muzzle");
    const filtered = await page
      .locator(".atlasViewerList [role=option]")
      .count();
    assert.ok(filtered > 0 && filtered < 78, `filtered ${filtered}`);
    await page
      .locator(".atlasViewerList [role=option]")
      .first()
      .click();
    const details = page.getByLabel("Region details");
    await details.waitFor();
    const text = await details.textContent();
    assert.match(text, /spineboy/);
    assert.match(text, /Source pixels/);
    await page.screenshot({ path: `${captures}/atlas-viewer-spineboy-region.png` });

    // A real region's alpha is readable, and the alpha view paints coverage.
    await page.getByRole("searchbox", { name: "Search regions" }).fill("");
    await page.getByRole("button", { name: "Fit page" }).click();
    const box = await page.locator(".atlasViewerStage canvas").boundingBox();
    const probe = await page.evaluate(() => {
      const view = window.fixture.view();
      return { x: view.x + 512 * view.zoom, y: view.y + 128 * view.zoom };
    });
    await page.mouse.move(box.x + probe.x, box.y + probe.y);
    await page
      .locator(".atlasViewerStatus")
      .getByText(/alpha \d+/)
      .waitFor();
    await page.getByRole("button", { name: "Alpha only" }).click();
    await page.waitForFunction(() => window.fixture.view().alpha === "on");
    await page.screenshot({ path: `${captures}/atlas-viewer-spineboy-alpha.png` });

    // Closing leaves the project untouched: same revision, same textures.
    await page.getByRole("button", { name: "Close atlas viewer" }).click();
    await page.waitForFunction(() => window.fixture.closed === true);
    const after = await page.evaluate(() => window.fixture.projectState());
    assert.deepEqual(after, before);
    assert.match(Object.values(after.textures)[0], /parts\/spineboy\.png/);

    assert.deepEqual(errors, []);
    console.log(
      "PASS Spineboy atlas page, 78 regions on 40 rectangles, search, region details, alpha readout and view, unchanged revision",
    );
  } finally {
    await browser?.close();
    await server.close();
  }
});
