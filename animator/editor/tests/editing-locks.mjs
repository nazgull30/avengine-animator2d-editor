import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/editing-locks.mjs <capture-dir>");
await mkdir(dir, { recursive: true });
const server = await preview({
  preview: { host: "127.0.0.1", port: 0, open: false },
});
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const key = (time) => button(`Rotation key at ${time}s`);
  const footer = () => page.locator("footer [role=alert]").innerText();
  async function save(name) {
    const pending = page.waitForEvent("download");
    await button("Save JSON").click();
    const path = `${dir}/${name}.json`;
    await (await pending).saveAs(path);
    return JSON.parse(await readFile(path, "utf8"));
  }
  async function open(path) {
    const previous = await page.locator(".stage canvas").elementHandle();
    const pending = page.waitForEvent("filechooser");
    await button("Open").click();
    await (await pending).setFiles(path);
    await previous.waitForElementState("hidden");
    await page.locator(".stage canvas").waitFor();
  }
  async function drag(time, frame) {
    // The notes lane adds a marker row, so the key row can sit just below the
    // scrolled sheet and has to be brought into view before the drag.
    await key(time).scrollIntoViewIfNeeded();
    const box = await key(time).boundingBox();
    const lane = await page.getByRole("slider").boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(lane.x + (lane.width * frame) / 48, box.y + box.height / 2, {
      steps: 5,
    });
    await page.mouse.up();
  }
  async function seek(frame) {
    const lane = await page.locator(".lanes").boundingBox();
    await page.mouse.click(lane.x + (lane.width * frame) / 48, lane.y + 12);
  }
  const trackOf = (doc) =>
    doc.clips[0].transform_tracks.find((track) => track.node === "upper_arm.R");

  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").waitFor();
  await page
    .locator(".tree")
    .getByText("Upper arm.R", { exact: true })
    .click();
  const base = await save("base");
  assert(await page.getByLabel("Editing locks").isVisible());

  // One key lock, its history and its refusal.
  await button("Lock Rotation key at 0.75s").click();
  const lockedKey = await save("locked-key");
  assert.deepEqual(lockedKey.locked_keys, [
    { clip: "wave", node: "upper_arm.R", channel: "rotation", time_s: 0.75 },
  ]);
  await button("Undo").click();
  assert.deepEqual(await save("undo-key"), base);
  await button("Redo").click();
  assert.deepEqual(await save("redo-key"), lockedKey);
  await drag(0.75, 21);
  assert.match(await footer(), /is locked; unlock it with set_locked_keys/);
  assert.deepEqual(await save("refused-key"), lockedKey);
  await button("Unlock Rotation key at 0.75s").click();
  assert(!(await save("unlocked-key")).locked_keys);

  // Unlocking a listed bone works even when another bone is selected.
  await button("Lock selected bone").click();
  await page.locator(".tree").getByText("Root", { exact: true }).click();
  await button("Lock selected bone").click();
  const twoBones = await save("two-bones");
  assert.deepEqual(twoBones.locked_bones, ["upper_arm.R", "root"]);
  await button("Unlock bone Upper arm.R").click();
  assert.deepEqual((await save("root-bone")).locked_bones, ["root"]);
  await button("Unlock bone Root").click();
  await page.locator(".tree").getByText("Upper arm.R", { exact: true }).click();

  // Independent bone, track, key and time range locks coexist.
  await button("Lock selected bone").click();
  await button("Lock selected track").click();
  await button("Lock Rotation key at 0.75s").click();
  await page.getByLabel("Range start").fill("1.5");
  await page.getByLabel("Range end").fill("0.5");
  assert(await button("Protect time range").isDisabled());
  assert.match(
    await page.locator(".editingLocks [role=alert]").innerText(),
    /Start must be at or before end/,
  );
  await page.getByLabel("Range start").fill("0.5");
  await page.getByLabel("Range end").fill("1");
  await button("Protect time range").click();
  assert.match(await page.locator(".editingLocks").innerText(), /Timing only:/);
  const allLocked = await save("all-locked");
  assert.deepEqual(allLocked.locked_bones, ["upper_arm.R"]);
  assert.deepEqual(allLocked.locked_tracks, [
    { clip: "wave", node: "upper_arm.R" },
  ]);
  assert.equal(allLocked.locked_keys.length, 1);
  assert.deepEqual(allLocked.locked_time_ranges, [
    { clip: "wave", start_s: 0.5, end_s: 1 },
  ]);
  await drag(0.75, 21);
  assert.match(await footer(), /bone "upper_arm.R" is locked/);
  assert.deepEqual(await save("refused-bone"), allLocked);

  // Unlocking one kind leaves the others in place.
  await button("Unlock bone Upper arm.R").click();
  const withoutBone = await save("without-bone");
  assert.equal(withoutBone.locked_bones, undefined);
  assert.equal(withoutBone.locked_tracks.length, 1);
  assert.equal(withoutBone.locked_keys.length, 1);
  assert.equal(withoutBone.locked_time_ranges.length, 1);
  await drag(0.75, 21);
  assert.match(await footer(), /track "upper_arm.R" of clip "wave" is locked/);
  await page
    .getByRole("button", { name: /^Unlock track Upper arm\.R in Wave$/ })
    .click();
  const withoutTrack = await save("without-track");
  assert.equal(withoutTrack.locked_tracks, undefined);
  assert.equal(withoutTrack.locked_keys.length, 1);
  await drag(0.75, 21);
  assert.match(await footer(), /is locked; unlock it with set_locked_keys/);
  await button("Unlock Rotation key at 0.75s").click();
  const withoutKey = await save("without-key");
  assert.equal(withoutKey.locked_keys, undefined);
  assert.equal(withoutKey.locked_time_ranges.length, 1);

  // A value edit at an already keyed in-range time stays allowed.
  await seek(18);
  const rotation = page.locator(".properties").getByLabel("Rotation", { exact: true });
  await rotation.fill("42");
  await rotation.press("Enter");
  const valueEdit = await save("value-edit");
  const edited = trackOf(valueEdit).rotation.find((k) => k.time_s === 0.75);
  assert(Math.abs(edited.value - (42 * Math.PI) / 180) < 1e-6);
  assert.equal(valueEdit.locked_time_ranges.length, 1);

  // Timing inside the range is still protected, including a move.
  await drag(0.75, 21);
  assert.match(await footer(), /inside locked time range 0.5\.\.=1 of clip wave/);
  assert.deepEqual(await save("refused-range"), valueEdit);
  await page.getByRole("button", { name: /^Unlock time range 0\.5s to 1s in Wave$/ }).click();
  const withoutRange = await save("without-range");
  assert.equal(withoutRange.locked_time_ranges, undefined);
  await drag(0.75, 21);
  const moved = await save("moved");
  assert.equal(trackOf(moved).rotation.find((k) => k.time_s === 0.875)?.value,
    (42 * Math.PI) / 180);

  // Save and reopen keeps every independent lock.
  await open(`${dir}/all-locked.json`);
  await page
    .locator(".tree")
    .getByText("Upper arm.R", { exact: true })
    .click();
  assert.deepEqual(await save("reopened"), allLocked);
  for (const name of [
    "Unlock bone Upper arm.R",
    "Unlock track Upper arm.R in Wave",
    "Unlock Rotation key at 0.75s",
    "Unlock time range 0.5s to 1s in Wave",
  ]) assert(await button(name).isVisible(), name);
  await button("Unlock time range 0.5s to 1s in Wave").click();
  assert.equal((await save("reopened-unlocked")).locked_time_ranges, undefined);
  assert.deepEqual(errors, []);
  console.log("editing locks: key history, refusals, independent locks, timing-only range, save/reopen passed");
} finally {
  await browser?.close();
  await server.close();
}
