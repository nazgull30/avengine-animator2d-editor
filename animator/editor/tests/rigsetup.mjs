import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { preview } from "vite";
import { Animator, initSync } from "../../crates/wasm/pkg/avengine_animator_wasm.js";
const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/rigsetup.mjs <capture-dir>");
await mkdir(dir, { recursive: true });
const server = await preview({
  preview: { host: "127.0.0.1", port: 0, open: false },
});
let browser, page;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  console.log(browser.version());
  page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const click = (name) => button(name).click();
  const input = (name) => page.locator(`.rigSetup [name="${name}"]`);
  const capture = (label) =>
    page.screenshot({ path: `${dir}/1280x720-${label}.png` });
  const save = async (label) => {
    const pending = page.waitForEvent("download");
    await click("Save JSON");
    const path = `${dir}/${label}.json`;
    await (await pending).saveAs(path);
    assert.match(await page.locator("footer").innerText(), /In memory/);
    return JSON.parse(await readFile(path, "utf8"));
  };
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").waitFor();
  const orbit = await save("orbit");
  await click("Setup");
  await click("Head");
  await click("Mirror rig X");
  const mirrored = await save("orbit-mirror");
  assert.notDeepEqual(mirrored.skeleton, orbit.skeleton);
  await capture("orbit-mirror");
  await click("Undo");
  assert.deepEqual(await save("orbit-undo"), orbit);
  await click("Redo");
  assert.deepEqual(await save("orbit-redo"), mirrored);
  await click("Mirror rig X");
  assert.deepEqual(await save("orbit-restored"), orbit);
  const rotationFlag = page.getByLabel("Inherit rotation", { exact: true });
  const scaleFlag = page.getByLabel("Inherit scale", { exact: true });
  await rotationFlag.uncheck();
  assert(await scaleFlag.isChecked());
  await click("Undo");
  assert(await rotationFlag.isChecked());
  assert(await button("Delete joint").isDisabled());
  assert.match(await page.locator(".rigSetup").innerText(), /slot/);
  await input("name").fill("Crown");
  await click("Apply joint");
  const renamed = await save("orbit-renamed");
  orbit.skeleton.nodes.find((n) => n.id === "head").name = "Crown";
  assert.deepEqual(renamed, orbit);
  await click("New project");
  await page.getByText("Untitled", { exact: true }).waitFor();
  await button("Add child").waitFor();
  assert.match(await page.locator("footer").innerText(), /Unsaved changes/);
  assert(await button("Delete joint").isDisabled());
  assert(await input("parent").isDisabled());
  await click("Add child");
  await Promise.all([
    page.waitForEvent("dialog").then((d) => d.dismiss()),
    click("New project"),
  ]);
  await button("Joint 1").waitFor();
  await Promise.all([
    page.waitForEvent("dialog").then((d) => d.accept()),
    click("New project"),
  ]);
  await button("Joint 1").waitFor({ state: "hidden" });
  assert.match(await page.locator("footer").innerText(), /Unsaved changes/);
  const blank = await save("blank");
  assert.deepEqual(blank.clips, []);
  assert.equal(blank.skeleton.nodes.length, 1);
  await click("Add child");
  await click("Undo");
  assert.equal(await input("name").inputValue(), "Root");
  await click("Redo");
  assert.equal(await input("name").inputValue(), "Joint 1");
  await input("name").fill("   ");
  await click("Apply joint");
  assert.equal(await input("name").evaluate((e) => e.validity.valid), false);
  for (const [field, value] of Object.entries({
    name: "Arm",
    x: "60",
    y: "45",
    angle: "30",
    length: "105",
    sx: "1.2",
    sy: "0.8",
  }))
    await input(field).fill(value);
  await input("rest").check();
  await click("Apply joint");
  await click("Add child");
  await input("name").fill("Hand");
  await click("Apply joint");
  await click("Arm");
  assert(await button("Delete joint").isDisabled());
  assert((await input("parent").locator("option:disabled").count()) === 2);
  await input("length").fill("-1");
  await click("Apply joint");
  assert.equal(await input("length").evaluate((e) => e.validity.valid), false);
  await input("length").fill("105");
  await input("y").fill("40");
  await click("Apply joint");
  await capture("hierarchy");
  await click("Hand");
  await input("parent").selectOption("root");
  await input("preserveWorld").uncheck(); // Legacy local-space workflow.
  await click("Apply joint");
  await click("Delete joint");
  assert.equal(await input("name").inputValue(), "Root");
  await click("Undo");
  await click("Hand");
  assert.equal(await input("parent").inputValue(), "root");
  await click("Undo");
  assert.equal(await input("parent").inputValue(), "joint_1");
  await click("Redo");
  assert.equal(await input("parent").inputValue(), "root");
  await click("Arm");
  await input("parent").selectOption("joint_2");
  await click("Apply joint");
  assert.equal(
    (await save("later-parent")).skeleton.nodes[1].parent,
    "joint_2",
  );
  await click("Undo");
  const rig = await save("rig");
  const arm = rig.skeleton.nodes[1];
  assert.equal(arm.id, "joint_1");
  assert.equal(arm.rest.translation.y, 45);
  assert.equal(arm.local.translation.y, 40);
  assert.equal(arm.length, 105);
  assert(Math.abs(arm.local.rotation_rad - Math.PI / 6) < 1e-6);
  assert(Math.abs(arm.local.scale.y - 0.8) < 1e-6);
  await page.getByLabel("Project file").setInputFiles(`${dir}/rig.json`);
  await page.locator(".rigSetup").waitFor({ state: "hidden" });
  assert.deepEqual(await save("reopened"), rig);
  await click("Arm");
  await click("New clip");
  await click("Create clip");
  const rotation = page.getByRole("spinbutton", { name: "Rotation" });
  await rotation.fill("90");
  await rotation.press("Enter");
  const keyed = await save("keyed");
  assert.equal(keyed.clips[0].transform_tracks[0].node, arm.id);
  await click("Setup");
  assert(await button("Delete joint").isDisabled());
  assert.match(await page.locator(".rigSetup").innerText(), /clip track/);
  assert(Math.abs(Number(await input("angle").inputValue()) - 30) < 0.001);
  await input("name").fill("Upper arm");
  await click("Apply joint");
  await page.locator(".stage").hover();
  await page.mouse.wheel(0, 500);
  await page.waitForFunction(
    () => parseFloat(document.querySelector(".toolbar code").textContent) < 400,
  );
  await capture("protected");
  const updated = await save("renamed");
  assert.deepEqual(updated.clips, keyed.clips);
  assert.equal(updated.skeleton.nodes[1].id, arm.id);
  await click("Animate");
  assert.equal(await rotation.inputValue(), "90");
  // Synthetic two-joint rig. The root's 20-unit +X bone becomes 40 units up.
  await click("New project");
  await button("Add child").waitFor();
  assert(await rotationFlag.isDisabled());
  assert(await scaleFlag.isDisabled());
  for (const [field, value] of Object.entries({ angle: 90, sx: 2, sy: 3, length: 20 }))
    await input(field).fill(String(value));
  await click("Apply joint");
  await click("Add child");
  await input("y").fill("5");
  await input("length").fill("10");
  await click("Apply joint");
  const axes = page.locator(".setupBones path");
  const close = (actual, expected) => assert(Math.abs(actual - expected) < 0.01, `${actual} != ${expected}`);
  async function frameRig() {
    await click("Fit");
    await page.locator(".stage").hover();
    const zoom = page.locator(".toolbar code");
    while (parseFloat(await zoom.innerText()) > 350) {
      const previous = await zoom.innerText();
      await page.mouse.wheel(0, 500);
      await page.waitForFunction((old) => document.querySelector(".toolbar code").innerText !== old, previous);
    }
  }
  async function vectors() {
    return axes.evaluateAll(paths => {
      const [a, b] = paths.map(p => p.getScreenCTM());
      return [b.e - a.e, b.f - a.f, ...paths.flatMap(p => {
        const m = p.getScreenCTM(), length = p.getBBox().width;
        return [length * m.a, length * m.b];
      })];
    });
  }
  async function pose(turn, stretch, verifyMirror = false) {
    assert.equal(await rotationFlag.isChecked(), turn);
    assert.equal(await scaleFlag.isChecked(), stretch);
    await axes.nth(1).waitFor();
    const [root, child] = await axes.evaluateAll((paths) => paths.map((path) => {
      const matrix = path.getScreenCTM();
      const length = path.getBBox().width;
      return { x: matrix.e, y: matrix.f, dx: length * matrix.a, dy: length * matrix.b };
    }));
    const unit = -root.dy / 40;
    assert(unit > 0);
    const x = stretch ? 40 : 20, y = stretch ? 15 : 5;
    close((child.x - root.x) / unit, turn ? -y : x);
    close((child.y - root.y) / unit, turn ? -x : -y);
    close(child.dx / unit, turn ? 0 : x / 2);
    close(child.dy / unit, turn ? -x / 2 : 0);
    // The Pixi hit target must coincide with the visible SVG bone origin.
    await click("Root");
    await page.mouse.click(child.x, child.y);
    await page.waitForFunction(() => document.querySelector('.rigSetup [name="name"]')?.value === "Joint 1");
    await capture(`inherit-${turn}-${stretch}`);
    if (verifyMirror) {
      const label = `mirror-${turn}-${stretch}`;
      const original = await save(label);
      const before = await vectors();
      for (const [component, axis] of ["X", "Y"].entries()) {
        await click(`Mirror rig ${axis}`);
        (await vectors()).forEach((value, i) => close(value, before[i] * (i % 2 === component ? -1 : 1)));
        await click(`Mirror rig ${axis}`);
        assert.deepEqual(await save(`${label}-${axis}`), original);
      }
    }
  }
  await frameRig();
  await pose(true, true, true);
  await rotationFlag.uncheck();
  await pose(false, true, true);
  await scaleFlag.uncheck();
  await pose(false, false, true);
  await rotationFlag.check();
  await pose(true, false);
  await click("Undo");
  await pose(false, false);
  await click("Redo");
  await pose(true, false, true);
  const flagged = await save("inheritance");
  const child = flagged.skeleton.nodes[1];
  assert.equal(child.inherit_scale, false);
  assert.equal(child.inherit_rotation, undefined);
  await page.getByLabel("Project file").setInputFiles(`${dir}/inheritance.json`);
  await page.locator(".rigSetup").waitFor({ state: "hidden" });
  await click("Setup");
  await click(child.name);
  await frameRig();
  await pose(true, false);
  await click("Animate");
  await click("New clip");
  await click("Create clip");
  await click("Fit");
  const handle = page.locator(`.poseHandle.joint[data-node="${child.id}"]`);
  const center = () => handle.evaluate((el) => {
    const { e, f } = el.getScreenCTM();
    return { x: e, y: f };
  });
  async function drag(blocked = false) {
    assert.equal(await handle.getAttribute("aria-disabled"), String(blocked));
    const start = await center();
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 24, start.y + 12, { steps: 4 });
    await page.mouse.up();
    const end = await center();
    assert(Math.abs(end.x - start.x - (blocked ? 0 : 24)) < 1 &&
      Math.abs(end.y - start.y - (blocked ? 0 : 12)) < 1, JSON.stringify({ start, end }));
  }
  await drag();
  await click("Undo");
  await click("Setup");
  await click(child.name);
  await scaleFlag.check();
  await click("Mirror rig X");
  await click("Animate");
  await click("Fit");
  await drag();
  await click("Undo");
  await click("Setup");
  await click("Root");
  await input("sy").fill("0");
  await click("Apply joint");
  await click(child.name);
  await click("Animate");
  await click("Fit");
  const singular = await save("singular");
  await drag(true);
  assert.deepEqual(await save("singular-blocked"), singular);
  // Only the old parent is keyed. Sample saved documents with the production runtime.
  const fixture = structuredClone(keyed);
  const [, shoulder, hand] = fixture.skeleton.nodes;
  hand.parent = shoulder.id;
  fixture.skeleton.nodes.push({ ...structuredClone(shoulder), id: "skew", name: "Skew",
    local: { ...shoulder.local, rotation_rad: -0.3 } });
  const times = [0, 0.5, 1];
  fixture.clips[0].transform_tracks[0].rotation = times.map(time_s => ({
    time_s, value: time_s * 1.5, interpolation: { mode: "linear" },
  }));
  initSync({ module: await readFile(new URL("../../crates/wasm/pkg/avengine_animator_wasm_bg.wasm", import.meta.url)) });
  function positions(doc) {
    const runtime = new Animator();
    try {
      assert(JSON.parse(runtime.load_json(JSON.stringify(doc))).ok);
      return [null, ...times].map(time => {
        const { sample } = JSON.parse(runtime.sample_json(JSON.stringify({
          clip: time === null ? null : doc.clips[0].id, time_s: time ?? 0,
          pose: null, skin: doc.default_skin,
        })));
        const { tx, ty } = sample.nodes.find(n => n.id === hand.id).world;
        return [tx, ty];
      });
    } finally {
      runtime.free();
    }
  }
  const project = page.getByLabel("Project file");
  await project.setInputFiles({ name: "ancestor.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(fixture)) });
  await button("Skew").first().waitFor();
  await click("Setup");
  await click("Arm");
  const before = await save("ancestor");
  const reference = positions(before);
  assert.notDeepEqual(reference[1], reference[2]);
  function verify(label, doc) {
    const actual = positions(doc);
    const error = Math.max(...actual.map(([x, y], i) => Math.hypot(x - reference[i][0], y - reference[i][1])));
    console.log(label, actual, "max world error", error);
    assert(error < 1e-9);
  }
  const descendant = input("parent").locator(`option[value="${hand.id}"]`);
  assert(await descendant.isDisabled());
  // Even a forced submission must not bypass the cycle check.
  await descendant.evaluate(option => { option.disabled = false; option.selected = true; });
  await click("Apply joint");
  assert.match(await page.locator("footer").innerText(), /outside this branch/);
  assert.deepEqual(await save("cycle-refused"), before);
  await click("Hand");
  await input("parent").selectOption("skew");
  await click("Apply joint");
  assert.match(await page.locator("footer").innerText(), /shear.*uniformly scaled/i);
  assert.deepEqual(await save("shear-refused"), before);
  await input("parent").selectOption("root");
  await input("name").fill("Renamed");
  await click("Apply joint");
  assert.match(await page.locator("footer").innerText(), /original parent first/);
  assert.deepEqual(await save("mixed-refused"), before);
  await input("name").fill(hand.name);
  await click("Apply joint");
  const moved = await save("moved");
  assert.equal(moved.skeleton.nodes[2].parent, "root");
  assert(moved.clips[0].transform_tracks.some(track => track.node === hand.id));
  verify("reparent", moved);
  await click("Undo");
  const undone = await save("moved-undo");
  assert.deepEqual(undone, before);
  verify("undo", undone);
  await click("Redo");
  const redone = await save("moved-redo");
  assert.deepEqual(redone, moved);
  verify("redo", redone);
  await project.setInputFiles(`${dir}/moved.json`);
  await page.locator(".rigSetup").waitFor({ state: "hidden" });
  const reopened = await save("moved-reopened");
  assert.equal(reopened.skeleton.nodes[2].parent, "root");
  verify("reload", reopened);
  assert.deepEqual(errors, []);
  console.log("rig setup OK");
} catch (e) {
  if (page) {
    console.error(await page.locator("footer").innerText());
    await page.screenshot({ path: `${dir}/failure.png` });
  }
  throw e;
} finally {
  await browser?.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
