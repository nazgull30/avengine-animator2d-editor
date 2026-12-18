// PNG capture metrics for browser receipts.
//
// Playwright screenshots the element the same way the reference captures do, and
// the PNG is decoded here so every renderer check is a text metric: no image is
// attached to a report and no pixels leave this module as a picture.
//
// Only 8-bit, non-interlaced truecolour captures are accepted; anything else is
// a capture bug worth failing on rather than silently averaging.

import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";

/** Decode an 8-bit truecolour PNG into RGBA8 pixels. */
export function decodePng(buffer) {
  assert.equal(buffer.readUInt32BE(0), 0x89504e47, "not a PNG");
  let at = 8;
  let width = 0;
  let height = 0;
  let depth = 0;
  let type = 0;
  let interlace = 0;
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
  let read = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[read++];
    const line = raw.subarray(read, read + stride);
    read += stride;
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
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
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

/**
 * Colour variety and spread for one capture.
 *
 * `nonUniform` is the share of pixels that are not the single most common
 * colour, so a blank or solid canvas scores zero and a real drawing scores
 * clearly positive. `opaque` is the share of pixels with a full alpha channel,
 * which a configured canvas surface must be.
 */
export function captureMetrics(image) {
  const { width, height, pixels } = image;
  const counts = new Map();
  let opaque = 0;
  for (let at = 0; at < pixels.length; at += 4) {
    if (pixels[at + 3] < 250) continue;
    opaque += 1;
    const key = (pixels[at] << 16) | (pixels[at + 1] << 8) | pixels[at + 2];
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const dominant = counts.size ? Math.max(...counts.values()) : 0;
  const total = width * height;
  return {
    width,
    height,
    colours: counts.size,
    opaque: total ? opaque / total : 0,
    nonUniform: total ? 1 - dominant / total : 0,
  };
}

/**
 * Painted coverage, extent and a 16x16 occupancy grid, as text.
 *
 * "Painted" means noticeably different from the median corner colour, the same
 * rule the reference pixel checks use, so a WebGPU alignment report never needs
 * an image attached to it.
 */
export function paintMetrics(image) {
  const { width, height, pixels } = image;
  const corners = [
    0,
    (width - 1) * 4,
    (height - 1) * width * 4,
    ((height - 1) * width + width - 1) * 4,
  ].map((offset) => [
    pixels[offset],
    pixels[offset + 1],
    pixels[offset + 2],
    pixels[offset + 3],
  ]);
  const backdrop = [0, 1, 2, 3].map((channel) => {
    const values = corners.map((corner) => corner[channel]).sort((a, b) => a - b);
    return values[1];
  });
  const columns = 16;
  const rows = 16;
  const counts = new Array(columns * rows).fill(0);
  const totals = new Array(columns * rows).fill(0);
  const sumsX = new Array(columns * rows).fill(0);
  const sumsY = new Array(columns * rows).fill(0);
  const representatives = new Array(columns * rows).fill(null);
  const nearest = new Array(columns * rows).fill(Infinity);
  let coverage = 0;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    const row = Math.min(rows - 1, Math.floor((y * rows) / height));
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * 4;
      const cell = row * columns + Math.min(columns - 1, Math.floor((x * columns) / width));
      totals[cell] += 1;
      const distance =
        Math.abs(pixels[at] - backdrop[0]) +
        Math.abs(pixels[at + 1] - backdrop[1]) +
        Math.abs(pixels[at + 2] - backdrop[2]) +
        Math.abs(pixels[at + 3] - backdrop[3]);
      if (distance <= 24) continue;
      coverage += 1;
      counts[cell] += 1;
      sumsX[cell] += x;
      sumsY[cell] += y;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  // A representative painted pixel per cell: the painted pixel closest to the
  // cell's painted centroid. A plain centroid can fall in a gap between two
  // shapes, so probes use this point to land on real artwork.
  for (let y = 0; y < height; y += 1) {
    const row = Math.min(rows - 1, Math.floor((y * rows) / height));
    for (let x = 0; x < width; x += 1) {
      const cell = row * columns + Math.min(columns - 1, Math.floor((x * columns) / width));
      if (!counts[cell]) continue;
      const meanX = sumsX[cell] / counts[cell];
      const meanY = sumsY[cell] / counts[cell];
      const distance = (x - meanX) ** 2 + (y - meanY) ** 2;
      // The paint check is repeated here to keep one definition of "painted".
      const at = (y * width + x) * 4;
      const painted =
        Math.abs(pixels[at] - backdrop[0]) +
          Math.abs(pixels[at + 1] - backdrop[1]) +
          Math.abs(pixels[at + 2] - backdrop[2]) +
          Math.abs(pixels[at + 3] - backdrop[3]) >
        24;
      if (!painted) continue;
      if (distance < nearest[cell]) {
        nearest[cell] = distance;
        representatives[cell] = [x, y];
      }
    }
  }
  return {
    width,
    height,
    coverage,
    bbox: coverage ? [minX, minY, maxX, maxY] : null,
    /** Painted fraction per 16x16 cell, row-major. */
    grid: counts.map((count, index) => count / Math.max(1, totals[index])),
    /** Painted-pixel centroid per cell, so a probe can land inside the art. */
    cells: counts.map((count, index) => ({
      count,
      x: count ? sumsX[index] / count : 0,
      y: count ? sumsY[index] / count : 0,
      representative: representatives[index],
    })),
  };
}
