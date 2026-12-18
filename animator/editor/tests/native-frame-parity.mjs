// Aligned browser captures for the native frame-parity comparison.
//
//   node tests/native-frame-parity.mjs <capture-dir>
//
// This is the Chromium side of the comparison. For every case it drives the
// production video-export stage directly (see `native-frame-parity.browser.ts`)
// at a fixed size, a fitted camera and a transparent background, and writes one
// PNG per fixed clip time plus `cases.json` with the exact camera. The native
// host in `consumers/native-frame-parity` renders the same documents and times
// with the same camera on Metal and compares both products with one metric
// implementation.
//
// Every capture is repeated once: the PNG bytes must be identical, so a case
// that changed between two runs cannot reach the comparison. Evidence stays in
// the ignored capture directory, never in a commit.

import assert from "node:assert/strict";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/native-frame-parity.mjs <capture-dir>");
await mkdir(join(dir, "browser"), { recursive: true });

const editorRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(editorRoot, "../..");

/**
 * Cases, one per rendering feature the comparison claims to cover.
 *
 * Each case names a committed project, one real clip and times inside it. The
 * times of one case are the frames the native host must reproduce and the frames
 * the wrong-frame check must reject: they differ by more than the per-case
 * tolerance, which is why they are spread over the clip instead of neighbours.
 */
const CASES = [
  {
    id: "sprites",
    // 24 textured image attachments over two parts of one rig: quad batches,
    // and a walking clip whose limbs move far enough to reject a wrong frame.
    project: "examples/raptor",
    clip: "walk",
    times: [0, 0.42, 0.84],
    // The 0.42 s stride swings the limbs far enough to be a wrong frame for 0.
    wrong: 1,
  },
  {
    id: "tint",
    // `roar` opens the jaw, whose `raptor-jaw-inside` slot keeps a 0.392 grey
    // multiplier: the tinted area grows and moves, so a frame without the tint
    // or at the wrong time cannot pass.
    project: "examples/raptor",
    clip: "roar",
    times: [0, 0.7, 1.6],
    // The open jaw at 0.7 s is the wrong frame for the closed jaw at 0.
    wrong: 1,
  },
  {
    id: "meshes",
    // A textured, weighted cloth mesh at three folded poses: geometry and
    // texture move together, so the colour grid, not just the outline, matters.
    project: "examples/fabric",
    clip: "breeze",
    times: [0.3, 0.6, 1.2],
    // Breeze folds slowly; the 1.2 s fold is the wrong frame for 0.3 s.
    wrong: 2,
  },
  {
    id: "mask",
    // The `wave` clip drives the `upper` SlotRangeMask, so half the rig must be
    // clipped by the same outline in both renderers. These reference shapes
    // carry no document colour, so only geometry and extent are compared.
    project: "reference/marionette",
    clip: "wave",
    times: [0, 0.75, 1.4],
    colour: false,
    // The raised arm at 0.75 s is the wrong frame for the 0 s rest pose.
    wrong: 1,
  },
  {
    id: "motion",
    // A running clip of a textured rig: distinct poses at distinct times.
    project: "examples/spineboy",
    clip: "run",
    times: [0, 0.3, 0.6],
    // The next stride at 0.3 s is the wrong frame for 0 s.
    wrong: 1,
  },
];

/** Both products render at this square edge, so one pixel is one pixel. */
const SIZE = 320;

async function pngFiles(root) {
  const found = [];
  const walk = async (path) => {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const full = join(path, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.name.toLowerCase().endsWith(".png")) found.push(full);
    }
  };
  await walk(root);
  return found;
}

async function payloadOf(sample) {
  const projectRoot = join(repoRoot, sample.project);
  const files = await pngFiles(projectRoot);
  // A shape-only project ships no texture bytes; its case needs none.
  const assets = [];
  for (const file of files)
    assets.push({
      path: relative(projectRoot, file).split("\\").join("/"),
      base64: (await readFile(file)).toString("base64"),
    });
  return {
    id: sample.id,
    ron: await readFile(join(projectRoot, "animator.ron"), "utf8"),
    assets,
    clip: sample.clip,
    times: sample.times,
    width: SIZE,
    height: SIZE,
  };
}

const server = await createServer({
  root: editorRoot,
  server: { host: "127.0.0.1", port: 0, open: false, hmr: false },
  logLevel: "error",
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(120000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && !message.text().includes("404 (Not Found)"))
      errors.push(message.text());
  });
  await page.goto(server.resolvedUrls.local[0]);

  const capture = (payload) =>
    page.evaluate(
      async (request) =>
        (await import("/tests/native-frame-parity.browser.ts")).captureCase(request),
      payload,
    );

  // `PARITY_CASES=sprites,mask` narrows a debug run; the full list is the check.
  const only = process.env.PARITY_CASES?.split(",").filter(Boolean);
  const cases = only ? CASES.filter((entry) => only.includes(entry.id)) : CASES;
  assert(cases.length > 0, `no case matches PARITY_CASES=${process.env.PARITY_CASES}`);
  const measured = [];
  for (const sample of cases) {
    const request = await payloadOf(sample);
    const first = await capture(request);
    assert(first.frames.length === sample.times.length, `${sample.id}: frame count`);
    for (const frame of first.frames)
      assert.deepEqual(frame.diagnostics, [], `${sample.id}: renderer diagnostics`);

    const repeat = await capture(request);
    assert.deepEqual(
      repeat.camera,
      first.camera,
      `${sample.id}: the fitted camera changed between two captures`,
    );
    for (const [index, frame] of first.frames.entries())
      assert.equal(
        repeat.frames[index].png,
        frame.png,
        `${sample.id}@${frame.time_s}s: browser capture is not reproducible`,
      );

    const frames = [];
    for (const [index, frame] of first.frames.entries()) {
      const name = `${sample.id}@${frame.time_s.toFixed(3)}.png`;
      const path = join(dir, "browser", name);
      await writeFile(path, Buffer.from(frame.png, "base64"));
      frames.push({
        time_s: frame.time_s,
        browser: relative(repoRoot, path).split("\\").join("/"),
        browser_bytes: Buffer.from(frame.png, "base64").length,
        order: index,
      });
    }
    measured.push({
      id: sample.id,
      project: sample.project,
      clip: sample.clip,
      width: SIZE,
      height: SIZE,
      camera: first.camera,
      // Shape-only reference rigs are drawn by the editor's placeholder
      // palette, which the document does not carry; their colour is not a
      // parity claim and the comparison skips it.
      colour: sample.colour !== false,
      // Index of the frame whose pose this case declares different from frame 0.
      wrong_index: sample.wrong ?? frames.length - 1,
      frames,
    });
    console.log(
      `${sample.id}: ${frames.length} frames at zoom ${first.camera.zoom.toFixed(3)} ` +
        `centre ${first.camera.centerX.toFixed(2)},${first.camera.centerY.toFixed(2)}`,
    );
  }

  const casesPath = join(dir, "cases.json");
  await writeFile(casesPath, `${JSON.stringify({ format: 1, cases: measured }, null, 2)}\n`);
  assert.deepEqual(errors, [], `page errors: ${errors.join("; ")}`);
  console.log(`PASS ${measured.length} aligned browser cases captured reproducibly`);
  console.log(`cases: ${casesPath}`);
} finally {
  await browser?.close();
  await server.close();
}
