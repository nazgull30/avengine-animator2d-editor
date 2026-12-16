import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, readFile } from 'node:fs/promises';
import { preview } from 'vite';

const { chromium } = createRequire(import.meta.url)('playwright');
const [dir, image, movie, outDir = 'dist'] = process.argv.slice(2);
assert(movie, 'Usage: node tests/reference-ui.mjs <capture-dir> <still> <video-at-least-2s> [dist]');
await mkdir(dir, { recursive: true });
const server = await preview({ build: { outDir }, preview: { host: '127.0.0.1', port: 0, open: false } });
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    const revoke = URL.revokeObjectURL.bind(URL);
    window.revoked = [];
    URL.revokeObjectURL = url => { window.revoked.push(url); revoke(url); };
  });
  const button = name => page.getByRole('button', { name, exact: true });
  const ghost = page.getByRole('region', { name: 'Ghost reference' });
  const stage = page.locator('.stage');
  const video = stage.locator('.ghostMedia video');
  const capture = name => page.screenshot({ path: `${dir}/${name}.png` });
  async function pick(file) {
    const event = page.waitForEvent('filechooser');
    await ghost.locator('.ghostPick').click();
    await (await event).setFiles(file);
    return stage.locator('.ghostMedia :is(img,video)').evaluate(el => el.src);
  }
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
  await capture('before');
  const first = await pick(image);
  await stage.locator('.ghostMedia img').evaluate(img => img.decode());
  await capture('still');
  assert(doc.equals(await save('still', false)), 'document changed');
  assert(gif.equals(await save('still', true)), 'exported frames changed');
  console.log('Identical JSON and GIF bytes:', doc.length, gif.length);
  const box = await stage.boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  assert.equal(await page.evaluate(([x, y]) => document.elementFromPoint(x, y).tagName, [x, y]), 'CANVAS');
  const axis = stage.locator('.axis.y');
  const start = (await axis.boundingBox()).x;
  await page.mouse.move(x, y);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(x + 33, y + 16);
  await page.mouse.up({ button: 'middle' });
  await page.waitForFunction(left => Math.abs(document.querySelector('.axis.y').getBoundingClientRect().x - left - 33) < 1, start);
  const second = await pick(movie);
  await page.waitForFunction(() => document.querySelector('.ghostMedia video')?.readyState >= 2);
  const ruler = page.getByRole('slider', { name: 'Frame' });
  const width = (await ruler.boundingBox()).width;
  await ruler.click({ position: { x: width / 4, y: 5 } });
  const fps = Number.parseFloat(await page.getByText(/^\d+ fps$/).innerText());
  const time = async () => Number(await ruler.getAttribute('aria-valuenow')) / fps;
  const target = await time();
  assert(target > 0);
  const synced = t => page.waitForFunction(t => {
    const v = document.querySelector('.ghostMedia video');
    return v.paused && v.muted && !v.seeking && Math.abs(v.currentTime - t) < 0.01;
  }, t);
  await synced(target);
  await button('Play').click();
  await page.waitForFunction(t => document.querySelector('.ghostMedia video').currentTime > t + 0.05, target);
  await button('Pause').click();
  await synced(await time());
  console.log('Scrub and playback:', target, await time());
  await capture('video');
  await button('Show reference').focus();
  await page.keyboard.press('Space');
  await video.waitFor({ state: 'hidden' });
  assert(await button('Play').isVisible());
  await button('Show reference').click();
  await button('Remove reference').click();
  assert.equal(await stage.locator('.ghostMedia').count(), 0);
  const third = await pick(movie);
  await video.waitFor();
  await button('Preview').click();
  await page.setViewportSize({ width: 1280, height: 720 });
  await ghost.getByLabel('Loop reference').check();
  await capture('preview');
  assert.equal(await video.evaluate(v => v.src), third);
  page.once('dialog', dialog => dialog.accept());
  await button('New project').click();
  await stage.locator('.ghostMedia').waitFor({ state: 'detached' });
  await button('Choose image or video').waitFor();
  const revoked = await page.evaluate(() => window.revoked);
  for (const url of [first, second, third]) assert.equal(revoked.filter(u => u === url).length, 1);
  assert.deepEqual(errors, []);
  console.log('Stage pan, keyboard visibility, removal, new project and 3 URL revocations passed');
} finally {
  await browser?.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}
