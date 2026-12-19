// Standalone PSD layer import over an opt-in filesystem project.
//
// The connected editor reads a picked Photoshop file in the browser and lives
// in `animator/editor/src/psd/`. The standalone stdio server has no browser and
// no DOM canvas, so this module carries the same reading and the same document
// shape as Node code: one bounded 8-bit RGB(A) raster per layer plus its bounds,
// opacity, blend key, visibility and stacking order, and a schema v2 document of
// one slot and one image attachment per visible layer. Everything the document
// cannot express is reported through `gaps`, exactly as the editor's summary
// does, so a partial import is never silent.
//
// The decoder is a bounded port of `animator/editor/src/psd/read.ts`, and
// `psdDocument` is a port of `psdDocument` in
// `animator/editor/src/psd/project.ts`. The port is only in the reading: layer
// PNGs are encoded with the shared `encodePng` from `image-labels.mjs`, which
// writes the straight alpha the decoder produced, and every path and byte write
// goes through the shared project guards in `project.mjs`.
//
// Operations:
//
// - `preview` decodes one project PSD and reports the canvas, every importable
//   layer, the texture each layer would become, the document that `apply` would
//   commit and the gaps. It writes nothing and never changes the revision.
// - `apply` writes the layer PNGs atomically and then commits the document as
//   exactly one `animator_apply` `replace_document` at the caller's
//   `base_revision`, so one undo restores the previous document. The revision
//   check is the document store's own. A project document that already carries
//   authored content is only replaced when the caller also passes `replace:
//   true`; without that consent the call is refused before the PSD is decoded
//   or a byte is written. Preview states the replacement scope, the counts it
//   would discard and every texture file the apply would touch.
//   An existing texture file with different bytes, or one that a locked asset
//   declares, is refused before any byte is written; identical bytes are reused
//   instead of rewritten.
//
// Undo behaviour: `animator_undo` restores the document to the state before the
// import, but the layer PNGs already written stay on disk, because a document
// step never owns file bytes. A redo re-declares those same textures without
// rewriting them, and neither undo nor redo removes or changes a texture the
// previous document declared.
//
// Under strict scoped editing `apply` is refused with `unscoped_write` before
// the file or the store is touched, because a texture byte or a whole-document
// replacement cannot be proven to stay inside the authorized layer clip; a
// preview stays available because it only reads.

import { createHash, randomBytes } from "node:crypto";
import { open as openFile, readFile, rename, unlink } from "node:fs/promises";
import { basename, dirname, join, posix } from "node:path";

import { encodePng } from "./image-labels.mjs";
import {
  ProjectError,
  parseProjectPath,
  resolveProjectFile,
  resolveProjectTarget,
} from "./project.mjs";
import { scopedEditingFromEnv } from "./scope.mjs";

/** The tool this module implements; the connected editor keeps its own handler. */
export const PSD_TOOL_NAME = "animator_psd";

/** Operations the standalone server implements itself. */
export const PSD_OPERATIONS = Object.freeze(["preview", "apply"]);

/** Largest accepted PSD file. */
export const MAX_PSD_BYTES = 64 * 1024 * 1024;

/** One canvas can never exceed the editor's decoder limits. */
const MAX_SIDE = 8192;
const MAX_PIXELS = 16777216;
const MAX_LAYERS = 512;
/** An imported document is bounded the same way the editor bounds it. */
const MAX_NAME_CHARS = 128;

const BLENDS = {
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

const isPlainObject = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** One stable PSD failure with an MCP error code. */
export class PsdError extends Error {
  /**
   * @param {string} code Stable error code.
   * @param {string} message Human-readable explanation.
   * @param {object} [details] Extra fields merged into the error body.
   */
  constructor(code, message, details = {}) {
    super(message);
    this.name = "PsdError";
    this.code = code;
    this.details = details;
  }
}

/** One failure envelope, keeping the revision when it is known. */
function fail(revision, code, message, extra) {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify({
          ok: false,
          ...(Number.isSafeInteger(revision) ? { revision } : {}),
          error: { ...(isPlainObject(extra) ? extra : {}), code, message },
        }),
      },
    ],
    isError: true,
  };
}

/** One success envelope. */
function succeed(body) {
  return { content: [{ type: "text", text: JSON.stringify({ ok: true, ...body }) }], isError: false };
}

/** Parse the JSON text envelope one owner call returned, or `null`. */
function envelopeOf(result) {
  if (!isPlainObject(result) || !Array.isArray(result.content)) return null;
  const first = result.content[0];
  if (!isPlainObject(first) || typeof first.text !== "string") return null;
  try {
    const parsed = JSON.parse(first.text);
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** SHA-256 of one buffer, lowercase hex. */
function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

// --- PSD reading -------------------------------------------------------------

/** Big-endian cursor over one PSD byte range. */
class Bytes {
  /** @param {Uint8Array} data */
  constructor(data) {
    this.data = data;
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    this.offset = 0;
  }

  get end() {
    return this.data.byteLength;
  }

  need(count) {
    if (count < 0 || this.offset + count > this.end) {
      throw new PsdError("malformed_psd", "This PSD is truncated or malformed.");
    }
  }

  u8() {
    this.need(1);
    this.offset += 1;
    return this.view.getUint8(this.offset - 1);
  }

  u16() {
    this.need(2);
    this.offset += 2;
    return this.view.getUint16(this.offset - 2);
  }

  i16() {
    this.need(2);
    this.offset += 2;
    return this.view.getInt16(this.offset - 2);
  }

  u32() {
    this.need(4);
    this.offset += 4;
    return this.view.getUint32(this.offset - 4);
  }

  i32() {
    this.need(4);
    this.offset += 4;
    return this.view.getInt32(this.offset - 4);
  }

  ascii(length) {
    this.need(length);
    let text = "";
    for (let at = 0; at < length; at++) text += String.fromCharCode(this.data[this.offset + at]);
    this.offset += length;
    return text;
  }

  bytes(length) {
    this.need(length);
    const slice = this.data.subarray(this.offset, this.offset + length);
    this.offset += length;
    return slice;
  }

  skip(length) {
    this.need(length);
    this.offset += length;
  }
}

/** One Pascal layer name, padded to a multiple of four bytes. */
function pascalName(r) {
  const length = r.u8();
  const name = r.ascii(length);
  const total = 1 + length;
  r.skip((4 - (total % 4)) % 4);
  return name;
}

/** The `luni` UTF-16 layer name. */
function unicodeName(r, length) {
  const start = r.offset;
  const units = r.u32();
  let name = "";
  for (let at = 0; at < units && r.offset + 2 <= start + length; at++) {
    name += String.fromCharCode(r.u16());
  }
  return name;
}

/** Read every layer record in one layer-info section. */
function records(r, infoEnd) {
  const raw = r.i16();
  const count = Math.abs(raw);
  if (count > MAX_LAYERS) throw new PsdError("no_layers", `This PSD has more than ${MAX_LAYERS} layers.`);
  const list = [];
  let depth = 0;
  for (let index = 0; index < count; index++) {
    const top = r.i32();
    const left = r.i32();
    const bottom = r.i32();
    const right = r.i32();
    const channelCount = r.u16();
    if (channelCount > 64) throw new PsdError("malformed_psd", "This PSD has an invalid layer record.");
    const channels = [];
    for (let at = 0; at < channelCount; at++) channels.push({ id: r.i16(), length: r.u32() });
    if (r.ascii(4) !== "8BIM") throw new PsdError("malformed_psd", "This PSD has an invalid layer record.");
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
    let unicode;
    let section;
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
      left,
      top,
      right,
      bottom,
      opacity,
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

/** The PackBits scanline lengths that precede compressed channel data. */
function rowLengths(r, rows) {
  const lengths = [];
  for (let row = 0; row < rows; row++) lengths.push(r.u16());
  return lengths;
}

/** PackBits per-scanline expansion; throws on a malformed run. */
function unpackRow(source, out, outOffset, width) {
  let read = 0;
  let write = 0;
  while (write < width) {
    if (read >= source.length) throw new PsdError("malformed_psd", "This PSD has truncated channel data.");
    const control = (source[read++] << 24) >> 24;
    if (control >= 0) {
      const count = control + 1;
      if (read + count > source.length) {
        throw new PsdError("malformed_psd", "This PSD has truncated channel data.");
      }
      for (let at = 0; at < count && write < width; at++) out[outOffset + write++] = source[read + at];
      read += count;
    } else if (control !== -128) {
      if (read >= source.length) {
        throw new PsdError("malformed_psd", "This PSD has truncated channel data.");
      }
      const value = source[read++];
      const count = 1 - control;
      for (let at = 0; at < count && write < width; at++) out[outOffset + write++] = value;
    }
  }
}

/**
 * Decode layer metadata and raster pixels from one PSD file.
 *
 * Only 8-bit RGB PSD files are read; PSB, 16/32-bit and CMYK files are refused
 * with `unsupported_format`, and features the document cannot carry are
 * reported through `gaps` instead of being flattened away.
 *
 * @param {Uint8Array} data PSD bytes.
 * @returns {{width: number, height: number, layers: object[], gaps: object[]}}
 */
export function readPsdBytes(data) {
  if (!(data instanceof Uint8Array) || data.length < 26) {
    throw new PsdError("unsupported_format", "Choose a Photoshop (PSD) file.");
  }
  const r = new Bytes(data);
  const signature = r.ascii(4);
  if (signature === "8BPS" && data[4] === 0 && data[5] === 2) {
    throw new PsdError(
      "unsupported_format",
      "Photoshop large document (PSB) files are not supported.",
    );
  }
  if (signature !== "8BPS") throw new PsdError("unsupported_format", "Choose a Photoshop (PSD) file.");
  if (r.u16() !== 1) throw new PsdError("unsupported_format", "This PSD uses an unsupported version.");
  r.skip(6);
  const channels = r.u16();
  const height = r.u32();
  const width = r.u32();
  const depth = r.u16();
  const mode = r.u16();
  if (depth !== 8) {
    throw new PsdError("unsupported_format", `Only 8-bit PSD files are supported (depth ${depth}).`);
  }
  if (mode !== 3) throw new PsdError("unsupported_format", "Only RGB PSD files are supported.");
  if (channels < 1 || channels > 56) {
    throw new PsdError("malformed_psd", "This PSD has an invalid channel count.");
  }
  if (!width || !height || width > MAX_SIDE || height > MAX_SIDE || width * height > MAX_PIXELS) {
    throw new PsdError(
      "unsupported_format",
      `PSD canvas ${width}x${height} is outside the supported range.`,
    );
  }
  r.skip(r.u32());
  r.skip(r.u32());
  const sectionLength = r.u32();
  const sectionEnd = Math.min(r.end, r.offset + sectionLength);
  const infoLength = r.u32();
  if (!infoLength) throw new PsdError("no_layers", "This PSD has no layer records to import.");
  const found = records(r, Math.min(sectionEnd, r.offset + infoLength));

  const totals = new Map();
  const gap = (code, detail) => {
    const entry = totals.get(code) ?? { code, count: 0, detail: [] };
    entry.count++;
    if (detail && !entry.detail.includes(detail)) entry.detail.push(detail);
    totals.set(code, entry);
  };

  const layers = [];
  let pixels = 0;
  for (const record of found) {
    const layerWidth = record.right - record.left;
    const layerHeight = record.bottom - record.top;
    const planes = new Map();
    let compression;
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
      if (r.offset > sectionEnd) throw new PsdError("malformed_psd", "This PSD has truncated layer data.");
    }
    if (record.adjustment) {
      gap("adjustment", record.name);
      continue;
    }
    if (record.effects) gap("effects", record.name);
    if (record.hidden) {
      gap("hidden", record.name);
      continue;
    }
    if (record.mask) gap("mask", record.name);
    if (record.clipping) gap("clipping", record.name);
    if (record.group) gap("group", record.name);
    if (layerWidth <= 0 || layerHeight <= 0) {
      gap("empty", record.name);
      continue;
    }
    if (compression !== undefined && compression !== 0 && compression !== 1) {
      gap("compression", record.name);
      continue;
    }
    if (pixels + layerWidth * layerHeight > MAX_PIXELS) {
      throw new PsdError("unsupported_format", "Imported layers exceed the supported pixel count.");
    }
    pixels += layerWidth * layerHeight;
    const blend = BLENDS[record.blendKey];
    if (!blend) gap("blend", record.blendKey.trim());
    const red = planes.get(0);
    const green = planes.get(1);
    const blue = planes.get(2);
    if (!red || !green || !blue) {
      gap("empty", record.name);
      continue;
    }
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
  if (!layers.length) {
    throw new PsdError("no_layers", "This PSD has no visible raster layers to import.");
  }
  // PSD layer records are stored top-most first; the editor draws ascending
  // `draw_order`, so the parsed order is inverted on the way out.
  layers.reverse();
  return { width, height, layers, gaps: [...totals.values()].filter((entry) => entry.count > 0) };
}

// --- document ----------------------------------------------------------------

/** Texture path of one imported layer, relative to the document file. */
function texturePath(index) {
  return `textures/psd-layer-${index}.png`;
}

/** Asset id of one imported layer. */
function assetId(index) {
  return `psd.layer.${index}`;
}

function identity() {
  return {
    translation: { x: 0, y: 0 },
    rotation_rad: 0,
    scale: { x: 1, y: 1 },
  };
}

const GAP_LABELS = {
  hidden: ["hidden layer", "hidden layers"],
  group: ["grouped layer", "grouped layers"],
  clipping: ["clipping layer", "clipping layers"],
  mask: ["layer mask", "layer masks"],
  adjustment: ["adjustment layer", "adjustment layers"],
  effects: ["layer effect", "layer effects"],
  blend: ["unsupported blend mode", "unsupported blend modes"],
  compression: ["unsupported compression", "unsupported compression"],
  empty: ["empty layer", "empty layers"],
};

/** One readable sentence for the PSD features the document cannot carry. */
export function gapSummary(gaps) {
  if (!gaps.length) return "";
  const parts = gaps.map((entry) => {
    const [one, many] = GAP_LABELS[entry.code] ?? [entry.code, entry.code];
    const detail = entry.detail?.length ? ` (${entry.detail.join(", ")})` : "";
    return `${entry.count} ${entry.count === 1 ? one : many}${detail}`;
  });
  return ` Not carried over: ${parts.join("; ")}.`;
}

/**
 * Document JSON for the imported layers, canvas-centered like the PSD.
 *
 * This mirrors the editor's `psdDocument` so a PSD imports to the same document
 * through either reading: one slot per visible layer with ascending
 * `draw_order`, one image attachment whose pivot offset is the layer centre in
 * canvas coordinates (Y up), and one texture per layer.
 */
export function psdDocument(image, name) {
  const textures = {};
  const entries = image.layers.map((layer, index) => {
    const asset = assetId(index);
    textures[asset] = texturePath(index);
    return {
      slot: `slot.${index}`,
      attachment: `psd.${index}`,
      asset,
      name: layer.name,
      blend: layer.blend,
      // PSD bounds are top-left based and the rig is Y-up, so a layer centre is
      // mirrored around the canvas centre.
      offset: {
        x: layer.left + layer.width / 2 - image.width / 2,
        y: image.height / 2 - (layer.top + layer.height / 2),
      },
      size: { x: layer.width, y: layer.height },
    };
  });
  return {
    schema_version: 2,
    name,
    units: { pixels_per_unit: 1 },
    skeleton: {
      nodes: [
        { id: "root", name: "Root", parent: null, rest: identity(), local: identity(), length: null },
      ],
    },
    slots: entries.map((entry, index) => ({
      id: entry.slot,
      name: entry.name,
      bone: "root",
      layer: "art",
      default_attachment: entry.attachment,
      draw_order: index,
      ...(entry.blend === "normal" ? {} : { blend_mode: entry.blend }),
    })),
    skins: [
      {
        id: "default",
        name: "PSD",
        slots: entries.map((entry) => ({
          slot: entry.slot,
          attachments: [
            {
              id: entry.attachment,
              name: entry.name,
              pivot: { offset: entry.offset, rotation_rad: 0 },
              kind: { kind: "image", asset: entry.asset, region: null, size: entry.size },
            },
          ],
        })),
      },
    ],
    default_skin: "default",
    layers: [{ id: "art", name: "Art", visible: true, locked: false, mask: null }],
    clips: [],
    textures,
  };
}

// --- tool --------------------------------------------------------------------

/** Document directory relative to the project root, or "" for the root. */
function documentBase(context) {
  const directory = posix.dirname(context.path);
  return directory === "." ? "" : directory;
}

/** Resolve one document-relative texture value to a root-relative path. */
function documentPath(context, value) {
  const base = documentBase(context);
  return parseProjectPath(base === "" ? value : `${base}/${value}`);
}

/** Read one project file, bounded by the accepted PSD size. */
async function readProjectPsd(root, path) {
  const file = await resolveProjectFile(root, path);
  if (file.info.size > MAX_PSD_BYTES) {
    throw new PsdError(
      "file_too_large",
      `${file.relative} is ${file.info.size} bytes, above the ${MAX_PSD_BYTES} byte PSD bound`,
      { path },
    );
  }
  const bytes = await readFile(file.path);
  if (bytes.length > MAX_PSD_BYTES) {
    throw new PsdError(
      "file_too_large",
      `${file.relative} is ${bytes.length} bytes, above the ${MAX_PSD_BYTES} byte PSD bound`,
      { path },
    );
  }
  return { file, bytes };
}

/** Layer PNG bytes for one decoded layer, with the straight alpha it produced. */
function layerPng(layer) {
  return encodePng({
    width: layer.width,
    height: layer.height,
    pixels: Buffer.from(layer.rgba.buffer, layer.rgba.byteOffset, layer.rgba.byteLength),
  });
}

/** The default document name of one PSD file. */
function documentName(filename) {
  const stem = basename(filename).replace(/\.[^.]+$/, "");
  return stem || "PSD import";
}

/** One document name argument, bounded and non-empty. */
function parseName(value, fallback) {
  if (value === undefined) return fallback;
  if (typeof value !== "string") {
    throw new PsdError("invalid_argument", "name must be a string", { path: "arguments.name" });
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new PsdError("invalid_argument", "name must not be empty", { path: "arguments.name" });
  }
  if (trimmed.length > MAX_NAME_CHARS) {
    throw new PsdError("invalid_argument", `name must be at most ${MAX_NAME_CHARS} characters`, {
      path: "arguments.name",
    });
  }
  return trimmed;
}

/** Parse one `animator_psd` argument object. */
export function parsePsdArguments(args) {
  if (!isPlainObject(args)) throw new PsdError("invalid_argument", "arguments must be an object");
  const operation = args.operation;
  if (typeof operation !== "string" || !PSD_OPERATIONS.includes(operation)) {
    throw new PsdError("invalid_argument", `operation must be one of ${PSD_OPERATIONS.join(", ")}`, {
      path: "operation",
    });
  }
  const allowed =
    operation === "preview"
      ? ["operation", "path", "base_revision", "name"]
      : ["operation", "path", "base_revision", "name", "replace"];
  for (const key of Object.keys(args)) {
    if (!allowed.includes(key)) {
      throw new PsdError("invalid_argument", `unknown argument ${key}; allowed: ${allowed.join(", ")}`, {
        path: `arguments.${key}`,
      });
    }
  }
  const request = { operation, path: parseProjectPath(args.path) };
  if (args.base_revision !== undefined) {
    if (!Number.isSafeInteger(args.base_revision) || args.base_revision < 0) {
      throw new PsdError("invalid_argument", "base_revision must be a non-negative integer", {
        path: "arguments.base_revision",
      });
    }
    request.base_revision = args.base_revision;
  }
  if (operation === "apply" && request.base_revision === undefined) {
    throw new PsdError("invalid_argument", "apply needs base_revision", {
      path: "arguments.base_revision",
    });
  }
  if (args.name !== undefined) request.name = parseName(args.name, undefined);
  if (operation === "apply" && args.replace !== undefined) {
    if (typeof args.replace !== "boolean") {
      throw new PsdError("invalid_argument", "replace must be a boolean", {
        path: "arguments.replace",
      });
    }
    request.replace = args.replace;
  }
  return request;
}

/** What one document replacement would discard, bounded to counts. */
function documentContent(document) {
  const count = (value) => (Array.isArray(value) ? value.length : 0);
  const skinSlots = Array.isArray(document.skins)
    ? document.skins.reduce(
        (total, skin) => total + (Array.isArray(skin?.slots) ? skin.slots.length : 0),
        0,
      )
    : 0;
  const textures = isPlainObject(document.textures) ? Object.keys(document.textures).length : 0;
  return {
    nodes: count(document.skeleton?.nodes),
    slots: count(document.slots),
    skins: count(document.skins),
    skin_slots: skinSlots,
    clips: count(document.clips),
    poses: count(document.poses),
    layers: count(document.layers),
    textures,
  };
}

/** True when the document carries authored layer content worth confirming. */
function documentNonempty(content) {
  // A fresh document still holds a root node, an empty default skin and an art
  // layer, none of which the PSD import discards. Everything a replacement would
  // throw away asks for consent: authored slots, clip or pose data, texture
  // declarations, skin slot entries, and any bone or layer beyond that fresh
  // default, so a rig built only from user-created bones is never replaced
  // silently either.
  return (
    content.slots > 0 ||
    content.clips > 0 ||
    content.poses > 0 ||
    content.textures > 0 ||
    content.skin_slots > 0 ||
    content.nodes > 1 ||
    content.layers > 1
  );
}

/** Locked asset ids whose declared texture resolves to one target file. */
async function lockedTargetsOf(context, document, targetPath) {
  const textures = isPlainObject(document.textures) ? document.textures : {};
  const locked = Array.isArray(document.locked_assets) ? document.locked_assets : [];
  const found = [];
  for (const asset of locked) {
    if (typeof asset !== "string" || found.includes(asset)) continue;
    const declared = textures[asset];
    if (typeof declared !== "string") continue;
    let resolved;
    try {
      resolved = await resolveProjectTarget(context.root, documentPath(context, declared));
    } catch {
      continue;
    }
    if (resolved.path === targetPath) found.push(asset);
  }
  return found;
}

/**
 * Compose the standalone PSD tool over one document owner.
 *
 * @param {{call: Function, close?: Function}} owner Document owner.
 * @param {{env?: Record<string, string|undefined>}} [options]
 * @returns {{call: Function, close?: Function}} Owner plus the PSD tool.
 */
export function composePsd(owner, { env = process.env } = {}) {
  if (owner === null || typeof owner !== "object" || typeof owner.call !== "function") {
    throw new TypeError("composePsd(owner) requires an owner with { call }");
  }
  const inner = owner;
  const strict = scopedEditingFromEnv(env);

  /** Current project context from the shared project tool. */
  async function projectContext() {
    const result = await inner.call("animator_project", { operation: "context" });
    const envelope = envelopeOf(result);
    if (result?.isError === true || envelope === null || envelope.ok !== true) {
      const error = isPlainObject(envelope?.error) ? envelope.error : {};
      throw new PsdError(
        typeof error.code === "string" ? error.code : "project_unavailable",
        typeof error.message === "string" ? error.message : "no project context is configured",
      );
    }
    if (envelope.loaded !== true || typeof envelope.path !== "string") {
      throw new PsdError(
        "no_project",
        'open a project file with animator_project { operation: "open" } before importing a PSD',
      );
    }
    return { root: envelope.root, path: envelope.path, revision: envelope.revision };
  }

  /** One read-only snapshot of the loaded document. */
  async function snapshotOf() {
    const result = await inner.call("animator_inspect", { mode: "snapshot" });
    const envelope = envelopeOf(result);
    if (result?.isError === true || envelope === null || envelope.ok !== true) {
      const code = typeof envelope?.error?.code === "string" ? envelope.error.code : "not_loaded";
      const message =
        typeof envelope?.error?.message === "string" ? envelope.error.message : "no document is loaded";
      throw new PsdError(code, message);
    }
    if (!Number.isSafeInteger(envelope.revision) || !isPlainObject(envelope.document)) {
      throw new PsdError("internal_error", "animator_inspect returned no document or revision");
    }
    return { revision: envelope.revision, document: envelope.document };
  }

  /** One `animator_apply` command at an exact base revision. */
  async function applyCommand(baseRevision, command) {
    const result = await inner.call("animator_apply", { base_revision: baseRevision, command });
    const envelope = envelopeOf(result);
    if (result?.isError === true || envelope === null || envelope.ok !== true) {
      const error = isPlainObject(envelope?.error) ? envelope.error : { message: String(envelope) };
      const { code: rawCode, message: rawMessage, ...rest } = error;
      throw new PsdError(
        typeof rawCode === "string" ? rawCode : "apply_failed",
        typeof rawMessage === "string" ? rawMessage : "animator_apply failed",
        rest,
      );
    }
    return envelope;
  }

  /**
   * Decode one PSD and describe the files and document an apply would commit.
   *
   * Every target is resolved through the project guards, so a texture path that
   * would leave the root, follow a link or land in a missing directory is
   * refused before any byte is written. An existing file with different bytes is
   * a conflict; identical bytes are reused.
   */
  async function plan(context) {
    const source = await readProjectPsd(context.root, context.psd);
    let image;
    try {
      image = readPsdBytes(source.bytes);
    } catch (error) {
      if (error instanceof PsdError) {
        throw new PsdError(error.code, error.message, { path: context.psd, ...error.details });
      }
      throw error;
    }
    if (image.layers.length > MAX_LAYERS) {
      throw new PsdError("no_layers", `This PSD has more than ${MAX_LAYERS} importable layers.`, {
        path: context.psd,
      });
    }
    const document = psdDocument(image, context.name ?? documentName(context.psd));
    const textures = [];
    for (const [index, layer] of image.layers.entries()) {
      const declared = texturePath(index);
      const rootPath = documentPath(context, declared);
      const png = layerPng(layer);
      const digest = sha256(png);
      const entry = {
        asset: assetId(index),
        texture: declared,
        path: rootPath,
        width: layer.width,
        height: layer.height,
        bytes: png.length,
        sha256: digest,
        status: "create",
        png,
        target: null,
      };
      let existing = null;
      try {
        existing = await resolveProjectFile(context.root, rootPath);
      } catch (error) {
        if (!(error instanceof ProjectError) || error.code !== "file_not_found") throw error;
      }
      if (existing === null) {
        entry.target = await resolveProjectTarget(context.root, rootPath);
      } else {
        const locked = await lockedTargetsOf(context, context.document, existing.path);
        if (locked.length > 0) {
          throw new PsdError(
            "invalid_argument",
            `asset ${JSON.stringify(locked[0])} is locked; unlock it with set_locked_assets before writing ${rootPath}`,
            { asset: locked[0], path: rootPath, locked },
          );
        }
        const current = await readFile(existing.path);
        entry.target = existing;
        entry.status = current.equals(png) ? "reuse" : "conflict";
        entry.existing = { bytes: current.length, sha256: sha256(current) };
      }
      textures.push(entry);
    }
    return { image, document, textures, source };
  }

  /** The shared summary line of a preview and its applied result. */
  function summaryOf(image, filename) {
    const count = image.layers.length;
    return (
      `Imported ${count} raster layer${count === 1 ? "" : "s"} from ${filename}` +
      `.${gapSummary(image.gaps)}`
    );
  }

  /** Report one planned import without touching the filesystem or the store. */
  function describe(planResult, context, rendered) {
    const { image, document, textures, source } = planResult;
    const conflict = textures.find((entry) => entry.status === "conflict");
    const content = documentContent(rendered.document);
    const nonempty = documentNonempty(content);
    const created = textures.filter((entry) => entry.status === "create").length;
    const reused = textures.filter((entry) => entry.status === "reuse").length;
    return {
      revision: rendered.revision,
      project: rendered.path,
      path: context.psd,
      applied: false,
      source: { bytes: source.bytes.length, sha256: sha256(source.bytes) },
      canvas: { width: image.width, height: image.height },
      name: document.name,
      imported: image.layers.length,
      layers: image.layers.map((layer, index) => ({
        index,
        name: layer.name,
        left: layer.left,
        top: layer.top,
        width: layer.width,
        height: layer.height,
        opacity: layer.opacity,
        blend: layer.blend,
        asset: textures[index].asset,
        texture: textures[index].texture,
        path: textures[index].path,
        bytes: textures[index].bytes,
        sha256: textures[index].sha256,
      })),
      textures: textures.map((entry) => ({
        asset: entry.asset,
        path: entry.path,
        status: entry.status,
        bytes: entry.bytes,
        sha256: entry.sha256,
        ...(entry.existing ? { existing: entry.existing } : {}),
      })),
      gaps: image.gaps,
      summary: summaryOf(image, basename(context.psd)),
      replaces_document: true,
      replacement: {
        document: content,
        nonempty,
        requires_confirmation: nonempty,
        consent: nonempty ? 'pass replace: true to apply' : 'an empty document needs no consent',
      },
      writes: {
        textures: textures.length,
        create: created,
        reuse: reused,
        conflict: conflict === undefined ? 0 : 1,
      },
      undo: {
        restores: "the document as it was before this import",
        texture_bytes: "layer PNGs written by the import stay on disk",
      },
      ...(conflict === null || conflict === undefined
        ? {}
        : {
            blocker: {
              code: "file_exists",
              path: conflict.path,
              message: `${conflict.path} already exists with other bytes; move it aside before applying`,
            },
          }),
      document,
    };
  }

  async function previewCall(request) {
    const [context, snapshot] = [await projectContext(), await snapshotOf()];
    if (snapshot.revision !== context.revision) {
      throw new PsdError(
        "revision_conflict",
        `the document moved from ${context.revision} to ${snapshot.revision}; preview again`,
        { expected: context.revision, actual: snapshot.revision },
      );
    }
    if (request.base_revision !== undefined && request.base_revision !== snapshot.revision) {
      throw new PsdError("revision_conflict", `base_revision ${request.base_revision} is stale`, {
        expected: request.base_revision,
        actual: snapshot.revision,
      });
    }
    const planned = await plan({
      root: context.root,
      path: context.path,
      psd: request.path,
      name: request.name,
      document: snapshot.document,
    });
    const rendered = {
      revision: snapshot.revision,
      path: context.path,
      document: snapshot.document,
    };
    return succeed({ operation: "preview", ...describe(planned, { psd: request.path }, rendered) });
  }

  async function applyCall(request) {
    const [context, snapshot] = [await projectContext(), await snapshotOf()];
    if (snapshot.revision !== request.base_revision) {
      throw new PsdError(
        "revision_conflict",
        `base_revision ${request.base_revision} is stale; the document is at ${snapshot.revision}`,
        { expected: request.base_revision, actual: snapshot.revision },
      );
    }
    const content = documentContent(snapshot.document);
    const nonempty = documentNonempty(content);
    if (nonempty && request.replace !== true) {
      throw new PsdError(
        "confirmation_required",
        `the open document has ${content.slots} slot(s), ${content.clips} clip(s) and ${content.textures} texture declaration(s); pass replace: true to replace it with the PSD layers, or preview first`,
        { document: content, requires: "replace", path: "arguments.replace" },
      );
    }
    const planned = await plan({
      root: context.root,
      path: context.path,
      psd: request.path,
      name: request.name,
      document: snapshot.document,
    });
    const conflict = planned.textures.find((entry) => entry.status === "conflict");
    if (conflict !== undefined) {
      throw new PsdError(
        "file_exists",
        `${conflict.path} already exists with other bytes; move it aside before applying`,
        { path: conflict.path, existing: conflict.existing },
      );
    }

    const created = [];
    const written = [];
    try {
      for (const entry of planned.textures) {
        if (entry.status === "create") {
          await writeImage(entry.target, entry.png);
          created.push(entry.target.path);
          written.push({
            asset: entry.asset,
            path: entry.path,
            bytes: entry.bytes,
            sha256: entry.sha256,
            created: true,
          });
        } else {
          written.push({
            asset: entry.asset,
            path: entry.path,
            bytes: entry.bytes,
            sha256: entry.sha256,
            created: false,
          });
        }
      }
    } catch (error) {
      await removeCreated(created);
      throw error;
    }

    let applied;
    try {
      // One atomic replacement at the caller's revision, so the whole layer
      // import is one undo step and a refused command leaves no document edit.
      applied = await applyCommand(request.base_revision, {
        type: "replace_document",
        document: planned.document,
      });
    } catch (error) {
      // The document did not change, so the new bytes have no document to
      // belong to; remove exactly the files this call created.
      await removeCreated(created);
      throw error;
    }

    return succeed({
      operation: "apply",
      revision: applied.revision,
      previous_revision: snapshot.revision,
      project: context.path,
      path: request.path,
      applied: true,
      undoable: true,
      replaced: { document: content, nonempty },
      undo: {
        restores: "the document as it was before this import",
        texture_bytes: "layer PNGs written by the import stay on disk",
      },
      source: { bytes: planned.source.bytes.length, sha256: sha256(planned.source.bytes) },
      canvas: { width: planned.image.width, height: planned.image.height },
      name: planned.document.name,
      imported: planned.image.layers.length,
      summary: summaryOf(planned.image, basename(request.path)),
      textures: written,
      gaps: planned.image.gaps,
      document: planned.document,
    });
  }

  return {
    async call(name, args) {
      if (name !== PSD_TOOL_NAME) return inner.call(name, args);
      let revision = 0;
      try {
        const request = parsePsdArguments(args ?? {});
        revision = Number.isSafeInteger(request.base_revision) ? request.base_revision : 0;
        // Strict scoped editing authorizes only the typed selected edit, so a
        // whole-document replacement and its texture bytes are refused before
        // either is touched. A preview only reads and stays available.
        if (strict && request.operation === "apply") {
          return fail(
            revision,
            "unscoped_write",
            "strict scoped editing refuses animator_psd apply; a PSD replaces the whole document and writes texture bytes that cannot be proven to stay inside the authorized layer clip and mask",
            { tool: PSD_TOOL_NAME, operation: request.operation, path: "operation", mode: "standalone" },
          );
        }
        if (request.operation === "preview") return await previewCall(request);
        return await applyCall(request);
      } catch (error) {
        if (error instanceof PsdError) return fail(revision, error.code, error.message, error.details);
        if (error instanceof ProjectError) return fail(revision, error.code, error.message, error.details);
        return fail(revision, "psd_failed", error instanceof Error ? error.message : String(error));
      }
    },
    ...(typeof owner.close === "function"
      ? { close: (...closeArgs) => owner.close(...closeArgs) }
      : {}),
  };
}

/** Write one texture PNG atomically, like a project save. */
async function writeImage(target, bytes) {
  const directory = dirname(target.path);
  const name = basename(target.path);
  const temporary = join(directory, `.${name}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
  const mode = target.info === null ? 0o644 : target.info.mode & 0o777;
  let handle = null;
  try {
    handle = await openFile(temporary, "wx", mode);
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.close();
    handle = null;
    await rename(temporary, target.path);
  } catch (error) {
    if (handle !== null) {
      try {
        await handle.close();
      } catch {
        // The write already failed; the original error is the useful one.
      }
    }
    try {
      await unlink(temporary);
    } catch {
      // A temporary file that never appeared is fine.
    }
    throw new PsdError("write_failed", `could not write ${target.relative}: ${error.message}`, {
      path: target.relative,
    });
  }
}

/** Remove the files one failed apply created, best effort. */
async function removeCreated(paths) {
  for (const path of paths) {
    try {
      await unlink(path);
    } catch {
      // A file that never appeared is already the intended state.
    }
  }
}

/**
 * Tool descriptor for `tools.json` and the advertised list.
 *
 * Kept beside the implementation so the schema and the parser cannot drift.
 */
export const PSD_TOOL = Object.freeze({
  name: PSD_TOOL_NAME,
  description:
    "Import Photoshop (PSD) raster layers from a project file without a browser: preview the canvas, layers, textures and gaps, then apply them as one undoable document replacement.",
  inputSchema: {
    type: "object",
    properties: {
      operation: { type: "string", enum: [...PSD_OPERATIONS] },
      path: { type: "string", description: "Project-relative path of the .psd file." },
      base_revision: {
        type: "integer",
        minimum: 0,
        description: "Required for apply; the revision the replacement is based on.",
      },
      name: { type: "string", description: "Optional document name; defaults to the file name." },
      replace: {
        type: "boolean",
        description:
          "Apply only. Required to be true when the open document already carries slots, clips or textures; it records that the whole document is replaced and the previous state stays one undo away.",
      },
    },
    required: ["operation", "path"],
    additionalProperties: false,
  },
});
