// Synthetic multilayer PSD writer used by the PSD import check.
//
// It emits the smallest valid file the reader accepts: one 8-bit RGB layer per
// entry with an alpha channel, straight raster channel data (or PackBits), the
// documented layer record layout and optional `luni`/`lsct` blocks. Nothing is
// decoded from Photoshop, so every expectation in the test is independent of
// the reader under test.

function writer() {
  const bytes = [];
  return {
    bytes,
    u8: (value) => bytes.push(value & 0xff),
    u16: (value) => bytes.push((value >> 8) & 0xff, value & 0xff),
    i16: (value) => bytes.push((value >> 8) & 0xff, value & 0xff),
    u32: (value) =>
      bytes.push(
        (value >>> 24) & 0xff,
        (value >>> 16) & 0xff,
        (value >>> 8) & 0xff,
        value & 0xff,
      ),
    i32: (value) => {
      const at = bytes.length;
      bytes.push(
        (value >>> 24) & 0xff,
        (value >>> 16) & 0xff,
        (value >>> 8) & 0xff,
        value & 0xff,
      );
      return at;
    },
    ascii: (text) => {
      for (const character of text) bytes.push(character.charCodeAt(0));
    },
    raw: (list) => {
      for (const value of list) bytes.push(value);
    },
    at: (index, value) => {
      bytes[index] = (value >>> 24) & 0xff;
      bytes[index + 1] = (value >>> 16) & 0xff;
      bytes[index + 2] = (value >>> 8) & 0xff;
      bytes[index + 3] = value & 0xff;
    },
    patch: (index, list) => {
      list.forEach((value, offset) => (bytes[index + offset] = value));
    },
  };
}

/** PackBits a scanline as literal runs; valid but never compressed. */
export function packBits(row) {
  const out = [];
  for (let at = 0; at < row.length; at += 128) {
    const run = row.slice(at, at + 128);
    out.push(run.length - 1, ...run);
  }
  return out;
}

function channel(plane, width, height, rle) {
  if (!rle) return { compression: 0, data: plane };
  const rows = [];
  let total = 0;
  for (let row = 0; row < height; row++) {
    const compressed = packBits(plane.slice(row * width, (row + 1) * width));
    rows.push(compressed);
    total += compressed.length;
  }
  if (total > 0xffff * height) throw Error("RLE channel too large for this fixture");
  return { compression: 1, rows, height, width };
}

function planes(layer) {
  const { width, height, rgba } = layer;
  const split = { 0: [], 1: [], 2: [], [-1]: [] };
  for (let at = 0; at < width * height; at++) {
    split[0].push(rgba[at * 4]);
    split[1].push(rgba[at * 4 + 1]);
    split[2].push(rgba[at * 4 + 2]);
    split[-1].push(rgba[at * 4 + 3]);
  }
  return split;
}

/**
 * Build one PSD from `layers` given bottom-most first, the order the reader
 * returns. Each layer supplies `{ name, left, top, width, height, rgba,
 * opacity, blendKey, hidden, rle, section, unicode }`.
 */
export function buildPsd({ width, height, layers }) {
  const w = writer();
  const l = writer();
  const records = [];
  // Layer records are stored top-most first.
  const ordered = [...layers].reverse();
  let channelsLength = 0;
  for (const layer of ordered) {
    layer.channels = Object.entries(planes(layer)).map(([id, plane]) => ({
      id: Number(id),
      ...channel(plane, layer.width, layer.height, layer.rle),
    }));
    for (const entry of layer.channels)
      channelsLength +=
        2 +
        (entry.compression ? entry.height * 2 + entry.rows.reduce((n, r) => n + r.length, 0) : entry.data.length);

    const record = writer();
    record.i32(layer.top);
    record.i32(layer.left);
    record.i32(layer.top + layer.height);
    record.i32(layer.left + layer.width);
    record.u16(layer.channels.length);
    for (const entry of layer.channels) {
      record.i16(entry.id);
      record.u32(
        2 +
          (entry.compression
            ? entry.height * 2 + entry.rows.reduce((n, r) => n + r.length, 0)
            : entry.data.length),
      );
    }
    record.ascii("8BIM");
    record.ascii(layer.blendKey ?? "norm");
    record.u8(layer.opacity ?? 255);
    record.u8(0);
    record.u8(layer.hidden ? 0x02 : 0);
    record.u8(0);

    const extra = writer();
    extra.u32(0);
    extra.u32(0);
    const name = layer.name.slice(0, 255);
    extra.u8(name.length);
    extra.ascii(name);
    const pad = (4 - ((1 + name.length) % 4)) % 4;
    for (let at = 0; at < pad; at++) extra.u8(0);
    if (layer.section !== undefined) {
      extra.ascii("8BIM");
      extra.ascii("lsct");
      extra.u32(4);
      extra.u32(layer.section);
    }
    if (layer.unicode) {
      const text = layer.unicode;
      extra.ascii("8BIM");
      extra.ascii("luni");
      extra.u32(4 + text.length * 2);
      extra.u32(text.length);
      for (const character of text) extra.u16(character.charCodeAt(0));
      if ((4 + text.length * 2) % 2) extra.u8(0);
    }
    record.u32(extra.bytes.length);
    record.raw(extra.bytes);
    records.push(record);
  }

  w.ascii("8BPS");
  w.u16(1);
  for (let at = 0; at < 6; at++) w.u8(0);
  w.u16(4);
  w.u32(height);
  w.u32(width);
  w.u16(8);
  w.u16(3);
  w.u32(0);
  w.u32(0);

  const infoLength =
    2 + records.reduce((n, record) => n + record.bytes.length, 0) + channelsLength;
  w.u32(4 + infoLength + 4);
  w.u32(infoLength);
  w.i16(ordered.length);
  for (const record of records) w.raw(record.bytes);
  for (const layer of ordered) {
    for (const entry of layer.channels) {
      w.u16(entry.compression);
      if (entry.compression) {
        for (const row of entry.rows) w.u16(row.length);
        for (const row of entry.rows) w.raw(row);
      } else w.raw(entry.data);
    }
  }
  w.u32(0);
  return Uint8Array.from(w.bytes);
}

/** Solid RGBA pixels with the given opacity left in the alpha channel. */
export function solid(width, height, [r, g, b]) {
  const rgba = new Uint8Array(width * height * 4);
  for (let at = 0; at < width * height; at++)
    rgba.set([r, g, b, 255], at * 4);
  return rgba;
}
