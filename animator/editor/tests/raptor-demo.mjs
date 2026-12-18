// Browser acceptance for the bundled raptor example.
//
//   node tests/raptor-demo.mjs <capture-dir> [dist-dir] [before.ron]
//
// The raptor's **Walk** clip now carries the upstream slot tint tracks. This test
// opens the example the way a user does, from the **Examples** picker, and reads
// text metrics from the stage pixels rather than comparing an image:
//
//   1. the pack lists its five clips and **Walk** plays: the frame counter moves
//      under **Play** and the frames across the loop differ;
//   2. the loop closes in the render: the last frame draws frame 0 again;
//   3. reopening the pack after a reload renders the same frame identically, so
//      the committed document, not a stale build, is what the browser loads;
//   4. with a pre-refinement document supplied as the third argument, every
//      sampled **Walk** frame changes because the shadow and jaw tints now draw,
//      while **Jump** and **Roar** change only inside a jaw-sized patch: their
//      untouched draw-order snapshot still orders the rig exactly as before.
//
// The captures under <capture-dir> are the evidence: per-frame stages plus one
// contact sheet per clip. Build the editor first (`npm run build`); a dev server
// carries the same `examples/` globs but the committed dist is what the captures
// describe.

import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright-core");
const dir = process.argv[2];
const dist = process.argv[3] ?? "dist";
const beforePath = process.argv[4];
assert(dir, "Usage: node tests/raptor-demo.mjs <capture-dir> [dist-dir] [before.ron]");
await mkdir(dir, { recursive: true });

const CLIPS = ["gun-grab", "gun-holster", "jump", "roar", "walk"];
const WALK = [0, 0.25, 0.5, 0.75, 1];
const JUMP = [0, 0.35, 0.7, 1];
const ROAR = [0, 0.35, 0.7, 1];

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
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const clip = page.getByRole("combobox", { name: "Clip", exact: true });
  const ruler = page.getByRole("slider", { name: "Frame", exact: true });
  const canvas = page.locator(".stage canvas");
  const settle = () =>
    page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    );
  const stageOf = async () => (await canvas.screenshot()).toString("base64");
  const captures = new Map();

  /** Count and total magnitude of changed pixels between two PNG captures. */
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
      const bounds = [x.width, -1, x.height, -1];
      for (let index = 0; index < left.length; index += 4) {
        const delta =
          Math.abs(left[index] - right[index]) +
          Math.abs(left[index + 1] - right[index + 1]) +
          Math.abs(left[index + 2] - right[index + 2]);
        if (delta > 0) {
          count += 1;
          const pixel = index / 4;
          const column = pixel % x.width;
          const row = Math.floor(pixel / x.width);
          bounds[0] = Math.min(bounds[0], column);
          bounds[1] = Math.max(bounds[1], column);
          bounds[2] = Math.min(bounds[2], row);
          bounds[3] = Math.max(bounds[3], row);
        }
        total += delta;
      }
      return { count, total, bounds, width: x.width, height: x.height };
    }, [`data:image/png;base64,${a}`, `data:image/png;base64,${b}`]);

  /** One label-on-frame contact sheet per clip, written beside the frames. */
  const contactSheet = (label, frames) =>
    page.evaluate(
      async (frames) => {
        const load = (src) =>
          new Promise((resolve, reject) => {
            const image = new Image();
            image.onload = () => resolve(image);
            image.onerror = reject;
            image.src = src;
          });
        const images = await Promise.all(
          frames.map((png) => load(`data:image/png;base64,${png}`)),
        );
        const width = images[0].width;
        const height = images[0].height;
        const canvas = document.createElement("canvas");
        canvas.width = width * images.length;
        canvas.height = height;
        const paint = canvas.getContext("2d");
        paint.fillStyle = "#101418";
        paint.fillRect(0, 0, canvas.width, canvas.height);
        images.forEach((image, index) => paint.drawImage(image, index * width, 0));
        return canvas.toDataURL("image/png").split(",")[1];
      },
      frames,
    );

  const frameEnd = async () => Number(await ruler.getAttribute("aria-valuemax"));
  const seekFraction = async (fraction) => {
    const end = await frameEnd();
    assert(end > 0, "the clip reports a frame range");
    const box = await ruler.boundingBox();
    assert(box && box.width > 0, "the frame ruler is visible");
    const x = Math.min(box.x + box.width - 2, box.x + box.width * fraction);
    await page.mouse.click(x, box.y + box.height / 2);
    await settle();
    return Number(await ruler.getAttribute("aria-valuenow"));
  };

  const openPack = async () => {
    await button("Examples").click();
    const item = page.getByRole("menuitem", { name: /^Raptor/ });
    await item.waitFor();
    await item.click();
    await canvas.waitFor();
    await clip.locator('option[value="walk"]').waitFor({ state: "attached" });
    await settle();
  };

  /** Capture one clip across fractions of its own length. */
  const sweep = async (name, fractions) => {
    await clip.selectOption(name);
    await settle();
    const shots = [];
    for (const [index, fraction] of fractions.entries()) {
      const frame = await seekFraction(fraction);
      const png = await stageOf();
      shots.push(png);
      await writeFile(`${dir}/raptor-${name}-${String(index).padStart(2, "0")}.png`, Buffer.from(png, "base64"));
      captures.set(`${name}@${index}`, { frame, png });
    }
    await clip.selectOption(name);
    await settle();
    await seekFraction(0);
    const sheet = await contactSheet(name, shots);
    await writeFile(`${dir}/raptor-${name}-sheet.png`, Buffer.from(sheet, "base64"));
    return shots;
  };

  await page.goto(server.resolvedUrls.local[0]);
  await canvas.waitFor();
  await openPack();

  const options = await clip.locator("option").evaluateAll((entries) => entries.map((entry) => entry.value));
  assert.deepEqual(options, CLIPS, "the pack lists its five upstream clips");

  // Playback: the frame counter advances under Play and stops under Pause.
  await clip.selectOption("walk");
  await settle();
  await seekFraction(0);
  await button("Play").click();
  await page.waitForTimeout(450);
  await button("Pause").click();
  await settle();
  const played = Number(await ruler.getAttribute("aria-valuenow"));
  assert.ok(played > 0, `Walk playback advanced the frame counter (${played})`);
  await seekFraction(0);

  const walk = await sweep("walk", WALK);
  const travelled = [];
  const walked = walk.slice(0, -1);
  for (let index = 1; index < walked.length; index += 1) {
    const moved = (await changed(walk[0], walked[index])).count;
    assert.ok(moved > 4000, `walk frame ${index} moves the rig (${moved} pixels differ)`);
    travelled.push(moved);
  }
  const loopGap = (await changed(walk[0], walk.at(-1))).count;
  assert.equal(loopGap, 0, "the last walk frame renders frame 0 again");

  const jump = await sweep("jump", JUMP);
  const roar = await sweep("roar", ROAR);

  // Reopen after a reload: the picker serves the committed document again and
  // the same clip and frame render the same stage.
  const jumpAt = captures.get("jump@1");
  await page.reload();
  await canvas.waitFor();
  await openPack();
  assert.deepEqual(
    await clip.locator("option").evaluateAll((entries) => entries.map((entry) => entry.value)),
    CLIPS,
  );
  await clip.selectOption("jump");
  await settle();
  await seekFraction(JUMP[1]);
  const reopened = await stageOf();
  await writeFile(`${dir}/raptor-jump-reopened.png`, Buffer.from(reopened, "base64"));
  const reopenedDiff = (await changed(jumpAt.png, reopened)).count;
  assert.ok(reopenedDiff < 400, `reopening renders the same jump frame (${reopenedDiff} pixels differ)`);

  let reference = null;
  if (beforePath) {
    const before = await readFile(beforePath, "utf8");
    await page.getByLabel("Project file", { exact: true }).setInputFiles({
      name: "raptor-before.ron",
      mimeType: "text/plain",
      buffer: Buffer.from(before),
    });
    await page.waitForTimeout(1200);
    await canvas.waitFor();

    const measure = async (name, fractions) => {
      await clip.selectOption(name);
      await settle();
      const shots = [];
      for (const fraction of fractions) {
        await seekFraction(fraction);
        shots.push(await stageOf());
      }
      await clip.selectOption(name);
      await settle();
      return shots;
    };

    const beforeWalk = await measure("walk", WALK);
    const walkShift = [];
    for (let index = 0; index < beforeWalk.length; index += 1) {
      const shift = await changed(walk[index], beforeWalk[index]);
      walkShift.push({ count: shift.count, bounds: shift.bounds });
    }
    assert.ok(
      walkShift.every((shift) => shift.count > 500),
      `the restored tints change every sampled walk frame (${walkShift.map((shift) => shift.count).join(", ")})`,
    );

    // The jaw interior is the only tinted slot that Jump and Roar draw, so the
    // rest tint may shift that patch and nothing else; the draw-order snapshot
    // is untouched, so no silhouette edge may move.
    const jawDrift = {};
    for (const [name, after, fractions] of [
      ["jump", jump, JUMP],
      ["roar", roar, ROAR],
    ]) {
      const current = await measure(name, fractions);
      const drift = [];
      for (let index = 0; index < current.length; index += 1) {
        const shift = await changed(after[index], current[index]);
        const [left, right, top, bottom] = shift.bounds;
        assert.ok(shift.count > 0, `${name} frame ${index} carries the grey jaw interior`);
        assert.ok(
          shift.count < shift.width * shift.height * 0.02,
          `${name} frame ${index} changes only the jaw paint (${shift.count} pixels)`,
        );
        assert.ok(
          right - left < shift.width * 0.2 && bottom - top < shift.height * 0.2,
          `${name} frame ${index} keeps the change inside a jaw-sized patch (${shift.bounds})`,
        );
        drift.push(shift.count);
      }
      jawDrift[name] = drift;
      await writeFile(
        `${dir}/raptor-${name}-before-after-sheet.png`,
        Buffer.from(await contactSheet(name, [...after, ...current]), "base64"),
      );
    }
    reference = { walkShift, jawDrift };
  }

  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify(
      {
        options,
        played,
        thresholds: { travelled },
        walk: captures.get("walk@2")?.frame,
        reopenedDiff,
        reference,
      },
      null,
      2,
    ),
  );
} finally {
  await browser?.close();
  await server.httpServer.close();
}
