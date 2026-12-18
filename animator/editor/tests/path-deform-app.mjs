// Keyed path deformation through the real editor in loopback Chromium.
//
//   node tests/path-deform-app.mjs <capture-dir> [dist-dir]
//
// The project holds one three-joint chain on an open six-unit path. The test
// keys path position and spacing, then keys a sparse deformation of one knot
// from the modifier panel and drags another knot on stage, checks that each
// gesture is a single undo step, and saves and reopens the document to prove
// the deformation and the independent placement tracks round-trip together and
// that no key is dropped by a deformation edit.

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/path-deform-app.mjs <capture-dir> [dist-dir]");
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
  length: 1,
});
const document = () => ({
  schema_version: 8,
  name: "path_deform_app",
  units: { pixels_per_unit: 100 },
  skeleton: {
    nodes: [
      node("root", null, 0, 0),
      node("mid", "root", 1, 0),
      node("tip", "mid", 1, 0),
    ],
  },
  slots: [],
  skins: [{ id: "default", name: "Default", slots: [] }],
  default_skin: "default",
  layers: [{ id: "base", name: "Base", visible: true, locked: false, mask: null }],
  constraints: [
    {
      id: "path_pin",
      name: "Path Pin",
      enabled: true,
      blend: 1,
      kind: {
        kind: "bone_path",
        chain: ["root", "mid", "tip"],
        path: {
          start: { x: 0, y: 0 },
          segments: [{ kind: "line", to: { x: 6, y: 0 } }],
          closed: false,
        },
        spacing: 1,
        start: 0,
      },
    },
  ],
  clips: [
    {
      id: "travel",
      name: "Travel",
      duration_s: 1,
      looping: false,
      mask: null,
      transform_tracks: [],
      attachment_tracks: [],
      draw_order_tracks: [],
      events: [],
    },
  ],
});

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
  console.log(browser.version());
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const click = (name) => button(name).click();
  const field = (name) => page.getByLabel(name, { exact: true });
  const canvas = page.locator(".stage canvas").first();

  const stageOf = async () => (await canvas.screenshot()).toString("base64");
  const open = async (doc) => {
    await field("Project file").setInputFiles({
      name: "path-deform.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(doc)),
    });
    await page.waitForFunction(
      (wanted) => document.querySelector(".documentName")?.textContent === wanted,
      doc.name,
    );
    await canvas.waitFor({ state: "attached" });
  };
  const setPlayhead = async (seconds, duration = 1) => {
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
  const millis = (keys) =>
    keys.map((key) => [Math.round(key.time_s * 1000), key.value]);
  const deform = (saved) =>
    saved.clips[0].path_tracks?.find((track) => track.constraint === "path_pin")
      ?.deform;

  await page.goto(server.resolvedUrls.local[0]);
  await canvas.waitFor();
  if ((await button("Show skeleton").getAttribute("aria-pressed")) !== "true") {
    await click("Show skeleton");
  }
  await open(document());
  await click("Animate");
  await field("Clip").selectOption("travel");

  // Placement keys first: the deformation must never disturb them.
  await button(/Modifier stack/).click();
  await button("Path Pin").click();
  assert.ok(await page.getByText("Path keys · Travel", { exact: true }).isVisible());
  assert.ok(
    await page.getByText("Deform keys · Travel", { exact: true }).isVisible(),
  );

  await setPlayhead(0);
  await field("Path position (u)").fill("0");
  await button("Add path position key · 0 s").click();
  await field("Spacing (u)").fill("1");
  await button("Add spacing key · 0 s").click();
  await setPlayhead(0.5);
  await field("Path position (u)").fill("3");
  await button("Add path position key · 0.5 s").click();
  await field("Spacing (u)").fill("0.5");
  await button("Add spacing key · 0.5 s").click();

  // One sparse deformation key authored from the panel.
  await field("Deform point").selectOption("1");
  await field("Offset X (u)").fill("0.5");
  await field("Offset Y (u)").fill("1");
  await button("Add deform key · 0.5 s").click();
  const curve = page.locator("svg[aria-label='Deform curve']");
  await curve.waitFor();
  assert.equal(await curve.getAttribute("data-keys"), "1");
  assert.equal(await curve.getAttribute("data-duration-s"), "1");

  const authored = await save("authored");
  const track = authored.clips[0].path_tracks[0];
  assert.deepEqual(millis(track.start), [[0, 0], [500, 3]]);
  assert.deepEqual(millis(track.spacing), [[0, 1], [500, 0.5]]);
  assert.equal(track.deform.keys.length, 1);
  assert.deepEqual(track.deform.keys[0].offsets, [
    { point: 1, offset: { x: 0.5, y: 1 } },
  ]);
  assert.deepEqual(track.deform.topology.points, [
    { x: 0, y: 0 },
    { x: 6, y: 0 },
  ]);

  // The playhead reads back the deformation and the stage shows the grips.
  await click("Fit");
  const grip = page.locator('[data-handle="deform:1"]');
  await grip.waitFor();
  await page.waitForFunction(() => {
    const grip = document.querySelector('[data-handle="deform:1"]');
    if (!grip) return false;
    const box = grip.getBoundingClientRect();
    return box.top > 0 && box.left > 0 && box.bottom < innerHeight && box.right < innerWidth;
  });
  assert.match(await grip.getAttribute("aria-label"), /deformation at 0.5 s/);
  const before = await stageOf();

  // Dragging an authored grip writes that key in one revision.
  const box = await grip.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 24, {
    steps: 4,
  });
  await page.mouse.up();
  const dragged = await save("dragged");
  const moved = deform(dragged).keys[0].offsets[0].offset;
  assert.ok(moved.y > 1.1, `the dragged knot displaced upward: ${moved.y}`);
  assert.deepEqual(millis(track.start), millis(dragged.clips[0].path_tracks[0].start));
  assert.deepEqual(
    millis(track.spacing),
    millis(dragged.clips[0].path_tracks[0].spacing),
  );
  assert.notDeepEqual(await stageOf(), before);

  // One Undo reverts the whole staged drag and nothing else.
  await click("Undo");
  const undone = await save("undone");
  assert.deepEqual(deform(undone).keys[0].offsets, [
    { point: 1, offset: { x: 0.5, y: 1 } },
  ]);
  assert.deepEqual(millis(track.start), millis(undone.clips[0].path_tracks[0].start));
  assert.deepEqual(
    millis(track.spacing),
    millis(undone.clips[0].path_tracks[0].spacing),
  );

  // Removing the only deformation key keeps the placement track.
  await click("Remove deform key at 0.5 s");
  const removed = await save("removed-deform");
  const kept = removed.clips[0].path_tracks[0];
  assert.equal(kept.deform, undefined);
  assert.deepEqual(millis(kept.start), [[0, 0], [500, 3]]);
  assert.deepEqual(millis(kept.spacing), [[0, 1], [500, 0.5]]);

  // Reopen the authored document and confirm both kinds of key survive.
  await open(authored);
  await click("Animate");
  await field("Clip").selectOption("travel");
  const reopened = await save("reopened");
  assert.deepEqual(reopened.clips[0].path_tracks, authored.clips[0].path_tracks);
  assert.deepEqual(reopened.constraints, authored.constraints);
  await page.screenshot({ path: `${dir}/reopened.png` });

  assert.deepEqual(errors, []);
  console.log(
    "PASS: editor keys sparse path deformation, drags knots, undoes one step and reopens",
  );
} finally {
  await browser?.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
