// Keyed path position and spacing through the real editor in loopback Chromium.
//
//   node tests/path-keys-app.mjs <capture-dir> [dist-dir]
//
// The project holds one three-joint chain on an open six-unit path. The test
// authors a position and a spacing key through the modifier stack panel,
// confirms the stage moves between two playhead times, saves the document and
// reopens it to prove the authored path track round-trips through the editor.

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/path-keys-app.mjs <capture-dir> [dist-dir]");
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
  name: "path_keys_app",
  units: { pixels_per_unit: 100 },
  skeleton: {
    nodes: [node("root", null, 0, 0), node("mid", "root", 1, 0), node("tip", "mid", 1, 0)],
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
  const canvas = page.locator(".stage canvas");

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
      for (let i = 0; i < left.length; i += 4) {
        if (
          Math.abs(left[i] - right[i]) +
            Math.abs(left[i + 1] - right[i + 1]) +
            Math.abs(left[i + 2] - right[i + 2]) +
            Math.abs(left[i + 3] - right[i + 3]) >
          0
        ) {
          count += 1;
        }
      }
      return count;
    }, [
      `data:image/png;base64,${a}`,
      `data:image/png;base64,${b}`,
    ]);

  const stageOf = async () => (await canvas.screenshot()).toString("base64");
  const open = async (doc) => {
    await field("Project file").setInputFiles({
      name: "path-keys.json",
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
        .getByRole("button", { name: value < frame ? "Next frame" : "Previous frame", exact: true })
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

  await page.goto(server.resolvedUrls.local[0]);
  await canvas.waitFor();
  if ((await button("Show skeleton").getAttribute("aria-pressed")) !== "true") {
    await click("Show skeleton");
  }
  await open(document());
  await click("Animate");
  await field("Clip").selectOption("travel");

  // The modifier stack exposes both path channels for a path constraint.
  await button(/Modifier stack/).click();
  await button("Path Pin").click();
  assert.ok(await page.getByText("Path keys · Travel", { exact: true }).isVisible());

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
  await page.screenshot({ path: `${dir}/panel.png` });

  // The keyed placement moves the chain: two different times differ on stage.
  const first = await stageOf();
  await setPlayhead(0);
  const second = await stageOf();
  const moved = await changed(first, second);
  assert(moved > 100, `keyed path placement did not move the stage: ${moved}`);

  const saved = await save("authored");
  assert.equal(saved.schema_version, 8);
  const track = saved.clips[0].path_tracks[0];
  assert.equal(track.constraint, "path_pin");
  assert.deepEqual(
    track.start.map((key) => [Math.round(key.time_s * 1000), key.value]),
    [[0, 0], [500, 3]],
  );
  assert.deepEqual(
    track.spacing.map((key) => [Math.round(key.time_s * 1000), key.value]),
    [[0, 1], [500, 0.5]],
  );

  // Reopen the saved document and confirm the authored track survives.
  await open(saved);
  const reopened = await save("reopened");
  assert.deepEqual(reopened.clips[0].path_tracks, saved.clips[0].path_tracks);
  assert.deepEqual(reopened.constraints, saved.constraints);
  await page.screenshot({ path: `${dir}/reopened.png` });

  assert.deepEqual(errors, []);
  console.log("PASS: editor builds, authors, moves and reopens keyed path placement");
} finally {
  await browser?.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
