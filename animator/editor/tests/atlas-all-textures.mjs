// All textures grid inside Project → Inspect texture atlas, in real Chromium.
//
//   NODE_PATH=/tmp/pw166/node_modules node --test tests/atlas-all-textures.mjs
//
// Covers PNG and WebP thumbnails, transparency, many files, shared bindings,
// missing images, keyboard navigation, tile navigation and return to grid,
// Russian labels, and the real Orbit, Tank and Spineboy examples without edits.
// A BROWSER=webkit run uses Playwright WebKit instead of Chromium.

import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, extname, resolve, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const require = createRequire(import.meta.url);
const playwright = require("playwright");
const editor = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const examples = resolve(editor, "../../examples");
const captures =
  process.env.TEST_CAPTURE_DIR ?? resolve(editor, "../../runs/atlas-all-textures");

async function launch() {
  if (process.env.BROWSER === "webkit") {
    return playwright.webkit.launch();
  }
  return playwright.chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--enable-unsafe-webgpu", "--use-angle=metal"],
  });
}

async function rowsOnFirstLine(page) {
  return page.evaluate(() => {
    const tiles = [...document.querySelectorAll("[data-texture-tile]")];
    const tops = tiles.map((tile) => Math.round(tile.getBoundingClientRect().top));
    const first = Math.min(...tops);
    return tops.filter((top) => top <= first + 2).length;
  });
}

test("all textures grid, navigation and real examples stay read-only", async () => {
  await mkdir(captures, { recursive: true });
  const server = await createServer({
    server: { host: "127.0.0.1", port: 0, open: false, hmr: false },
  });
  let browser;
  try {
    await server.listen();
    const origin = server.resolvedUrls.local[0];
    browser = await launch();
    const page = await browser.newPage({
      viewport: { width: 1280, height: 820 },
      deviceScaleFactor: 1,
    });
    page.setDefaultTimeout(20000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error" && !/WebSocket|\[vite\]/.test(message.text()))
        errors.push(message.text());
    });
    await page.route("**/atlas-all-textures-test.html", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><body><script type="module" src="/tests/atlas-all-textures.browser.jsx"></script></body>`,
      }),
    );
    await page.route("**/fixture-examples/**", async (route) => {
      const pathname = new URL(route.request().url()).pathname;
      const rel = decodeURIComponent(pathname.replace(/^\/fixture-examples\//, ""));
      const target = resolve(examples, rel);
      if (!target.startsWith(examples + sep)) {
        await route.fulfill({ status: 404, body: "not found" });
        return;
      }
      try {
        const body = await readFile(target);
        const type =
          extname(target) === ".ron"
            ? "text/plain; charset=utf-8"
            : extname(target) === ".webp"
              ? "image/webp"
              : "image/png";
        await route.fulfill({ contentType: type, body });
      } catch {
        await route.fulfill({ status: 404, body: "not found" });
      }
    });
    await page.goto(origin + "atlas-all-textures-test.html");
    await page.waitForFunction(() => !!window.fixture);

    await page.evaluate(() => window.fixture.loadGrid());
    await page.evaluate(() => window.fixture.mount());
    const dialog = page.getByRole("dialog", { name: "Texture atlas viewer" });
    await dialog.waitFor();
    const before = await page.evaluate(() => window.fixture.projectState());

    await page.getByRole("button", { name: "All textures", exact: true }).click();
    const grid = page.locator(".atlasViewerGrid");
    await grid.waitFor();
    assert.equal(await page.locator("[data-texture-tile]").count(), 35);
    assert.match(
      await page.locator(".atlasViewerGridSummary").textContent(),
      /35 textures/,
    );
    await page.waitForFunction(() =>
      [...document.querySelectorAll(".atlasTextureThumb img")].every(
        (img) => img.complete && img.naturalWidth > 0,
      ),
    );
    assert.equal(await page.locator(".atlasTextureThumb img").count(), 33);
    assert.equal(
      await page.locator('[data-texture-tile="webp.01"] img').evaluate((img) =>
        img.src.startsWith("blob:"),
      ),
      true,
    );
    assert.equal(
      await page.locator('[data-texture-tile="missing.part"]').getAttribute("data-texture-state"),
      "missing",
    );
    assert.equal(
      await page.locator('[data-texture-tile="missing.part"] img').count(),
      0,
    );
    assert.match(
      await page.locator('[data-texture-tile="missing.part"]').textContent(),
      /Missing image/,
    );
    const shared = await page
      .locator('[data-texture-tile="shared.part"]')
      .textContent();
    assert.match(shared, /Bones: (bone\.body, bone\.arm|bone\.arm, bone\.body)/);
    assert.match(shared, /Slots: (Body, Arm|Arm, Body)/);
    assert.match(shared, /shared file/);
    assert.equal(
      await page.locator('[data-texture-tile="shared.alias"]').getAttribute("data-texture-shared"),
      "on",
    );
    assert.match(
      await page.locator('[data-texture-tile="bound.extra"]').textContent(),
      /No declared path/,
    );

    // Aspect-correct thumbnails preserve the source ratio and transparency.
    const geometry = await page.evaluate(() => {
      const measure = (asset) => {
        const tile = document.querySelector(`[data-texture-tile="${asset}"]`);
        const thumb = tile.querySelector(".atlasTextureThumb");
        const img = tile.querySelector("img");
        const rect = img.getBoundingClientRect();
        const canvas = document.createElement("canvas");
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const context = canvas.getContext("2d");
        context.drawImage(img, 0, 0);
        return {
          natural: img.naturalWidth / img.naturalHeight,
          rendered: rect.width / rect.height,
          alpha: context.getImageData(img.naturalWidth - 2, Math.floor(img.naturalHeight / 2), 1, 1).data[3],
          checker: getComputedStyle(thumb).backgroundImage,
          fit: getComputedStyle(img).objectFit,
        };
      };
      return { wide: measure("png.01"), tall: measure("png.02") };
    });
    for (const item of [geometry.wide, geometry.tall]) {
      assert.ok(
        Math.abs(item.natural - item.rendered) < 0.12,
        `aspect ${item.natural} vs ${item.rendered}`,
      );
      assert.equal(item.alpha, 0, "transparent strip stays transparent");
      assert.match(item.checker, /linear-gradient/);
      assert.equal(item.fit, "contain");
    }

    // Many files scroll, and the responsive grid changes column count.
    const scroll = page.locator(".atlasViewerGridScroll");
    assert.ok(await scroll.evaluate((el) => el.scrollHeight > el.clientHeight));
    const wideColumns = await rowsOnFirstLine(page);
    await page.setViewportSize({ width: 640, height: 820 });
    await page.waitForTimeout(150);
    const narrowColumns = await rowsOnFirstLine(page);
    assert.ok(
      narrowColumns < wideColumns,
      `columns ${wideColumns} -> ${narrowColumns}`,
    );
    await page.setViewportSize({ width: 1280, height: 820 });
    await page.waitForTimeout(150);
    await page.screenshot({ path: `${captures}/atlas-all-textures-en.png` });

    // Keyboard: arrows move between tiles; Enter opens the tile's page and
    // relevant region with the existing viewer selection.
    const order = await page.locator("[data-texture-tile]").evaluateAll((tiles) =>
      tiles.map((tile) => tile.dataset.textureTile),
    );
    const png05 = page.locator('[data-texture-tile="png.05"]');
    await png05.focus();
    await page.keyboard.press("ArrowRight");
    assert.equal(
      await page.evaluate(() => document.activeElement.dataset.textureTile),
      order[order.indexOf("png.05") + 1],
    );
    await page.keyboard.press("ArrowDown");
    const downTop = await page.evaluate(() => ({
      asset: document.activeElement.dataset.textureTile,
      top: document.activeElement.getBoundingClientRect().top,
    }));
    assert.ok(downTop.top > 0);
    await page.keyboard.press("End");
    assert.equal(
      await page.evaluate(() => document.activeElement.dataset.textureTile),
      order[order.length - 1],
    );
    await png05.focus();
    await page.keyboard.press("Enter");
    await page.locator(".atlasViewerBody").waitFor();
    await page.getByRole("combobox", { name: "Atlas page" }).waitFor();
    assert.equal(
      await page.getByRole("combobox", { name: "Atlas page" }).inputValue(),
      "png.05",
    );
    await page.getByLabel("Region details").waitFor();
    assert.match(await page.getByLabel("Region details").textContent(), /png\.05\.art/);
    assert.match(
      await page.evaluate(() => window.fixture.view().selected),
      /png\.05\.art$/,
    );
    assert.equal(
      await page.getByRole("button", { name: "All textures", exact: true }).getAttribute("aria-pressed"),
      "false",
    );
    await page.getByRole("button", { name: "All textures", exact: true }).click();
    await grid.waitFor();

    // Missing images still navigate to their page and keep the existing alert.
    await page.locator('[data-texture-tile="missing.part"]').click();
    await page.getByRole("alert").waitFor();
    assert.match(await page.getByRole("alert").textContent(), /parts\/missing\.png/);
    await page.getByRole("button", { name: "All textures", exact: true }).click();
    await grid.waitFor();

    // Russian interface through the shared Help language setting.
    await page.evaluate(() => window.fixture.setLanguage("ru"));
    await page
      .getByRole("dialog", { name: "Просмотр текстурного атласа" })
      .waitFor();
    await page.getByRole("button", { name: "Все текстуры", exact: true }).waitFor();
    await grid.waitFor();
    assert.match(
      await page.locator(".atlasViewerGridHint").textContent(),
      /Выберите плитку текстуры/,
    );
    assert.match(
      await page.locator('[data-texture-tile="missing.part"]').textContent(),
      /Изображение отсутствует/,
    );
    assert.match(
      await page.locator('[data-texture-tile="shared.part"]').textContent(),
      /Кости: (bone\.body, bone\.arm|bone\.arm, bone\.body)/,
    );
    await page.screenshot({ path: `${captures}/atlas-all-textures-ru.png` });
    await page.evaluate(() => window.fixture.setLanguage("en"));
    await page.getByRole("dialog", { name: "Texture atlas viewer" }).waitFor();
    assert.deepEqual(
      await page.evaluate(() => window.fixture.projectState()),
      before,
      "browsing the grid did not change the read-only project",
    );

    // Real examples: Orbit and Tank are multi-file projects, Spineboy is one
    // packed sheet. Each keeps its revision and textures after browsing.
    for (const [name, expected] of [
      ["orbit", 11],
      ["tank", 22],
      ["spineboy", 1],
    ]) {
      await page.evaluate((example) => window.fixture.openExample(example), name);
      const exampleBefore = await page.evaluate(() => window.fixture.projectState());
      assert.equal(exampleBefore.revision, 0);
      await page.evaluate(() => window.fixture.mount());
      await page.getByRole("dialog", { name: "Texture atlas viewer" }).waitFor();
      await page.getByRole("button", { name: "All textures", exact: true }).click();
      await grid.waitFor();
      assert.equal(await page.locator("[data-texture-tile]").count(), expected);
      assert.equal(
        await page.locator('[data-texture-state="ready"]').count(),
        expected,
        `${name} loads every declared texture`,
      );
      await page.waitForFunction(() =>
        [...document.querySelectorAll(".atlasTextureThumb img")].every(
          (img) => img.complete && img.naturalWidth > 0,
        ),
      );
      const asset = await page
        .locator("[data-texture-tile]")
        .first()
        .getAttribute("data-texture-tile");
      const tileText = await page.locator("[data-texture-tile]").first().textContent();
      assert.match(tileText, /parts\//);
      assert.match(tileText, /(Bones|Slots):/);
      await page.screenshot({ path: `${captures}/atlas-all-textures-${name}-grid.png` });
      await page.locator("[data-texture-tile]").first().click();
      await page.getByRole("combobox", { name: "Atlas page" }).waitFor();
      assert.equal(
        await page.getByRole("combobox", { name: "Atlas page" }).inputValue(),
        asset,
      );
      await page.locator(".atlasViewerList [role=option]").first().waitFor();
      const selected = await page.evaluate(() => window.fixture.view().selected);
      assert.ok(selected.length > 0, `${name} selected a region`);
      assert.match(
        await page.getByLabel("Region details").textContent(),
        new RegExp(asset.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
      );
      await page.getByRole("button", { name: "All textures", exact: true }).click();
      await grid.waitFor();
      await page.getByRole("button", { name: "Close atlas viewer" }).click();
      await page.waitForFunction(() => window.fixture.closed === true);
      assert.deepEqual(
        await page.evaluate(() => window.fixture.projectState()),
        exampleBefore,
        `${name} stayed unchanged`,
      );
    }

    await page.evaluate(() => window.fixture.unmount());
    assert.deepEqual(errors, []);
    console.log(
      "PASS all textures grid: 35 tiles, PNG/WebP transparency, shared links, missing images, responsive scroll, keyboard, tile navigation, Russian, Orbit/Tank/Spineboy read-only",
    );
  } finally {
    await browser?.close();
    await server.close();
  }
});
