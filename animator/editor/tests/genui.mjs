import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/genui.mjs <capture-dir>");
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
  page.setDefaultTimeout(7500);
  const button = (name) => page.getByRole("button", { name, exact: true });
  const click = (name) => button(name).click();
  const field = (name) => page.getByLabel(name, { exact: true });
  const capture = (name) =>
    page.screenshot({ path: `${dir}/1280x720-${name}.png` });
  async function save(label) {
    const pending = page.waitForEvent("download");
    await click("Save JSON");
    const path = `${dir}/${label}.json`;
    await (await pending).saveAs(path);
    return JSON.parse(await readFile(path, "utf8"));
  }
  async function open(path) {
    const chooser = page.waitForEvent("filechooser");
    await click("Open");
    await (await chooser).setFiles(path);
    await button("Open").waitFor();
  }
  async function startWalk() {
    await click("Generate clip");
    await field("Motion").selectOption("Walk cycle");
    await field("Left leg").selectOption("thigh.L");
    await field("Right leg").selectOption("thigh.R");
    await field("Left arm").selectOption("upper_arm.L");
    await field("Right arm").selectOption("upper_arm.R");
  }
  async function inspect(name) {
    await click("Preview motion");
    await page.locator(".generator canvas").waitFor();
    await page.waitForFunction(
      () =>
        document.querySelector(".generator input[type=range]")?.valueAsNumber >
        0,
    );
    await click("Pause motion");
    const time = field("Motion time");
    await time.press("Home");
    // The dialog previews through the shared still renderer, not a stage.
    const stage = page.getByLabel("Generated clip preview");
    await page.waitForFunction(() =>
      document
        .querySelector('[aria-label="Generated clip preview"]')
        ?.getAttribute("data-still") === "ready",
    );
    const before = await stage.screenshot();
    await time.press("PageUp");
    await time.press("PageUp");
    assert(Number(await time.inputValue()) > 0);
    await page.waitForFunction(() =>
      document
        .querySelector('[aria-label="Generated clip preview"]')
        ?.getAttribute("data-still") === "ready",
    );
    await page.waitForTimeout(300);
    assert(!before.equals(await stage.screenshot()));
    await capture(name);
  }
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").waitFor();
  await open("demo/orbit.json");
  const original = await save("before");
  await startWalk();
  await field("Left arm").selectOption("thigh.L");
  await click("Preview motion");
  assert.match(
    await page.locator(".generator [role=alert]").innerText(),
    /different joint/,
  );
  assert.equal(await button("Insert clip").count(), 0);
  await field("Left arm").selectOption("upper_arm.L");
  await click("Preview motion");
  await button("Insert clip").waitFor();
  await click("Cancel");
  assert.deepEqual(await save("cancel"), original);
  await click("Generate clip");
  await field("Torso").selectOption("chest");
  await field("Clip name").fill("Calm");
  await field("Duration (s)").fill("0");
  await click("Preview motion");
  await page.locator(".generator [role=alert]").waitFor();
  await field("Duration (s)").fill("2.5");
  await field("Torso tilt (°)").fill("8");
  await field("Y lift (rig units)").fill("6");
  await capture("breathing-form");
  await inspect("breathing-motion");
  await field("Easing").selectOption("Ease out");
  assert.equal(await button("Insert clip").count(), 0);
  await click("Preview motion");
  await click("Insert clip");
  const calm = await save("calm");
  const breath = calm.clips.at(-1);
  assert.equal(breath.name, "Calm");
  assert.equal(breath.duration_s, 2.5);
  const chest = breath.transform_tracks[0];
  assert.equal(chest.node, "chest");
  assert.equal(chest.translation[1].value.y, 6);
  assert.equal(chest.translation[1].interpolation.control2.x, 0.58);
  assert.equal(chest.rotation[1].value, (8 * Math.PI) / 180);
  assert.equal(await field("Clip").inputValue(), breath.id);
  await click("Undo");
  assert.deepEqual(await save("undo-breath"), original);
  await click("Redo");
  assert.deepEqual(await save("redo-breath"), calm);
  await startWalk();
  await field("Torso (optional)").selectOption("pelvis");
  await field("Arm offset from legs (%)").fill("40");
  await field("Leg swing (°)").fill("30");
  await field("Clip name").fill("Stride");
  await capture("walk-form");
  await inspect("walk-motion");
  await click("Insert clip");
  const both = await save("both");
  const walk = both.clips.at(-1);
  assert.equal(walk.name, "Stride");
  assert.equal(walk.transform_tracks.length, 5);
  const leg = walk.transform_tracks.find((track) => track.node === "thigh.L");
  assert(
    Math.abs(leg.rotation[0].value - leg.rotation[1].value - Math.PI / 3) <
      1e-10,
  );
  const arm = walk.transform_tracks.find(
    (track) => track.node === "upper_arm.L",
  );
  // Leg phase 50% + arm offset 40% puts the two extrema at 40% and 90%.
  assert.deepEqual(arm.rotation.map((key) => key.time_s), [0, 0.4, 0.9, 1]);
  assert.equal(await field("Clip").inputValue(), walk.id);
  assert.deepEqual(both.clips.slice(0, -1), calm.clips);
  // Simulate another client changing the revision while a modal preview is open.
  await startWalk();
  await click("Preview motion");
  await button("Insert clip").waitFor();
  await page
    .locator('[aria-label="Undo"]')
    .evaluate((button) => button.click());
  await page.locator("dialog.generator").waitFor({ state: "detached" });
  assert.deepEqual(await save("undo-walk"), calm);
  await click("Redo");
  assert.deepEqual(await save("redo-walk"), both);
  // The planted gait reuses the generator request fields; Orbit's legs end at a
  // shin, so only the validation and the refusal are reachable in this rig.
  await startWalk();
  await field("Gait").selectOption("Planted");
  await field("Support (%)").waitFor();
  await field("Support (%)").fill("10");
  await click("Preview motion");
  assert.match(
    await page.locator(".generator [role=alert]").innerText(),
    /Support must stay between 50% and 95%/,
  );
  await field("Support (%)").fill("70");
  await click("Preview motion");
  assert.match(
    await page.locator(".generator [role=alert]").innerText(),
    /two-link leg ending in an ankle/,
  );
  await field("Support (%)").fill("60");
  await field("Stride (rig units)").fill("0.5");
  await field("Speed (rig units/s)").fill("1");
  await click("Preview motion");
  assert.match(
    await page.locator(".generator [role=alert]").innerText(),
    /either a stride or a speed, not both/,
  );
  await capture("walk-gait-form");
  assert.equal(await button("Insert clip").count(), 0);
  await click("Cancel");
  await open("demo/orbit.json");
  assert.deepEqual(await save("original"), original);
  await open(`${dir}/both.json`);
  assert.deepEqual(await save("reopen"), both);
  assert.deepEqual(errors, []);
  console.log(
    "PASS Orbit breathing, walk ± torso, planted-gait validation, invalid bindings/range, cancel, motion, stale revision, undo/redo, export/reopen",
  );
} finally {
  await browser?.close();
  await server.close();
}
