// Real loopback Chromium check for the reference waveform.
//
//   npm run build
//   NODE_PATH="$PWD/../../runs/node_modules" node tests/audio-waveform.mjs <capture-dir>
//
// Two synthetic impulse WAVs are generated here, so the check needs no
// committed asset and every measurement comes from the DOM geometry, never
// from a screenshot.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, writeFile } from "node:fs/promises";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/audio-waveform.mjs <capture-dir>");
await mkdir(dir, { recursive: true });

const RATE = 48000;
const SECONDS = 3;

// Impulses at known source seconds, one sample wide, at full scale.
function wav(seconds, rate, impulses) {
  const frames = Math.round(seconds * rate);
  const data = Buffer.alloc(frames * 2);
  for (const at of impulses) {
    const frame = Math.round(at * rate);
    data.writeInt16LE(32000, frame * 2);
  }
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

const first = `${dir}/wave-first.wav`;
const second = `${dir}/wave-second.wav`;
await writeFile(first, wav(SECONDS, RATE, [0.5, 1.5, 2.5]));
await writeFile(second, wav(SECONDS, RATE, [0.25, 1.75]));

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

  const panel = page.locator('section[aria-label="Reference audio"]');
  const strip = panel.locator(".audioWaveScroll");
  const bars = panel.locator(".audioWaveScale");
  const settle = () => page.evaluate(() => new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

  const wasm = page.waitForResponse((response) => response.url().endsWith(".wasm"));
  await page.goto(server.resolvedUrls.local[0]);
  assert((await wasm).ok());
  await page.locator(".stage canvas").waitFor();
  await panel.waitFor();

  async function load(file) {
    const name = file.split("/").pop();
    await panel.locator('input[type="file"]').setInputFiles(file);
    await page.waitForFunction((expected) =>
      document.querySelector(".audioIdentity")?.textContent?.includes(expected), name);
    await panel.locator(".audioWaveContent svg rect").first().waitFor();
    await settle();
  }

  // Peak columns as content pixels: the strip scrolls them, so x is absolute.
  async function peakPixels() {
    const px = Number(await strip.getAttribute("data-px-per-second"));
    const columns = await page.evaluate(() => Array.from(
      document.querySelectorAll(".audioWaveScroll svg rect"),
      (rect) => ({ x: Number(rect.getAttribute("x")), height: Number(rect.getAttribute("height")) }),
    ));
    // Zero columns are not drawn, so cluster the remaining bars by adjacency.
    const runs = [];
    let run = [];
    for (const column of columns) {
      if (column.height <= 40) continue;
      if (run.length && column.x - run[run.length - 1] > 1.5) {
        runs.push(run);
        run = [];
      }
      run.push(column.x);
    }
    if (run.length) runs.push(run);
    return {
      px,
      runs,
      times: runs.map((xs) =>
        (xs.reduce((sum, x) => sum + x + 0.5, 0) / xs.length) / px),
    };
  }

  async function expectPeaks(times, tolerance = 2) {
    const started = Date.now();
    let seen = await peakPixels();
    while (Date.now() - started < 5000) {
      const matches = seen.times.length === times.length &&
        seen.times.every((time, index) => Math.abs(time - times[index]) * seen.px <= tolerance);
      if (matches) return seen;
      await page.waitForTimeout(50);
      seen = await peakPixels();
    }
    assert.fail(`peaks ${JSON.stringify(seen.times)} are not ${JSON.stringify(times)}`);
  }

  const offset = panel.locator(".ghostFields input").nth(0);
  const speed = panel.locator(".ghostFields input").nth(1);
  async function set(field, value) {
    await field.fill(String(value));
    await field.press("Enter");
    await settle();
  }
  const loop = panel.getByLabel("Loop audio");

  // The clip is two seconds long, so the strip spans two seconds of editor time.
  await load(first);
  assert.equal(Number(await strip.getAttribute("data-duration")), 2);
  // clientWidth excludes the strip border, which is what the scale divides by.
  const width = await strip.evaluate((element) => element.clientWidth);
  const fitted = await expectPeaks([0.5, 1.5]);
  assert(Math.abs(fitted.px - width / 2) < 1, `fit scale ${fitted.px} over ${width}px`);
  assert.deepEqual(fitted.runs.map((run) => run.length), [1, 1]);
  report.fit = { px: fitted.px, times: fitted.times };

  // Offset and speed move the peaks, exactly as they move the sound.
  await set(offset, 0.25);
  await set(speed, 2);
  const scaled = await expectPeaks([0.125, 0.625, 1.125, 1.625]);
  report.offsetSpeedLoop = scaled.times;

  // Turning the loop off drops the repeated cycle, and clamping is silence.
  await loop.uncheck();
  assert.equal(await loop.isChecked(), false);
  await expectPeaks([0.125, 0.625, 1.125]);
  await set(offset, -1);
  await set(speed, 1);
  await expectPeaks([1.5]);
  const silent = await peakPixels();
  const silentEnd = silent.px;
  assert(silent.runs[0][0] > silentEnd, "a clamped lead-in drew a peak");
  report.clamped = silent.times;

  // Looping fills the lead-in with the wrapped end of the sound.
  await loop.check();
  const wrapped = await expectPeaks([0.5, 1.5]);
  report.wrapped = wrapped.times;

  // Zoom and scroll keep the same mapping: two zoom-ins make the strip 4x wide.
  await set(offset, 0.25);
  await set(speed, 2);
  await loop.uncheck();
  await expectPeaks([0.125, 0.625, 1.125]);
  await bars.getByRole("button", { name: "Zoom in waveform" }).click();
  await bars.getByRole("button", { name: "Zoom in waveform" }).click();
  await settle();
  const zoomed = await peakPixels();
  assert(Math.abs(zoomed.px - 2 * width) < 2, `zoomed scale ${zoomed.px} for ${width}px fit`);
  const content = await page.evaluate(() =>
    document.querySelector(".audioWaveScroll .audioWaveContent").getBoundingClientRect().width);
  assert(Math.abs(content - 4 * width) < 2, `content ${content} is not 4x ${width}`);

  async function scrollTo(left) {
    await strip.evaluate((element, value) => {
      element.scrollLeft = value;
    }, left);
    await settle();
  }

  // Scroll so the second peak sits mid-strip; the first one leaves the view.
  const scroll = 0.75 * width;
  await scrollTo(scroll);
  const scrolled = await peakPixels();
  assert.equal(scrolled.times.length, 1, `scroll drew ${scrolled.times.length} peaks`);
  assert(Math.abs(scrolled.times[0] - 0.625) * scrolled.px <= 2,
    `peak at ${scrolled.times[0]}s after scrolling`);
  const barrier = page.locator(".audioWaveScroll svg rect").first();
  const stripBox = await strip.boundingBox();
  const barBox = await barrier.boundingBox();
  assert(Math.abs(barBox.x - (stripBox.x - scroll + Number(await barrier.getAttribute("x")))) < 1.5,
    "a scrolled bar is not at its content pixel");

  // Scroll again: the third peak comes in, the second leaves.
  await scrollTo(1.5 * width);
  const later = await peakPixels();
  assert.equal(later.times.length, 1, `second scroll drew ${later.times.length} peaks`);
  assert(Math.abs(later.times[0] - 1.125) * later.px <= 2,
    `peak at ${later.times[0]}s after the second scroll`);
  report.scrolled = { px: later.px, scroll: 1.5 * width, times: later.times };

  // The waveform cursor and the timeline playhead sit at the same editor time.
  await bars.getByRole("button", { name: "Fit waveform" }).click();
  await bars.getByRole("button", { name: "Zoom in waveform" }).click();
  await settle();
  await scrollTo(0.2 * width);
  const lanes = page.locator(".timeline .lanes").first();
  const laneBox = await lanes.boundingBox();
  const seek = 0.625;
  await page.mouse.click(laneBox.x + laneBox.width * (seek / 2), laneBox.y + 14);
  await settle();
  const headBox = await panel.locator(".audioWaveHead").boundingBox();
  const headStrip = await strip.boundingBox();
  const headScale = Number(await strip.getAttribute("data-px-per-second"));
  const marker = headBox.x + headBox.width / 2;
  const mapped = headStrip.x - 0.2 * width + Number(await panel.locator(".audioWaveHead").getAttribute("data-time")) * headScale;
  assert(Math.abs(marker - mapped) < 2,
    `the waveform cursor ${marker} is not on the mapped playhead ${mapped}`);
  const timeline = await page.locator(".timeline .playhead").boundingBox();
  const scrolledLeft = await strip.evaluate((element) => element.scrollLeft);
  const waveTime = (marker - headStrip.x + scrolledLeft) / headScale;
  const laneTime = ((timeline.x + timeline.width / 2) - laneBox.x) / laneBox.width * 2;
  assert(Math.abs(waveTime - laneTime) < 2 / headScale,
    `waveform cursor time ${waveTime}s and timeline playhead time ${laneTime}s disagree`);
  report.cursor = { waveTime, laneTime };

  // Replacement draws the new file; removal drops the strip.
  await load(second);
  await bars.getByRole("button", { name: "Fit waveform" }).click();
  await settle();
  assert.match(await panel.locator(".audioIdentity").innerText(), /wave-second\.wav/);
  const replaced = await expectPeaks([0.25, 1.75]);
  report.replaced = replaced.times;
  await page.getByRole("button", { name: "Remove audio reference" }).click();
  assert.equal(await panel.locator(".audioWave").count(), 0);

  assert.deepEqual(errors, []);
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser?.close();
  await server.close();
}
