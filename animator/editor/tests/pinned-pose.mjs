import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/pinned-pose.mjs <capture-dir> [outDir]");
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
  const page = await browser.newPage({
    viewport: { width: 1280, height: 720 },
  });
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const click = (name) => button(name).click();
  const canvas = page.locator(".stage canvas");
  const shot = async (name) => {
    await page.screenshot({ path: `${dir}/${name}.png` });
    return canvas.screenshot({ path: `${dir}/${name}-canvas.png` });
  };
  // Count pixels that differ between two canvas captures, inside the browser.
  const changed = (a, b) =>
    page.evaluate(
      async ([first, second]) => {
        const load = (src) =>
          new Promise((resolve, reject) => {
            const image = new Image();
            image.onload = () => resolve(image);
            image.onerror = reject;
            image.src = src;
          });
        const [x, y] = await Promise.all([load(first), load(second)]);
        const sheet = document.createElement("canvas");
        sheet.width = x.width;
        sheet.height = x.height;
        const paint = sheet.getContext("2d", { willReadFrequently: true });
        paint.drawImage(x, 0, 0);
        const left = paint.getImageData(0, 0, x.width, x.height).data;
        paint.clearRect(0, 0, sheet.width, sheet.height);
        paint.drawImage(y, 0, 0);
        const right = paint.getImageData(0, 0, x.width, x.height).data;
        let count = 0;
        for (let index = 0; index < left.length; index += 4)
          if (
            left[index] !== right[index] ||
            left[index + 1] !== right[index + 1] ||
            left[index + 2] !== right[index + 2] ||
            left[index + 3] !== right[index + 3]
          )
            count++;
        return { count, width: x.width, height: x.height };
      },
      [
        `data:image/png;base64,${a.toString("base64")}`,
        `data:image/png;base64,${b.toString("base64")}`,
      ],
    );
  const legend = page.getByRole("group", { name: "Pinned pose" });
  await page.goto(server.resolvedUrls.local[0]);
  await canvas.waitFor();
  await page.locator(".tree").getByText("Forearm.R", { exact: true }).click();
  assert.equal(await button("Pin reference pose").count(), 1);
  assert.equal(await button("Pin reference pose").getAttribute("aria-pressed"), "false");
  const off = await shot("pin-off");
  await click("Pin reference pose");
  assert.equal(await button("Pin reference pose").getAttribute("aria-pressed"), "true");
  assert.match(await legend.innerText(), /Pinned pose · .+ · F 0/);
  const pinned = await shot("pin-on");
  const visible = await changed(off, pinned);
  assert(visible.count > 200, `pinned pose not drawn: ${visible.count} px`);
  // Hiding restores the untouched frame exactly.
  await click("Show pinned pose");
  assert.equal(await button("Show pinned pose").getAttribute("aria-pressed"), "false");
  assert.equal((await changed(off, await shot("pin-hidden"))).count, 0);
  await click("Show pinned pose");
  assert.equal((await changed(pinned, await shot("pin-shown"))).count, 0);
  const label = await legend.innerText();
  // Stepping the current pose never resamples the pinned one: the pinned frame
  // stays on F 0 while the transport moves, and the same ghost returns.
  // The Orbit fixture holds a stepped pose for twelve frames.
  for (let step = 0; step < 12; step++) await click("Next frame");
  assert.equal(await legend.innerText(), label);
  const stepped = await shot("pin-stepped");
  assert((await changed(stepped, pinned)).count > 0);
  for (let step = 0; step < 12; step++) await click("Previous frame");
  assert.equal((await changed(await shot("pin-back"), pinned)).count, 0);
  // Playback leaves the pin where it was pinned and keeps it drawn.
  await click("Play");
  await page.waitForFunction(
    () =>
      Number(
        document.querySelector("[role=slider]").getAttribute("aria-valuenow"),
      ) >= 13,
  );
  await click("Pause");
  assert.equal(await legend.innerText(), label);
  const played = await shot("pin-played");
  assert((await changed(played, pinned)).count > 0);
  await click("Show pinned pose");
  const playedHidden = await shot("pin-played-hidden");
  const contribution = (await changed(played, playedHidden)).count;
  assert(
    contribution > 200,
    `pinned pose not drawn during playback: ${contribution} px`,
  );
  await click("Show pinned pose");
  assert.equal((await changed(played, await shot("pin-played-shown"))).count, 0);
  // Exports never receive the pin: the preview render matches the clean frame.
  await click("Preview");
  assert.equal(await button("Pin reference pose").count(), 0);
  const previewPinned = await shot("pin-preview");
  assert(
    (await changed(previewPinned, played)).count > 200,
    "preview did not render the clip",
  );
  await click("Animate");
  await click("Clear pinned pose");
  assert.equal(await button("Show pinned pose").count(), 0);
  assert.equal(await legend.count(), 0);
  await click("Preview");
  const previewClean = await shot("pin-preview-clean");
  assert.equal((await changed(previewPinned, previewClean)).count, 0);
  await click("Animate");
  assert.deepEqual(errors, []);
  console.log(
    `pinned pose: ${visible.count} px drawn, ${visible.width}x${visible.height}, stationary through stepping and playback, clean preview and export path`,
  );
} finally {
  await browser?.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
