// Bounded video download for the agent CLI.
//
// `animator_export_video` is one bridge-only MCP tool whose arguments are
// discriminated by `action`. Encoding happens in the browser tab and the bytes
// travel back as bounded base64 chunks inside the usual text envelope, so this
// module is the only place that touches video bytes on the agent side:
//
//   begin  { action: "begin", options }        -> { id, state: "running" }
//   status { action: "status", id }            -> { id, state: "running" | "ready", ... }
//   chunk  { action: "chunk", id, offset }     -> { id, state: "chunk", offset, data }
//   end    { action: "end", id }               -> { id, state: "ended" }
//
// The CLI never prints a chunk, a path is only written after the whole transfer
// verifies against the advertised size and sha256, and the final file appears by
// an atomic same-directory link/rename so a failed run cannot destroy an older
// output. Nothing here raises the existing IPC or bridge frame limits.

import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

export const EXPORT_TOOL = "animator_export_video";

/** Raw bytes per chunk. Base64 stays far below the 1 MiB IPC frame. */
export const EXPORT_CHUNK_BYTES = 393_216;

/** Hard ceiling for any export, mirrored from the encoder contract. */
export const EXPORT_MAX_BYTES = 67_108_864;

/** mime type that must accompany each format. */
export const MIME_BY_FORMAT = Object.freeze({
  mp4: "video/mp4",
  webm: "video/webm",
  gif: "image/gif",
});

const FORMATS = Object.keys(MIME_BY_FORMAT);
const PRESETS = Object.freeze(["compact", "standard", "high"]);
const OPTION_KEYS = new Set([
  "clip",
  "skin",
  "format",
  "preset",
  "background",
  "repeats",
  "maxBytes",
]);

const ID_PATTERN = /^[0-9a-f]{32}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/;

const DEFAULT_POLL_DEADLINE_MS = 180_000;
const POLL_BACKOFF_MS = 120;
const POLL_BACKOFF_MAX_MS = 1_500;

function exportError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/**
 * Validate the options object a caller passed to the CLI.
 *
 * Every field except `maxBytes` must be explicit: a missing field is a usage
 * error, never a silent default. Unknown keys are rejected so a typo cannot be
 * ignored.
 *
 * @param {unknown} raw
 * @returns {{ clip: string | null, skin: string | null, format: string,
 *   preset: string, background: string, repeats: number, maxBytes?: number }}
 */
export function parseVideoOptions(raw) {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw exportError("usage", "video options must be a JSON object");
  }
  const unknown = Object.keys(raw).filter((key) => !OPTION_KEYS.has(key));
  if (unknown.length > 0) {
    throw exportError(
      "usage",
      `unknown video option: ${unknown.join(", ")} (the CLI takes the options object, not an MCP action)`,
    );
  }
  const { clip, skin, format, preset, background, repeats, maxBytes } = raw;
  for (const key of ["clip", "skin", "format", "preset", "background", "repeats"]) {
    if (raw[key] === undefined) {
      throw exportError("usage", `video option "${key}" is required`);
    }
  }
  if (clip !== null && typeof clip !== "string") {
    throw exportError("usage", 'video option "clip" must be a string or null');
  }
  if (skin !== null && typeof skin !== "string") {
    throw exportError("usage", 'video option "skin" must be a string or null');
  }
  if (!FORMATS.includes(format)) {
    throw exportError("usage", `video format must be one of ${FORMATS.join(", ")}`);
  }
  if (!PRESETS.includes(preset)) {
    throw exportError("usage", `video preset must be one of ${PRESETS.join(", ")}`);
  }
  const transparent = background === "transparent";
  if (!transparent && !/^#[0-9a-fA-F]{6}$/.test(String(background))) {
    throw exportError(
      "usage",
      'video option "background" must be "#RRGGBB" or "transparent"',
    );
  }
  if (transparent && format === "mp4") {
    throw exportError(
      "usage",
      "a transparent background is not supported for mp4; choose webm or gif",
    );
  }
  if (!Number.isInteger(repeats) || repeats < 1 || repeats > 10) {
    throw exportError("usage", 'video option "repeats" must be an integer 1..10');
  }
  if (maxBytes !== undefined) {
    if (
      !Number.isInteger(maxBytes) ||
      maxBytes < 1 ||
      maxBytes > EXPORT_MAX_BYTES
    ) {
      throw exportError(
        "usage",
        `video option "maxBytes" must be an integer 1..${EXPORT_MAX_BYTES}`,
      );
    }
  }
  const options = { clip, skin, format, preset, background, repeats };
  if (maxBytes !== undefined) options.maxBytes = maxBytes;
  return options;
}

function protocolError(message) {
  return exportError("protocol_error", message);
}

/** Bounded rendering of an untrusted reply field for an error message. */
function show(value) {
  const text = JSON.stringify(value) ?? String(value);
  return text.length > 80 ? `${text.slice(0, 80)}...` : text;
}

function checkId(id) {
  if (typeof id !== "string" || !ID_PATTERN.test(id)) {
    throw protocolError("the export id is not 32 lowercase hex characters");
  }
  return id;
}

function checkProgress(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
    throw protocolError("export progress is not a number between 0 and 1");
  }
  return value;
}

function checkReady(reply, options) {
  const { size, sha256, mime } = reply;
  if (!Number.isInteger(size) || size < 1 || size > EXPORT_MAX_BYTES) {
    throw protocolError(`the export size must be an integer 1..${EXPORT_MAX_BYTES}`);
  }
  if (typeof sha256 !== "string" || !SHA256_PATTERN.test(sha256)) {
    throw protocolError("the export sha256 is not lowercase hex");
  }
  const expectedMime = MIME_BY_FORMAT[options.format];
  if (mime !== expectedMime) {
    throw protocolError(
      `the export mime ${show(mime)} does not match ${options.format}`,
    );
  }
  if (options.maxBytes !== undefined && size > options.maxBytes) {
    throw protocolError(
      `the export is ${size} bytes, above the requested maxBytes ${options.maxBytes}`,
    );
  }
  return { size, sha256, mime };
}

function checkReplyId(reply, id) {
  if (reply.id === undefined) {
    throw protocolError("the reply carries no export id");
  }
  if (reply.id !== id) {
    throw protocolError("the reply is for a different export id");
  }
  return reply;
}

function decodeChunk(reply, id, expectedOffset, expectedBytes) {
  checkReplyId(reply, id);
  if (reply.state !== "chunk") {
    throw protocolError(`unexpected chunk state ${show(reply.state)}`);
  }
  if (reply.offset !== expectedOffset) {
    throw protocolError(
      `chunk offset ${String(reply.offset)} does not continue at ${expectedOffset}`,
    );
  }
  const data = reply.data;
  if (typeof data !== "string" || data.length === 0) {
    throw protocolError("chunk data is not base64 text");
  }
  if (data.length % 4 !== 0 || !BASE64_PATTERN.test(data)) {
    throw protocolError("chunk data is not standard base64");
  }
  const bytes = Buffer.from(data, "base64");
  if (bytes.length !== expectedBytes) {
    throw protocolError(
      `chunk at ${expectedOffset} is ${bytes.length} bytes, expected ${expectedBytes}`,
    );
  }
  // Round-trip guard: Node's decoder ignores stray characters, the contract does not.
  if (bytes.toString("base64") !== data) {
    throw protocolError("chunk data is not canonical base64");
  }
  return bytes;
}

/**
 * Ask the launcher for one tool call and return its JSON text envelope.
 *
 * @param {(args: Record<string, unknown>) => Promise<string>} call
 * @param {Record<string, unknown>} args
 */
async function callJson(call, args) {
  const text = await call(args);
  let envelope;
  try {
    envelope = JSON.parse(text);
  } catch {
    throw protocolError(
      `the export tool did not answer ${String(args.action)} with a JSON envelope`,
    );
  }
  if (envelope === null || typeof envelope !== "object" || Array.isArray(envelope)) {
    throw protocolError("the export tool envelope is not an object");
  }
  return envelope;
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** sha256 of the bytes actually on disk, so the check covers what was written. */
async function hashFile(target) {
  const digest = createHash("sha256");
  const stream = createReadStream(target);
  for await (const piece of stream) digest.update(piece);
  return digest.digest("hex");
}

/**
 * Run one video export and write it to `outPath`.
 *
 * @param {{
 *   call: (args: Record<string, unknown>) => Promise<string>,
 *   options: ReturnType<typeof parseVideoOptions>,
 *   outPath: string,
 *   force?: boolean,
 *   deadlineMs?: number,
 *   now?: () => number,
 *   sleep?: (ms: number) => Promise<void>,
 *   tempPath?: string,
 * }} input
 *
 * `tempPath` pins the temp file (tests, or a caller that wants a fixed name).
 * The file is created with `wx`, so an existing entry is never opened, written
 * or deleted: cleanup only ever removes a temp file this call created.
 * @returns {Promise<{ path: string, bytes: number, sha256: string,
 *   mime: string, format: string, preset: string }>}
 */
export async function exportVideoToFile({
  call,
  options,
  outPath,
  force = false,
  deadlineMs = DEFAULT_POLL_DEADLINE_MS,
  now = Date.now,
  sleep = defaultSleep,
  tempPath = null,
}) {
  const target = path.resolve(outPath);
  const directory = path.dirname(target);
  const stat = await fsp.stat(directory).catch(() => null);
  if (!stat || !stat.isDirectory()) {
    throw exportError("output_unavailable", `output directory does not exist: ${directory}`);
  }
  if (!force && (await pathExists(target))) {
    throw exportError("output_exists", `${target} already exists (use --force to replace it)`);
  }

  const temp =
    tempPath ??
    path.join(
      directory,
      `.${path.basename(target)}.${process.pid}-${randomBytes(6).toString("hex")}.part`,
    );

  // Best-effort teardown of the browser-side buffer. Errors here must not mask
  // the real failure, so they are swallowed after the primary error is known.
  let sessionId = null;
  let ended = false;
  const finish = async () => {
    if (sessionId === null || ended) return;
    ended = true;
    try {
      await callJson(call, { action: "end", id: sessionId });
    } catch {
      // The buffer also dies with the tab; a failed teardown changes nothing.
    }
  };

  let handle = null;
  // The temp file is ours only after `wx` created it; a pre-existing entry at
  // the same path (or any failed create) is never deleted by this function.
  let owned = false;
  try {
    const begin = await callJson(call, { action: "begin", options });
    sessionId = checkId(begin.id);
    if (begin.state !== "running" && begin.state !== "ready") {
      throw protocolError(`unexpected begin state ${show(begin.state)}`);
    }
    if (begin.state === "running") checkProgress(begin.progress);

    const deadline = now() + deadlineMs;
    let ready = begin.state === "ready" ? checkReady(begin, options) : null;
    let delay = POLL_BACKOFF_MS;
    while (ready === null) {
      const reply = await callJson(call, { action: "status", id: sessionId });
      checkReplyId(reply, sessionId);
      if (reply.state === "ready") {
        ready = checkReady(reply, options);
        break;
      }
      if (reply.state !== "running") {
        throw protocolError(`unexpected status state ${show(reply.state)}`);
      }
      checkProgress(reply.progress);
      if (now() >= deadline) {
        throw exportError("export_timeout", "the export did not finish in time");
      }
      await sleep(delay);
      delay = Math.min(POLL_BACKOFF_MAX_MS, Math.round(delay * 1.6));
    }

    handle = await fsp.open(temp, "wx", 0o600);
    owned = true;
    // Collect first, then write once: `writeFile` loops until every byte is on
    // disk, so a short write cannot silently truncate the output. The buffer
    // ceiling is the hard 64 MiB export cap.
    const chunks = [];
    let offset = 0;
    while (offset < ready.size) {
      const reply = await callJson(call, {
        action: "chunk",
        id: sessionId,
        offset,
      });
      const expected = Math.min(EXPORT_CHUNK_BYTES, ready.size - offset);
      const bytes = decodeChunk(reply, sessionId, offset, expected);
      chunks.push(bytes);
      offset += bytes.length;
    }
    if (offset !== ready.size) {
      throw protocolError(`the transfer ended at ${offset} of ${ready.size} bytes`);
    }
    await handle.writeFile(chunks);
    await handle.sync();
    await handle.close();
    handle = null;

    // Verify the file on disk, not the buffers that were meant to reach it.
    const written = await fsp.stat(temp);
    if (written.size !== ready.size) {
      throw protocolError(
        `the written file is ${written.size} bytes, expected ${ready.size}`,
      );
    }
    const sha256 = await hashFile(temp);
    if (sha256 !== ready.sha256) {
      throw exportError(
        "checksum_mismatch",
        `the transfer sha256 ${sha256} does not match the export ${ready.sha256}`,
      );
    }

    await finish();

    if (force) {
      await fsp.rename(temp, target);
    } else {
      // `link` is atomic and refuses an existing destination, unlike `rename`.
      try {
        await fsp.link(temp, target);
      } catch (error) {
        if (error?.code === "EEXIST") {
          throw exportError(
            "output_exists",
            `${target} already exists (use --force to replace it)`,
          );
        }
        throw error;
      }
      await fsp.rm(temp, { force: true });
    }

    return {
      path: target,
      bytes: ready.size,
      sha256,
      mime: ready.mime,
      format: options.format,
      preset: options.preset,
    };
  } finally {
    if (handle) await handle.close().catch(() => {});
    // Only remove a temp file this run created; a failed `wx` must not touch
    // whatever already lived at that path, and the caller keeps its old output.
    if (owned) await fsp.rm(temp, { force: true }).catch(() => {});
    await finish();
  }
}

async function pathExists(target) {
  try {
    await fsp.lstat(target);
    return true;
  } catch {
    return false;
  }
}

/**
 * True when the tool needs the bounded download path instead of a text dump.
 *
 * @param {string} tool
 */
export function isExportTool(tool) {
  return tool === EXPORT_TOOL;
}
