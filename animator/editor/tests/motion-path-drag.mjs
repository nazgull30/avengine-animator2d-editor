import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
const outDir = process.argv[3] ?? "dist";
assert(dir, "Usage: node tests/motion-path-drag.mjs <capture-dir> [vite-outDir]");
await mkdir(dir, { recursive: true });

const base = JSON.parse(
  await readFile(
    new URL("../../crates/schema/tests/fixtures/rig_v1.json", import.meta.url),
    "utf8",
  ),
);
// One parent with an authored translation, rotation and scale, and a child
// whose translation keys trace the motion path being dragged.
base.constraints = [];
const clip = base.clips[0];
const track = (node) =>
  clip.transform_tracks.find((candidate) => candidate.node === node);
const linear = (value) => ({ value, interpolation: { mode: "linear" } });
const body = track("body");
body.translation = [
  { time_s: 0, ...linear({ x: 0.3, y: 0.2 }) },
  { time_s: 1, ...linear({ x: 0.5, y: 0.1 }) },
];
body.rotation = [
  { time_s: 0, ...linear(0.6) },
  { time_s: 1, ...linear(0.6) },
];
body.scale = [
  { time_s: 0, ...linear({ x: 1.5, y: 1.5 }) },
  { time_s: 1, ...linear({ x: 1.5, y: 1.5 }) },
];
const arm = track("arm");
arm.translation = [
  { time_s: 0, ...linear({ x: 0.75, y: 0.25 }) },
  { time_s: 0.5, ...linear({ x: 1.1, y: -0.1 }) },
  { time_s: 1, ...linear({ x: 0.6, y: 0.5 }) },
];
const fixture = `${dir}/motion-path-drag.json`;
await writeFile(fixture, JSON.stringify(base));

const server = await preview({
  build: { outDir },
  preview: { host: "127.0.0.1", port: 0, open: false },
});
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const handle = page.locator('.poseHandle.joint[data-node="arm"]');
  const hint = page.locator(".poseGizmos output");
  const centre = () =>
    handle.evaluate((element) => {
      const { e, f } = element.getScreenCTM();
      return { x: e, y: f };
    });
  async function save(name) {
    const pending = page.waitForEvent("download");
    await button("Save JSON").click();
    const path = `${dir}/${name}.json`;
    await (await pending).saveAs(path);
    return JSON.parse(await readFile(path, "utf8"));
  }
  const armTranslation = (doc) =>
    doc.clips[0].transform_tracks.find((candidate) => candidate.node === "arm")
      .translation;
  const keyAt = (keys, time) => keys.find((key) => key.time_s === time);
  async function drag(dx, dy) {
    const start = await centre();
    await page.mouse.move(Math.round(start.x), Math.round(start.y));
    await page.mouse.down();
    await page.mouse.move(Math.round(start.x) + dx, Math.round(start.y) + dy, {
      steps: 6,
    });
    await page.waitForTimeout(50);
    const live = await centre();
    await page.mouse.up();
    await page.waitForTimeout(50);
    return { start, live, settled: await centre() };
  }

  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").waitFor();
  const picker = page.waitForEvent("filechooser");
  await button("Open").click();
  await (await picker).setFiles(fixture);
  await page.locator(".tree").getByText("Arm", { exact: true }).waitFor();
  await button("Animate").click();
  await page.locator(".tree").getByText("Arm", { exact: true }).click();
  await button("Fit").click();
  await handle.waitFor({ state: "attached" });
  await button("Motion path").click();
  const legend = page.locator(".speedLegend");
  await legend.waitFor();
  assert.match(await legend.innerText(), /Arm/);
  await button("Position key at 0.5s").click();
  const before = await save("before-drag");
  assert.equal(await keyAt(armTranslation(before), 0.5).value.x, 1.1);

  const dx = 48;
  const dy = -36;
  const { start, live, settled } = await drag(dx, dy);
  // The handle is the selected point on the stage motion path. It follows the
  // pointer in screen space and keeps the committed world point on release.
  assert(
    Math.abs(live.x - (start.x + dx)) < 1 &&
      Math.abs(live.y - (start.y + dy)) < 1,
    `live motion path point ${JSON.stringify(live)} does not follow the drag`,
  );
  assert(
    Math.abs(settled.x - live.x) < 0.01 &&
      Math.abs(settled.y - live.y) < 0.01,
    "committed world position differs from the drag preview",
  );
  const after = await save("after-drag");
  const moved = keyAt(armTranslation(after), 0.5);
  assert.notDeepEqual(moved.value, keyAt(armTranslation(before), 0.5).value);
  // The committed handle sat at the dragged world point, so the local key was
  // inverted through the parent translation, rotation and scale. Only the
  // grabbed key moved; its neighbouring keys and the parent track did not.
  assert.deepEqual(
    armTranslation(after).map((key) => key.time_s),
    [0, 0.5, 1],
  );
  assert.deepEqual(
    keyAt(armTranslation(after), 0),
    keyAt(armTranslation(before), 0),
  );
  assert.deepEqual(
    keyAt(armTranslation(after), 1),
    keyAt(armTranslation(before), 1),
  );
  assert.deepEqual(
    after.clips[0].transform_tracks.find((candidate) => candidate.node === "body"),
    before.clips[0].transform_tracks.find((candidate) => candidate.node === "body"),
  );

  await button("Undo").click();
  assert.deepEqual(await save("undo-drag"), before);
  const undone = await centre();
  assert(
    Math.abs(undone.x - start.x) < 0.01 && Math.abs(undone.y - start.y) < 0.01,
    "undo did not restore the evaluated motion path point",
  );
  await button("Redo").click();
  assert.deepEqual(await save("redo-drag"), after);

  await button("Lock Position key at 0.5s").click();
  const locked = await save("locked");
  assert.deepEqual(locked.locked_keys, [
    { clip: "idle", node: "arm", channel: "translation", time_s: 0.5 },
  ]);
  const lockedPoint = await centre();
  assert(
    Math.abs(lockedPoint.x - settled.x) < 0.01 &&
      Math.abs(lockedPoint.y - settled.y) < 0.01,
    "locking the key changed the seeked point",
  );
  const refused = await drag(-30, 24);
  assert.match(await hint.innerText(), /locked/i);
  assert.deepEqual(await save("refused"), locked);
  assert(
    Math.abs(refused.settled.x - lockedPoint.x) < 0.01 &&
      Math.abs(refused.settled.y - lockedPoint.y) < 0.01,
    "a locked translation key was still moved",
  );

  // The same gesture edits the key once the lock is removed, so the refusal
  // above came from the lock rather than a stale pointer capture.
  await button("Unlock Position key at 0.5s").click();
  const editable = await drag(20, -10);
  assert(
    Math.abs(editable.settled.x - (editable.start.x + 20)) < 1 &&
      Math.abs(editable.settled.y - (editable.start.y - 10)) < 1,
    "unlocking the key did not restore the drag",
  );
  assert.notDeepEqual(await save("unlocked-drag"), locked);
  await page.screenshot({ path: `${dir}/motion-path-drag.png` });
  console.log(
    "Motion path drag: parent-frame world position, neighbours, undo/redo and lock refusal passed",
  );
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
