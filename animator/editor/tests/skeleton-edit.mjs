// Chromium acceptance for manual skeleton editing in Setup.
//
//   npm --prefix animator/editor run build
//   NODE_PATH=/tmp/pw166/node_modules node tests/skeleton-edit.mjs <capture-dir>
//
// The check drives the shipped panel against the committed synthetic
// `tests/fixtures/textured` rig, extended in the capture directory with one
// extra part so a bound part can change. It covers the five shared commands the
// panel owns and the lock that guards them:
//
//   1. a joint placed at typed world coordinates lands in the parent frame and
//      binds its rest pose where it is drawn;
//   2. a joint placed by clicking the armed stage adds one joint under the
//      selected parent;
//   3. chain parenting keeps the visible world pose and undoes as one step;
//   4. mirroring the base pose leaves the clip keys and the rest pose as they
//      were, and the `local` rest policy re-binds them;
//   5. binding a part and moving an attachment pivot each edit exactly one
//      record;
//   6. a locked joint disables placement and edits, lists itself and unlocks
//      again.
//
// Every step reads back the saved document, so an assertion cannot pass on a
// panel that merely looked right. Screenshots of the English panel, the Russian
// panel, a placed joint and the locked state stay in the capture directory.

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/skeleton-edit.mjs <capture-dir>");
await mkdir(dir, { recursive: true });

const fixture = JSON.parse(await readFile("tests/fixtures/textured/rig.json", "utf8"));
// A second part in the arm slot, sharing the head asset so no image is needed.
const rig = structuredClone(fixture);
// The two-bone entry pins Forearm as its tip, and the document validates that
// shape even while the entry is disabled, so a reparent check needs it gone.
rig.constraints = rig.constraints.filter((entry) => entry.kind.kind !== "two_bone_ik");
const armSlot = rig.skins[0].slots.find((entry) => entry.slot === "arm_slot");
armSlot.attachments.push({
  ...structuredClone(armSlot.attachments[0]),
  id: "head_alt",
  name: "Head Alternate",
  pivot: { offset: { x: 0, y: 0 }, rotation_rad: 0 },
});

const near = (actual, expected, tolerance = 1e-6) =>
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${actual} is ${Math.abs(actual - expected)} away from ${expected}`,
  );
const same = (actual, expected, tolerance = 1e-6) => {
  near(actual.x, expected.x, tolerance);
  near(actual.y, expected.y, tolerance);
};

/** World pose of every node, composed exactly like the runtime composes it. */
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

const server = await preview({ preview: { host: "127.0.0.1", port: 0, open: false } });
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
  const panel = page.locator(".skeletonEdit");
  const stage = page.locator(".stage canvas");
  const settle = () =>
    page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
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

  let saved = 0;
  async function save() {
    const pending = page.waitForEvent("download");
    await button("Save JSON").click();
    const file = join(dir, `document-${(saved += 1)}.json`);
    await (await pending).saveAs(file);
    return JSON.parse(await readFile(file, "utf8"));
  }
  const node = (doc, id) => doc.skeleton.nodes.find((entry) => entry.id === id);
  const chooseJoint = async (name) => {
    await page.locator(".tree button", { hasText: name }).first().click();
    await settle();
  };
  const open = async () => {
    const chooser = page.waitForEvent("filechooser");
    await button("Open").click();
    await (await chooser).setFiles(join(dir, "rig.json"));
    await stage.waitFor();
    await settle();
  };

  await writeFile(join(dir, "rig.json"), JSON.stringify(rig));
  const wasm = page.waitForResponse((response) => response.url().endsWith(".wasm"));
  await page.goto(server.resolvedUrls.local[0]);
  assert((await wasm).ok());
  await stage.waitFor();
  await open();
  await button("Setup").click();
  await chooseJoint("Arm");
  await panel.waitFor();

  // The panel ships both editions and starts in English.
  for (const heading of ["Place joint", "Joint", "Mirror", "Binding and pivot", "Locks"]) {
    await panel.getByRole("heading", { name: heading, exact: true }).waitFor();
  }
  assert.equal(await page.evaluate(() => document.documentElement.dataset.helpLanguage), "en");
  await page.screenshot({ path: join(dir, "01-skeleton-en.png"), fullPage: false });
  await panel.screenshot({ path: join(dir, "01-panel-en.png") });
  assert.deepEqual(await clippedControls(), [], "no skeleton control is clipped in English");

  // 1. Typed world placement under an unconstrained parent.
  await chooseJoint("IK Target");
  const before = await save();
  // IK Target has no constraint of its own, so its world pose is the plain
  // composition of its ancestors and the panel's placement frame is readable.
  const parentWorld = worlds(before.skeleton.nodes).get("ik_target");
  await panel.getByRole("spinbutton", { name: "World X", exact: true }).fill("3");
  await panel.getByRole("spinbutton", { name: "World Y", exact: true }).fill("1");
  await button("Place joint").click();
  await settle();
  const placed = await save();
  assert.equal(placed.skeleton.nodes.length, before.skeleton.nodes.length + 1);
  const newJoint = placed.skeleton.nodes.find(
    (entry) => !before.skeleton.nodes.some((other) => other.id === entry.id),
  );
  assert.equal(newJoint.parent, "ik_target");
  assert.deepEqual(newJoint.rest, newJoint.local, "a placed joint binds where it is drawn");
  const determinant =
    parentWorld.m11 * parentWorld.m22 - parentWorld.m12 * parentWorld.m21;
  const inverse = {
    m11: parentWorld.m22 / determinant,
    m12: -parentWorld.m12 / determinant,
    m21: -parentWorld.m21 / determinant,
    m22: parentWorld.m11 / determinant,
    tx: (parentWorld.m12 * parentWorld.ty - parentWorld.m22 * parentWorld.tx) / determinant,
    ty: (parentWorld.m21 * parentWorld.tx - parentWorld.m11 * parentWorld.ty) / determinant,
  };
  same(newJoint.local.translation, {
    x: inverse.m11 * 3 + inverse.m12 * 1 + inverse.tx,
    y: inverse.m21 * 3 + inverse.m22 * 1 + inverse.ty,
  });
  near(newJoint.length, Math.hypot(newJoint.local.translation.x, newJoint.local.translation.y));
  near(newJoint.local.rotation_rad, Math.atan2(newJoint.local.translation.y, newJoint.local.translation.x));
  same(newJoint.local.scale, { x: 1, y: 1 });
  // Its drawn tip returns to the typed world point through the parent frame.
  same(
    {
      x:
        parentWorld.m11 * newJoint.local.translation.x +
        parentWorld.m12 * newJoint.local.translation.y +
        parentWorld.tx,
      y:
        parentWorld.m21 * newJoint.local.translation.x +
        parentWorld.m22 * newJoint.local.translation.y +
        parentWorld.ty,
    },
    { x: 3, y: 1 },
  );

  // 2. A stage click places a second joint under the same parent.
  await chooseJoint("IK Target");
  await button("Place on stage").click();
  assert.equal(await page.locator(".webgpuStage").getAttribute("data-placing"), "1");
  const box = await stage.boundingBox();
  await page.mouse.click(box.x + box.width * 0.62, box.y + box.height * 0.36);
  await settle();
  const clicked = await save();
  assert.equal(clicked.skeleton.nodes.length, placed.skeleton.nodes.length + 1);
  const clickedJoint = clicked.skeleton.nodes.find(
    (entry) => !placed.skeleton.nodes.some((other) => other.id === entry.id),
  );
  assert.equal(clickedJoint.parent, "ik_target");
  assert.ok(clickedJoint.length > 0, "the stage click produced a bone with length");
  assert.deepEqual(clickedJoint.rest, clickedJoint.local);
  await page.screenshot({ path: join(dir, "02-placed-joint.png") });

  // 2b. An emptied length clears the bone instead of keeping the old value.
  await panel.getByRole("spinbutton", { name: "Length", exact: true }).fill("");
  await button("Apply joint").click();
  await settle();
  assert.equal(
    node(await save(), clickedJoint.id).length,
    null,
    "an empty length field clears the length",
  );
  await page.keyboard.press("Control+z");
  await settle();
  assert.equal(node(await save(), clickedJoint.id).length, clickedJoint.length);

  // Arm's legacy IK chain keeps its own parent mandatory.
  await chooseJoint("Arm");
  assert.equal(
    await panel
      .getByRole("combobox", { name: "Parent", exact: true })
      .locator('option[value="root"]')
      .isDisabled(),
    true,
    "a parent that breaks the IK chain stays disabled",
  );
  // 3. Chain parenting keeps the world pose and undoes as one step. Arm sits in
  // an IK chain and IK Target inside it, so both refuse every reparent; Forearm
  // is outside both and moves freely.
  await chooseJoint("Forearm");
  await panel.getByRole("combobox", { name: "Parent", exact: true }).selectOption("root");
  await button("Apply joint").click();
  await settle();
  const reparented = await save();
  assert.equal(node(reparented, "forearm").parent, "root");
  const worldBefore = worlds(before.skeleton.nodes).get("forearm");
  const worldAfter = worlds(reparented.skeleton.nodes).get("forearm");
  same({ x: worldAfter.tx, y: worldAfter.ty }, { x: worldBefore.tx, y: worldBefore.ty });
  near(worldAfter.m11, worldBefore.m11);
  near(worldAfter.m21, worldBefore.m21);
  await page.keyboard.press("Control+z");
  await settle();
  assert.equal(node(await save(), "forearm").parent, "arm");

  // 4. Mirroring rewrites the root and leaves the clip and rest pose alone.
  await chooseJoint("Arm");
  await panel.getByRole("combobox", { name: "Scope", exact: true }).selectOption("rig");
  await button("Mirror").click();
  await settle();
  const mirrored = await save();
  near(node(mirrored, "root").local.translation.x, -before.skeleton.nodes[0].local.translation.x);
  assert.deepEqual(node(mirrored, "root").rest, before.skeleton.nodes[0].rest);
  assert.deepEqual(mirrored.clips, before.clips, "a mirror leaves clip keys untouched");
  await page.keyboard.press("Control+z");
  await settle();
  assert.deepEqual(node(await save(), "root").local, before.skeleton.nodes[0].local);
  // The `local` bind policy re-binds the mirrored pose instead of keeping it.
  await panel.getByRole("combobox", { name: "Bind pose", exact: true }).selectOption("local");
  await button("Mirror").click();
  await settle();
  const rebound = await save();
  assert.deepEqual(node(rebound, "root").rest, node(rebound, "root").local);
  await page.keyboard.press("Control+z");
  await settle();

  // 5. Binding a part writes only `default_attachment`.
  await chooseJoint("Arm");
  await panel.getByRole("combobox", { name: "Part", exact: true }).selectOption("head_alt");
  await button("Bind part").click();
  await settle();
  const bound = await save();
  assert.equal(bound.slots.find((slot) => slot.id === "arm_slot").default_attachment, "head_alt");
  assert.deepEqual(
    bound.skins[0].slots.find((entry) => entry.slot === "arm_slot").attachments.map((a) => a.id),
    ["head_image", "head_alt"],
  );
  await page.keyboard.press("Control+z");
  await settle();
  assert.equal(
    (await save()).slots.find((slot) => slot.id === "arm_slot").default_attachment,
    "head_image",
  );

  // A moved pivot touches one attachment and nothing else.
  await chooseJoint("Arm");
  const prePivot = await save();
  await panel.getByRole("spinbutton", { name: "Pivot X", exact: true }).fill("0.4");
  await panel.getByRole("spinbutton", { name: "Pivot Y", exact: true }).fill("0.1");
  await panel.getByRole("spinbutton", { name: "Pivot rotation °", exact: true }).fill("15");
  await button("Apply pivot").click();
  await settle();
  const pivoted = await save();
  const pivotedAttachment = pivoted.skins[0].slots
    .find((entry) => entry.slot === "arm_slot")
    .attachments.find((entry) => entry.id === "head_image");
  same(pivotedAttachment.pivot.offset, { x: 0.4, y: 0.1 });
  near(pivotedAttachment.pivot.rotation_rad, (15 * Math.PI) / 180);
  assert.deepEqual(pivoted.skeleton, prePivot.skeleton, "a pivot edit leaves the rig untouched");
  await page.keyboard.press("Control+z");
  await settle();
  same(
    (await save()).skins[0].slots
      .find((entry) => entry.slot === "arm_slot")
      .attachments[0].pivot.offset,
    { x: 0.2, y: 0 },
  );

  // 6. A lock protects the joint, its additions and its edits.
  await chooseJoint("Arm");
  await button("Lock joint").click();
  await settle();
  const locked = await save();
  assert.deepEqual(locked.locked_bones, ["arm"]);
  assert.equal(await button("Place on stage").isDisabled(), true);
  assert.equal(await button("Apply joint").isDisabled(), true);
  assert.equal(await button("Mirror").isDisabled(), true);
  await panel.getByRole("heading", { name: "Locked joints", exact: true }).waitFor();
  await page.screenshot({ path: join(dir, "03-locked.png") });
  await button("Unlock joint").click();
  await settle();
  assert.deepEqual((await save()).locked_bones ?? [], []);
  assert.equal(await button("Place on stage").isDisabled(), false);

  // Both editions render, and the choice survives a reload.
  await panel.getByRole("group", { name: "Panel language" }).getByRole("button", { name: "RU" }).click();
  await panel.getByRole("heading", { name: "Поставить сустав", exact: true }).waitFor();
  await panel.getByRole("heading", { name: "Зеркало", exact: true }).waitFor();
  await panel.getByRole("heading", { name: "Привязка и пивот", exact: true }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.helpLanguage), "ru");
  await page.screenshot({ path: join(dir, "04-skeleton-ru.png") });
  await panel.screenshot({ path: join(dir, "04-panel-ru.png") });
  // The lower controls stay readable in Russian at 1280x720 once scrolled to.
  await page.setViewportSize({ width: 1280, height: 720 });
  await settle();
  await panel.getByRole("heading", { name: "Блокировки", exact: true }).scrollIntoViewIfNeeded();
  assert.deepEqual(await clippedControls(), [], "no skeleton control is clipped in Russian");
  await page.screenshot({ path: join(dir, "05-skeleton-ru-lower.png") });
  await panel.screenshot({ path: join(dir, "05-panel-ru-lower.png") });
  await page.reload();
  await stage.waitFor();
  await open();
  await button("Setup").click();
  await chooseJoint("Arm");
  await panel.getByRole("heading", { name: "Поставить сустав", exact: true }).waitFor();
  await panel.getByRole("group", { name: "Язык панели" }).getByRole("button", { name: "EN" }).click();
  await panel.getByRole("heading", { name: "Place joint", exact: true }).waitFor();

  assert.deepEqual(errors, []);
  console.log("skeleton editing passed", { captures: dir });
} finally {
  await browser?.close();
  await server.close();
}
