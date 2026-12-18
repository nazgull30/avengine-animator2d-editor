// PNG sequence export regression in loopback Chromium.
//
// Two layers of evidence:
//   * a synthetic reel exercises the encoder directly: ZIP entry names and
//     padding, one file per reel frame, the first/last frame boundaries, clear
//     versus half-transparent pixels and opaque background compositing;
//   * the production Orbit project drives the real Export Video dialog: the
//     PNG sequence download is a ZIP with 48 lossless 360×360 RGBA frames, its
//     first and last frames differ, transparency is the PNG default, unchecking
//     Transparent composites the selected colour, and the existing GIF export
//     still produces a valid file.
//
//   CHROMIUM_PATH=... NODE_PATH=... node tests/video-png.mjs <capture-dir>
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { unzipSync } from "fflate";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/video-png.mjs <capture-dir>");
await mkdir(dir, { recursive: true });

const root = fileURLToPath(new URL("../", import.meta.url));

function namesOf(bytes) {
  return Object.keys(unzipSync(bytes)).sort();
}

function pngSize(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return [view.getUint32(16), view.getUint32(20)];
}

async function downloadZip(page, link, target) {
  const pending = page.waitForEvent("download");
  await link.click();
  const file = await pending;
  assert.equal(file.suggestedFilename(), "orbit-wave.zip");
  await file.saveAs(target);
  return readFile(target);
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

  const synthetic = await page.evaluate(async () => {
    const module = await import("/tests/video-png.browser.ts");
    return module.synthetic();
  });
  assert.equal(synthetic.frames, 5);
  assert.equal(synthetic.first.width, 64);
  assert.equal(synthetic.first.height, 64);
  assert.equal(synthetic.first.colorType, 6);
  assert.equal(synthetic.firstMarker[3], 255);
  assert.equal(synthetic.lastMarker[3], 255);
  assert.equal(synthetic.opaque.corner[3], 255);
  assert.equal(synthetic.opaque.clear, 0);
  assert(synthetic.first.checksum !== synthetic.last.checksum);
  console.log(`PASS synthetic: ${synthetic.names.join(", ")}`);

  const button = (name) => page.getByRole("button", { name, exact: true });
  await button("Help").click();
  await page.locator(".helpList button").filter({ hasText: /Orbit:/ }).click();
  await button("Open Orbit example").click();
  await page.locator('footer .documentName[title="orbit.ron"]').waitFor();
  await page.locator(".stage canvas").waitFor();
  await button("Export Video").click();
  const dialog = page.getByRole("dialog", { name: "Export Video" });
  const transparent = dialog.getByLabel("Transparent", { exact: true });
  const limit = dialog.getByLabel("File limit (KB)", { exact: true });

  await dialog.getByLabel("PNG sequence", { exact: true }).check();
  assert(await transparent.isChecked(), "PNG defaults to transparent RGBA");
  assert.equal(await limit.count(), 0, "PNG hides the size-limit field");
  await button("Export PNG sequence").click();
  const pngLink = dialog.getByRole("link", { name: "Download PNG sequence" });
  await pngLink.or(dialog.getByRole("alert")).first().waitFor({ timeout: 120_000 });
  assert(await pngLink.isVisible(), await dialog.innerText());
  const preview = await dialog.locator(".videoPreview").innerText();
  assert.equal(preview, "48 PNG frames in a ZIP");
  const status = await dialog.getByRole("status").innerText();
  const bytes = Number(status.match(/([\d,]+) bytes/)?.[1].replaceAll(",", ""));
  assert(bytes > 0, status);

  const transparentZip = await downloadZip(page, pngLink, join(dir, "orbit-wave.zip"));
  const expected = Array.from(
    { length: 48 },
    (_, index) => `orbit-wave_${String(index + 1).padStart(4, "0")}.png`,
  );
  assert.deepEqual(namesOf(transparentZip), expected);
  const entries = unzipSync(transparentZip);
  assert.deepEqual(pngSize(entries[expected[0]]), [360, 360]);
  assert.deepEqual(pngSize(entries[expected[47]]), [360, 360]);

  const decode = (bytes) =>
    page.evaluate(
      async (text) => (await import("/tests/video-png.browser.ts")).decodePng(text),
      Buffer.from(bytes).toString("base64"),
    );
  const first = await decode(entries[expected[0]]);
  const last = await decode(entries[expected[47]]);
  assert.equal(first.width, 360);
  assert.equal(first.colorType, 6);
  assert(first.clear > 1_000, "transparent export keeps clear pixels");
  assert(first.opaque > 0, "transparent export keeps printable pixels");
  assert(first.checksum !== last.checksum, "first and last exported frames differ");
  console.log(`PASS transparent ZIP: ${expected[0]} .. ${expected[47]}, ${transparentZip.length} bytes`);

  await transparent.uncheck();
  await button("Export PNG sequence").click();
  const opaqueLink = dialog.getByRole("link", { name: "Download PNG sequence" });
  await opaqueLink.or(dialog.getByRole("alert")).first().waitFor({ timeout: 120_000 });
  assert(await opaqueLink.isVisible(), await dialog.innerText());
  const color = await dialog.locator('input[type="color"]').inputValue();
  const expectedColor = [1, 3, 5].map((offset) => parseInt(color.slice(offset, offset + 2), 16));
  const opaqueZip = await downloadZip(page, opaqueLink, join(dir, "orbit-wave-opaque.zip"));
  const opaqueEntries = unzipSync(opaqueZip);
  assert.deepEqual(namesOf(opaqueZip), expected);
  const opaque = await decode(opaqueEntries[expected[0]]);
  assert.equal(opaque.clear, 0, "opaque export has no clear pixels");
  assert.deepEqual(opaque.corner, [...expectedColor, 255], "opaque export composites the background");
  console.log(`PASS opaque ZIP: background ${color}`);

  await dialog.getByLabel("GIF", { exact: true }).check();
  await button("Export GIF").click();
  const gifLink = dialog.getByRole("link", { name: "Download GIF" });
  await gifLink.or(dialog.getByRole("alert")).first().waitFor({ timeout: 120_000 });
  assert(await gifLink.isVisible(), await dialog.innerText());
  const pending = page.waitForEvent("download");
  await gifLink.click();
  const gifFile = await pending;
  assert.equal(gifFile.suggestedFilename(), "orbit-wave.gif");
  const gifPath = join(dir, "orbit-wave.gif");
  await gifFile.saveAs(gifPath);
  const gif = await readFile(gifPath);
  assert.match(gif.toString("ascii", 0, 6), /^GIF8[79]a$/);
  assert.equal(gif.readUInt16LE(6), 360);
  assert.equal(gif.readUInt16LE(8), 360);
  console.log(`PASS existing GIF export: ${gif.length} bytes`);

  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
  await writeFile(
    join(dir, "video-png.json"),
    JSON.stringify(
      {
        synthetic,
        transparent: { entries: expected.length, bytes: transparentZip.length, first, last },
        opaque: { bytes: opaqueZip.length, corner: opaque.corner },
        gif: { bytes: gif.length },
      },
      null,
      2,
    ),
  );
  console.log("PNG sequence export verified");
} finally {
  await browser?.close();
  await server?.close();
}
