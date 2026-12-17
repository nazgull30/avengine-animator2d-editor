// Real loopback Chromium timing check for the reference audio track.
//
//   npm run build
//   NODE_PATH="$PWD/../../runs/node_modules" node tests/audio-reference.mjs <capture-dir>
//
// The fixture is generated here: a 3 s mono WAV tone, so the check needs no
// committed binary asset. Every measurement is read from the panel's text
// readout, never from a screenshot.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, writeFile } from "node:fs/promises";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/audio-reference.mjs <capture-dir>");
await mkdir(dir, { recursive: true });

const SECOND = 3;
const RATE = 44100;

function wav(seconds, rate) {
  const frames = Math.round(seconds * rate);
  const data = Buffer.alloc(frames * 2);
  for (let i = 0; i < frames; i++) {
    const envelope = Math.min(1, (i / rate) * 20) * Math.min(1, (seconds - i / rate) * 20);
    const sample = Math.sin((2 * Math.PI * 440 * i) / rate) * 0.4 * Math.max(0, envelope);
    data.writeInt16LE(Math.round(sample * 32767), i * 2);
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

const fixture = `${dir}/reference-tone.wav`;
await writeFile(fixture, wav(SECOND, RATE));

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
  const readout = panel.locator(".audioReadout");
  const button = (name) => page.getByRole("button", { name, exact: true });
  const frame = async () => Number(await page.getByRole("slider", { name: "Frame" }).getAttribute("aria-valuenow"));
  const end = async () => Number(await page.getByRole("slider", { name: "Frame" }).getAttribute("aria-valuemax"));
  const settle = () => page.evaluate(() => new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

  async function sample() {
    const text = await readout.innerText();
    const match = /pos (-?[\d.]+) s · playhead (-?[\d.]+) s · Δ (-?\d+) ms/.exec(text);
    assert(match, `unreadable audio readout: ${text}`);
    return { position: Number(match[1]), playhead: Number(match[2]), drift: Number(match[3]) / 1000 };
  }

  // Seek by clicking the lane strip, which shares the transport's own scrub path.
  async function seek(fraction) {
    const lane = page.locator(".timeline .lanes").first();
    const box = await lane.boundingBox();
    await page.mouse.click(box.x + box.width * fraction, box.y + 14);
    await settle();
    await settle();
  }

  // Peak measured drift while the playhead runs; the panel restarts on a real
  // offset, so a healthy trace stays far below the 50 ms restart tolerance.
  async function watch(ms) {
    const started = Date.now();
    let peak = 0;
    let samples = 0;
    while (Date.now() - started < ms) {
      await page.waitForTimeout(35);
      const read = await sample();
      samples++;
      peak = Math.max(peak, Math.abs(read.drift));
    }
    return { peak, samples };
  }

  const wasm = page.waitForResponse((r) => r.url().endsWith(".wasm"));
  await page.goto(server.resolvedUrls.local[0]);
  assert((await wasm).ok());
  await page.locator(".stage canvas").waitFor();
  await panel.waitFor();

  // Load the synthetic track for the selected clip.
  await panel.locator('input[type="file"]').setInputFiles(fixture);
  await panel.locator(".audioIdentity").waitFor();
  const identity = await panel.locator(".audioIdentity").innerText();
  assert.match(identity, /reference-tone\.wav/);
  assert.match(identity, /3\.00 s/);
  assert.match(identity, /mono/);
  report.track = identity;
  assert.match(await panel.locator("small").innerText(), /Session only/);

  // Play from the first frame: the readout reports the audio clock, so this is a
  // real playhead-to-sound measurement.
  await seek(0.1);
  await button("Play").click();
  const run = await watch(600);
  assert(run.peak < 0.05, `playback drift ${run.peak}s`);
  report.playbackDrift = run.peak;
  report.playbackSamples = run.samples;

  // The audio clock must be running and advance at 1x, not just be parked on a
  // restarted voice; that is what proves the samples are really being played.
  assert.match(await readout.innerText(), /ctx running/);
  const rateA = await sample();
  await page.waitForTimeout(300);
  const rateB = await sample();
  const soundRate = rateB.position - rateA.position;
  const headRate = rateB.playhead - rateA.playhead;
  assert(soundRate > 0.2 && soundRate < 0.4, `the sound advanced ${soundRate}s in 300 ms`);
  assert(Math.abs(soundRate - headRate) < 0.06, `sound ${soundRate}s vs playhead ${headRate}s in 300 ms`);
  report.soundRate = soundRate;
  report.playheadRate = headRate;

  // Seek while paused, then resume: the sound must start at the seek point.
  await button("Pause").click();
  await settle();
  await seek(0.55);
  await button("Play").click();
  const forwardRun = await watch(250);
  const forward = await sample();
  assert(forward.position > 0.8, `seek forward left the sound at ${forward.position}s`);
  assert(Math.abs(forward.position - forward.playhead) < 0.05, `seek forward drift ${forward.drift}s`);
  assert(forwardRun.peak < 0.05, `seek forward playback drift ${forwardRun.peak}s`);
  report.seekForward = { position: forward.position, playhead: forward.playhead, drift: forward.drift, peak: forwardRun.peak };

  await button("Pause").click();
  await settle();
  await seek(0.2);
  await button("Play").click();
  const backwardRun = await watch(250);
  const backward = await sample();
  assert(backward.position < 0.75, `seek backward left the sound at ${backward.position}s with playhead ${backward.playhead}s`);
  assert(backward.position < forward.position, "seek backward did not move the sound back");
  assert(Math.abs(backward.position - backward.playhead) < 0.05, `seek backward drift ${backward.drift}s`);
  assert(backwardRun.peak < 0.05, `seek backward playback drift ${backwardRun.peak}s`);
  report.seekBackward = { position: backward.position, playhead: backward.playhead, drift: backward.drift, peak: backwardRun.peak };

  // Pause holds the sound still.
  await button("Pause").click();
  await settle();
  const parked = await sample();
  await page.waitForTimeout(250);
  const still = await sample();
  assert.equal(still.playhead, parked.playhead);
  assert.equal(still.position, parked.position);
  report.pauseDrift = still.drift;

  // Mute, then unmute, while the transport runs.
  await seek(0.3);
  await button("Play").click();
  await page.getByRole("button", { name: "Mute audio reference" }).click();
  assert.equal(await page.getByRole("button", { name: "Unmute audio reference" }).getAttribute("aria-pressed"), "true");
  await page.waitForTimeout(150);
  await page.getByRole("button", { name: "Unmute audio reference" }).click();
  assert.equal(await page.getByRole("button", { name: "Mute audio reference" }).getAttribute("aria-pressed"), "false");
  const unmuted = await watch(300);
  assert(unmuted.peak < 0.05, `unmuted drift ${unmuted.peak}s`);
  report.muteDrift = unmuted.peak;

  // Looping: cross the clip end while playing and check the sound wraps with it.
  const last = await end();
  if ((await button("Loop").getAttribute("aria-pressed")) !== "true") await button("Loop").click();
  assert.equal(await button("Loop").getAttribute("aria-pressed"), "true");
  await button("Pause").click();
  await settle();
  await seek(0.9);
  const before = await frame();
  assert(before > last * 0.5, `the seek before looping landed on frame ${before}`);
  await button("Play").click();
  let looped;
  for (let i = 0; i < 120; i++) {
    await page.waitForTimeout(40);
    if ((await frame()) < before) {
      await settle();
      looped = await sample();
      break;
    }
  }
  assert(looped, "the playhead never looped");
  assert(looped.position < 0.4, `the sound did not wrap: ${looped.position}s`);
  assert(Math.abs(looped.drift) < 0.05, `loop drift ${looped.drift}s`);
  const loopRun = await watch(300);
  assert(loopRun.peak < 0.05, `looped playback drift ${loopRun.peak}s`);
  report.loopDrift = looped.drift;
  report.loopPosition = looped.position;
  report.loopPlayhead = looped.playhead;
  report.loopedPlaybackDrift = loopRun.peak;
  await button("Pause").click();

  await page.reload();
  await page.locator(".stage canvas").waitFor();
  await page.locator('section[aria-label="Reference audio"]').waitFor();
  assert.equal(await page.locator(".audioIdentity").count(), 0);
  assert.match(await page.locator('section[aria-label="Reference audio"]').innerText(), /Choose audio/);

  // Re-load once more and remove it explicitly.
  const fresh = page.locator('section[aria-label="Reference audio"]');
  await fresh.locator('input[type="file"]').setInputFiles(fixture);
  await fresh.locator(".audioIdentity").waitFor();
  await page.getByRole("button", { name: "Remove audio reference" }).click();
  assert.equal(await page.locator(".audioIdentity").count(), 0);
  assert.match(await fresh.innerText(), /Choose audio/);

  assert.deepEqual(errors, []);
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser?.close();
  await server.close();
}
