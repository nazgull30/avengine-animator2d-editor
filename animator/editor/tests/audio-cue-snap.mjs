// Real loopback Chromium check for audio cue markers and key snapping.
//
//   npm run build
//   NODE_PATH="$PWD/../../runs/node_modules" node tests/audio-cue-snap.mjs <capture-dir>
//
// A synthetic impulse WAV is generated here, so the check needs no committed
// asset, and every measurement comes from the DOM geometry and the saved
// document, never from a screenshot. The markers respect offset, speed, loop,
// zoom and scroll; a snap is one revision, refuses a collision and a locked key
// and is undone once.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/audio-cue-snap.mjs <capture-dir>");
await mkdir(dir, { recursive: true });

const RATE = 48000;
const SECONDS = 3;

// Impulses at known source seconds, one sample wide, at full scale.
function wav(seconds, rate, impulses) {
  const frames = Math.round(seconds * rate);
  const data = Buffer.alloc(frames * 2);
  for (const at of impulses) data.writeInt16LE(32000, Math.round(at * rate) * 2);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

const track = `${dir}/cue-impulses.wav`;
await writeFile(track, wav(SECONDS, RATE, [0.5, 1.5, 2.5]));

// The fixture clip is one second; a two second clip holds two loop cycles of a
// three second sound at speed 2, which is what the marker mapping is checked on.
const rig = JSON.parse(await readFile("../crates/schema/tests/fixtures/rig_v1.json", "utf8"));
rig.constraints = [];
const clip = rig.clips[0];
clip.duration_s = 2;
const laneOf = (node) => clip.transform_tracks.find((entry) => entry.node === node);
// A translation key already on a moment the markers will reach.
laneOf("body").translation.push({
  ...laneOf("body").translation[0],
  time_s: 1.625,
});
// One protected rotation key, so a snap that would move it must be refused.
rig.locked_keys = [{ clip: clip.id, node: "arm", channel: "rotation", time_s: 0.4 }];

const server = await preview({ preview: { host: "127.0.0.1", port: 0, open: false } });
let browser;
const report = {};
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: [
      "--use-angle=swiftshader",
      "--enable-unsafe-swiftshader",
      "--autoplay-policy=no-user-gesture-required",
    ],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));

  const button = (name) => page.getByRole("button", { name, exact: true });
  const key = (name, time) => button(`${name} key at ${time}s`);
  const joint = (name) => page.locator(".tree").getByText(name, { exact: true }).click();
  const panel = page.locator('section[aria-label="Reference audio"]');
  const strip = panel.locator(".audioWaveScroll");
  const cues = panel.locator(".audioWaveCue");
  const bars = panel.locator(".audioWaveScale");
  const readout = panel.locator(".audioCueReadout");
  const alert = page.getByRole("alert").first();
  const settle = () => page.evaluate(() => new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

  const wasm = page.waitForResponse((response) => response.url().endsWith(".wasm"));
  await page.goto(server.resolvedUrls.local[0]);
  assert((await wasm).ok());
  await page.locator(".stage canvas").waitFor();
  await panel.waitFor();

  const picker = page.waitForEvent("filechooser");
  await button("Open").click();
  await (await picker).setFiles({
    name: "cue-snap.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(rig)),
  });
  await page.locator(".tree").getByText("Arm", { exact: true }).click();

  async function save(label) {
    const pending = page.waitForEvent("download");
    await button("Save JSON").click();
    const file = `${dir}/${label}.json`;
    await (await pending).saveAs(file);
    return JSON.parse(await readFile(file, "utf8"));
  }
  const rotations = (doc) =>
    doc.clips[0].transform_tracks.find((entry) => entry.node === "arm").rotation;

  const file = panel.locator('input[type="file"]');
  await file.setInputFiles(track);
  await page.waitForFunction(() =>
    document.querySelector(".audioIdentity")?.textContent?.includes("cue-impulses.wav"));
  await strip.locator("svg rect").first().waitFor();
  await settle();

  const offset = panel.locator(".ghostFields input").nth(0);
  const speed = panel.locator(".ghostFields input").nth(1);
  async function set(field, value) {
    await field.fill(String(value));
    await field.press("Enter");
    await settle();
  }
  async function seek(time_s) {
    const lanes = page.locator(".timeline .lanes").first();
    const box = await lanes.boundingBox();
    // The clip is two seconds, so the lane spans exactly that much editor time.
    await page.mouse.click(box.x + box.width * (time_s / 2), box.y + 14);
    await settle();
  }

  // A marker is drawn on the pixel its mapped editor time names, at any zoom.
  async function markerPixel(label) {
    const marker = page.getByRole("button", { name: label, exact: true });
    await marker.waitFor();
    const px = Number(await strip.getAttribute("data-px-per-second"));
    const time_s = Number(await marker.getAttribute("data-time"));
    // The content box scrolls inside the strip, so it is the pixel origin.
    const contentBox = await panel.locator(".audioWaveContent").boundingBox();
    const box = await marker.boundingBox();
    const mapped = contentBox.x + time_s * px;
    // The hit target is 9px wide and centred a half pixel past the mapped time.
    assert(Math.abs(box.x + box.width / 2 - (mapped + 0.5)) < 1.5,
      `${label} is drawn at ${box.x + box.width / 2}px, not on ${mapped}px`);
    return { px, time_s, mapped };
  }

  const base = await save("base");

  // The clip is two seconds long, so the strip spans two seconds of editor time.
  assert.equal(Number(await strip.getAttribute("data-duration")), 2);
  assert.equal(await readout.innerText(), "0 markers");

  // Marking does not touch the document: markers are session state.
  await seek(0.5);
  await button("Add audio marker at playhead").click();
  await settle();
  assert.equal(await readout.innerText(), "1 marker · selected 0.5 s");
  assert.equal(await cues.count(), 1);
  assert.equal(await panel.locator(".audioWaveCue[data-cue='0.5']").getAttribute("data-cycle"), "0");
  assert.deepEqual(await save("marked"), base);
  report.marked = await markerPixel("Audio marker at 0.5 s");

  // Offset and speed move the marker exactly where the hit is heard.
  await set(offset, 0.25);
  assert.equal(await readout.innerText(), "1 marker · selected 0.25 s");
  report.offset = await markerPixel("Audio marker at 0.25 s");
  await set(speed, 2);
  assert.equal(await cues.count(), 2, "speed 2 repeats the three second sound twice");
  // The selected repetition follows the new mapping instead of keeping a stale time.
  assert.equal(await readout.innerText(), "1 marker · selected 0.125 s");
  // The second cycle of the loop is one source period later.
  const second = panel.locator(".audioWaveCue[data-cycle='1']");
  assert.equal(Number(await second.getAttribute("data-time")), 1.625);
  await second.click();
  await settle();
  assert.equal(await readout.innerText(), "1 marker · selected 1.625 s");
  assert.equal(await second.getAttribute("aria-pressed"), "true");
  report.repeated = await markerPixel("Audio marker at 1.625 s");

  // Zoom and scroll keep the mapping: the marker stays on its own pixel.
  await bars.getByRole("button", { name: "Zoom in waveform" }).click();
  await bars.getByRole("button", { name: "Zoom in waveform" }).click();
  await settle();
  await strip.evaluate((element) => {
    element.scrollLeft = element.scrollWidth * 0.65;
  });
  await settle();
  const zoomed = await markerPixel("Audio marker at 1.625 s");
  assert(zoomed.px > report.repeated.px, "the zoom did not change the scale");
  report.zoomed = zoomed;
  await second.click();
  await settle();
  assert.equal(await readout.innerText(), "1 marker · selected 1.625 s");

  // Snap: the selected key lands on the marker's editor time in one revision.
  await key("Rotation", 0).click();
  await button("Snap key to audio marker").click();
  await settle();
  const snapped = await save("snapped");
  const times = rotations(snapped).map((entry) => entry.time_s);
  assert(times.includes(1.625), `snapped key is at ${JSON.stringify(times)}`);
  assert(!times.includes(0), "the snapped key still sits at its old time");
  assert.equal(rotations(snapped).find((entry) => entry.time_s === 1.625).value,
    rotations(base).find((entry) => entry.time_s === 0).value, "the key value survives");
  report.snapped = times;

  // One undo restores the document; one redo re-applies the same single edit.
  await button("Undo").click();
  assert.deepEqual(await save("undone"), base);
  await button("Redo").click();
  assert.deepEqual(await save("redone"), snapped);
  await button("Undo").click();
  assert.deepEqual(await save("undone-again"), base);

  // A destination an untouched key claims refuses the whole snap.
  await button("First frame").click();
  await joint("Body");
  await key("Position", 0).click();
  await button("Snap key to audio marker").click();
  assert.match(await alert.innerText(), /untouched key already occupies body translation at 1.625s/);
  assert.deepEqual(await save("refused-collision"), base);

  // A locked key cannot be snapped, and the refusal leaves everything alone.
  await joint("Arm");
  await key("Rotation", 0.4).click();
  await button("Snap key to audio marker").click();
  assert.match(await alert.innerText(), /is locked/);
  assert.deepEqual(await save("refused-lock"), base);

  // Removal drops one marker and its repetitions, and edits nothing else.
  // Fit again so both cycles of the remaining marker are inside the window.
  await bars.getByRole("button", { name: "Fit waveform" }).click();
  await settle();
  await seek(1);
  await button("Add audio marker at playhead").click();
  await settle();
  assert.equal(await readout.innerText(), "2 markers · selected 1 s");
  await button("Remove audio marker").click();
  await settle();
  assert.equal(await readout.innerText(), "1 marker");
  assert.equal(await cues.count(), 2, "the first marker keeps both loop cycles");
  assert.equal(await panel.locator(".audioWaveCue[data-cue='0.5']").count(), 2);
  await second.click();
  await button("Remove audio marker").click();
  await settle();
  assert.equal(await cues.count(), 0);
  assert.equal(await readout.innerText(), "0 markers");
  assert.equal(await button("Remove audio marker").isDisabled(), true);
  assert.equal(await button("Snap key to audio marker").isDisabled(), true);
  assert.deepEqual(await save("removed"), base);

  assert.deepEqual(errors, []);
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser?.close();
  await server.close();
}
