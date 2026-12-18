// Cross-format transparency regression for the video exporters.
//
// The WebM path has its own numeric check in `video-alpha.mjs`, which decodes
// the VP8 colour and alpha tracks, compares every alpha level and reads the
// composited playback pixels back. This file covers the rest of the matrix at
// the same point of entry, `encodeVideo`:
//
//   * WebP keeps eight-bit alpha per pixel, so the decoded pixels must carry the
//     drawn levels within WebP's lossy tolerance.
//   * GIF output has binary transparency: the encoder maps alpha below 128 to
//     its transparent index and everything else to an opaque palette entry.
//   * MP4 is opaque-only and must be refused explicitly with
//     `transparent_unsupported` before any encoder starts, naming the formats
//     that do keep alpha.
//
// Decoding uses the browser's own image decoder (`createImageBitmap`) and reads
// RGBA pixels from a canvas; nothing is written as an image and no picture is
// inspected.
//
//   CHROMIUM_PATH=... NODE_PATH=... node tests/video-alpha-formats.mjs <capture-dir>
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/video-alpha-formats.mjs <capture-dir>");
await mkdir(dir, { recursive: true });

const root = fileURLToPath(new URL("../", import.meta.url));
const SIZE = 64;
const FPS = 4;
const FRAMES = 3;
/** Constant patch colour, so a premultiplied or shifted plane cannot hide. */
const FG = [192, 96, 32];
const TILE = 16;
/** Alpha levels drawn side by side: opaque, above and below the GIF cut-off. */
const LEVELS = [255, 200, 60];
/** WebP is lossy: an eight-bit alpha plane may drift a little. */
const WEBP_ALPHA_TOLERANCE = 16;
const WEBP_COLOUR_TOLERANCE = 12;
/** GIF quantises its palette to 240 entries, so colour drift is wider. */
const GIF_COLOUR_TOLERANCE = 24;

let server;
let browser;
try {
  server = await createServer({
    root,
    server: { host: "127.0.0.1", port: 0, open: false, hmr: false },
    logLevel: "error",
  });
  await server.listen();
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: ["--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    // A full Chromium build fetches /favicon.ico for a document that declares
    // no icon; it is browser chrome, not the encoder. The editor shell declares
    // one, so only a replaced document still asks, and any other 404 is real.
    if ((message.location()?.url ?? "").endsWith("/favicon.ico")) return;
    pageErrors.push(message.text());
  });
  await page.goto(server.resolvedUrls.local[0]);

  const encoded = await page.evaluate(
    async ({ size, fps, frameCount, levels, fg, tile }) => {
      const module = await import(new URL("/src/video/encode.ts", location.origin).href);
      const draw = (canvas, index) => {
        const ctx = canvas.getContext("2d");
        ctx.clearRect(0, 0, size, size);
        for (let slot = 0; slot < levels.length; slot += 1) {
          ctx.fillStyle = `rgba(${fg[0]}, ${fg[1]}, ${fg[2]}, ${levels[slot] / 255})`;
          ctx.fillRect(slot * (tile + 8) + 4, 4, tile, tile);
        }
        // An opaque marker keeps frames distinct without touching the patches.
        ctx.fillStyle = "rgba(255, 255, 255, 1)";
        ctx.fillRect(size - 6, (index * 3) % (size - 6), 3, 3);
      };
      const encode = (format) =>
        module.encodeVideo({
          format,
          size,
          fps,
          frameCount,
          transparent: true,
          signal: new AbortController().signal,
          progress: () => {},
          draw,
        });

      const sampleOf = async (blob) => {
        const bitmap = await createImageBitmap(blob);
        const canvas = document.createElement("canvas");
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(bitmap, 0, 0);
        bitmap.close();
        const pixel = (x, y) => Array.from(ctx.getImageData(x, y, 1, 1).data);
        const patches = levels.map((level, slot) => {
          const x = slot * (tile + 8) + 4 + tile / 2;
          const y = 4 + tile / 2;
          const [r, g, b, a] = pixel(x, y);
          return { level, rgb: [r, g, b], alpha: a };
        });
        return {
          width: canvas.width,
          height: canvas.height,
          clear: pixel(canvas.width - 3, canvas.height - 3),
          patches,
        };
      };

      const webp = await encode("webp");
      const gif = await encode("gif");
      const formats = {
        webp: { type: webp.type, bytes: webp.size, decoded: await sampleOf(webp) },
        gif: { type: gif.type, bytes: gif.size, decoded: await sampleOf(gif) },
      };

      let mp4 = null;
      try {
        await encode("mp4");
        mp4 = { code: null, message: "MP4 accepted a transparent request" };
      } catch (error) {
        mp4 = { code: error.code ?? null, message: error.message };
      }
      return { formats, mp4 };
    },
    { size: SIZE, fps: FPS, frameCount: FRAMES, levels: LEVELS, fg: FG, tile: TILE },
  );

  const channelsOf = (rgb) => rgb.slice(0, 3);
  const worstChannel = (rgb, expected) =>
    Math.max(...channelsOf(rgb).map((value, index) => Math.abs(value - expected[index])));

  const { webp, gif } = encoded.formats;

  // WebP: eight-bit alpha survives the lossy encode.
  assert.equal(webp.type, "image/webp");
  assert.deepEqual([webp.decoded.width, webp.decoded.height], [SIZE, SIZE]);
  assert(
    webp.decoded.clear[3] <= 8,
    `WebP clears to alpha 0, got ${webp.decoded.clear[3]}`,
  );
  const webpRows = webp.decoded.patches;
  for (const patch of webpRows) {
    const drift = Math.abs(patch.alpha - patch.level);
    assert(
      drift <= WEBP_ALPHA_TOLERANCE,
      `WebP alpha ${patch.level} decoded as ${patch.alpha}`,
    );
  }
  const webpOpaque = webpRows.find((patch) => patch.level === 255);
  assert(
    worstChannel(webpOpaque.rgb, FG) <= WEBP_COLOUR_TOLERANCE,
    `WebP opaque colour ${webpOpaque.rgb.join(",")} drifted from ${FG.join(",")}`,
  );

  // GIF: binary transparency with a cut-off at alpha 128.
  assert.equal(gif.type, "image/gif");
  assert.deepEqual([gif.decoded.width, gif.decoded.height], [SIZE, SIZE]);
  assert.equal(gif.decoded.clear[3], 0, "GIF clear pixels keep the transparent index");
  const gifOpaque = gif.decoded.patches.find((patch) => patch.level === 255);
  const gifUpperMid = gif.decoded.patches.find((patch) => patch.level === 200);
  const gifLowerMid = gif.decoded.patches.find((patch) => patch.level === 60);
  assert.equal(gifOpaque.alpha, 255, "GIF opaque pixels stay opaque");
  assert.equal(gifUpperMid.alpha, 255, "GIF alpha 200 stays opaque");
  assert.equal(gifLowerMid.alpha, 0, "GIF alpha 60 becomes the transparent index");
  assert(
    worstChannel(gifOpaque.rgb, FG) <= GIF_COLOUR_TOLERANCE,
    `GIF opaque colour ${gifOpaque.rgb.join(",")} drifted from ${FG.join(",")}`,
  );

  // MP4: identified as an unsupported transparent mode before encoding.
  assert.equal(encoded.mp4.code, "transparent_unsupported", encoded.mp4.message);
  for (const name of ["webm", "gif", "webp"]) {
    assert(
      encoded.mp4.message.includes(name),
      `MP4 refusal names ${name}: ${encoded.mp4.message}`,
    );
  }

  assert.deepEqual(pageErrors, []);

  await writeFile(
    join(dir, "video-alpha-formats.json"),
    `${JSON.stringify(
      {
        chromium: browser.version(),
        size: SIZE,
        fps: FPS,
        frameCount: FRAMES,
        foreground: FG,
        levels: LEVELS,
        webp: { bytes: webp.bytes, patches: webp.decoded.patches, clear: webp.decoded.clear },
        gif: { bytes: gif.bytes, patches: gif.decoded.patches, clear: gif.decoded.clear },
        mp4: encoded.mp4,
        pageErrors,
      },
      null,
      2,
    )}\n`,
  );

  console.log(
    `PASS webp: ${webp.bytes} B alpha=${webp.decoded.patches
      .map((patch) => `${patch.level}->${patch.alpha}`)
      .join(" ")} clear=${webp.decoded.clear[3]}`,
  );
  console.log(
    `PASS gif: ${gif.bytes} B alpha=${gif.decoded.patches
      .map((patch) => `${patch.level}->${patch.alpha}`)
      .join(" ")} clear=${gif.decoded.clear[3]}`,
  );
  console.log(`PASS mp4: ${encoded.mp4.code} ${encoded.mp4.message}`);
  console.log("Transparent WebP and GIF alpha and the opaque MP4 refusal verified");
} finally {
  await browser?.close();
  await server?.close();
}
