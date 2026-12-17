// Run after npm run build. NODE_PATH supplies Playwright; CHROMIUM_PATH is optional.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { preview } from "vite";
import { Animator, initSync } from "../../crates/wasm/pkg/avengine_animator_wasm.js";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const fixture = require("../../crates/schema/tests/fixtures/rig_v2.json");
const dir = process.argv[2];
assert(dir, "Usage: node tests/pose-match.mjs <capture-dir>");
await mkdir(dir, { recursive: true });
initSync({ module: await readFile(new URL("../../crates/wasm/pkg/avengine_animator_wasm_bg.wasm", import.meta.url)) });

// Sample exported documents with the shipped runtime, independently of the UI.
function points(doc, time_s) {
  const animator = new Animator();
  try {
    assert(JSON.parse(animator.load_json(JSON.stringify(doc))).ok);
    const request = { clip: "aim_cycle", skin: "default", time_s };
    const { sample } = JSON.parse(animator.sample_json(JSON.stringify(request)));
    const chain = ["body", "arm", "forearm"].map(id => sample.nodes.find(n => n.id === id).world);
    const tip = chain[2], length = doc.skeleton.nodes.find(n => n.id === "forearm").length;
    return [...chain.map(w => [w.tx, w.ty]), [tip.tx + length * tip.m11, tip.ty + length * tip.m21]];
  } finally { animator.free(); }
}
function drift(before, after) {
  return Math.max(...before.map(([x, y], i) => Math.hypot(x - after[i][0], y - after[i][1])));
}

const server = await preview({ preview: { host: "127.0.0.1", port: 0, open: false } });
let browser, page;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  const click = name => page.getByRole("button", { name, exact: true }).click();
  const open = file => page.getByLabel("Project file").setInputFiles(file);
  const revision = async () => Number((await page.locator("footer").innerText()).match(/joints · r(\d+)/)[1]);
  async function save(label) {
    const download = page.waitForEvent("download");
    await click("Save JSON");
    const path = `${dir}/${label}.json`;
    await (await download).saveAs(path);
    return JSON.parse(await readFile(path, "utf8"));
  }
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").waitFor();
  await click("Setup");
  await page.locator(".constraintToggle").click();
  await page.getByLabel("Modifier type").selectOption("two_bone_ik");
  await click("Add modifier");
  await page.locator(".ms-title").last().click();
  await click("IK → FK");
  const orbit = await save("orbit-fk");
  assert(orbit.clips.some(c => c.influence_tracks?.some(t => t.constraint === orbit.constraints.at(-1).id && t.keys.at(-1).value === 0)));
  await click("Undo");
  await save("orbit-reset");

  for (const name of ["bent", "extended", "masked"]) {
    const doc = structuredClone(fixture);
    doc.name = name;
    const entry = doc.constraints.find(c => c.kind.kind === "two_bone_ik");
    entry.enabled = true;
    entry.kind.pole = null;
    doc.constraints = [entry];
    doc.clips[0].influence_tracks = [];
    if (name !== "masked") doc.clips[0].mask = null;
    const target = doc.skeleton.nodes.find(n => n.id === "ik_target");
    target.local.translation = target.rest.translation = name === "extended" ? { x: 100, y: 100 } : { x: 1.6, y: 0.7 };
    await open({ name: `${name}.json`, mimeType: "application/json", buffer: Buffer.from(JSON.stringify(doc)) });
    await page.locator(".documentName").filter({ hasText: name }).waitFor();
    await click("Animate");
    await click("Next frame");
    await page.locator(".constraintToggle").click();
    await click(entry.name);
    const before = await save(`${name}-before`);
    const rev = await revision();
    await click("IK → FK");
    assert.equal(await revision(), rev + 1);
    const fk = await save(`${name}-fk`);
    const key = fk.clips[0].influence_tracks[0].keys.at(-1);
    assert(key.time_s > 0 && key.value === 0);
    const original = points(before, key.time_s), baked = points(fk, key.time_s);
    const [[x,y], [mx,my], , [ex,ey]] = original;
    const area = Math.abs((mx-x)*(ey-y) - (my-y)*(ex-x));
    assert(name === "extended" ? area < 1e-12 : area > 0.1, `${name}: cross product ${area}`);
    const toFk = drift(original, baked);
    assert(toFk < 1e-9);
    await click("Undo");
    assert.deepEqual(await save(`${name}-undo`), before);
    await click("Redo");
    assert.deepEqual(await save(`${name}-redo`), fk);
    const fkRevision = await revision();
    await click("FK → IK");
    if (name === "masked") {
      assert.match(await page.locator("footer [role=alert]").innerText(), /mask.*excludes/);
      assert.equal(await revision(), fkRevision);
      assert.deepEqual(await save("refused"), fk);
      await click("Undo");
      assert.deepEqual(await save("refused-undo"), before);
      continue;
    }
    assert.equal(await revision(), fkRevision + 1);
    const ik = await save(`${name}-ik`);
    assert.equal(ik.clips[0].influence_tracks[0].keys.at(-1).value, 1);
    const toIk = drift(baked, points(ik, key.time_s));
    assert(toIk < 1e-9);
    console.log(name, { time: key.time_s, area, toFk, toIk });
    await click("Undo");
    assert.deepEqual(await save(`${name}-undo-ik`), fk);
    await click("Redo");
    assert.deepEqual(await save(`${name}-redo-ik`), ik);
    await open(`${dir}/${name}-ik.json`);
    await page.waitForFunction(() => document.querySelector("footer").innerText.includes("joints · r0"));
    const reopened = await save(`${name}-reopened`);
    // JSON decoding can round the last bit of a rotation key.
    const normalized = d => JSON.stringify(d, (_, v) => typeof v === "number" ? +v.toPrecision(14) : v);
    assert.equal(normalized(reopened), normalized(ik));
    assert(drift(baked, points(reopened, key.time_s)) < 1e-9);

    if (name === "bent") {
      // Put the pole across the root-to-end line from the baked elbow.
      const side = -10 * Math.sign((mx-x)*(y-ey) + (my-y)*(ex-x));
      fk.name = "Opposite pole";
      fk.constraints[0].kind.pole = { x: ex - side*(ey-y), y: ey + side*(ex-x) };
      await open({ name: "opposite.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(fk)) });
      await page.locator(".documentName").filter({ hasText: fk.name }).waitFor();
      await click("Next frame");
      await page.locator(".constraintToggle").click();
      await click(entry.name);
      const impossible = await save("opposite-before");
      await click("FK → IK");
      assert.match(await page.locator("footer [role=alert]").innerText(), /mid origin.*tolerance/);
      assert.equal(await revision(), 0);
      assert.deepEqual(await save("opposite-after"), impossible);
    }
  }
  assert.deepEqual(errors, []);
  console.log("Pose matching OK");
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
