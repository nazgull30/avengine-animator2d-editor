// node tests/reference-video.mjs <capture-dir>
//
// Generates synthetic time-coded footage in the browser, loads it as the Ghost
// reference in real loopback Chromium and reads the presented frame back from
// the video pixels. Forward and backward seeks, speed, offset and loop wrapping
// must each present the frame that the editor time maps to, and a loaded
// reference must leave exported GIF and JSON bytes untouched.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, readFile } from 'node:fs/promises';
import { createServer } from 'vite';
import { mapSourceTime } from '../src/reference/media.ts';

const { chromium } = createRequire(import.meta.url)('playwright');
const [dir] = process.argv.slice(2);
assert(dir, 'Usage: node tests/reference-video.mjs <capture-dir>');
await mkdir(dir, { recursive: true });

// Eight full-height stripes spell the frame index in binary. Large blocks
// survive lossy VP8 encoding, so the decoded index is exact rather than a
// colour guess.
const FPS = 10;
const FRAMES = 60;
const EDGE = 360;
const BITS = 8;

const server = await createServer({
  server: { host: '127.0.0.1', port: 0, open: false },
  logLevel: 'error',
});
let browser;
try {
  await server.listen();
  // Forcing GL through --use-angle=swiftshader breaks both video seeking and
  // video-to-canvas readback, so the stage only opts into software WebGL.
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH,
    args: ['--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const button = name => page.getByRole('button', { name, exact: true });
  const ghost = page.getByRole('region', { name: 'Ghost reference' });
  const stage = page.locator('.stage');
  const video = stage.locator('.ghostMedia video');
  async function save(tag, gif) {
    if (gif) {
      await button('Export Video').click();
      const dialog = page.getByRole('dialog', { name: 'Export Video' });
      await dialog.getByLabel('GIF', { exact: true }).check();
      await button('Export GIF').click();
      await dialog.getByRole('link', { name: 'Download GIF' }).waitFor({ timeout: 90000 });
    }
    const download = page.waitForEvent('download');
    await (gif ? page.getByRole('link', { name: 'Download GIF' }) : button('Save JSON')).click();
    const file = await download;
    const path = `${dir}/${tag}-${file.suggestedFilename()}`;
    await file.saveAs(path);
    if (gif) await page.keyboard.press('Escape');
    return readFile(path);
  }
  await page.goto(server.resolvedUrls.local[0]);
  await button('Characters').click();
  await page.getByRole('menuitem', { name: 'Orbit' }).click();
  await page.locator('footer .documentName[title="orbit.ron"]').waitFor();
  await stage.locator('canvas').waitFor();
  const doc = await save('before', false);
  const gif = await save('before', true);

  const footage = await page.evaluate(async ({ fps, frames, edge, bits }) => {
    const module = await import(new URL('/src/video/encode.ts', location.origin).href);
    const blob = await module.encodeVideo({
      format: 'webm', size: edge, fps, frameCount: frames, transparent: false,
      signal: new AbortController().signal, progress: () => {},
      draw: (canvas, index) => {
        const ctx = canvas.getContext('2d');
        const stripe = edge / bits;
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, edge, edge);
        ctx.fillStyle = '#fff';
        for (let bit = 0; bit < bits; bit += 1) {
          if (index & (1 << bit)) ctx.fillRect(bit * stripe, 0, stripe, edge);
        }
      },
    });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
  }, { fps: FPS, frames: FRAMES, edge: EDGE, bits: BITS });
  const bytes = Buffer.from(footage, 'base64');
  assert(bytes.length > 0, 'generated footage is empty');

  const chooser = page.waitForEvent('filechooser');
  await ghost.locator('.ghostPick').click();
  await (await chooser).setFiles({ name: 'timecode.webm', mimeType: 'video/webm', buffer: bytes });
  await video.waitFor();
  await page.waitForFunction(() => document.querySelector('.ghostMedia video')?.readyState >= 2);
  const duration = await video.evaluate(v => v.duration);
  assert(duration > 5 && duration < 7, `unexpected footage duration ${duration}`);

  const ruler = page.getByRole('slider', { name: 'Frame' });
  const fps = Number.parseFloat(await page.getByText(/^\d+ fps$/).innerText());
  const width = (await ruler.boundingBox()).width;
  const editorTime = async () => Number(await ruler.getAttribute('aria-valuenow')) / fps;
  const settings = { speed: 1, offset_s: 0, loop: false };
  const expected = t => mapSourceTime(t, duration, settings);
  const synced = t => page.waitForFunction(t => {
    const v = document.querySelector('.ghostMedia video');
    return v && v.paused && v.muted && !v.seeking && Math.abs(v.currentTime - t) < 0.02;
  }, t);
  // Read the frame the element actually presents, not the time it reports.
  const presented = () => page.evaluate(bits => {
    const v = document.querySelector('.ghostMedia video');
    const canvas = document.createElement('canvas');
    canvas.width = v.videoWidth;
    canvas.height = v.videoHeight;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(v, 0, 0);
    const stripe = canvas.width / bits;
    let index = 0;
    for (let bit = 0; bit < bits; bit += 1) {
      const data = ctx.getImageData(Math.round(bit * stripe + stripe / 2) - 2,
        Math.round(canvas.height / 2) - 2, 4, 4).data;
      let sum = 0;
      for (let i = 0; i < data.length; i += 4) sum += data[i] + data[i + 1] + data[i + 2];
      if (sum / (data.length / 4) / 3 > 128) index |= 1 << bit;
    }
    return index;
  }, BITS);
  async function check(label) {
    const t = await editorTime();
    const target = expected(t);
    await synced(target);
    const index = await presented();
    const shown = index / FPS;
    assert(Math.abs(shown - target) <= 0.15,
      `${label}: editor ${t.toFixed(3)}s maps to ${target.toFixed(3)}s but frame ${index} (${shown.toFixed(2)}s) is shown`);
    return { t, target, shown };
  }
  function seek(fraction) {
    return ruler.click({ position: { x: Math.max(4, Math.round(width * fraction)), y: 5 } });
  }
  function number(label, value) {
    return ghost.getByLabel(label).fill(String(value)).then(() => ghost.getByLabel(label).press('Enter'));
  }

  // Forward then backward at the same speed and offset.
  for (const fraction of [0.2, 0.75, 0.9, 0.45, 0.1, 0.6]) {
    await seek(fraction);
    await check(`speed 1 seek ${fraction}`);
  }
  const atSpeedOne = await check('speed 1 settled');
  assert(doc.equals(await save('seek', false)), 'document changed after seeking the reference');
  assert(gif.equals(await save('seek', true)), 'exported frames changed after seeking the reference');

  // Speed and offset move the source window later, then seek back inside it.
  settings.speed = 2;
  settings.offset_s = 0.5;
  await number('Speed', settings.speed);
  await number('Offset', settings.offset_s);
  for (const fraction of [0.85, 0.3, 1, 0.55, 0.6]) {
    await seek(fraction);
    const seen = await check(`speed 2 offset 0.5 seek ${fraction}`);
    assert(seen.target >= 0.5, `source window did not shift: ${seen.target}`);
  }
  const late = await editorTime();
  assert(Math.abs(expected(late) - (2 * late + 0.5)) < 1e-9 && expected(late) > atSpeedOne.target,
    `speed and offset did not reach a later source time: ${expected(late)}`);

  // Loop wraps the source clock past the end of the footage.
  settings.speed = 4;
  settings.offset_s = 0.5;
  settings.loop = true;
  await number('Speed', settings.speed);
  await number('Offset', settings.offset_s);
  await ghost.getByLabel('Loop reference').check();
  await seek(0.95);
  const wrapped = await check('loop wrap');
  assert(wrapped.target < duration / 2, `loop did not wrap: ${wrapped.target}`);
  const unwrapped = 4 * wrapped.t + 0.5;
  assert(unwrapped > duration, 'loop check did not cross the footage end');
  await seek(0.2);
  await check('loop backward');

  // A drag across the ruler and a hidden round trip both settle on one frame.
  await seek(0.9);
  await check('before scrub drag');
  const track = await ruler.boundingBox();
  await page.mouse.move(track.x + track.width * 0.9, track.y + 5);
  await page.mouse.down();
  for (const fraction of [0.8, 0.6, 0.7, 0.4, 0.5, 0.2, 0.3, 0.15]) {
    await page.mouse.move(track.x + track.width * fraction, track.y + 5);
  }
  await page.mouse.up();
  await check('after scrub drag');
  await button('Show reference').click();
  await video.waitFor({ state: 'hidden' });
  await seek(0.7);
  await button('Show reference').click();
  await video.waitFor({ state: 'visible' });
  await check('after a hidden scrub');

  // Playback still drives the reference in step with the playhead.
  settings.speed = 1;
  settings.offset_s = 0;
  settings.loop = false;
  await number('Speed', settings.speed);
  await number('Offset', settings.offset_s);
  await ghost.getByLabel('Loop reference').uncheck();
  await seek(0.3);
  const start = await check('before playback');
  await button('Play').click();
  await page.waitForFunction(t => document.querySelector('.ghostMedia video').currentTime > t + 0.05,
    start.target);
  await button('Pause').click();
  await check('after playback');

  assert.deepEqual(errors, []);
  console.log('Time-coded reference seeks and playback passed:', JSON.stringify({ duration, fps,
    start: start.target, wrapped: wrapped.target, presented: wrapped.shown }));
} finally {
  await browser?.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}
