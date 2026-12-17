import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { createServer } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/bake-transfer.mjs <capture-dir>");
await mkdir(dir, { recursive: true });
const target = JSON.parse(await readFile("demo/orbit.json", "utf8"));
const source = structuredClone(target);
source.name = "Bake source";
const [wave] = source.clips;
source.clips.push({ ...wave, id: "second", name: "Second" });
const server = await createServer({
  cacheDir: resolve(dir, "vite-cache"),
  server: { host: "127.0.0.1", port: 0, open: false, hmr: false },
});
let browser, page;
try {
  await server.listen();
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const click = name => page.getByRole("button", { name, exact: true }).click();
  const field = name => page.getByLabel(name, { exact: true });
  const capture = name => page.screenshot({ path: `${dir}/${name}.png` });
  async function open(doc) {
    await field("Project file").setInputFiles({ name: "orbit.json", mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(doc)) });
    await page.locator(".documentName").filter({ hasText: doc.name }).waitFor();
  }
  async function save(label) {
    const pending = page.waitForEvent("download");
    await click("Save JSON");
    const path = `${dir}/${label}.json`;
    await (await pending).saveAs(path);
    return JSON.parse(await readFile(path, "utf8"));
  }
  const wasm = page.waitForResponse(r => r.headers()["content-type"]?.startsWith("application/wasm"));
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").waitFor();
  console.log(browser.version(), "WASM", createHash("sha256").update(await (await wasm).body()).digest("hex"));
  await open(source);
  await page.locator(".constraintToggle").click();
  await field("Modifier type").selectOption("look_at");
  await click("Add modifier");
  await click("Look at");
  // Partial weight makes a second application observable even at the same time.
  for (const [label, value] of [["Offset (°)", "60"], ["Base influence %", "50"]]) {
    await field(label).fill(value);
    await field(label).press("Enter");
  }
  const live = await save("live");
  assert.equal(live.schema_version, 2);
  assert.equal(live.constraints[0].enabled, true);
  assert.equal(live.constraints[0].blend, 0.5);
  for (const clip of source.clips) {
    await field("Clip").selectOption(clip.id);
    await field("FPS").fill("12");
    await click("Bake clip");
  }
  const baked = await save("baked");
  assert.deepEqual(baked.constraints, live.constraints);
  for (const clip of baked.clips) {
    assert.equal(clip.transform_tracks.length, source.skeleton.nodes.length);
    assert.deepEqual(clip.influence_tracks.map(t => [t.constraint, t.keys.map(k => k.value)]),
      [[live.constraints[0].id, [0]]]);
  }
  await capture("baked");
  await page.locator(".constraintToggle").click();
  await field("Clip").selectOption(wave.id);
  await click("Preview");
  const second = page.getByRole("combobox", { name: "Layer 1 clip" });
  const stage = page.locator(".stage canvas");
  const soloFrame = await stage.screenshot();
  await click("Add layer");
  await second.selectOption("second");
  await field("Layer 1 weight").fill("0.5");
  assert.equal(await second.inputValue(), "second");
  assert.ok(soloFrame.equals(await stage.screenshot()), "Mixer changed the baked stage pose");
  await capture("mixer");
  await click("Animate");
  await open(target);
  const before = await save("target");
  assert.deepEqual(before.constraints, []);
  await click("Transfer clip");
  await field("Source project").setInputFiles(`${dir}/baked.json`);
  await page.getByRole("combobox", { name: "Source clip" }).selectOption(wave.id);
  const id = await field("New clip ID").inputValue();
  await click("Preview transfer");
  const alert = page.locator(".transfer [role=alert]");
  await alert.or(field("Preview time")).waitFor();
  if (await alert.isVisible()) throw Error(await alert.innerText());
  await page.locator("dialog canvas").waitFor();
  await capture("transfer");
  await click("Insert clip");
  assert.equal(await field("Clip").inputValue(), id);
  const inserted = await save("inserted");
  const copy = inserted.clips.at(-1);
  assert.equal(copy.id, id);
  assert.deepEqual(copy.influence_tracks ?? [], []);
  assert.deepEqual({ ...inserted, clips: inserted.clips.slice(0, -1) }, before);
  await capture("inserted");
  await click("Undo");
  assert.deepEqual(await save("undo"), before);
  await capture("undo");

  // Compare all joints at exact bake frames. The two identical baked clips
  // should preserve the solo pose throughout a crossfade and layered override.
  const samples = await page.evaluate(async ({ live, baked, inserted, id }) => {
    const { createAnimatorSession } = await import("/src/session/index.ts");
    const session = await createAnimatorSession();
    const times = [0, 0.5, 1, 1.5];
    const base = { pose: null, skin: baked.default_skin };
    const [a, b] = baked.clips.map(c => c.id);
    function solo(doc, clip) {
      session.loadJson(JSON.stringify(doc));
      return times.map(time_s => session.sample({ ...base, clip, time_s }).nodes);
    }
    try {
      const original = solo(live, a);
      const transferred = solo(inserted, id);
      const twice = structuredClone(baked);
      delete twice.clips[0].influence_tracks;
      const reapplied = solo(twice, a);
      const bakedSolo = solo(baked, a);
      const request = { ...base, discrete_policy: "topmost_active_layer" };
      const mixes = [0, 0.5, 1].map(blend => times.map(time_s => session.crossfade({
        ...request, from_clip: a, from_time_s: time_s, to_clip: b, to_time_s: time_s, blend,
      }).sample.nodes));
      const override = times.map(time_s => session.mix({ ...request, layers: [
        { clip: a, time_s, weight: 1, mode: "override" },
        { clip: b, time_s, weight: 0.5, mode: "override" },
      ] }).sample.nodes);
      return { times, original, bakedSolo, transferred, reapplied, mixes, override };
    } finally { session.dispose(); }
  }, { live, baked, inserted, id });
  await writeFile(`${dir}/samples.json`, JSON.stringify(samples));
  const rounded = x => JSON.parse(JSON.stringify(x, (_, v) => typeof v === "number" ? +v.toFixed(8) : v));
  const expected = rounded(samples.original);
  assert.notDeepEqual(expected[0], expected[1], "fixture must animate");
  for (const [i, nodes] of samples.reapplied.entries()) {
    const rotation = pose => pose.find(n => n.id === live.constraints[0].kind.node).local.rotation_rad;
    assert.ok(Math.abs(rotation(nodes) - rotation(expected[i])) > 0.1, "control must detect double application");
  }
  for (const poses of [samples.bakedSolo, samples.transferred, ...samples.mixes, samples.override]) {
    assert.deepEqual(rounded(poses), expected);
  }
  assert.deepEqual(errors, []);
  console.log("Bake, Mixer, Transfer and Undo OK", samples.times, id);
} catch (error) {
  await page?.screenshot({ path: `${dir}/failure.png` });
  throw error;
} finally {
  await browser?.close();
  await server.close();
}
