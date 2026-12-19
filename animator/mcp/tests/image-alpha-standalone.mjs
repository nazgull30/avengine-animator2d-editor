// Independent PNG and WebP alpha extraction for the standalone asset tool.
//
// These checks run on plain Node: they build synthetic PNG bytes, read the
// shared WebP fixtures through the committed WASM decoder, and pin every bound
// the module shares with the runtime `AlphaMask` and the browser
// `readAlphaMask`, so a future change cannot quietly start allocating an
// oversized grid or decoding bytes the shared decoder refuses.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";
import test from "node:test";

import {
  ImageAlphaError,
  MAX_CONVERT_COVERAGE,
  MAX_IMAGE_DIMENSION,
  MAX_IMAGE_PIXELS,
  decodeWebp,
  imageHeader,
  readAlphaMask,
} from "../image-alpha.mjs";

const fixtureDir = join(dirname(fileURLToPath(import.meta.url)), "../../crates/image/tests/fixtures");

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "latin1");
  const body = Buffer.concat([head.subarray(4), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body) >>> 0, 0);
  return Buffer.concat([head, data, crc]);
}

/** Build one 8-bit PNG from raw sample rows (no filter bytes). */
function png({ width, height, colorType, rows, palette, transparency, bitDepth = 8, interlace = 0 }) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = bitDepth;
  header[9] = colorType;
  header[12] = interlace;
  const raw = [];
  for (const row of rows) raw.push(Buffer.from([0]), Buffer.from(row));
  const parts = [
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
  ];
  if (palette) parts.push(chunk("PLTE", Buffer.from(palette)));
  if (transparency) parts.push(chunk("tRNS", Buffer.from(transparency)));
  parts.push(chunk("IDAT", deflateSync(Buffer.concat(raw))));
  parts.push(chunk("IEND", Buffer.alloc(0)));
  return Buffer.concat(parts);
}

function rgbaImage(width, height, pixels) {
  const rows = [];
  for (let y = 0; y < height; y += 1) {
    const row = [];
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a] = pixels[y * width + x];
      row.push(r, g, b, a);
    }
    rows.push(row);
  }
  return png({ width, height, colorType: 6, rows });
}

const RED_HALF = [
  [255, 0, 0, 255],
  [0, 255, 0, 128],
  [0, 0, 255, 0],
  [10, 20, 30, 64],
  [40, 50, 60, 255],
  [70, 80, 90, 1],
];

test("reads RGBA coverage in row-major order without a vertical flip", () => {
  const mask = readAlphaMask(rgbaImage(3, 2, RED_HALF), null);
  assert.equal(mask.width, 3);
  assert.equal(mask.height, 2);
  const expected = RED_HALF.map((pixel) => pixel[3] / 255);
  for (let index = 0; index < expected.length; index += 1) {
    assert.ok(Math.abs(mask.coverage[index] - expected[index]) < 1e-7, `pixel ${index}`);
  }
});

test("reads an explicit source region as its own grid", () => {
  const mask = readAlphaMask(rgbaImage(3, 2, RED_HALF), [1, 0, 2, 2]);
  assert.equal(mask.width, 2);
  assert.equal(mask.height, 2);
  assert.deepEqual([...mask.coverage].map((value) => Math.round(value * 255)), [128, 0, 255, 1]);
});

test("treats an image without an alpha channel as fully opaque", () => {
  const bytes = png({
    width: 2,
    height: 1,
    colorType: 2,
    rows: [[1, 2, 3, 4, 5, 6]],
  });
  const mask = readAlphaMask(bytes, null);
  assert.deepEqual([...mask.coverage], [1, 1]);
});

test("reads the alpha channel of a grayscale-with-alpha image", () => {
  const bytes = png({ width: 2, height: 1, colorType: 4, rows: [[9, 0, 8, 200]] });
  const mask = readAlphaMask(bytes, null);
  assert.deepEqual([...mask.coverage].map((value) => Math.round(value * 255)), [0, 200]);
});

test("reads a palette image's tRNS alpha and defaults the rest to opaque", () => {
  const bytes = png({
    width: 3,
    height: 1,
    colorType: 3,
    palette: [255, 0, 0, 0, 255, 0, 0, 0, 255],
    transparency: [0, 100],
    rows: [[0, 1, 2]],
  });
  const mask = readAlphaMask(bytes, null);
  assert.deepEqual([...mask.coverage].map((value) => Math.round(value * 255)), [0, 100, 255]);
});

test("applies every PNG filter type when decoding", () => {
  // 2x2 RGBA, rows filtered with Sub (1) and Up (2).
  const first = [255, 0, 0, 255, 0, 128, 0, 0];
  const raw = [
    0,
    ...first,
    // Second row is identical to the first, encoded as an Up filter of zeros.
    2,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
  ];
  const header = Buffer.alloc(13);
  header.writeUInt32BE(2, 0);
  header.writeUInt32BE(2, 4);
  header[8] = 8;
  header[9] = 6;
  const bytes = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.from(raw))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  const mask = readAlphaMask(bytes, null);
  assert.deepEqual([...mask.coverage].map((value) => Math.round(value * 255)), [255, 0, 255, 0]);
});

test("declares PNG and WebP header dimensions from the leading bytes", () => {
  const png = rgbaImage(2, 1, [
    [0, 0, 0, 255],
    [0, 0, 0, 255],
  ]);
  assert.deepEqual(imageHeader(png), { format: "png", width: 2, height: 1 });
  const webp = Buffer.alloc(30);
  webp.write("RIFF", 0, "latin1");
  webp.write("WEBP", 8, "latin1");
  webp.write("VP8X", 12, "latin1");
  webp.writeUInt32LE(1, 20);
  webp.writeUIntLE(19, 24, 3);
  webp.writeUIntLE(6, 27, 3);
  assert.deepEqual(imageHeader(webp), { format: "webp", width: 20, height: 7 });
  assert.throws(() => imageHeader(webp, "image/png"), { code: "invalid_image" });
});

test("decodes the shared static WebP fixtures and reads their alpha coverage", async () => {
  const lossless = await readFile(join(fixtureDir, "lossless_alpha.webp"));
  const decoded = decodeWebp(lossless);
  assert.deepEqual({ width: decoded.width, height: decoded.height }, { width: 4, height: 3 });
  assert.equal(decoded.pixels.length, 4 * 3 * 4);
  assert.equal(decoded.pixels instanceof Buffer, true);
  const mask = readAlphaMask(lossless, null);
  assert.deepEqual(
    [...mask.coverage].map((value) => Math.round(value * 255)),
    [255, 128, 0, 255, 40, 200, 4, 255, 0, 255, 255, 255],
  );
  const region = readAlphaMask(lossless, [1, 1, 2, 2]);
  assert.deepEqual([...region.coverage].map((value) => Math.round(value * 255)), [200, 4, 255, 255]);
  const opaque = readAlphaMask(await readFile(join(fixtureDir, "lossless_opaque.webp")), null);
  assert.deepEqual([...opaque.coverage], [1, 1, 1, 1, 1, 1]);
  const lossy = readAlphaMask(await readFile(join(fixtureDir, "lossy_alpha.webp")), null);
  assert.deepEqual(
    [...new Set(Array.from(lossy.coverage).map((value) => Math.round(value * 255)))].sort((a, b) => a - b),
    [0, 128, 200, 255],
  );
});

test("refuses animated, truncated and oversized WebP bytes with stable codes", async () => {
  const cases = [
    ["animated.webp", "animated"],
    ["truncated_lossy.webp", "truncated"],
    ["oversized_header.webp", "dimensions_too_large"],
    ["oversized_pixels.webp", "dimensions_too_large"],
  ];
  for (const [name, code] of cases) {
    const bytes = await readFile(join(fixtureDir, name));
    assert.throws(() => decodeWebp(bytes), { code }, name);
    assert.throws(() => readAlphaMask(bytes, null), { code }, name);
  }
});

test("rejects a region outside the image", () => {
  assert.throws(() => readAlphaMask(rgbaImage(2, 2, RED_HALF.slice(0, 4)), [1, 1, 2, 2]), {
    code: "region_out_of_bounds",
  });
});

test("rejects malformed and over-limit regions before decoding", () => {
  const bytes = rgbaImage(2, 2, RED_HALF.slice(0, 4));
  assert.throws(() => readAlphaMask(bytes, [0, 0, 0, 1]), { code: "invalid_region" });
  assert.throws(() => readAlphaMask(bytes, [0, 0, 1.5, 1]), { code: "invalid_region" });
  assert.throws(() => readAlphaMask(bytes, [0, 0, -1, 1]), { code: "invalid_region" });
  assert.throws(() => readAlphaMask(bytes, [0, 0, MAX_IMAGE_DIMENSION + 1, 1]), {
    code: "region_too_large",
  });
  assert.throws(() => readAlphaMask(bytes, [0, 0, MAX_IMAGE_DIMENSION, MAX_IMAGE_DIMENSION]), {
    code: "region_too_large",
  });
});

test("caps the effective conversion region, whole image or explicit crop", () => {
  const whole = rgbaImage(2, 2, RED_HALF.slice(0, 4));
  assert.throws(() => readAlphaMask(whole, null, () => {}, 2), { code: "conversion_too_large" });
  assert.doesNotThrow(() => readAlphaMask(whole, [0, 0, 1, 1], () => {}, 2));
});

test("rejects headers over the shared image limits before decoding", () => {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(MAX_IMAGE_DIMENSION + 1, 0);
  header.writeUInt32BE(1, 4);
  header[8] = 8;
  header[9] = 6;
  const overWide = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  assert.throws(() => readAlphaMask(overWide, null), { code: "invalid_image" });
  header.writeUInt32BE(MAX_IMAGE_DIMENSION, 0);
  header.writeUInt32BE(MAX_IMAGE_DIMENSION, 4);
  assert.ok(MAX_IMAGE_DIMENSION * MAX_IMAGE_DIMENSION > MAX_IMAGE_PIXELS);
});

test("rejects unreadable, unsupported and non-PNG bytes explicitly", () => {
  assert.throws(() => readAlphaMask(Buffer.from("not an image"), null), {
    code: "invalid_image",
  });
  const truncated = rgbaImage(2, 2, RED_HALF.slice(0, 4)).subarray(0, 40);
  assert.throws(() => readAlphaMask(truncated, null), { code: "invalid_image" });
  const sixteenBit = png({
    width: 1,
    height: 1,
    colorType: 6,
    bitDepth: 16,
    rows: [[0, 0, 0, 0, 0, 0, 0, 255]],
  });
  assert.throws(() => readAlphaMask(sixteenBit, null), {
    code: "invalid_image",
    message: /8-bit/,
  });
  const interlaced = png({
    width: 1,
    height: 1,
    colorType: 6,
    interlace: 1,
    rows: [[0, 0, 0, 255]],
  });
  assert.throws(() => readAlphaMask(interlaced, null), {
    code: "invalid_image",
    message: /interlaced/,
  });
});

test("runs the staleness check around the decode and propagates its throw", () => {
  let calls = 0;
  readAlphaMask(rgbaImage(2, 1, [[0, 0, 0, 255], [0, 0, 0, 0]]), null, () => {
    calls += 1;
  });
  assert.equal(calls, 2);
  assert.throws(
    () =>
      readAlphaMask(rgbaImage(1, 1, [[0, 0, 0, 255]]), null, () => {
        throw new Error("stale");
      }),
    /stale/,
  );
});

test("reports a stable error class for every refusal", () => {
  assert.ok(new ImageAlphaError("invalid_image", "x") instanceof Error);
  assert.equal(new ImageAlphaError("invalid_image", "x").code, "invalid_image");
  assert.equal(MAX_CONVERT_COVERAGE, 1 << 20);
});
