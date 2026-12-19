import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { preview } from "vite";
const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/iksetup.mjs <capture-dir>");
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
  page.on("pageerror", (e) => errors.push(e.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const click = (name) => button(name).click();
  const toggle = () => page.locator(".constraintToggle").click();
  const form = page.locator(".ikSetup");
  const entry = page.locator(".modifier-stack");
  const field = (name) =>
    ["Start", "Tip", "Target"].includes(name)
      ? form.getByRole("combobox", { name, exact: true })
      : (name.startsWith("Enable ") ? entry : form).getByLabel(name, { exact: true });
  const capture = (name) =>
    page.screenshot({ path: `${dir}/1280x720-${name}.png` });
  async function save(label, format = "JSON") {
    const pending = page.waitForEvent("download");
    await click(`Save ${format}`);
    const path = `${dir}/${label}.${format.toLowerCase()}`;
    await (await pending).saveAs(path);
    return format === "JSON" ? JSON.parse(await readFile(path, "utf8")) : path;
  }
  const open = (path) => page.getByLabel("Project file").setInputFiles(path);
  // Measure the sampled final bone endpoint against the target's world origin,
  // not the unchanged local transforms in the exported document.
  async function distance() {
    return page.locator(".setupBones svg").evaluate((svg) => {
      const [, , tip, target] = svg.querySelectorAll("g > g");
      const path = tip.querySelector("path");
      const end = new DOMPoint(path.getBBox().width, 0).matrixTransform(
        path.getCTM(),
      );
      const goal = new DOMPoint().matrixTransform(target.getCTM());
      return Math.hypot(end.x - goal.x, end.y - goal.y);
    });
  }
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").waitFor();
  await click("New project");
  /** Place one joint under the selected parent with the mounted Setup control. */
  const placeJoint = async (x, y) => {
    const skeleton = page.locator(".skeletonEdit");
    await skeleton
      .getByRole("spinbutton", { name: "World X", exact: true })
      .fill(String(x));
    await skeleton
      .getByRole("spinbutton", { name: "World Y", exact: true })
      .fill(String(y));
    await click("Place joint");
  };
  await placeJoint(80, 0);
  await placeJoint(160, 0);
  await click("Root");
  await placeJoint(160, 80);
  for (const [name, value] of Object.entries({
    name: "Goal",
    x: "160",
    y: "80",
    length: "",
  }))
    await page.locator(`.skeletonEdit [name=${name}]`).fill(value);
  await click("Apply joint");
  await click("Joint 1");
  const blank = await save("scratch");
  assert((await distance()) > 5);
  await toggle();
  await click("Add IK");
  await field("Tip").selectOption("joint_3");
  assert(await button("Apply IK").isDisabled());
  assert.match(await form.innerText(), /Choose a tip/);
  await field("Tip").selectOption("joint_2");
  await field("Target").selectOption("joint_2");
  assert(await button("Apply IK").isDisabled());
  assert.match(await form.innerText(), /subtree/);
  await field("Target").selectOption("joint_3");
  await field("Name").fill("Reach");
  for (const [name, bad, good] of [
    ["Iterations", "1025", "64"],
    ["Tolerance", "0", "0.0001"],
    ["Blend", "-1", "1"],
  ]) {
    await field(name).fill(bad);
    await click("Apply IK");
    assert(await field(name).evaluate((el) => !el.validity.valid));
    await field(name).fill(good);
  }
  assert.deepEqual(await save("invalid"), blank);
  await field("Pole · world coordinates").check();
  await field("X").fill("80");
  await field("Y").fill("110");
  await capture("author");
  await click("Apply IK");
  await click("Reach");
  await button("Edit IK").waitFor();
  console.log("Endpoint error (px):", await distance());
  assert((await distance()) < 0.01);
  const solved = await save("solved");
  assert.deepEqual(solved.constraints, [
    {
      id: "ik_1",
      name: "Reach",
      enabled: true,
      blend: 1,
      kind: {
        kind: "ik",
        chain: ["joint_1", "joint_2"],
        target: "joint_3",
        iterations: 64,
        tolerance: 0.0001,
        pole: { x: 80, y: 110 },
      },
    },
  ]);
  assert.deepEqual(solved.skeleton, blank.skeleton);
  await capture("solved");
  await click("Undo");
  assert.deepEqual(await save("undo"), blank);
  await click("Redo");
  assert.deepEqual(await save("redo"), solved);
  await toggle();
  await click("Goal");
  assert(
    await page
      .locator('.skeletonEdit option[value="joint_2"]')
      .evaluate((el) => el.disabled),
  );
  await click("Joint 2");
  assert(
    await page
      .locator('.skeletonEdit option[value="root"]')
      .evaluate((el) => el.disabled),
  );
  await toggle();
  await click("Reach");
  await click("Edit IK");
  await field("Blend").fill("0.5");
  await field("Pole · world coordinates").uncheck();
  await click("Apply IK");
  const edited = await save("edited");
  assert.equal(edited.constraints[0].blend, 0.5);
  assert.equal(edited.constraints[0].kind.pole, null);
  await click("Reach");
  await click("Delete Reach");
  assert.deepEqual(await save("deleted"), blank);
  await click("Undo");
  assert.deepEqual(await save("restored"), edited);
  await click("Undo");
  const ron = await save("solved", "RON");
  await open(ron);
  await form.waitFor({ state: "hidden" });
  assert.deepEqual(await save("reopened"), solved);
  await open("../crates/schema/tests/fixtures/rig_v1.ron");
  await page
    .locator(".documentName")
    .filter({ hasText: "geometric_rig_v1" })
    .waitFor();
  const fixture = await save("fixture");
  await click("Setup");
  await toggle();
  await field("Enable Arm IK").uncheck();
  await field("Enable Target Offset").check();
  await capture("transform");
  const active = await save("transform");
  assert.deepEqual(
    active.constraints.map((c) => c.enabled),
    [false, true],
  );
  await field("Enable Target Offset").uncheck();
  const disabled = await save("disabled");
  assert.deepEqual(
    disabled.constraints,
    fixture.constraints.map((c) => ({ ...c, enabled: false })),
  );
  await field("Enable Arm IK").check();
  assert.deepEqual(await save("enabled"), fixture);
  for (const blocked of [true, false]) {
    await click("Animate");
    await click("Transfer clip");
    await page
      .getByLabel("Source project")
      .setInputFiles(`${dir}/disabled.json`);
    await page.getByLabel("New clip ID").fill("copy");
    await click("Preview transfer");
    if (blocked) {
      assert.match(
        await page.locator(".transfer [role=alert]").innerText(),
        /Target modifier “upper_ik” is enabled\. Choose Live or Suppress on this clip\./,
      );
      assert.equal(
        await page.getByLabel("Preview time").count(),
        0,
      );
      await capture("guard");
      await click("Cancel");
      await click("Setup");
      await toggle();
      await field("Enable Arm IK").uncheck();
    } else {
      await page.getByLabel("Preview time").waitFor();
      await click("Insert clip");
      assert.equal((await save("transfer")).clips.at(-1).id, "copy");
    }
  }
  // Use unequal links so the folded chain has a nonzero inner reach.
  const rig = structuredClone(blank);
  rig.schema_version = 2;
  rig.skeleton.nodes[2].length = null; // Measure the tip origin, not a further bone end.
  // Keep the goal outside the scaled subtree.
  rig.skeleton.nodes.push({ ...structuredClone(rig.skeleton.nodes[0]), id: "base", name: "Base" });
  rig.skeleton.nodes[0].parent = rig.skeleton.nodes[3].parent = "base";
  rig.constraints = [{ id: "reach", name: "Reach limits", enabled: true, blend: 1,
    kind: { kind: "two_bone_ik", root: "root", mid: "joint_1", tip: "joint_2", target: "joint_3", pole: null } }];
  const control = name => entry.getByLabel(name, { exact: true });
  async function load(doc) {
    await page.reload();
    await page.locator(".stage canvas").waitFor();
    await open({ name: "reach.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(doc)) });
    await page.locator(".documentName").filter({ hasText: doc.name }).waitFor();
    await click("Setup");
    await toggle();
    await click("Reach limits");
  }
  async function reach() {
    // Normalize by the target distance on screen to cancel stage zoom.
    return page.locator(".setupBones svg").evaluate((svg, x) => {
      const [root, , tip, goal] = [...svg.querySelectorAll("g > g")].map(g => new DOMPoint().matrixTransform(g.getCTM()));
      const distance = p => Math.hypot(p.x - root.x, p.y - root.y);
      return distance(tip) * x / distance(goal);
    }, rig.skeleton.nodes[3].local.translation.x);
  }
  for (const [label, key, x, rigid, scaled] of [
    ["Stretch", "stretch_limit", 200, 120, 150],
    ["Squash", "squash_limit", 10, 40, 30],
  ]) {
    rig.name = `${label} test`;
    for (const pose of ["rest", "local"]) {
      rig.skeleton.nodes[2][pose].translation.x = 40;
      rig.skeleton.nodes[3][pose].translation = { x, y: 0 };
    }
    await load(rig);
    const enable = control(`Limit ${label.toLowerCase()}`);
    const input = control(`${label} limit`);
    assert.equal(await enable.isChecked(), false);
    const before = await reach();
    assert(Math.abs(before - rigid) < 0.01, `${label} rigid: ${before}`);
    await enable.check();
    for (const invalid of label === "Squash" ? ["-1", "1.1"] : ["-1"]) {
      await input.fill(invalid);
      assert.equal(await input.getAttribute("aria-invalid"), "true");
      await input.press("Tab");
      assert.equal(await input.inputValue(), "0");
    }
    await input.fill("0.25");
    await input.press("Enter");
    const saved = await save(label);
    assert.equal(saved.constraints[0].kind[key], 0.25);
    const after = await reach();
    console.log(label, { before, after });
    assert(Math.abs(after - scaled) < 0.01);
    await capture(label);
    await click("Undo");
    assert.equal(await input.inputValue(), "0");
    await click("Redo");
    assert.equal(await input.inputValue(), "0.25");
    await load(saved);
    assert.equal(await input.inputValue(), "0.25");
    assert(Math.abs(await reach() - scaled) < 0.01);
    await enable.uncheck();
    assert.deepEqual((await save(`${label}-reset`)).constraints, rig.constraints);
    assert(Math.abs(await reach() - rigid) < 0.01);
  }
  // The solve runs in parent space unless the parent cannot be inverted.
  rig.constraints[0].kind.squash_limit = 0.25;
  for (const [y, expected] of [[2, 30], [0, 120]]) {
    rig.name = `Parent scale ${y}`;
    for (const pose of ["rest", "local"]) rig.skeleton.nodes[4][pose].scale.y = y;
    await load(rig);
    assert(Math.abs(await reach() - expected) < 0.01);
  }
  await page.reload();
  await page.locator(".documentName").filter({ hasText: "Orbit" }).waitFor();
  await click("Setup");
  await toggle();
  await control("Modifier type").selectOption("two_bone_ik");
  await click("Add modifier");
  await entry.locator(".ms-title").last().click();
  for (const label of ["Stretch", "Squash"]) {
    await control(`Limit ${label.toLowerCase()}`).check();
    const input = control(`${label} limit`);
    await input.fill("0.2");
    await input.press("Enter");
  }
  const orbit = (await save("orbit-limits")).constraints.at(-1).kind;
  assert.equal(orbit.stretch_limit, 0.2);
  assert.equal(orbit.squash_limit, 0.2);
  await capture("orbit-limits");
  assert.deepEqual(errors, []);
  console.log("IK setup OK");
} catch (error) {
  if (page) {
    console.error(await page.locator("footer").innerText());
    await page.screenshot({ path: `${dir}/failure.png` });
  }
  throw error;
} finally {
  await browser?.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
