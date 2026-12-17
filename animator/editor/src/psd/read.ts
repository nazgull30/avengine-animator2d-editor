// Photoshop document reader for raster layer import.
//
// Only the subset the editor can represent is decoded: one 8-bit RGB(A) raster
// per layer plus its bounds, opacity, blend key, visibility and stacking order.
// Everything else in the file (groups, masks, clipping, effects, adjustment and
// text layers, 16/32-bit depth, CMYK, PSB) is reported back through `gaps`
// instead of being silently flattened away.

/** Reported PSD features this reader does not carry into the editor. */
export type PsdGapCode =
  | "hidden"
  | "group"
  | "clipping"
  | "mask"
  | "adjustment"
  | "effects"
  | "blend"
  | "compression"
  | "empty";

export type PsdGap = {
  code: PsdGapCode;
  count: number;
  /** Feature names, blend keys or layer names; kept short and sorted. */
  detail?: string[];
};

export type PsdBlend = "normal" | "multiply" | "screen" | "additive";

export type PsdLayer = {
  name: string;
  /** Bounds inside the canvas, top-left origin. */
  left: number;
  top: number;
  width: number;
  height: number;
  /** Straight (non-premultiplied) RGBA pixels, `width * height * 4` bytes. */
  rgba: Uint8Array;
  blend: PsdBlend;
  /** 0..255, already folded into `rgba` alpha. */
  opacity: number;
};

export type PsdImage = {
  width: number;
  height: number;
  /** Visible raster layers, bottom-most first. */
  layers: PsdLayer[];
  gaps: PsdGap[];
};

/** One image can never exceed the editor's decoder limits. */
const MAX_SIDE = 8192;
const MAX_PIXELS = 16777216;
const MAX_LAYERS = 512;

const BLENDS: Record<string, PsdBlend> = {
  norm: "normal",
  mul_: "multiply",
  scrn: "screen",
  add: "additive",
  lddg: "additive",
};

const ADJUSTMENT_KEYS = new Set([
  "SoCo", "GdFl", "PtFl", "brit", "levl", "curv", "expA", "vibA", "hue ",
  "hue2", "blnc", "blwh", "phfl", "mixr", "clrL", "nvrt", "post", "CgEd",
]);

const EFFECT_KEYS = new Set(["lmfx", "lmgi", "vmsk", "vsms", "vstk", "vscg", "vst2"]);

class Bytes {
  private view: DataView;
  offset = 0;
  constructor(private data: Uint8Array) {
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  }
  get end() {
    return this.data.byteLength;
  }
  private need(count: number) {
    if (count < 0 || this.offset + count > this.end)
      throw Error("This PSD is truncated or malformed.");
  }
  u8() {
    this.need(1);
    return this.view.getUint8(this.offset++);
  }
  u16() {
    this.need(2);
    const value = this.view.getUint16(this.offset);
    this.offset += 2;
    return value;
  }
  i16() {
    this.need(2);
    const value = this.view.getInt16(this.offset);
    this.offset += 2;
    return value;
  }
  u32() {
    this.need(4);
    const value = this.view.getUint32(this.offset);
    this.offset += 4;
    return value;
  }
  i32() {
    this.need(4);
    const value = this.view.getInt32(this.offset);
    this.offset += 4;
    return value;
  }
  ascii(length: number) {
    this.need(length);
    let text = "";
    for (let at = 0; at < length; at++)
      text += String.fromCharCode(this.data[this.offset + at]);
    this.offset += length;
    return text;
  }
  bytes(length: number) {
    this.need(length);
    const slice = this.data.subarray(this.offset, this.offset + length);
    this.offset += length;
    return slice;
  }
  skip(length: number) {
    this.need(length);
    this.offset += length;
  }
}

type LayerRecord = {
  name: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
  opacity: number;
  blendKey: string;
  hidden: boolean;
  clipping: boolean;
  mask: boolean;
  adjustment: boolean;
  effects: boolean;
  group: boolean;
  channels: { id: number; length: number }[];
};

function pascalName(r: Bytes) {
  const length = r.u8();
  const name = r.ascii(length);
  // The Pascal string occupies a multiple of four bytes including its length.
  const total = 1 + length;
  r.skip((4 - (total % 4)) % 4);
  return name;
}

function unicodeName(r: Bytes, length: number) {
  const start = r.offset;
  const units = r.u32();
  let name = "";
  for (let at = 0; at < units && r.offset + 2 <= start + length; at++)
    name += String.fromCharCode(r.u16());
  return name;
}

function records(r: Bytes, infoEnd: number) {
  const raw = r.i16();
  const count = Math.abs(raw);
  if (count > MAX_LAYERS)
    throw Error(`This PSD has more than ${MAX_LAYERS} layers.`);
  const list: LayerRecord[] = [];
  let depth = 0;
  for (let index = 0; index < count; index++) {
    const top = r.i32();
    const left = r.i32();
    const bottom = r.i32();
    const right = r.i32();
    const channelCount = r.u16();
    if (channelCount > 64) throw Error("This PSD has an invalid layer record.");
    const channels: { id: number; length: number }[] = [];
    for (let at = 0; at < channelCount; at++)
      channels.push({ id: r.i16(), length: r.u32() });
    if (r.ascii(4) !== "8BIM") throw Error("This PSD has an invalid layer record.");
    const blendKey = r.ascii(4);
    const opacity = r.u8();
    const clipping = r.u8();
    const flags = r.u8();
    r.u8();
    const extraEnd = r.offset + 4 + r.u32();
    const maskLength = r.u32();
    r.skip(maskLength);
    const rangeLength = r.u32();
    r.skip(rangeLength);
    let name = pascalName(r);
    let unicode: string | undefined;
    let section: number | undefined;
    let adjustment = false;
    let effects = false;
    while (r.offset + 12 <= extraEnd) {
      const signature = r.ascii(4);
      if (signature !== "8BIM" && signature !== "8B64") break;
      const key = r.ascii(4);
      const length = r.u32();
      const start = r.offset;
      if (start + length > extraEnd) break;
      if (key === "luni") unicode = unicodeName(r, length);
      else if (key === "lsct" || key === "lsdk") section = r.u32();
      else if (ADJUSTMENT_KEYS.has(key)) adjustment = true;
      else if (EFFECT_KEYS.has(key)) effects = true;
      r.offset = start + length;
      if (length % 2 && r.offset < extraEnd) r.offset += 1;
    }
    r.offset = extraEnd;
    if (section === 1 || section === 2) depth++;
    else if (section === 3) depth = Math.max(0, depth - 1);
    if (unicode) name = unicode;
    list.push({
      name: name.trim() || `Layer ${index + 1}`,
      left, top, right, bottom, opacity,
      blendKey,
      hidden: (flags & 0x02) !== 0,
      clipping: (clipping & 0x01) !== 0,
      mask: maskLength > 0,
      adjustment,
      effects,
      // Section dividers are the folder markers themselves, not artwork.
      group: depth > 0 && section === undefined,
      channels,
    });
    if (r.offset > infoEnd) break;
  }
  return list;
}

function rowLengths(r: Bytes, rows: number) {
  const lengths: number[] = [];
  for (let row = 0; row < rows; row++) lengths.push(r.u16());
  return lengths;
}

/** PackBits per-scanline expansion; throws on a malformed run. */
function unpackRow(source: Uint8Array, out: Uint8Array, outOffset: number, width: number) {
  let read = 0;
  let write = 0;
  while (write < width) {
    if (read >= source.length) throw Error("This PSD has truncated channel data.");
    const control = (source[read++] << 24) >> 24;
    if (control >= 0) {
      const count = control + 1;
      if (read + count > source.length) throw Error("This PSD has truncated channel data.");
      for (let at = 0; at < count && write < width; at++)
        out[outOffset + write++] = source[read + at];
      read += count;
    } else if (control !== -128) {
      if (read >= source.length) throw Error("This PSD has truncated channel data.");
      const value = source[read++];
      const count = 1 - control;
      for (let at = 0; at < count && write < width; at++)
        out[outOffset + write++] = value;
    }
  }
}

function gaps(list: PsdGap[]) {
  return list.filter((gap) => gap.count > 0);
}

/** Decode layer metadata and raster pixels from one PSD file. */
export function readPsd(data: Uint8Array): PsdImage {
  const r = new Bytes(data);
  const signature = r.ascii(4);
  if (signature === "8BPS" && data[4] === 0 && data[5] === 2)
    throw Error("Photoshop large document (PSB) files are not supported.");
  if (signature !== "8BPS") throw Error("Choose a Photoshop (PSD) file.");
  if (r.u16() !== 1) throw Error("This PSD uses an unsupported version.");
  r.skip(6);
  const channels = r.u16();
  const height = r.u32();
  const width = r.u32();
  const depth = r.u16();
  const mode = r.u16();
  if (depth !== 8) throw Error(`Only 8-bit PSD files are supported (depth ${depth}).`);
  if (mode !== 3) throw Error("Only RGB PSD files are supported.");
  if (channels < 1 || channels > 56) throw Error("This PSD has an invalid channel count.");
  if (!width || !height || width > MAX_SIDE || height > MAX_SIDE || width * height > MAX_PIXELS)
    throw Error(`PSD canvas ${width}x${height} is outside the supported range.`);
  r.skip(r.u32());
  r.skip(r.u32());
  const sectionLength = r.u32();
  const sectionEnd = Math.min(r.end, r.offset + sectionLength);
  const infoLength = r.u32();
  if (!infoLength) throw Error("This PSD has no layer records to import.");
  const found = records(r, Math.min(sectionEnd, r.offset + infoLength));

  const totals = new Map<PsdGapCode, PsdGap>();
  const gap = (code: PsdGapCode, detail?: string) => {
    const entry = totals.get(code) ?? { code, count: 0, detail: [] };
    entry.count++;
    if (detail && !entry.detail?.includes(detail)) entry.detail?.push(detail);
    totals.set(code, entry);
  };

  const layers: PsdLayer[] = [];
  let pixels = 0;
  for (const record of found) {
    const layerWidth = record.right - record.left;
    const layerHeight = record.bottom - record.top;
    const planes = new Map<number, Uint8Array>();
    let compression: number | undefined;
    for (const channel of record.channels) {
      const start = r.offset;
      const length = channel.length;
      compression = r.u16();
      if (layerWidth > 0 && layerHeight > 0 && length > 2) {
        if (compression === 0) {
          planes.set(channel.id, r.bytes(layerWidth * layerHeight));
        } else if (compression === 1) {
          const lengths = rowLengths(r, layerHeight);
          const plane = new Uint8Array(layerWidth * layerHeight);
          for (let row = 0; row < layerHeight; row++) {
            const rowBytes = r.bytes(lengths[row]);
            unpackRow(rowBytes, plane, row * layerWidth, layerWidth);
          }
          planes.set(channel.id, plane);
        }
      }
      r.offset = start + length;
      if (r.offset > sectionEnd) throw Error("This PSD has truncated layer data.");
    }
    if (record.adjustment) { gap("adjustment", record.name); continue; }
    if (record.effects) gap("effects", record.name);
    if (record.hidden) { gap("hidden", record.name); continue; }
    if (record.mask) gap("mask", record.name);
    if (record.clipping) gap("clipping", record.name);
    if (record.group) gap("group", record.name);
    if (layerWidth <= 0 || layerHeight <= 0) { gap("empty", record.name); continue; }
    if (compression !== undefined && compression !== 0 && compression !== 1) {
      gap("compression", record.name);
      continue;
    }
    if (pixels + layerWidth * layerHeight > MAX_PIXELS) {
      throw Error("Imported layers exceed the supported pixel count.");
    }
    pixels += layerWidth * layerHeight;
    const blend = BLENDS[record.blendKey];
    if (!blend) gap("blend", record.blendKey.trim());
    const red = planes.get(0);
    const green = planes.get(1);
    const blue = planes.get(2);
    if (!red || !green || !blue) { gap("empty", record.name); continue; }
    const alpha = planes.get(-1);
    const rgba = new Uint8Array(layerWidth * layerHeight * 4);
    for (let at = 0, out = 0; at < layerWidth * layerHeight; at++, out += 4) {
      rgba[out] = red[at];
      rgba[out + 1] = green[at];
      rgba[out + 2] = blue[at];
      // A slot has no opacity of its own, so the layer opacity is folded into
      // the pixels; an absent alpha channel means an opaque layer.
      const source = alpha ? alpha[at] : 255;
      rgba[out + 3] = Math.round((source * record.opacity) / 255);
    }
    layers.push({
      name: record.name,
      left: record.left,
      top: record.top,
      width: layerWidth,
      height: layerHeight,
      rgba,
      blend: blend ?? "normal",
      opacity: record.opacity,
    });
  }
  if (!layers.length) throw Error("This PSD has no visible raster layers to import.");
  // PSD layer records are stored top-most first; the editor draws ascending
  // `draw_order`, so the parsed order is inverted on the way out.
  layers.reverse();
  return { width, height, layers, gaps: gaps([...totals.values()]) };
}
