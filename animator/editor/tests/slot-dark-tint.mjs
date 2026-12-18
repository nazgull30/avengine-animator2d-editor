// Two-color slot tint through the real editor in loopback Chromium.
//
//   node tests/slot-dark-tint.mjs <capture-dir> [dist-dir]
//
// Every check reads decoded pixels or saved JSON, never an image by eye. The
// document carries a static light and dark end on one slot and a keyed dark
// end on another, so the palette swap and the silhouette flash show up in the
// stage, in Preview, and in a frame decoded from the PNG sequence export. The
// rest authors an independent light key and a dark key with stepped
// interpolation, locks the dark key, proves a locked edit is refused and Undo
// restores the previous document, then removes only the dark setup color and
// finally uses the explicit all-clip reset.

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { unzipSync } from "fflate";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/slot-dark-tint.mjs <capture-dir> [dist-dir]");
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
const sheet = (id, size) => ({
  id,
  name: id,
  pivot: { offset: { x: 0, y: 0 }, rotation_rad: 0 },
  // A textured attachment, because the two-color gain reads the sampled texel
  // luminance; a flat placeholder shape has no dark pixels to map.
  kind: { kind: "image", asset: "grad", region: null, size: { x: size, y: size } },
});
const tintKey = (time_s, color) => ({
  time_s,
  color,
  interpolation: { mode: "linear" },
});

const document = () => ({
  schema_version: 7,
  name: "slot_dark_tint",
  units: { pixels_per_unit: 1 },
  skeleton: { nodes: [node("root", null, 0, 0), node("over_bone", "root", 0.5, 0.5)] },
  slots: [
    {
      id: "under",
      name: "Under",
      bone: "root",
      layer: "base",
      default_attachment: "under_rect",
      draw_order: 0,
      tint: { r: 0.4, g: 1, b: 0.4, a: 1 },
      dark_tint: { r: 1, g: 0.2, b: 0.2, a: 1 },
    },
    {
      id: "over",
      name: "Over",
      bone: "over_bone",
      layer: "base",
      default_attachment: "over_rect",
      draw_order: 1,
      tint: { r: 0.6, g: 0.6, b: 1, a: 1 },
      dark_tint: { r: 0.2, g: 0.2, b: 1, a: 1 },
    },
  ],
  skins: [
    {
      id: "default",
      name: "Default",
      slots: [
        { slot: "under", attachments: [sheet("under_rect", 6)] },
        { slot: "over", attachments: [sheet("over_rect", 3)] },
      ],
    },
  ],
  default_skin: "default",
  layers: [{ id: "base", name: "Base", visible: true, locked: false, mask: null }],
  clips: [
    {
      id: "flash",
      name: "Flash",
      duration_s: 0.5,
      looping: false,
      mask: null,
      transform_tracks: [],
      attachment_tracks: [],
      draw_order_tracks: [],
      color_tracks: [
        {
          slot: "over",
          layer: "Dark",
          keys: [
            tintKey(0, { r: 0.2, g: 0.2, b: 1, a: 1 }),
            tintKey(0.25, { r: 0.2, g: 0.2, b: 1, a: 0.08 }),
            tintKey(0.5, { r: 0.2, g: 0.2, b: 1, a: 1 }),
          ],
        },
        {
          slot: "over",
          keys: [
            tintKey(0, { r: 0.6, g: 0.6, b: 1, a: 1 }),
            tintKey(0.25, { r: 0.6, g: 0.6, b: 1, a: 0.08 }),
            tintKey(0.5, { r: 0.6, g: 0.6, b: 1, a: 1 }),
          ],
        },
      ],
      events: [],
    },
    // Dark-only channel: the light end stays the slot's static tint while the
    // dark end moves, so a stage or export difference can only come from the
    // keyed dark end reaching the pixels.
    {
      id: "glow",
      name: "Glow",
      duration_s: 0.5,
      looping: false,
      mask: null,
      transform_tracks: [],
      attachment_tracks: [],
      draw_order_tracks: [],
      color_tracks: [
        {
          slot: "over",
          layer: "Dark",
          keys: [
            tintKey(0, { r: 0.2, g: 0.2, b: 1, a: 1 }),
            tintKey(0.25, { r: 1, g: 0.7, b: 0.1, a: 0.2 }),
            tintKey(0.5, { r: 0.2, g: 0.2, b: 1, a: 1 }),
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
// same checks; either way the stage must present the requested backend rather
// than silently choosing another one.
const backend = process.env.ANIMATOR_RENDERER ?? "webgpu";
assert(["webgpu", "webgl2"].includes(backend), `unknown ANIMATOR_RENDERER ${backend}`);

let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    // A real adapter is required: the Rust stage and the PNG sequence export
    // present through it. The flag exposes the host adapter to Playwright's
    // Chromium.
    args: ["--enable-unsafe-webgpu"],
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
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const click = (name) => button(name).click();
  const field = (name) => page.getByLabel(name, { exact: true });
  const canvas = page.locator(".stage canvas");

  /// Centre pixel of a PNG (base64) decoded inside Chromium.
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
      const pixel = paint.getImageData(
        Math.floor(image.width / 2),
        Math.floor(image.height / 2),
        1,
        1,
      ).data;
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
      name: "slot-dark-tint.json",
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
      await page
        .getByRole("button", {
          name: value < frame ? "Next frame" : "Previous frame",
          exact: true,
        })
        .click();
    }
  };
  const save = async (label) => {
    const pending = page.waitForEvent("download");
    await click("Save JSON");
    const path = `${dir}/${label}.json`;
    await (await pending).saveAs(path);
    return JSON.parse(await readFile(path, "utf8"));
  };
  const exportFrame = async (tag, clip = "flash") => {
    await click("Export Video");
    const dialog = page.getByRole("dialog", { name: "Export Video" });
    await dialog
      .locator("label")
      .filter({ hasText: /Clip/ })
      .locator("select")
      .selectOption(clip);
    await dialog.getByLabel("PNG sequence", { exact: true }).check();
    await click("Export PNG sequence");
    const link = dialog.getByRole("link", { name: "Download PNG sequence" });
    await link
      .or(dialog.getByRole("alert"))
      .first()
      .waitFor({ timeout: 180000 });
    assert(await link.isVisible(), await dialog.innerText());
    const pending = page.waitForEvent("download");
    await link.click();
    const path = `${dir}/${tag}.zip`;
    await (await pending).saveAs(path);
    const zip = unzipSync(await readFile(path));
    const names = Object.keys(zip)
      .filter((name) => name.endsWith(".png"))
      .sort();
    assert(names.length >= 3, `expected a PNG sequence, got ${names.length} frames`);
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
    if ((await button(label).getAttribute("aria-pressed")) === "true")
      await click(label);
  }
  await open(document());

  // Bind a black-to-white gradient so both tint ends have source luminance to
  // map, then return to Animate for the clip.
  await click("Setup");
  await button(/Slots ·/).click();
  await field("Asset ID").selectOption("grad");
  const gradient = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 16;
    canvas.height = 16;
    const paint = canvas.getContext("2d");
    const shade = paint.createLinearGradient(0, 0, canvas.width, 0);
    shade.addColorStop(0, "#000000");
    shade.addColorStop(1, "#ffffff");
    paint.fillStyle = shade;
    paint.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png").split(",")[1];
  });
  await page.locator(".image-bindings input").setInputFiles({
    name: "gradient.png",
    mimeType: "image/png",
    buffer: Buffer.from(gradient, "base64"),
  });
  await page.getByText(/1 \/ 1 bound/).waitFor();
  await click("Animate");
  await field("Clip").selectOption("flash");

  // Stage: the opacity keys flash the overlay slot and restore it. The static
  // dark end stays in the palette map throughout, so this is the silhouette
  // trend the two-color tint must preserve.
  await setPlayhead(0);
  const full = await stageOf();
  await setPlayhead(0.25);
  const flash = await changed(full, await stageOf());
  assert(
    flash.count > 200,
    `keyed tint did not flash the stage: ${JSON.stringify(flash)}`,
  );
  await setPlayhead(0.5);
  const restored = await changed(full, await stageOf());
  assert(
    restored.count <= 40,
    `keyed tint did not restore: ${JSON.stringify(restored)}`,
  );

  // The static palette swap renders without the editing overlays too.
  await click("Preview");
  await setPlayhead(0);
  const previewFull = await stageOf();
  await click("Animate");
  await setPlayhead(0.25);
  await click("Preview");
  const previewFlash = await changed(previewFull, await stageOf());
  assert(
    previewFlash.count > 200,
    `preview did not apply the keyed tint: ${JSON.stringify(previewFlash)}`,
  );
  await click("Animate");

  // The PNG sequence export decodes to the same flash and restore trend.
  const frames = await exportFrame("flash");
  const first = frames[0];
  const midpoint = frames[Math.floor(frames.length / 2)];
  const last = frames.at(-1);
  const exportFlash = first.reduce(
    (sum, channel, index) => sum + Math.abs(midpoint[index] - channel),
    0,
  );
  const exportRestore = first.reduce(
    (sum, channel, index) => sum + Math.abs(last[index] - channel),
    0,
  );
  assert(exportFlash > 8, `exported frame misses the keyed tint: ${first} vs ${midpoint}`);
  assert(exportRestore <= 80, `exported tint does not restore: ${first} vs ${last}`);
  console.log(
    "stage flash",
    flash.count,
    "export flash",
    exportFlash,
    "restore",
    exportRestore,
  );

  // Dark channel: artwork bound after the stage opened must reach the pixels.
  // A slot drawn on the host's white placeholder samples unit luminance, which
  // resolves the two-color tint to its light end, so a keyed dark end would
  // move only the document. The glow clip keys the dark end alone.
  const stage = page.locator(".stage");
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if ((await stage.getAttribute("data-missing-textures")) === "0") break;
    await page.waitForTimeout(250);
  }
  assert.equal(
    await stage.getAttribute("data-missing-textures"),
    "0",
    "the bound gradient reaches the stage",
  );
  await field("Clip").selectOption("glow");
  await setPlayhead(0);
  const glowFull = await stageOf();
  await setPlayhead(0.25);
  const glowShift = await changed(glowFull, await stageOf());
  assert(
    glowShift.count > 200,
    `keyed dark end did not reach the stage: ${JSON.stringify(glowShift)}`,
  );
  await setPlayhead(0.5);
  const glowRestore = await changed(glowFull, await stageOf());
  assert(
    glowRestore.count <= 40,
    `keyed dark end did not restore: ${JSON.stringify(glowRestore)}`,
  );

  // The clip keys only the dark end; its light end stays the static tint, so
  // the JSON cannot explain the pixels above.
  const glowDocument = await save("glow");
  const glowTracks = glowDocument.clips
    .filter((clip) => clip.id === "glow")
    .flatMap((clip) => clip.color_tracks ?? []);
  assert.equal(glowTracks.length, 1, "one track for the dark-only clip");
  assert.equal(glowTracks[0].layer, "Dark");
  assert.equal(
    glowDocument.clips.find((clip) => clip.id === "glow").color_tracks
      .some((track) => track.layer === "Light"),
    false,
    "the glow clip keeps its light end constant",
  );

  // The PNG sequence export decodes the same dark-only trend.
  const glowFrames = await exportFrame("glow", "glow");
  const glowFirst = glowFrames[0];
  const glowMid = glowFrames[Math.floor(glowFrames.length / 2)];
  const glowLast = glowFrames.at(-1);
  const glowExport = glowFirst.reduce(
    (sum, channel, index) => sum + Math.abs(glowMid[index] - channel),
    0,
  );
  const glowExportRestore = glowFirst.reduce(
    (sum, channel, index) => sum + Math.abs(glowLast[index] - channel),
    0,
  );
  assert(glowExport > 8, `exported frame misses the dark channel: ${glowFirst} vs ${glowMid}`);
  assert(glowExportRestore <= 80, `exported dark end does not restore: ${glowFirst} vs ${glowLast}`);
  console.log(
    "dark channel",
    "stage dark",
    glowShift.count,
    "export dark",
    glowExport,
    "restore",
    glowExportRestore,
  );

  // The palette and authoring checks below belong to the flash clip.
  await field("Clip").selectOption("flash");
  await setPlayhead(0);

  // Palette swap: removing only the dark setup color of the selected slot
  // changes the darkest pixels and leaves the light end and keys in place.
  await page.locator(".tree").getByText("over_bone", { exact: true }).click();
  await setPlayhead(0);
  const tint = page.getByRole("group", { name: "Slot tint" });
  const ends = page.getByRole("group", { name: "Tint end" });
  const withPalette = await stageOf();
  await ends.getByRole("button", { name: /Dark/ }).click();
  await tint.getByRole("button", { name: "Remove dark tint" }).click();
  await page.waitForTimeout(600);
  const withoutPalette = await changed(withPalette, await stageOf());
  assert(
    withoutPalette.count > 200,
    `dark end did not change the palette: ${JSON.stringify(withoutPalette)}`,
  );
  const noDark = await save("no-dark");
  assert.equal(
    Object.hasOwn(
      noDark.slots.find((slot) => slot.id === "over"),
      "dark_tint",
    ),
    false,
  );
  assert.equal(
    noDark.clips[0].color_tracks.filter((track) => track.layer === "Dark").length,
    1,
    "removing the dark setup color kept the dark key track",
  );
  await click("Undo");
  const restoredDark = await save("undo-dark");
  assert.deepEqual(
    restoredDark.slots.find((slot) => slot.id === "over").dark_tint,
    { r: 0.2, g: 0.2, b: 1, a: 1 },
    "undo did not restore the dark setup color",
  );
  // Undo restores the authored document; the stage palette is compared above
  // through its committed edit, not through a re-uploaded image.
  // Authoring: independent light and dark keys with a chosen interpolation.
  await page.locator(".tree").getByText("over_bone", { exact: true }).click();
  await ends.getByRole("button", { name: /Dark/ }).click();
  await page.locator(".tree").getByText("over_bone", { exact: true }).click();
  await setPlayhead(0.4);
  await tint.getByLabel("Color").fill("#102030");
  await tint.getByLabel("Opacity").fill("0.6");
  await tint.getByLabel("Interpolation").selectOption("stepped");
  await tint.getByRole("button", { name: "Key tint" }).click();
  const authored = await save("authored");
  const darkTrack = authored.clips[0].color_tracks.find(
    (track) => track.slot === "over" && track.layer === "Dark",
  );
  const lightTrack = authored.clips[0].color_tracks.find(
    (track) => track.slot === "over" && (track.layer ?? "Light") === "Light",
  );
  assert.equal(darkTrack.keys.length, 4, JSON.stringify(darkTrack.keys));
  assert.equal(lightTrack.keys.length, 3, "the dark key touched the light track");
  // The playhead snaps to a frame, so the authored time is the frame's exact
  // clip time rather than the requested 0.4 s.
  const stepped = darkTrack.keys.find(
    (key) => key.interpolation.mode === "stepped",
  );
  assert.ok(stepped, JSON.stringify(darkTrack.keys));
  const at = stepped.time_s;
  assert.ok(Math.abs(stepped.color.a - 0.6) < 1e-6);
  assert.deepEqual(
    authored.clips[0].color_tracks.filter((track) => track.slot === "over").length,
    2,
    "one track per tint end",
  );

  // Lock the authored dark key: the panel refuses the edit and Undo reverts
  // the last committed step.
  const authoredRow = tint
    .locator(".slotKeyRow")
    .filter({ hasText: Number(at.toFixed(5)).toString() });
  await authoredRow.getByRole("button", { name: /Lock Dark tint key/ }).click();
  const locked = await save("locked");
  assert.deepEqual(locked.locked_color_keys, [
    { clip: "flash", slot: "over", layer: "Dark", time_s: at },
  ]);
  assert(
    await tint
      .getByRole("button", { name: `Delete Dark tint key at ${at}s` })
      .isDisabled(),
    "a locked key must not offer deletion",
  );
  assert(await tint.getByLabel("Interpolation").isDisabled());
  await click("Undo");
  const undone = await save("undone");
  assert.deepEqual(undone.locked_color_keys ?? [], []);
  assert.equal(
    undone.clips[0].color_tracks.find((track) => track.layer === "Dark").keys.length,
    4,
  );
  await page.screenshot({ path: `${dir}/authored.png` });

  // Reopen the saved document and confirm both ends round-trip.
  await open(authored);
  await click("Animate");
  await field("Clip").selectOption("flash");
  await page.locator(".tree").getByText("over_bone", { exact: true }).click();
  const reopened = await save("reopened");
  assert.deepEqual(reopened.slots, authored.slots);
  assert.deepEqual(reopened.clips[0].color_tracks, authored.clips[0].color_tracks);
  assert.equal(Object.hasOwn(reopened, "textures"), false);
  assert.equal(
    reopened.clips[0].color_tracks.every((track) => track.keys.length <= 4),
    true,
    "the tint adds no duplicate key tracks",
  );

  // Removing the dark setup color leaves the light end and every key intact.
  await click("Setup");
  await page.locator(".tree").getByText("over_bone", { exact: true }).click();
  await button(/Slots ·/).click();
  const dark = page.getByLabel("Dark end", { exact: true });
  assert.equal(await dark.isChecked(), true);
  await dark.uncheck();
  await click("Apply slot");
  const withoutDark = await save("without-dark");
  assert.equal(
    Object.hasOwn(
      withoutDark.slots.find((slot) => slot.id === "over"),
      "dark_tint",
    ),
    false,
  );
  assert.deepEqual(
    withoutDark.slots.find((slot) => slot.id === "over").tint,
    { r: 0.6, g: 0.6, b: 1, a: 1 },
  );

  // Reset is scoped to the slot across every clip and both tint ends.
  await click("Animate");
  await field("Clip").selectOption("flash");
  await page.locator(".tree").getByText("over_bone", { exact: true }).click();
  const scope = page.getByRole("group", { name: "Slot tint scope" });
  await scope
    .getByRole("button", { name: "Reset slot tint in all clips", exact: true })
    .click();
  const reset = await save("reset");
  assert.equal(
    Object.hasOwn(reset.slots.find((slot) => slot.id === "over"), "tint"),
    false,
  );
  assert.equal(
    Object.hasOwn(reset.slots.find((slot) => slot.id === "over"), "dark_tint"),
    false,
  );
  assert.deepEqual(
    reset.clips.flatMap((clip) =>
      (clip.color_tracks ?? []).filter((track) => track.slot === "over"),
    ),
    [],
  );
  assert.deepEqual(
    reset.slots.find((slot) => slot.id === "under"),
    authored.slots.find((slot) => slot.id === "under"),
    "another slot keeps its two ends",
  );

  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
