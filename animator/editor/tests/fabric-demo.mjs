// Browser acceptance for the bundled weighted mesh fabric example.
//
//   node tests/fabric-demo.mjs <capture-dir> [dist-dir]
//
// The example is original art plus a weighted mesh: `examples/fabric/` holds the
// rig document and the pattern PNG the document's own `textures` map names. This
// test opens it the way a user does, from the **Characters** picker, and reads
// text metrics from the stage pixels rather than comparing an image:
//
//   1. texture binding: the stage shows the navy and cream colours that only
//      the generated fabric PNG contains, so an unbound texture cannot pass;
//   2. deformation: scrubbing the **Breeze** clip to two later frames moves the
//      cloth's opaque-pixel centroid, so a frozen rig cannot pass;
//   3. reopen: a page reload and a second open produce the same metrics at
//      frame 0, so the project survives a round trip.
//
// Build the editor first (`npm run build`); a dev server carries the same
// `examples/` globs but the committed dist is what the captures describe.

import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
const dist = process.argv[3] ?? "dist";
assert(dir, "Usage: node tests/fabric-demo.mjs <capture-dir> [dist-dir]");
await mkdir(dir, { recursive: true });

/** Authored PNG colours; the tolerance absorbs resampling on triangle edges. */
const CREAM = [0xf2, 0xe2, 0xb8];
const NAVY = [0x23, 0x2c, 0x5a];
const FPS = 24;
const BREEZE_END_FRAME = 48;

const near = (value, target, tolerance) => Math.abs(value - target) <= tolerance;

/** One stage capture reduced to counts, colour coverage and geometry. */
async function stageMetrics(page, canvas, path) {
  const png = await canvas.screenshot({ path });
  return page.evaluate(
    async ({ data, cream, navy }) => {
      const bitmap = await createImageBitmap(await (await fetch(data)).blob());
      const { width, height } = bitmap;
      const context = new OffscreenCanvas(width, height).getContext("2d");
      context.drawImage(bitmap, 0, 0);
      const pixels = context.getImageData(0, 0, width, height).data;
      const near = (value, target, tolerance) => Math.abs(value - target) <= tolerance;
      let opaque = 0;
      let creamCount = 0;
      let navyCount = 0;
      let cloth = 0;
      let sumX = 0;
      let sumY = 0;
      const bounds = [width, -1, height, -1];
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i + 3] < 128) continue;
        opaque++;
        const at = i / 4;
        const x = at % width;
        const y = Math.floor(at / width);
        const [r, g, b] = [pixels[i], pixels[i + 1], pixels[i + 2]];
        const isCream = near(r, cream[0], 24) && near(g, cream[1], 28) && near(b, cream[2], 34);
        const isNavy = near(r, navy[0], 24) && near(g, navy[1], 24) && near(b, navy[2], 28);
        if (isCream) creamCount++;
        if (isNavy) navyCount++;
        // Only the fabric colours belong to the cloth; the stage backdrop is
        // opaque too, so it must not dilute the shape metrics.
        if (!isCream && !isNavy) continue;
        cloth++;
        sumX += x;
        sumY += y;
        bounds[0] = Math.min(bounds[0], x);
        bounds[1] = Math.max(bounds[1], x);
        bounds[2] = Math.min(bounds[2], y);
        bounds[3] = Math.max(bounds[3], y);
      }
      return {
        width,
        height,
        opaque,
        cream: creamCount,
        navy: navyCount,
        cloth,
        centroid: [Math.round((sumX / cloth) * 100) / 100, Math.round((sumY / cloth) * 100) / 100],
        bounds,
      };
    },
    { data: `data:image/png;base64,${png.toString("base64")}`, cream: CREAM, navy: NAVY },
  );
}

const server = await preview({
  build: { outDir: dist, emptyOutDir: false },
  preview: { outDir: dist, host: "127.0.0.1", port: 0, open: false },
});
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const canvas = page.locator(".stage canvas");
  const clip = page.getByRole("combobox", { name: "Clip", exact: true });
  const ruler = page.getByRole("slider", { name: "Frame", exact: true });
  const footer = page.locator("footer");

  const settle = () =>
    page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );

  async function openFabric(on) {
    await on.goto(server.resolvedUrls.local[0]);
    await on.locator(".stage canvas").waitFor();
    await on.getByRole("button", { name: "Characters", exact: true }).click();
    const item = on.getByRole("menuitem", { name: "Fabric", exact: true });
    await item.waitFor();
    await item.click();
    await on.locator(".stage canvas").waitFor();
    const picker = on.getByRole("combobox", { name: "Clip", exact: true });
    await picker.locator('option[value="breeze"]').waitFor({ state: "attached" });
    await on.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    assert.equal(await picker.inputValue(), "breeze");
    assert.doesNotMatch(
      (await on.locator("footer").innerText()).replaceAll("\n", " "),
      /missing|Cannot/,
    );
  }

  /** Seek by clicking the shared ruler strip, the editor's own scrub path. */
  async function seek(frame) {
    const box = await ruler.boundingBox();
    assert(box && box.width > 0, "the frame ruler is visible");
    await page.mouse.click(box.x + (box.width * frame) / BREEZE_END_FRAME, box.y + box.height / 2);
    await settle();
    const now = Number(await ruler.getAttribute("aria-valuenow"));
    assert(Math.abs(now - frame) <= 2, `expected frame ${frame}, landed on ${now}`);
  }

  await openFabric(page);
  const options = await clip.locator("option").evaluateAll((entries) => entries.map((entry) => entry.value));
  assert.deepEqual(options, ["breeze", "gust"], "the example carries both clips");

  const start = await stageMetrics(page, canvas, `${dir}/fabric-start.png`);
  assert(start.cloth > 3000, `expected a textured cloth, got ${start.cloth} fabric pixels`);
  assert(start.cream > 400, `expected cream fabric pixels, got ${start.cream}`);
  assert(start.navy > 400, `expected navy fabric pixels, got ${start.navy}`);

  await seek(12);
  const mid = await stageMetrics(page, canvas, `${dir}/fabric-mid.png`);
  await seek(36);
  const late = await stageMetrics(page, canvas, `${dir}/fabric-late.png`);

  const shift = (a, b) => Math.hypot(a.centroid[0] - b.centroid[0], a.centroid[1] - b.centroid[1]);
  assert(shift(start, mid) > 2, `frame 12 must deform the cloth (moved ${shift(start, mid)} px)`);
  assert(shift(start, late) > 2, `frame 36 must deform the cloth (moved ${shift(start, late)} px)`);
  assert(shift(mid, late) > 2, "the two later frames differ from each other");
  for (const [label, metrics] of [["12", mid], ["36", late]]) {
    assert(metrics.cream > 300, `frame ${label} keeps cream texture pixels (${metrics.cream})`);
    assert(metrics.navy > 300, `frame ${label} keeps navy texture pixels (${metrics.navy})`);
  }

  const second = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  second.setDefaultTimeout(15000);
  second.on("pageerror", (error) => errors.push(error.message));
  await openFabric(second);
  const reopened = await stageMetrics(
    second,
    second.locator(".stage canvas"),
    `${dir}/fabric-reopened.png`,
  );
  assert.deepEqual(reopened, start, "a reload and a second open reproduce the frame-0 stage");
  assert.deepEqual(errors, []);
  console.log({
    options,
    start,
    mid,
    late,
    shifted: [shift(start, mid), shift(start, late), shift(mid, late)],
  });
} finally {
  await browser?.close();
  await server.httpServer.close();
}
