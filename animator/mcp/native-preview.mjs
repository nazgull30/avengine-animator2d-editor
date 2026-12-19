// Standalone native preview: render the private document through a prebuilt
// Rust sidecar without a browser.
//
// This module owns one additive tool, `animator_native_preview`. It mirrors the
// bridge preview's bounded arguments (`times_s` or `frames`, `clip`, `skin`,
// cell size and columns) and its text-plus-PNG result, but renders the exact
// in-memory document the private store holds at the requested revision. The
// `project` argument only locates that document's texture bytes under one
// trusted, host-configured root; it never chooses an executable, a shell or an
// arbitrary file.
//
// The sidecar binary and its allowed asset root come from host configuration,
// not from a tool call:
//
//   AVENGINE_ANIMATOR_NATIVE_PREVIEW       absolute path to the prebuilt binary
//   AVENGINE_ANIMATOR_NATIVE_PREVIEW_ROOT  absolute allowed project root
//   AVENGINE_ANIMATOR_NATIVE_PREVIEW_TIMEOUT_MS  optional, default 20000
//
// A missing binary, missing root, missing adapter or a failed render is an
// explicit `native_preview_unavailable` or `native_preview_failed` envelope.
// There is no fallback to Chromium in a standalone session.

import { spawn } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";

import {
  DEFAULT_NATIVE_PREVIEW_TIMEOUT_MS,
  MAX_NATIVE_PREVIEW_TIMEOUT_MS,
  NATIVE_PREVIEW_BIN_ENV,
  NATIVE_PREVIEW_ROOT_ENV,
  NATIVE_PREVIEW_TIMEOUT_ENV,
  resolveSidecar,
} from "./native-preview-discovery.mjs";

/** The additive standalone tool this module implements. */
export const NATIVE_PREVIEW_TOOL = "animator_native_preview";

// The host configuration keys live with discovery, which owns both the
// explicit override and the search order; they are re-exported here for
// callers that already import them from this module.
export { NATIVE_PREVIEW_BIN_ENV, NATIVE_PREVIEW_ROOT_ENV, NATIVE_PREVIEW_TIMEOUT_ENV };

/** Smallest accepted cell side in pixels. */
export const MIN_CELL_PX = 64;
/** Largest accepted cell side in pixels. */
export const MAX_CELL_PX = 512;
/** Largest accepted number of samples. */
export const MAX_SAMPLES = 12;
/** Largest accepted number of columns. */
export const MAX_COLUMNS = 6;
/** Frames are expressed at this rate, matching the editor timeline. */
export const TIMELINE_FPS = 24;
/** Largest accepted sheet pixel count. */
export const MAX_SHEET_PIXELS = 12 * 512 * 512;
/** Largest accepted sidecar PNG response. */
export const MAX_PNG_BYTES = 32 * 1024 * 1024;
/** Largest accepted sidecar error body. */
const MAX_ERROR_BYTES = 8192;
/** Default render timeout, owned by the discovery module. */
const DEFAULT_TIMEOUT_MS = DEFAULT_NATIVE_PREVIEW_TIMEOUT_MS;
/** Upper bound a host configuration may raise the timeout to. */
const MAX_TIMEOUT_MS = MAX_NATIVE_PREVIEW_TIMEOUT_MS;
/** The exact PNG signature every success must start with. */
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const FAILURE_FIELDS = new Set(["overlays", "bones", "node"]);

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A bounded failure envelope for one tool call. */
function fail(revision, code, message) {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify({
          ok: false,
          ...(Number.isSafeInteger(revision) ? { revision } : {}),
          error: { code, message },
        }),
      },
    ],
    isError: true,
  };
}

/** The text envelope of one successful call followed by the PNG item. */
function succeed(revision, times, png, framing) {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify({
          ok: true,
          revision,
          times_s: times,
          framing: framing ?? "clip",
        }),
      },
      { type: "image", data: png.toString("base64"), mimeType: "image/png" },
    ],
    isError: false,
  };
}

/**
 * Validate one `animator_native_preview` argument object.
 *
 * @param {unknown} args Tool arguments.
 * @returns {{ok: true, request: object}|{ok: false, message: string}}
 */
export function parseNativePreviewArgs(args) {
  if (!isPlainObject(args)) return { ok: false, message: "arguments must be an object" };
  const allowed = [
    "project",
    "clip",
    "skin",
    "times_s",
    "frames",
    "cell_width",
    "cell_height",
    "columns",
    "framing",
  ];
  for (const key of Object.keys(args)) {
    if (FAILURE_FIELDS.has(key)) {
      return {
        ok: false,
        message: `native preview does not render ${key}; use a connected editor session for overlays`,
      };
    }
    if (!allowed.includes(key)) return { ok: false, message: `unknown field ${key}` };
  }
  if (typeof args.project !== "string" || args.project.length === 0 || args.project.length > 256) {
    return { ok: false, message: "project must be a nonempty string of at most 256 characters" };
  }
  if (args.project.includes("\0")) return { ok: false, message: "project may not contain NUL" };
  if (path.isAbsolute(args.project) || /^[A-Za-z]:[\\/]/.test(args.project)) {
    return { ok: false, message: "project must be relative to the configured asset root" };
  }
  for (const key of ["clip", "skin"]) {
    if (args[key] !== undefined && (typeof args[key] !== "string" || args[key].length > 256)) {
      return { ok: false, message: `${key} must be a string of at most 256 characters` };
    }
  }
  if (args.framing !== undefined && args.framing !== "clip" && args.framing !== "document") {
    return { ok: false, message: "framing must be clip or document" };
  }
  if (args.times_s !== undefined && args.frames !== undefined) {
    return { ok: false, message: "pass either times_s or frames, not both" };
  }
  let times;
  if (args.frames !== undefined) {
    if (!Array.isArray(args.frames) || args.frames.length < 1 || args.frames.length > MAX_SAMPLES) {
      return { ok: false, message: `frames must contain 1 to ${MAX_SAMPLES} frames` };
    }
    times = [];
    for (const frame of args.frames) {
      if (
        typeof frame !== "number" ||
        !Number.isInteger(frame) ||
        frame < 0 ||
        frame > 1_000_000
      ) {
        return { ok: false, message: "frames must contain integers 0..1000000" };
      }
      times.push(frame / TIMELINE_FPS);
    }
  } else {
    if (!Array.isArray(args.times_s) || args.times_s.length < 1 || args.times_s.length > MAX_SAMPLES) {
      return { ok: false, message: `times_s must contain 1 to ${MAX_SAMPLES} times` };
    }
    for (const time of args.times_s) {
      if (typeof time !== "number" || !Number.isFinite(time) || time < 0) {
        return { ok: false, message: "times_s must contain finite nonnegative numbers" };
      }
    }
    times = [...args.times_s];
  }
  const cell = (key) => {
    const value = args[key];
    if (value === undefined) return 256;
    if (typeof value !== "number" || !Number.isInteger(value) || value < MIN_CELL_PX || value > MAX_CELL_PX) {
      return `${key} must be an integer ${MIN_CELL_PX}..${MAX_CELL_PX}`;
    }
    return value;
  };
  const cellWidth = cell("cell_width");
  if (typeof cellWidth === "string") return { ok: false, message: cellWidth };
  const cellHeight = cell("cell_height");
  if (typeof cellHeight === "string") return { ok: false, message: cellHeight };
  let columns = Math.min(4, times.length);
  if (args.columns !== undefined) {
    if (
      typeof args.columns !== "number" ||
      !Number.isInteger(args.columns) ||
      args.columns < 1 ||
      args.columns > MAX_COLUMNS
    ) {
      return { ok: false, message: `columns must be an integer 1..${MAX_COLUMNS}` };
    }
    columns = args.columns;
  }
  const rows = Math.ceil(times.length / columns);
  if (columns * cellWidth * rows * cellHeight > MAX_SHEET_PIXELS) {
    return { ok: false, message: `sheet exceeds ${MAX_SHEET_PIXELS} pixels` };
  }
  return {
    ok: true,
    request: {
      project: args.project,
      ...(args.clip !== undefined ? { clip: args.clip } : {}),
      ...(args.skin !== undefined ? { skin: args.skin } : {}),
      times_s: times,
      cell_width: cellWidth,
      cell_height: cellHeight,
      columns,
      ...(args.framing !== undefined ? { framing: args.framing } : {}),
    },
  };
}

/** Resolve the trusted sidecar and allowed root once per call. */
async function configured(env) {
  const found = await resolveSidecar({ env });
  if (!found.ok) {
    throw new NativePreviewError(found.code, found.message);
  }
  const rootValue = env[NATIVE_PREVIEW_ROOT_ENV];
  if (typeof rootValue !== "string" || rootValue.length === 0 || !path.isAbsolute(rootValue)) {
    throw new NativePreviewError(
      "native_preview_unavailable",
      `${NATIVE_PREVIEW_ROOT_ENV} must name an absolute allowed project root`,
    );
  }
  let root;
  try {
    root = await realpath(rootValue);
    if (!(await stat(root)).isDirectory()) throw new Error("not a directory");
  } catch (error) {
    throw new NativePreviewError(
      "native_preview_unavailable",
      `allowed project root is not a readable directory: ${error.message}`,
    );
  }
  const rawTimeout = env[NATIVE_PREVIEW_TIMEOUT_ENV];
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  if (rawTimeout !== undefined && rawTimeout !== "") {
    const parsed = Number(rawTimeout);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_TIMEOUT_MS) {
      throw new NativePreviewError(
        "native_preview_unavailable",
        `${NATIVE_PREVIEW_TIMEOUT_ENV} must be an integer 1..${MAX_TIMEOUT_MS}`,
      );
    }
    timeoutMs = parsed;
  }
  return { bin: found.binary, source: found.source, root, timeoutMs };
}

/** Resolve one relative project folder inside the canonical allowed root. */
async function resolveProject(root, project) {
  const candidate = path.resolve(root, project);
  const relative = path.relative(root, candidate);
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
    if (candidate !== root) {
      throw new NativePreviewError(
        "unsafe_asset",
        "project must stay inside the configured asset root",
      );
    }
  }
  let canonical;
  try {
    canonical = await realpath(candidate);
    if (!(await stat(canonical)).isDirectory()) throw new Error("not a directory");
  } catch (error) {
    throw new NativePreviewError("unsafe_asset", `project is not a readable folder: ${error.message}`);
  }
  const inside = path.relative(root, canonical);
  if (inside.startsWith("..") || path.isAbsolute(inside)) {
    throw new NativePreviewError(
      "unsafe_asset",
      "project resolves outside the configured asset root",
    );
  }
  return canonical;
}

/** One explicit failure that maps to an MCP error code. */
export class NativePreviewError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "NativePreviewError";
    this.code = code;
  }
}

/** Run the sidecar with one request object and return its PNG bytes. */
function runSidecar({ bin, timeoutMs }, body, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, [], {
      stdio: ["pipe", "pipe", "pipe"],
      env,
      shell: false,
      windowsHide: true,
    });
    const stdout = [];
    let stdoutBytes = 0;
    const stderr = [];
    let stderrBytes = 0;
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(
        reject,
        new NativePreviewError(
          "native_preview_failed",
          `native preview exceeded ${timeoutMs} ms`,
        ),
      );
    }, timeoutMs);
    child.on("error", (error) => {
      finish(
        reject,
        new NativePreviewError(
          "native_preview_unavailable",
          `native preview sidecar could not start: ${error.message}`,
        ),
      );
    });
    child.stdout.on("data", (chunk) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > MAX_PNG_BYTES) {
        child.kill("SIGKILL");
        finish(
          reject,
          new NativePreviewError(
            "native_preview_failed",
            `native preview response exceeded ${MAX_PNG_BYTES} bytes`,
          ),
        );
        return;
      }
      stdout.push(chunk);
    });
    child.stderr.on("data", (chunk) => {
      if (stderrBytes >= MAX_ERROR_BYTES) return;
      stderrBytes += chunk.length;
      stderr.push(chunk);
    });
    child.on("close", (code, signal) => {
      const out = Buffer.concat(stdout);
      if (code !== 0) {
        const text = out.toString("utf8").trim() ||
          Buffer.concat(stderr).toString("utf8").trim();
        let codeOut = "native_preview_failed";
        let message = `native preview sidecar exited with ${signal ?? code}`;
        try {
          const parsed = JSON.parse(text);
          if (parsed?.error?.code) codeOut = String(parsed.error.code);
          if (parsed?.error?.message) message = String(parsed.error.message);
        } catch {
          if (text.length > 0) message = `${message}: ${text.slice(0, 400)}`;
        }
        finish(reject, new NativePreviewError(codeOut, message));
        return;
      }
      finish(resolve, out);
    });
    child.stdin.on("error", () => {
      // A sidecar that exits before reading reports through `close`.
    });
    child.stdin.end(JSON.stringify(body));
  });
}

/** Validate the PNG header and its exact sheet dimensions. */
function validatePng(bytes, width, height) {
  if (
    bytes.length < 33 ||
    !bytes.subarray(0, 8).equals(PNG_SIGNATURE) ||
    bytes.toString("ascii", 12, 16) !== "IHDR"
  ) {
    throw new NativePreviewError("native_preview_failed", "native preview returned no PNG");
  }
  const actualWidth = bytes.readUInt32BE(16);
  const actualHeight = bytes.readUInt32BE(20);
  if (actualWidth !== width || actualHeight !== height) {
    throw new NativePreviewError(
      "native_preview_failed",
      `native preview returned ${actualWidth}x${actualHeight}, expected ${width}x${height}`,
    );
  }
}

/**
 * Compose the standalone native preview tool over one document owner.
 *
 * Bridge mode passes through unchanged: the connected editor keeps owning
 * `animator_preview`. In standalone mode the wrapper reads one snapshot, runs
 * the sidecar and returns the shared preview result shape without ever writing
 * the store.
 *
 * @param {{call: Function, close?: Function}} owner Document owner.
 * @param {{mode?: 'standalone'|'bridge', env?: Record<string, string|undefined>}} [options]
 * @returns {{call: Function, close?: Function}}
 */
export function composeNativePreview(owner, { mode = "standalone", env = process.env } = {}) {
  if (owner === null || typeof owner !== "object" || typeof owner.call !== "function") {
    throw new TypeError("composeNativePreview(owner) requires an owner with { call }");
  }
  if (mode === "bridge") return owner;
  let queue = Promise.resolve();

  function serialize(task) {
    const run = queue.then(task, task);
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async function snapshot() {
    const result = await owner.call("animator_inspect", { mode: "snapshot" });
    const item = Array.isArray(result?.content) ? result.content[0] : null;
    if (!item || item.type !== "text" || typeof item.text !== "string") {
      throw new NativePreviewError("internal_error", "animator_inspect returned no snapshot");
    }
    let envelope;
    try {
      envelope = JSON.parse(item.text);
    } catch {
      throw new NativePreviewError("internal_error", "animator_inspect returned invalid JSON");
    }
    if (result?.isError === true || envelope?.ok !== true) {
      const code = typeof envelope?.error?.code === "string" ? envelope.error.code : "not_loaded";
      const message =
        typeof envelope?.error?.message === "string"
          ? envelope.error.message
          : "no document is loaded";
      throw new NativePreviewError(code, message);
    }
    if (!Number.isSafeInteger(envelope.revision) || !isPlainObject(envelope.document)) {
      throw new NativePreviewError(
        "internal_error",
        "animator_inspect returned no document or revision",
      );
    }
    return { revision: envelope.revision, document: envelope.document };
  }

  async function previewCall(args, setRevision) {
    const read = await snapshot();
    setRevision(read.revision);
    const parsed = parseNativePreviewArgs(args ?? {});
    if (!parsed.ok) {
      return fail(read.revision, "invalid_argument", `parse arguments: ${parsed.message}`);
    }
    const config = await configured(env);
    const projectRoot = await resolveProject(config.root, parsed.request.project);
    const body = {
      project_root: projectRoot,
      document: JSON.stringify(read.document),
      ...(parsed.request.clip !== undefined ? { clip: parsed.request.clip } : {}),
      ...(parsed.request.skin !== undefined ? { skin: parsed.request.skin } : {}),
      times_s: parsed.request.times_s,
      cell_width: parsed.request.cell_width,
      cell_height: parsed.request.cell_height,
      columns: parsed.request.columns,
      ...(parsed.request.framing !== undefined ? { framing: parsed.request.framing } : {}),
    };
    const png = await runSidecar(config, body, env);
    const rows = Math.ceil(body.times_s.length / body.columns);
    validatePng(png, body.columns * body.cell_width, rows * body.cell_height);
    return succeed(read.revision, body.times_s, png, parsed.request.framing);
  }

  return {
    async call(name, args) {
      if (name !== NATIVE_PREVIEW_TOOL) return owner.call(name, args);
      return serialize(async () => {
        let revision = 0;
        try {
          return await previewCall(args, (value) => {
            revision = value;
          });
        } catch (error) {
          if (error instanceof NativePreviewError) {
            return fail(revision, error.code, error.message);
          }
          return fail(
            revision,
            "native_preview_failed",
            error instanceof Error ? error.message : String(error),
          );
        }
      });
    },
    ...(typeof owner.close === "function"
      ? { close: (...closeArgs) => owner.close(...closeArgs) }
      : {}),
  };
}
