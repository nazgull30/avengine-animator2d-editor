import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'vite';

const { chromium } = createRequire(import.meta.url)('playwright');
const outDir = await mkdtemp(join(tmpdir(), 'image-alpha-'));
let browser;
try {
  await build({
    configFile: false, publicDir: false, logLevel: 'error',
    plugins: [{
      name: 'alpha-test',
      resolveId: id => id === 'alpha-test' ? resolve('alpha-test.ts') : null,
      load: id => id === resolve('alpha-test.ts') ? `
        import { ALPHA_MASK_MAX_DIMENSION, ALPHA_MASK_MAX_PIXELS, MAX_CONVERT_COVERAGE, pixelRegion, readAlphaMask } from './src/imageAlpha';
        window.api = { ALPHA_MASK_MAX_DIMENSION, ALPHA_MASK_MAX_PIXELS, MAX_CONVERT_COVERAGE, pixelRegion, readAlphaMask };
      ` : null,
    }],
    build: { outDir, target: 'esnext', minify: false, rollupOptions: {
      input: 'alpha-test', output: { entryFileNames: 'test.js' },
    } },
  });
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  const page = await browser.newPage();
  page.on('pageerror', error => console.error(error.message));
  await page.route('**/*', route => {
    const { origin, pathname } = new URL(route.request().url());
    if (origin !== 'https://alpha.test') return route.abort();
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<script type="module" src="/test.js"></script>' });
    if (pathname !== '/test.js') return route.abort();
    return route.fulfill({ path: join(outDir, pathname) });
  });
  await page.goto('https://alpha.test');
  const report = await page.evaluate(async () => {
    const { ALPHA_MASK_MAX_DIMENSION, ALPHA_MASK_MAX_PIXELS, MAX_CONVERT_COVERAGE, pixelRegion, readAlphaMask } = window.api;
    const assert = (ok, message) => { if (!ok) throw Error(message); };
    const reject = async (promise, text) => {
      try { await promise; } catch (error) {
        assert(error instanceof Error && error.message.includes(text),
          `expected "${text}", got "${error && error.message}"`);
        return;
      }
      throw Error(`expected rejection: ${text}`);
    };

    // 4x4 source: one clear column, a 2x2 opaque square at (1,1) and one
    // half-transparent pixel at (1,1) of that square.
    const canvas = new OffscreenCanvas(4, 4);
    const context = canvas.getContext('2d');
    context.fillStyle = '#ffffff';
    context.fillRect(1, 1, 2, 2);
    const square = context.getImageData(0, 0, 4, 4);
    square.data[(1 * 4 + 1) * 4 + 3] = 128;
    context.putImageData(square, 0, 0);
    const blob = await canvas.convertToBlob({ type: 'image/png' });

    const full = await readAlphaMask(blob, null);
    assert(full.width === 4 && full.height === 4, 'full dimensions');
    assert(full.coverage.length === 16, 'full coverage length');
    assert(full.coverage[0] === 0, 'transparent corner');
    assert(Math.abs(full.coverage[1 * 4 + 1] - 128 / 255) < 1e-6,
      `half alpha preserved: ${full.coverage[1 * 4 + 1]}`);
    assert(full.coverage[1 * 4 + 2] === 1 && full.coverage[1 * 4 + 1 + 4] === 1, 'opaque square');
    assert(full.coverage[3 * 4 + 3] === 0, 'transparent bottom right');

    const region = await readAlphaMask(blob, [1, 1, 2, 2]);
    assert(region.width === 2 && region.height === 2 && region.coverage.length === 4,
      'region shape');
    assert(Math.abs(region.coverage[0] - 128 / 255) < 1e-6 && region.coverage[1] === 1,
      'region offset');

    const whole = await readAlphaMask(blob, [0, 0, 4, 4]);
    assert(whole.coverage.join() === full.coverage.join(), 'whole-image region');

    await reject(readAlphaMask(blob, [3, 3, 2, 2]), 'outside the image');
    await reject(readAlphaMask(blob, [0, 0, 0, 4]), 'positive integer dimensions');
    await reject(readAlphaMask(blob, [0, 0, 1.5, 1]), 'Invalid source region');
    await reject(readAlphaMask(blob, [0, 0, 65536, 1]), 'Invalid source region');

    // Limits are enforced before the decoder is asked for pixels.
    let decodes = 0;
    const decode = window.createImageBitmap;
    window.createImageBitmap = async (...args) => { decodes++; return decode(...args); };
    try {
      const junk = new Blob([new Uint8Array(30)]);
      const oversized = [0, 0, ALPHA_MASK_MAX_DIMENSION + 1, 1];
      await reject(readAlphaMask(junk, oversized), 'pixels per axis');
      assert(pixelRegion([0, 0, ALPHA_MASK_MAX_DIMENSION, 1]), 'boundary region accepted');
      await reject(readAlphaMask(junk, [0, 0, 8192, 8192]),
        `${ALPHA_MASK_MAX_PIXELS} pixels`);
      assert(decodes === 0, 'over-limit region reached the decoder');
      await reject(readAlphaMask(blob, null, () => { throw Error('stale'); }), 'stale');
      assert(decodes === 0, 'stale check ran after the decoder');

      let calls = 0;
      await reject(readAlphaMask(blob, null, () => { calls++; if (calls > 2) throw Error('stale'); }), 'stale');
      assert(calls === 3 && decodes === 1, 'check after decode');
      await reject(readAlphaMask(new Blob([new Uint8Array(30)]), null), 'Invalid image format or dimensions');

      // The conversion cap bounds the effective region, from the validated
      // header or the explicit crop, before anything allocates. Tiny synthetic
      // headers and blank canvases keep the fixtures small.
      const pngHeader = (width, height) => {
        const bytes = new Uint8Array(24);
        bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d], 0);
        bytes.set([0x49, 0x48, 0x44, 0x52], 12);
        const view = new DataView(bytes.buffer);
        view.setUint32(16, width);
        view.setUint32(20, height);
        return new Blob([bytes]);
      };
      // 1025 x 1024 is one row over the 1 048 576 pixel conversion cap.
      const oversizedHeader = pngHeader(1025, 1024);
      let before = decodes;
      await reject(readAlphaMask(oversizedHeader, null, () => {}, MAX_CONVERT_COVERAGE),
        `Conversion coverage exceeds ${MAX_CONVERT_COVERAGE} pixels`);
      await reject(readAlphaMask(blob, [0, 0, 1025, 1024], () => {}, MAX_CONVERT_COVERAGE),
        `Conversion coverage exceeds ${MAX_CONVERT_COVERAGE} pixels`);
      assert(decodes === before, 'oversized conversion reached the decoder');

      const blank = async (width, height) => {
        const canvas = new OffscreenCanvas(width, height);
        const context = canvas.getContext('2d');
        context.fillStyle = '#ffffff';
        context.fillRect(0, 0, 2, 2);
        return canvas.convertToBlob({ type: 'image/png' });
      };
      // Exactly the cap is still accepted as a whole image.
      const boundary = await blank(1024, 1024);
      const accepted = await readAlphaMask(boundary, null, () => {}, MAX_CONVERT_COVERAGE);
      assert(accepted.width === 1024 && accepted.height === 1024 &&
        accepted.coverage.length === MAX_CONVERT_COVERAGE, 'boundary whole image');
      // A larger legal texture still converts through a small crop.
      const larger = await blank(2048, 2048);
      const crop = await readAlphaMask(larger, [1, 1, 4, 3], () => {}, MAX_CONVERT_COVERAGE);
      assert(crop.width === 4 && crop.height === 3 && crop.coverage.length === 12 &&
        crop.coverage[0] === 1, 'small crop of a larger texture');
      const wholeLarger = decodes;
      await reject(readAlphaMask(larger, null, () => {}, MAX_CONVERT_COVERAGE),
        `Conversion coverage exceeds ${MAX_CONVERT_COVERAGE} pixels`);
      assert(decodes === wholeLarger, 'oversized whole texture reached the decoder');
    } finally { window.createImageBitmap = decode; }
    return { maxDimension: ALPHA_MASK_MAX_DIMENSION, maxPixels: ALPHA_MASK_MAX_PIXELS, decodes };
  });
  console.log('image alpha PASS', report);
} finally {
  try { await browser?.close(); } finally { await rm(outDir, { recursive: true, force: true }); }
}
