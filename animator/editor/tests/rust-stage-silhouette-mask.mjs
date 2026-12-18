// Balance silhouette on the presented Rust canvas with a range mask.
//
//   node tests/rust-stage-silhouette-mask.mjs [capture-dir]
//
// The overlay traces an offscreen render of the same plan, so a clipped slot's
// silhouette must follow the mask outline instead of its attachment rectangle.
// This check opens a fixture whose only artwork is a 240 by 160 rectangle
// clipped by a triangular range mask, reads the padded artwork extent from the
// pane, then turns the balance overlay on and reads its own contour colour. The
// ring must sit on the rendered triangle edges and leave the clipped top-right
// corner empty, which a geometric rectangle ring would fill. Every assertion is
// a text metric decoded from a pane screenshot; captures go under the capture
// directory for visual review only and no image is attached anywhere. Without a
// presented WebGPU stage, Playwright or a GPU adapter the run reports the gap and
// exits zero.

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { decodePng } from "./png-metrics.mjs";

const editor = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const captures = resolve(process.argv[2] ?? join(editor, "../../runs/rust-stage-silhouette-mask"));

let chromium;
try {
  ({ chromium } = createRequire(import.meta.url)("playwright"));
} catch (error) {
  console.log(`skip: playwright is unavailable (${error.message.split("\n")[0]})`);
  process.exit(0);
}

await mkdir(captures, { recursive: true });
const server = await createServer({
  root: editor,
  logLevel: "error",
  server: { host: "127.0.0.1", port: 0 },
});
await server.listen();
const origin = server.resolvedUrls.local[0];

async function paneShot(page, name, { artworkOnly = false } = {}) {
  if (artworkOnly) await hideSiblings(page, true);
  const box = await page.locator(".rustStagePane").boundingBox();
  assert(box, "the Rust pane is laid out");
  const png = await page.screenshot({ path: join(captures, `${name}.png`), clip: box });
  if (artworkOnly) await hideSiblings(page, false);
  return decodePng(png);
}

function hideSiblings(page, hidden) {
  return page.evaluate((hide) => {
    for (const element of document.querySelectorAll(".rustStagePane > *"))
      if (!element.classList.contains("webgpuStage"))
        element.style.visibility = hide ? "hidden" : "";
  }, hidden);
}

/** Pixels within a colour tolerance of one overlay colour, with their bbox. */
function colourPixels(image, target, tolerance = 24) {
  const { width, height, pixels } = image;
  let count = 0;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4;
      const distance =
        Math.abs(pixels[at] - target[0]) +
        Math.abs(pixels[at + 1] - target[1]) +
        Math.abs(pixels[at + 2] - target[2]);
      if (distance > tolerance) continue;
      count += 1;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  return { count, bbox: count ? [minX, minY, maxX, maxY] : null };
}

/** Bounds of the largest painted region of the Rust surface. */
function artworkBounds(image) {
  const { width, height, pixels } = image;
  const colour = (at) => [pixels[at], pixels[at + 1], pixels[at + 2]];
  const backdrop = colour(0);
  const mask = new Uint8Array(width * height);
  for (let at = 0, pixel = 0; pixel < mask.length; pixel++, at += 4) {
    const [r, g, b] = colour(at);
    const distance =
      Math.abs(r - backdrop[0]) + Math.abs(g - backdrop[1]) + Math.abs(b - backdrop[2]);
    if (distance > 60) mask[pixel] = 1;
  }
  const seen = new Uint8Array(width * height);
  let best = null;
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue;
    const stack = [start];
    seen[start] = 1;
    let count = 0;
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    while (stack.length) {
      const index = stack.pop();
      const x = index % width;
      const y = (index - x) / width;
      count += 1;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const next = ny * width + nx;
        if (!mask[next] || seen[next]) continue;
        seen[next] = 1;
        stack.push(next);
      }
    }
    if (!best || count > best.count) best = { count, bbox: [minX, minY, maxX, maxY] };
  }
  return { width, height, bbox: best?.bbox ?? null, painted: best?.count ?? 0 };
}

/** Count of a colour inside a pixel box, for the clipped-corner probe. */
function countIn(image, target, box, tolerance = 24) {
  const { width, pixels } = image;
  let count = 0;
  for (let y = box[1]; y <= box[3]; y++) {
    for (let x = box[0]; x <= box[2]; x++) {
      const at = (y * width + x) * 4;
      const distance =
        Math.abs(pixels[at] - target[0]) +
        Math.abs(pixels[at + 1] - target[1]) +
        Math.abs(pixels[at + 2] - target[2]);
      if (distance <= tolerance) count += 1;
    }
  }
  return count;
}

let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--enable-unsafe-webgpu"],
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const legend = page.locator(".balanceLegend");
  const overlays = page.locator(".stageOverlays");

  await page.goto(`${origin}?renderer=webgpu`);
  await page.locator("footer .documentName").waitFor();
  const presented = await page
    .waitForFunction(
      () =>
        ["webgpu", "fallback"].includes(
          document.querySelector("[data-renderer-status]")?.dataset.rendererStatus,
        ),
      undefined,
      { timeout: 60_000 },
    )
    .then(() => true)
    .catch(() => false);
  const status = presented
    ? await page.evaluate(
        () => document.querySelector("[data-renderer-status]")?.dataset.rendererStatus,
      )
    : "none";
  if (status !== "webgpu") {
    console.log(`skip: no WebGPU stage presented (${status}); the overlay is unchecked`);
    await context.close();
    process.exit(0);
  }
  await page.locator(".webgpuStage[data-renderer-backend]").waitFor();

  const fixture = await readFile(
    new URL("./fixtures/silhouette-mask.json", import.meta.url),
  );
  const picker = page.waitForEvent("filechooser");
  await button("Open").click();
  await (await picker).setFiles({
    name: "silhouette-mask.json",
    mimeType: "application/json",
    buffer: fixture,
  });
  await page.waitForFunction(
    () => document.querySelector(".documentName")?.title === "silhouette-mask.json",
  );
  await button("Animate").click();
  for (const name of ["Show skeleton", "Show grid"])
    if ((await button(name).getAttribute("aria-pressed")) === "true")
      await button(name).click();
  await button("Fit").click();
  await page.waitForTimeout(600);

  const off = await paneShot(page, "mask-off");
  assert.equal(await overlays.getAttribute("data-balance"), "0");
  const artwork = artworkBounds(await paneShot(page, "mask-off-art", { artworkOnly: true }));
  assert(artwork.bbox, "the masked rectangle paints artwork");
  const [minX, minY, maxX, maxY] = artwork.bbox;
  const width = maxX - minX;
  const height = maxY - minY;
  assert(width > 80 && height > 80, `the artwork fills the pane, got ${width}/${height}`);
  // The triangular mask removes the top-right half of the rectangle.
  const corner = [
    Math.round(minX + width * 0.8),
    Math.round(minY),
    Math.round(maxX),
    Math.round(minY + height * 0.2),
  ];
  const silhouette = [0x74, 0xd8, 0xff];
  // The mask really clips the render: the top-right corner holds no artwork.
  const cornerArtwork = await paneShot(page, "mask-off-corner", { artworkOnly: true });
  const backdrop = [cornerArtwork.pixels[0], cornerArtwork.pixels[1], cornerArtwork.pixels[2]];
  let paintedCorner = 0;
  for (let y = corner[1]; y <= corner[3]; y++) {
    for (let x = corner[0]; x <= corner[2]; x++) {
      const at = (y * cornerArtwork.width + x) * 4;
      const distance =
        Math.abs(cornerArtwork.pixels[at] - backdrop[0]) +
        Math.abs(cornerArtwork.pixels[at + 1] - backdrop[1]) +
        Math.abs(cornerArtwork.pixels[at + 2] - backdrop[2]);
      if (distance > 60) paintedCorner += 1;
    }
  }
  assert.equal(paintedCorner, 0, "the range mask clipped the rectangle's top-right corner");

  await button("Silhouette and balance").click();
  await legend.waitFor();
  await page.waitForTimeout(800);
  assert.equal(Number(await overlays.getAttribute("data-balance")), 1);
  const on = await paneShot(page, "mask-on");
  const rings = colourPixels(on, silhouette);
  assert(rings.count > 100, `the silhouette ring is painted, got ${rings.count} pixels`);
  for (const [index, edge] of [
    [0, "left"],
    [1, "top"],
    [2, "right"],
    [3, "bottom"],
  ])
    assert(
      Math.abs(rings.bbox[index] - artwork.bbox[index]) <= 6,
      `the silhouette ${edge} edge sits on the artwork, got ` +
        `${rings.bbox[index]} against ${artwork.bbox[index]}`,
    );
  // A geometric rectangle ring would keep the clipped top-right corner; the
  // traced silhouette follows the mask and leaves it empty, like the artwork.
  assert.equal(
    countIn(on, silhouette, corner),
    0,
    "the silhouette follows the mask instead of the attachment rectangle",
  );

  await button("Silhouette and balance").click();
  assert.equal(await legend.count(), 0);
  await page.waitForTimeout(500);
  const restored = await paneShot(page, "mask-restored");
  assert.deepEqual(restored.pixels, off.pixels, "turning the overlay off restores the pane");
  assert.deepEqual(errors, []);
  console.log(
    `Rust masked silhouette: ${rings.count} ring pixels on the padded triangle ` +
      `(${width}x${height}), clipped corner empty, restore passed`,
  );
} finally {
  await browser?.close();
  // The dev server's plugin watchers keep the process alive after a run.
  await Promise.race([server.close(), new Promise((done) => setTimeout(done, 5_000))]);
  process.exit(process.exitCode ?? 0);
}
