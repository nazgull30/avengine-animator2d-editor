import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const [outDir, evidence] = process.argv.slice(2);
assert(outDir && evidence, "node tests/ik-stage.mjs <built-dir> <evidence-dir>");
await mkdir(evidence, { recursive: true });
const server = await preview({ build: { outDir }, preview: { host: "127.0.0.1", port: 0, open: false } });
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.setDefaultTimeout(5000);
  const button = name => page.getByRole("button", { name, exact: true });
  const tree = name => page.locator(".tree").getByText(name, { exact: true }).click();
  const target = page.locator(".poseHandle.target"), pole = page.locator(".poseHandle.pole");
  const joint = page.locator(".poseHandle.joint");
  const shot = name => page.screenshot({ path: `${evidence}/${name}.png` });
  const save = async name => {
    const download = page.waitForEvent("download");
    await button("Save JSON").click();
    const file = `${evidence}/${name}.json`;
    await (await download).saveAs(file);
    return JSON.parse(await readFile(file, "utf8"));
  };
  const rig = JSON.parse(await readFile("../crates/schema/tests/fixtures/rig_v1.json", "utf8"));
  rig.clips[0].mask = null;
  const nodes = rig.skeleton.nodes;
  const parent = structuredClone(nodes[0]);
  parent.id = "reflected";
  parent.name = "Reflected";
  parent.parent = "root";
  parent.local.rotation_rad = Math.PI / 2;
  parent.local.scale.x = -2;
  nodes.splice(3, 0, parent);
  nodes[4].parent = parent.id;
  nodes[4].local.translation = { x: -.25, y: -1.5 }; // World (1.5, 0.5).
  const open = async doc => {
    const picker = page.waitForEvent("filechooser");
    await button("Open").click();
    await (await picker).setFiles({ name: "ik.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(doc)) });
    await page.locator(".tree").getByText("Reflected", { exact: true }).waitFor().catch(async error => {
      console.error((await page.locator("body").innerText()).slice(-800));
      throw error;
    });
    await button("Animate").click();
    await target.waitFor();
  };
  const position = el => el.evaluate(g => {
    const { e: x, f: y } = g.getScreenCTM();
    return { x, y };
  });
  const drag = async (el, dx, dy, finish = true) => {
    const { x, y } = await position(el);
    await page.mouse.move(Math.round(x), Math.round(y));
    await page.mouse.down();
    await page.mouse.move(Math.round(x) + dx, Math.round(y) + dy, { steps: 4 });
    if (finish) await page.mouse.up();
  };
  const close = (a, b) => assert(Math.abs(a-b) < .00001, `${a} != ${b}`);
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").waitFor();
  await open(rig);
  const base = await save("base");
  const scale = ((await position(target)).x - (await position(joint)).x) / 1.5;
  await tree("Arm");
  await shot("legacy");
  const arm = await position(joint);
  await target.evaluate(g => g.addEventListener("gotpointercapture", e => g.dataset.captured = String(e.pointerId), { once: true }));
  await drag(target, -44, -30, false);
  assert(await target.evaluate(g => g.hasPointerCapture(Number(g.dataset.captured))));
  await shot("live");
  assert.notDeepEqual(await position(joint), arm, "Live IK must solve before release");
  await page.keyboard.press("Escape");
  await page.mouse.up();
  assert.deepEqual(await position(joint), arm);
  assert.deepEqual(await save("cancel"), base);
  await drag(target, 10, 10, false);
  await target.dispatchEvent("pointercancel", { pointerId: Number(await target.getAttribute("data-captured")) });
  await page.mouse.up();
  assert.deepEqual(await save("pointer-cancel"), base);
  await drag(target, -44, -30);
  const keyed = await save("target");
  const key = keyed.clips[0].transform_tracks.find(t => t.node === "ik_target").translation[0];
  close(key.value.x, -.25 - 15/scale);
  close(key.value.y, -1.5 + 44/scale);
  assert.equal(key.interpolation.mode, "stepped");
  assert.equal(await joint.getAttribute("data-node"), "arm");
  await button("Undo").click();
  assert.deepEqual(await save("undo"), base);
  await drag(pole, -30, 20);
  const edited = await save("pole");
  close(edited.constraints[0].kind.pole.x, .5 - 30/scale);
  close(edited.constraints[0].kind.pole.y, 2 - 20/scale);
  assert.deepEqual(edited.clips, base.clips);
  await button("Undo").click();
  assert.deepEqual(await save("pole-undo"), base);
  await button("Auto Key").click();
  await drag(joint, 20, 10);
  await drag(target, 20, 10);
  assert.deepEqual(await save("blocked"), base);
  await tree("Body");
  await drag(joint, 10, -20);
  const changed = await save("body");
  const bodyKey = d => d.clips[0].transform_tracks.find(t => t.node === "body").translation[0];
  close(bodyKey(changed).value.x, bodyKey(base).value.x + 10/scale);
  close(bodyKey(changed).value.y, bodyKey(base).value.y + 20/scale);
  assert.deepEqual(bodyKey(changed).interpolation, bodyKey(base).interpolation);
  await button("Undo").click();
  assert.deepEqual(await save("body-undo"), base);
  await button("Pan").click();
  assert.equal(await joint.count(), 0);
  await page.mouse.move(700, 300);
  await page.mouse.down(); await page.mouse.move(721, 305); await page.mouse.up();
  await page.mouse.wheel(0, -60);
  await button("Select joint").click();
  await tree("Root");
  const zoom = ((await position(target)).x - (await position(joint)).x) / 1.5;
  assert(zoom > scale);
  await button("Auto Key").click();
  await drag(joint, 21, 12);
  const root = (await save("zoom")).clips[0].transform_tracks.find(t => t.node === "root");
  close(root.translation[0].value.x, 21 / zoom);
  close(root.translation[0].value.y, -12 / zoom);
  await button("Undo").click();
  assert.deepEqual(await save("zoom-undo"), base);
  for (const mode of ["Graph", "Setup", "Preview"]) {
    await button(mode).click();
    assert.equal(await page.locator(".poseGizmos").count(), 0);
  }
  await button("Animate").click();
  const v2 = structuredClone(rig);
  v2.schema_version = 2;
  v2.constraints[0].kind = { kind: "two_bone_ik", root: "root", mid: "body", tip: "arm", target: "ik_target", pole: null };
  await page.reload();
  await open(v2);
  const second = await save("v2");
  assert.equal(second.constraints[0].kind.kind, "two_bone_ik");
  await shot("two-bone");
  await drag(pole, 15, 23);
  assert((await save("v2-pole")).constraints[0].kind.pole);
  await button("Undo").click();
  assert.deepEqual(await save("v2-undo"), second);
  await drag(target, -20, 10);
  assert((await save("v2-target")).clips[0].transform_tracks.some(t => t.node === "ik_target"));
  await button("Undo").click();
  assert.deepEqual(await save("v2-target-undo"), second);
  // Equal horizontal links give an analytic oracle for the live elbow and tip.
  const bend = structuredClone(v2);
  bend.skeleton.nodes[2].length = null; // Solve to the tip origin.
  bend.clips[0].transform_tracks = [];
  bend.constraints.length = 1;
  const links = bend.skeleton.nodes;
  links[3].parent = null;
  links[0].parent = links[4].parent = "reflected";
  links[3].local = structuredClone(links[3].rest);
  for (const pose of ["rest", "local"]) {
    links[1][pose].translation = { x: 1, y: 0 };
    links[2][pose].translation = { x: 1, y: 0 };
    links[4][pose].translation = { x: 1.5, y: 0 };
  }
  const kind = bend.constraints[0].kind;
  kind.stretch_limit = 0.25;
  for (const [poleY, side] of [[1, 1], [-1, -1], [-1e-11, 1]]) {
    // An almost collinear negative pole must keep the straight input's positive tie.
    kind.pole = { x: 1, y: poleY };
    await page.reload();
    await open(bend);
    await tree("Root");
    const origin = await position(joint);
    const start = await position(target);
    const unit = (start.x - origin.x) / 1.5;
    assert(unit > 2, "Need enough pixels to drag past the stretch limit");
    await tree("Body");
    const checkChain = async () => {
      const goal = ((await position(target)).x - origin.x) / unit;
      const half = Math.min(goal, 2.5) / 2;
      const mid = await position(joint);
      // The target's line points back to the solved tip, even during capture.
      const tip = await target.locator("line").evaluate(line => {
        const p = new DOMPoint(line.x2.baseVal.value, line.y2.baseVal.value);
        const { x, y } = p.matrixTransform(line.getScreenCTM());
        return { x, y };
      });
      close((tip.x - origin.x) / unit, 2 * half);
      close((tip.y - origin.y) / unit, 0);
      close((mid.x - origin.x) / unit, half);
      close((origin.y - mid.y) / unit, side * Math.sqrt(Math.max(0, 1 - half ** 2)));
    };
    await checkChain();
    await page.mouse.move(Math.round(start.x), Math.round(start.y));
    await page.mouse.down();
    for (const distance of [1.9, 2, 2.25, 3, 2, 1.5]) {
      const dx = Math.round((distance - 1.5) * unit);
      await page.mouse.move(Math.round(start.x) + dx, Math.round(start.y));
      await page.waitForFunction(x =>
        Math.abs(document.querySelector(".poseHandle.target").getScreenCTM().e - x) < 0.001,
        start.x + dx);
      await checkChain();
    }
    await page.mouse.up();
    await tree("Arm");
    const tip = await position(joint);
    close(tip.x, start.x);
    close(tip.y, start.y);
    console.log("Live extension and return", { poleY, side, unit, tip });
  }
  const singular = structuredClone(rig);
  singular.skeleton.nodes[3].local.scale.x = 1e-18;
  await page.reload();
  await open(singular);
  assert.equal(await target.getAttribute("aria-disabled"), "true");
  assert.match(await target.locator("title").textContent(), /singular parent/);
  const locked = await save("singular");
  await drag(target, 20, -10);
  assert.deepEqual(await save("singular-after"), locked);
  assert.deepEqual(errors, []);
  console.log("PASS legacy + TwoBoneIK, solved live preview, Escape, one undo, static poles, reflected parent, Auto Key, pan/zoom, read-only modes");
} finally {
  await browser?.close();
  await server.close();
}
