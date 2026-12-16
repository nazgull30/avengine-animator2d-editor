// Isolated GIF codec suite: source-level scenarios in a real browser plus
// production-build exports of the bundled Orbit project through the launcher
// CLI. Nothing here is mocked, and every check is numeric: container structure,
// decoded index/alpha counts, per-pixel comparison against an exactly known
// source scene, byte sizes and digests. No image is written or inspected as a
// picture, and no threshold was tuned by looking at one.
//
// The regression that matters most is the reserved-slot one: an opaque delta
// frame leaves a pixel unpainted by writing the reserved marker index, so if
// pixel matching can also return that index, a real dark pixel silently becomes
// "unchanged" and the previous frame keeps showing through. `DRAW_DARK_MARKS`
// reproduces it with near-black marks over bright flat bands, including a pure
// black patch that only exists in frames the palette sampler never sees.
//
//   CHROMIUM_PATH=... NODE_PATH=... node tests/video-gif.mjs <evidence-dir>
//
// Prerequisites (checked below, none produced here):
//   * `animator/editor/node_modules` with the existing `vite`/`playwright` deps,
//   * a production build in `animator/editor/dist` newer than `src/`,
//   * the bundled MCP server (or an explicit AVENGINE_ANIMATOR_MCP_BIN),
//   * the Playwright Chromium named by CHROMIUM_PATH.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createServer } from "vite";

import { resolvePaths } from "../../launcher/build.mjs";
import { startAnimator } from "../../launcher/server.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const HERE = path.dirname(fileURLToPath(import.meta.url));
const EDITOR_ROOT = path.resolve(HERE, "..");
const REPO_ROOT = path.resolve(HERE, "../../..");
const EVIDENCE = process.argv[2];
assert(EVIDENCE, "Usage: node tests/video-gif.mjs <evidence-dir>");

/** The compact preset size and the cap the Orbit Wave reel has to reach. */
const COMPACT_SIZE = 360;
const COMPACT_FPS = 24;
const COMPACT_FRAMES = 116; // Long synthetic codec stress scene only.
const COMPACT_BYTES = 300_000;

assert(existsSync(path.join(EDITOR_ROOT, "node_modules", "vite")), "missing node_modules");
assert(process.env.CHROMIUM_PATH, "CHROMIUM_PATH must name the Playwright headless Chromium");
assert(process.env.NODE_PATH, "NODE_PATH must expose the playwright package");

await fsp.mkdir(EVIDENCE, { recursive: true });
const outDir = path.join(EVIDENCE, "out");
await fsp.rm(outDir, { recursive: true, force: true });
await fsp.mkdir(outDir, { recursive: true });

const results = [];
function pass(name, detail) {
  results.push({ name, status: "pass", detail });
  console.log(`ok   ${name}: ${detail}`);
}
function fail(name, error) {
  results.push({ name, status: "fail", detail: String(error?.message ?? error) });
  console.log(`FAIL ${name}: ${error?.message ?? error}`);
}

// ---------------------------------------------------------------------------
// GIF structure + pixel decoder (numeric verification of our own output)
// ---------------------------------------------------------------------------

function decodeLzw(data, minCodeSize, pixels) {
  const clear = 1 << minCodeSize;
  const eoi = clear + 1;
  let codeSize = minCodeSize + 1;
  let dict = [];
  const reset = () => {
    dict = [];
    for (let index = 0; index < clear; index += 1) dict.push([index]);
    dict.push([]);
    dict.push([]);
    codeSize = minCodeSize + 1;
  };
  reset();
  let bitBuffer = 0;
  let bitCount = 0;
  let position = 0;
  let previous = null;
  let written = 0;
  while (written < pixels.length) {
    while (bitCount < codeSize) {
      if (position >= data.length) return written;
      bitBuffer |= data[position] << bitCount;
      bitCount += 8;
      position += 1;
    }
    const code = bitBuffer & ((1 << codeSize) - 1);
    bitBuffer >>= codeSize;
    bitCount -= codeSize;
    if (code === clear) {
      reset();
      previous = null;
      continue;
    }
    if (code === eoi) break;
    let entry;
    if (code < dict.length) entry = dict[code];
    else if (previous) entry = previous.concat(previous[0]);
    else return written;
    for (const value of entry) {
      if (written >= pixels.length) break;
      pixels[written] = value;
      written += 1;
    }
    if (previous && dict.length < 4096) dict.push(previous.concat(entry[0]));
    if (dict.length === 1 << codeSize && codeSize < 12) codeSize += 1;
    previous = entry;
  }
  return written;
}

function parseGif(buffer) {
  const signature = buffer.toString("latin1", 0, 6);
  assert.match(signature, /^GIF8[79]a$/, "GIF signature");
  const width = buffer.readUInt16LE(6);
  const height = buffer.readUInt16LE(8);
  const flags = buffer[10];
  const backgroundIndex = buffer[11];
  let offset = 13;
  let globalPalette = null;
  if (flags & 0x80) {
    const colors = 1 << ((flags & 0x07) + 1);
    globalPalette = buffer.subarray(offset, offset + colors * 3);
    offset += colors * 3;
  }
  const frames = [];
  let loops = null;
  let trailer = false;
  let pending = null;
  let appExtensions = 0;
  let commentExtensions = 0;
  while (offset < buffer.length) {
    const marker = buffer[offset];
    if (marker === 0x3b) {
      trailer = true;
      break;
    }
    if (marker === 0x21) {
      const label = buffer[offset + 1];
      offset += 2;
      if (label === 0xf9) {
        const size = buffer[offset];
        const packed = buffer[offset + 1];
        pending = {
          delayMs: buffer.readUInt16LE(offset + 2) * 10,
          dispose: (packed >> 2) & 7,
          userInput: Boolean(packed & 0x02),
          transparent: Boolean(packed & 0x01),
          transparentIndex: buffer[offset + 4],
        };
        offset += 1 + size;
        while (buffer[offset] !== 0) offset += 1 + buffer[offset];
        offset += 1;
        continue;
      }
      if (label === 0xff) {
        appExtensions += 1;
        const size = buffer[offset];
        const app = buffer.toString("latin1", offset + 1, offset + 1 + size);
        offset += 1 + size;
        while (buffer[offset] !== 0) {
          const blockSize = buffer[offset];
          if (app.startsWith("NETSCAPE") && blockSize >= 3) {
            loops = buffer.readUInt16LE(offset + 2);
          }
          offset += 1 + blockSize;
        }
        offset += 1;
        continue;
      }
      if (label === 0xfe) commentExtensions += 1;
      while (buffer[offset] !== 0) offset += 1 + buffer[offset];
      offset += 1;
      continue;
    }
    if (marker === 0x2c) {
      offset += 9; // separator + x/y/width/height
      const localFlags = buffer[offset];
      offset += 1;
      let localPalette = null;
      if (localFlags & 0x80) {
        const colors = 1 << ((localFlags & 0x07) + 1);
        localPalette = buffer.subarray(offset, offset + colors * 3);
        offset += colors * 3;
      }
      const minCodeSize = buffer[offset];
      offset += 1;
      const chunks = [];
      let payload = 0;
      while (buffer[offset] !== 0) {
        const blockSize = buffer[offset];
        chunks.push(buffer.subarray(offset + 1, offset + 1 + blockSize));
        payload += blockSize;
        offset += 1 + blockSize;
      }
      offset += 1;
      frames.push({
        ...(pending ?? {}),
        localPalette,
        minCodeSize,
        payload,
        lzw: Buffer.concat(chunks),
      });
      pending = null;
      continue;
    }
    throw Error(`unexpected GIF block 0x${marker.toString(16)} at byte ${offset}`);
  }
  return {
    signature,
    width,
    height,
    backgroundIndex,
    globalPalette,
    frames,
    loops,
    trailer,
    appExtensions,
    commentExtensions,
  };
}

/**
 * Rebuild every frame the way a viewer would and report numeric summaries:
 * per-frame opaque pixel counts, alpha boxes and the changed-pixel count
 * between consecutive composite frames.
 */
function composite(gif, { collect = false } = {}) {
  const { width, height, globalPalette } = gif;
  let canvas = new Uint8Array(width * height * 4); // RGBA, transparent start
  const summary = [];
  const frames = [];
  let previous = null;
  for (const frame of gif.frames) {
    if (frame.dispose === 2) canvas = new Uint8Array(width * height * 4);
    const indices = new Uint8Array(width * height);
    const filled = decodeLzw(frame.lzw, frame.minCodeSize, indices);
    assert.equal(filled, width * height, "LZW stream covers the whole frame");
    const palette = frame.localPalette ?? globalPalette;
    assert(palette, "a colour table is available for the frame");
    const overlay = canvas.slice();
    let opaque = 0;
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    for (let pixel = 0; pixel < indices.length; pixel += 1) {
      const entry = indices[pixel];
      if (frame.transparent && entry === frame.transparentIndex) continue;
      const offset = entry * 3;
      const target = pixel * 4;
      overlay[target] = palette[offset];
      overlay[target + 1] = palette[offset + 1];
      overlay[target + 2] = palette[offset + 2];
      overlay[target + 3] = 255;
    }
    for (let pixel = 0; pixel < overlay.length; pixel += 4) {
      if (overlay[pixel + 3] === 0) continue;
      opaque += 1;
      const x = (pixel / 4) % width;
      const y = Math.floor(pixel / 4 / width);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    let changed = null;
    if (previous) {
      changed = 0;
      for (let pixel = 0; pixel < overlay.length; pixel += 4) {
        if (
          overlay[pixel] !== previous[pixel] ||
          overlay[pixel + 1] !== previous[pixel + 1] ||
          overlay[pixel + 2] !== previous[pixel + 2] ||
          overlay[pixel + 3] !== previous[pixel + 3]
        ) {
          changed += 1;
        }
      }
    }
    summary.push({
      delayMs: frame.delayMs,
      dispose: frame.dispose,
      transparent: Boolean(frame.transparent),
      paletteColors: palette.length / 3,
      opaque,
      changed,
      box: maxX < 0 ? null : { minX, minY, maxX, maxY },
    });
    canvas = overlay;
    previous = overlay;
    if (collect) frames.push(overlay);
  }
  return { summary, last: canvas, frames };
}

/** Colours that appear in the composited frames, as packed RGB values. */
function visibleColours(gif) {
  const { width, height, globalPalette } = gif;
  const seen = new Set();
  let canvas = new Uint8Array(width * height * 4);
  for (const frame of gif.frames) {
    if (frame.dispose === 2) canvas = new Uint8Array(width * height * 4);
    const indices = new Uint8Array(width * height);
    decodeLzw(frame.lzw, frame.minCodeSize, indices);
    const palette = frame.localPalette ?? globalPalette;
    const overlay = canvas.slice();
    for (let pixel = 0; pixel < indices.length; pixel += 1) {
      const entry = indices[pixel];
      if (frame.transparent && entry === frame.transparentIndex) continue;
      const offset = entry * 3;
      const target = pixel * 4;
      const colour = (palette[offset] << 16) | (palette[offset + 1] << 8) | palette[offset + 2];
      seen.add(colour);
      overlay[target] = palette[offset];
      overlay[target + 1] = palette[offset + 1];
      overlay[target + 2] = palette[offset + 2];
      overlay[target + 3] = 255;
    }
    canvas = overlay;
  }
  return seen;
}

function paletteColours(gif) {
  const table = gif.globalPalette;
  const colours = new Set();
  for (let offset = 0; offset + 2 < table.length; offset += 3) {
    colours.add((table[offset] << 16) | (table[offset + 1] << 8) | table[offset + 2]);
  }
  return colours;
}

function summarise(file, options) {
  const gif = parseGif(file);
  const decoded = composite(gif, options);
  const delays = gif.frames.map((frame) => frame.delayMs);
  return {
    gif,
    decoded,
    totalMs: delays.reduce((sum, value) => sum + value, 0),
    delays,
    payloadBytes: gif.frames.reduce((sum, frame) => sum + frame.payload, 0),
    localTables: gif.frames.filter((frame) => frame.localPalette).length,
    transparentFrames: gif.frames.filter((frame) => frame.transparent).length,
    dispose: [...new Set(gif.frames.map((frame) => frame.dispose))].sort(),
  };
}

// ---------------------------------------------------------------------------
// Synthetic scenes
// ---------------------------------------------------------------------------

/** Deterministic busy animation: gradient, parallax blocks, arm and a disc. */
const DRAW_OPAQUE = `(canvas, index, frames) => {
  const ctx = canvas.getContext("2d");
  const size = canvas.width;
  const phase = (index / Math.max(1, frames)) * Math.PI * 2;
  const bg = ctx.createLinearGradient(0, 0, size, size);
  bg.addColorStop(0, "#10203c");
  bg.addColorStop(0.55, "#3d5a80");
  bg.addColorStop(1, "#e0d0a0");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, size, size);
  for (let lane = 0; lane < 4; lane += 1) {
    const drift = ((index * (2 + lane) + lane * 37) % (size + 90)) - 90;
    ctx.fillStyle = ["#204060", "#2c5378", "#183048", "#356a8c"][lane];
    ctx.fillRect(drift, size * (0.15 + lane * 0.18), size * 0.22, size * 0.1);
  }
  ctx.save();
  ctx.translate(size * 0.5, size * 0.62);
  ctx.rotate(Math.sin(phase) * 0.35);
  ctx.fillStyle = "#c9772f";
  ctx.fillRect(-size * 0.05, 0, size * 0.1, size * 0.28);
  ctx.fillStyle = "#f0c060";
  ctx.beginPath();
  ctx.arc(0, 0, size * 0.12, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  ctx.fillStyle = "rgba(255,255,255,0.85)";
  ctx.beginPath();
  ctx.arc(size * (0.3 + 0.25 * Math.abs(Math.sin(phase))), size * 0.3, size * 0.07, 0, Math.PI * 2);
  ctx.fill();
}`;

/** One moving square on nothing: any stale pixel outside it is a trail. */
const DRAW_TRANSPARENT = `(canvas, index, frames) => {
  const ctx = canvas.getContext("2d");
  const size = canvas.width;
  ctx.clearRect(0, 0, size, size);
  const span = size * 0.6;
  const left = size * 0.1 + span * (((index % frames) + 1) / frames);
  ctx.fillStyle = "#40e0a0";
  ctx.fillRect(left, size * 0.4, size * 0.2, size * 0.2);
}`;

/**
 * Bright flat bands with small near-black marks sliding over them. Every mark
 * is drawn at integer coordinates, so there is no antialiasing and the expected
 * colour of every pixel is known exactly: one band colour or `DARK`. The marks
 * reproduce the shape of the real defect (dark outlines over a bright
 * background), and the expectation is computed from the same `MARKS` table the
 * browser draws, so the decoded frames are compared pixel by pixel without
 * inspecting any picture.
 */
const DARK = [5, 5, 5];
const BANDS = [
  [255, 233, 176],
  [159, 224, 255],
  [255, 208, 232],
  [200, 255, 176],
];
const MARKS = [
  { x: 8, y: 44, w: 26, h: 26, vx: 2, vy: 0 },
  { x: 210, y: 120, w: 10, h: 44, vx: -1.5, vy: 0 },
  { x: 60, y: 250, w: 120, h: 4, vx: 0.75, vy: 0 },
  { x: 40, y: 200, w: 2, h: 2, vx: 1, vy: 1 },
  { x: 220, y: 300, w: 3, h: 3, vx: -0.5, vy: -1 },
  { x: 150, y: 20, w: 2, h: 12, vx: 0, vy: 2 },
];

/**
 * A pure-black 8x8 patch that only exists in source frames 2..6. The global
 * palette is quantized from 8 frames spread over the clip, so the sampler never
 * sees it and the table holds no black: the reserved delta marker (0,0,0) is
 * then the nearest entry for these pixels. Matching onto that slot makes the
 * patch invisible, which is exactly how real dark outlines over a bright
 * background turned into stippled trails.
 */
const FLASH = { x: 330, y: 8, w: 8, h: 8 };
const FLASH_FRAMES = [2, 3, 4, 5, 6];

const DRAW_DARK_MARKS = `(canvas, index) => {
  const ctx = canvas.getContext("2d");
  const size = canvas.width;
  const bands = spec.bands;
  const bandHeight = Math.ceil(size / bands.length);
  for (let band = 0; band < bands.length; band += 1) {
    const [r, g, b] = bands[band];
    ctx.fillStyle = "rgb(" + r + "," + g + "," + b + ")";
    ctx.fillRect(0, band * bandHeight, size, bandHeight);
  }
  const [dr, dg, db] = spec.dark;
  ctx.fillStyle = "rgb(" + dr + "," + dg + "," + db + ")";
  for (const mark of spec.marks) {
    const x = mark.x + Math.round(mark.vx * index);
    const y = mark.y + Math.round(mark.vy * index);
    ctx.fillRect(x, y, mark.w, mark.h);
  }
  if (spec.flashFrames.includes(index)) {
    ctx.fillStyle = "rgb(0,0,0)";
    const flash = spec.flash;
    ctx.fillRect(flash.x, flash.y, flash.w, flash.h);
  }
}`;

/**
 * Expected RGB of every pixel of the dark-marks scene, computed from `BANDS`
 * and `MARKS` exactly as the browser draws them.
 */
function darkMarksExpectation(size, frameCount) {
  const bandHeight = Math.ceil(size / BANDS.length);
  const expected = [];
  for (let index = 0; index < frameCount; index += 1) {
    const pixels = new Uint8Array(size * size * 3);
    for (let pixel = 0; pixel < size * size; pixel += 1) {
      const y = Math.floor(pixel / size);
      const band = BANDS[Math.min(BANDS.length - 1, Math.floor(y / bandHeight))];
      pixels[pixel * 3] = band[0];
      pixels[pixel * 3 + 1] = band[1];
      pixels[pixel * 3 + 2] = band[2];
    }
    const rects = MARKS.map((mark) => ({
      left: mark.x + Math.round(mark.vx * index),
      top: mark.y + Math.round(mark.vy * index),
      w: mark.w,
      h: mark.h,
      colour: DARK,
    }));
    if (FLASH_FRAMES.includes(index)) {
      rects.push({ left: FLASH.x, top: FLASH.y, w: FLASH.w, h: FLASH.h, colour: [0, 0, 0] });
    }
    for (const rect of rects) {
      for (let y = rect.top; y < rect.top + rect.h; y += 1) {
        for (let x = rect.left; x < rect.left + rect.w; x += 1) {
          if (x < 0 || y < 0 || x >= size || y >= size) continue;
          const offset = (y * size + x) * 3;
          pixels[offset] = rect.colour[0];
          pixels[offset + 1] = rect.colour[1];
          pixels[offset + 2] = rect.colour[2];
        }
      }
    }
    expected.push(pixels);
  }
  return expected;
}

/**
 * Pure black marks moving over the editor's default dark background
 * (`#21252d`). Black and that background differ by at most 45 levels per
 * channel, so a per-channel delta tolerance of 46 treats the whole contour as
 * "unchanged": a pixel that was black and becomes background (or the reverse)
 * is skipped and the previous frame keeps showing, which is a trail on exactly
 * this background. The scene exists to hold that boundary to a repaint.
 */
const UI_BACKGROUND_RGB = [0x21, 0x25, 0x2d];
const BLACK_ON_BACKGROUND = [
  { x: 20, y: 60, w: 22, h: 22, vx: 3, vy: 0 },
  { x: 300, y: 200, w: 4, h: 40, vx: -2, vy: 0 },
  { x: 50, y: 300, w: 2, h: 2, vx: 1, vy: -1 },
  { x: 180, y: 20, w: 2, h: 30, vx: 0, vy: 1 },
];

const DRAW_BLACK_ON_BACKGROUND = `(canvas, index) => {
  const ctx = canvas.getContext("2d");
  const size = canvas.width;
  const [r, g, b] = spec.background;
  ctx.fillStyle = "rgb(" + r + "," + g + "," + b + ")";
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = "rgb(0,0,0)";
  for (const mark of spec.marks) {
    const x = mark.x + Math.round(mark.vx * index);
    const y = mark.y + Math.round(mark.vy * index);
    ctx.fillRect(x, y, mark.w, mark.h);
  }
}`;

/** Expected RGB of the black-on-background scene, from the same tables. */
function blackOnBackgroundExpectation(size, frameCount) {
  const expected = [];
  for (let index = 0; index < frameCount; index += 1) {
    const pixels = new Uint8Array(size * size * 3);
    for (let pixel = 0; pixel < size * size; pixel += 1) {
      pixels[pixel * 3] = UI_BACKGROUND_RGB[0];
      pixels[pixel * 3 + 1] = UI_BACKGROUND_RGB[1];
      pixels[pixel * 3 + 2] = UI_BACKGROUND_RGB[2];
    }
    for (const mark of BLACK_ON_BACKGROUND) {
      const left = mark.x + Math.round(mark.vx * index);
      const top = mark.y + Math.round(mark.vy * index);
      for (let y = top; y < top + mark.h; y += 1) {
        for (let x = left; x < left + mark.w; x += 1) {
          if (x < 0 || y < 0 || x >= size || y >= size) continue;
          const offset = (y * size + x) * 3;
          pixels[offset] = 0;
          pixels[offset + 1] = 0;
          pixels[offset + 2] = 0;
        }
      }
    }
    expected.push(pixels);
  }
  return expected;
}

/**
 * Compare every composited frame with the expectation. Returns the worst
 * per-channel error and how many pixels are unpainted or further than `bound`
 * from their expected colour, which is what a stale ghost pixel looks like.
 */
function compareFrames(frames, expected, bound) {
  let worst = 0;
  let holes = 0;
  let wrong = 0;
  let worstPixel = null;
  for (let index = 0; index < frames.length; index += 1) {
    const frame = frames[index];
    const reference = expected[index];
    for (let pixel = 0; pixel < frame.length / 4; pixel += 1) {
      const offset = pixel * 4;
      if (frame[offset + 3] !== 255) {
        holes += 1;
        continue;
      }
      let worstHere = 0;
      for (let channel = 0; channel < 3; channel += 1) {
        const delta = Math.abs(frame[offset + channel] - reference[pixel * 3 + channel]);
        if (delta > worstHere) worstHere = delta;
      }
      if (worstHere > worst) {
        worst = worstHere;
        worstPixel = { frame: index, pixel, error: worstHere };
      }
      if (worstHere > bound) wrong += 1;
    }
  }
  return { worst, holes, wrong, worstPixel };
}

// ---------------------------------------------------------------------------
// Browser (source-level) phase
// ---------------------------------------------------------------------------

const server = await createServer({
  root: EDITOR_ROOT,
  server: { host: "127.0.0.1", port: 0, open: false, hmr: false },
  logLevel: "error",
});

let browser;
const pageProblems = [];
const scenarios = [];

try {
  await server.listen();
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage();
  page.on("pageerror", (error) => pageProblems.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") pageProblems.push(message.text());
  });
  await page.route("**/video-gif.html", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" }),
  );
  await page.goto(`${server.resolvedUrls.local[0]}video-gif.html`);

  /**
   * One source-level encode. Returns numeric metadata plus the GIF bytes; the
   * page never returns pixels, and the draw callback counts its own calls.
   */
  async function encodeSynthetic(spec) {
    const outcome = await page.evaluate(async (spec) => {
      const module = await import(new URL("/src/video/encode.ts", location.origin).href);
      const drawImpl = eval(spec.drawSource);
      let drawCalls = 0;
      const canvasSizes = new Set();
      const fractions = [];
      const controller = new AbortController();
      if (spec.abortAfter !== undefined) {
        const original = spec.abortAfter;
        let seen = 0;
        const aborting = (value) => {
          fractions.push(value);
          seen += 1;
          if (seen > original) controller.abort();
        };
        spec.onProgress = aborting;
      }
      let error = null;
      let bytes = null;
      let type = null;
      try {
        const blob = await module.encodeVideo({
          format: "gif",
          size: spec.size,
          fps: spec.fps,
          frameCount: spec.frameCount,
          transparent: spec.transparent,
          maxBytes: spec.maxBytes,
          signal: controller.signal,
          progress: (value) => {
            if (spec.onProgress) spec.onProgress(value);
            else fractions.push(value);
          },
          draw: (canvas, index) => {
            drawCalls += 1;
            canvasSizes.add(`${canvas.width}x${canvas.height}`);
            drawImpl(canvas, index, spec.frameCount);
          },
        });
        const array = new Uint8Array(await blob.arrayBuffer());
        let binary = "";
        for (let offset = 0; offset < array.length; offset += 0x8000) {
          binary += String.fromCharCode(...array.subarray(offset, offset + 0x8000));
        }
        bytes = btoa(binary);
        type = blob.type;
      } catch (caught) {
        error = { name: caught?.name, code: caught?.code, message: caught?.message };
      }
      return {
        bytes,
        type,
        error,
        drawCalls,
        canvasSizes: [...canvasSizes],
        fractions,
      };
    }, spec);
    if (outcome.bytes) outcome.buffer = Buffer.from(outcome.bytes, "base64");
    return outcome;
  }

  const opaqueSpec = {
    size: COMPACT_SIZE,
    fps: COMPACT_FPS,
    frameCount: COMPACT_FRAMES,
    transparent: false,
    drawSource: DRAW_OPAQUE,
  };

  // 1. Full-quality opaque encode: structure, motion, timing, palette.
  try {
    const name = "opaque-360p24-116-nocap";
    const started = Date.now();
    const outcome = await encodeSynthetic(opaqueSpec);
    assert.equal(outcome.error, null, `encode failed: ${outcome.error?.message}`);
    assert.equal(outcome.drawCalls, COMPACT_FRAMES, "draw() is called once per frame");
    assert.deepEqual(outcome.canvasSizes, [`${COMPACT_SIZE}x${COMPACT_SIZE}`]);
    assert.equal(outcome.type, "image/gif");
    await fsp.writeFile(path.join(outDir, `${name}.gif`), outcome.buffer);
    const summary = summarise(outcome.buffer);
    const { gif } = summary;

    assert.equal(gif.width, COMPACT_SIZE);
    assert.equal(gif.height, COMPACT_SIZE);
    assert.equal(gif.frames.length, COMPACT_FRAMES, "every frame is written");
    assert.equal(summary.totalMs, 4830, "centisecond delays add up to 4.83 s exactly");
    assert.equal(summary.localTables, 0, "only one global colour table is written");
    assert.equal(gif.globalPalette.length / 3, 256, "global table holds 256 slots");
    assert.deepEqual(summary.dispose, [1], "delta frames keep the previous frame");
    assert.equal(summary.transparentFrames, COMPACT_FRAMES - 1, "all but frame 0 are deltas");
    assert.equal(gif.loops, 0, "the reel loops forever");
    assert(gif.trailer, "trailer is present");
    assert(!gif.commentExtensions && gif.appExtensions === 1);

    // Non-blank motion: consecutive composite frames differ, and the busy
    // pixels reach a plausible share of the frame.
    const changed = summary.decoded.summary.slice(1).map((frame) => frame.changed);
    const moving = changed.filter((value) => value > 200).length;
    assert.equal(moving, changed.length, `every frame pair moves (${moving}/${changed.length})`);
    const medianChanged = [...changed].sort((a, b) => a - b)[Math.floor(changed.length / 2)];
    assert(medianChanged > 1200, `median changed pixels ${medianChanged}`);
    assert.equal(summary.decoded.summary[0].changed, null);

    // Stable colours: everything drawn comes from the single global table.
    const visible = visibleColours(gif);
    const allowed = paletteColours(gif);
    for (const colour of visible) {
      assert(allowed.has(colour), `colour ${colour.toString(16)} is in the global palette`);
    }

    // Bounds: progress is monotone, ends at exactly 1 and never exceeds it.
    const fractions = outcome.fractions;
    assert(fractions.length > 0, "progress is reported");
    for (let index = 1; index < fractions.length; index += 1) {
      assert(fractions[index] > fractions[index - 1], "progress strictly increases");
    }
    assert.equal(fractions.at(-1), 1, "progress ends at 1");

    pass(
      name,
      `${outcome.buffer.length} B frames=${gif.frames.length} duration=${summary.totalMs}ms ` +
        `palette=256 localTables=0 dispose=1 medianChanged=${medianChanged} ` +
        `payload=${summary.payloadBytes} elapsed=${Date.now() - started}ms`,
    );
    scenarios.push({
      name,
      bytes: outcome.buffer.length,
      frames: gif.frames.length,
      totalMs: summary.totalMs,
      medianChanged,
      sha256: createHash("sha256").update(outcome.buffer).digest("hex"),
    });
  } catch (error) {
    fail("opaque-360p24-116-nocap", error);
  }

  // 2. The compact cap: it must fit, keep the duration and report the frame rate.
  try {
    const name = "opaque-360p24-116-cap300k";
    const outcome = await encodeSynthetic({ ...opaqueSpec, maxBytes: COMPACT_BYTES });
    assert.equal(outcome.error, null, `encode failed: ${outcome.error?.message}`);
    assert(
      outcome.drawCalls >= COMPACT_FRAMES && outcome.drawCalls <= COMPACT_FRAMES * 4,
      `draw() runs once per frame per ladder attempt (${outcome.drawCalls})`,
    );
    await fsp.writeFile(path.join(outDir, `${name}.gif`), outcome.buffer);
    const summary = summarise(outcome.buffer);
    assert(
      outcome.buffer.length <= COMPACT_BYTES,
      `${outcome.buffer.length} B fits in ${COMPACT_BYTES} B`,
    );
    assert.equal(summary.totalMs, 4830, "duration is preserved by stretched delays");
    assert.equal(summary.localTables, 0, "still a single global colour table");
    assert.deepEqual(summary.dispose, [1]);
    assert.equal(summary.gif.loops, 0);
    const effectiveFps = summary.gif.frames.length / (summary.totalMs / 1000);
    const changed = summary.decoded.summary.slice(1).map((frame) => frame.changed);
    assert(
      changed.filter((value) => value > 200).length === changed.length,
      "decimated frames still move",
    );
    pass(
      name,
      `${outcome.buffer.length} B frames=${summary.gif.frames.length} ` +
        `duration=${summary.totalMs}ms effectiveFps=${effectiveFps.toFixed(1)} ` +
        `delays=${[...new Set(summary.delays)].sort((a, b) => a - b).join("/")}ms`,
    );
    scenarios.push({
      name,
      bytes: outcome.buffer.length,
      frames: summary.gif.frames.length,
      totalMs: summary.totalMs,
      effectiveFps: Number(effectiveFps.toFixed(2)),
      sha256: createHash("sha256").update(outcome.buffer).digest("hex"),
    });
  } catch (error) {
    fail("opaque-360p24-116-cap300k", error);
  }

  // 3. Transparent output stays transparent and leaves no trails behind.
  try {
    const name = "transparent-360p12-24";
    const frameCount = 24;
    const outcome = await encodeSynthetic({
      size: COMPACT_SIZE,
      fps: 12,
      frameCount,
      transparent: true,
      drawSource: DRAW_TRANSPARENT,
    });
    assert.equal(outcome.error, null, `encode failed: ${outcome.error?.message}`);
    assert.equal(outcome.drawCalls, frameCount, "draw() is called once per frame");
    await fsp.writeFile(path.join(outDir, `${name}.gif`), outcome.buffer);
    const summary = summarise(outcome.buffer);
    assert.equal(summary.gif.frames.length, frameCount);
    assert.equal(summary.totalMs, 2000, "12 fps for 24 frames is 2 s");
    assert.deepEqual(summary.dispose, [2], "every frame is cleared before the next");
    assert.equal(summary.transparentFrames, frameCount, "every frame declares transparency");
    assert.equal(summary.localTables, 0, "single global colour table");

    // The square is the only opaque content: a trail would show as opaque
    // pixels outside the square's own box for that frame.
    const expectedWidth = COMPACT_SIZE * 0.2;
    for (const [index, frame] of summary.decoded.summary.entries()) {
      assert(frame.box, `frame ${index} is not blank`);
      const width = frame.box.maxX - frame.box.minX + 1;
      const height = frame.box.maxY - frame.box.minY + 1;
      assert(
        width <= expectedWidth + 2 && height <= expectedWidth + 2,
        `frame ${index} box ${width}x${height} matches the moving square, not a trail`,
      );
      assert(frame.opaque > 0 && frame.opaque < COMPACT_SIZE * COMPACT_SIZE * 0.1);
    }
    const boxes = summary.decoded.summary.map((frame) => frame.box.minX);
    for (let index = 1; index < boxes.length; index += 1) {
      assert(boxes[index] > boxes[index - 1], "the square keeps moving right");
    }
    pass(
      name,
      `${outcome.buffer.length} B frames=${frameCount} duration=${summary.totalMs}ms ` +
        `dispose=2 transparentFrames=${summary.transparentFrames} ` +
        `lastBox=${JSON.stringify(summary.decoded.summary.at(-1).box)}`,
    );
    scenarios.push({
      name,
      bytes: outcome.buffer.length,
      frames: frameCount,
      totalMs: summary.totalMs,
      sha256: createHash("sha256").update(outcome.buffer).digest("hex"),
    });
  } catch (error) {
    fail("transparent-360p12-24", error);
  }

  // 3b. Dark marks over bright bands: every decoded pixel must be the colour
  // the source drew. A dark pixel that is silently left unpainted (reserved
  // transparent slot) shows the previous frame instead, which is the reported
  // stippled-trail defect, and fails this numeric comparison.
  const darkMarksSpec = {
    size: COMPACT_SIZE,
    fps: 24,
    frameCount: 60,
    transparent: false,
    drawSource: DRAW_DARK_MARKS,
    bands: BANDS,
    dark: DARK,
    marks: MARKS,
    flash: FLASH,
    flashFrames: FLASH_FRAMES,
  };
  for (const [name, cap, bound] of [
    ["dark-marks-nocap", undefined, 56],
    // A cap this small only the cheapest rung can meet, which is where the
    // widest delta tolerance is used: the marks must still land on the pixel.
    ["dark-marks-cap", 28_000, 72],
  ]) {
    try {
      const outcome = await encodeSynthetic(
        cap === undefined ? darkMarksSpec : { ...darkMarksSpec, maxBytes: cap },
      );
      assert.equal(outcome.error, null, `encode failed: ${outcome.error?.message}`);
      await fsp.writeFile(path.join(outDir, `${name}.gif`), outcome.buffer);
      const summary = summarise(outcome.buffer, { collect: true });
      const { frames } = summary.decoded;
      assert.equal(frames.length, summary.gif.frames.length);

      // The delta marker is named by the transparent index of a delta frame
      // (frame 0 is painted in full and declares no transparency). A marker
      // index in frame 0 means a real dark pixel was matched onto the reserved
      // slot and would be skipped from frame 1 on, leaving the previous frame
      // showing through instead of the new colour.
      const markerIndex = summary.gif.frames[1].transparentIndex;
      const firstIndices = new Uint8Array(COMPACT_SIZE * COMPACT_SIZE);
      const filledFirst = decodeLzw(
        summary.gif.frames[0].lzw,
        summary.gif.frames[0].minCodeSize,
        firstIndices,
      );
      assert.equal(filledFirst, COMPACT_SIZE * COMPACT_SIZE, "LZW stream covers frame 0");
      let markerPixels = 0;
      for (const entry of firstIndices) if (entry === markerIndex) markerPixels += 1;
      assert.equal(markerPixels, 0, "frame 0 never paints the reserved marker slot");

      const expected = darkMarksExpectation(COMPACT_SIZE, 60);
      // Compare each emitted frame with the source frame it must show. The
      // encoder keeps every frame when it fits and decimates on a tight cap;
      // the first delay names the step, so the mapping needs no guessing.
      const step = Math.max(1, Math.round(summary.delays[0] / (1000 / 24)));
      const mapped = summary.delays.map(
        (_, position) => expected[Math.min(59, position * step)],
      );
      const compared = compareFrames(frames, mapped, bound);
      assert.equal(compared.holes, 0, `${compared.holes} pixels were never painted`);
      assert.equal(
        compared.wrong,
        0,
        `${compared.wrong} pixels differ from the source by more than ${bound} ` +
          `(worst ${compared.worst} at ${JSON.stringify(compared.worstPixel)})`,
      );
      pass(
        name,
        `${outcome.buffer.length} B frames=${summary.gif.frames.length} ` +
          `duration=${summary.totalMs}ms ` +
          `fps=${(summary.gif.frames.length / (summary.totalMs / 1000)).toFixed(1)} ` +
          `worstChannelError=${compared.worst} holes=0 stalePixels=0 markerPixels=0`,
      );
      scenarios.push({
        name,
        bytes: outcome.buffer.length,
        frames: summary.gif.frames.length,
        totalMs: summary.totalMs,
        worstChannelError: compared.worst,
        sha256: createHash("sha256").update(outcome.buffer).digest("hex"),
      });
    } catch (error) {
      fail(name, error);
    }
  }

  // 3c. Black over the exact UI background, at full quality and at the
  // cheapest rung. The 45-level black/background step is inside the widest
  // tolerance, so only an explicit boundary repaint keeps the outline on the
  // pixel; a skipped pixel shows the previous frame there (hole or trail).
  {
    const scene = {
      size: COMPACT_SIZE,
      fps: 24,
      frameCount: 40,
      transparent: false,
      drawSource: DRAW_BLACK_ON_BACKGROUND,
      background: UI_BACKGROUND_RGB,
      marks: BLACK_ON_BACKGROUND,
    };
    const expected = blackOnBackgroundExpectation(COMPACT_SIZE, 40);
    let plainBytes = null;
    for (const [name, cap] of [
      ["black-on-background-nocap", null],
      ["black-on-background-cap", "cheapest"],
    ]) {
      try {
        const maxBytes = cap === "cheapest" ? Math.floor(plainBytes * 0.55) : undefined;
        if (cap === "cheapest" && (!plainBytes || maxBytes < 64)) {
          throw Error(`no usable uncapped size for the capped rung (${plainBytes})`);
        }
        const outcome = await encodeSynthetic(
          maxBytes === undefined ? scene : { ...scene, maxBytes },
        );
        assert.equal(outcome.error, null, `encode failed: ${outcome.error?.message}`);
        await fsp.writeFile(path.join(outDir, `${name}.gif`), outcome.buffer);
        const summary = summarise(outcome.buffer, { collect: true });
        const markerIndex = summary.gif.frames[1]?.transparentIndex;
        const firstIndices = new Uint8Array(COMPACT_SIZE * COMPACT_SIZE);
        decodeLzw(summary.gif.frames[0].lzw, summary.gif.frames[0].minCodeSize, firstIndices);
        for (const entry of firstIndices) {
          assert.notEqual(entry, markerIndex, "frame 0 never paints the reserved marker");
        }
        const step = Math.max(1, Math.round(summary.delays[0] / (1000 / 24)));
        if (cap === "cheapest") {
          assert(step > 1, `the capped rung decimates (step ${step})`);
          assert(summary.gif.frames.length < 40, "the capped rung really drops frames");
        }
        const mapped = summary.delays.map(
          (_, position) => expected[Math.min(39, position * step)],
        );
        const compared = compareFrames(summary.decoded.frames, mapped, 12);
        assert.equal(compared.holes, 0, `${compared.holes} pixels were never painted`);
        assert.equal(
          compared.wrong,
          0,
          `${compared.wrong} black/background pixels are stale ` +
            `(worst ${compared.worst} at ${JSON.stringify(compared.worstPixel)})`,
        );
        if (cap === "cheapest") plainBytes = null;
        else plainBytes = outcome.buffer.length;
        pass(
          name,
          `${outcome.buffer.length} B frames=${summary.gif.frames.length} ` +
            `duration=${summary.totalMs}ms step=${step} worstChannelError=${compared.worst} ` +
            `holes=0 stalePixels=0`,
        );
        scenarios.push({
          name,
          bytes: outcome.buffer.length,
          frames: summary.gif.frames.length,
          totalMs: summary.totalMs,
          step,
          worstChannelError: compared.worst,
          sha256: createHash("sha256").update(outcome.buffer).digest("hex"),
        });
      } catch (error) {
        fail(name, error);
      }
    }
  }

  // 4. An impossible cap is refused cleanly after the whole ladder.
  try {
    const name = "opaque-360p24-116-cap1k";
    const outcome = await encodeSynthetic({ ...opaqueSpec, maxBytes: 1024 });
    assert.equal(outcome.bytes, null, "no file is produced");
    assert.equal(outcome.error?.code, "size_limit_exceeded", `code ${outcome.error?.code}`);
    assert.match(outcome.error.message, /Cannot fit gif in 1024 bytes/);
    assert(
      outcome.drawCalls >= COMPACT_FRAMES && outcome.drawCalls <= COMPACT_FRAMES * 4,
      `the whole ladder ran (${outcome.drawCalls} draws)`,
    );
    pass(name, `refused: ${outcome.error.message}`);
    scenarios.push({ name, error: outcome.error.message });
  } catch (error) {
    fail("opaque-360p24-116-cap1k", error);
  }

  // 5. Bounds: the smallest legal size, a single frame, one frame per second.
  try {
    const name = "bounds-32p1-frames1";
    const outcome = await encodeSynthetic({
      size: 32,
      fps: 1,
      frameCount: 1,
      transparent: false,
      drawSource: DRAW_OPAQUE,
    });
    assert.equal(outcome.error, null, `encode failed: ${outcome.error?.message}`);
    assert.equal(outcome.drawCalls, 1);
    const summary = summarise(outcome.buffer);
    assert.equal(summary.gif.frames.length, 1);
    assert.equal(summary.totalMs, 1000, "a single frame at 1 fps lasts one second");
    assert.equal(summary.transparentFrames, 0, "a lone frame is never a delta");
    pass(name, `${outcome.buffer.length} B frames=1 duration=${summary.totalMs}ms`);
  } catch (error) {
    fail("bounds-32p1-frames1", error);
  }

  // 6. Cancellation still aborts mid-encode and reports nothing more.
  try {
    const name = "cancel-after-3-frames";
    const outcome = await encodeSynthetic({ ...opaqueSpec, abortAfter: 3 });
    assert.equal(outcome.bytes, null, "no file is produced");
    assert.equal(outcome.error?.name, "AbortError", `error ${outcome.error?.name}`);
    assert(outcome.drawCalls < COMPACT_FRAMES, "encoding stopped early");
    assert(outcome.fractions.every((value) => value < 1), "progress never reached 1");
    pass(name, `aborted after ${outcome.drawCalls} drawn frames`);
  } catch (error) {
    fail("cancel-after-3-frames", error);
  }

  assert.deepEqual(pageProblems, [], `no page error: ${pageProblems.join(" | ")}`);
} finally {
  await browser?.close().catch(() => {});
  await server.close().catch(() => {});
}

// ---------------------------------------------------------------------------
// Production build phase: the bundled Orbit project through the launcher CLI
// ---------------------------------------------------------------------------

const paths = resolvePaths({ root: REPO_ROOT });
const orbit = [];
assert(
  existsSync(path.join(paths.editorDist, "index.html")),
  `no production editor build in ${paths.editorDist}: run \`npm run build\` in animator/editor`,
);
assert(
  existsSync(paths.mcpBin ?? paths.mcpServer),
  `missing MCP entry point: ${paths.mcpBin ?? paths.mcpServer}`,
);

/** Newest mtime under the inputs of `vite build`, in ms. */
async function newestSourceMtime() {
  let newest = 0;
  const walk = async (target) => {
    const stat = await fsp.lstat(target).catch(() => null);
    if (!stat) return;
    if (stat.isDirectory()) {
      for (const entry of await fsp.readdir(target)) await walk(path.join(target, entry));
      return;
    }
    newest = Math.max(newest, stat.mtimeMs);
  };
  for (const root of [
    path.join(EDITOR_ROOT, "src"),
    path.join(EDITOR_ROOT, "index.html"),
    path.join(EDITOR_ROOT, "package.json"),
    path.join(EDITOR_ROOT, "vite.config.ts"),
  ]) {
    await walk(root);
  }
  return newest;
}

const session = await fsp.mkdtemp(path.join(EVIDENCE, `session-${process.pid}-`));
const socketPath = path.join(session, "launcher.sock");
const CLI_TIMEOUT_MS = 300_000;

function runCli(args) {
  return new Promise((resolve, reject) => {
    const child = spawn("npm", ["run", "animator:call", "--silent", "--", ...args], {
      cwd: REPO_ROOT,
      env: { ...process.env, AVENGINE_ANIMATOR_LAUNCHER_SOCKET: socketPath },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(Error(`npm run animator:call exceeded ${CLI_TIMEOUT_MS} ms`));
    }, CLI_TIMEOUT_MS);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stdout, stderr });
    });
  });
}

let orbitBrowser;
let launcher;
try {
  const source = await newestSourceMtime();
  const built = (await fsp.stat(path.join(paths.editorDist, "index.html"))).mtimeMs;
  assert(
    built >= source,
    `the production build (${paths.editorDist}) is older than animator/editor/src: run \`npm run build\` in animator/editor`,
  );

  launcher = await startAnimator({
    distDir: paths.editorDist,
    mcpServer: paths.mcpServer,
    mcpBin: paths.mcpBin,
    checkoutRoot: session,
    port: 0,
    ipcSocket: socketPath,
  });
  orbitBrowser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await orbitBrowser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(20_000);
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") pageErrors.push(message.text());
  });
  await page.goto(launcher.url);
  await page.locator(".stage canvas").waitFor();
  await page.addStyleTag({ content: ".animatorHint { display: none }" });
  await page.locator('.connection[data-state="connected"]').waitFor();
  assert.equal(await launcher.bridgeState(), "ready");

  const click = (name) => page.getByRole("button", { name, exact: true }).click();
  await click("Help");
  await page.locator(".helpList button").filter({ hasText: /Orbit:/ }).click();
  await click("Open Orbit example");
  await page.locator('footer .documentName[title="orbit.ron"]').waitFor();
  await page.waitForFunction(
    () => document.querySelector('select[aria-label="Clip"]')?.value === "wave",
  );

  async function exportOrbit(label, { maxBytes, background = "#101820" } = {}) {
    const out = path.join(outDir, `orbit-wave-${label}.gif`);
    const options = {
      clip: "wave",
      skin: null,
      format: "gif",
      preset: "compact",
      background,
      repeats: 1,
      ...(maxBytes === undefined ? {} : { maxBytes }),
    };
    const started = Date.now();
    const run = await runCli(["animator_export_video", JSON.stringify(options), "--out", out]);
    const buffer = await fsp.readFile(out).catch(() => null);
    return { run, buffer, out, options, elapsedMs: Date.now() - started };
  }

  // Wave holds each pose for a quarter second. At 24 fps only frames
  // 6, 12, …, 42 should change; check both the holds and the transitions.
  function waveMotion(summary) {
    assert.equal(summary.gif.frames.length, 48);
    const transitions = [];
    for (const [index, frame] of summary.decoded.summary.entries()) {
      if (!index) continue;
      if (index % 6 === 0) {
        assert(frame.changed > 500, `missing Wave transition at ${index}`);
        transitions.push(frame.changed);
      } else {
        assert.equal(frame.changed, 0, `unexpected motion at ${index}`);
      }
    }
    return { median: transitions.sort((a, b) => a - b)[3] };
  }

  /**
   * Numeric quality of the capped reel against the uncapped reel of the same
   * background: the capped attempt drops frames and freezes pixels, so its
   * decoded frames must stay close to what full quality displays at the same
   * source time. A trail or a stale region shows up here as a large tail.
   */
  function compareWithReference(frames, reference, step) {
    const histogram = new Array(256).fill(0);
    let sum = 0;
    let count = 0;
    let max = 0;
    let over96 = 0;
    for (let position = 0; position < frames.length; position += 1) {
      const frame = frames[position];
      const against = reference[Math.min(reference.length - 1, position * step)];
      for (let pixel = 0; pixel < frame.length; pixel += 4) {
        let here = 0;
        for (let channel = 0; channel < 3; channel += 1) {
          const delta = Math.abs(frame[pixel + channel] - against[pixel + channel]);
          if (delta > here) here = delta;
        }
        histogram[here] += 1;
        sum += here;
        count += 1;
        if (here > max) max = here;
        if (here > 96) over96 += 1;
      }
    }
    const percentile = (fraction) => {
      const target = fraction * count;
      let seen = 0;
      for (let value = 0; value < histogram.length; value += 1) {
        seen += histogram[value];
        if (seen >= target) return value;
      }
      return histogram.length - 1;
    };
    return {
      mean: Number((sum / count).toFixed(3)),
      p99: percentile(0.99),
      max,
      shareOver96: Number(((over96 / count) * 100).toFixed(4)),
    };
  }

  const UI_BACKGROUND = "#21252d";
  const sourceBytes = new Map();
  /** Composite frames of the uncapped #101820 reel, for the quality cross-check. */
  let referenceFrames = null;

  // 7. Uncapped full quality on both backgrounds: every source frame, full rate.
  for (const [background, suffix] of [
    ["#101820", "101820"],
    [UI_BACKGROUND, "21252d"],
  ]) {
    const name = `orbit-wave-fullquality-${suffix}`;
    try {
      const { run, buffer, out } = await exportOrbit(`fullquality-${suffix}`, { background });
      assert.equal(run.code, 0, `exit ${run.code}: ${run.stderr.trim().slice(0, 300)}`);
      const summary = summarise(buffer, { collect: suffix === "101820" });
      sourceBytes.set(background, buffer.length);
      assert.equal(summary.gif.frames.length, 48, "every source frame is written");
      assert.equal(summary.totalMs, 2000, `duration ${summary.totalMs}ms`);
      assert.deepEqual(summary.dispose, [1], "delta frames keep the previous frame");
      assert.equal(summary.localTables, 0, "single global colour table");
      assert.equal(summary.gif.loops, 0, "loops forever");
      const motion = waveMotion(summary);
      if (suffix === "101820") referenceFrames = summary.decoded.frames;
      pass(
        name,
        `${buffer.length} B frames=${summary.gif.frames.length} duration=${summary.totalMs}ms ` +
          `background=${background} medianChanged=${motion.median}`,
      );
      orbit.push({
        name,
        bytes: buffer.length,
        background,
        frames: summary.gif.frames.length,
        totalMs: summary.totalMs,
        medianChanged: motion.median,
        sha256: createHash("sha256").update(buffer).digest("hex"),
        file: out,
      });
    } catch (error) {
      fail(name, error);
    }
  }

  // 8. The 300 000 B cap on both backgrounds, with duration and motion intact.
  for (const [background, suffix] of [
    ["#101820", "101820"],
    [UI_BACKGROUND, "21252d"],
  ]) {
    const name = `orbit-wave-compact-cap300k-${suffix}`;
    try {
      const { run, buffer, out } = await exportOrbit(`compact-cap300k-${suffix}`, {
        maxBytes: COMPACT_BYTES,
        background,
      });
      assert.equal(run.code, 0, `exit ${run.code}: ${run.stderr.trim().slice(0, 300)}`);
      const lines = run.stdout.split("\n").map((line) => line.trim()).filter(Boolean);
      assert.equal(lines.length, 1, "one receipt line");
      const receipt = JSON.parse(lines[0]);
      assert.equal(receipt.ok, true);
      assert.equal(receipt.format, "gif");
      assert.equal(receipt.mime, "image/gif");
      assert.equal(receipt.bytes, buffer.length, "receipt size matches the file");
      assert.equal(
        createHash("sha256").update(buffer).digest("hex"),
        receipt.sha256,
        "receipt digest matches the file",
      );
      assert(buffer.length <= COMPACT_BYTES, `${buffer.length} B fits ${COMPACT_BYTES} B`);
      assert.match(buffer.subarray(0, 6).toString("latin1"), /^GIF8[79]a$/);

      const summary = summarise(buffer, { collect: suffix === "101820" });
      assert.equal(summary.gif.width, COMPACT_SIZE);
      assert.equal(summary.gif.height, COMPACT_SIZE);
      assert.equal(summary.totalMs, 2000, `duration ${summary.totalMs}ms matches 48/24 fps`);
      assert.equal(summary.localTables, 0, "single global colour table");
      assert.equal(summary.gif.loops, 0, "loops forever");
      assert(summary.gif.trailer, "trailer present");
      const motion = waveMotion(summary);
      const effectiveFps = summary.gif.frames.length / (summary.totalMs / 1000);
      assert.equal(effectiveFps, COMPACT_FPS);

      let quality = null;
      if (suffix === "101820") {
        assert(referenceFrames, "the uncapped reference was decoded first");
        const step = Math.max(1, Math.round(summary.delays[0] / (1000 / 24)));
        quality = compareWithReference(summary.decoded.frames, referenceFrames, step);
        assert(quality.mean <= 6, `mean channel delta ${quality.mean}`);
        assert(quality.p99 <= 64, `p99 channel delta ${quality.p99}`);
        assert(quality.max <= 96, `max channel delta ${quality.max}`);
        assert.equal(quality.shareOver96, 0, "no decoded pixel is a stale region");
        referenceFrames = null;
      } else {
        assert.equal(summary.gif.frames.length > 0, true);
      }
      pass(
        name,
        `${buffer.length} B frames=${summary.gif.frames.length} ` +
          `duration=${summary.totalMs}ms effectiveFps=${effectiveFps.toFixed(1)} ` +
          `background=${background} medianChanged=${motion.median}` +
          (quality
            ? ` vsFullQuality mean=${quality.mean} p99=${quality.p99} max=${quality.max}`
            : "") +
          ` sha256=${receipt.sha256}`,
      );
      orbit.push({
        name,
        bytes: buffer.length,
        baselineBytes: sourceBytes.get(background),
        ratio: Number((buffer.length / sourceBytes.get(background)).toFixed(4)),
        background,
        frames: summary.gif.frames.length,
        totalMs: summary.totalMs,
        effectiveFps: Number(effectiveFps.toFixed(2)),
        medianChanged: motion.median,
        quality,
        sha256: receipt.sha256,
        file: out,
      });
    } catch (error) {
      fail(name, error);
    }
  }

  // 9. An unreachable cap still fails cleanly, bounded and without a file.
  try {
    const name = "orbit-wave-cap-refused";
    const { run, buffer, out } = await exportOrbit("cap-refused", { maxBytes: 1 });
    assert.equal(buffer, null, "no output file");
    assert.equal(run.code, 1, `exit ${run.code}`);
    assert.equal(run.stdout.trim(), "", "no receipt");
    assert(run.stderr.length < 2000, `bounded stderr (${run.stderr.length} B)`);
    assert.match(run.stderr, /size_limit_exceeded/);
    const leftovers = (await fsp.readdir(outDir)).filter((name) => name.endsWith(".part"));
    assert.deepEqual(leftovers, [], "no temp file is left behind");
    await fsp.rm(out, { force: true });
    pass(name, run.stderr.trim().replace(/\s+/g, " ").slice(0, 200));
  } catch (error) {
    fail("orbit-wave-cap-refused", error);
  }

  assert.deepEqual(pageErrors, [], `no page error: ${pageErrors.join(" | ")}`);
  assert.equal(await launcher.bridgeState(), "ready", "the bridge survived every transfer");
} finally {
  await orbitBrowser?.close().catch(() => {});
  await launcher?.close().catch(() => {});
  await fsp.rm(session, { recursive: true, force: true });
}

const evidence = {
  chromium: process.env.CHROMIUM_PATH,
  editorDist: paths.editorDist,
  mcpServer: paths.mcpBin ? null : paths.mcpServer,
  mcpBin: paths.mcpBin,
  scenarios,
  orbit,
  results,
};
await fsp.writeFile(
  path.join(EVIDENCE, "receipts.json"),
  `${JSON.stringify(evidence, null, 2)}\n`,
);
const failures = results.filter((entry) => entry.status === "fail");
console.log(`${results.length - failures.length}/${results.length} checks passed`);
assert.deepEqual(failures, [], `failed checks:\n${failures.map((f) => f.name).join("\n")}`);
