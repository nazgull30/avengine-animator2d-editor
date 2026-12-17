import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/poseui.mjs <capture-dir>");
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
  console.log(browser.version());
  const page = await browser.newPage({
    viewport: { width: 1280, height: 720 },
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(6000);
  const btn = (name) => page.getByRole("button", { name, exact: true });
  const click = (name) => btn(name).click();
  const field = (name) => page.getByLabel(name, { exact: true });
  const library = () => click("Pose library");
  const close = () => click("Close pose library");
  const capture = (name) =>
    page.screenshot({ path: `${dir}/1280x720-${name}.png` });
  async function save(label) {
    const pending = page.waitForEvent("download");
    await click("Save JSON");
    const path = `${dir}/${label}.json`;
    await (await pending).saveAs(path);
    return JSON.parse(await readFile(path, "utf8"));
  }
  async function open(label, doc) {
    const path = `${dir}/${label}.json`;
    if (doc) await writeFile(path, JSON.stringify(doc));
    const previous = await page.locator(".stage canvas").elementHandle();
    const pending = page.waitForEvent("filechooser");
    await click("Open");
    await (await pending).setFiles(path);
    await previous.waitForElementState("hidden");
    await page.locator(".stage canvas").waitFor();
  }
  async function history(label, before, after) {
    await click("Undo");
    assert.deepEqual(await save(label + "-undo"), before);
    await click("Redo");
    assert.deepEqual(await save(label + "-redo"), after);
  }
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").waitFor();
  const fixture = await save("orbit");
  const time = 0.987654;
  const channelTime = 0.55;
  const tracks = (doc) => doc.clips[0].transform_tracks;
  const root = tracks(fixture).find((t) => t.node === "root");
  root.rotation.splice(1, 0, { ...root.rotation[0], time_s: time });
  root.rotation.splice(1, 0, { ...root.rotation[0], time_s: channelTime });
  await open("fractional", fixture);
  const original = await save("original");
  const arm = "upper_arm.R";
  const selectArm = () =>
    page.locator(".tree").getByText("Upper arm.R").click();
  await selectArm();
  await page.locator('[aria-label="Rotation key at 0.75s"]').click();
  await capture("entry");
  await library();
  await field("Pose name").fill("Reach");
  await field("Joints").selectOption("selected");
  await capture("capture");
  await click("Capture pose");
  const subset = await save("subset");
  assert.deepEqual(
    subset.poses[0].nodes.map((n) => n.node),
    [arm],
  );
  const rotation = subset.poses[0].nodes[0].transform.rotation_rad;
  assert(Math.abs(rotation - (91 * Math.PI) / 180) < 1e-5);
  await history("capture", original, subset);
  await library();
  await field("Pose name").fill("Wave");
  await click("Capture pose");
  const both = await save("both");
  assert.deepEqual(
    both.poses[1].nodes.map((n) => n.node),
    original.skeleton.nodes.map((n) => n.id),
  );
  await page.locator(".tree").getByText("Root", { exact: true }).click();
  await page.locator(`[aria-label="Rotation key at ${time}s"]`).click();
  await library();
  await field("Saved poses").selectOption(subset.poses[0].id);
  await capture("stamp");
  await click("Stamp at playhead");
  const stamped = await save("stamped");
  const armTrack = (d) => tracks(d).find((t) => t.node === arm);
  const key = (d, c, t) => armTrack(d)[c].find((k) => k.time_s === t);
  for (const c of ["translation", "rotation", "scale"])
    assert.deepEqual(
      key(stamped, c, time).value,
      subset.poses[0].nodes[0].transform[c === "rotation" ? "rotation_rad" : c],
    );
  await history("stamp", both, stamped);
  // Rotation-only stamp keys one channel and keeps the others as they were.
  await page.locator(".tree").getByText("Root", { exact: true }).click();
  await page.locator(`[aria-label="Rotation key at ${channelTime}s"]`).click();
  const alert = page.locator(".poseLibrary [role=alert]");
  await selectArm();
  await library();
  await field("Saved poses").selectOption(subset.poses[0].id);
  const channelBox = (name) => page.getByRole("checkbox", { name, exact: true });
  const relativeBox = () =>
    page.getByRole("checkbox", { name: "Relative to current pose", exact: true });
  await channelBox("Translation").uncheck();
  await channelBox("Scale").uncheck();
  await capture("channels");
  await click("Stamp at playhead");
  const rotationOnly = await save("rotation-only");
  assert.deepEqual(
    key(rotationOnly, "rotation", channelTime).value,
    rotation,
  );
  for (const c of ["translation", "scale"])
    assert.deepEqual(
      armTrack(rotationOnly)[c],
      armTrack(stamped)[c],
    );
  await click("Undo");
  assert.deepEqual(await save("channels-undo"), stamped);
  // A locked bone refuses pose edits in one undoable document.
  await selectArm();
  await btn("Lock selected bone").click();
  const lockedBase = await save("locked-base");
  assert.deepEqual(lockedBase.locked_bones, [arm]);
  await library();
  await field("Saved poses").selectOption(subset.poses[0].id);
  await channelBox("Translation").check();
  await channelBox("Scale").check();
  await click("Stamp at playhead");
  assert.match(
    await page.locator(".poseLibrary [role=alert]").innerText(),
    /is locked/,
  );
  await capture("locked");
  await relativeBox().check();
  await click("Stamp at playhead");
  assert.match(
    await page.locator(".poseLibrary [role=alert]").innerText(),
    /is locked/,
  );
  await close();
  assert.deepEqual(await save("lock-guard"), lockedBase);
  await btn("Unlock bone Upper arm.R").click();
  assert.deepEqual(await save("unlock-guard"), stamped);
  // Relative stamp adds rest-relative offsets to the evaluated keyed pose.
  await selectArm();
  await page.locator('[aria-label="Rotation key at 0.25s"]').click();
  await library();
  await field("Saved poses").selectOption(subset.poses[0].id);
  await channelBox("Translation").uncheck();
  await channelBox("Scale").uncheck();
  await relativeBox().check();
  await click("Stamp at playhead");
  assert.match(await alert.innerText(), /already exists on upper_arm.R/);
  await click("Replace keys");
  const relativeOnce = await save("relative-once");
  const restRotation = relativeOnce.skeleton.nodes.find(
    (n) => n.id === arm,
  ).rest.rotation_rad;
  const baseline = key(stamped, "rotation", 0.25).value;
  assert(
    Math.abs(
      key(relativeOnce, "rotation", 0.25).value -
        (baseline + rotation - restRotation),
    ) < 1e-9,
  );
  for (const c of ["translation", "scale"])
    assert.deepEqual(armTrack(relativeOnce)[c], armTrack(stamped)[c]);
  assert.deepEqual(
    key(relativeOnce, "rotation", 0.25).interpolation,
    key(stamped, "rotation", 0.25).interpolation,
  );
  // A second relative stamp compounds from the newly evaluated pose.
  await library();
  await field("Saved poses").selectOption(subset.poses[0].id);
  await channelBox("Translation").uncheck();
  await channelBox("Scale").uncheck();
  await relativeBox().check();
  await click("Stamp at playhead");
  await click("Replace keys");
  const relativeTwice = await save("relative-twice");
  assert(
    Math.abs(
      key(relativeTwice, "rotation", 0.25).value -
        (baseline + 2 * (rotation - restRotation)),
    ) < 1e-9,
  );
  await click("Undo");
  assert.deepEqual(await save("relative-undo"), relativeOnce);
  await click("Undo");
  assert.deepEqual(await save("relative-undo-2"), stamped);
  await selectArm();
  await page.locator('[aria-label="Rotation key at 0.25s"]').click();
  await library();
  await click("Stamp at playhead");
  assert.match(await alert.innerText(), /already exists on upper_arm.R/);
  await capture("collision");
  await close();
  assert.deepEqual(await save("rejected"), stamped);
  await library();
  await click("Stamp at playhead");
  await click("Replace keys");
  const replaced = await save("replaced");
  assert.notEqual(key(stamped, "rotation", 0.25).value, rotation);
  assert.equal(key(replaced, "rotation", 0.25).value, rotation);
  assert.deepEqual(
    key(stamped, "rotation", 0.25).interpolation,
    key(replaced, "rotation", 0.25).interpolation,
  );
  await history("replace", stamped, replaced);
  await library();
  await field("Rename pose").fill("Reach high");
  await click("Rename");
  const renamed = await save("renamed");
  assert.equal(renamed.poses[0].name, "Reach high");
  await history("rename", replaced, renamed);
  await library();
  await click("Delete");
  await click("Confirm delete");
  const deleted = await save("deleted");
  assert.deepEqual(deleted.poses, [both.poses[1]]);
  await history("delete", renamed, deleted);
  await library();
  await field("Pose name").fill("Stale");
  await page.locator('[aria-label="Undo"]').evaluate((b) => b.click());
  await page.locator("dialog.poseLibrary").waitFor({ state: "detached" });
  assert.deepEqual(await save("stale"), renamed);
  await open("renamed");
  assert.deepEqual(await save("reopened"), renamed);
  const masked = structuredClone(renamed);
  masked.masks = [
    {
      id: "only_root",
      name: "Root only",
      nodes: ["root"],
      slots: [],
      invert: false,
    },
  ];
  masked.clips[0].mask = "only_root";
  await open("masked", masked);
  await library();
  await relativeBox().check();
  await click("Stamp at playhead");
  assert.match(await alert.innerText(), /mask excludes/);
  assert.equal(await btn("Replace keys").count(), 0);
  await capture("mask");
  await close();
  assert.deepEqual(await save("mask-guard"), masked);
  const guarded = structuredClone(renamed);
  guarded.constraints = [
    {
      id: "follow",
      name: "Follow",
      enabled: true,
      blend: 1,
      kind: {
        kind: "transform",
        node: arm,
        target: "root",
        translation: false,
        rotation: true,
        scale: false,
        offset: guarded.skeleton.nodes[0].local,
      },
    },
  ];
  await open("guarded", guarded);
  await library();
  await field("Pose name").fill("Blocked");
  assert(await btn("Capture pose").isDisabled());
  await capture("constraints");
  await close();
  assert.deepEqual(await save("constraint-guard"), guarded);
  assert.deepEqual(errors, []);
  console.log(
    "PASS sampled subset and whole rig, exact fractional stamp, collision rejection and replacement, channel-selected stamp with the other channels preserved, relative stamps from a nontrivial baseline with repeat and one-step undo, locked-bone and mask refusals, rename/delete, history, stale draft, reopen and constraint guards",
  );
} finally {
  await browser?.close();
  await server.close();
}
