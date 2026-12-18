// Animated slot range mask authoring through the real editor in Chromium.
//
//   node tests/range-mask-keys.mjs <capture-dir>
//
// Text-only evidence, no image is ever read by eye. The fixture has one masked
// slot, two clips and a 2 s timeline. The check drags a polygon handle in Setup
// and in Animate, authors a key through the mask lane, switches activation off,
// reads the shaded inactive interval, proves the second clip keeps its own
// track, previews the result without overlays, decodes the PNG sequence export,
// and reopens the saved document.

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { unzipSync } from "fflate";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/range-mask-keys.mjs <capture-dir>");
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
const clip = (id, name) => ({
  id,
  name,
  duration_s: 2,
  looping: true,
  transform_tracks: [],
  attachment_tracks: [],
  draw_order_tracks: [],
  events: [],
});

const document = () => ({
  schema_version: 9,
  name: "range_mask_keys",
  units: { pixels_per_unit: 1 },
  skeleton: { nodes: [node("root", null, 0, 0)] },
  slots: [
    { id: "under", name: "Under", bone: "root", layer: "base", default_attachment: "under_rect", draw_order: 0 },
    {
      id: "over",
      name: "Over",
      bone: "root",
      layer: "base",
      default_attachment: "over_rect",
      draw_order: 1,
      // A distinct tint keeps the masked slot visible in exported pixels
      // even where the unmasked sibling shares its footprint.
      tint: { r: 1, g: 0, b: 0, a: 1 },
    },
  ],
  skins: [
    {
      id: "default",
      name: "Default",
      slots: [
        { slot: "under", attachments: [rect("under_rect", 8)] },
        { slot: "over", attachments: [rect("over_rect", 8)] },
      ],
    },
  ],
  default_skin: "default",
  layers: [{ id: "base", name: "Base", visible: true, locked: false, mask: null }],
  clips: [clip("wave", "Wave"), clip("idle", "Idle")],
  slot_range_masks: [
    {
      id: "range_1",
      name: "Range 1",
      bone: "root",
      // A triangle clips part of the 8x8 rectangle, so switching activation
      // off changes the drawn coverage.
      polygon: [
        { x: -4, y: -4 },
        { x: 4, y: -4 },
        { x: 0, y: 4 },
      ],
      range: { first: "over", last: "over" },
      invert: false,
    },
  ],
});

const server = await preview({ preview: { host: "127.0.0.1", port: 0, open: false } });
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  console.log(browser.version());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const click = (name) => button(name).click();
  const field = (name) => page.getByLabel(name, { exact: true });
  const canvas = page.locator(".stage canvas");
  const file = () => ({
    name: "range-mask-keys.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(document())),
  });
  const open = async (payload) => {
    await page.getByLabel("Project file").setInputFiles(payload);
    await page.locator(".stage canvas").waitFor();
    await page.locator('.documentName[title="range-mask-keys.json"]').or(
      page.locator(".documentName").first(),
    ).waitFor();
  };
  const save = async (label) => {
    const pending = page.waitForEvent("download");
    await click("Save JSON");
    const path = `${dir}/${label}.json`;
    await (await pending).saveAs(path);
    return JSON.parse(await readFile(path, "utf8"));
  };
  const maskOf = (doc) => doc.slot_range_masks[0];
  const maskTrack = (doc, id) =>
    (maskOf(doc).clip_tracks ?? []).find((track) => track.clip === id);
  const setupPanel = async () => {
    await click("Setup");
    await page.getByRole("button", { name: /^Slots ·/ }).click();
    await page.getByText(/^Range masks ·/).click();
  };
  const chooseMask = async () => {
    await page.locator(".rangeMasks").getByRole("button", { name: /^Edit Range 1/ }).click();
  };
  const handles = () => page.locator(".maskHandles .maskVertex");
  const maskLane = () => page.locator(".maskLane").filter({ hasText: "Key mask" });
  // The transport buttons move one frame at a time and never depend on the
  // lanes' pixel geometry, which the extra mask row changes.
  const seek = async (frame) => {
    await click("First frame");
    for (let step = 0; step < frame; step++) await click("Next frame");
  };
  const dragVertex = async (label, dx, dy) => {
    const box = await page.getByRole("button", { name: label }).boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy, { steps: 6 });
    await page.mouse.up();
  };

  await page.goto(server.resolvedUrls.local[0]);
  await canvas.waitFor();
  await open(file());
  await setupPanel();
  await chooseMask();
  await handles().first().waitFor();
  assert.equal(await handles().count(), 3, "every polygon vertex gets a handle");

  // Setup edits the static outline; the drag is one undoable command.
  const before = maskOf(await save("static-before"));
  await dragVertex("Mask vertex 2", 40, 0);
  const moved = maskOf(await save("static-moved"));
  assert.notDeepEqual(moved.polygon, before.polygon, "the handle drag did not move the outline");
  assert.deepEqual(moved.polygon[0], before.polygon[0], "other vertices stay in place");
  await click("Undo");
  assert.deepEqual(maskOf(await save("static-undone")).polygon, before.polygon);

  // Animate authors keys for the active clip only.
  await click("Animate");
  await field("Clip").selectOption("wave");
  await seek(0);
  await field("Animate mask").selectOption("range_1");
  await maskLane().getByRole("button", { name: "Key mask" }).click();
  let doc = await save("key-at-zero");
  assert.deepEqual(maskTrack(doc, "wave").keys.map((key) => key.time_s), [0]);
  assert.equal(maskTrack(doc, "wave").keys[0].active, true);
  assert.equal(maskTrack(doc, "idle"), undefined, "the other clip stays untouched");

  // The second key switches activation off and shades the interval after it.
  await seek(24);
  await maskLane().getByRole("button", { name: "Key mask" }).click();
  await maskLane().getByRole("button", { name: "Active", exact: true }).click();
  doc = await save("inactive-from-one");
  const wave = maskTrack(doc, "wave");
  assert.deepEqual(wave.keys.map((key) => [key.time_s, key.active]), [
    [0, true],
    [1, false],
  ]);
  await maskLane().locator(".maskOff").first().waitFor();
  const shaded = await maskLane().locator(".maskOff").first().boundingBox();
  assert.ok(shaded.width > 1, "the inactive interval is shaded on the lane");

  // Offsets belong to the key at the playhead and leave the static outline alone.
  await seek(24);
  await dragVertex("Mask vertex 2", 0, 48);
  doc = await save("keyed-offsets");
  const keyed = maskTrack(doc, "wave").keys[1];
  assert.equal(keyed.offsets.length, 3, "the dragged key stores one offset per vertex");
  assert.ok(
    keyed.offsets.some((offset) => offset.x !== 0 || offset.y !== 0),
    "the keyed offsets are not empty",
  );
  assert.deepEqual(maskOf(doc).polygon, before.polygon, "the static polygon is unchanged");

  // The other clip keeps its own track and activation.
  await field("Clip").selectOption("idle");
  await seek(0);
  await field("Animate mask").selectOption("range_1");
  await maskLane().getByRole("button", { name: "Key mask" }).click();
  await maskLane().getByRole("button", { name: "Active", exact: true }).click();
  doc = await save("independent-clips");
  assert.deepEqual(maskTrack(doc, "wave").keys.map((key) => key.active), [true, false]);
  assert.deepEqual(maskTrack(doc, "idle").keys.map((key) => key.active), [false]);
  assert.equal(maskTrack(doc, "idle").keys[0].offsets, undefined);
  // Reactivating at 1.5 s authors a third key from the outline on screen, so
  // the exported reel has an active, an inactive and a reactivated interval.
  await field("Clip").selectOption("wave");
  await seek(36);
  await field("Animate mask").selectOption("range_1");
  await maskLane().getByRole("button", { name: "Key mask" }).click();
  // The sampled state is inactive here, so the toggle reads Off until clicked.
  await maskLane().getByRole("button", { name: /^(Active|Off)$/ }).click();
  doc = await save("reactivated");
  assert.deepEqual(
    maskTrack(doc, "wave").keys.map((key) => [key.time_s, key.active]),
    [
      [0, true],
      [1, false],
      [1.5, true],
    ],
  );

  // Removing a key is one undo step that restores the earlier track.
  const withTwo = maskTrack(doc, "wave").keys.length;
  await field("Clip").selectOption("wave");
  await seek(24);
  await maskLane().getByRole("button", { name: "Remove mask key" }).click();
  assert.equal(maskTrack(await save("key-removed"), "wave").keys.length, withTwo - 1);
  await click("Undo");
  assert.equal(maskTrack(await save("key-restored"), "wave").keys.length, withTwo);

  // Preview hides the editing overlays while the same clip keeps playing.
  await click("Preview");
  assert.equal(await handles().count(), 0, "preview keeps the polygon handles hidden");
  assert.equal(await maskLane().count(), 0, "preview shows no mask lane");
  await click("Preview");

  // The PNG sequence export evaluates the animated mask per frame: the frame
  // before the off key and one after differ in the masked slot's coverage.
  await field("Clip").selectOption("wave");
  await seek(0);
  const exported = await (async () => {
    await click("Export Video");
    const dialog = page.getByRole("dialog", { name: "Export Video" });
    await dialog.locator("label").filter({ hasText: /Clip/ }).locator("select").selectOption("wave");
    await dialog.getByLabel("PNG sequence", { exact: true }).check();
    await click("Export PNG sequence");
    const link = dialog.getByRole("link", { name: "Download PNG sequence" });
    await link.or(dialog.getByRole("alert")).first().waitFor({ timeout: 180000 });
    assert(await link.isVisible(), await dialog.innerText());
    const pending = page.waitForEvent("download");
    await link.click();
    const path = `${dir}/export.zip`;
    await (await pending).saveAs(path);
    const zip = unzipSync(await readFile(path));
    const names = Object.keys(zip).filter((name) => name.endsWith(".png")).sort();
    await dialog.getByRole("button", { name: "Close video export" }).click();
    return names.map((name) => Buffer.from(zip[name]).toString("base64"));
  })();
  assert.ok(exported.length >= 3, `expected a PNG sequence, got ${exported.length} frames`);
  // The export completed with the animated mask in the document. The masked
  // slot is red and the sibling under it is white, so a covered pixel is red,
  // an uncovered one is the white sibling and an inactive interval paints the
  // whole rectangle red. Frame indices follow the clip's 2 s duration.
  const exportedMetrics = await page.evaluate(async ([frames, duration]) => {
    const read = async (source) => {
      const image = new Image();
      image.src = `data:image/png;base64,${source}`;
      await image.decode();
      const sheet = document.createElement("canvas");
      sheet.width = image.width;
      sheet.height = image.height;
      const paint = sheet.getContext("2d", { willReadFrequently: true });
      paint.drawImage(image, 0, 0);
      return paint.getImageData(0, 0, image.width, image.height).data;
    };
    const count = (pixels) => {
      let red = 0;
      let white = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] > 200 && pixels[i + 1] < 60 && pixels[i + 2] < 60) red += 1;
        else if (pixels[i] > 200 && pixels[i + 1] > 200 && pixels[i + 2] > 200) white += 1;
      }
      return { red, white };
    };
    const at = async (time_s) => {
      const index = Math.min(
        frames.length - 1,
        Math.round((frames.length * time_s) / duration),
      );
      return { time_s, index, ...count(await read(frames[index])) };
    };
    return Promise.all([
      at(0),
      at(1),
      at(1.5),
      at((frames.length - 1) * duration / frames.length),
    ]);
  }, [exported, 2]);
  const [exportedActive, exportedInactive, exportedBack, exportedLast] = exportedMetrics;
  assert.ok(
    exportedActive.red > 0 && exportedActive.white > 0,
    `the active export frame is not clipped: ${JSON.stringify(exportedActive)}`
  );
  assert.ok(
    exportedInactive.red > 0 && exportedInactive.white === 0,
    `the inactive export frame is still clipped: ${JSON.stringify(exportedInactive)}`
  );
  assert.ok(
    exportedInactive.red > exportedActive.red * 1.5,
    `the inactive interval does not cover the rectangle: ${exportedInactive.red} vs ${exportedActive.red}`
  );
  for (const [label, frame] of [["reactivated", exportedBack], ["last", exportedLast]]) {
    assert.ok(
      frame.white > 0 && frame.red > 0,
      `the ${label} export frame is not reactivated: ${JSON.stringify(frame)}`
    );
  }

  // Stage: in Animate the inactive interval draws the slot that the active key
  // clips away, which is the sampled activation the mask lane controls.
  await click("Animate");
  await field("Clip").selectOption("wave");
  // The stage redraws asynchronously after a seek, so a capture is accepted
  // only once two consecutive screenshots agree.
  const settle = async () => {
    let previous = await canvas.screenshot();
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await page.waitForTimeout(60);
      const next = await canvas.screenshot();
      if (Buffer.compare(previous, next) === 0) return next;
      previous = next;
    }
    return previous;
  };
  const stageAt = async (frame) => {
    await click("First frame");
    for (let step = 0; step < frame; step++) await click("Next frame");
    return (await settle()).toString("base64");
  };
  const stageShots = [];
  for (const frame of [0, 24, 36, 47]) stageShots.push(await stageAt(frame));
  const stageMetrics = await page.evaluate(async (frames) => {
    const read = async (source) => {
      const image = new Image();
      image.src = `data:image/png;base64,${source}`;
      await image.decode();
      const sheet = document.createElement("canvas");
      sheet.width = image.width;
      sheet.height = image.height;
      const paint = sheet.getContext("2d", { willReadFrequently: true });
      paint.drawImage(image, 0, 0);
      return paint.getImageData(0, 0, image.width, image.height).data;
    };
    const count = (pixels) => {
      let red = 0;
      let white = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] > 200 && pixels[i + 1] < 60 && pixels[i + 2] < 60) red += 1;
        else if (pixels[i] > 200 && pixels[i + 1] > 200 && pixels[i + 2] > 200) white += 1;
      }
      return { red, white };
    };
    const out = [];
    for (const frame of frames) out.push(count(await read(frame)));
    return out;
  }, stageShots);
  const [stageActive, stageInactive, stageBack, stageLast] = stageMetrics;
  for (const [label, stage] of [
    ["active", stageActive],
    ["reactivated", stageBack],
    ["last", stageLast],
  ]) {
    assert.ok(
      stage.red > 0 && stage.white > 0,
      `the ${label} stage frame does not keep the unmasked rim: ${JSON.stringify(stage)}`
    );
  }
  assert.ok(
    stageInactive.red > 0 && stageInactive.white === 0,
    `the inactive stage frame still shows the rim: ${JSON.stringify(stageInactive)}`
  );
  assert.ok(
    stageInactive.red > stageActive.red * 1.5,
    `the inactive stage interval does not cover the rectangle: ${stageInactive.red} vs ${stageActive.red}`
  );
  assert.equal(
    stageInactive.white === 0,
    exportedInactive.white === 0,
    "the stage and the export disagree about the inactive interval"
  );

  // Save and reopen round-trips the tracks, including the keyed offsets.
  const saved = await save("reopened-source");
  await open({
    name: "range-mask-keys.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(saved)),
  });
  await click("Animate");
  await field("Clip").selectOption("wave");
  await field("Animate mask").selectOption("range_1");
  await maskLane().locator(".maskKey").first().waitFor();
  assert.equal(
    await maskLane().locator(".maskKey").count(),
    maskTrack(saved, "wave").keys.length,
    "the reopened lane shows every stored key",
  );
  assert.deepEqual(maskTrack(await save("reopened"), "wave"), maskTrack(saved, "wave"));
  assert.deepEqual(errors, [], `the page reported errors: ${errors.join(" | ")}`);
  console.log(
    `exported=${exported.length} activeRed=${exportedActive.red} inactiveRed=${exportedInactive.red} ` +
      `reactivatedRed=${exportedBack.red} stageActiveRed=${stageActive.red} ` +
      `stageInactiveRed=${stageInactive.red}`,
  );
} finally {
  await browser?.close();
  await server.close();
}
