// Layered assembly preview in the real built editor with the bundled Orbit and
// Spineboy examples. The panel must open on a slot that already has artwork,
// draw that artwork's cropped pixels inside the panel (not only on the stage),
// and keep every write untouched until Apply.
//
//   npm --prefix animator/editor run build
//   NODE_PATH=<playwright-modules> node tests/assembly-preview-examples.mjs <capture-dir>

import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { preview } from "vite";

const { chromium, webkit } = createRequire(import.meta.url)("playwright");
const editor = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dir = resolve(process.argv[2] ?? join(editor, "../../runs/visual-assembly"));
const dist = process.argv[3] ?? "dist";
await mkdir(dir, { recursive: true });

const server = await preview({
  build: { outDir: dist, emptyOutDir: false },
  preview: { outDir: dist, host: "127.0.0.1", port: 0, open: false },
});
let browser;
try {
  const engine = process.env.ANIMATOR_BROWSER === "webkit" ? webkit : chromium;
  browser = await engine.launch(
    engine === chromium
      ? {
          executablePath: process.env.CHROMIUM_PATH,
          args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
        }
      : {},
  );
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const canvas = page.locator(".stage canvas");
  await page.goto(server.resolvedUrls.local[0]);
  await canvas.waitFor();

  async function openExample(name) {
    await page.getByRole("button", { name: "Examples", exact: true }).click();
    const item = page.getByRole("menuitem", { name: new RegExp(`^${name}`) });
    await item.waitFor();
    await item.click();
    await page.waitForFunction(
      (expected) =>
        document.querySelector(".documentName")?.textContent?.trim() ===
        expected,
      name,
    );
    await canvas.waitFor();
  }

  async function checkAssembly(name, file) {
    await page.getByRole("button", { name: "Layered assembly", exact: true }).click();
    const dialog = page.locator("dialog.assemblyPanel");
    await dialog.waitFor();
    await page.waitForSelector('.assemblyPreview[data-preview-state="ready"]');
    const preview = dialog.locator("section.assemblyPreview");
    const asset = await preview.getAttribute("data-asset");
    const crop = await preview.getAttribute("data-crop");
    const pivot = await dialog.locator('[data-pivot-marker="true"]').count();
    assert.ok(asset, `${name} should resolve an asset`);
    assert.ok(crop, `${name} should resolve a crop`);
    assert.equal(pivot, 1, `${name} should show a pivot marker`);
    const pixels = await page.evaluate(() => {
      const element = document.querySelector(".assemblyPreviewCanvas");
      const context = element.getContext("2d");
      const data = context.getImageData(0, 0, element.width, element.height).data;
      let opaque = 0;
      let transparent = 0;
      for (let index = 3; index < data.length; index += 4) {
        if (data[index] > 0) opaque += 1;
        else transparent += 1;
      }
      return {
        width: element.width,
        height: element.height,
        opaque,
        transparent,
      };
    });
    assert.ok(pixels.opaque > 0, `${name} preview should draw artwork pixels`);
    assert.ok(pixels.transparent > 0, `${name} preview should keep alpha`);
    await page.screenshot({ path: join(dir, file) });
    await dialog.locator(".assemblyBar button").click();
    assert.equal(await dialog.count(), 0);
    return { name, asset, crop, ...pixels };
  }

  await openExample("Orbit");
  const orbit = await checkAssembly("Orbit", "assembly-orbit.png");
  await openExample("Spineboy");
  const spineboy = await checkAssembly("Spineboy", "assembly-spineboy.png");
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ orbit, spineboy }));
} finally {
  await browser?.close();
  await server.httpServer.close();
}
