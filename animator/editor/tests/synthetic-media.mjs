// node tests/synthetic-media.mjs <out-dir>
//
// Writes the two files the reference-ui Chromium test loads: a time-coded WebM
// in which every frame spells its index in bright stripes, and a still PNG. The
// editor's own browser encoder produces the clip through Vite, so the fixture
// stays synthetic and repeatable without committing binary media.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'vite';

const { chromium } = createRequire(import.meta.url)('playwright');
const [dir] = process.argv.slice(2);
assert(dir, 'Usage: node tests/synthetic-media.mjs <out-dir>');
await mkdir(dir, { recursive: true });

// Large blocks survive lossy VP8 encoding, so the decoded index stays exact.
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
  // The stage opts into software WebGL only through the fallback flag; forcing
  // ANGLE to swiftshader breaks video seeking and video-to-canvas readback.
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH,
    args: ['--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(20000);
  await page.goto(server.resolvedUrls.local[0]);
  const media = await page.evaluate(async ({ fps, frames, edge, bits }) => {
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
    const still = document.createElement('canvas');
    still.width = 320;
    still.height = 320;
    const ctx = still.getContext('2d');
    ctx.fillStyle = '#123456';
    ctx.fillRect(0, 0, still.width, still.height);
    ctx.fillStyle = '#f0c0a0';
    ctx.beginPath();
    ctx.arc(still.width / 2, still.height / 2, still.width * 0.28, 0, Math.PI * 2);
    ctx.fill();
    return { video: btoa(binary), still: still.toDataURL('image/png').split(',')[1] };
  }, { fps: FPS, frames: FRAMES, edge: EDGE, bits: BITS });
  const bytes = Buffer.from(media.video, 'base64');
  assert(bytes.length > 0, 'generated footage is empty');
  await writeFile(`${dir}/timecode.webm`, bytes);
  await writeFile(`${dir}/still.png`, Buffer.from(media.still, 'base64'));
  console.log('Wrote timecode.webm and still.png to', dir);
} finally {
  await browser?.close();
  await server.close();
}
