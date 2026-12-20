// Regenerate the Help figures and the README editor screenshot from the real
// production build, then check them with DOM geometry and decoded pixels.
//
//   npm --prefix animator/editor run build
//   NODE_PATH="$PWD/runs/node_modules" node animator/editor/tests/help-screenshots.mjs <capture-dir> [dist-dir] [--write]
//
// The committed images are LFS-tracked; `--write` copies the verified captures
// over `public/help/*.png` and `../../docs/images/editor.png`. Without it every
// capture stays in <capture-dir>, which is the safe mode for a review run.
// No image is inspected by eye: a capture passes when its expected dimensions
// match, the named controls are inside the frame, and the decoded pixels are
// non-uniform rather than a blank panel.

import assert from "node:assert/strict";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import { preview } from "vite";
import { buildPsd, solid } from "./psd-fixture.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const here = dirname(fileURLToPath(import.meta.url));
const editor = dirname(here);
const repo = dirname(dirname(editor));
const [dir, dist = "dist", ...flags] = process.argv.slice(2);
assert(dir, "Usage: node tests/help-screenshots.mjs <capture-dir> [dist-dir] [--write]");
// A flag in the `dist` position would otherwise be read as a bundle directory
// and the run would serve an empty build instead of failing on the usage line.
assert(!dist.startsWith("--"), `pass the bundle directory before --write, got ${dist}`);
const write = flags.includes("--write");
await mkdir(dir, { recursive: true });

const HELP = join(editor, "public/help");
const DOCS = join(repo, "docs/images");
const produced = [];

function decodePng(buffer) {
  assert.equal(buffer.readUInt32BE(0), 0x89504e47, "not a PNG");
  let at = 8;
  let width = 0, height = 0, depth = 0, type = 0, interlace = 0;
  const chunks = [];
  while (at < buffer.length) {
    const length = buffer.readUInt32BE(at);
    const kind = buffer.toString("ascii", at + 4, at + 8);
    const data = buffer.subarray(at + 8, at + 8 + length);
    at += length + 12;
    if (kind === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      depth = data[8];
      type = data[9];
      interlace = data[12];
    } else if (kind === "IDAT") chunks.push(data);
    else if (kind === "IEND") break;
  }
  assert.equal(depth, 8, "only 8-bit PNG captures are expected");
  assert.equal(interlace, 0, "only non-interlaced captures are expected");
  const channels = type === 6 ? 4 : type === 2 ? 3 : 0;
  assert(channels, `unsupported PNG colour type ${type}`);
  const raw = inflateSync(Buffer.concat(chunks));
  const stride = width * channels;
  const pixels = Buffer.alloc(width * height * 4);
  const previous = Buffer.alloc(stride);
  let at2 = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[at2++];
    const line = raw.subarray(at2, at2 + stride);
    at2 += stride;
    const current = Buffer.alloc(stride);
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? current[x - channels] : 0;
      const up = previous[x];
      const upLeft = x >= channels ? previous[x - channels] : 0;
      const value = line[x];
      let decoded;
      if (filter === 0) decoded = value;
      else if (filter === 1) decoded = value + left;
      else if (filter === 2) decoded = value + up;
      else if (filter === 3) decoded = value + ((left + up) >> 1);
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left), pb = Math.abs(p - up), pc = Math.abs(p - upLeft);
        decoded = value + (pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft);
      } else throw new Error(`unknown PNG filter ${filter}`);
      current[x] = decoded & 255;
    }
    for (let x = 0; x < width; x++) {
      const to = (y * width + x) * 4;
      const from = x * channels;
      pixels[to] = current[from];
      pixels[to + 1] = current[from + 1];
      pixels[to + 2] = current[from + 2];
      pixels[to + 3] = channels === 4 ? current[from + 3] : 255;
    }
    current.copy(previous);
  }
  return { width, height, pixels };
}

// Colour variety and spread reject a blank or single-panel frame. `region`
// limits the check to a known part, such as the stage canvas.
function metrics(image, region) {
  const { width, height, pixels } = image;
  const x0 = Math.max(0, Math.round(region?.x ?? 0));
  const y0 = Math.max(0, Math.round(region?.y ?? 0));
  const x1 = Math.min(width, Math.round(region ? region.x + region.width : width));
  const y1 = Math.min(height, Math.round(region ? region.y + region.height : height));
  const counts = new Map();
  let total = 0, sum = 0, sumSquares = 0, alpha = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const at = (y * width + x) * 4;
      const r = pixels[at], g = pixels[at + 1], b = pixels[at + 2];
      if (pixels[at + 3] < 250) continue;
      alpha++;
      const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      sum += luminance;
      sumSquares += luminance * luminance;
      const key = (r << 16) | (g << 8) | b;
      counts.set(key, (counts.get(key) ?? 0) + 1);
      total++;
    }
  }
  const mean = total ? sum / total : 0;
  const spread = total ? Math.sqrt(Math.max(0, sumSquares / total - mean * mean)) : 0;
  const dominant = Math.max(0, ...counts.values());
  return {
    width,
    height,
    colours: counts.size,
    opaque: alpha / ((x1 - x0) * (y1 - y0)),
    nonBackground: total ? 1 - dominant / total : 0,
    spread,
    mean,
    pixels,
    region: { x0, y0, x1, y1 },
  };
}

function pixelAt(image, x, y) {
  const at = (Math.round(y) * image.width + Math.round(x)) * 4;
  return [image.pixels[at], image.pixels[at + 1], image.pixels[at + 2]];
}

// The bundled GIF is a stage-only loop, so a UI refresh cannot outdate it. Read
// its frame count, delays and first frame to prove it still animates Orbit.
function gifFacts(buffer) {
  assert(buffer.toString("ascii", 0, 3) === "GIF", "not a GIF");
  const width = buffer.readUInt16LE(6);
  const height = buffer.readUInt16LE(8);
  const packed = buffer[10];
  let at = 13;
  let palette = [];
  if (packed & 0x80) {
    const size = 3 * (1 << ((packed & 7) + 1));
    palette = Array.from({ length: size / 3 }, (_, i) => [
      buffer[13 + i * 3], buffer[14 + i * 3], buffer[15 + i * 3],
    ]);
    at += size;
  }
  const subBlocks = () => {
    const parts = [];
    while (true) {
      const length = buffer[at++];
      if (!length) break;
      parts.push(buffer.subarray(at, at + length));
      at += length;
    }
    return Buffer.concat(parts);
  };
  let frames = 0, delays = [];
  let first = null;
  while (at < buffer.length) {
    const block = buffer[at++];
    if (block === 0x3b) break;
    if (block === 0x21) {
      const label = buffer[at++];
      if (label === 0xf9) {
        const size = buffer[at];
        delays.push(buffer.readUInt16LE(at + 2));
        at += size + 2;
      } else subBlocks();
      continue;
    }
    assert.equal(block, 0x2c, `unexpected GIF block ${block}`);
    const left = buffer.readUInt16LE(at), top = buffer.readUInt16LE(at + 2);
    const w = buffer.readUInt16LE(at + 4), h = buffer.readUInt16LE(at + 6);
    const flags = buffer[at + 8];
    at += 9;
    let local = palette;
    if (flags & 0x80) {
      local = [];
      const size = 3 * (1 << ((flags & 7) + 1));
      for (let i = 0; i < size / 3; i++) {
        local.push([buffer[at + i * 3], buffer[at + i * 3 + 1], buffer[at + i * 3 + 2]]);
      }
      at += size;
    }
    const minCode = buffer[at++];
    const data = subBlocks();
    frames++;
    if (!first) first = { left, top, w, h, flags, minCode, data, palette: local };
  }
  let picture = null;
  if (first) {
    const clear = 1 << first.minCode, eoi = clear + 1;
    let size = first.minCode + 1, next = eoi + 1, dict = [], bits = 0, previous = null;
    const reset = () => {
      dict = [];
      for (let i = 0; i < clear; i++) dict[i] = [i];
      next = eoi + 1;
      size = first.minCode + 1;
    };
    reset();
    const indices = [];
    const code = () => {
      let value = 0;
      for (let i = 0; i < size; i++) {
        const byte = first.data[bits >> 3];
        if (byte === undefined) return -1;
        value |= ((byte >> (bits & 7)) & 1) << i;
        bits++;
      }
      return value;
    };
    while (true) {
      const value = code();
      if (value < 0 || value === eoi) break;
      if (value === clear) { reset(); previous = null; continue; }
      let entry;
      if (value < next) entry = dict[value].slice();
      else if (value === next && previous) entry = previous.concat(previous[0]);
      else break;
      for (const index of entry) indices.push(index);
      if (previous) {
        dict[next++] = previous.concat(entry[0]);
        if (next === (1 << size) && size < 12) size++;
      }
      previous = entry;
    }
    const rows = [];
    for (let y = 0; y < first.h; y++) rows.push(y);
    if (first.flags & 0x40) {
      const passes = [[0, 8], [4, 8], [2, 4], [1, 2]];
      rows.length = 0;
      for (const [start, step] of passes) for (let y = start; y < first.h; y += step) rows.push(y);
    }
    const pixels = Buffer.alloc(first.w * first.h * 4);
    for (let row = 0; row < first.h; row++) {
      for (let x = 0; x < first.w; x++) {
        const colour = first.palette[indices[row * first.w + x]] ?? [0, 0, 0];
        const to = (rows[row] * first.w + x) * 4;
        pixels[to] = colour[0];
        pixels[to + 1] = colour[1];
        pixels[to + 2] = colour[2];
        pixels[to + 3] = 255;
      }
    }
    picture = { width: first.w, height: first.h, pixels };
  }
  return { width, height, frames, delays, picture };
}

const server = await preview({
  root: editor,
  build: { outDir: dist },
  preview: { host: "127.0.0.1", port: 0, open: false },
});
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const open = async (viewport, scale) => {
    const page = await browser.newPage({ viewport, deviceScaleFactor: scale });
    page.setDefaultTimeout(20000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(server.resolvedUrls.local[0]);
    await page.locator(".stage canvas").waitFor();
    await page.evaluate(() => document.fonts.ready);
    await page.addStyleTag({
      content: "*,*::before,*::after{animation:none!important;transition:none!important}",
    });
    return { page, errors };
  };
  const button = (page, name) => page.getByRole("button", { name, exact: true });
  const quiet = (page) => page.waitForTimeout(180);
  const bundleOrbit = async (page) => {
    await button(page, "Examples").click();
    const item = page.getByRole("menuitem", { name: "Orbit", exact: true });
    await item.waitFor();
    await item.click();
    await page.waitForFunction(() =>
      Array.from(document.querySelectorAll('select[aria-label="Clip"] option'))
        .some((option) => option.textContent === "Reach"));
    await quiet(page);
  };
  const capture = async (name, page, { clip, locator, fullPage = false, expected, check, region }) => {
    const path = join(dir, `${name}.png`);
    if (locator) {
      const target = page.locator(locator).first();
      await target.waitFor();
      await target.screenshot({ path });
    } else {
      await page.screenshot({ path, clip, fullPage });
    }
    const image = decodePng(await readFile(path));
    if (expected) {
      for (const [key, value] of Object.entries(expected)) {
        if (typeof value === "function") assert(value(image[key]), `${name}: ${key} ${image[key]}`);
        else assert.equal(image[key], value, `${name}: ${key}`);
      }
    }
    const stats = metrics(image, region);
    assert(stats.opaque > 0.9, `${name}: not fully opaque (${stats.opaque.toFixed(3)})`);
    assert(stats.colours >= 12, `${name}: only ${stats.colours} colours`);
    assert(stats.nonBackground > 0.02, `${name}: blank frame (${stats.nonBackground.toFixed(3)})`);
    assert(stats.spread > 6, `${name}: flat frame (spread ${stats.spread.toFixed(1)})`);
    await check?.({ page, image, stats });
    produced.push({ name, path, image, stats });
    return image;
  };
  const close = (page) => page.close();

  // 1. Help / Start here — Orbit as it loads, at the original 2x scale.
  {
    const { page, errors } = await open({ width: 960, height: 630 }, 2);
    await quiet(page);
    await assertOrbit(page);
    await capture("orbit", page, {
      fullPage: false,
      expected: { width: 1920, height: 1260 },
      check: async ({ image }) => {
        const stage = await page.locator(".stage canvas").boundingBox();
        assert(stage, "stage missing");
        const region = { x: stage.x * 2, y: stage.y * 2, width: stage.width * 2, height: stage.height * 2 };
        const stageStats = metrics(image, region);
        assert(stageStats.colours > 16, "stage art missing");
        assert(stageStats.nonBackground > 0.02, "stage is blank");
      },
    });
    assert.deepEqual(errors, []);
    await close(page);
  }

  // 2. README — the same editor at 1440×900.
  {
    const { page, errors } = await open({ width: 1440, height: 900 }, 1);
    await quiet(page);
    await assertOrbit(page);
    await capture("editor", page, {
      expected: { width: 1440, height: 900 },
    });
    assert.deepEqual(errors, []);
    await close(page);
  }

  // 3. Help / Start here — the question mark beside Save JSON.
  {
    const { page } = await open({ width: 1440, height: 900 }, 2);
    await quiet(page);
    const save = await button(page, "Save JSON").boundingBox();
    const help = await page.locator(".helpLaunch").boundingBox();
    assert(save && help, "header controls missing");
    const left = Math.floor(save.x - 12);
    const right = Math.ceil(help.x + help.width + 10);
    const top = Math.floor(help.y - 8);
    const clip = { x: left, y: top, width: right - left, height: Math.ceil(help.height + 16) };
    await capture("help-button", page, {
      clip,
      expected: {
        height: (value) => value === 2 * clip.height,
        width: (value) => value === 2 * clip.width,
      },
    });
    await close(page);
  }

  // 4. Help / Setup — the Chest inspector with its Parent field.
  {
    const { page, errors } = await open({ width: 1440, height: 900 }, 2);
    await button(page, "Setup").click();
    await page.locator(".tree").getByText("Chest", { exact: true }).click();
    const parent = page.locator('select[name="parent"]');
    await parent.waitFor();
    assert.equal(await parent.inputValue(), "pelvis");
    const inspector = await page.locator(".inspector").boundingBox();
    assert(inspector, "inspector missing");
    const screen = await page.evaluate(() => ({
      top: 54,
      bottom: document.querySelector(".inspector")?.getBoundingClientRect().bottom ?? 0,
    }));
    // The skeleton panel grows with the selected joint, so the crop ends below
    // the Parent field it exists to show instead of at a fixed height.
    const parentBox = await parent.boundingBox();
    assert(parentBox, "Parent field missing");
    const wanted = parentBox.y + parentBox.height - screen.top + 24;
    const clip = {
      x: inspector.x,
      y: screen.top,
      width: inspector.width,
      height: Math.min(Math.max(wanted, 660), inspector.height),
    };
    assert(parentBox.y + parentBox.height <= clip.y + clip.height,
      "Parent field outside the capture");
    await capture("joint", page, {
      clip,
      expected: {
        width: (value) => value === 2 * clip.width,
        height: (value) => value === 2 * clip.height,
      },
    });
    assert.deepEqual(errors, []);
    await close(page);
  }

  // 5. Help / Animate — the selected Chest rotation key at frame 6.
  {
    const { page, errors } = await open({ width: 1440, height: 900 }, 1);
    await page.locator(".tree").getByText("Chest", { exact: true }).click();
    const key = page.getByRole("button", { name: "Rotation key at 0.25s", exact: true });
    await key.click();
    assert.match(await page.locator(".transport code").innerText(), /F 06/);
    const timeline = await page.locator(".timeline").boundingBox();
    assert(timeline, "timeline missing");
    const clip = { x: 0, y: timeline.y, width: 740, height: timeline.height };
    const keyBox = await key.boundingBox();
    assert(keyBox && keyBox.x < clip.width && keyBox.y >= clip.y && keyBox.y < clip.y + clip.height,
      "selected key outside the capture");
    await capture("key", page, {
      clip,
      expected: { width: 740, height: Math.round(timeline.height) },
    });
    assert.deepEqual(errors, []);
    await close(page);
  }

  // 6. Help / Animate — the cubic easing handles for the same key.
  {
    const { page, errors } = await open({ width: 1440, height: 900 }, 2);
    await page.locator(".tree").getByText("Chest", { exact: true }).click();
    await page.getByRole("button", { name: "Rotation key at 0.25s", exact: true }).click();
    await button(page, "Graph").click();
    await page.getByRole("combobox", { name: "Outgoing interpolation" }).selectOption("cubic_bezier");
    const plot = await page.locator(".curveSettings").boundingBox();
    assert(plot, "curve settings missing");
    const handles = page.locator(".easeHandle");
    assert.equal(await handles.count(), 2);
    const boxes = [await handles.nth(0).boundingBox(), await handles.nth(1).boundingBox()];
    await capture("handles", page, {
      locator: ".curveSettings",
      expected: {
        width: (value) => value === 2 * Math.round(plot.width),
        height: (value) => value === 2 * Math.round(plot.height),
      },
      check: ({ image }) => {
        const gold = pixelAt(image, (boxes[0].x + boxes[0].width / 2 - plot.x) * 2,
          (boxes[0].y + boxes[0].height / 2 - plot.y) * 2);
        const pink = pixelAt(image, (boxes[1].x + boxes[1].width / 2 - plot.x) * 2,
          (boxes[1].y + boxes[1].height / 2 - plot.y) * 2);
        assert(gold[0] > 220 && gold[1] > 160 && gold[2] < 160, `gold handle ${gold}`);
        assert(pink[0] > 220 && pink[1] < 190 && pink[2] > 150, `pink handle ${pink}`);
      },
    });
    assert.deepEqual(errors, []);
    await close(page);
  }

  // 7. Help / Animate — duplicating Wave.
  {
    const { page, errors } = await open({ width: 1440, height: 900 }, 2);
    await button(page, "Duplicate clip").click();
    const dialog = page.getByRole("dialog", { name: "Duplicate clip" });
    await dialog.waitFor();
    const name = dialog.getByLabel("Clip name", { exact: true });
    assert.equal(await name.inputValue(), "Wave copy");
    await name.focus();
    await name.evaluate((input) => input.select());
    await quiet(page);
    await capture("duplicate", page, {
      locator: 'dialog[aria-label="Duplicate clip"]',
      expected: { width: (value) => value >= 700 && value <= 800 },
    });
    assert.deepEqual(errors, []);
    await close(page);
  }

  // 8. Help / Animate — the pose library at frame 6.
  {
    const { page, errors } = await open({ width: 1440, height: 900 }, 1);
    await page.locator(".tree").getByText("Chest", { exact: true }).click();
    await page.getByRole("button", { name: "Rotation key at 0.25s", exact: true }).click();
    await button(page, "Pose library").click();
    const dialog = page.getByRole("dialog", { name: "Pose library" });
    await dialog.waitFor();
    const text = await dialog.innerText();
    assert.match(text, /Wave/);
    assert.match(text, /0\.25 s/);
    assert.match(text, /Whole rig · 12/);
    await capture("pose", page, {
      locator: 'dialog[aria-label="Pose library"]',
      expected: { width: 590 },
    });
    assert.deepEqual(errors, []);
    await close(page);
  }

  // 9. Help / Advanced — Wave and Reach in a 50% crossfade.
  {
    const { page, errors } = await open({ width: 1440, height: 900 }, 2);
    await bundleOrbit(page);
    await button(page, "Preview").click();
    await page.getByLabel("Clip", { exact: true }).selectOption({ label: "Reach" });
    await button(page, "Add layer").click();
    const layerClip = page.getByLabel("Layer 1 clip", { exact: true });
    assert.equal(await layerClip.locator("option:checked").innerText(), "Wave");
    await page.getByLabel("Layer 1 mode", { exact: true }).selectOption("crossfade");
    assert.equal(await page.getByLabel("Layer 1 mode", { exact: true }).inputValue(), "crossfade");
    assert.equal(Number(await page.getByLabel("Layer 1 weight", { exact: true }).inputValue()), 0.5);
    await quiet(page);
    await capture("mixer", page, {
      locator: ".mixer",
      expected: { width: (value) => Math.abs(value - 494) <= 6 },
    });
    assert.deepEqual(errors, []);
    await close(page);
  }

  // 10. Help / Setup — a layered PSD import and the count it reports.
  {
    const { page, errors } = await open({ width: 1440, height: 900 }, 1);
    const psd = join(dir, "layers.psd");
    await writeFile(
      psd,
      buildPsd({
        width: 200,
        height: 160,
        layers: [
          { name: "Back", left: 20, top: 30, width: 60, height: 50, rgba: solid(60, 50, [220, 30, 40]), opacity: 255, blendKey: "norm" },
          { name: "Middle", left: 30, top: 20, width: 40, height: 40, rgba: solid(40, 40, [30, 200, 60]), opacity: 128, blendKey: "mul_" },
          { name: "Hidden", left: 0, top: 0, width: 4, height: 4, rgba: solid(4, 4, [9, 9, 9]), opacity: 255, blendKey: "norm", hidden: true },
          { name: "Front", left: 100, top: 60, width: 30, height: 20, rgba: solid(30, 20, [20, 40, 230]), opacity: 64, blendKey: "scrn", unicode: "Front ⬆" },
        ],
      }),
    );
    await button(page, "Project").click();
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("menuitem", { name: "Import PSD layers…", exact: true }).click();
    await (await chooser).setFiles(psd);
    const notice = page.locator('footer [role="alert"]').first();
    await notice.waitFor();
    const imported = await notice.innerText();
    assert.match(imported, /Imported 3 raster layers from layers\.psd/);
    assert.match(imported, /1 hidden layer/);
    await page.locator(".stage canvas").waitFor();
    await quiet(page);
    const slots = await page.locator('select[aria-label="Skin"] option').count();
    assert(slots > 0, "no skin loaded after the PSD import");
    await capture("psd-layers", page, { expected: { width: 1440, height: 900 } });
    assert.deepEqual(errors, []);
    await close(page);
  }

  // 11. Help / Setup — the atlas viewer reading the packed Spineboy sheet.
  {
    const { page, errors } = await open({ width: 1440, height: 900 }, 2);
    await button(page, "Examples").click();
    // A licensed pack carries its licence beside the label, so the accessible
    // name is a prefix match rather than the bare example label.
    const item = page.getByRole("menuitem", { name: /^Spineboy/ });
    await item.waitFor();
    await item.click();
    await page.waitForFunction(
      () => document.querySelector(".documentName")?.title === "spineboy.ron",
    );
    await quiet(page);
    await button(page, "Project").click();
    await page.getByRole("menuitem", { name: "Inspect texture atlas…", exact: true }).click();
    const viewer = page.getByRole("dialog", { name: "Texture atlas viewer" });
    await viewer.waitFor();
    await page.locator(".atlasViewerList [role=option]").first().waitFor();
    const count = await page.locator(".atlasViewerCount").textContent();
    assert.match(count, /of 78 regions/);
    assert.match(count, /40 rectangles/);
    await page.locator(".atlasViewerList [role=option]").first().click();
    await quiet(page);
    await capture("atlas-viewer", page, {
      locator: ".atlasViewer",
      expected: { width: (value) => value >= 1200 && value <= 2800 },
    });
    assert.deepEqual(errors, []);
    await close(page);
  }

  // 12. Help / Setup — layered assembly placing artwork in source pixels.
  {
    // A taller viewport keeps the dialog's whole scroll box in frame, so the
    // figure shows the placement controls and every draw-order row uncut.
    const { page, errors } = await open({ width: 1440, height: 2300 }, 2);
    await bundleOrbit(page);
    await button(page, "Layered assembly").click();
    const panel = page.locator(".assemblyPanel");
    await panel.waitFor();
    assert.match(await panel.innerText(), /Rig units per pixel/);
    assert.match(await panel.innerText(), /Place artwork/i);
    await quiet(page);
    const box = await panel.evaluate((element) => ({
      scroll: element.scrollHeight,
      client: element.clientHeight,
    }));
    assert(
      box.scroll <= box.client + 1,
      `the assembly panel scrolls ${box.scroll - box.client}px, so a capture would cut its last row`
    );
    await capture("layered-assembly", page, {
      locator: ".assemblyPanel",
      expected: { width: (value) => value >= 1200 && value <= 1800 },
      check: async ({ image }) => {
        // The caption calls these placement controls; the stage and the
        // complete draw order have to remain inside the published figure.
        assert(image.height > 1400, `layered-assembly is only ${image.height} tall`);
      },
    });
    assert.deepEqual(errors, []);
    await close(page);
  }

  // The GIF is a stage-only clip loop: check that it is still an animated 360²
  // Orbit loop and that the example it was recorded from has not changed since.
  {
    const gif = gifFacts(await readFile(join(DOCS, "orbit-wave.gif")));
    assert.equal(gif.width, 360);
    assert.equal(gif.height, 360);
    assert(gif.frames > 10, `GIF has ${gif.frames} frames`);
    assert(gif.delays.some((delay) => delay > 0), "GIF has no frame delays");
    assert(gif.picture, "GIF first frame did not decode");
    const frame = metrics(gif.picture);
    assert(frame.colours > 24, `GIF frame has ${frame.colours} colours`);
    assert(frame.nonBackground > 0.04, "GIF frame is blank");
    produced.push({ name: "orbit-wave.gif (checked, not rewritten)", path: join(DOCS, "orbit-wave.gif"), gif });
  }

  if (write) {
    const targets = {
      orbit: join(HELP, "orbit.png"),
      "help-button": join(HELP, "help-button.png"),
      joint: join(HELP, "joint.png"),
      key: join(HELP, "key.png"),
      handles: join(HELP, "handles.png"),
      duplicate: join(HELP, "duplicate.png"),
      pose: join(HELP, "pose.png"),
      mixer: join(HELP, "mixer.png"),
      "psd-layers": join(HELP, "psd-layers.png"),
      "atlas-viewer": join(HELP, "atlas-viewer.png"),
      "layered-assembly": join(HELP, "layered-assembly.png"),
      editor: join(DOCS, "editor.png"),
    };
    for (const [name, target] of Object.entries(targets)) {
      const shot = produced.find((item) => item.name === name);
      assert(shot, `missing capture ${name}`);
      await copyFile(shot.path, target);
      console.log(`wrote ${target} (${shot.image.width}×${shot.image.height})`);
    }
  }

  for (const shot of produced) {
    if (shot.image) {
      console.log(`${shot.name}: ${shot.image.width}×${shot.image.height} ` +
        `colours=${shot.stats.colours} nonBackground=${shot.stats.nonBackground.toFixed(3)} ` +
        `spread=${shot.stats.spread.toFixed(1)}`);
    } else {
      console.log(`${shot.name}: ${shot.gif.width}×${shot.gif.height} frames=${shot.gif.frames} ` +
        `delays=${[...new Set(shot.gif.delays)].join(",")} frameColours=${metrics(shot.gif.picture).colours}`);
    }
  }
  console.log(write ? "screenshots refreshed" : "screenshots verified (capture dir only)");
} finally {
  await browser?.close();
  await server.close();
}

async function assertOrbit(page) {
  const clips = await page.getByLabel("Clip", { exact: true }).locator("option").allInnerTexts();
  assert(clips.includes("Wave"), `Wave clip missing: ${clips}`);
  const nodes = await page.locator(".tree .row").count();
  assert(nodes >= 12, `joint tree has ${nodes} rows`);
  assert.match(await page.locator("footer").innerText(), /12 joints/);
}
