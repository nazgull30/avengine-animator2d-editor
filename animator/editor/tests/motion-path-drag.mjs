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
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  // Handles are DOM buttons the overlay projects from the Rust stage pose.
  const handle = page.locator('[data-kind="joint"][data-handle="arm"]');
  const hint = page.locator(".overlayHint");
  const centreOf = async (locator = handle) => {
    const box = await locator.boundingBox();
    assert.ok(box, "the stage handle is not laid out");
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const centre = () => centreOf();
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
  async function dragFrom(locator, dx, dy, witness) {
    const start = await centreOf(locator);
    await page.mouse.move(Math.round(start.x), Math.round(start.y));
    await page.mouse.down();
    await page.mouse.move(Math.round(start.x) + dx, Math.round(start.y) + dy, {
      steps: 6,
    });
    await page.waitForTimeout(50);
    const live = await centreOf(locator);
    // Read a stationary witness before release to catch a previewed pose jump.
    const witnessed = witness ? await centreOf(witness) : undefined;
    await page.mouse.up();
    await page.waitForTimeout(50);
    return { start, live, witnessed, settled: await centreOf(locator) };
  }
  const drag = (dx, dy) => dragFrom(handle, dx, dy);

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

  // A direct path point edits an authored key at a time other than the
  // playhead: the playhead pose, the clock and the neighbouring keys stay.
  const point = page.locator(
    '[data-kind="point"][data-handle="arm"][aria-label*="path point at 0.5s"]',
  );
  await button("Position key at 0s").click();
  assert.equal(
    await button("Position key at 0s").getAttribute("aria-pressed"),
    "true",
  );
  // Seek to the clip start with the transport, so the 0.5 s key is the one
  // the detached point edits while the playhead pose stays at 0 s.
  const frame = page.getByRole("slider", { name: "Frame" });
  const first = Number(await frame.getAttribute("aria-valuemin"));
  await frame.focus();
  await frame.press("Home");
  await page.waitForFunction(
    (wanted) =>
      Number(
        document.querySelector('[aria-label="Frame"]')?.getAttribute("aria-valuenow"),
      ) === wanted,
    first,
  );
  await point.waitFor({ state: "attached" });
  const directBefore = await save("direct-point-before");
  assert.equal(await keyAt(armTranslation(directBefore), 0.5).time_s, 0.5);
  const playheadBefore = await centre();
  const pointStart = await centreOf(point);
  const direct = await dragFrom(point, 28, 18, handle);
  assert(
    Math.abs(direct.live.x - (pointStart.x + 28)) < 1 &&
      Math.abs(direct.live.y - (pointStart.y + 18)) < 1,
    "the keyed path point did not follow the pointer",
  );
  assert(
    Math.abs(direct.witnessed.x - playheadBefore.x) < 0.01 &&
      Math.abs(direct.witnessed.y - playheadBefore.y) < 0.01,
    "dragging another key moved the playhead pose",
  );
  assert(
    Math.abs(direct.settled.x - (pointStart.x + 28)) < 1 &&
      Math.abs(direct.settled.y - (pointStart.y + 18)) < 1,
    "the committed keyed path point lost the drag",
  );
  const directAfter = await save("direct-point-after");
  assert.notDeepEqual(
    keyAt(armTranslation(directAfter), 0.5),
    keyAt(armTranslation(directBefore), 0.5),
  );
  assert.deepEqual(
    armTranslation(directAfter).map((key) => key.time_s),
    [0, 0.5, 1],
  );
  for (const time of [0, 1])
    assert.deepEqual(
      keyAt(armTranslation(directAfter), time),
      keyAt(armTranslation(directBefore), time),
    );
  assert.deepEqual(
    await centre(),
    playheadBefore,
    "the playhead pose did not stay put after the edit",
  );

  await button("Undo").click();
  assert.deepEqual(await save("direct-point-undo"), directBefore);
  assert(
    Math.abs((await centre()).x - playheadBefore.x) < 0.01 &&
      Math.abs((await centre()).y - playheadBefore.y) < 0.01,
    "undo changed the playhead pose",
  );
  await button("Redo").click();
  assert.deepEqual(await save("direct-point-redo"), directAfter);

  // The same detached point refuses while its own key is locked.
  await button("Lock Position key at 0.5s").click();
  const directLocked = await save("direct-point-locked");
  const directRefused = await dragFrom(point, -24, 12, handle);
  assert.match(await hint.innerText(), /locked/i);
  assert.deepEqual(await save("direct-point-refused"), directLocked);
  assert(
    Math.abs(directRefused.settled.x - direct.settled.x) < 0.01 &&
      Math.abs(directRefused.settled.y - direct.settled.y) < 0.01,
    "a locked keyed path point still moved",
  );
  await button("Unlock Position key at 0.5s").click();
  await page.screenshot({ path: `${dir}/motion-path-drag.png` });
  console.log(
    "Motion path drag: keyed playhead drag and detached key point drag with playhead pose, neighbours, undo/redo and lock refusals passed",
  );
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
