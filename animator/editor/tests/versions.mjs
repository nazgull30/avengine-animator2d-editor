// Editor version comparison: shared time and scale, A/B switching, restoration.
//
//   node tests/versions.mjs <capture-dir>
//
// Starts the built editor on loopback with Vite preview and drives it with the
// Chromium named by CHROMIUM_PATH. The comparison sheet is measured inside the
// page through text metrics (row hashes, ink extents, footers and order), so no
// image is inspected by eye.

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/versions.mjs <capture-dir>");
await mkdir(dir, { recursive: true });
const example = fileURLToPath(new URL("../demo/orbit.json", import.meta.url));

const server = await preview({ preview: { host: "127.0.0.1", port: 0, open: false } });
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.setDefaultTimeout(9000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const combo = (name) => page.getByRole("combobox", { name, exact: true });
  const stage = page.locator(".stage canvas");
  const settle = () =>
    page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );

  // One cell per version row, stacked. The version chip corner and the shared
  // time footer are excluded from the row hash so two rows can be compared on
  // their artwork alone; the footer is measured separately as the time label.
  const measure = () =>
    page.evaluate(() => {
      const img = document.querySelector("img.vsSheet");
      const src = img?.getAttribute("src") ?? "";
      if (!img || !src) return null;
      const image = new Image();
      image.src = src;
      return image.decode().then(() => {
        const canvas = document.createElement("canvas");
        canvas.width = image.width;
        canvas.height = image.height;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        ctx.drawImage(image, 0, 0);
        const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const background = [data[0], data[1], data[2]];
        const ink = (i) =>
          Math.abs(data[i] - background[0]) +
          Math.abs(data[i + 1] - background[1]) +
          Math.abs(data[i + 2] - background[2]);
        const FNV = 2166136261;
        const mix = (hash, i) =>
          Math.imul(
            hash ^ (data[i] | (data[i + 1] << 8) | (data[i + 2] << 16)),
            16777619,
          ) >>> 0;
        const rows = [];
        const rowHeight = Math.floor(canvas.height / 2);
        const bottom = rowHeight - 20;
        const chip = (x, y) => x < 130 && y < 26;
        for (let row = 0; row < 2; row++) {
          const origin = row * rowHeight;
          let hash = FNV;
          let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
          for (let y = origin; y < origin + bottom; y++) {
            for (let x = 0; x < canvas.width; x++) {
              const i = (y * canvas.width + x) * 4;
              if (chip(x, y - origin)) continue;
              if (ink(i) > 12) {
                if (x < x0) x0 = x;
                if (x > x1) x1 = x;
                if (y - origin < y0) y0 = y - origin;
                if (y - origin > y1) y1 = y - origin;
              }
              hash = mix(hash, i);
            }
          }
          let footer = FNV;
          for (let y = origin + rowHeight - 20; y < origin + rowHeight; y++)
            for (let x = 0; x < canvas.width; x++)
              footer = mix(footer, (y * canvas.width + x) * 4);
          rows.push({
            hash,
            footer,
            x0,
            x1,
            y0,
            y1,
            width: x1 - x0 + 1,
            height: y1 - y0 + 1,
          });
        }
        return { src, width: canvas.width, height: canvas.height, rows };
      });
    });

  async function sheet(previous, name) {
    await page.waitForFunction(
      (old) => {
        const img = document.querySelector("img.vsSheet");
        const src = img?.getAttribute("src") ?? "";
        return (
          img !== null &&
          img.getAttribute("aria-busy") === "false" &&
          src !== "" &&
          (old === null || src !== old)
        );
      },
      previous,
    );
    const metrics = await measure();
    assert(metrics, "comparison sheet missing");
    await page.screenshot({ path: `${dir}/1280x720-${name}.png` });
    return metrics;
  }

  async function open() {
    const picker = page.waitForEvent("filechooser");
    await button("Open").click();
    await (await picker).setFiles(example);
    await stage.waitFor();
    await combo("Clip").locator('option[value="wave"]').waitFor({ state: "attached" });
    await combo("Clip").selectOption("wave");
  }

  const slider = () => page.getByRole("slider", { name: "Versions time", exact: true });

  await page.goto(server.resolvedUrls.local[0]);
  await stage.waitFor();
  await open();
  const startedAnimate = await stage.screenshot();
  await button("Preview").click();
  await settle();
  const uneditedPreview = await stage.screenshot();

  // Both rows sample one untouched document, so their artwork must match
  // exactly: one shared time, one shared scale, one time label.
  await button("Versions").click();
  const baseline = await sheet(null, "versions-opened");
  assert.equal(baseline.width, 320, "one cell wide");
  assert.equal(baseline.height, 640, "two stacked version rows");
  assert.equal(baseline.rows[0].hash, baseline.rows[1].hash, "matching versions share one render");
  assert.equal(baseline.rows[0].footer, baseline.rows[1].footer, "one time label");
  assert.ok(baseline.rows[0].width > 8 && baseline.rows[0].height > 8, "rows show artwork");

  // The shared scrub time resamples both rows together and back.
  await slider().fill("1");
  const scrubbed = await sheet(baseline.src, "versions-scrubbed");
  assert.notEqual(scrubbed.rows[0].hash, baseline.rows[0].hash, "scrub resamples the rows");
  assert.equal(scrubbed.rows[0].hash, scrubbed.rows[1].hash, "both rows share the time");
  assert.equal(scrubbed.rows[0].footer, scrubbed.rows[1].footer);
  assert.match(await page.locator(".rhTransport output").textContent(), /^1\.000 s/);
  await slider().fill("0");
  const restored = await sheet(scrubbed.src, "versions-time-restored");
  assert.equal(restored.rows[0].hash, baseline.rows[0].hash, "scrubbing back restores the frame");
  await button("Close versions").click();
  await page.locator("dialog.vsStudio").waitFor({ state: "detached" });

  // Closing leaves the editor where it was: same document, revision and
  // playhead, so the stage is byte-identical.
  await settle();
  assert.ok((await stage.screenshot()).equals(uneditedPreview), "closing changes nothing");

  // A real edit: the baseline captured on project open keeps the old document,
  // the live side carries the new one.
  await button("Animate").click();
  const scaleY = page.getByRole("spinbutton", { name: "Scale Y", exact: true });
  const opened = await scaleY.inputValue();
  await scaleY.fill("2");
  await scaleY.blur();
  await settle();
  const editedAnimate = await stage.screenshot();
  assert.ok(!editedAnimate.equals(startedAnimate), "edit changes the stage");
  await button("Preview").click();
  await settle();
  const editedPreview = await stage.screenshot();

  // Unequal bounds with one common union fit: the taller live pose is drawn
  // larger than the unchanged baseline in the same sheet, which neither row
  // would be with a per-row fit, and the wider union shrinks both rows against
  // the self comparison above.
  await button("Versions").click();
  const changed = await sheet(null, "versions-edited");
  assert.notEqual(changed.rows[0].hash, changed.rows[1].hash, "versions differ");
  assert.notEqual(changed.rows[0].height, changed.rows[1].height, "differing bounds render at one scale");
  assert.ok(
    changed.rows[0].height > changed.rows[1].height + 40,
    "the taller live pose renders taller than the baseline",
  );
  assert.ok(
    changed.rows[1].height < baseline.rows[0].height - 20,
    "union bounds shrink the baseline row",
  );
  assert.equal(changed.rows[0].footer, changed.rows[1].footer);

  // Switching A/B swaps the rows and nothing else: the same versions at the
  // same time and the same union scale.
  await button("Swap versions").click();
  const swapped = await sheet(changed.src, "versions-swapped");
  assert.equal(swapped.rows[0].hash, changed.rows[1].hash, "row A becomes the baseline");
  assert.equal(swapped.rows[1].hash, changed.rows[0].hash, "row B becomes the live document");
  assert.equal(swapped.rows[0].height, changed.rows[1].height, "scale survives the switch");
  assert.deepEqual(await page.locator(".vsOrder b").allTextContents(), ["A", "B"]);

  // Replacing the baseline on demand collapses the comparison again.
  await button("Replace baseline").click();
  const recaptured = await sheet(swapped.src, "versions-recaptured");
  assert.equal(recaptured.rows[0].hash, recaptured.rows[1].hash, "explicit baseline matches live");
  assert.ok(
    recaptured.rows[1].height > changed.rows[1].height + 40,
    "a matching comparison returns the larger scale",
  );

  await button("Close versions").click();
  await page.locator("dialog.vsStudio").waitFor({ state: "detached" });
  await settle();
  assert.ok((await stage.screenshot()).equals(editedPreview), "closing keeps the edited document");

  // History is intact: one undo returns the pre-comparison document.
  await button("Animate").click();
  await button("Undo").click();
  assert.equal(
    await page.getByRole("spinbutton", { name: "Scale Y", exact: true }).inputValue(),
    opened,
  );
  await button("Preview").click();
  await settle();
  assert.ok((await stage.screenshot()).equals(uneditedPreview), "undo restores the original");

  assert.deepEqual(errors, []);
  console.log(
    "PASS shared time and scale, differing bounds, A/B switching, baseline recapture, restoration and undo",
  );
} finally {
  await browser?.close();
  await server.close();
}
