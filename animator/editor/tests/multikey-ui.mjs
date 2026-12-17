import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { preview } from "vite";
const { chromium } = createRequire(import.meta.url)("playwright");
const [, , dir, outDir = "dist"] = process.argv;
assert(dir, "Usage: node tests/multikey-ui.mjs <capture-dir> [vite-outDir]");
await mkdir(dir, { recursive: true });
const server = await preview({ build: { outDir }, preview: { host: "127.0.0.1", port: 0, open: false } });
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const button = name => page.getByRole("button", { name, exact: true });
  const key = (name, time) => button(`${name} key at ${time}s`);
  const joint = name => page.locator(".tree").getByText(name, { exact: true }).click();
  const toggle = { modifiers: ["Control"] };
  const count = async n => assert.equal(await page.locator(".multiKeys strong").innerText(), `${n} ${n === 1 ? "key" : "keys"} selected`);
  async function save(label) {
    const pending = page.waitForEvent("download");
    await button("Save JSON").click();
    const file = `${dir}/${label}.json`;
    await (await pending).saveAs(file);
    return JSON.parse(await readFile(file, "utf8"));
  }
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").waitFor();
  const rig = JSON.parse(await readFile("../crates/schema/tests/fixtures/rig_v1.json", "utf8"));
  rig.constraints = [];
  const tracks = doc => doc.clips[0].transform_tracks;
  const [body, arm] = tracks(rig);
  body.translation.splice(1, 0, { ...body.translation[0], time_s: 0.2 });
  arm.scale.splice(1, 0, { ...arm.scale[0], time_s: 0.4 });
  const picker = page.waitForEvent("filechooser");
  await button("Open").click();
  await (await picker).setFiles({ name: "rig.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(rig)) });
  await joint("Arm");
  const base = await save("base");
  await key("Rotation", 0).click();
  await key("Rotation", 0.8).click({ modifiers: ["Shift"] });
  await count(3);
  await key("Rotation", 0).click(toggle);
  await key("Scale", 0.4).click(toggle);
  await joint("Body");
  await key("Position", 0.2).click(toggle);
  await count(4);
  await joint("Arm");
  assert.equal(await page.locator('.timelineKey[aria-pressed="true"]').count(), 3);
  for (const [label, width, height] of [["wide", 1440, 900], ["narrow", 960, 720]]) {
    await page.setViewportSize({ width, height });
    assert(await page.locator(".multiKeys").evaluate(el => el.scrollWidth <= el.clientWidth));
    await page.screenshot({ path: `${dir}/${label}.png` });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  const timing = page.getByLabel("Timing factor");
  await timing.fill("0.5");
  await timing.press("Delete");
  await count(4);
  await timing.fill("0.5");
  await timing.press("Tab");
  await page.keyboard.press("Control+c");
  await page.keyboard.press("Escape");
  await count(0);
  await button("First frame").click();
  await button("Next frame").click();
  await page.keyboard.press("Control+v");
  await count(4);
  const refs = [[0, "translation", 1], [1, "rotation", 1], [1, "rotation", 2], [1, "scale", 1]];
  async function verify(label, transform, paste = false) {
    const expected = structuredClone(base);
    for (const [i, channel, index] of refs) {
      const lane = tracks(expected)[i][channel];
      const k = lane[index];
      if (paste) lane.push({ ...k, time_s: transform(k.time_s) });
      else k.time_s = transform(k.time_s);
    }
    for (const track of tracks(expected)) for (const name of ["translation", "rotation", "scale"]) track[name].sort((a,b) => a.time_s - b.time_s);
    assert.deepEqual(await save(label), expected);
    await button("Undo").click();
    await count(0);
    assert.deepEqual(await save(`${label}-undo`), base);
    await button("Redo").click();
    assert.deepEqual(await save(`${label}-redo`), expected);
    await button("Undo").click();
    await count(0);
  }
  await verify("paste", t => 1 / 24 + (t - 0.2), true);
  async function pick() {
    await joint("Body");
    await key("Position", 0.2).click();
    await joint("Arm");
    await key("Scale", 0.4).click(toggle);
    await key("Rotation", 0.4).click(toggle);
    await key("Rotation", 0.8).click(toggle);
    await count(4);
  }
  await pick();
  await timing.fill("2");
  await button("Scale time").click();
  await page.getByRole("alert").waitFor();
  await count(4);
  assert.deepEqual(await save("refused"), base);
  await timing.fill("0.5");
  await button("Scale time").click();
  await count(4);
  await verify("scaled", t => 0.2 + (t - 0.2) * 0.5);
  // A timing scale around the playhead frame holds that frame fixed even when
  // no key sits on it, and moves keys on both sides across every channel.
  await pick();
  await page.getByLabel("Timing pivot").selectOption("playhead");
  await timing.fill("0.5");
  await button("Scale time").click();
  await count(4);
  await verify("stretched-frame", t => 0.8 + (t - 0.8) * 0.5);
  // A destination occupied by an untouched key rejects the whole stretch.
  await joint("Arm");
  await key("Rotation", 0.4).click();
  await key("Rotation", 0.8).click(toggle);
  await count(2);
  await timing.fill("2");
  await button("Scale time").click();
  assert.match(
    await page.getByRole("alert").first().innerText(),
    /untouched key already occupies arm rotation at 0s/,
  );
  await count(2);
  assert.deepEqual(await save("refused-stretch-collision"), base);
  await button("Clear key selection").click();
  await count(0);
  // A locked bone rejects the stretch before any key moves or history opens.
  await button("Lock selected bone").click();
  await button("Unlock selected bone").waitFor();
  await key("Rotation", 0.4).click();
  await key("Rotation", 0.8).click(toggle);
  await count(2);
  await timing.fill("0.5");
  await button("Scale time").click();
  assert.match(
    await page.getByRole("alert").first().innerText(),
    /bone "arm" is locked/,
  );
  await count(2);
  const refusedStretchLock = await save("refused-stretch-lock");
  delete refusedStretchLock.locked_bones;
  assert.deepEqual(refusedStretchLock, base);
  await button("Unlock selected bone").click();
  await button("Lock selected bone").waitFor();
  await timing.fill("1.5");
  await pick();
  await page.keyboard.press("Shift+ArrowRight");
  await count(4);
  await verify("nudged", t => t + 1 / 24);
  // A locked bone refuses the whole group: no key moves and no history opens.
  await joint("Arm");
  await button("Lock selected bone").click();
  await button("Unlock selected bone").waitFor();
  await pick();
  await page.keyboard.press("Shift+ArrowRight");
  assert.match(
    await page.getByRole("alert").first().innerText(),
    /bone "arm" is locked/,
  );
  await count(4);
  const refusedLock = await save("refused-lock");
  delete refusedLock.locked_bones;
  assert.deepEqual(refusedLock, base);
  await button("Unlock selected bone").click();
  await button("Lock selected bone").waitFor();
  await pick();
  const box = await key("Rotation", 0.8).boundingBox();
  const lane = await page.getByRole("slider", { name: "Frame" }).boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - lane.width / 12, y, { steps: 5 });
  await page.mouse.up();
  await count(4);
  await verify("dragged", t => t - 2 / 24);
  await pick();
  await page.keyboard.press("Delete");
  await count(0);
  const deleted = structuredClone(base);
  for (const [i, channel, index] of refs.reverse()) tracks(deleted)[i][channel].splice(index, 1);
  assert.deepEqual(await save("deleted"), deleted);
  await button("Undo").click();
  assert.deepEqual(await save("restored"), base);
  await pick();
  await button("Graph").click();
  await count(4);
  await button("Animate").click();
  await count(4);
  assert.deepEqual(errors, []);
  console.log("Range, cross-joint selection, shortcuts, timing scale, nudge, drag, deletion, fractional keys, interpolation, one-step undo and redo, and a locked-group rollback passed");
} finally {
  await browser?.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}
