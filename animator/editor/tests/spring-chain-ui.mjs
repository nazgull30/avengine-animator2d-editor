// Run from animator/editor with NODE_PATH for Playwright and CHROMIUM_PATH set.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { build, preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
assert(process.argv[2], "Usage: node tests/spring-chain-ui.mjs <evidence-dir>");
const dir = resolve(process.argv[2]);
await mkdir(dir, { recursive: true });
const scratch = await mkdtemp(resolve(dir, "private-"));
const config = { cacheDir: resolve(scratch, "cache"), build: { outDir: resolve(scratch, "out") },
  preview: { host: "127.0.0.1", port: 0, open: false } };
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const expected = sha(await readFile("../crates/wasm/pkg/avengine_animator_wasm_bg.wasm"));
let server, browser, page;
try {
  await build(config);
  server = await preview(config);
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const field = name => page.getByLabel(name, { exact: true });
  const button = name => page.getByRole("button", { name, exact: true });
  const click = name => button(name).click();
  const capture = name => page.screenshot({ path: `${dir}/${name}.png` });
  const save = async name => {
    const pending = page.waitForEvent("download");
    await click("Save JSON");
    const path = `${dir}/${name}.json`;
    await (await pending).saveAs(path);
    return JSON.parse(await readFile(path, "utf8"));
  };
  const wasm = page.waitForResponse(r => r.headers()["content-type"]?.startsWith("application/wasm"));
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").waitFor();
  assert.equal(sha(await (await wasm).body()), expected);
  console.log(browser.version(), "WASM", expected);
  await field("Project file").setInputFiles("demo/orbit.json");
  const stack = page.locator(".constraintToggle");
  await stack.click();
  await capture("before");
  const pick = async (root, tip) => {
    await field("Chain root").selectOption(root);
    assert.equal(await field("Chain tip").inputValue(), "");
    assert.ok(await button("Add spring chain").isDisabled());
    await field("Chain tip").selectOption(tip);
  };
  await click("Secondary motion");
  await pick("chest", "forearm.L");
  for (const id of ["chest", "pelvis", "shin.R"]) assert.equal(await field("Chain tip").locator(`option[value="${id}"]`).count(), 0);
  await page.getByText("3 links", { exact: true }).waitFor();
  for (const [name, stiffness, falloff] of [["Cape", "22", "45"], ["Hair", "36", "60"], ["Tail", "48", "70"]]) {
    await click(name);
    assert.equal(await field("Stiffness").inputValue(), stiffness);
    assert.equal(await field("Falloff %").inputValue(), falloff);
  }
  for (const [name, bad, good] of [["Falloff %", "101", "50"], ["Damping", "-1", "0.5"], ["Max offset", "0", "1"]]) {
    await field(name).fill(bad);
    assert.ok(await button("Add spring chain").isDisabled());
    await field(name).fill(good);
  }
  assert.ok(await page.locator(".modifier-stack").evaluate(el => el.scrollWidth <= el.clientWidth));
  const showForm = () => button("Secondary motion").evaluate(el => el.scrollIntoView({ block: "start" }));
  await showForm();
  await capture("author");
  await click("Add spring chain");
  const count = n => stack.filter({ hasText: `· ${n}` }).waitFor();
  await count(3);
  const live = await save("chain");
  assert.equal(live.schema_version, 2);
  assert.deepEqual(live.constraints.map(c => [c.kind.kind, c.kind.node, c.kind.stiffness, c.kind.damping, c.kind.max_offset]),
    [["spring_bone", "chest", 48, 0.5, 1], ["spring_bone", "upper_arm.L", 36, 0.5, 1], ["spring_bone", "forearm.L", 24, 0.5, 1]]);
  await capture("stack");
  await click("Undo");
  await count(0);
  await click("Redo");
  await count(3);
  assert.deepEqual((await save("redo")).constraints, live.constraints);
  await click("Secondary motion");
  await pick("pelvis", "head");
  assert.ok(await button("Add spring chain").isDisabled());
  await page.getByText(/already has a spring/).waitFor();
  await showForm();
  await capture("overlap");
  await click("Secondary motion");
  await field("FPS").fill("12");
  await click("Bake clip");
  const baked = await save("baked");
  assert.deepEqual(baked.constraints, live.constraints);
  assert.equal(baked.clips[0].transform_tracks.length, baked.skeleton.nodes.length);
  assert.deepEqual(baked.clips[0].influence_tracks.map(t => [t.constraint, t.keys.map(k => k.value)]),
    live.constraints.map(c => [c.id, [0]]));
  await page.reload();
  await page.locator(".stage canvas").waitFor();
  await field("Project file").setInputFiles(`${dir}/baked.json`);
  await count(3);
  const reopened = await save("reopened");
  assert.deepEqual(reopened.constraints, baked.constraints);
  // Decimal JSON round trips can change the last bit of baked transform samples.
  const canonical = doc => JSON.parse(JSON.stringify(doc, (_, value) =>
    typeof value === "number" ? Number(value.toPrecision(13)) : value));
  assert.deepEqual(canonical(reopened), canonical(baked));
  await stack.click();
  await capture("reopened");
  assert.deepEqual(errors, []);
  console.log("PASS path, presets, falloff, validation, batch undo/redo, overlap, bake, reopen");
} catch (error) {
  if (page) await page.screenshot({ path: `${dir}/failure.png` }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  if (server) await new Promise(resolve => server.httpServer.close(resolve));
  await rm(scratch, { recursive: true, force: true });
}
