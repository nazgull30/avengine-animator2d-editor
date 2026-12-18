// Browser acceptance for authored X/Y shear.
//
//   node tests/shear.mjs <capture-dir>
//
// Drives the real editor in Chromium against the built bundle: types a shear
// value with Auto Key on, adds a second key later in the clip, reads the
// timeline lanes and the curve channel, edits the outgoing easing, locks the
// key and provokes the refusal, undoes and redoes, then reopens a keyed save
// and an untouched legacy document. Every assertion reads the saved document or
// a form value, so the check is text only.

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/shear.mjs <capture-dir>");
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
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const field = (name) => page.getByLabel(name, { exact: true });
  const footer = () => page.locator("footer [role=alert]").innerText();
  const node = () =>
    page.locator(".tree").getByText("Upper arm.R", { exact: true }).click();
  const trackOf = (doc) =>
    doc.clips[0].transform_tracks.find((track) => track.node === "upper_arm.R");
  async function save(name) {
    const pending = page.waitForEvent("download");
    await button("Save JSON").click();
    const path = `${dir}/${name}.json`;
    await (await pending).saveAs(path);
    return JSON.parse(await readFile(path, "utf8"));
  }
  async function open(path) {
    const pending = page.waitForEvent("filechooser");
    await button("Open").click();
    await (await pending).setFiles(path);
    // The project block names the loaded file, so this waits for the load
    // instead of racing a stage canvas that survives a same-session reload.
    const name = path.split("/").pop();
    await page.locator(`.documentName[title="${name}"]`).waitFor();
    await page.locator(".stage canvas").waitFor();
    await node();
  }
  // Typing a number and pressing Enter blurs the field, which commits the edit.
  async function set(name, value) {
    await field(name).fill(String(value));
    await field(name).press("Enter");
  }
  // The lanes ruler maps the two-second Wave clip to forty-eight frames.
  async function seek(frame) {
    const lane = await page.locator(".lanes").boundingBox();
    await page.mouse.click(lane.x + (lane.width * frame) / 48, lane.y + 12);
  }

  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").waitFor();
  await node();
  await button("Animate").click();

  // A document authored before shear keeps its exact bytes.
  const base = await save("base");
  assert.equal(
    "shear" in trackOf(base),
    false,
    "the untouched clip still omits the empty channel",
  );
  assert.equal(
    await field("Shear X").inputValue(),
    "0",
    "an omitted shear reads as the identity slant",
  );

  // Keyed X/Y controls: one Auto Key edit per axis at frame 0.
  await set("Shear X", 0.25);
  await set("Shear Y", -0.5);
  const keyed = await save("keyed");
  assert.deepEqual(trackOf(keyed).shear, [
    {
      time_s: 0,
      value: { x: 0.25, y: -0.5 },
      interpolation: { mode: "stepped" },
    },
  ]);
  assert.equal(await field("Shear X").inputValue(), "0.25");

  // A second key at one second proves the channel is a real timeline track.
  await seek(24);
  await set("Shear X", 0.5);
  await set("Shear Y", -0.25);
  const twokeys = await save("two-keys");
  assert.deepEqual(
    trackOf(twokeys).shear.map((key) => [key.time_s, key.value]),
    [
      [0, { x: 0.25, y: -0.5 }],
      [1, { x: 0.5, y: -0.25 }],
    ],
  );
  await seek(0);

  // Timeline: the lane and both diamonds carry the Shear channel.
  const labels = await page.locator(".keyLabel").allInnerTexts();
  assert.ok(
    labels.some((text) => /Shear/.test(text)),
    `timeline labels: ${labels.join(" | ")}`,
  );
  for (const time of ["0s", "1s"]) await button(`Shear key at ${time}`).waitFor();

  // Curve editing: the shear curve channel and its outgoing easing.
  await button("Graph").click();
  const channels = await page.locator(".curveChannels button").allInnerTexts();
  assert.ok(
    channels.some((text) => /Shear X/.test(text)),
    `curve channels: ${channels.join(" | ")}`,
  );
  await page.locator(".curveChannels button").filter({ hasText: "Shear X" }).click();
  await page.getByLabel("Outgoing interpolation").selectOption("linear");
  const linear = await save("linear");
  assert.deepEqual(trackOf(linear).shear[0].interpolation, { mode: "linear" });
  assert.deepEqual(trackOf(linear).shear[1].interpolation, { mode: "stepped" });
  assert.deepEqual(trackOf(linear).shear[0].value, { x: 0.25, y: -0.5 });
  await page.getByLabel("Outgoing interpolation").selectOption("cubic_bezier");
  const cubic = await save("cubic");
  assert.equal(trackOf(cubic).shear[0].interpolation.mode, "cubic_bezier");

  // Undo and redo cover the curve edit on the shear channel.
  await button("Undo").click();
  assert.deepEqual(await save("undo"), linear);
  await button("Redo").click();
  assert.deepEqual(await save("redo"), cubic);

  // Locks: a shear key lock protects that key and refuses a value edit.
  await button("Animate").click();
  assert(await page.getByLabel("Editing locks").isVisible());
  await button("Lock Shear key at 0s").click();
  const locked = await save("locked");
  assert.deepEqual(locked.locked_keys, [
    { clip: "wave", node: "upper_arm.R", channel: "shear", time_s: 0 },
  ]);
  await set("Shear X", 0.75);
  assert.match(await footer(), /:Shear@0 is locked; unlock it with set_locked_keys/);
  assert.deepEqual(await save("refused"), locked);
  await button("Unlock Shear key at 0s").click();
  const unlocked = await save("unlocked");
  assert.equal(unlocked.locked_keys, undefined);

  // Save and reopen: the keyed shear and its easing survive a fresh load.
  await open(`${dir}/cubic.json`);
  const reopened = await save("reopened");
  assert.deepEqual(trackOf(reopened).shear, trackOf(cubic).shear);
  assert.equal(await field("Shear Y").inputValue(), "-0.5");

  // A locked shear key and its refusal are part of the saved document.
  await open(`${dir}/locked.json`);
  const reopenedLocked = await save("reopened-locked");
  assert.deepEqual(reopenedLocked.locked_keys, locked.locked_keys);
  await set("Shear X", 0.9);
  assert.match(await footer(), /:Shear@0 is locked; unlock it with set_locked_keys/);

  // An old document still opens, samples zero shear and stays byte-stable.
  await open(`${dir}/base.json`);
  const legacy = await save("legacy");
  assert.equal("shear" in trackOf(legacy), false);
  assert.deepEqual(legacy, base);
  assert.equal(await field("Shear X").inputValue(), "0");
  assert.equal(await field("Shear Y").inputValue(), "0");

  // Setup mode edits the base pose shear and leaves the rest pose untouched.
  await button("Setup").click();
  await node();
  await set("Shear X", 0.125);
  await set("Shear Y", -0.375);
  await button("Apply joint").click();
  const posed = await save("setup-shear");
  const joint = posed.skeleton.nodes.find((entry) => entry.id === "upper_arm.R");
  assert.deepEqual(joint.local.shear, { x: 0.125, y: -0.375 });
  assert.equal("shear" in joint.rest, false);
  assert.deepEqual(
    joint.local.translation,
    legacy.skeleton.nodes.find((entry) => entry.id === "upper_arm.R").local
      .translation,
    "only the shear fields changed in the base pose",
  );

  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      check: "shear",
      keyed: trackOf(twokeys).shear,
      locked: locked.locked_keys,
      curveChannels: channels,
      timelineLabels: labels,
      legacyBytes: !("shear" in trackOf(legacy)),
    }),
  );
} finally {
  await browser?.close();
  await server.close();
}
