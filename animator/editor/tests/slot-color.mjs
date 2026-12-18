// Per-slot RGBA tint through the real editor in loopback Chromium.
//
//   node tests/slot-color.mjs <capture-dir> [dist-dir]
//
// Every check reads decoded pixels or saved JSON, never an image by eye. The
// document uses two overlapping rectangle slots filled with the editor's
// non-white fallback color, so a tint and an alpha fade are visible in the
// stage, in the preview mix and in a frame decoded from the PNG sequence
// export. The last part authors a tint key through the Slot keys panel and
// reopens the saved document to prove the value round-trips.

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { unzipSync } from "fflate";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/slot-color.mjs <capture-dir> [dist-dir]");
await mkdir(dir, { recursive: true });

const rest = (x, y) => ({
  translation: { x, y },
  rotation_rad: 0,
  scale: { x: 1, y: 1 },
});
const node = (id, parent, x, y) => ({
  id,
  name: id,
  parent,
  rest: rest(x, y),
  local: rest(x, y),
  length: null,
});
const rect = (id, size) => ({
  id,
  name: id,
  pivot: { offset: { x: 0, y: 0 }, rotation_rad: 0 },
  kind: { kind: "rect", size: { x: size, y: size } },
});
const document = () => ({
  schema_version: 7,
  name: "slot_color",
  units: { pixels_per_unit: 1 },
  skeleton: { nodes: [node("root", null, 0, 0), node("over_bone", "root", 0.5, 0.5)] },
  slots: [
    { id: "under", name: "Under", bone: "root", layer: "base", default_attachment: "under_rect", draw_order: 0, tint: { r: 0.2, g: 1, b: 0.2, a: 1 } },
    { id: "over", name: "Over", bone: "over_bone", layer: "base", default_attachment: "over_rect", draw_order: 1 },
  ],
  skins: [
    {
      id: "default",
      name: "Default",
      slots: [
        { slot: "under", attachments: [rect("under_rect", 6)] },
        { slot: "over", attachments: [rect("over_rect", 2)] },
      ],
    },
  ],
  default_skin: "default",
  layers: [{ id: "base", name: "Base", visible: true, locked: false, mask: null }],
  clips: [
    {
      id: "fade",
      name: "Fade",
      duration_s: 0.5,
      looping: false,
      mask: null,
      transform_tracks: [],
      attachment_tracks: [],
      draw_order_tracks: [],
      color_tracks: [
        // The PNG sequence reel samples [0, duration_s), so the restore key sits
        // one exported frame inside the clip: at the compact preset's 24 fps the
        // twelfth and last frame is 11/24 s, and a key at 0.5 s would leave the
        // archive mid-fade instead of restored.
        {
          slot: "over",
          keys: [
            { time_s: 0, color: { r: 1, g: 0, b: 0, a: 1 }, interpolation: { mode: "linear" } },
            { time_s: 0.25, color: { r: 1, g: 0, b: 0, a: 0 }, interpolation: { mode: "linear" } },
            { time_s: 0.4, color: { r: 1, g: 0, b: 0, a: 1 }, interpolation: { mode: "linear" } },
          ],
        },
      ],
      events: [],
    },
  ],
});

const server = await preview({
  build: { outDir: process.argv[3] ?? "dist" },
  preview: { host: "127.0.0.1", port: 0, open: false },
});

// The stage presents with the Rust backend named by ANIMATOR_RENDERER, `webgpu`
// by default. `webgl2` hides `navigator.gpu` so the fallback package runs the
// same checks; either way the presented backend must be the requested one.
const backend = process.env.ANIMATOR_RENDERER ?? "webgpu";
assert(["webgpu", "webgl2"].includes(backend), `unknown ANIMATOR_RENDERER ${backend}`);
const launchArgs =
  backend === "webgl2"
    ? ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"]
    : ["--enable-unsafe-webgpu"];

let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: launchArgs,
  });
  console.log(browser.version(), backend);
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  if (backend === "webgl2") {
    await context.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, "gpu", {
        get: () => undefined,
        configurable: true,
      });
    });
  }
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const click = (name) => button(name).click();
  const field = (name) => page.getByLabel(name, { exact: true });
  const canvas = page.locator(".stage canvas");

  /// Centre pixel of a PNG (base64 or raw bytes) decoded inside Chromium.
  const center = (data) =>
    page.evaluate(async (source) => {
      const image = new Image();
      image.src = `data:image/png;base64,${source}`;
      await image.decode();
      const sheet = document.createElement("canvas");
      sheet.width = image.width;
      sheet.height = image.height;
      const paint = sheet.getContext("2d", { willReadFrequently: true });
      paint.drawImage(image, 0, 0);
      const pixel = paint.getImageData(Math.floor(image.width / 2), Math.floor(image.height / 2), 1, 1).data;
      return [pixel[0], pixel[1], pixel[2], pixel[3]];
    }, data);

  /// Count and total magnitude of changed pixels between two PNG captures.
  const changed = (a, b) =>
    page.evaluate(async ([first, second]) => {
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
      sheet.height = y.height;
      const paint = sheet.getContext("2d", { willReadFrequently: true });
      paint.drawImage(x, 0, 0);
      const left = paint.getImageData(0, 0, x.width, x.height).data;
      paint.clearRect(0, 0, x.width, x.height);
      paint.drawImage(y, 0, 0);
      const right = paint.getImageData(0, 0, x.width, x.height).data;
      let count = 0;
      let total = 0;
      for (let i = 0; i < left.length; i += 4) {
        const delta =
          Math.abs(left[i] - right[i]) +
          Math.abs(left[i + 1] - right[i + 1]) +
          Math.abs(left[i + 2] - right[i + 2]) +
          Math.abs(left[i + 3] - right[i + 3]);
        if (delta > 0) count += 1;
        total += delta;
      }
      return { count, total };
    }, [`data:image/png;base64,${a}`, `data:image/png;base64,${b}`]);

  const stageOf = async () => (await canvas.screenshot()).toString("base64");
  const open = async (doc) => {
    await field("Project file").setInputFiles({
      name: "slot-color.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(doc)),
    });
    await page.waitForFunction(
      (wanted) =>
        document.querySelector(".documentName")?.textContent === wanted,
      doc.name,
    );
    await canvas.waitFor({ state: "attached" });
  };
  const setPlayhead = async (seconds, duration = 0.5) => {
    const slider = page.getByRole("slider", { name: "Frame" });
    const end = Number(await slider.getAttribute("aria-valuemax"));
    const frame = Math.round((seconds / duration) * end);
    const box = await slider.boundingBox();
    await slider.click({ position: { x: (box.width * frame) / end, y: 8 } });
    for (let step = 0; step < 8; step += 1) {
      const value = Number(await slider.getAttribute("aria-valuenow"));
      if (Math.abs(value - frame) <= 1) return;
      await page.getByRole("button", { name: value < frame ? "Next frame" : "Previous frame", exact: true }).click();
    }
  };
  const save = async (label) => {
    const pending = page.waitForEvent("download");
    await click("Save JSON");
    const path = `${dir}/${label}.json`;
    await (await pending).saveAs(path);
    return JSON.parse(await readFile(path, "utf8"));
  };
  const exportFrame = async (tag) => {
    await click("Export Video");
    const dialog = page.getByRole("dialog", { name: "Export Video" });
    await dialog.locator("label").filter({ hasText: /Clip/ }).locator("select").selectOption("fade");
    await dialog.getByLabel("PNG sequence", { exact: true }).check();
    await click("Export PNG sequence");
    const link = dialog.getByRole("link", { name: "Download PNG sequence" });
    await link.or(dialog.getByRole("alert")).first().waitFor({ timeout: 180000 });
    assert(await link.isVisible(), await dialog.innerText());
    const pending = page.waitForEvent("download");
    await link.click();
    const path = `${dir}/${tag}.zip`;
    await (await pending).saveAs(path);
    const zip = unzipSync(await readFile(path));
    const names = Object.keys(zip).filter((name) => name.endsWith(".png")).sort();
    assert.equal(names.length, 12, `expected twelve frames for 0.5 s at 24 fps, got ${names.length}`);
    const decoded = [];
    for (const name of names) {
      decoded.push(await center(Buffer.from(zip[name]).toString("base64")));
    }
    await dialog.getByRole("button", { name: "Close video export" }).click();
    return decoded;
  };

  await page.goto(server.resolvedUrls.local[0]);
  await canvas.waitFor();
  await page.waitForFunction(
    (wanted) =>
      document.querySelector(".webgpuStage")?.dataset.rendererBackend === wanted,
    backend,
    { timeout: 60000 },
  );
  for (const label of ["Show grid", "Show skeleton"]) {
    if (await button(label).getAttribute("aria-pressed") === "true") await click(label);
  }
  await open(document());
  await click("Animate");
  await field("Clip").selectOption("fade");

  // Stage: the overlay slot fades to zero and is restored, over the under slot.
  await setPlayhead(0);
  const full = await stageOf();
  await setPlayhead(0.25);
  const faded = await stageOf();
  await page.screenshot({ path: `${dir}/stage-faded.png` });
  const fadeDiff = await changed(full, faded);
  assert(fadeDiff.count > 200, `tint did not change the stage: ${JSON.stringify(fadeDiff)}`);
  await setPlayhead(0.5);
  const restored = await changed(full, await stageOf());
  assert(restored.count <= 40, `tint did not restore: ${JSON.stringify(restored)}`);

  // Preview mode renders the same evaluated tint without the editing overlays.
  await click("Preview");
  await setPlayhead(0);
  const previewFull = await stageOf();
  await setPlayhead(0.25);
  const previewFaded = await stageOf();
  const previewDiff = await changed(previewFull, previewFaded);
  assert(previewDiff.count > 200, `preview did not apply the tint: ${JSON.stringify(previewDiff)}`);
  await click("Animate");

  // PNG sequence export decodes to the same fade and restore trend.
  const frames = await exportFrame("fade");
  const first = frames[0];
  const midpoint = frames[Math.floor(frames.length / 2)];
  const last = frames.at(-1);
  const exportFade =
    Math.abs(midpoint[0] - first[0]) +
    Math.abs(midpoint[1] - first[1]) +
    Math.abs(midpoint[2] - first[2]) +
    Math.abs(midpoint[3] - first[3]);
  const exportRestore =
    Math.abs(last[0] - first[0]) +
    Math.abs(last[1] - first[1]) +
    Math.abs(last[2] - first[2]) +
    Math.abs(last[3] - first[3]);
  assert(exportFade > 8, `exported frame does not carry the fade: ${first} vs ${midpoint}`);
  assert(exportRestore <= 80, `exported tint does not restore: ${first} vs ${last}`);
  console.log("stage diff", fadeDiff, "export fade", exportFade, "restore", exportRestore);

  // Authoring: a static tint and a keyed tint written through the editor.
  await click("Setup");
  await page.locator(".tree").getByText("over_bone", { exact: true }).click();
  await button(/Slots ·/).click();
  await page.locator('input[name="tintColor"]').fill("#00ff00");
  await page.locator('input[name="tintAlpha"]').fill("0.5");
  await click("Apply slot");
  await click("Animate");
  await setPlayhead(0.1);
  const tintGroup = page.getByRole("group", { name: "Slot tint" });
  await tintGroup.getByLabel("Color").fill("#0000ff");
  await tintGroup.getByLabel("Opacity").fill("0.75");
  await tintGroup.getByRole("button", { name: "Key tint" }).click();
  const saved = await save("authored");
  assert.equal(saved.schema_version, 7);
  assert.deepEqual(saved.slots.find((slot) => slot.id === "over").tint, {
    r: 0, g: 1, b: 0, a: 0.5,
  });
  const keyed = saved.clips[0].color_tracks.find((track) => track.slot === "over");
  assert(
    keyed.keys.some(
      (key) => key.color.b === 1 && key.color.a === 0.75 && key.time_s > 0,
    ),
    `tint key saved: ${JSON.stringify(keyed.keys)}`,
  );

  // Reopen the saved document and confirm the authored values survive.
  await page.locator(".documentName").evaluate(() => {});
  await open(saved);
  const reopened = await save("reopened");
  assert.deepEqual(reopened.slots, saved.slots);
  assert.deepEqual(reopened.clips[0].color_tracks, saved.clips[0].color_tracks);
  await page.screenshot({ path: `${dir}/authored.png` });

  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
