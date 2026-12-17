import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/stack-live.mjs <capture-dir>");
await mkdir(dir, { recursive: true });
const server = await createServer({ server: { host: "127.0.0.1", port: 0, open: false, hmr: false } });
let browser, page;
try {
  await server.listen();
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  page.setDefaultTimeout(9000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const panel = page.locator(".modifier-stack");
  const button = name => page.getByRole("button", { name, exact: true });
  const click = name => button(name).click();
  const field = name => panel.getByLabel(name, { exact: true });
  const toggle = () => page.locator(".constraintToggle").click();
  const open = file => page.getByLabel("Project file").setInputFiles(file);
  const capture = name => page.screenshot({ path: `${dir}/${name}.png` });
  async function save(name, format = "JSON") {
    const pending = page.waitForEvent("download");
    await click(`Save ${format}`);
    const path = `${dir}/${name}.${format.toLowerCase()}`;
    await (await pending).saveAs(path);
    return format === "JSON" ? JSON.parse(await readFile(path, "utf8")) : path;
  }
  async function add(type, name) {
    await field("Modifier type").selectOption(type);
    await click("Add modifier");
    await click(name);
  }
  async function patch(label, text) {
    await field(label).fill(text);
    await field(label).press("Enter");
  }
  async function key(percent) {
    await field("Key %").fill(percent);
    await panel.locator(".ms-keys form button").click();
  }
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").waitFor();
  await open("../crates/schema/tests/fixtures/rig_v1.ron");
  await page.locator(".documentName").filter({ hasText: "geometric_rig_v1" }).waitFor();
  const original = await save("original");
  assert.equal(original.schema_version, 1);
  await toggle();
  await add("look_at", "Look at");
  await patch("Name", "Aim root");
  await patch("Offset (°)", "60");
  await patch("Base influence %", "75");
  await add("rotation_limit", "Rotation limit");
  await click("Move Rotation limit up");
  await field("Enable Rotation limit").uncheck();
  const changed = await save("patched");
  assert.equal(changed.schema_version, 2);
  assert.deepEqual(changed.constraints.slice(0, 2), original.constraints);
  const [limit, aim] = changed.constraints.slice(2);
  assert.equal(limit.kind.kind, "rotation_limit");
  assert.equal(limit.enabled, false);
  assert.equal(aim.name, "Aim root");
  assert.equal(aim.blend, 0.75);
  assert(Math.abs(aim.kind.offset_rad - Math.PI / 3) < 1e-10);
  await field("Enable Rotation limit").check();
  await click("Aim root");
  await panel.locator(".ms-title").last().evaluate(el => el.scrollIntoView({ block: "center" }));
  await capture("stack");
  await field("Interpolation").selectOption("cubic_bezier");
  await key("25");
  await click("Next frame");
  await key("85");
  const first = button("0 s · 25%");
  const exactTime = 1 / 24;
  const second = button(`${exactTime} s · 85%`);
  await first.click();
  assert.equal(await first.getAttribute("aria-current"), "true");
  assert.equal(await field("Interpolation").inputValue(), "cubic_bezier");
  await second.click();
  assert.equal(await second.getAttribute("aria-current"), "true");
  assert.equal(await field("Key %").inputValue(), "85");
  assert.equal(await second.innerText(), "0.04167 s · 85%");
  assert.equal(await panel.locator(".ms-keys form button").innerText(), "Update key · 0.04167 s");
  assert(await panel.evaluate(el => el.clientWidth <= 267));
  assert(await second.evaluate(el => {
    const text = document.createRange();
    text.selectNodeContents(el);
    const lines = new Set([...text.getClientRects()].map(rect => rect.top));
    return lines.size === 1 && el.scrollWidth <= el.clientWidth;
  }), "Fractional influence timestamp and percentage must fit on one line");
  await capture("keyed");
  const live = await save("live");
  assert.equal(live.constraints[2].enabled, true);
  const [track] = live.clips[0].influence_tracks;
  assert.equal(track.constraint, aim.id);
  assert.deepEqual(track.keys.map(k => k.value), [0.25, 0.85]);
  assert.equal(track.keys[0].time_s, 0);
  assert.equal(track.keys[1].time_s, exactTime);
  await open(await save("live", "RON"));
  await panel.waitFor({ state: "hidden" });
  assert.deepEqual(await save("reopened"), live);
  await toggle();
  await click("Aim root");
  await click(`Remove key at ${exactTime} s`);
  assert.deepEqual((await save("removed")).clips[0].influence_tracks[0].keys, track.keys.slice(0, 1));
  await click("Delete Aim root");
  const deleted = await save("deleted");
  assert.deepEqual(deleted.constraints, live.constraints.slice(0, -1));
  assert.deepEqual(deleted.clips[0].influence_tracks ?? [], []);
  // Changing revision must invalidate a pending IK edit, not retarget the draft.
  await click("Arm IK");
  await click("Edit IK");
  await page.locator(".ikSetup").getByLabel("Name", { exact: true }).fill("Stale draft");
  await click("Undo");
  await page.locator(".ikSetup").waitFor({ state: "hidden" });
  await click("Undo");
  assert.deepEqual(await save("restored"), live);
  await field("FPS").fill("12");
  await click("Bake clip");
  const baked = await save("baked");
  assert.deepEqual(baked.constraints, live.constraints);
  const clip = baked.clips[0];
  assert.equal(clip.id, live.clips[0].id);
  assert.equal(clip.transform_tracks.length, live.skeleton.nodes.length);
  for (const t of clip.transform_tracks) {
    assert.equal(t.rotation.length, 13);
    assert.equal(t.rotation.at(-1).time_s, clip.duration_s);
  }
  assert.equal(clip.influence_tracks.length, live.constraints.length);
  for (const t of clip.influence_tracks) assert.deepEqual(t.keys.map(k => k.value), [0]);
  await capture("baked");
  await click("Undo");
  assert.deepEqual(await save("undo-bake"), live);
  await click("Redo");
  assert.deepEqual(await save("redo-bake"), baked);

  // Compare downloaded documents with independent real WASM sessions. Include
  // interior frames so a looping endpoint cannot hide a constant pose.
  const result = await page.evaluate(async docs => {
    const { createAnimatorSession } = await import("/src/session/index.ts");
    const poses = [];
    let stale;
    for (const doc of docs) {
      const session = await createAnimatorSession();
      try {
        const revision = session.loadJson(JSON.stringify(doc));
        const clip = doc.clips[0];
        poses.push([0, 0.5, clip.duration_s].map(time_s => session.sample({
          clip: clip.id, pose: null, skin: doc.default_skin, time_s,
        }).nodes));
        if (!stale) {
          const id = doc.constraints.at(-1).id;
          session.apply(revision, { type: "update_constraint", id, enabled: false });
          const before = JSON.stringify(session.snapshot());
          try { session.apply(revision, { type: "delete_constraint", id }); }
          catch (error) { stale = { code: error.code, unchanged: before === JSON.stringify(session.snapshot()) }; }
        }
      } finally { session.dispose(); }
    }
    return { poses, stale };
  }, [live, baked]);
  assert.deepEqual(result.stale, { code: "stale_revision", unchanged: true });
  const [before, after] = result.poses;
  // The v1 clip loops: sampling exactly at duration wraps to the start.
  // Check the actual final keys too, which looped playback can skip entirely.
  for (const { id, local } of before.at(-1)) {
    const t = clip.transform_tracks.find(track => track.node === id);
    assert.deepEqual(t.translation.at(-1).value, local.translation);
    assert.deepEqual(t.scale.at(-1).value, local.scale);
    assert.equal(t.rotation.at(-1).value, local.rotation_rad);
  }
  const rotation = nodes => nodes.find(n => n.id === aim.kind.node).local.rotation_rad;
  assert(Math.abs(rotation(before[0]) - rotation(before[1])) > 0.1);
  const rounded = value => JSON.parse(JSON.stringify(value, (_, n) => typeof n === "number" ? Number(n.toFixed(8)) : n));
  assert.deepEqual(rounded(after), rounded(before));
  await open("../../examples/orbit/animator.ron");
  await page.locator(".documentName").filter({ hasText: "Orbit" }).waitFor();
  await toggle();
  // Two Look at entries compete for the same root. Compare only the rendered
  // stage, so changing a field or reordering rows cannot satisfy the check.
  async function pose(name) {
    const png = await page.locator(".stage canvas").screenshot({ path: `${dir}/${name}.png` });
    return png.toString("base64");
  }
  // SwiftShader can round isolated edge pixels differently on a redraw.
  async function changedPixels(a, b) {
    return page.evaluate(async images => {
      const [left, right] = await Promise.all(images.map(async png => {
        const image = new Image();
        image.src = `data:image/png;base64,${png}`;
        await image.decode();
        const ctx = new OffscreenCanvas(image.width, image.height).getContext("2d");
        ctx.drawImage(image, 0, 0);
        return ctx.getImageData(0, 0, image.width, image.height);
      }));
      if (left.width !== right.width || left.height !== right.height) throw Error("Stage resized");
      const pixels = new Uint32Array(left.data.buffer);
      const other = new Uint32Array(right.data.buffer);
      return pixels.reduce((count, pixel, i) => count + Number(pixel !== other[i]), 0);
    }, [a, b]);
  }
  async function checkPoseEdit(name, edit) {
    const before = await pose(`${name}-before`);
    await edit();
    const after = await pose(name);
    assert(await changedPixels(after, before) > 1000, `${name} must move Orbit`);
    await click("Undo");
    assert(await changedPixels(await pose(`${name}-undo`), before) < 20, `${name} undo`);
    await click("Redo");
    assert(await changedPixels(await pose(`${name}-redo`), after) < 20, `${name} redo`);
  }
  await add("look_at", "Look at");
  await patch("Name", "Aim right");
  await patch("Base influence %", "50");
  await add("look_at", "Look at");
  await patch("Name", "Aim diagonal");
  await checkPoseEdit("target", () => patch("Target Y", "1"));
  await checkPoseEdit("influence", () => patch("Base influence %", "50"));
  await checkPoseEdit("order", () => click("Move Aim diagonal up"));
  // Opening a project fits the camera to the solved pose.
  await click("Fit");
  const reordered = await pose("ordered-fit");
  const ordered = await save("ordered");
  assert.deepEqual(ordered.constraints.slice(-2).map(c => [c.name, c.kind.target.y, c.blend]),
    [["Aim diagonal", 1, 0.5], ["Aim right", 0, 0.5]]);
  await open(await save("ordered", "RON"));
  await panel.waitFor({ state: "hidden" });
  assert.deepEqual(await save("ordered-reopened"), ordered);
  assert(await changedPixels(await pose("ordered-reopened"), reordered) < 20, "reopened pose");

  // Orbit's Wave keys turn the pelvis 0°, −3°, +3°. Map ±2° to the head's
  // horizontal scale, checking both clamped ends and the interior sample.
  await toggle();
  await open("../../examples/orbit/animator.ron");
  await panel.waitFor({ state: "hidden" });
  await toggle();
  await add("parameter_driver", "Parameter driver");
  await patch("Name", "Head width");
  await field("Driver").selectOption("pelvis");
  await field("Target").selectOption("head");
  await patch("Driver from (°)", "-2");
  await patch("Driver to (°)", "2");
  await patch("Target from", "0.5");
  await patch("Target to", "1.5");
  const driven = await save("driven");
  assert.equal(driven.schema_version, 3);
  await click("Undo");
  assert.equal(await field("Target to").inputValue(), "2");
  await click("Redo");
  assert.deepEqual(await save("redo-driver"), driven);
  await open(await save("driver", "RON"));
  await panel.waitFor({ state: "hidden" });
  const reopened = await save("reloaded-driver");
  assert.deepEqual(reopened, driven);
  const widths = await page.evaluate(async doc => {
    const { createAnimatorSession } = await import("/src/session/index.ts");
    const session = await createAnimatorSession();
    try {
      session.loadJson(JSON.stringify(doc));
      return [0, 0.5, 1.5].map(time_s => session.sample({
        clip: "wave", pose: null, skin: doc.default_skin, time_s,
      }).nodes.find(n => n.id === "head").local.scale.x);
    } finally { session.dispose(); }
  }, reopened);
  assert.deepEqual(widths, [1, 0.5, 1.5]);
  await click("Animate");
  for (let frame = 0; frame < 12; frame++) await click("Next frame");
  await toggle();
  await click("Head width");
  await field("Target to").scrollIntoViewIfNeeded();
  await capture("orbit-driver");
  await add("parameter_driver", "Parameter driver");
  await field("Target").selectOption("pelvis");
  await field("Target channel").selectOption("rotation");
  await field("Driver").selectOption("head");
  const acyclic = await save("acyclic");
  await field("Driver channel").selectOption("scale_x");
  await page.getByText(/form a cycle/i).first().waitFor();
  assert.equal(await field("Driver channel").inputValue(), "rotation");
  assert.deepEqual(await save("cycle-refused"), acyclic);
  await click("Undo");
  assert.notEqual(await field("Driver").inputValue(), "head");
  assert.deepEqual(errors, []);
  console.log(browser.version(), "Modifier stack OK", result.stale, "pose samples: 0, 0.5, end");
} catch (error) {
  if (page) {
    console.error(await page.locator("footer").innerText());
    await page.screenshot({ path: `${dir}/failure.png` });
  }
  throw error;
} finally {
  await browser?.close();
  await server.close();
}
