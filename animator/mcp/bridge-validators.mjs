// Result validation for the loopback bridge. Every browser `tool_result` is
// checked against the request it answers before it reaches the MCP session, so
// a malformed or mismatched result fails the protocol instead of reaching a
// caller. Ported from the reference transport; the checks are intentionally
// exact and never lenient.

import {
  MAX_ASSETS_CHUNK_BASE64_CHARS,
  MAX_CHECKPOINT_BYTES,
  MAX_CHECKPOINT_NAME_CHARS,
  MAX_CHECKPOINTS,
  MAX_SCREENSHOT_BASE64_CHARS,
  MAX_SCREENSHOT_SIDE_PX,
  MAX_VIDEO_CHUNK_BYTES,
  MAX_VIDEO_BATCH_CLIPS,
  MAX_VIDEO_EXPORT_BYTES,
} from "./bridge-protocol.mjs";

/** Channel labels a bounded comparison summary may report. */
const COMPARE_CHANNELS = Object.freeze([
  "transform:translation",
  "transform:rotation",
  "transform:scale",
  "transform:shear",
  "attachment",
  "draw_order",
  "influence",
  "mesh_deform",
  "events",
  "clip",
]);

/** @returns {boolean} true for `{content: [{type:"text", text}], isError}` */
export function validToolResult(result) {
  if (!isObject(result)) return false;
  const content = result.content;
  if (!Array.isArray(content)) return false;
  if (typeof result.isError !== "boolean") return false;
  return content.every(
    (item) =>
      isObject(item) &&
      typeof item.type === "string" &&
      typeof item.text === "string",
  );
}

/** Timeline frames per second shared with the editor preview conversion. */
const PREVIEW_FPS = 24;
const PREVIEW_OVERLAYS = new Set([
  "bones",
  "motion_path",
  "speed_path",
  "speed",
  "silhouette_balance",
  "silhouette",
  "balance",
]);
/**
 * Overlay names one stage screenshot can render on the Rust stage.
 *
 * Bones and the sampled motion guide have renderer-independent draw
 * descriptions, so the clean capture path can paint them over its own pixels.
 * The balance and silhouette markers have no such description and stay on the
 * canvas route, so the screenshot schema advertises only these four names and
 * the bridge refuses the rest instead of returning different pixels.
 */
export const SCREENSHOT_OVERLAYS = Object.freeze([
  "bones",
  "motion_path",
  "speed_path",
  "speed",
]);
/**
 * Validated `animator_preview` call facts.
 * @param {unknown} arguments_
 * @returns {{times_s: number[]}|null}
 */
export function previewTimesIfValid(arguments_) {
  if (!isObject(arguments_)) return null;
  const allowed = new Set([
    "clip",
    "skin",
    "times_s",
    "frames",
    "cell_width",
    "cell_height",
    "columns",
    "bones",
    "overlays",
    "node",
  ]);
  for (const key of Object.keys(arguments_)) {
    if (!allowed.has(key)) return null;
  }
  if (arguments_.clip !== undefined && typeof arguments_.clip !== "string") return null;
  if (arguments_.skin !== undefined && typeof arguments_.skin !== "string") return null;
  if (arguments_.times_s !== undefined && arguments_.frames !== undefined) return null;
  let parsed = [];
  if (arguments_.frames !== undefined) {
    const frames = arguments_.frames;
    if (!Array.isArray(frames) || frames.length === 0 || frames.length > 12) return null;
    for (const value of frames) {
      if (typeof value !== "number" || !Number.isInteger(value)) return null;
      if (value < 0 || value > 1000000) return null;
      parsed.push(value / PREVIEW_FPS);
    }
  } else {
    const times = arguments_.times_s;
    if (!Array.isArray(times) || times.length === 0 || times.length > 12) return null;
    for (const value of times) {
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
      parsed.push(value);
    }
  }
  if (arguments_.overlays !== undefined) {
    const overlays = arguments_.overlays;
    if (!Array.isArray(overlays) || overlays.length === 0 || overlays.length > 4) return null;
    const seen = new Set();
    for (const name of overlays) {
      if (typeof name !== "string" || !PREVIEW_OVERLAYS.has(name) || seen.has(name)) return null;
      seen.add(name);
    }
  }
  if (arguments_.node !== undefined) {
    const node = arguments_.node;
    if (typeof node !== "string" || node.length < 1 || node.length > 128) return null;
  }
  for (const key of ["cell_width", "cell_height"]) {
    const value = arguments_[key];
    if (value === undefined) continue;
    if (typeof value !== "number" || !Number.isInteger(value)) return null;
    if (value < 64 || value > 512) return null;
  }
  const columns = arguments_.columns;
  if (columns !== undefined) {
    if (typeof columns !== "number" || !Number.isInteger(columns)) return null;
    if (columns < 1 || columns > 6) return null;
  }
  if (arguments_.bones !== undefined && typeof arguments_.bones !== "boolean") return null;
  return { times_s: parsed };
}

/**
 * Validated `animator_screenshot` call facts.
 *
 * An absent or empty object is the clean capture: no arguments, no overlays.
 * `bones` and the four supported `overlays` names ask the Rust stage for its own
 * overlay drawing, and `node` names the joint a motion path follows. Any other
 * key, an unknown or repeated overlay name and a non-boolean `bones` are refused,
 * so a caller never receives pixels for a request the editor did not honour.
 *
 * @param {unknown} arguments_
 * @returns {{bones: boolean, overlays: string[], node?: string}|null}
 */
export function screenshotOptionsIfValid(arguments_) {
  if (arguments_ === undefined) return { bones: false, overlays: [] };
  if (!isObject(arguments_)) return null;
  const allowed = new Set(["bones", "overlays", "node"]);
  for (const key of Object.keys(arguments_)) {
    if (!allowed.has(key)) return null;
  }
  if (arguments_.bones !== undefined && typeof arguments_.bones !== "boolean") return null;
  const overlays = [];
  if (arguments_.overlays !== undefined) {
    const requested = arguments_.overlays;
    if (!Array.isArray(requested) || requested.length === 0 || requested.length > 4) {
      return null;
    }
    const seen = new Set();
    for (const name of requested) {
      if (typeof name !== "string" || !SCREENSHOT_OVERLAYS.includes(name)) return null;
      if (seen.has(name)) return null;
      seen.add(name);
      overlays.push(name);
    }
  }
  if (arguments_.node !== undefined) {
    const node = arguments_.node;
    if (typeof node !== "string" || node.length < 1 || node.length > 128) return null;
  }
  const options = { bones: arguments_.bones === true, overlays };
  return arguments_.node === undefined ? options : { ...options, node: arguments_.node };
}

/**
 * Validated `animator_export_video` call shape.
 * @param {unknown} arguments_
 * @returns {null|{call: {kind:"begin"}|{kind:"status", id:string}|{kind:"chunk", id:string, offset:number}|{kind:"end", id:string}}}
 */
export function videoExportCallIfValid(arguments_) {
  if (!isObject(arguments_)) return null;
  const action = arguments_.action;
  if (typeof action !== "string") return null;
  const keys = Object.keys(arguments_);
  if (action === "begin") {
    if (keys.length !== 2 || !("options" in arguments_)) return null;
    if (isObject(arguments_.options) && Object.hasOwn(arguments_.options, "clips")) {
      const batch = videoBatchOptionsIfValid(arguments_.options);
      if (batch === null) return null;
      return { call: { kind: "begin_batch", clips: batch.clips, options: batch.options } };
    }
    if (videoOptionsIfValid(arguments_.options) === null) return null;
    return { call: { kind: "begin" } };
  }
  if (action === "status") {
    if (keys.length !== 2) return null;
    const id = videoId(arguments_.id);
    if (id === null) return null;
    return { call: { kind: "status", id } };
  }
  if (action === "chunk") {
    if (keys.length !== 3) return null;
    const id = videoId(arguments_.id);
    if (id === null) return null;
    const offset = arguments_.offset;
    if (typeof offset !== "number" || !Number.isInteger(offset) || offset < 0) return null;
    if (offset >= MAX_VIDEO_EXPORT_BYTES) return null;
    return { call: { kind: "chunk", id, offset } };
  }
  if (action === "end") {
    if (keys.length !== 2) return null;
    const id = videoId(arguments_.id);
    if (id === null) return null;
    return { call: { kind: "end", id } };
  }
  return null;
}

/** True when the arguments are a `begin` that carries a batch `clips` list. */
export function isVideoBatchRequest(arguments_) {
  return (
    isObject(arguments_) &&
    arguments_.action === "begin" &&
    isObject(arguments_.options) &&
    Object.hasOwn(arguments_.options, "clips")
  );
}

/** Option keys a batch `begin` accepts: `clips` replaces `clip`. */
const BATCH_OPTION_KEYS = new Set([
  "clips",
  "skin",
  "format",
  "preset",
  "background",
  "repeats",
  "maxBytes",
]);

/**
 * Validate the batch form of one `begin` options object.
 *
 * `clips` holds one to `MAX_VIDEO_BATCH_CLIPS` unique clip ids and every other
 * field is the same explicit setting a single export takes, so one batch reuses
 * one closed settings object. `clip` and `clips` are mutually exclusive and no
 * other field is accepted.
 *
 * @param {unknown} options
 * @returns {null|{clips: string[], options: Record<string, unknown>}}
 */
export function videoBatchOptionsIfValid(options) {
  if (!isObject(options)) return null;
  for (const key of Object.keys(options)) {
    if (!BATCH_OPTION_KEYS.has(key)) return null;
  }
  const clips = options.clips;
  if (!Array.isArray(clips)) return null;
  if (clips.length === 0 || clips.length > MAX_VIDEO_BATCH_CLIPS) return null;
  const seen = new Set();
  for (const clip of clips) {
    if (typeof clip !== "string" || clip.length === 0 || clip.length > 256) return null;
    if (seen.has(clip)) return null;
    seen.add(clip);
  }
  const shared = {};
  for (const key of ["skin", "format", "preset", "background", "repeats", "maxBytes"]) {
    if (Object.hasOwn(options, key)) shared[key] = options[key];
  }
  if (videoOptionsIfValid({ ...shared, clip: clips[0] }) === null) return null;
  return { clips: [...clips], options: shared };
}

/**
 * Validate one explicit `VideoOptions` object. Every option except the optional
 * `maxBytes` must be present; no other field is accepted.
 * @returns {{ok: true}|null}
 */
export function videoOptionsIfValid(options) {
  if (!isObject(options)) return null;
  const allowed = new Set([
    "clip",
    "skin",
    "format",
    "preset",
    "background",
    "repeats",
    "maxBytes",
  ]);
  for (const key of Object.keys(options)) {
    if (!allowed.has(key)) return null;
  }
  for (const key of ["clip", "skin"]) {
    const value = options[key];
    if (value === undefined) return null;
    if (value === null) continue;
    if (typeof value !== "string" || value === "") return null;
  }
  const format = options.format;
  if (!["mp4", "webm", "gif", "webp"].includes(format)) return null;
  const preset = options.preset;
  if (preset !== "compact" && preset !== "standard" && preset !== "high") return null;
  const background = options.background;
  if (typeof background !== "string") return null;
  if (background === "transparent") {
    if (format === "mp4") return null;
  } else if (!videoHexColorIfValid(background)) {
    return null;
  }
  const repeats = options.repeats;
  if (typeof repeats !== "number" || !Number.isInteger(repeats)) return null;
  if (repeats < 1 || repeats > 10) return null;
  const maxBytes = options.maxBytes;
  if (maxBytes !== undefined) {
    if (typeof maxBytes !== "number" || !Number.isInteger(maxBytes)) return null;
    if (maxBytes < 1 || maxBytes > MAX_VIDEO_EXPORT_BYTES) return null;
  }
  return { ok: true };
}

function videoHexColorIfValid(value) {
  return /^#[0-9a-fA-F]{6}$/.test(value);
}

/** @returns {string|null} a 32 character lowercase hex transfer id */
export function videoId(value) {
  if (typeof value !== "string") return null;
  if (!/^[0-9a-f]{32}$/.test(value)) return null;
  return value;
}

/**
 * Success text for one preview result, including the echoed `times_s`.
 * @param {string} text
 * @param {number[]|null} expected
 */
export function validPreviewSuccessText(text, expected) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return false;
  }
  if (!isObject(value)) return false;
  if (Object.keys(value).length !== 3) return false;
  if (!("ok" in value) || !("revision" in value) || !("times_s" in value)) return false;
  if (value.ok !== true) return false;
  if (!isU64(value.revision)) return false;
  if (!Array.isArray(value.times_s)) return false;
  if (value.times_s.length === 0 || value.times_s.length > 12) return false;
  const parsed = [];
  for (const time of value.times_s) {
    if (typeof time !== "number" || !Number.isFinite(time) || time < 0) return false;
    parsed.push(time);
  }
  if (expected === null) return false;
  return sameNumbers(parsed, expected);
}

function sameNumbers(left, right) {
  if (left.length !== right.length) return false;
  return left.every((value, index) => Object.is(value, right[index]));
}

/** Failure text for one preview result. */
export function validPreviewFailureText(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return false;
  }
  if (!isObject(value)) return false;
  if (Object.keys(value).length !== 3) return false;
  if (!("ok" in value) || !("revision" in value) || !("error" in value)) return false;
  if (value.ok !== false) return false;
  if (!isU64(value.revision)) return false;
  const error = value.error;
  if (!isObject(error)) return false;
  if (typeof error.code !== "string" || error.code === "") return false;
  return typeof error.message === "string";
}

/** A `{type:"text", text}` content item with no other fields. */
export function previewTextItem(item) {
  if (!isObject(item)) return null;
  if (Object.keys(item).length !== 2) return null;
  if (item.type !== "text") return null;
  return typeof item.text === "string" ? item.text : null;
}

/** A `{type:"image", data, mimeType:"image/png"}` content item. */
export function validPreviewImageItem(item) {
  if (!isObject(item)) return null;
  if (Object.keys(item).length !== 3) return false;
  if (item.type !== "image") return false;
  if (item.mimeType !== "image/png") return false;
  return typeof item.data === "string" && validPngBase64(item.data);
}

/** Canonical padded base64 carrying a PNG signature prefix. */
export function validPngBase64(data) {
  if (data.length < 12 || !data.startsWith("iVBORw0KGg")) return false;
  const bytes = Buffer.from(data, "latin1");
  if (bytes.length % 4 !== 0) return false;
  const last = bytes.length - 1;
  let padding = 0;
  for (let index = 0; index < bytes.length; index += 1) {
    const byte = bytes[index];
    if (byte === 0x3d) {
      padding += 1;
      if (index < last - 1) return false;
      if (index === last - 1 && bytes[last] !== 0x3d) return false;
    } else {
      if (padding > 0) return false;
      const isAlpha = (byte >= 0x41 && byte <= 0x5a) || (byte >= 0x61 && byte <= 0x7a);
      const isDigit = byte >= 0x30 && byte <= 0x39;
      if (!(isAlpha || isDigit || byte === 0x2b || byte === 0x2f)) return false;
    }
  }
  return padding <= 2;
}

/**
 * Full preview result: two content items on success (text plus image), one
 * failure text on error.
 * @param {number[]|null} expected
 * @param {unknown} result
 */
export function validPreviewToolResult(expected, result) {
  if (!isObject(result)) return false;
  if (Object.keys(result).length !== 2) return false;
  if (!("content" in result) || !("isError" in result)) return false;
  if (!Array.isArray(result.content)) return false;
  if (typeof result.isError !== "boolean") return false;
  if (result.isError) {
    if (result.content.length !== 1) return false;
    const text = previewTextItem(result.content[0]);
    return text !== null && validPreviewFailureText(text);
  }
  if (result.content.length !== 2) return false;
  let text = null;
  let image = null;
  for (const item of result.content) {
    if (!isObject(item)) return false;
    if (item.type === "text") {
      if (text !== null) return false;
      const value = previewTextItem(item);
      if (value === null) return false;
      text = value;
    } else if (item.type === "image") {
      if (image !== null) return false;
      image = item;
    } else {
      return false;
    }
  }
  if (text === null || image === null) return false;
  return validPreviewSuccessText(text, expected) && validPreviewImageItem(image) === true;
}

/** Failure text for one video export result. */
export function validVideoFailureText(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return false;
  }
  if (!isObject(value)) return false;
  if (Object.keys(value).length !== 2) return false;
  if (!("ok" in value) || !("error" in value)) return false;
  if (value.ok !== false) return false;
  const error = value.error;
  if (!isObject(error)) return false;
  const code = error.code;
  if (typeof code !== "string") return false;
  if (code === "" || code.length > 64) return false;
  if (!/^[a-z0-9_]+$/.test(code)) return false;
  return typeof error.message === "string" && error.message !== "";
}

/** Running state text; returns the transfer id when it matches `expectedId`. */
export function validVideoRunningText(value, expectedId) {
  if (!isObject(value)) return null;
  if (Object.keys(value).length !== 3) return null;
  if (!("id" in value) || !("state" in value) || !("progress" in value)) return null;
  const id = videoId(value.id);
  if (id === null) return null;
  if (expectedId !== null && expectedId !== undefined && expectedId !== id) return null;
  if (value.state !== "running") return null;
  const progress = value.progress;
  if (typeof progress !== "number" || !Number.isFinite(progress)) return null;
  if (progress < 0 || progress > 1) return null;
  return id;
}

/** Ready state text; returns the declared byte size. */
export function validVideoReadyText(value, expectedId) {
  if (!isObject(value)) return null;
  if (Object.keys(value).length !== 5) return null;
  for (const key of ["id", "state", "size", "sha256", "mime"]) {
    if (!(key in value)) return null;
  }
  if (videoId(value.id) !== expectedId) return null;
  if (value.state !== "ready") return null;
  const size = value.size;
  if (typeof size !== "number" || !Number.isInteger(size) || size <= 0) return null;
  if (size > MAX_VIDEO_EXPORT_BYTES) return null;
  const sha256 = value.sha256;
  if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) return null;
  if (!["video/mp4", "video/webm", "image/gif", "image/webp"].includes(value.mime)) return null;
  return size;
}

/** Chunk text: echoed id, offset and the exact expected raw length. */
export function validVideoChunkText(value, expectedId, offset, size) {
  if (!isObject(value)) return false;
  if (Object.keys(value).length !== 4) return false;
  for (const key of ["id", "state", "offset", "data"]) {
    if (!(key in value)) return false;
  }
  if (videoId(value.id) !== expectedId) return false;
  if (value.state !== "chunk") return false;
  if (value.offset !== offset) return false;
  if (typeof value.data !== "string") return false;
  const raw = standardBase64Length(value.data);
  if (raw === null) return false;
  return raw === Math.min(size - offset, MAX_VIDEO_CHUNK_BYTES);
}

/** Ended state text. */
export function validVideoEndedText(value, expectedId) {
  if (!isObject(value)) return false;
  return (
    Object.keys(value).length === 2 &&
    value.state === "ended" &&
    videoId(value.id) === expectedId
  );
}

/** Decoded byte length of canonical padded base64, without decoding. */
export function standardBase64Length(data) {
  const bytes = Buffer.from(data, "latin1");
  if (bytes.length === 0 || bytes.length % 4 !== 0) return null;
  const last = bytes.length - 1;
  let padding = 0;
  for (let index = 0; index < bytes.length; index += 1) {
    const byte = bytes[index];
    if (byte === 0x3d) {
      padding += 1;
      if (padding > 2 || index < last - 1) return null;
      if (index === last - 1 && bytes[last] !== 0x3d) return null;
    } else {
      if (padding > 0) return null;
      const isAlpha = (byte >= 0x41 && byte <= 0x5a) || (byte >= 0x61 && byte <= 0x7a);
      const isDigit = byte >= 0x30 && byte <= 0x39;
      if (!(isAlpha || isDigit || byte === 0x2b || byte === 0x2f)) return null;
    }
  }
  return (bytes.length / 4) * 3 - padding;
}

export function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * One `{content:[text], isError}` result, with the text item unwrapped.
 * @returns {null|{text: string, isError: boolean}}
 */
function singleTextResult(result) {
  if (!isObject(result)) return null;
  if (Object.keys(result).length !== 2) return null;
  if (!("content" in result) || !("isError" in result)) return null;
  if (typeof result.isError !== "boolean") return null;
  if (!Array.isArray(result.content) || result.content.length !== 1) return null;
  const text = previewTextItem(result.content[0]);
  return text === null ? null : { text, isError: result.isError };
}

/** Parse one result text as a JSON object, or return null. */
function textObject(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  return isObject(value) ? value : null;
}

/**
 * `animator_assets` result: exactly one JSON text item. A failure is exactly
 * `{error}`; a success never carries `error`, and a chunk payload stays inside
 * the 1 MiB base64 / 768 KiB raw chunk bound.
 *
 * @param {unknown} result
 */
export function validAssetsToolResult(result) {
  const single = singleTextResult(result);
  if (single === null) return false;
  const value = textObject(single.text);
  if (value === null) return false;
  const keys = Object.keys(value);
  if (keys.length === 0) return false;
  if (single.isError) {
    return (
      keys.length === 1 &&
      typeof value.error === "string" &&
      value.error !== "" &&
      value.error.length <= 256
    );
  }
  if ("error" in value) return false;
  if ("data" in value) {
    if (typeof value.data !== "string") return false;
    if (value.data.length > MAX_ASSETS_CHUNK_BASE64_CHARS) return false;
    if (standardBase64Length(value.data) === null) return false;
  }
  if ("offset" in value) {
    if (typeof value.offset !== "number" || !Number.isInteger(value.offset)) return false;
    if (value.offset < 0) return false;
  }
  if ("done" in value && typeof value.done !== "boolean") return false;
  return true;
}

/**
 * `animator_library` and `animator_view` result: exactly one bridge envelope
 * text item. `ok` and `isError` must agree, `revision` is a u64, a failure is
 * `{ok:false, revision, error:{code, message}}` and a success carries payload.
 *
 * @param {unknown} result
 * @param {"library"|"view"} kind
 */
export function validEnvelopeToolResult(result, kind) {
  const single = singleTextResult(result);
  if (single === null) return false;
  const value = textObject(single.text);
  if (value === null) return false;
  if (!("ok" in value) || !("revision" in value)) return false;
  if (typeof value.ok !== "boolean") return false;
  if (!isU64(value.revision)) return false;
  const failed = value.ok === false;
  if (single.isError !== failed) return false;
  if (failed) {
    if (Object.keys(value).length !== 3) return false;
    const error = value.error;
    if (!isObject(error) || Object.keys(error).length !== 2) return false;
    if (typeof error.code !== "string" || error.code === "" || error.code.length > 64) {
      return false;
    }
    return typeof error.message === "string" && error.message !== "";
  }
  if (Object.keys(value).length < 3) return false;
  if ("error" in value) return false;
  return kind === "view" ? validViewState(value.view) : true;
}

/**
 * `animator_checkpoint` result: exactly one bridge envelope text item. `ok`
 * agrees with `isError`, `revision` is a u64, a failure is
 * `{ok:false, revision, error:{code, message}}` with optional expected/actual,
 * and a success names one of the five operations and carries the bounded
 * snapshot list the advertised schema promises: at most 8 entries of
 * `{name, revision, bytes}` with a 64-character name and a 4 MiB total.
 * A `compare` success additionally carries the bounded summary and change list
 * and never a full document.
 *
 * @param {unknown} result
 */
export function validCheckpointToolResult(result) {
  const single = singleTextResult(result);
  if (single === null) return false;
  const value = textObject(single.text);
  if (value === null) return false;
  if (typeof value.ok !== "boolean") return false;
  if (!isU64(value.revision)) return false;
  const failed = value.ok === false;
  if (single.isError !== failed) return false;
  if (failed) {
    const keys = Object.keys(value);
    if (keys.length !== 3) return false;
    const error = value.error;
    if (!isObject(error)) return false;
    const errorKeys = Object.keys(error);
    if (errorKeys.length < 2 || errorKeys.length > 4) return false;
    for (const key of errorKeys) {
      if (key !== "code" && key !== "message" && key !== "expected" && key !== "actual") {
        return false;
      }
    }
    if (typeof error.code !== "string" || error.code === "" || error.code.length > 64) {
      return false;
    }
    if (typeof error.message !== "string" || error.message === "") return false;
    if (error.message.length > 512) return false;
    for (const key of ["expected", "actual"]) {
      if (key in error && !isU64(error[key])) return false;
    }
    return true;
  }
  if ("error" in value) return false;
  const operation = value.operation;
  if (
    operation !== "save" &&
    operation !== "list" &&
    operation !== "restore" &&
    operation !== "drop" &&
    operation !== "compare"
  ) {
    return false;
  }
  if (!Number.isInteger(value.limit) || value.limit < 1 || value.limit > 64) return false;
  if (!isU64(value.total_bytes) || value.total_bytes > MAX_CHECKPOINT_BYTES) return false;
  const checkpoints = value.checkpoints;
  if (!Array.isArray(checkpoints) || checkpoints.length > MAX_CHECKPOINTS) return false;
  let total = 0;
  const names = new Set();
  function validEntry(entry) {
    return isObject(entry) && Object.keys(entry).length === 3 &&
      typeof entry.name === "string" && entry.name !== "" &&
      entry.name.length <= MAX_CHECKPOINT_NAME_CHARS && isU64(entry.revision) &&
      isU64(entry.bytes) && entry.bytes <= MAX_CHECKPOINT_BYTES;
  }
  for (const entry of checkpoints) {
    if (!validEntry(entry) || names.has(entry.name)) return false;
    names.add(entry.name);
    total += entry.bytes;
  }
  if (total > MAX_CHECKPOINT_BYTES) return false;
  if (total !== value.total_bytes) return false;
  if (operation === "list") return !("checkpoint" in value);
  const checkpoint = value.checkpoint;
  if (!validEntry(checkpoint)) return false;
  if (operation === "compare") {
    const target = value.target;
    if (!isObject(target)) return false;
    if (target.kind !== "document" && target.kind !== "checkpoint") return false;
    if (!isU64(target.revision)) return false;
    if (target.kind === "checkpoint") {
      if (typeof target.name !== "string" || target.name === "" ||
        target.name.length > MAX_CHECKPOINT_NAME_CHARS) return false;
    } else if ("name" in target) return false;
    if (!isU64(value.change_count) || typeof value.truncated !== "boolean") return false;
    const nodeIds = value.changed_node_ids;
    if (!Array.isArray(nodeIds) || nodeIds.length > 32) return false;
    for (const id of nodeIds) {
      if (typeof id !== "string" || id === "" || id.length > 64) return false;
    }
    const clips = value.clips;
    if (!Array.isArray(clips) || clips.length > 16) return false;
    for (const clip of clips) {
      if (!isObject(clip)) return false;
      if (typeof clip.clip !== "string" || clip.clip === "") return false;
      for (const key of ["first_time_s", "last_time_s"]) {
        if (clip[key] !== null && (typeof clip[key] !== "number" || !Number.isFinite(clip[key]))) {
          return false;
        }
      }
      if (!isU64(clip.change_count)) return false;
      if (!Array.isArray(clip.node_ids) || clip.node_ids.length > 32) return false;
      for (const id of clip.node_ids) {
        if (typeof id !== "string" || id === "" || id.length > 64) return false;
      }
      // `channels` and `detail` are the compact summary the Node owner reports.
      // They stay optional so an editor that predates them still validates.
      if ("channels" in clip) {
        if (!Array.isArray(clip.channels) || clip.channels.length > 8) return false;
        for (const channel of clip.channels) {
          if (!COMPARE_CHANNELS.includes(channel)) return false;
        }
        if (new Set(clip.channels).size !== clip.channels.length) return false;
      }
      if ("detail" in clip) {
        if (!Array.isArray(clip.detail) || clip.detail.length > 8) return false;
        const listed = Array.isArray(value.changes) ? value.changes.length : 0;
        for (const index of clip.detail) {
          if (!isU64(index) || index >= listed) return false;
        }
      }
    }
    const changes = value.changes;
    if (!Array.isArray(changes) || changes.length > 32) return false;
    for (const change of changes) {
      if (!isObject(change)) return false;
      if (typeof change.path !== "string" || change.path === "") return false;
      if (change.change !== "added" && change.change !== "removed" && change.change !== "changed") {
        return false;
      }
      for (const key of ["before", "after"]) {
        if (key in change && (typeof change[key] !== "string" || change[key].length > 1024)) {
          return false;
        }
      }
    }
  }
  // Drop returns the removed entry alongside the post-operation list.
  return names.has(checkpoint.name) === (operation !== "drop");
}

/** One `animator_view` state object, exactly as the editor reports it. */
export function validViewState(view) {
  if (!isObject(view)) return false;
  const keys = [
    "mode",
    "clip",
    "joint",
    "skin",
    "duration_s",
    "time_s",
    "playing",
    "loop",
    "zoom",
    "pan",
    "fit_pending",
  ];
  if (Object.keys(view).length !== keys.length) return false;
  for (const key of keys) {
    if (!(key in view)) return false;
  }
  if (typeof view.mode !== "string" || view.mode === "") return false;
  if (view.clip !== null && typeof view.clip !== "string") return false;
  if (view.joint !== null && typeof view.joint !== "string") return false;
  if (typeof view.skin !== "string") return false;
  if (!isFiniteNumber(view.duration_s) || view.duration_s < 0) return false;
  if (!isFiniteNumber(view.time_s) || view.time_s < 0) return false;
  if (view.time_s > view.duration_s) return false;
  if (typeof view.playing !== "boolean") return false;
  if (typeof view.loop !== "boolean") return false;
  if (!isFiniteNumber(view.zoom) || view.zoom <= 0) return false;
  if (!isObject(view.pan)) return false;
  if (Object.keys(view.pan).length !== 2) return false;
  if (!isFiniteNumber(view.pan.x) || !isFiniteNumber(view.pan.y)) return false;
  return typeof view.fit_pending === "boolean";
}

/** Success text for one stage screenshot: mode, revision and bounded size. */
export function validScreenshotSuccessText(text) {
  const value = textObject(text);
  if (value === null) return false;
  if (Object.keys(value).length !== 5) return false;
  for (const key of ["ok", "revision", "mode", "width", "height"]) {
    if (!(key in value)) return false;
  }
  if (value.ok !== true) return false;
  if (!isU64(value.revision)) return false;
  if (value.mode !== "stage") return false;
  for (const side of [value.width, value.height]) {
    if (typeof side !== "number" || !Number.isInteger(side)) return false;
    if (side < 1 || side > MAX_SCREENSHOT_SIDE_PX) return false;
  }
  return true;
}

/** A `{type:"image", data, mimeType:"image/png"}` stage capture within bounds. */
export function validScreenshotImageItem(item) {
  if (!isObject(item)) return false;
  if (Object.keys(item).length !== 3) return false;
  if (item.type !== "image") return false;
  if (item.mimeType !== "image/png") return false;
  if (typeof item.data !== "string") return false;
  if (item.data.length > MAX_SCREENSHOT_BASE64_CHARS) return false;
  return validPngBase64(item.data);
}

/**
 * Full `animator_screenshot` result: text plus bounded PNG on success, one
 * failure text otherwise. The editor never returns a bare image.
 *
 * @param {unknown} result
 */
export function validScreenshotToolResult(result) {
  if (!isObject(result)) return false;
  if (Object.keys(result).length !== 2) return false;
  if (!("content" in result) || !("isError" in result)) return false;
  if (!Array.isArray(result.content)) return false;
  if (typeof result.isError !== "boolean") return false;
  if (result.isError) {
    if (result.content.length !== 1) return false;
    const text = previewTextItem(result.content[0]);
    return text !== null && validPreviewFailureText(text);
  }
  if (result.content.length !== 2) return false;
  const text = previewTextItem(result.content[0]);
  if (text === null || !validScreenshotSuccessText(text)) return false;
  return validScreenshotImageItem(result.content[1]) === true;
}

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function isU64(value) {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    Number.isSafeInteger(value)
  );
}
