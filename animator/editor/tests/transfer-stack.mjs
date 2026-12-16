import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { createServer } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
assert(process.argv[2], "Usage: node tests/transfer-stack.mjs <capture-dir>");
const dir = resolve(process.argv[2]);
await mkdir(dir, { recursive: true });
const target = JSON.parse(await readFile("demo/orbit.json", "utf8"));
const modifier = (id, offset) => ({
  id, name: id, enabled: true, blend: 0.5,
  kind: { kind: "transform", node: "head", target: "pelvis",
    translation: false, rotation: true, scale: false,
    offset: { ...target.skeleton.nodes[0].rest, rotation_rad: offset } },
});
target.constraints = [modifier("target_motion", -1)];
const source = structuredClone(target);
source.name = "Masked motion";
source.constraints = [modifier("source_motion", 1)];
source.masks = [{ id: "upper", name: "Upper", nodes: ["head", "chest"], slots: [], invert: false }];
source.clips[0].mask = "upper";
const server = await createServer({
  cacheDir: resolve(dir, "cache"), build: { outDir: resolve(dir, "dist") },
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
  const field = name => page.getByLabel(name, { exact: true });
  const click = name => page.getByRole("button", { name, exact: true }).click();
  const capture = name => page.screenshot({ path: `${dir}/${name}.png` });
  const upload = (name, doc) => field(name).setInputFiles({ name: "motion.json",
    mimeType: "application/json", buffer: Buffer.from(JSON.stringify(doc)) });
  async function save(label) {
    const download = page.waitForEvent("download");
    await click("Save JSON");
    const path = `${dir}/${label}.json`;
    await (await download).saveAs(path);
    return JSON.parse(await readFile(path, "utf8"));
  }
  const wasm = page.waitForResponse(r => r.headers()["content-type"]?.startsWith("application/wasm"));
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").waitFor();
  console.log(browser.version(), "WASM", createHash("sha256").update(await (await wasm).body()).digest("hex"));
  await upload("Project file", target);
  await page.locator(".documentName").filter({ hasText: target.name }).waitFor();
  const before = await save("before");
  assert.equal(before.schema_version, 1);
  const alert = page.locator("dialog [role=alert]");
  async function start() {
    await click("Transfer clip");
    await upload("Source project", source);
    const bake = field("Bake source motion");
    assert.equal(await bake.isChecked(), false);
    await click("Preview transfer");
    await alert.filter({ hasText: /Choose Bake source motion/ }).waitFor();
    await bake.check();
    await field("Source FPS").fill("12");
    await page.getByText(/new clip has no mask/).waitFor();
  }
  async function preview(mode) {
    await field("Target modifiers").selectOption(mode);
    await click("Preview transfer");
    await alert.or(field("Preview time")).waitFor();
    if (await alert.isVisible()) throw Error(await alert.innerText());
    await page.locator("dialog canvas").waitFor();
  }
  await start();
  await click("Preview transfer");
  await alert.filter({ hasText: /Choose Live or Suppress/ }).waitFor();
  await capture("strict");
  await preview("live");
  await click("Cancel");
  assert.deepEqual(await save("cancel"), before);
  const inserted = {};
  for (const mode of ["live", "suppress"]) {
    await start();
    await field("Source FPS").fill("7");
    await preview(mode);
    await click("Edit mapping");
    await field("Source FPS").fill("12");
    await preview(mode);
    await capture(mode);
    await click("Insert clip");
    const doc = inserted[mode] = await save(`inserted-${mode}`);
    assert.equal(doc.schema_version, mode === "live" ? 1 : 2);
    assert.deepEqual({ ...doc, schema_version: 1, clips: doc.clips.slice(0, -1) }, before);
    const clip = doc.clips.at(-1);
    assert.equal(await field("Clip").inputValue(), clip.id);
    assert.equal(clip.mask, null);
    assert.equal(clip.transform_tracks.length, source.skeleton.nodes.length);
    assert.equal(clip.transform_tracks[0].rotation.length, 25);
    assert.deepEqual((clip.influence_tracks ?? []).map(t => [t.constraint, t.keys.map(k => k.value)]),
      mode === "live" ? [] : [["target_motion", [0]]]);
    await click("Undo");
    assert.deepEqual(await save(`undo-${mode}`), before);
  }
  const poses = await page.evaluate(async docs => {
    const { createAnimatorSession } = await import("/src/session/index.ts");
    const session = await createAnimatorSession();
    try {
      return docs.map(doc => {
        session.loadJson(JSON.stringify(doc));
        return [0, 0.5, 1].map(time_s => session.sample({ clip: doc.clips.at(-1).id,
          pose: null, skin: doc.default_skin, time_s }).nodes.map(n => [n.id, +n.local.rotation_rad.toFixed(7)]));
      });
    } finally { session.dispose(); }
  }, [source, inserted.suppress, inserted.live]);
  await writeFile(`${dir}/poses.json`, JSON.stringify(poses));
  assert.deepEqual(poses[0], poses[1]);
  assert.notDeepEqual(poses[1], poses[2]);
  await upload("Project file", inserted.suppress);
  await field("Clip").selectOption(inserted.suppress.clips.at(-1).id);
  assert.deepEqual(await save("reopened"), inserted.suppress);
  await capture("reopened");
  await click("Transfer clip");
  await upload("Source project", inserted.suppress);
  await field("Source clip").selectOption(inserted.suppress.clips.at(-1).id);
  assert.equal(await field("Bake source motion").count(), 0);
  await preview("live");
  await click("Cancel");
  assert.deepEqual(await save("inert-cancel"), inserted.suppress);
  assert.deepEqual(errors, []);
  console.log("Strict, fresh bake, live, suppress v1→v2, undo, reopen, inert source OK");
} catch (error) {
  await page?.screenshot({ path: `${dir}/failure.png` });
  console.error(await page?.locator('[role=alert]').allTextContents());
  throw error;
} finally {
  await browser?.close();
  await server.close();
}
