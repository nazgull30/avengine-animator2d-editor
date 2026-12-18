import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const [outDir, evidence] = process.argv.slice(2);
assert(outDir && evidence, "node tests/rehearsal-ui.mjs <built-dir> <evidence-dir>");
// The rehearsal monitor renders on the shared Rust offscreen renderer; the run
// verifies one generation and reports which one the canvas actually used.
const BACKEND = process.env.AVENGINE_CAPTURE_BACKEND === "webgl2" ? "webgl2" : "webgpu";
await mkdir(evidence, { recursive: true });
const server = await preview({ build: { outDir }, preview: { host: "127.0.0.1", port: 0, open: false } });
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: [
      "--use-angle=swiftshader",
      "--enable-unsafe-swiftshader",
      "--enable-unsafe-webgpu",
    ],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  if (BACKEND === "webgl2") {
    // Hide WebGPU before any page script runs, so the monitor opens the WebGL2
    // fallback package instead of trying the richer generation first.
    await page.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, "gpu", { get: () => undefined });
    });
  }
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", e => { errors.push(e.message); console.error(e); });
  const button = name => page.getByRole("button", { name, exact: true });
  const click = name => ['Play', 'Pause', 'Replay'].includes(name)
    ? modal.getByRole('button', { name, exact: true }).click() : button(name).click();
  const field = name => page.getByLabel(name, { exact: true });
  const modal = page.getByRole("dialog", { name: "Clip rehearsal" });
  const slider = field("Rehearsal time");
  const scrub = value => slider.evaluate((el, t) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, String(t));
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, value);
  const save = async () => {
    const pending = page.waitForEvent("download");
    await click("Save JSON");
    return readFile(await (await pending).path(), "utf8");
  };
  // The monitor blits frames from the shared Rust offscreen renderer, so a
  // repaint is asynchronous. `data-request` counts requested repaints and
  // `data-paint` the last one that reached the canvas.
  const quiescent = () =>
    page.waitForFunction(
      () => {
        const c = document.querySelector('.rhMonitor canvas');
        return !!c && Number(c.dataset.request ?? 0) > 0 && c.dataset.request === c.dataset.paint;
      },
      null,
      { timeout: 20000 },
    );
  const settle = async () => {
    // Wait for a painted canvas, let React apply any just-dispatched change, and
    // wait again, so a read never observes a pose from before the interaction.
    await quiescent();
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    await quiescent();
  };
  const capture = async name => {
    await settle();
    assert.equal(
      await page.evaluate(() => document.querySelector('.rhMonitor canvas')?.dataset.backend),
      BACKEND,
      `rehearsal monitor rendered on ${BACKEND}`,
    );
    await page.waitForFunction(() => {
      const c = document.querySelector('.rhMonitor canvas');
      return c && c.width > 0 && Math.abs(c.width - c.clientWidth) <= 1 && c.height === c.clientHeight;
    });
    assert(await modal.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight));
    await page.screenshot({ path: `${evidence}/${name}.png` });
  };
  const rig = JSON.parse(await readFile("demo/orbit.json", "utf8"));
  rig.clips = ["Idle", "Attack", "Hit", "Death"].map((name, i) => {
    const clip = structuredClone(rig.clips[0]);
    clip.duration_s += i;
    clip.id = name.toLowerCase();
    clip.name = name;
    clip.looping = false;
    for (const key of clip.transform_tracks.find(t => t.node === "upper_arm.R").rotation) key.value += i * .7;
    return clip;
  });
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").waitFor();
  const picker = page.waitForEvent("filechooser");
  await click("Open");
  await (await picker).setFiles({ name: "rehearsal.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(rig)) });
  await page.getByText("Idle", { exact: true }).first().waitFor({ state: "attached" });
  await click("Animate");
  const before = await save();
  const undo = await button("Undo").isDisabled();
  await click("Preview");
  const frame = () => page.getByRole("slider").first().getAttribute("aria-valuenow");
  const initialFrame = await frame();
  assert.notEqual(initialFrame, null);
  await click("Transitions");
  await modal.waitFor();
  for (const id of ["death", "hit", "idle"]) {
    await field("Clip to add").selectOption(id);
    await click("Add clip");
  }
  const order = () => modal.locator("li button span").allTextContents();
  assert.deepEqual(await order(), ["Idle", "Attack", "Death", "Hit", "Idle"]);
  await click("Move 3 down");
  await click("Remove 5");
  assert.deepEqual(await order(), ["Idle", "Attack", "Hit", "Death"]);
  await page.keyboard.press('ArrowRight');
  await field("Fade into 2 (s)").fill("0.8");
  await field("Easing into 2").selectOption("linear");
  await field("Fade into 3 (s)").fill("8");
  await modal.getByText("Limited to 3.000 s").waitFor();
  await field("Fade into 3 (s)").fill("0.4");
  await scrub(2.2);
  await modal.getByText("Idle 75% → Attack 25%").waitFor();
  await capture("transitions-wide");
  await click("Play");
  await page.waitForFunction(() => +document.querySelector('.rhTransport input').value > 2.2);
  await click("Pause");
  const paused = await slider.inputValue();
  await page.keyboard.press("Control+z");
  assert.equal(await slider.inputValue(), paused);
  await click("Replay");
  await click("Pause");
  assert(+await slider.inputValue() < 2.2);
  await modal.getByRole('button', { name: 'Compare' }).click();
  await scrub(1);
  const clocks = () => modal.locator('.rhPair output').allTextContents();
  assert.deepEqual(await clocks(), ["1.000 s · 50%", "1.500 s · 50%"]);
  const halves = async () => {
    await settle();
    return modal.locator('canvas').evaluate(canvas => {
      const c = canvas.getContext('2d'), w = canvas.width / 2;
      return [0, w].map(x => {
        const pixels = c.getImageData(x, 0, w, canvas.height).data;
        let hash = 0;
        for (const value of pixels) hash = (hash * 31 + value) | 0;
        return hash;
      });
    });
  };
  const [left, right] = await halves();
  assert(left && right && left !== right);
  await field('Clip B').selectOption('idle');
  const [sameA, sameB] = await halves();
  assert.equal(sameA, sameB);
  await field('Clip B').selectOption('attack');
  await modal.getByRole('combobox', { name: 'Timing' }).selectOption('seconds');
  await field('B offset (s)').fill('-0.25');
  assert.deepEqual(await clocks(), ["1.000 s · 50%", "0.750 s · 25%"]);
  await capture('compare-wide');
  await click('Play');
  await page.waitForFunction(() => +document.querySelector('.rhTransport input').value > 1.05);
  await click('Pause');
  const [ta, tb] = (await clocks()).map(parseFloat);
  assert(Math.abs(ta - tb - .25) < .001);
  await scrub(1);
  await page.setViewportSize({ width: 390, height: 760 });
  await capture('compare-narrow');
  await modal.getByRole('button', { name: 'Transitions' }).click();
  await scrub(2.2);
  await capture('transitions-narrow');
  await click('Play');
  await page.keyboard.press('Escape');
  await modal.waitFor({ state: 'detached' });
  await page.setViewportSize({ width: 1440, height: 900 });
  assert.equal(await frame(), initialFrame);
  await click('Compare');
  assert.equal(await slider.inputValue(), '0');
  await click('Close rehearsal');
  await click('Animate');
  assert.equal(await button('Undo').isDisabled(), undo);
  assert.equal(await save(), before);
  assert.deepEqual(errors, []);
  console.log('PASS', BACKEND, browser.version(), 'sequence, timing, shared camera, playback isolation, undo and JSON, wide/narrow');
} finally {
  await browser?.close();
  await server.close();
}
