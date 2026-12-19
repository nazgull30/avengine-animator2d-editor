// A real, self-contained layered PSD fixture: writer and independent decoder.
//
// This module is deliberately separate from `psd-fixture.mjs`, `src/psd/read.ts`
// and `src/psd/project.ts`. It writes the file from the published Photoshop file
// format layout (header, colour mode data, image resources, layer and mask
// information, PackBits channel data) instead of the smallest dialect the reader
// happens to accept, and it decodes the resulting bytes again with its own
// parsing code. Nothing here imports the importer under test, so the acceptance
// check in `psd-layered-import.mjs` compares two implementations rather than one
// against itself.

/** Little endian-free byte sink: big-endian, like the PSD format itself. */
function sink() {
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
    ascii: (text) => {
      for (const character of text) bytes.push(character.charCodeAt(0));
    },
    raw: (list) => {
      for (const value of list) bytes.push(value & 0xff);
    },
    /** Patch a big-endian u32 after the fact, for length back-filling. */
    patch: (index, value) => {
      bytes[index] = (value >>> 24) & 0xff;
      bytes[index + 1] = (value >>> 16) & 0xff;
      bytes[index + 2] = (value >>> 8) & 0xff;
      bytes[index + 3] = value & 0xff;
    },
  };
}

/**
 * PackBits with real compression: three or more identical bytes become one
 * repeat run, everything else a literal run of at most 128 bytes. The reader
 * under test expands both kinds, so a fixture that only ever wrote literals
 * would leave half of the decoder unexercised.
 */
export function packBitsEncode(row) {
  const out = [];
  let at = 0;
  while (at < row.length) {
    let repeat = 1;
    while (at + repeat < row.length && row[at + repeat] === row[at] && repeat < 128)
      repeat++;
    if (repeat >= 3) {
      out.push(257 - repeat, row[at]);
      at += repeat;
      continue;
    }
    const start = at;
    let end = at;
    while (end < row.length && end - start < 128) {
      let look = 1;
      while (end + look < row.length && row[end + look] === row[end] && look < 3) look++;
      if (look >= 3) break;
      end++;
    }
    if (end === start) end = start + 1;
    out.push(end - start - 1, ...row.slice(start, end));
    at = end;
  }
  return out;
}

/** PackBits owned by the decoder, so it can never share the encoder's bugs. */
function packBitsDecode(source, width) {
  const out = new Uint8Array(width);
  let read = 0;
  let write = 0;
  while (write < width) {
    if (read >= source.length) throw Error("truncated PackBits data");
    const control = (source[read++] << 24) >> 24;
    if (control >= 0) {
      const count = control + 1;
      for (let at = 0; at < count && write < width; at++)
        out[write++] = source[read + at];
      read += count;
    } else if (control !== -128) {
      const count = 1 - control;
      const value = source[read++];
      for (let at = 0; at < count && write < width; at++) out[write++] = value;
    }
  }
  return out;
}

/** One layer's four channel planes, straight (non-premultiplied) RGBA order. */
function planesOf(layer) {
  const { width, height, rgba } = layer;
  const planes = { r: new Uint8Array(width * height), g: new Uint8Array(width * height), b: new Uint8Array(width * height), a: new Uint8Array(width * height) };
  for (let at = 0; at < width * height; at++) {
    planes.r[at] = rgba[at * 4];
    planes.g[at] = rgba[at * 4 + 1];
    planes.b[at] = rgba[at * 4 + 2];
    planes.a[at] = rgba[at * 4 + 3];
  }
  return planes;
}

function encodeChannel(plane, width, height, compressed) {
  if (!compressed) return { compression: 0, data: plane, rows: null };
  const rows = [];
  for (let row = 0; row < height; row++)
    rows.push(packBitsEncode(plane.slice(row * width, (row + 1) * width)));
  return { compression: 1, data: null, rows };
}

function channelBodyLength(entry) {
  if (entry.compression === 0) return 2 + entry.data.length;
  return 2 + entry.rows.length * 2 + entry.rows.reduce((n, row) => n + row.length, 0);
}

/** The reference resolution block every real Photoshop file carries. */
function resolutionResource() {
  const r = sink();
  r.ascii("8BIM");
  r.u16(0x03ed);
  r.u8(0);
  r.u8(0);
  r.u32(16);
  r.u32(720000);
  r.u16(1);
  r.u16(1);
  r.u32(720000);
  r.u16(1);
  r.u16(1);
  return r.bytes;
}

/** A version-info block written the way the format defines it: one Unicode
 * writer name, one Unicode reader name and the file version. Its payload is not
 * a multiple of four bytes, so the reader also has to honour the padding. */
function versionResource() {
  const body = sink();
  body.u32(1);
  body.u8(1);
  const writer = "avengine layered PSD fixture";
  body.u32(writer.length);
  for (const character of writer) body.u16(character.charCodeAt(0));
  body.u32(writer.length);
  for (const character of writer) body.u16(character.charCodeAt(0));
  body.u32(1);
  const r = sink();
  r.ascii("8BIM");
  r.u16(0x0421);
  r.u8(0);
  r.u8(0);
  r.u32(body.bytes.length);
  r.raw(body.bytes);
  return r.bytes;
}

/**
 * Write one PSD. `layers` is declared bottom-most first, the order the importer
 * reports; the file stores them top-most first.
 *
 * Each layer supplies `{ name, left, top, width, height, rgba, opacity, blend,
 * hidden, compressed, unicode }`. `resources` writes a real, non-empty image
 * resources section; `imageData` writes the merged composite plane the format
 * requires after the layer section.
 */
export function buildLayeredPsd({
  width,
  height,
  layers,
  resources = true,
  imageData = true,
}) {
  const out = sink();
  const ordered = [...layers].reverse();
  let channelBytes = 0;
  const prepared = ordered.map((layer) => {
    const planes = planesOf(layer);
    const channels = [
      { id: 0, ...encodeChannel(planes.r, layer.width, layer.height, layer.compressed) },
      { id: 1, ...encodeChannel(planes.g, layer.width, layer.height, layer.compressed) },
      { id: 2, ...encodeChannel(planes.b, layer.width, layer.height, layer.compressed) },
      { id: -1, ...encodeChannel(planes.a, layer.width, layer.height, layer.compressed) },
    ];
    for (const entry of channels) channelBytes += channelBodyLength(entry);
    return { layer, channels };
  });

  const records = prepared.map(({ layer, channels }) => {
    const record = sink();
    record.u32(layer.top);
    record.u32(layer.left);
    record.u32(layer.top + layer.height);
    record.u32(layer.left + layer.width);
    record.u16(channels.length);
    for (const entry of channels) {
      record.i16(entry.id);
      record.u32(channelBodyLength(entry));
    }
    record.ascii("8BIM");
    record.ascii(layer.blend);
    record.u8(layer.opacity ?? 255);
    record.u8(0);
    record.u8(layer.hidden ? 0x02 : 0);
    record.u8(0);

    const extra = sink();
    extra.u32(0); // no layer mask
    extra.u32(0); // no blending ranges
    const name = layer.name.slice(0, 255);
    extra.u8(name.length);
    extra.ascii(name);
    const pad = (4 - ((1 + name.length) % 4)) % 4;
    for (let at = 0; at < pad; at++) extra.u8(0);
    if (layer.unicode) {
      extra.ascii("8BIM");
      extra.ascii("luni");
      const text = layer.unicode;
      extra.u32(4 + text.length * 2);
      extra.u32(text.length);
      for (const character of text) extra.u16(character.charCodeAt(0));
      if ((4 + text.length * 2) % 2) extra.u8(0);
    }
    record.u32(extra.bytes.length);
    record.raw(extra.bytes);
    return record.bytes;
  });

  // Header.
  out.ascii("8BPS");
  out.u16(1);
  for (let at = 0; at < 6; at++) out.u8(0);
  out.u16(4);
  out.u32(height);
  out.u32(width);
  out.u16(8);
  out.u16(3);

  // Colour mode data (empty for RGB) and the image resources section.
  out.u32(0);
  const resourceBytes = resources
    ? [resolutionResource(), versionResource()].flatMap((block) =>
        block.length % 2 ? [...block, 0] : block,
      )
    : [];
  out.u32(resourceBytes.length);
  out.raw(resourceBytes);

  // Layer and mask information.
  const layerInfo = sink();
  layerInfo.i16(prepared.length);
  for (const record of records) layerInfo.raw(record);
  for (const { channels } of prepared) {
    for (const entry of channels) {
      layerInfo.u16(entry.compression);
      if (entry.compression === 0) layerInfo.raw(entry.data);
      else {
        for (const row of entry.rows) layerInfo.u16(row.length);
        for (const row of entry.rows) layerInfo.raw(row);
      }
    }
  }
  const layerInfoBytes = layerInfo.bytes;
  out.u32(layerInfoBytes.length + 4 + 4);
  out.u32(layerInfoBytes.length);
  out.raw(layerInfoBytes);
  out.u32(0); // global layer mask

  // Merged image data, one plane per stored channel, uncompressed.
  if (imageData) {
    out.u16(0);
    const opaque = new Uint8Array(width * height);
    for (let at = 0; at < opaque.length; at++) opaque[at] = 128;
    for (let channel = 0; channel < 4; channel++) out.raw(opaque);
  }
  return Uint8Array.from(out.bytes);
}

/**
 * Decode a PSD back from its bytes with parsing code independent of the editor.
 *
 * It follows the format's section lengths instead of assuming empty resource
 * sections, so it reads files that a reader assuming an empty resources block
 * would misplace. It returns the same shape the importer documents: visible
 * raster layers bottom-most first, straight RGBA pixels with the layer opacity
 * folded into alpha, and the named gaps.
 */
export function decodeLayeredPsd(data) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let at = 0;
  const u8 = () => view.getUint8(at++);
  const u16 = () => {
    const value = view.getUint16(at);
    at += 2;
    return value;
  };
  const i16 = () => {
    const value = view.getInt16(at);
    at += 2;
    return value;
  };
  const u32 = () => {
    const value = view.getUint32(at);
    at += 4;
    return value;
  };
  const ascii = (length) => {
    let text = "";
    for (let index = 0; index < length; index++) text += String.fromCharCode(view.getUint8(at + index));
    at += length;
    return text;
  };
  const skip = (length) => {
    at += length;
  };
  const take = (length) => data.subarray(at, (at += length));

  const signature = ascii(4);
  if (signature !== "8BPS") throw Error("not a PSD");
  const version = u16();
  skip(6);
  const channelCount = u16();
  const height = u32();
  const width = u32();
  const depth = u16();
  const colourMode = u16();
  const colourModeLength = u32();
  skip(colourModeLength);
  const resourceLength = u32();
  const resourceEnd = at + resourceLength;
  const resourceIds = [];
  while (at < resourceEnd) {
    if (ascii(4) !== "8BIM") throw Error("bad resource signature");
    resourceIds.push(`0x${u16().toString(16).padStart(4, "0")}`);
    skip(2); // empty Pascal name
    const length = u32();
    skip(length + (length % 2));
  }
  if (at !== resourceEnd) throw Error("image resources end early");
  const sectionLength = u32();
  const sectionEnd = at + sectionLength;
  const layerInfoLength = u32();
  const layerInfoEnd = at + layerInfoLength;
  const layerCount = i16();
  const records = [];
  for (let index = 0; index < Math.abs(layerCount); index++) {
    const top = u32();
    const left = u32();
    const bottom = u32();
    const right = u32();
    const channels = [];
    for (let channel = 0, count = u16(); channel < count; channel++)
      channels.push({ id: i16(), length: u32() });
    if (ascii(4) !== "8BIM") throw Error("bad layer signature");
    const blendKey = ascii(4);
    const opacity = u8();
    const clipping = u8();
    const flags = u8();
    u8();
    const extraEnd = at + 4 + u32();
    const maskLength = u32();
    skip(maskLength);
    const rangeLength = u32();
    skip(rangeLength);
    let name = "";
    for (let index = 0, length = u8(); index < length; index++) name += ascii(1);
    skip((4 - ((1 + name.length) % 4)) % 4);
    let unicode;
    while (at + 12 <= extraEnd) {
      const blockSignature = ascii(4);
      if (blockSignature !== "8BIM" && blockSignature !== "8B64") break;
      const key = ascii(4);
      const length = u32();
      if (at + length > extraEnd) break;
      if (key === "luni") {
        const count = u32();
        unicode = "";
        for (let index = 0; index < count; index++) unicode += String.fromCharCode(u16());
        at += length - 4 - count * 2;
      }
      at += length;
      if (length % 2 && at < extraEnd) at += 1;
    }
    at = extraEnd;
    records.push({ name, unicode, left, top, right, bottom, blendKey, opacity, hidden: (flags & 0x02) !== 0, clipping: clipping & 0x01, mask: maskLength > 0, channels });
  }

  const layers = [];
  for (const record of records) {
    const layerWidth = record.right - record.left;
    const layerHeight = record.bottom - record.top;
    const planes = new Map();
    let layerCompression;
    for (const channel of record.channels) {
      const start = at;
      const compression = u16();
      layerCompression = compression;
      if (layerWidth > 0 && layerHeight > 0) {
        if (compression === 0) planes.set(channel.id, take(layerWidth * layerHeight).slice());
        else if (compression === 1) {
          const lengths = [];
          for (let row = 0; row < layerHeight; row++) lengths.push(u16());
          const plane = new Uint8Array(layerWidth * layerHeight);
          for (let row = 0; row < layerHeight; row++) {
            const rowBytes = take(lengths[row]);
            plane.set(packBitsDecode(rowBytes, layerWidth), row * layerWidth);
          }
          planes.set(channel.id, plane);
        }
      }
      at = start + channel.length;
    }
    const visible = !record.hidden;
    const rgba = new Uint8Array(layerWidth * layerHeight * 4);
    const red = planes.get(0);
    const green = planes.get(1);
    const blue = planes.get(2);
    const alpha = planes.get(-1);
    for (let index = 0; index < layerWidth * layerHeight; index++) {
      rgba[index * 4] = red ? red[index] : 0;
      rgba[index * 4 + 1] = green ? green[index] : 0;
      rgba[index * 4 + 2] = blue ? blue[index] : 0;
      const source = alpha ? alpha[index] : 255;
      rgba[index * 4 + 3] = Math.round((source * record.opacity) / 255);
    }
    layers.push({
      name: record.unicode ?? record.name,
      left: record.left,
      top: record.top,
      width: layerWidth,
      height: layerHeight,
      rgba,
      blendKey: record.blendKey,
      opacity: record.opacity,
      hidden: record.hidden,
      mask: record.mask,
      clipping: record.clipping,
      visible,
      compressed: layerCompression === 1,
    });
  }
  at = sectionEnd;
  return {
    width,
    height,
    depth,
    colourMode,
    channelCount,
    resourceIds,
    layerCount: Math.abs(layerCount),
    layers: layers.reverse(),
  };
}

/** Composite the visible layers over a transparent stage, source-over. */
export function compositeAt(layers, canvas, x, y) {
  let out = [0, 0, 0, 0];
  for (const layer of layers) {
    if (!layer.visible) continue;
    const localX = x - layer.left;
    const localY = y - layer.top;
    if (localX < 0 || localY < 0 || localX >= layer.width || localY >= layer.height) continue;
    const index = (localY * layer.width + localX) * 4;
    const alpha = layer.rgba[index + 3] / 255;
    const keep = out[3] / 255;
    const weight = alpha + keep * (1 - alpha);
    for (let channel = 0; channel < 3; channel++) {
      const under = out[channel] / 255;
      out[channel] = Math.round(
        weight > 0
          ? ((layer.rgba[index + channel] / 255) * alpha + under * keep * (1 - alpha)) / weight * 255
          : 0,
      );
    }
    out[3] = Math.round(weight * 255);
  }
  return out;
}
