import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/layerui.mjs <capture-dir>");
await mkdir(dir, { recursive: true });
const server = await preview({ preview: { host: "127.0.0.1", port: 0, open: false } });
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
  page.on("pageerror", e => errors.push(e.message));
  const click = name => page.getByRole("button", { name, exact: true }).click();
  const field = name => page.locator(".layerManager").getByLabel(name, { exact: true }).and(page.locator("input, select"));
  const manage = () => click("Layers and masks");
  const close = () => click("Close layers and masks");
  const alert = async pattern => assert.match(await page.locator(".layerManager [role=alert]").innerText(), pattern);
  const canvas = page.locator(".stage canvas");
  async function capture(name) {
    await page.mouse.move(0, 0);
    await page.screenshot({ path: `${dir}/1280x720-${name}.png` });
    return canvas.screenshot();
  }
  async function save(name) {
    const pending = page.waitForEvent("download");
    await click("Save JSON");
    const path = `${dir}/${name}.json`;
    await (await pending).saveAs(path);
    return JSON.parse(await readFile(path, "utf8"));
  }
  async function open(path) {
    const previous = await canvas.elementHandle();
    const pending = page.waitForEvent("filechooser");
    await click("Open");
    await (await pending).setFiles(path);
    await previous.waitForElementState("hidden");
    await canvas.waitFor();
  }
  await page.goto(server.resolvedUrls.local[0]);
  await canvas.waitFor();
  const fixture = await save("orbit");
  fixture.clips[0].transform_tracks.find(t => t.node === "root").rotation[0].value = 0.4;
  await writeFile(`${dir}/fixture.json`, JSON.stringify(fixture));
  await open(`${dir}/fixture.json`);
  await click("Show skeleton");
  await click("Zoom in");
  const bounds = await canvas.boundingBox();
  const baseline = await capture("before");
  await manage();
  await click("Delete layer");
  await alert(/Move its slots/);
  await field("Locked").check();
  await field("Visible").click();
  await alert(/Unlock/);
  assert(await field("Visible").isChecked());
  await capture("locked");
  await close();
  const locked = await save("locked");
  assert(locked.layers[0].locked);
  await click("Undo");
  assert.deepEqual(await save("unlocked"), fixture);
  await click("Redo");
  assert.deepEqual(await save("relocked"), locked);
  await manage();
  await field("Locked").uncheck();
  await field("Visible").uncheck();
  await close();
  const hidden = await capture("hidden");
  assert(!hidden.equals(baseline));
  await click("Undo");
  assert((await capture("restored")).equals(baseline));
  await manage();
  await click("New layer");
  await field("Layer name").fill("Guides");
  await click("Create layer");
  await field("Layer name").fill("Background");
  await click("Rename layer");
  await click("Move back");
  await close();
  const moved = await save("moved");
  assert.deepEqual(moved.layers.map(l => l.name), ["Background", "Body"]);
  await manage();
  await click("Move forward");
  await click("Delete layer");
  await click("New mask");
  await field("Mask name").fill("Portrait");
  await page.getByRole("checkbox", { name: /Head slot.head/ }).check();
  await page.getByRole("checkbox", { name: /Head head/ }).check();
  await click("Create mask");
  await capture("membership");
  await page.locator(".lmList > button").first().click();
  await field("Layer mask").selectOption("mask-portrait");
  await close();
  const portrait = await capture("portrait");
  assert(!portrait.equals(baseline) && !portrait.equals(hidden));
  await manage();
  await page.locator(".lmList > button").last().click();
  await click("Delete mask");
  await alert(/Clear the assignment/);
  await field("Active clip mask").selectOption("mask-portrait");
  await close();
  const clipped = await capture("clipped");
  assert(!clipped.equals(portrait));
  assert.deepEqual(await canvas.boundingBox(), bounds);
  const assigned = await save("assigned");
  assert.equal(assigned.layers.length, 1);
  assert.equal(assigned.layers[0].mask, "mask-portrait");
  assert.equal(assigned.clips[0].mask, "mask-portrait");
  assert.deepEqual(assigned.masks[0].nodes, ["head"]);
  assert.deepEqual(assigned.masks[0].slots, ["slot.head"]);
  await manage();
  await page.locator(".lmList > button").last().click();
  await field("Mask name").fill("Everything else");
  await field("Invert membership").check();
  await click("Save mask");
  await close();
  assert(!(await capture("inverted")).equals(clipped));
  const edited = await save("edited");
  assert.equal(edited.masks[0].name, "Everything else");
  assert(edited.masks[0].invert);
  await click("Undo");
  assert.deepEqual(await save("undo"), assigned);
  await click("Redo");
  assert.deepEqual(await save("redo"), edited);
  await open(`${dir}/edited.json`);
  assert.deepEqual(await save("reopened"), edited);
  await manage();
  await field("Layer mask").selectOption("");
  await page.locator(".lmList > button").last().click();
  await click("Delete mask");
  await alert(/Clear the assignment/);
  await field("Active clip mask").selectOption("");
  await click("Delete mask");
  await page.keyboard.press("Escape");
  assert.deepEqual(await save("clean"), fixture);
  // Overlap two attachments so layer priority, not the slot draw order,
  // decides which one covers the other.
  const overlap = structuredClone(fixture);
  overlap.layers.push({ ...overlap.layers[0], id: "face", name: "Face" });
  overlap.slots.find(s => s.id === "slot.head").layer = "face";
  overlap.slots.find(s => s.id === "slot.chest").bone = "head";
  await writeFile(`${dir}/overlap.json`, JSON.stringify(overlap));
  await open(`${dir}/overlap.json`);
  const front = await capture("front");
  await manage();
  await click("Move forward");
  await close();
  assert(!(await capture("behind")).equals(front));
  await click("Undo");
  assert((await capture("order-restored")).equals(front));
  assert.deepEqual(errors, []);
  console.log("PASS layers, guards, masks, sampled visibility and transforms, history, viewport bounds, export/reopen");
} catch (error) {
  await page?.screenshot({ path: `${dir}/failure.png` }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  await server.close();
}
