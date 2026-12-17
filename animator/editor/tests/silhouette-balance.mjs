import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/silhouette-balance.mjs <capture-dir>");
await mkdir(dir, { recursive: true });
const server = await preview({
  build: { outDir: process.argv[3] ?? "dist" },
  preview: { host: "127.0.0.1", port: 0, open: false },
});
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const canvas = page.locator(".stage canvas");
  const legend = page.locator(".balanceLegend");
  const speedLegend = page.locator(".speedLegend");
  const shot = async (name) => {
    await page.screenshot({ path: `${dir}/${name}.png` });
    return canvas.screenshot({ path: `${dir}/${name}-canvas.png` });
  };
  const open = async (file, name) => {
    const picker = page.waitForEvent("filechooser");
    await button("Open").click();
    await (await picker).setFiles(file);
    await page.waitForFunction(
      (wanted) => document.querySelector(".documentName")?.title === wanted,
      name,
    );
    await button("Open").waitFor();
  };
  const setFrame = async (target) => {
    const frame = page.getByRole("slider", { name: "Frame" });
    const box = await frame.boundingBox();
    await frame.click({ position: { x: (box.width * target) / 48, y: 8 } });
    for (let index = 0; index < 4; index++) {
      const value = Number(await frame.getAttribute("aria-valuenow"));
      if (value === target) return;
      await button(value < target ? "Next frame" : "Previous frame").click();
    }
    assert.equal(Number(await frame.getAttribute("aria-valuenow")), target);
  };
  const analyze = async (image) => {
    const base64 = image.toString("base64");
    return page.evaluate(async (encoded) => {
      const blob = await (await fetch(`data:image/png;base64,${encoded}`)).blob();
      const bitmap = await createImageBitmap(blob);
      const surface = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = surface.getContext("2d");
      context.drawImage(bitmap, 0, 0);
      const { data, width, height } = context.getImageData(
        0,
        0,
        bitmap.width,
        bitmap.height,
      );
      const targets = {
        com: [0xff, 0x98, 0x42],
        support: [0x74, 0xf4, 0xd0],
        silhouette: [0x74, 0xd8, 0xff],
      };
      const result = {};
      for (const [name, target] of Object.entries(targets)) {
        const tolerance = name === "silhouette" ? 18 : 8;
        const hits = [];
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            const at = (y * width + x) * 4;
            if (
              Math.abs(data[at] - target[0]) <= tolerance &&
              Math.abs(data[at + 1] - target[1]) <= tolerance &&
              Math.abs(data[at + 2] - target[2]) <= tolerance &&
              data[at + 3] > 200
            )
              hits.push({ x, y });
          }
        }
        if (name === "silhouette") {
          const xs = hits.map(({ x }) => x);
          const ys = hits.map(({ y }) => y);
          result[name] = {
            count: hits.length,
            points: hits,
            bounds: hits.length && {
              minX: Math.min(...xs),
              maxX: Math.max(...xs),
              minY: Math.min(...ys),
              maxY: Math.max(...ys),
            },
          };
          continue;
        }
        const clusters = [];
        for (const hit of hits) {
          const cluster = clusters.find(
            (candidate) =>
              Math.hypot(candidate.x - hit.x, candidate.y - hit.y) <= 35,
          );
          if (cluster) {
            cluster.points.push(hit);
            cluster.x =
              cluster.points.reduce((sum, point) => sum + point.x, 0) /
              cluster.points.length;
            cluster.y =
              cluster.points.reduce((sum, point) => sum + point.y, 0) /
              cluster.points.length;
          } else {
            clusters.push({ ...hit, points: [hit] });
          }
        }
        result[name] = clusters
          .filter(({ points }) => points.length >= 3)
          .map(({ x, y, points }) => ({ x, y, count: points.length }));
      }
      bitmap.close();
      return result;
    }, base64);
  };

  await page.goto(server.resolvedUrls.local[0]);
  await canvas.waitFor();
  const fixture = await readFile(new URL("./fixtures/silhouette-balance.json", import.meta.url));
  await open(
    { name: "silhouette-balance.json", mimeType: "application/json", buffer: fixture },
    "silhouette-balance.json",
  );
  await button("Animate").click();
  if ((await button("Show skeleton").getAttribute("aria-pressed")) === "true")
    await button("Show skeleton").click();
  await setFrame(24);
  assert.equal(await button("Silhouette and balance").getAttribute("aria-pressed"), "false");
  assert.equal(await legend.count(), 0);
  const off = await shot("fixture-off");
  await button("Silhouette and balance").click();
  assert.equal(await button("Silhouette and balance").getAttribute("aria-pressed"), "true");
  await legend.waitFor();
  const text = await legend.innerText();
  assert.match(text, /Inside/);
  assert.match(text, /COM \(40, 40\)/);
  assert.match(text, /2 supports/);
  assert.match(text, /margin 20 u/);
  assert.equal(await legend.getAttribute("data-relation"), "inside");
  const on = await shot("fixture-balance");
  assert(!off.equals(on), "balance overlay did not change the rendered canvas");

  const found = await analyze(on);
  assert.equal(found.com.length, 1, `expected one COM marker, found ${JSON.stringify(found.com)}`);
  assert.equal(
    found.support.length,
    2,
    `expected two support markers, found ${JSON.stringify(found.support)}`,
  );
  const [left, right] = found.support.sort((a, b) => a.x - b.x);
  const scale = Math.hypot(right.x - left.x, right.y - left.y) / 120;
  assert(scale > 0.2 && Number.isFinite(scale), `invalid rendered scale ${scale}`);
  const midpoint = { x: (left.x + right.x) / 2, y: (left.y + right.y) / 2 };
  const expectedCom = { x: midpoint.x + 40 * scale, y: midpoint.y - 160 * scale };
  const comError = Math.hypot(found.com[0].x - expectedCom.x, found.com[0].y - expectedCom.y);
  assert(comError <= 3, `COM marker off reference by ${comError}px`);
  assert(
    found.silhouette.count > 100 && found.silhouette.bounds,
    "silhouette outline was not rendered",
  );
  const bounds = found.silhouette.bounds;
  const width = bounds.maxX - bounds.minX;
  const height = bounds.maxY - bounds.minY;
  assert(Math.abs(width - 160 * scale) <= 6, `silhouette width ${width} vs ${160 * scale}`);
  assert(Math.abs(height - 240 * scale) <= 6, `silhouette height ${height} vs ${240 * scale}`);
  const hullCenter = { x: (bounds.minX + bounds.maxX) / 2, y: (bounds.minY + bounds.maxY) / 2 };
  const expectedHull = { x: midpoint.x + 20 * scale, y: midpoint.y - 140 * scale };
  const hullError = Math.hypot(hullCenter.x - expectedHull.x, hullCenter.y - expectedHull.y);
  assert(hullError <= 4, `silhouette center off reference by ${hullError}px`);
  const notch = { x: midpoint.x - 20 * scale, y: midpoint.y - 220 * scale };
  const notchGap = Math.min(
    ...found.silhouette.points.map(({ x, y }) => Math.hypot(x - notch.x, y - notch.y)),
  );
  assert(notchGap > 8, `silhouette bridged the concave notch by ${notchGap.toFixed(2)}px`);

  await button("Silhouette and balance").click();
  assert.equal(await legend.count(), 0);
  const restored = await shot("fixture-restored");
  assert(restored.equals(off), "turning the balance overlay off did not restore the canvas");

  await button("Motion path").click();
  await speedLegend.waitFor();
  const speedOn = await shot("fixture-speed");
  await button("Silhouette and balance").click();
  await legend.waitFor();
  assert.equal(await speedLegend.count(), 1, "balance overlay hid the speed legend");
  const both = await shot("fixture-both");
  assert(!speedOn.equals(both), "balance overlay did not render alongside speed path");
  await button("Silhouette and balance").click();
  assert.equal(await legend.count(), 0);
  assert((await shot("fixture-speed-restored")).equals(speedOn), "speed path was changed");
  await button("Motion path").click();
  assert.equal(await speedLegend.count(), 0);

  await button("Preview").click();
  const previewOff = await shot("fixture-preview");
  await button("Animate").click();
  await button("Silhouette and balance").click();
  await legend.waitFor();
  await button("Preview").click();
  assert.equal(await button("Silhouette and balance").count(), 0);
  assert.equal(await legend.count(), 0);
  assert((await shot("fixture-preview-after")).equals(previewOff), "preview showed the balance overlay");
  await button("Animate").click();

  const orbit = await readFile(new URL("../demo/orbit.json", import.meta.url));
  await open({ name: "orbit.json", mimeType: "application/json", buffer: orbit }, "orbit.json");
  await button("Animate").click();
  await button("Silhouette and balance").click();
  await legend.waitFor();
  assert.equal(await legend.getAttribute("data-relation"), "unavailable");
  assert.match(await legend.innerText(), /document assigns no segment masses/);
  await shot("orbit-missing-data");
  console.log(
    `Synthetic fixture: COM within ${comError.toFixed(2)}px, silhouette within ${hullError.toFixed(2)}px, concave notch gap ${notchGap.toFixed(1)}px; missing masses, speed coexistence, restore and preview passed`,
  );
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
