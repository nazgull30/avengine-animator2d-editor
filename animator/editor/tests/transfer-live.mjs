import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/transfer-live.mjs <capture-dir>");
await mkdir(dir, { recursive: true });
const orbit = JSON.parse(await readFile("demo/orbit.json", "utf8"));
const head = (doc) => doc.skeleton.nodes.find((n) => n.id === "head");
const motion = (clip) => clip.transform_tracks.find((t) => t.node === "head");
const file = (doc) => ({
  name: "orbit.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(doc)),
});
// Distinct, non-identity rests distinguish scaling the motion from scaling the pose.
orbit.masks = [{ id: "face", name: "Face", nodes: ["head"], slots: [], invert: false }];
head(orbit).rest = { translation: { x: 2, y: 82 }, rotation_rad: -0.25, scale: { x: 1.5, y: 1 } };
const source = structuredClone(orbit);
head(source).rest = { translation: { x: 4, y: 60 }, rotation_rad: 0.25, scale: { x: 2, y: 0.5 } };
const wave = source.clips[0];
const key = (value) => ({ time_s: 0.5, value, interpolation: { mode: "linear" } });
motion(wave).translation = [key({ x: 12, y: 70 })];
motion(wave).scale = [key({ x: 3, y: 0.375 })];
wave.events.push({ time_s: 0.5, id: "nod", payload: { count: "1" } });
wave.attachment_tracks.push({ slot: "slot.thigh.L", keys: [{ time_s: 0.5, attachment: "orbit.thigh.L" }] });
wave.draw_order_tracks.push({ slot: "slot.thigh.L", keys: [{ time_s: 0.5, draw_order: 15 }] });
source.clips.push({ ...wave, id: "masked", name: "Masked", mask: "face" });

const speed = 2, amplitude = 0.5;
function checkMotion(from, before, original, copy, x = 1, y = 1) {
  const a = head(from).rest, b = head(before).rest;
  const src = motion(original), dst = motion(copy);
  assert.equal(copy.duration_s, original.duration_s / speed);
  assert.ok(src.rotation.some((k) => k.value !== a.rotation_rad));
  for (const channel of ["translation", "rotation", "scale"]) {
    assert.equal(dst[channel].length, src[channel].length);
    for (const [i, k] of src[channel].entries()) {
      const out = dst[channel][i];
      assert.equal(out.time_s, k.time_s / speed);
      assert.deepEqual(out.interpolation, k.interpolation);
      const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-6,
        `${channel}[${i}]: ${actual} != ${expected}`);
      if (channel === "rotation") near(out.value, b.rotation_rad - amplitude * (k.value - a.rotation_rad));
      else if (channel === "translation") {
        near(out.value.x, b.translation.x - amplitude * x * (k.value.x - a.translation.x));
        near(out.value.y, b.translation.y + amplitude * y * (k.value.y - a.translation.y));
      } else for (const axis of ["x", "y"]) {
        near(out.value[axis], b.scale[axis] * (1 + amplitude * (k.value[axis] / a.scale[axis] - 1)));
      }
    }
  }
}

const server = await preview({
  build: { outDir: process.env.TRANSFER_DIST ?? "dist" },
  preview: { host: "127.0.0.1", port: 0, open: false },
});
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const click = (name) => button(name).click();
  const field = (name) => page.getByLabel(name, { exact: true });
  const capture = (name) => page.screenshot({ path: `${dir}/1280x720-${name}.png` });
  const alert = page.locator(".transfer [role=alert]");
  async function open(input, name) {
    const picker = page.waitForEvent("filechooser");
    // A project that changed since it was opened asks before the file replaces
    // it; an accepted confirm is the intended answer for these fixtures.
    const acceptConfirm = (dialog) => {
      if (dialog.type() === "confirm") void dialog.accept();
    };
    page.on("dialog", acceptConfirm);
    try {
      await click("Open");
      await (await picker).setFiles(input);
      // The visible name is the document's own name; the title attribute is the
      // file it was read from, so either identifies the committed project.
      await page.waitForFunction((wanted) => {
        const shown = document.querySelector("footer .documentName");
        if (!shown) return false;
        return shown.getAttribute("title") === wanted || (shown.textContent ?? "").includes(wanted);
      }, name);
    } finally {
      page.off("dialog", acceptConfirm);
    }
  }
  async function save(label) {
    const download = page.waitForEvent("download");
    await click("Save JSON");
    const path = `${dir}/${label}.json`;
    await (await download).saveAs(path);
    return JSON.parse(await readFile(path, "utf8"));
  }
  async function range(name, value) {
    await field(name).evaluate((el, n) => {
      el.valueAsNumber = n;
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }, value);
    assert.equal(Number(await field(name).inputValue()), value);
  }
  async function start(input, id) {
    await click("Transfer clip");
    await field("Source project").setInputFiles(input);
    const select = page.getByRole("combobox", { name: "Source clip" });
    await alert.or(select).waitFor();
    if (await alert.isVisible()) throw Error(await alert.innerText());
    await select.selectOption(id);
    await range("Speed", speed);
    await range("Amplitude", amplitude);
    await field("Mirror").check();
    await field("Select source subtree").selectOption("head");
  }
  async function transfer(label, before, original) {
    const id = await field("New clip ID").inputValue();
    await click("Preview transfer");
    await alert.or(field("Preview time")).waitFor();
    if (await alert.isVisible()) throw Error(await alert.innerText());
    await page.locator("dialog canvas").waitFor();
    assert.equal(Number(await field("Preview time").getAttribute("max")), original.duration_s / speed);
    await range("Preview time", 0.25);
    await page.getByText(/Preview · 0.250/).waitFor();
    await capture(`${label}-preview`);
    await click("Insert clip");
    assert.equal(await field("Clip").inputValue(), id);
    await capture(`${label}-insert`);
    const after = await save(`${label}-insert`);
    const copy = after.clips.pop();
    assert.equal(copy.id, id);
    // The session may normalize signed zero in slot offsets.
    assert.equal(JSON.stringify(after), JSON.stringify(before));
    await click("Undo");
    assert.equal(JSON.stringify(await save(`${label}-undo`)), JSON.stringify(before));
    return copy;
  }
  function subset(copy) {
    assert.deepEqual(copy.transform_tracks.map((t) => t.node), ["head"]);
    for (const field of ["attachment_tracks", "draw_order_tracks", "events"]) assert.deepEqual(copy[field], []);
  }

  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").waitFor();
  await open(file(orbit), orbit.name);
  const before = await save("orbit");
  await start(file(source), "masked");
  await page.locator(".transferOptions summary").click();
  await page.locator(".toJoints input:checked").uncheck();
  assert.ok(await button("Preview transfer").isDisabled());
  await page.locator(".transfer form").evaluate((form) => form.requestSubmit());
  assert.match(await alert.innerText(), /at least one source joint/);
  assert.equal(await button("Insert clip").count(), 0);
  await capture("empty");
  await page.locator(".transferOptions summary").click();
  await field("Select source subtree").selectOption("head");
  await click("Preview transfer");
  await alert.waitFor();
  console.log("Masked subset:", await alert.innerText());
  assert.match(await alert.innerText(), /mask.*face.*subset/i);
  assert.equal(await button("Insert clip").count(), 0);
  await capture("masked");
  await click("Full body");
  const full = await transfer("full", before, wave);
  assert.equal(full.mask, "face");
  assert.equal(full.transform_tracks.length, wave.transform_tracks.length);
  assert.deepEqual(full.events, [{ ...wave.events[0], time_s: 0.25 }]);
  assert.equal(full.attachment_tracks[0].keys[0].time_s, 0.25);
  assert.deepEqual(full.draw_order_tracks[0].keys, [{ time_s: 0.25, draw_order: 15 }]);
  checkMotion(source, before, wave, full);
  await start(file(source), wave.id);
  await field("Translation X").fill("1.5");
  await field("Translation Y").fill("2");
  const part = await transfer("subset", before, wave);
  subset(part);
  checkMotion(source, before, wave, part, 1.5, 2);

  // A second project pair: the shipped example as source and the editor demo as
  // target. They share most joint ids and the example carries two extra joints,
  // so the transfer has to drop what the target cannot take.
  const exampleRon = "../../examples/orbit/animator.ron";
  await page.locator(".stage canvas").waitFor();
  await open(exampleRon, "animator.ron");
  const example = await save("example");
  const reach = example.clips[0];
  assert.ok(reach.transform_tracks.length > 0, "the example clip carries no motion");
  await open(file(orbit), "orbit.json");
  const demoBefore = await save("orbit-target");
  await start(exampleRon, reach.id);
  const cross = await transfer("cross", demoBefore, reach);
  const targetNodes = demoBefore.skeleton.nodes.map((node) => node.id);
  // The transfer was narrowed to the head subtree, so only that joint arrives and
  // the target project takes every track it produced.
  subset(cross);
  for (const track of cross.transform_tracks)
    assert.ok(targetNodes.includes(track.node), `${track.node} is not a target joint`);
  assert.deepEqual(errors, []);
  console.log(browser.version(), "PASS: empty/masked guards, full body, head subset, example → demo clip, preview/insert/export/undo");
} finally {
  await browser?.close();
  await server.close();
}
