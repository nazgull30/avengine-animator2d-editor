// Run from animator/editor: node tests/video-preview.mjs <capture-dir>
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "vite";
const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Supply a capture directory");
await mkdir(dir, { recursive: true });
const cacheDir = await mkdtemp(join(tmpdir(), "video-preview-"));
let server, browser;
try {
  server = await createServer({ cacheDir, server: { host: "127.0.0.1", port: 0, hmr: false } });
  await server.listen();
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // Capture the exact encoder input before palette conversion / lossy compression.
  await page.addInitScript(() => {
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (source, ...args) {
      draw.call(this, source, ...args);
      if (window.capture && source instanceof HTMLCanvasElement &&
          source.width === 360 && this.canvas.width === 360 &&
          (args.length === 2 || args.length === 4)) {
        const frame = window.capture;
        if (frame.count++ === 0) frame.first = this.canvas.toDataURL();
      }
    };
  });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const combo = (name) => page.getByRole("combobox", { name, exact: true });
  await page.goto(server.resolvedUrls.local[0]);
  await button("Help").click();
  await page.locator(".helpList button").filter({ hasText: /Orbit:/ }).click();
  await button("Open Orbit example").click();
  await page.locator('footer .documentName[title="orbit.ron"]').waitFor();
  await page.locator(".stage canvas").waitFor();
  const dialog = page.getByRole("dialog", { name: "Export Video" });
  const toggle = dialog.getByLabel("Use Preview", { exact: true });
  const close = () => button("Close video export").click();
  await button("Export Video").click();
  assert.equal(await toggle.count(), 0);
  await close();
  const other = await combo("Clip").evaluate((select) =>
    [...select.options].find((o) => o.value && o.value !== "wave").value);
  await button("Preview").click();
  await button("Angle").click();
  await combo("Angle joint").selectOption("chest");
  await button("Add angle joint").click();
  await page.getByRole("spinbutton", { name: "Angle degrees" }).fill("35");
  await button("Joints").click();
  await page.screenshot({ path: join(dir, "angle-stage.png") });
  async function render(tag, preview = true, format = "GIF") {
    await button("Export Video").click();
    assert(await toggle.isChecked());
    const clip = dialog.getByRole("combobox", { name: "Clip", exact: true });
    assert.equal(await clip.inputValue(), "wave");
    if (tag === "raw") {
      for (const id of ["", other]) {
        await clip.selectOption(id);
        assert.equal(await toggle.count(), 0);
      }
      await clip.selectOption("wave");
      assert(await toggle.isChecked());
    }
    await toggle.setChecked(preview);
    await dialog.getByLabel(format, { exact: true }).check();
    await dialog.getByLabel("File limit (KB)").fill("");
    await page.evaluate(() => { window.capture = { count: 0 }; });
    await button(`Export ${format}`).click();
    const link = dialog.getByRole("link", { name: `Download ${format}` });
    await link.or(dialog.getByRole("alert")).first().waitFor({ timeout: 90000 });
    assert(await link.isVisible(), await dialog.innerText());
    const frame = await page.evaluate(() => {
      const frame = window.capture;
      window.capture = null;
      return frame;
    });
    assert(frame.count > 1, `${tag}: missing encoder frames`);
    console.log(tag, format, frame.count);
    await writeFile(join(dir, `${tag}.png`), Buffer.from(frame.first.split(",")[1], "base64"));
    await page.screenshot({ path: join(dir, `${tag}-dialog.png`) });
    await close();
    return frame.first;
  }
  const raw = await render("raw", false);
  const angle = await render("angle");
  assert(angle !== raw, "Angle must change the exported frame");
  await button("Joints").click();
  await button("Mirror").click();
  const mirrored = await render("mirror");
  const flipped = await page.evaluate(async (url) => {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = image.width;
    const cx = canvas.getContext("2d");
    cx.transform(-1, 0, 0, 1, canvas.width, 0);
    cx.drawImage(image, 0, 0);
    return canvas.toDataURL();
  }, angle);
  assert(mirrored === flipped, "Mirror must reflect the frame once; Joints must not export");
  await button("Mixer").click();
  await button("Add layer").click();
  await combo("Layer 1 clip").selectOption(other);
  await page.getByRole("slider", { name: "Layer 1 weight" }).fill("1");
  const mixed = await render("mixed", true, "WebM");
  assert(mixed !== raw && mixed !== angle, "Mixer must change the exported frame");
  assert(await render("default", false, "WebM") === raw, "Both formats must retain raw frames");
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await server?.close();
  await rm(cacheDir, { recursive: true, force: true });
}
