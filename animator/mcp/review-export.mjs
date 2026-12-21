// Standalone MCP composition for `animator_export_html`.
//
// The tool exports one autonomous interactive live-WASM Review Player HTML
// file. It is standalone-only and writes through the same guarded project root
// as `animator_project`: relative paths only, canonical root containment,
// symlink refusal, explicit overwrite, atomic temporary-sibling publish and
// strict-scoped-editing refusal.
//
// The request boundary accepts `mode: "interactive"` and its alias `"wasm"`;
// every other mode (including `gif`) refuses with `unsupported_mode`. No GIF
// metadata, payload, codec or sidecar is ever produced here. Existing
// `animator_export` JSON/RON behaviour is untouched: this module only reads it
// to snapshot the current document.
//
// The HTML assembly itself is injected (`composeReviewExport(owner, {
// assemble })`) so path guards, snapshot collection, job lifecycle, atomic
// publishing and compact results are implemented and tested independently of
// the shared builder. The default assembler wires to
// `animator/review/core/**` and `animator/review/builder/**`; the expected
// shared asset-loader and camera-provider interfaces are documented in
// `/tmp/arp14-mcp-api.md`.

import { createHash, randomBytes } from "node:crypto";
import { link, open as openFile, readFile, rename, unlink } from "node:fs/promises";
import { basename, dirname, join, posix } from "node:path";

import {
  PROJECT_MAX_FILE_BYTES,
  ProjectError,
  parseProjectPath,
  resolveProjectFile,
  resolveProjectRoot,
  resolveProjectTarget,
} from "./project.mjs";
import { decodeWebp, imageHeader, isWebp } from "./image-alpha.mjs";
import { scopedEditingFromEnv } from "./scope.mjs";
import { ReviewJobError, ReviewJobRegistry, reviewErrorBody } from "./review-jobs.mjs";

/** The additive standalone tool name. */
export const REVIEW_EXPORT_TOOL_NAME = "animator_export_html";

/** Operations the tool serves, in documented order. */
export const REVIEW_EXPORT_OPERATIONS = Object.freeze([
  "capabilities",
  "export",
  "status",
  "cancel",
  "result",
]);

/** Supported review modes after request-boundary normalization. */
export const REVIEW_EXPORT_MODES = Object.freeze(["interactive"]);

const DEFAULT_WAIT_MS = 0;
const MAX_WAIT_MS = 10 * 60 * 1000;
const DEFAULT_PAGE_LIMIT = 50;
const MAX_PAGE_LIMIT = 200;
const BACKGROUND = /^#[0-9a-fA-F]{6}$/;

/** Local stable failure used while parsing and guarding before a job starts. */
class ReviewExportError extends Error {
  constructor(code, message, details = {}) {
    super(message || code);
    this.name = "ReviewExportError";
    this.code = code;
    this.details = details && typeof details === "object" ? details : {};
  }
}

function makeError(code, message, details = {}) {
  return new ReviewExportError(code, message, details);
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sha256Hex(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function fileIdentity(info) {
  if (!info || typeof info.dev !== "number" || typeof info.ino !== "number") return null;
  return `${info.dev}:${info.ino}`;
}

function targetConflictsWithInputs(target, inputs) {
  if (inputs.canonicalPaths.has(target.path)) return true;
  const identity = fileIdentity(target.info);
  return identity !== null && inputs.identities.has(identity);
}

function stripRoot(message, root) {
  if (typeof message !== "string" || typeof root !== "string" || root.length === 0) return message;
  return message.split(root).join(".");
}

function cleanRootError(error, root) {
  if (error instanceof ProjectError) {
    return makeError(error.code, stripRoot(error.message, root), { ...(error.details ?? {}) });
  }
  if (error instanceof Error && typeof error.code === "string") {
    return makeError(error.code, stripRoot(error.message, root), {
      ...(isPlainObject(error.details) ? error.details : {}),
    });
  }
  if (error instanceof Error) {
    return makeError("internal_error", stripRoot(error.message, root), {});
  }
  return makeError("internal_error", stripRoot(String(error), root), {});
}

function cancelledError(message = "The review export was cancelled") {
  return makeError("cancelled", message, {});
}

function throwIfAborted(signal) {
  if (signal?.aborted) {
    const reason = signal.reason;
    if (reason && typeof reason === "object" && typeof reason.code === "string") {
      throw makeError(reason.code, reason.message ?? "The review export was cancelled", {
        ...(isPlainObject(reason.details) ? reason.details : {}),
      });
    }
    throw cancelledError();
  }
}

function textResult(text, isError) {
  return { content: [{ type: "text", text }], isError: isError === true };
}

function successResult(body) {
  return textResult(JSON.stringify({ ok: true, ...body }), false);
}

function failureResult(error, extra = {}) {
  const body = reviewErrorBody(error);
  const { code, message, ...details } = body;
  return textResult(JSON.stringify({ ok: false, ...extra, error: { code, message, ...details } }), true);
}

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

function errorFromEnvelope(body) {
  if (!isPlainObject(body)) return makeError("internal_error", String(body ?? "unknown owner error"));
  const { code, message, ...rest } = body;
  return makeError(
    typeof code === "string" ? code : "internal_error",
    typeof message === "string" ? message : "owner call failed",
    rest,
  );
}

async function callOwner(owner, name, args) {
  const result = await owner.call(name, args);
  const envelope = envelopeOf(result);
  if (envelope === null) {
    throw makeError("internal_error", `${name} returned no JSON envelope`);
  }
  if (result?.isError === true || envelope.ok === false) {
    throw errorFromEnvelope(envelope.error ? envelope.error : envelope);
  }
  return envelope;
}

// ---------------------------------------------------------------------------
// Lazy shared core imports (keep module import inert in scratch trees)
// ---------------------------------------------------------------------------

let corePromise = null;

async function loadCore() {
  if (corePromise === null) {
    corePromise = (async () => {
      const [errors, limits, format, collect] = await Promise.all([
        import("../review/core/errors.mjs"),
        import("../review/core/limits.mjs"),
        import("../review/core/format.mjs"),
        import("../review/builder/collect.mjs"),
      ]);
      return { errors, limits, format, collect };
    })();
  }
  return corePromise;
}

// ---------------------------------------------------------------------------
// Argument parsing
// ---------------------------------------------------------------------------

function requireKeys(value, allowed, path) {
  if (!isPlainObject(value)) {
    throw makeError("invalid_argument", `${path} must be an object`, { path });
  }
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      throw makeError("invalid_argument", `unknown argument ${key}; allowed: ${allowed.join(", ")}`, {
        path: `${path}.${key}`,
      });
    }
  }
  return value;
}

function parseRelativePath(value, pathLabel, limits) {
  if (typeof value !== "string" || value.length === 0) {
    throw makeError("invalid_argument", `${pathLabel} must be a non-empty relative path`, { path: pathLabel });
  }
  let normalized;
  try {
    normalized = parseProjectPath(value);
  } catch (error) {
    if (error instanceof ProjectError) {
      throw makeError(error.code, error.message, { ...(error.details ?? {}), path: pathLabel });
    }
    throw error;
  }
  if (normalized.length > limits.maxPathLength) {
    throw makeError(
      "budget_exceeded",
      `${pathLabel} exceeds the ${limits.maxPathLength} character path budget`,
      { path: pathLabel, maxPathLength: limits.maxPathLength },
    );
  }
  return normalized;
}

function parseClipsSelection(raw, pathLabel) {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) {
    throw makeError("invalid_argument", `${pathLabel} must be an array`, { path: pathLabel });
  }
  if (raw.length === 0) {
    throw makeError("invalid_argument", `${pathLabel} must not be empty; omit it to select all clips`, {
      path: pathLabel,
    });
  }
  return raw.map((entry, index) => {
    const itemPath = `${pathLabel}[${index}]`;
    if (typeof entry === "string") return entry;
    requireKeys(entry, ["id", "label", "holdMs", "looping"], itemPath);
    return { ...entry };
  });
}

function parseCamera(raw, pathLabel) {
  if (raw === undefined || raw === null) return undefined;
  requireKeys(raw, ["scope", "fit", "paddingPx", "explicit"], pathLabel);
  const camera = { ...raw };
  if (raw.explicit !== undefined && raw.explicit !== null) {
    requireKeys(raw.explicit, ["scale", "originPx"], `${pathLabel}.explicit`);
    camera.explicit = { ...raw.explicit };
  }
  return camera;
}

function parseCapture(raw) {
  if (raw === undefined || raw === null) return undefined;
  requireKeys(raw, ["width", "height", "fps", "camera"], "arguments.capture");
  const capture = { ...raw };
  if (raw.camera !== undefined && raw.camera !== null) {
    capture.camera = parseCamera(raw.camera, "arguments.capture.camera");
  }
  return capture;
}

function parsePlayer(raw) {
  if (raw === undefined || raw === null) return undefined;
  requireKeys(raw, ["defaultProject", "defaultClip", "loopDefault", "speeds"], "arguments.player");
  return { ...raw };
}

function normalizeMode(mode) {
  if (mode === undefined || mode === null || mode === "") return "interactive";
  if (mode === "interactive" || mode === "wasm") return "interactive";
  throw makeError("unsupported_mode", `Unsupported review mode: ${String(mode)}. Only live WASM (interactive) is supported`, {
    mode,
  });
}

function parseWaitMs(raw) {
  if (raw === undefined || raw === null) return DEFAULT_WAIT_MS;
  if (!Number.isSafeInteger(raw) || raw < 0 || raw > MAX_WAIT_MS) {
    throw makeError("invalid_argument", `wait_ms must be an integer in 0..=${MAX_WAIT_MS}`, {
      path: "arguments.wait_ms",
    });
  }
  return raw;
}

function parseJobId(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 128) {
    throw makeError("invalid_argument", "job_id must be a non-empty string", { path: "arguments.job_id" });
  }
  return value;
}

function parsePageInteger(value, pathLabel, { min, max, fallback }) {
  if (value === undefined || value === null) return fallback;
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw makeError("invalid_argument", `${pathLabel} must be an integer in ${min}..=${max}`, {
      path: pathLabel,
    });
  }
  return value;
}

function parseExportArgs(args, limits) {
  requireKeys(
    args,
    [
      "operation",
      "source",
      "clips",
      "projects",
      "mode",
      "title",
      "language",
      "background",
      "capture",
      "player",
      "base_revision",
      "output",
      "overwrite",
      "wait_ms",
    ],
    "arguments",
  );
  const mode = normalizeMode(args.mode);
  const source = args.source;
  if (source !== "current" && source !== "projects") {
    throw makeError("invalid_argument", 'source must be "current" or "projects"', {
      path: "arguments.source",
    });
  }
  const output = parseRelativePath(args.output, "arguments.output", limits);
  if (args.overwrite !== undefined && typeof args.overwrite !== "boolean") {
    throw makeError("invalid_argument", "overwrite must be a boolean", { path: "arguments.overwrite" });
  }
  const overwrite = args.overwrite === true;
  const waitMs = parseWaitMs(args.wait_ms);
  if (args.title !== undefined && typeof args.title !== "string") {
    throw makeError("invalid_argument", "title must be a string", { path: "arguments.title" });
  }
  if (args.language !== undefined && typeof args.language !== "string") {
    throw makeError("invalid_argument", "language must be a string", { path: "arguments.language" });
  }
  if (
    args.background !== undefined &&
    (typeof args.background !== "string" || !BACKGROUND.test(args.background))
  ) {
    throw makeError("invalid_argument", "background must be #RRGGBB", { path: "arguments.background" });
  }
  const capture = parseCapture(args.capture);
  const player = parsePlayer(args.player);

  const inputs = [];
  let baseRevision;
  let parsedProjects = null;
  let parsedClips;
  if (source === "current") {
    if (args.projects !== undefined && args.projects !== null) {
      throw makeError("invalid_argument", "projects is only valid with source projects", {
        path: "arguments.projects",
      });
    }
    if (!Number.isSafeInteger(args.base_revision) || args.base_revision < 0) {
      throw makeError("invalid_argument", "base_revision is required for the current document", {
        path: "arguments.base_revision",
      });
    }
    baseRevision = args.base_revision;
    parsedClips = parseClipsSelection(args.clips, "arguments.clips");
    const input = { source: "current", baseRevision };
    if (parsedClips !== undefined) input.clips = parsedClips;
    inputs.push(input);
  } else {
    if (args.clips !== undefined && args.clips !== null) {
      throw makeError("invalid_argument", "clips is only valid with source current; select clips per project entry", {
        path: "arguments.clips",
      });
    }
    if (args.base_revision !== undefined && args.base_revision !== null) {
      throw makeError("invalid_argument", "base_revision is only valid with source current", {
        path: "arguments.base_revision",
      });
    }
    if (!Array.isArray(args.projects) || args.projects.length === 0) {
      throw makeError("invalid_argument", "projects must be a non-empty array for source projects", {
        path: "arguments.projects",
      });
    }
    parsedProjects = args.projects.map((entry, index) => {
      const itemPath = `arguments.projects[${index}]`;
      requireKeys(entry, ["path", "id", "name", "clips"], itemPath);
      const path = parseRelativePath(entry.path, `${itemPath}.path`, limits);
      const project = { path };
      if (entry.id !== undefined && entry.id !== null) project.id = entry.id;
      if (entry.name !== undefined && entry.name !== null) project.name = entry.name;
      const clips = parseClipsSelection(entry.clips, `${itemPath}.clips`);
      if (clips !== undefined) project.clips = clips;
      const input = { source: "project", path };
      if (project.id !== undefined) input.id = project.id;
      if (project.name !== undefined) input.name = project.name;
      if (project.clips !== undefined) input.clips = project.clips;
      inputs.push(input);
      return project;
    });
  }

  const reviewRequest = { mode, inputs, output: { path: output, overwrite } };
  if (args.title !== undefined) reviewRequest.title = args.title;
  if (args.language !== undefined) reviewRequest.language = args.language;
  if (args.background !== undefined) reviewRequest.background = args.background;
  if (capture !== undefined) reviewRequest.capture = capture;
  if (player !== undefined) reviewRequest.player = player;

  return {
    operation: "export",
    source,
    mode,
    title: args.title,
    language: args.language,
    background: args.background,
    capture,
    player,
    baseRevision,
    clips: parsedClips,
    projects: parsedProjects,
    output,
    overwrite,
    waitMs,
    reviewRequest,
  };
}

function parseReviewArgs(args, limits) {
  if (!isPlainObject(args)) {
    throw makeError("invalid_argument", "arguments must be an object");
  }
  const operation = args.operation;
  if (typeof operation !== "string" || !REVIEW_EXPORT_OPERATIONS.includes(operation)) {
    throw makeError(
      "invalid_argument",
      `operation must be one of ${REVIEW_EXPORT_OPERATIONS.join(", ")}`,
      { path: "arguments.operation" },
    );
  }
  if (operation === "capabilities") {
    requireKeys(args, ["operation"], "arguments");
    return { operation };
  }
  if (operation === "status") {
    requireKeys(args, ["operation", "job_id", "wait_ms"], "arguments");
    return { operation, jobId: parseJobId(args.job_id), waitMs: parseWaitMs(args.wait_ms) };
  }
  if (operation === "cancel") {
    requireKeys(args, ["operation", "job_id"], "arguments");
    return { operation, jobId: parseJobId(args.job_id) };
  }
  if (operation === "result") {
    requireKeys(args, ["operation", "job_id", "cursor", "limit"], "arguments");
    return {
      operation,
      jobId: parseJobId(args.job_id),
      cursor: parsePageInteger(args.cursor, "arguments.cursor", {
        min: 0,
        max: Number.MAX_SAFE_INTEGER,
        fallback: 0,
      }),
      limit: parsePageInteger(args.limit, "arguments.limit", {
        min: 1,
        max: MAX_PAGE_LIMIT,
        fallback: DEFAULT_PAGE_LIMIT,
      }),
    };
  }
  return parseExportArgs(args, limits);
}

// ---------------------------------------------------------------------------
// Snapshot collection (never mutates the owner document)
// ---------------------------------------------------------------------------

function documentVersionOf(document) {
  const raw = document?.schema_version;
  return Number.isSafeInteger(raw) && raw >= 0 ? raw : 0;
}

function extractClips(document) {
  const rawClips = Array.isArray(document?.clips) ? document.clips : [];
  const seen = new Set();
  const clips = [];
  for (const clip of rawClips) {
    if (!isPlainObject(clip) || typeof clip.id !== "string" || clip.id.length === 0) continue;
    if (seen.has(clip.id)) continue;
    seen.add(clip.id);
    const durationS = typeof clip.duration_s === "number" && Number.isFinite(clip.duration_s) ? clip.duration_s : 0;
    const durationMs = Math.max(0, Math.round(durationS * 1000));
    const animationArrays = [
      "transform_tracks",
      "attachment_tracks",
      "draw_order_tracks",
      "influence_tracks",
      "mesh_deform_tracks",
      "color_tracks",
      "path_tracks",
      "events",
    ];
    const hasTracks =
      animationArrays.some((key) => Array.isArray(clip[key]) && clip[key].length > 0) ||
      (clip.time_map !== undefined && clip.time_map !== null);
    clips.push({
      id: clip.id,
      label: typeof clip.name === "string" && clip.name.length > 0 ? clip.name : clip.id,
      durationMs,
      holdMs: 0,
      looping: clip.looping === true,
      still: !hasTracks,
    });
  }
  return clips;
}

function textureDeclarations(document) {
  const raw = document?.textures;
  if (!isPlainObject(raw)) return [];
  return Object.entries(raw);
}

function enforceHtmlLowerBound(budget, limits) {
  const estimatedBytes = budget.documentBytes + budget.textureBytes;
  const htmlEstimatedBytes = Math.ceil(estimatedBytes / 3) * 4 + 128 * 1024;
  if (estimatedBytes > limits.maxHtmlBytes || htmlEstimatedBytes > limits.maxHtmlBytes) {
    throw makeError(
      "budget_exceeded",
      "Estimated interactive HTML exceeds the HTML byte budget",
      { estimatedBytes, htmlEstimatedBytes, maxHtmlBytes: limits.maxHtmlBytes },
    );
  }
}

function enforceClipBudget(budget, input, clips, limits) {
  const count = Array.isArray(input.clips) ? input.clips.length : clips.length;
  budget.clipCount += count;
  if (budget.clipCount > limits.maxTotalClips) {
    throw makeError(
      "budget_exceeded",
      "Request exceeds the clip budget",
      { projectId: input.id, totalClips: budget.clipCount, maxTotalClips: limits.maxTotalClips },
    );
  }
}

async function collectTextures({ document, basePath, projectId, root, limits, signal, budget }) {
  const entries = textureDeclarations(document);
  const textures = [];
  const canonicalPaths = new Set();
  const identities = new Set();
  const directory = basePath ? posix.dirname(basePath) : "";
  const base = directory === "." ? "" : directory;
  for (const [asset, value] of entries) {
    throwIfAborted(signal);
    if (typeof value !== "string" || value.length === 0) {
      throw makeError("invalid_argument", `Texture "${asset}" in project "${projectId}" has no relative path`, {
        projectId,
        asset,
      });
    }
    if (!basePath) {
      throw makeError(
        "missing_texture",
        `Texture "${asset}" cannot be resolved for project "${projectId}" because the document is not bound to a project folder`,
        { projectId, asset },
      );
    }
    const combined = base === "" ? value : `${base}/${value}`;
    let relative;
    try {
      relative = parseRelativePath(combined, `textures.${asset}`, limits);
    } catch (error) {
      if (error instanceof Error && typeof error.code === "string") {
        throw makeError(error.code, stripRoot(error.message, root), {
          ...(isPlainObject(error.details) ? error.details : {}),
          projectId,
          asset,
          path: typeof value === "string" && !value.startsWith("/") && !value.includes("..") ? value : undefined,
        });
      }
      throw error;
    }
    let file;
    try {
      file = await resolveProjectFile(root, relative);
    } catch (error) {
      if (error instanceof ProjectError && error.code === "file_not_found") {
        throw makeError("missing_texture", `Texture "${asset}" is missing in project "${projectId}"`, {
          projectId,
          asset,
          path: relative,
        });
      }
      const cleaned = cleanRootError(error, root);
      throw makeError(cleaned.code, cleaned.message, { ...cleaned.details, projectId, asset });
    }
    if (file.info.size > limits.maxTextureBytes) {
      throw makeError(
        "budget_exceeded",
        `Texture "${asset}" in project "${projectId}" exceeds the texture byte budget`,
        {
          projectId,
          asset,
          bytes: file.info.size,
          maxTextureBytes: limits.maxTextureBytes,
        },
      );
    }
    if (budget.textureBytes + file.info.size > limits.maxTotalTextureBytes) {
      throw makeError("budget_exceeded", "Total texture bytes exceed the budget", {
        projectId,
        asset,
        totalTextureBytes: budget.textureBytes + file.info.size,
        maxTotalTextureBytes: limits.maxTotalTextureBytes,
      });
    }
    let bytes;
    try {
      bytes = await readFile(file.path);
    } catch (error) {
      throw makeError("missing_texture", `Texture "${asset}" could not be read in project "${projectId}"`, {
        projectId,
        asset,
        path: relative,
      });
    }
    throwIfAborted(signal);
    if (bytes.length > limits.maxTextureBytes) {
      throw makeError(
        "budget_exceeded",
        `Texture "${asset}" in project "${projectId}" exceeds the texture byte budget`,
        {
          projectId,
          asset,
          bytes: bytes.length,
          maxTextureBytes: limits.maxTextureBytes,
        },
      );
    }
    if (budget.textureBytes + bytes.length > limits.maxTotalTextureBytes) {
      throw makeError("budget_exceeded", "Total texture bytes exceed the budget", {
        projectId,
        asset,
        totalTextureBytes: budget.textureBytes + bytes.length,
        maxTotalTextureBytes: limits.maxTotalTextureBytes,
      });
    }
    budget.textureBytes += bytes.length;
    enforceHtmlLowerBound(budget, limits);
    let header;
    try {
      if (isWebp(bytes)) {
        const decoded = decodeWebp(bytes);
        header = { format: "webp", width: decoded.width, height: decoded.height };
      } else {
        header = imageHeader(bytes);
      }
    } catch {
      throw makeError("decode_error", `Texture "${asset}" in project "${projectId}" is not a valid PNG or WebP image`, {
        projectId,
        asset,
        path: relative,
      });
    }
    if (header.format !== "png" && header.format !== "webp") {
      throw makeError("decode_error", `Texture "${asset}" in project "${projectId}" is not a valid PNG or WebP image`, {
        projectId,
        asset,
        path: relative,
      });
    }
    if (header.width > limits.maxTextureSide || header.height > limits.maxTextureSide) {
      throw makeError(
        "budget_exceeded",
        `Texture "${asset}" in project "${projectId}" exceeds the texture side budget`,
        {
          projectId,
          asset,
          width: header.width,
          height: header.height,
          maxTextureSide: limits.maxTextureSide,
        },
      );
    }
    canonicalPaths.add(file.path);
    const identity = fileIdentity(file.info);
    if (identity !== null) identities.add(identity);
    textures.push({
      asset,
      mime: header.format === "webp" ? "image/webp" : "image/png",
      bytes: new Uint8Array(bytes),
      width: header.width,
      height: header.height,
    });
  }
  return { textures, canonicalPaths, identities };
}

async function resolveProjectDocumentPath(root, requested) {
  try {
    return await resolveProjectFile(root, requested);
  } catch (error) {
    if (error instanceof ProjectError && error.code === "not_a_file") {
      for (const name of ["animator.ron", "animator.json"]) {
        let candidate;
        try {
          candidate = parseProjectPath(`${requested}/${name}`);
        } catch {
          continue;
        }
        try {
          return await resolveProjectFile(root, candidate);
        } catch (candidateError) {
          if (candidateError instanceof ProjectError && candidateError.code === "file_not_found") continue;
          throw candidateError;
        }
      }
      throw new ProjectError("file_not_found", `no animator.ron or animator.json inside ${requested}`, {
        path: "path",
      });
    }
    throw error;
  }
}

async function parseProjectDocument(format, text, relative) {
  let createScratchAnimator;
  try {
    ({ createScratchAnimator } = await import("./standalone.mjs"));
  } catch {
    throw makeError("invalid_argument", `could not load the document parser for ${relative}`);
  }
  const animator = await createScratchAnimator();
  try {
    let raw;
    try {
      raw = format === "json" ? animator.load_json(text) : animator.load_ron(text);
    } catch {
      throw makeError("invalid_argument", `${relative} could not be parsed as ${format}`);
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw makeError("invalid_argument", `${relative} could not be parsed as ${format}`);
    }
    if (!isPlainObject(parsed) || parsed.ok !== true) {
      const detail =
        isPlainObject(parsed?.error) && typeof parsed.error.message === "string"
          ? parsed.error.message
          : "invalid document";
      throw makeError("invalid_argument", `${relative} could not be parsed: ${detail}`);
    }
    const snapshot = JSON.parse(animator.snapshot_json());
    if (!isPlainObject(snapshot?.document)) {
      throw makeError("invalid_argument", `${relative} produced no document snapshot`);
    }
    return snapshot.document;
  } finally {
    if (typeof animator.free === "function") {
      try {
        animator.free();
      } catch {
        // The document was already released; ignore a repeated free.
      }
    }
  }
}

function staleRevisionError(expected, actual) {
  return makeError(
    "stale_revision",
    `base_revision ${expected} does not match current revision ${actual}`,
    { expected, actual },
  );
}

async function collectCurrentProject({ owner, input, root, limits, signal, budget }) {
  throwIfAborted(signal);
  let snapshot;
  try {
    snapshot = await callOwner(owner, "animator_inspect", { mode: "snapshot" });
  } catch (error) {
    if (error instanceof Error && (error.code === "not_loaded" || /no document/i.test(error.message))) {
      throw makeError(
        "invalid_argument",
        "No document is loaded; open a project or load document content before exporting the current snapshot",
        {},
      );
    }
    throw error;
  }
  const currentRevision = snapshot.revision;
  if (!Number.isSafeInteger(currentRevision)) {
    throw makeError("internal_error", "animator_inspect returned no revision");
  }
  if (currentRevision !== input.baseRevision) {
    throw staleRevisionError(input.baseRevision, currentRevision);
  }
  if (!isPlainObject(snapshot.document)) {
    throw makeError("invalid_argument", "animator_inspect returned no current document");
  }
  throwIfAborted(signal);
  let exported;
  try {
    exported = await callOwner(owner, "animator_export", { format: "json" });
  } catch (error) {
    throw error;
  }
  const exportRevision = Number.isSafeInteger(exported.revision) ? exported.revision : currentRevision;
  if (exportRevision !== input.baseRevision) {
    throw staleRevisionError(input.baseRevision, exportRevision);
  }
  if (typeof exported.document !== "string" || exported.document.length === 0) {
    throw makeError("internal_error", "animator_export returned no document text");
  }
  const documentText = exported.document;
  const document = snapshot.document;
  let boundPath = null;
  let boundCanonicalPath = null;
  let boundIdentity = null;
  let contextResult;
  try {
    contextResult = await owner.call("animator_project", { operation: "context" });
  } catch (error) {
    throw cleanRootError(error, root);
  }
  const contextEnvelope = envelopeOf(contextResult);
  if (contextResult?.isError === true || contextEnvelope === null || contextEnvelope.ok !== true) {
    const errorBody = isPlainObject(contextEnvelope?.error) ? contextEnvelope.error : contextEnvelope;
    const error = errorFromEnvelope(
      errorBody ?? { code: "internal_error", message: "animator_project context failed" },
    );
    throw cleanRootError(error, root);
  }
  const boundRelative = typeof contextEnvelope.path === "string" ? contextEnvelope.path : null;
  if (boundRelative !== null && boundRelative.length > 0) {
    boundPath = parseProjectPath(boundRelative);
    try {
      const boundFile = await resolveProjectFile(root, boundPath);
      boundCanonicalPath = boundFile.path;
      boundIdentity = fileIdentity(boundFile.info);
    } catch (error) {
      if (error instanceof ProjectError && error.code === "file_not_found") {
        try {
          const boundTarget = await resolveProjectTarget(root, boundPath);
          boundCanonicalPath = boundTarget.path;
        } catch (targetError) {
          if (!(targetError instanceof ProjectError && targetError.code === "file_not_found")) {
            throw cleanRootError(targetError, root);
          }
        }
      } else {
        throw cleanRootError(error, root);
      }
    }
  }
  budget.documentBytes += new TextEncoder().encode(documentText).length;
  enforceHtmlLowerBound(budget, limits);
  const clips = extractClips(document);
  enforceClipBudget(budget, input, clips, limits);
  const { textures, canonicalPaths, identities } = await collectTextures({
    document,
    basePath: boundPath,
    projectId: input.id,
    root,
    limits,
    signal,
    budget,
  });
  if (boundCanonicalPath !== null) canonicalPaths.add(boundCanonicalPath);
  if (boundIdentity !== null) identities.add(boundIdentity);
  return {
    id: input.id,
    name: input.name ?? (typeof document.name === "string" && document.name.length > 0 ? document.name : input.id),
    source: {
      kind: "editor-current",
      path: null,
      revision: input.baseRevision,
      format: "json",
      version: documentVersionOf(document),
      sha256: sha256Hex(new TextEncoder().encode(documentText)),
    },
    document: { format: "json", text: documentText },
    textures,
    clips,
    canonicalPaths,
    identities,
  };
}

async function collectProjectFile({ input, root, limits, signal, budget }) {
  throwIfAborted(signal);
  let file;
  try {
    file = await resolveProjectDocumentPath(root, input.path);
  } catch (error) {
    throw cleanRootError(error, root);
  }
  if (file.info.size > PROJECT_MAX_FILE_BYTES) {
    throw makeError(
      "budget_exceeded",
      `${file.relative} is ${file.info.size} bytes, above the ${PROJECT_MAX_FILE_BYTES} byte project file bound`,
      { path: file.relative, bytes: file.info.size, maxBytes: PROJECT_MAX_FILE_BYTES },
    );
  }
  let bytes;
  try {
    bytes = await readFile(file.path);
  } catch {
    throw makeError("file_not_found", `${file.relative} could not be read`, { path: file.relative });
  }
  throwIfAborted(signal);
  if (bytes.length > PROJECT_MAX_FILE_BYTES) {
    throw makeError(
      "budget_exceeded",
      `${file.relative} is ${bytes.length} bytes, above the ${PROJECT_MAX_FILE_BYTES} byte project file bound`,
      { path: file.relative, bytes: bytes.length, maxBytes: PROJECT_MAX_FILE_BYTES },
    );
  }
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw makeError("decode_error", `${file.relative} is not UTF-8 text`, { path: file.relative });
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const lower = file.relative.toLowerCase();
  const format =
    lower.endsWith(".json") || (!lower.endsWith(".ron") && text.trimStart().startsWith("{"))
      ? "json"
      : "ron";
  budget.documentBytes += new TextEncoder().encode(text).length;
  enforceHtmlLowerBound(budget, limits);
  const document = await parseProjectDocument(format, text, file.relative);
  const clips = extractClips(document);
  enforceClipBudget(budget, input, clips, limits);
  const directory = posix.dirname(file.relative);
  const basePath = directory === "." ? file.relative : `${directory}/animator.ron`;
  const { textures, canonicalPaths, identities } = await collectTextures({
    document,
    basePath,
    projectId: input.id,
    root,
    limits,
    signal,
    budget,
  });
  canonicalPaths.add(file.path);
  const documentIdentity = fileIdentity(file.info);
  if (documentIdentity !== null) identities.add(documentIdentity);
  const fallbackName = basename(file.relative).replace(/\.(ron|json)$/i, "");
  return {
    id: input.id,
    name: input.name ?? (typeof document.name === "string" && document.name.length > 0 ? document.name : fallbackName),
    source: {
      kind: "mcp-project",
      path: file.relative,
      revision: 0,
      format,
      version: documentVersionOf(document),
      sha256: sha256Hex(new TextEncoder().encode(text)),
    },
    document: { format, text },
    textures,
    clips,
    canonicalPaths,
    identities,
  };
}

async function collectFacts({ owner, plan, root, limits, signal, progress }) {
  const projects = [];
  const canonicalPaths = new Set();
  const identities = new Set();
  const budget = { textureBytes: 0, documentBytes: 0, clipCount: 0 };
  const total = plan.inputs.length;
  for (let index = 0; index < plan.inputs.length; index += 1) {
    throwIfAborted(signal);
    const input = plan.inputs[index];
    progress({
      phase: "collect",
      projectIndex: index,
      projectCount: total,
      fraction: 0.02 + (0.08 * index) / Math.max(1, total),
    });
    const collected =
      input.source === "current"
        ? await collectCurrentProject({ owner, input, root, limits, signal, budget })
        : await collectProjectFile({ input, root, limits, signal, budget });
    for (const path of collected.canonicalPaths) canonicalPaths.add(path);
    for (const identity of collected.identities) identities.add(identity);
    delete collected.canonicalPaths;
    delete collected.identities;
    projects.push(collected);
  }
  progress({
    phase: "collect",
    projectIndex: total,
    projectCount: total,
    fraction: 0.1,
  });
  return { projects, canonicalPaths, identities };
}

// ---------------------------------------------------------------------------
// Default shared assembly (injected in tests)
// ---------------------------------------------------------------------------

function validateCameraMap(cameras, projects) {
  if (!isPlainObject(cameras)) {
    throw makeError("render_failed", "The camera provider returned no camera map");
  }
  const map = {};
  for (const project of projects) {
    const entry = cameras[project.id];
    if (!isPlainObject(entry)) {
      throw makeError("render_failed", `The camera provider returned no cameras for project ${project.id}`, {
        projectId: project.id,
      });
    }
    map[project.id] = {};
    for (const clip of project.clips) {
      const camera = entry[clip.id];
      if (
        !isPlainObject(camera) ||
        typeof camera.scale !== "number" ||
        !Number.isFinite(camera.scale) ||
        camera.scale <= 0 ||
        !Array.isArray(camera.originPx) ||
        camera.originPx.length !== 2 ||
        !camera.originPx.every((value) => typeof value === "number" && Number.isFinite(value))
      ) {
        throw makeError(
          "render_failed",
          `The camera provider returned no valid camera for project ${project.id} clip ${clip.id}`,
          { projectId: project.id, clipId: clip.id },
        );
      }
      map[project.id][clip.id] = { scale: camera.scale, originPx: [camera.originPx[0], camera.originPx[1]] };
    }
  }
  return map;
}

function explicitCameraMap(plan, projects) {
  const explicit = plan.capture.camera.explicit;
  if (!explicit) {
    throw makeError("invalid_argument", "capture.camera.explicit is required when fit is explicit");
  }
  const map = {};
  for (const project of projects) {
    map[project.id] = {};
    for (const clip of project.clips) {
      map[project.id][clip.id] = {
        scale: explicit.scale,
        originPx: [explicit.originPx[0], explicit.originPx[1]],
      };
    }
  }
  return map;
}

async function loadSharedAssets({ env, limits, assets }) {
  if (typeof assets === "function") return assets({ env, limits });
  if (isPlainObject(assets)) return assets;
  let module;
  try {
    module = await import("../review/builder/assets.node.mjs");
  } catch {
    throw makeError(
      "wasm_package_unavailable",
      "The shared review asset loader is unavailable; the Review Player WASM package could not be loaded",
      {},
    );
  }
  if (typeof module.loadReviewAssets !== "function") {
    throw makeError(
      "wasm_package_unavailable",
      "The shared review asset loader does not export loadReviewAssets",
      {},
    );
  }
  return module.loadReviewAssets({ env, limits });
}

async function computeCamerasWithShared({ plan, facts, projects, owner, signal, progress, camera }) {
  if (plan.capture.camera.fit === "explicit") {
    return explicitCameraMap(plan, projects);
  }
  let provider = null;
  if (typeof camera === "function") {
    provider = camera;
  } else {
    let module;
    try {
      module = await import("../review/builder/camera.node.mjs");
    } catch {
      throw makeError(
        "render_unavailable",
        "The shared review camera provider is unavailable; use fit explicit or install the shared camera module",
        {},
      );
    }
    if (typeof module.computeReviewCameras !== "function") {
      throw makeError(
        "render_unavailable",
        "The shared review camera provider does not export computeReviewCameras",
        {},
      );
    }
    provider = module.computeReviewCameras;
  }
  progress({ phase: "camera", fraction: 0.15 });
  const cameras = await provider({ plan, facts, projects, owner, signal, progress });
  throwIfAborted(signal);
  return cameras;
}

const REQUIRED_RUNTIME_PACKAGE_IDS = Object.freeze(["adapter", "render-webgl2"]);
const HARDLINK_UNSUPPORTED_CODES = new Set([
  "ENOTSUP",
  "EOPNOTSUPP",
  "EPERM",
  "EXDEV",
  "ENOSYS",
]);

let wasmValidatorPromise = null;

async function loadWasmValidator() {
  if (wasmValidatorPromise === null) {
    wasmValidatorPromise = import("../review/builder/assets.mjs").then(
      (module) => {
        if (typeof module.validateRuntimeWasmBytes !== "function") {
          throw new Error("validateRuntimeWasmBytes is missing");
        }
        return module.validateRuntimeWasmBytes;
      },
      () => {
        wasmValidatorPromise = null;
        throw makeError(
          "wasm_package_unavailable",
          "The shared WASM runtime validator is unavailable",
          {},
        );
      },
    );
  }
  return wasmValidatorPromise;
}

async function validateRuntimePackages(runtime) {
  if (!isPlainObject(runtime) || !Array.isArray(runtime.packages) || runtime.packages.length === 0) {
    throw makeError("wasm_package_unavailable", "The shared review asset loader returned no WASM runtime packages", {});
  }
  const validateWasmBytes = await loadWasmValidator();
  const ids = new Set();
  let bytes = 0;
  for (const pkg of runtime.packages) {
    if (!isPlainObject(pkg) || typeof pkg.id !== "string" || pkg.id.length === 0) {
      throw makeError("wasm_package_unavailable", "A WASM runtime package has no id", {});
    }
    if (ids.has(pkg.id)) {
      throw makeError("wasm_package_unavailable", `The WASM runtime package ${pkg.id} is duplicated`, {
        packageId: pkg.id,
      });
    }
    ids.add(pkg.id);
    if (!(pkg.bytes instanceof Uint8Array) || pkg.bytes.length === 0) {
      throw makeError("wasm_package_unavailable", `Runtime package ${pkg.id} has no bytes`, {
        packageId: pkg.id,
      });
    }
    try {
      validateWasmBytes(pkg.bytes, pkg.id);
    } catch {
      throw makeError(
        "wasm_package_unavailable",
        `Runtime package ${pkg.id} is not a valid WebAssembly module`,
        { packageId: pkg.id },
      );
    }
    bytes += pkg.bytes.length;
  }
  for (const id of REQUIRED_RUNTIME_PACKAGE_IDS) {
    if (!ids.has(id)) {
      throw makeError(
        "wasm_package_unavailable",
        `The shared review asset loader did not provide the required ${id} runtime package`,
        { packageId: id },
      );
    }
  }
  if (runtime.glue !== undefined && runtime.glue !== null) {
    if (
      !isPlainObject(runtime.glue) ||
      !(runtime.glue.bytes instanceof Uint8Array) ||
      runtime.glue.bytes.length === 0
    ) {
      throw makeError(
        "wasm_package_unavailable",
        "The shared review asset loader returned no runtime glue bytes",
        {},
      );
    }
    bytes += runtime.glue.bytes.length;
  }
  return bytes;
}

async function defaultAssemble(input, context) {
  const { plan, facts, limits, signal, progress } = input;
  const { env, owner, assets, camera } = context;
  throwIfAborted(signal);
  const [core, manifest, assembler] = await Promise.all([
    loadCore(),
    import("../review/builder/manifest.mjs"),
    import("../review/builder/assemble-html.mjs"),
  ]);
  throwIfAborted(signal);
  const resolved = core.collect.resolveReviewProjects(plan, facts, { limits });

  progress({ phase: "assets", fraction: 0.15 });
  const loadedAssets = await loadSharedAssets({ env, limits, assets });
  throwIfAborted(signal);
  const runtime = isPlainObject(loadedAssets?.runtime) ? loadedAssets.runtime : null;
  const runtimeBytes = await validateRuntimePackages(runtime);

  const estimated = core.collect.estimateReview(plan, facts, { limits, runtimeBytes });
  throwIfAborted(signal);

  const cameraMap = await computeCamerasWithShared({
    plan,
    facts,
    projects: resolved,
    owner,
    signal,
    progress,
    camera,
  });
  throwIfAborted(signal);
  const validatedCameras = validateCameraMap(cameraMap, resolved);
  const projectsWithCameras = resolved.map((project) => ({
    ...project,
    clips: project.clips.map((clip) => ({
      ...clip,
      camera: validatedCameras[project.id][clip.id],
    })),
  }));

  progress({ phase: "build", fraction: 0.5 });
  const built = manifest.buildReviewDeck({
    plan,
    projects: projectsWithCameras,
    runtime,
    warnings: estimated.warnings,
    limits,
  });
  throwIfAborted(signal);
  progress({ phase: "assemble", fraction: 0.75 });
  const html = assembler.assembleReviewHtml({
    deck: built.deck,
    payloads: built.payloads,
    assets: {
      shell: loadedAssets.shell,
      style: loadedAssets.style,
      scripts: loadedAssets.scripts,
      runtimeGlue: loadedAssets.runtimeGlue,
    },
    limits,
  });
  throwIfAborted(signal);
  return { bytes: html.bytes, summary: built.summary };
}

async function defaultCapabilities({ env, limits, assets }) {
  const runtime = {
    profile: "webgpu-then-webgl2",
    webgl2Required: true,
    packages: [],
    glue: null,
    available: false,
  };
  try {
    const loaded = await loadSharedAssets({ env, limits, assets });
    const loadedRuntime = isPlainObject(loaded?.runtime) ? loaded.runtime : null;
    await validateRuntimePackages(loadedRuntime);
    runtime.available = true;
    runtime.packages = loadedRuntime.packages.map((pkg) => ({
      id: pkg.id,
      bytes: pkg.bytes.length,
      sha256: sha256Hex(pkg.bytes),
    }));
    if (loadedRuntime.glue && loadedRuntime.glue.bytes instanceof Uint8Array) {
      runtime.glue = {
        bytes: loadedRuntime.glue.bytes.length,
        sha256: sha256Hex(loadedRuntime.glue.bytes),
      };
    }
  } catch (error) {
    const body = reviewErrorBody(error);
    runtime.code = body.code;
    runtime.message = body.message;
  }
  return runtime;
}

function resolveAssembler(options) {
  if (typeof options.assemble === "function") {
    return {
      assemble: options.assemble,
      capabilities: typeof options.capabilities === "function" ? options.capabilities : null,
    };
  }
  return {
    assemble: defaultAssemble,
    capabilities:
      typeof options.capabilities === "function"
        ? options.capabilities
        : ({ env, limits }) => defaultCapabilities({ env, limits, assets: options.assets }),
  };
}

// ---------------------------------------------------------------------------
// Atomic publish and compact results
// ---------------------------------------------------------------------------

export async function publishBytesAtomically({
  target,
  bytes,
  signal,
  overwrite = true,
  commit = (work) => work(),
  beforeCommit,
  linkFile = link,
}) {
  throwIfAborted(signal);
  const directory = dirname(target.path);
  const name = basename(target.path);
  const temporary = join(
    directory,
    `.${name}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`,
  );
  const mode = target.info === null ? 0o644 : target.info.mode & 0o777;
  let handle = null;
  let temporaryExists = false;
  try {
    handle = await openFile(temporary, "wx", mode);
    temporaryExists = true;
    await handle.writeFile(bytes);
    await handle.sync();
    if (target.info !== null) await handle.chmod(mode);
    await handle.close();
    handle = null;
    throwIfAborted(signal);
    await commit(async () => {
      if (typeof beforeCommit === "function") await beforeCommit({ target, temporary });
      if (overwrite) {
        await rename(temporary, target.path);
        return;
      }
      try {
        await linkFile(temporary, target.path);
      } catch (error) {
        if (error && error.code === "EEXIST") {
          throw makeError(
            "target_exists",
            `${target.relative} already exists; pass overwrite: true to replace it`,
            { path: target.relative },
          );
        }
        if (error && HARDLINK_UNSUPPORTED_CODES.has(error.code)) {
          throw makeError(
            "write_failed",
            "Exclusive publication (overwrite: false) requires hard-link support on the target filesystem; retry with overwrite: true to use atomic rename, or choose a different output directory",
            { reason: "hard_link_unsupported" },
          );
        }
        throw error;
      }
      try {
        await unlink(temporary);
      } catch {
        // The committed link is already in place; cleanup is best effort here.
      }
    });
    temporaryExists = false;
  } catch (error) {
    if (handle !== null) {
      try {
        await handle.close();
      } catch {
        // The write already failed.
      }
    }
    if (temporaryExists) {
      try {
        await unlink(temporary);
      } catch {
        // The temporary file was already removed.
      }
    }
    if (error && (error.name === "AbortError" || error.code === "cancelled")) {
      throw cancelledError();
    }
    if (error && error.name === "ReviewExportError") throw error;
    if (error && error.name === "ReviewJobError") throw error;
    throw makeError("write_failed", `could not write ${target.relative}`, {});
  }
  try {
    const directoryHandle = await openFile(directory, "r");
    await directoryHandle.sync();
    await directoryHandle.close();
  } catch {
    // Best effort: the rename above is already atomic.
  }
  return { bytes: bytes.length, sha256: sha256Hex(bytes) };
}

function compactResult({ outputPath, bytes, sha256, summary }) {
  const s = isPlainObject(summary) ? summary : {};
  const projects = Array.isArray(s.projects) ? s.projects : [];
  const durations = Array.isArray(s.durations) ? s.durations : [];
  const warnings = Array.isArray(s.warnings) ? s.warnings : [];
  const runtimeSource = isPlainObject(s.runtime) ? s.runtime : null;
  return {
    format: typeof s.format === "string" ? s.format : "avengine.animator.review",
    version: Number.isSafeInteger(s.version) ? s.version : 1,
    mode: typeof s.mode === "string" ? s.mode : "interactive",
    output: { path: outputPath, bytes: bytes.length, sha256 },
    projects: projects.map((project) => ({
      id: project.id,
      name: project.name,
      revision: Number.isSafeInteger(project.source?.revision)
        ? project.source.revision
        : Number.isSafeInteger(project.revision)
          ? project.revision
          : 0,
      documentSha256: project.source?.documentSha256 ?? project.documentSha256 ?? null,
      clipCount: Number.isSafeInteger(project.clipCount)
        ? project.clipCount
        : Array.isArray(project.clips)
          ? project.clips.length
          : 0,
      textures: Number.isSafeInteger(project.textureCount)
        ? project.textureCount
        : Array.isArray(project.textures)
          ? project.textures.length
          : 0,
    })),
    counts: {
      projects: projects.length,
      clips: numbersFrom(s.counts?.clips, durations.length),
      frames: numbersFrom(s.counts?.frames, 0),
      textures: numbersFrom(s.counts?.textures, 0),
    },
    capture: isPlainObject(s.capture) ? s.capture : null,
    durations,
    warnings: warnings.map((warning) => ({ ...warning })),
    runtime: runtimeSource
      ? {
          profile: runtimeSource.profile ?? "webgpu-then-webgl2",
          jsonAdapter: runtimeSource.jsonAdapter ?? "committed-pkg",
          packages: Array.isArray(runtimeSource.packages)
            ? runtimeSource.packages.map((entry) => (typeof entry === "string" ? entry : entry.id))
            : [],
          glue: runtimeSource.glue ?? null,
        }
      : null,
  };
}

function numbersFrom(value, fallback) {
  return Number.isSafeInteger(value) && value >= 0 ? value : fallback;
}

function pageResult(result, { cursor, limit }) {
  const full = isPlainObject(result) ? result : {};
  const durations = Array.isArray(full.durations) ? full.durations : [];
  const items = durations.slice(cursor, cursor + limit);
  const nextCursor = cursor + items.length;
  return {
    ...full,
    durations: items,
    durationPage: {
      cursor,
      limit,
      total: durations.length,
      nextCursor: nextCursor < durations.length ? nextCursor : null,
    },
  };
}

function pageSnapshot(snapshot) {
  if (!isPlainObject(snapshot) || !isPlainObject(snapshot.result)) return snapshot;
  return {
    ...snapshot,
    result: pageResult(snapshot.result, { cursor: 0, limit: DEFAULT_PAGE_LIMIT }),
  };
}

// ---------------------------------------------------------------------------
// Composition
// ---------------------------------------------------------------------------

/**
 * Compose the standalone `animator_export_html` tool above one owner.
 *
 * @param {{call: Function, close?: Function}} owner Injected document owner.
 * @param {object} [options] Composition options.
 * @param {Record<string, string|undefined>} [options.env] Host environment.
 * @param {object} [options.limits] Limit overrides; resolved through shared limits.
 * @param {Function} [options.assemble] Injectable assembly boundary.
 * @param {object|Function} [options.assets] Shared asset loader override.
 * @param {Function} [options.camera] Shared camera provider override.
 * @param {Function} [options.capabilities] Runtime probe override.
 * @param {Function} [options.probeRuntime] Alias runtime probe override.
 * @returns {{call: Function, close: Function}} Owner plus the review export tool.
 */
export function composeReviewExport(owner, options = {}) {
  if (owner === null || typeof owner !== "object" || typeof owner.call !== "function") {
    throw new TypeError("composeReviewExport(owner) requires an owner with { call }");
  }
  const env = options.env ?? process.env;
  const strict = scopedEditingFromEnv(env);
  const assembler = resolveAssembler(options);
  let statePromise = null;

  async function getState() {
    if (statePromise === null) {
      statePromise = (async () => {
        const core = await loadCore();
        const limits = core.limits.resolveReviewLimits(env, options.limits ?? {});
        const registry = new ReviewJobRegistry({ limits, now: options.now, createId: options.createId });
        return { core, limits, registry };
      })();
    }
    return statePromise;
  }

  async function capabilitiesCall(state) {
    const { core, limits } = state;
    let rootConfigured = false;
    let rootErrorCode = null;
    try {
      await resolveProjectRoot(env);
      rootConfigured = true;
    } catch (error) {
      rootErrorCode =
        error instanceof Error && typeof error.code === "string" ? error.code : "project_unavailable";
    }
    const probe =
      typeof options.probeRuntime === "function"
        ? options.probeRuntime
        : assembler.capabilities;
    let runtime = { profile: "webgpu-then-webgl2", webgl2Required: true, available: null };
    if (typeof probe === "function") {
      try {
        runtime = await probe({ env, limits });
      } catch (error) {
        const body = reviewErrorBody(error);
        runtime = {
          profile: "webgpu-then-webgl2",
          webgl2Required: true,
          available: false,
          code: body.code,
          message: body.message,
        };
      }
    }
    const write = {
      enabled: rootConfigured && !strict,
      configured: rootConfigured,
      strictScopedEditing: strict,
    };
    if (strict) write.code = "unscoped_write";
    else if (!rootConfigured) write.code = rootErrorCode ?? "project_unavailable";
    return {
      tool: REVIEW_EXPORT_TOOL_NAME,
      operations: [...REVIEW_EXPORT_OPERATIONS],
      modes: { interactive: true, gif: false, wasmAlias: "interactive" },
      format: {
        format: core.format.REVIEW_FORMAT,
        version: core.format.REVIEW_VERSION,
        wire: core.format.REVIEW_WIRE,
      },
      write,
      limits: core.limits.describeReviewLimits(limits),
      options: {
        clipSelection: true,
        projectInputs: true,
        cameraScopes: ["clip", "project"],
        cameraFits: ["artwork", "document", "explicit"],
        background: "#RRGGBB",
        output: "relative project-root path; overwrite true required for an existing target",
        modes: ["interactive", "wasm"],
      },
      warnings: [
        {
          code: "interactive_extractable",
          message: "Interactive review HTML embeds rig data and textures that recipients can extract.",
        },
      ],
      runtime,
    };
  }

  async function exportCall(parsed, state) {
    if (strict) {
      throw makeError(
        "unscoped_write",
        "strict scoped editing refuses a Review Player HTML export; it writes a whole file and cannot be proven to stay inside the authorized layer clip and mask",
        {},
      );
    }
    let root;
    try {
      root = await resolveProjectRoot(env);
    } catch (error) {
      if (error instanceof Error && error.code === "project_unavailable") {
        throw makeError(
          "project_unavailable",
          "The configured project root is unavailable; review export needs a readable directory",
          {},
        );
      }
      throw cleanRootError(error, "");
    }
    let target;
    try {
      target = await resolveProjectTarget(root, parsed.output);
    } catch (error) {
      throw cleanRootError(error, root);
    }
    if (target.info !== null && !parsed.overwrite) {
      throw makeError(
        "target_exists",
        `${target.relative} already exists; pass overwrite: true to replace it`,
        { path: parsed.output },
      );
    }
    const plan = state.core.collect.normalizeReviewRequest(parsed.reviewRequest, state.limits);

    const job = state.registry.start({
      initialProgress: {
        phase: "queued",
        projectIndex: 0,
        projectCount: plan.inputs.length,
        clipIndex: 0,
        clipCount: 0,
        frameIndex: 0,
        frameCount: 0,
        fraction: 0,
      },
      run: async ({ signal, progress, commit }) => {
        let collected;
        try {
          collected = await collectFacts({
            owner,
            plan,
            root,
            limits: state.limits,
            signal,
            progress,
          });
        } catch (error) {
          throw cleanRootError(error, root);
        }
        throwIfAborted(signal);
        if (targetConflictsWithInputs(target, collected)) {
          throw makeError(
            "output_conflict",
            `output ${parsed.output} resolves to an input project document or texture`,
            { path: parsed.output },
          );
        }
        progress({ phase: "assemble", fraction: 0.1 });
        let assembled;
        try {
          assembled = await assembler.assemble(
            {
              plan,
              facts: { projects: collected.projects },
              request: parsed,
              limits: state.limits,
              owner,
              env,
              signal,
              progress,
            },
            {
              signal,
              progress,
              env,
              limits: state.limits,
              owner,
              assets: options.assets,
              camera: options.camera,
            },
          );
        } catch (error) {
          throw cleanRootError(error, root);
        }
        throwIfAborted(signal);
        if (
          !isPlainObject(assembled) ||
          !(assembled.bytes instanceof Uint8Array) ||
          assembled.bytes.length === 0
        ) {
          throw makeError("render_failed", "The review assembler returned no HTML bytes", {});
        }
        if (targetConflictsWithInputs(target, collected)) {
          throw makeError(
            "output_conflict",
            `output ${parsed.output} resolves to an input project document or texture`,
            { path: parsed.output },
          );
        }
        progress({ phase: "publish", fraction: 0.92 });
        let publishTarget;
        try {
          publishTarget = await resolveProjectTarget(root, parsed.output);
        } catch (error) {
          throw cleanRootError(error, root);
        }
        if (publishTarget.info !== null && !parsed.overwrite) {
          throw makeError(
            "target_exists",
            `${publishTarget.relative} already exists; pass overwrite: true to replace it`,
            { path: parsed.output },
          );
        }
        if (targetConflictsWithInputs(publishTarget, collected)) {
          throw makeError(
            "output_conflict",
            `output ${parsed.output} resolves to an input project document or texture`,
            { path: parsed.output },
          );
        }
        const written = await publishBytesAtomically({
          target: publishTarget,
          bytes: assembled.bytes,
          signal,
          overwrite: parsed.overwrite,
          commit,
          beforeCommit: options.beforePublishCommit,
        });
        const result = compactResult({
          outputPath: parsed.output,
          bytes: assembled.bytes,
          sha256: written.sha256,
          summary: assembled.summary,
        });
        progress({ phase: "done", fraction: 1 });
        return result;
      },
    });

    if (parsed.waitMs > 0) {
      await state.registry.wait(job, parsed.waitMs);
    }
    if (job.state === "done" && parsed.waitMs > 0) {
      return {
        ok: true,
        job_id: job.id,
        state: job.state,
        ...pageResult(job.result, { cursor: 0, limit: DEFAULT_PAGE_LIMIT }),
      };
    }
    if (parsed.waitMs > 0 && (job.state === "failed" || job.state === "cancelled")) {
      return failureResult(job.error ?? makeError("render_failed", "The review export job failed"), {
        job_id: job.id,
        state: job.state,
      });
    }
    return { ok: true, job_id: job.id, state: job.state, progress: { ...job.progress } };
  }

  async function statusCall(parsed, state) {
    const job = state.registry.get(parsed.jobId);
    if (parsed.waitMs > 0) await state.registry.wait(job, parsed.waitMs);
    return pageSnapshot(state.registry.snapshot(job));
  }

  async function cancelCall(parsed, state) {
    const job = state.registry.get(parsed.jobId);
    await state.registry.cancel(job);
    return {
      job_id: job.id,
      state: job.state,
      cancelled: job.state === "cancelled",
    };
  }

  function resultCall(parsed, state) {
    const job = state.registry.get(parsed.jobId);
    if (job.state === "queued" || job.state === "running") {
      return { job_id: job.id, state: job.state, progress: { ...job.progress }, result: null };
    }
    if (job.state === "failed" || job.state === "cancelled") {
      return { job_id: job.id, state: job.state, error: job.error };
    }
    return {
      job_id: job.id,
      state: job.state,
      result: pageResult(job.result, { cursor: parsed.cursor, limit: parsed.limit }),
    };
  }

  async function reviewCall(args) {
    try {
      const state = await getState();
      const parsed = parseReviewArgs(args ?? {}, state.limits);
      if (parsed.operation === "capabilities") {
        return successResult(await capabilitiesCall(state));
      }
      if (parsed.operation === "export") {
        const outcome = await exportCall(parsed, state);
        if (outcome && Array.isArray(outcome.content)) return outcome;
        return successResult(outcome);
      }
      if (parsed.operation === "status") {
        return successResult(await statusCall(parsed, state));
      }
      if (parsed.operation === "cancel") {
        return successResult(await cancelCall(parsed, state));
      }
      return successResult(resultCall(parsed, state));
    } catch (error) {
      if (error instanceof ReviewJobError) {
        return failureResult(error);
      }
      if (error instanceof ReviewExportError || error instanceof ProjectError) {
        return failureResult(error);
      }
      if (error instanceof Error && typeof error.code === "string") {
        return failureResult(error);
      }
      return failureResult(error);
    }
  }

  return {
    async call(name, args) {
      if (name !== REVIEW_EXPORT_TOOL_NAME) return owner.call(name, args);
      return reviewCall(args ?? {});
    },
    async close(...closeArgs) {
      if (statePromise !== null) {
        try {
          const state = await statePromise;
          await state.registry.close();
        } catch {
          // Composition failed before a registry existed; nothing to close.
        }
      }
      if (typeof owner.close === "function") return owner.close(...closeArgs);
      return undefined;
    },
  };
}
