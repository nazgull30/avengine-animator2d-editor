// Sprite sheet export regression in loopback Chromium.
//
// Two layers of evidence:
//   * synthetic checks exercise the grid plan and the encoder directly: exact
//     sheet dimensions, cell placement, padding pixels, frame order, the
//     partial last row, alpha versus background compositing and the oversized
//     sheet rejection;
//   * the production Orbit project drives the real Export Video dialog: the
//     sprite sheet download is one PNG with the configured cell size, padding
//     and columns, its used cells hold frames, the unused cell of the partial
//     last row stays empty, and the PNG sequence path still produces a ZIP.
//
//   CHROMIUM_PATH=... NODE_PATH=... node tests/video-sheet.mjs <capture-dir>
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { unzipSync } from "fflate";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/video-sheet.mjs <capture-dir>");
await mkdir(dir, { recursive: true });

const root = fileURLToPath(new URL("../", import.meta.url));

function pngSize(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return [view.getUint32(16), view.getUint32(20)];
}

/** PNG IHDR colour type: 6 means 32-bit RGBA. */
function pngColorType(bytes) {
  return bytes[25];
}

let server;
let browser;
try {
  server = await createServer({
    root,
    server: { host: "127.0.0.1", port: 0, open: false, hmr: false },
    logLevel: "error",
  });
  await server.listen();
  const origin = server.resolvedUrls.local[0];
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.setDefaultTimeout(20_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && !message.text().includes("404 (Not Found)")) {
      errors.push(message.text());
    }
  });
  await page.goto(origin);

  const layout = await page.evaluate(async () => {
    const module = await import("/tests/video-sheet.browser.ts");
    return module.layout();
  });
  assert.equal(layout.layout.width, 108);
  assert.equal(layout.layout.height, 132);
  assert.deepEqual(layout.auto, [7, 7]);
  assert.equal(layout.oversize.code, "workload_exceeded");
  console.log(
    `PASS synthetic layout: ${layout.layout.columns}x${layout.layout.rows} cells, ` +
      `${layout.layout.width}x${layout.layout.height} px`,
  );

  const synthetic = await page.evaluate(async () => {
    const module = await import("/tests/video-sheet.browser.ts");
    return module.synthetic();
  });
  assert.equal(synthetic.layout.width, 73);
  assert.equal(synthetic.layout.height, 132);
  assert.deepEqual(synthetic.pixels[4], [40, 90, 160, 255]);
  assert.deepEqual(synthetic.pixels[7], [160, 90, 160, 255]);
  assert.deepEqual(synthetic.pixels[8], [0, 0, 0, 0]);
  assert.deepEqual(synthetic.opaque[8], [17, 34, 51, 255]);
  assert.equal(synthetic.opaqueClear, 0);
  assert.equal(synthetic.mismatch.code, "invalid_input");
  console.log(
    `PASS synthetic sheet: 5 frames, ${synthetic.clear} clear pixels, ` +
      `${synthetic.bytes} bytes`,
  );

  const button = (name) => page.getByRole("button", { name, exact: true });
  await button("Help").click();
  await page.locator(".helpList button").filter({ hasText: /Orbit:/ }).click();
  await button("Open Orbit example").click();
  await page.locator('footer .documentName[title="orbit.ron"]').waitFor();
  await page.locator(".stage canvas").waitFor();
  await button("Export Video").click();
  const dialog = page.getByRole("dialog", { name: "Export Video" });
  const transparent = dialog.getByLabel("Transparent", { exact: true });

  await dialog.getByLabel("Sprite sheet", { exact: true }).check();
  assert(await transparent.isChecked(), "a sprite sheet starts transparent");
  assert.equal(
    await dialog.getByLabel("File limit (KB)", { exact: true }).count(),
    0,
    "a sprite sheet hides the size-limit field",
  );
  // The 360 px preset cells are replaced by an explicit 120 x 90 grid.
  await dialog.getByLabel("Cell width (px)", { exact: true }).fill("120");
  await dialog.getByLabel("Cell height (px)", { exact: true }).fill("90");
  await dialog.getByLabel("Padding (px)", { exact: true }).fill("6");
  await dialog.getByLabel("Columns", { exact: true }).fill("7");
  await button("Export Sprite sheet").click();

  const sheetLink = dialog.getByRole("link", { name: "Download Sprite sheet" });
  await sheetLink.or(dialog.getByRole("alert")).first().waitFor({ timeout: 120_000 });
  assert(await sheetLink.isVisible(), await dialog.innerText());
  const status = await dialog.getByRole("status").innerText();
  // 48 frames at 7 columns is 7 rows: 7 * 120 + 8 * 6 = 888 px wide, 7 * 90 + 8 * 6 = 678 px tall.
  assert.match(status, /Sprite sheet: 888×678 px/);
  assert.match(status, /48 frames/);
  assert.match(status, /7×7 cells of 120×90/);
  assert.match(status, /6 px padding/);

  const pending = page.waitForEvent("download");
  await sheetLink.click();
  const file = await pending;
  assert.equal(file.suggestedFilename(), "orbit-wave-sheet.png");
  const path = join(dir, "orbit-wave-sheet.png");
  await file.saveAs(path);
  const png = await readFile(path);
  assert.deepEqual(pngSize(png), [888, 678]);
  assert.equal(pngColorType(png), 6);

  // Cell (c, r) starts at x = 6 + 126c, y = 6 + 96r with 120 x 90 cells.
  const cellRect = (column, row) => [6 + 126 * column, 6 + 96 * row, 120, 90];
  const rects = [
    [0, 0, 888, 6], // outer padding, top
    [0, 0, 6, 678], // outer padding, left
    [126, 6, 6, 90], // gutter between cell 0 and cell 1
    [6, 96, 120, 6], // gutter between row 0 and row 1
    cellRect(0, 0), // frame 0
    cellRect(1, 0), // frame 1
    cellRect(0, 1), // frame 7
    cellRect(0, 6), // frame 42, partial last row
    cellRect(6, 6), // unused cell of the partial last row
  ];
  const text = png.toString("base64");
  const { regions, analytic } = await page.evaluate(
    async ({ text, rects }) => {
      const module = await import("/tests/video-sheet.browser.ts");
      return { regions: await module.regions(text, rects), analytic: await module.analyze(text) };
    },
    { text, rects },
  );
  for (const index of [0, 1, 2, 3, 8]) {
    assert.equal(
      regions[index].opaque + regions[index].partial,
      0,
      `padding rect ${index} stays clear`,
    );
  }
  for (const index of [4, 5, 6, 7]) {
    assert(regions[index].opaque > 0, `used cell ${index} holds a rendered frame`);
  }
  assert.equal(regions[8].opaque, 0, "the unused cell stays clear");
  assert.equal(regions[8].clear, 120 * 90, "the unused cell is fully transparent");
  assert.equal(analytic.width, 888);
  assert.equal(analytic.height, 678);
  assert(analytic.clear > 10_000, "the transparent sheet keeps clear pixels");
  assert(analytic.opaque > 10_000, "the transparent sheet keeps rendered pixels");
  assert.equal(analytic.colorType, 6);
  console.log(`PASS sprite sheet: ${analytic.width}x${analytic.height}, ${png.length} bytes`);

  // Background compositing: padding and the unused cell take the fill colour.
  await transparent.uncheck();
  await button("Export Sprite sheet").click();
  const opaqueLink = dialog.getByRole("link", { name: "Download Sprite sheet" });
  await opaqueLink.or(dialog.getByRole("alert")).first().waitFor({ timeout: 120_000 });
  assert(await opaqueLink.isVisible(), await dialog.innerText());
  const color = await dialog.locator('input[type="color"]').inputValue();
  const expected = [1, 3, 5].map((offset) => parseInt(color.slice(offset, offset + 2), 16));
  const opaquePending = page.waitForEvent("download");
  await opaqueLink.click();
  const opaqueFile = await opaquePending;
  const opaquePath = join(dir, "orbit-wave-sheet-opaque.png");
  await opaqueFile.saveAs(opaquePath);
  const opaquePng = await readFile(opaquePath);
  const opaque = await page.evaluate(
    async ({ text }) => {
      const module = await import("/tests/video-sheet.browser.ts");
      const points = [
        [0, 0],
        [1, 1],
        [126, 96],
        [6 + 126 * 6, 6 + 96 * 6],
      ];
      return { pixels: await module.probe(text, points), analytic: await module.analyze(text) };
    },
    { text: opaquePng.toString("base64") },
  );
  for (const pixel of opaque.pixels) {
    assert.deepEqual(pixel, [...expected, 255], "an opaque sheet composites the background");
  }
  assert.equal(opaque.analytic.clear, 0, "an opaque sheet has no clear pixels");
  assert.deepEqual(pngSize(opaquePng), [888, 678]);
  console.log(`PASS opaque sheet: background ${color}`);

  await dialog.getByLabel("PNG sequence", { exact: true }).check();
  await button("Export PNG sequence").click();
  const pngLink = dialog.getByRole("link", { name: "Download PNG sequence" });
  await pngLink.or(dialog.getByRole("alert")).first().waitFor({ timeout: 120_000 });
  assert(await pngLink.isVisible(), await dialog.innerText());
  const zipPending = page.waitForEvent("download");
  await pngLink.click();
  const zipFile = await zipPending;
  const zipPath = join(dir, "orbit-wave.zip");
  await zipFile.saveAs(zipPath);
  const entries = Object.keys(unzipSync(await readFile(zipPath))).sort();
  assert.equal(entries.length, 48);
  assert.equal(entries[0], "orbit-wave_0001.png");

  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
  await writeFile(
    join(dir, "video-sheet.json"),
    JSON.stringify(
      {
        layout,
        synthetic,
        sheet: {
          width: analytic.width,
          height: analytic.height,
          clear: analytic.clear,
          opaque: analytic.opaque,
          bytes: png.length,
          regions,
        },
        opaque: { background: color, bytes: opaquePng.length, pixels: opaque.pixels },
        sequence: { entries: entries.length },
      },
      null,
      2,
    ),
  );
  console.log("Sprite sheet export verified");
} finally {
  await browser?.close();
  await server?.close();
}
