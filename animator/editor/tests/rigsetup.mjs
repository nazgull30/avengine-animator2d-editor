// Chromium coverage for the Setup skeleton panel: placement, inheritance,
// mirroring, reparenting, refusals and the world-pose rules they preserve.
//
//   npm --prefix animator/editor run build
//   NODE_PATH=/tmp/pw166/node_modules node tests/rigsetup.mjs <capture-dir>
//
// The panel builds the same canonical document commands the standalone server
// writes, so placing, mirroring and reparenting are each one revision and one
// undo step. Every check reads the saved document or the sampled runtime back;
// screenshots land in the capture directory.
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
  const panel = page.locator(".skeletonEdit");
  /** Select a joint from the hierarchy; some names repeat in other panels. */
  const select = (name) => page.locator(".tree button", { hasText: name }).first().click();
  const input = (name) => page.locator(`.skeletonEdit [name="${name}"]`);
  const capture = (label) =>
    page.screenshot({ path: `${dir}/1280x720-${label}.png` });
  /** Normalize the float noise a keep-world reparent leaves in a saved doc. */
  const rounded = (value) =>
    typeof value === "number"
      ? Number(value.toFixed(9))
      : Array.isArray(value)
        ? value.map(rounded)
        : value && typeof value === "object"
          ? Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, rounded(entry)]))
          : value;
  /** Two frames, so the stage has repainted its published camera. */
  const settle = () =>
    page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
  /** World matrix of every node, composed exactly like the runtime composes it. */
  function worlds(nodes) {
    const byId = new Map(nodes.map((node) => [node.id, node]));
    const out = new Map();
    const solve = (node) => {
      const known = out.get(node.id);
      if (known) return known;
      const local = node.local;
      const cos = Math.cos(local.rotation_rad);
      const sin = Math.sin(local.rotation_rad);
      const own = {
        m11: cos * local.scale.x,
        m12: -sin * local.scale.y,
        m21: sin * local.scale.x,
        m22: cos * local.scale.y,
        tx: local.translation.x,
        ty: local.translation.y,
      };
      const parent = node.parent === null ? undefined : byId.get(node.parent);
      const world = parent
        ? (() => {
            const p = solve(parent);
            return {
              m11: p.m11 * own.m11 + p.m12 * own.m21,
              m12: p.m11 * own.m12 + p.m12 * own.m22,
              m21: p.m21 * own.m11 + p.m22 * own.m21,
              m22: p.m21 * own.m12 + p.m22 * own.m22,
              tx: p.m11 * own.tx + p.m12 * own.ty + p.tx,
              ty: p.m21 * own.tx + p.m22 * own.ty + p.ty,
            };
          })()
        : own;
      out.set(node.id, world);
      return world;
    };
    for (const node of nodes) solve(node);
    return out;
  }
  /** The camera the stage published for the frame it drew. */
  const stageView = async () => {
    await settle();
    const raw = await page.locator(".webgpuStage").getAttribute("data-view");
    assert(raw, "the stage publishes the camera it drew with");
    return JSON.parse(raw);
  };
  /** Labels and selectors that overflow their label or leave the panel. */
  const clippedControls = () =>
    panel.evaluate((root) => {
      const edge = root.getBoundingClientRect();
      return [...root.querySelectorAll("label, select")]
        .filter((element) => {
          const box = element.getBoundingClientRect();
          if (box.right > edge.right + 1 || box.left < edge.left - 1) return true;
          const text = [...element.childNodes].find((node) => node.nodeType === 3);
          if (!text) return element.scrollWidth > element.clientWidth + 1;
          const range = document.createRange();
          range.selectNodeContents(text);
          return range.getBoundingClientRect().width > box.width + 1;
        })
        .map((element) => element.getAttribute("name") ?? element.tagName);
    });
  const save = async (label) => {
    const pending = page.waitForEvent("download");
    await click("Save JSON");
    const path = `${dir}/${label}.json`;
    await (await pending).saveAs(path);
    assert.match(await page.locator("footer").innerText(), /In memory/);
    return JSON.parse(await readFile(path, "utf8"));
  };
  /** Mirror the whole base pose across one axis, as the panel offers it. */
  const mirror = async (axis) => {
    await panel.getByRole("combobox", { name: "Axis", exact: true }).selectOption(axis);
    await panel.getByRole("combobox", { name: "Scope", exact: true }).selectOption("rig");
    await click("Mirror");
  };
  /** Place a joint under the selected parent at one world point. */
  const place = async (x, y) => {
    await panel.getByRole("spinbutton", { name: "World X", exact: true }).fill(String(x));
    await panel.getByRole("spinbutton", { name: "World Y", exact: true }).fill(String(y));
    await click("Place joint");
  };
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").waitFor();
  const orbit = await save("orbit");
  await click("Setup");
  await click("Head");
  for (const axis of ["x", "y"]) {
    await mirror(axis);
    const mirrored = await save(`orbit-mirror-${axis}`);
    assert.notDeepEqual(mirrored.skeleton, orbit.skeleton, `whole-rig mirror ${axis} reflects the base pose`);
    assert.deepEqual(mirrored.clips, orbit.clips, "a mirror leaves clip keys untouched");
    assert.deepEqual(
      mirrored.skeleton.nodes.map((node) => node.rest),
      orbit.skeleton.nodes.map((node) => node.rest),
      "the default rest policy keeps every bind transform",
    );
    await capture(`orbit-mirror-${axis}`);
    await click("Undo");
    assert.deepEqual(await save(`orbit-undo-${axis}`), orbit);
    await click("Redo");
    assert.deepEqual(await save(`orbit-redo-${axis}`), mirrored);
    await mirror(axis);
    assert.deepEqual(await save(`orbit-restored-${axis}`), orbit);
  }

  // The whole rig reflects about Y, the user camera survives the mirror, and an
  // explicit Fit frames it: no automatic refit may replace a hand-set view.
  await page.getByRole("button", { name: "Zoom in", exact: true }).click();
  const userView = await stageView();
  await mirror("y");
  const reflected = await save("orbit-mirror-y");
  const beforeWorlds = worlds(orbit.skeleton.nodes);
  const afterWorlds = worlds(reflected.skeleton.nodes);
  for (const node of orbit.skeleton.nodes) {
    const before = beforeWorlds.get(node.id);
    const after = afterWorlds.get(node.id);
    assert.ok(before, `${node.id} has a world before the mirror`);
    assert.ok(after, `${node.id} survives the mirror`);
    const near = (actual, expected) =>
      assert.ok(
        Math.abs(actual - expected) <= 1e-6,
        `${node.id} reflected: ${actual} is ${Math.abs(actual - expected)} away from ${expected}`,
      );
    near(after.tx, before.tx);
    near(after.ty, -before.ty);
    near(after.m11, before.m11);
    near(after.m12, before.m12);
    near(after.m21, -before.m21);
    near(after.m22, -before.m22);
  }
  const mirroredView = await stageView();
  assert.deepEqual(mirroredView, userView, "a mirror leaves the user camera where it was");
  await capture("orbit-mirror-y-user-camera");
  await click("Fit");
  const fittedView = await stageView();
  assert.notDeepEqual(fittedView, userView, "Fit is the explicit camera request");
  assert.deepEqual(await clippedControls(), [], "no skeleton control is clipped");
  await capture("orbit-mirror-y-fit");
  await click("Undo");
  assert.deepEqual(await save("orbit-mirror-y-undo"), orbit);
  const rotationFlag = page.getByLabel("Inherit rotation", { exact: true });
  const scaleFlag = page.getByLabel("Inherit scale", { exact: true });
  await rotationFlag.uncheck();
  assert(await scaleFlag.isChecked());
  await click("Undo");
  assert(await rotationFlag.isChecked());
  assert.match(await panel.innerText(), /Slot/);
  await input("name").fill("Crown");
  await click("Apply joint");
  const renamed = await save("orbit-renamed");
  orbit.skeleton.nodes.find((n) => n.id === "head").name = "Crown";
  assert.deepEqual(renamed, orbit);
  await click("New project");
  await page.getByText("Untitled", { exact: true }).waitFor();
  await button("Place on stage").waitFor();
  assert.match(await page.locator("footer").innerText(), /Unsaved changes/);
  await place(0, 5);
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
  await place(0, 5);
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
  await input("bindRest").check();
  await click("Apply joint");
  await click("Arm");
  await place(80, 60);
  await input("name").fill("Hand");
  await input("length").fill("20");
  await click("Apply joint");
  await click("Arm");
  assert((await input("parent").locator("option:disabled").count()) >= 1);
  await input("length").fill("-1");
  await click("Apply joint");
  assert.equal(await input("length").evaluate((e) => e.validity.valid), false);
  await input("length").fill("105");
  await input("y").fill("40");
  await click("Apply joint");
  await capture("hierarchy");
  // Safe deletion: one safe leaf, one explicit confirmation, one undo step.
  // A locked joint and a joint with children refuse before the command runs.
  await click("Hand");
  const beforeDelete = await save("delete-before");
  assert.equal(await button("Delete joint").isDisabled(), false);
  await click("Delete joint");
  await panel
    .getByText("Delete this joint? The parent stays selected and Undo restores it.", { exact: true })
    .waitFor();
  await capture("delete-confirmation");
  await click("Confirm delete");
  const deleted = await save("delete-leaf");
  assert.equal(deleted.skeleton.nodes.some((node) => node.id === "joint_2"), false);
  assert.equal(await input("name").inputValue(), "Arm");
  await click("Undo");
  assert.deepEqual(rounded(await save("delete-undo")), rounded(beforeDelete));
  await click("Arm");
  assert.equal(await button("Delete joint").isDisabled(), true);
  assert.match(await panel.innerText(), /Move or delete child joints first/);
  await select("Root");
  assert.equal(await button("Delete joint").isDisabled(), true);
  assert.match(await panel.innerText(), /Root joints cannot be deleted/);
  await click("Hand");
  await click("Lock joint");
  assert.equal(await button("Delete joint").isDisabled(), true);
  assert.match(await panel.innerText(), /Unlock this joint before deleting it/);
  await click("Unlock joint");
  assert.equal(await button("Delete joint").isDisabled(), false);
  await click("Hand");
  await input("parent").selectOption("root");
  await input("keepChildren").uncheck(); // Legacy local-space workflow.
  await click("Apply joint");
  await click("Undo");
  await click("Hand");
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
  await panel.waitFor({ state: "hidden" });
  assert.deepEqual(rounded(await save("reopened")), rounded(rig));
  await click("Arm");
  await click("New clip");
  await click("Create clip");
  const rotation = page.getByRole("spinbutton", { name: "Rotation" });
  await rotation.fill("90");
  await rotation.press("Enter");
  const keyed = await save("keyed");
  assert.equal(keyed.clips[0].transform_tracks[0].node, arm.id);
  await click("Setup");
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
  await button("Place on stage").waitFor();
  assert(await rotationFlag.isDisabled());
  assert(await scaleFlag.isDisabled());
  for (const [field, value] of Object.entries({ angle: 90, sx: 2, sy: 3, length: 20 }))
    await input(field).fill(String(value));
  await click("Apply joint");
  // World (-15, 40) is local (20, 5) inside the rotated, stretched root frame:
  // the child sits at the root tip and five units off the axis.
  await click("Root");
  await place(-15, 40);
  await input("angle").fill("0");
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
    // The stage hit target must coincide with the visible SVG bone origin.
    await click("Root");
    await page.mouse.click(child.x, child.y);
    await page.waitForFunction(() => document.querySelector('.skeletonEdit [name="name"]')?.value === "Joint 1");
    await capture(`inherit-${turn}-${stretch}`);
    if (verifyMirror) {
      const label = `mirror-${turn}-${stretch}`;
      const original = await save(label);
      const before = await vectors();
      for (const [component, axis] of ["x", "y"].entries()) {
        await mirror(axis);
        (await vectors()).forEach((value, i) => close(value, before[i] * (i % 2 === component ? -1 : 1)));
        await mirror(axis);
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
  await panel.waitFor({ state: "hidden" });
  await click("Setup");
  await select(child.name);
  await frameRig();
  await pose(true, false);
  // The live pose gizmo is not mounted in this build, so the stage drag of a
  // child through a mirrored parent has no handle to drive; the singular-frame
  // rule is still checked on the document instead.
  await click("Setup");
  await click("Root");
  await input("sy").fill("0");
  await click("Apply joint");
  const singular = await save("singular");
  assert.equal(singular.skeleton.nodes[0].local.scale.y, 0);
  // Only the old parent is keyed. Sample saved documents with the production runtime.
  const fixture = structuredClone(keyed);
  const [, shoulder, hand] = fixture.skeleton.nodes;
  // A non-uniform shoulder scale would make the hand's world frame sheared,
  // which a keep-world reparent to the root cannot represent.
  shoulder.rest = { ...shoulder.rest, scale: { x: 1, y: 1 } };
  shoulder.local = { ...shoulder.local, scale: { x: 1, y: 1 } };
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
  // Arm already sits under the root, so a rename plus a real parent change is
  // the mixed edit the panel asks the user to apply separately.
  await input("parent").selectOption("skew");
  await input("name").fill("Renamed");
  await click("Apply joint");
  assert.match(await page.locator("footer").innerText(), /separately/i);
  assert.deepEqual(await save("mixed-refused"), before);
  await input("name").fill("Arm");
  await input("parent").selectOption("root");
  await select(hand.name);
  await input("parent").selectOption("root");
  await click("Apply joint");
  assert.deepEqual(await page.locator("[role=alert]").allInnerTexts(), [], "the reparent applies without a refusal");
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
  await panel.waitFor({ state: "hidden" });
  const reopened = await save("moved-reopened");
  assert.equal(reopened.skeleton.nodes[2].parent, "root");
  verify("reload", reopened);
  // A singular new parent frame refuses the keep-world move and changes nothing.
  await click("Setup");
  await select("Skew");
  await input("sy").fill("0");
  await click("Apply joint");
  const singularParent = await save("singular-parent");
  await select(hand.name);
  await input("parent").selectOption("skew");
  await click("Apply joint");
  assert.match(await page.locator("footer").innerText(), /singular|shear/i);
  assert.deepEqual(await save("singular-refused"), singularParent);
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
