//! Opt-in filesystem projects for the standalone stdio MCP server.
//!
//! The nine legacy document tools and `animator_native_preview` already take
//! document text and bytes; nothing in the default surface touches a file. This
//! module adds one additive tool, `animator_project`, that opens and saves a RON
//! or JSON project file by relative path, but only below an explicit allowed
//! root the host configuration names:
//!
//!     AVENGINE_ANIMATOR_MCP_PROJECT_ROOT=/absolute/project/root
//!
//! The variable is the whole opt-in. Unset, empty or non-absolute keeps every
//! filesystem read and write off: `animator_project` answers
//! `project_unavailable` and the in-memory `animator_open { content }` /
//! `animator_export { format }` pair stays the only way to move a document.
//! Starting the server is unaffected, exactly like the native preview sidecar.
//!
//! Nothing here owns a document. `open` reads one file and hands its text to
//! the existing `animator_open`, so parsing, validation, initial revision `0`,
//! history reset and checkpoints stay the store's business. `save` asks the
//! existing `animator_export` for the current text at that call's revision and
//! writes those exact bytes, so revisions, authoring locks and the undo/redo
//! stacks are untouched by a save. A save is one atomic replacement: a temporary
//! file in the target directory, `fsync`, then `rename`, so a reader sees the
//! old file or the new one and never a half-written project.
//!
//! Every path decision happens before a single byte is read or written:
//!
//! - the argument must be relative, use `/` as its separator and contain no
//!   `..` segment, NUL or drive prefix (`path_escape`, `invalid_argument`);
//! - an existing path is canonicalized with `realpath` and must stay below the
//!   canonical root, so a symlinked file or directory cannot escape it
//!   (`path_escape`);
//! - a new path is canonicalized through its parent directory, the parent must
//!   already exist inside the root, and the final component may not be a
//!   symbolic link, so a write never follows a link out of the root
//!   (`path_escape`, `file_not_found`);
//! - the root itself is resolved once per call with `realpath`, so a temporary
//!   directory reached through a symlink still compares canonically.
//!
//! Two further refusals protect the file on disk:
//!
//! - a save whose target exists but was not opened or saved by this session
//!   needs `overwrite: true`, and a new target needs `create: true`, so a typo
//!   cannot replace another file (`target_exists`);
//! - a save re-reads the target and compares its SHA-256 with the fingerprint
//!   recorded at open or at the last save. A different document on disk is an
//!   `external_edit`, and so is a target that disappeared, so an edit made by
//!   another tool or editor is never silently overwritten.
//!
//! `base_revision` is required on a save and is compared with the revision the
//! exported text was read at (`revision_conflict`), the same optimistic guard
//! `animator_apply` uses. The check runs on the export reply, so the reported
//! revision always describes the text that is written.
//!
//! Strict scoped editing (`AVENGINE_ANIMATOR_MCP_SCOPED_EDITING=1`) refuses a
//! save with `unscoped_write`: a whole-project file write cannot be proven to
//! address the authorized clip and mask. `open` stays available because the
//! document load it performs is still gated by the scope layer below.

import { createHash, randomBytes } from "node:crypto";
import { open as openFile, lstat, readFile, realpath, rename, stat, unlink } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative } from "node:path";

import { scopedEditingFromEnv } from "./scope.mjs";

/** Environment variable naming the absolute allowed project root. */
export const PROJECT_ROOT_ENV = "AVENGINE_ANIMATOR_MCP_PROJECT_ROOT";

/** The additive project tool name. */
export const PROJECT_TOOL_NAME = "animator_project";

/** Operations `animator_project` serves, in the order the tool documents them. */
export const PROJECT_OPERATIONS = Object.freeze(["context", "open", "save"]);

/** Document formats a project file may hold. */
export const PROJECT_FORMATS = Object.freeze(["ron", "json"]);

/** Longest accepted relative path, in characters. */
export const PROJECT_MAX_PATH_CHARS = 1024;

/** Largest project file this module reads, in bytes. */
export const PROJECT_MAX_FILE_BYTES = 32 * 1024 * 1024;

/** One explicit project failure that maps to a stable MCP error code. */
export class ProjectError extends Error {
  /**
   * @param {string} code Stable error code.
   * @param {string} message Human-readable explanation.
   * @param {object} [details] Extra fields merged into the error body.
   */
  constructor(code, message, details = {}) {
    super(message);
    this.name = "ProjectError";
    this.code = code;
    this.details = details;
  }
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function textResult(text, isError) {
  return { content: [{ type: "text", text }], isError: isError === true };
}


/** Decode the JSON text of one CallToolResult, or `null` when it is not JSON. */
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

/** True when `target` is a strict descendant of the canonical `root`. */
function insideRoot(root, target) {
  const rest = relative(root, target);
  return rest !== "" && !rest.startsWith("..") && !isAbsolute(rest);
}

/**
 * Validate one relative project path before it touches the filesystem.
 *
 * The separators are `/` only, so a Windows drive prefix or a bare `\` can
 * never reach `path.join` on any platform. Empty and `.` segments are dropped,
 * which normalizes `./a/b` to `a/b` and keeps the returned form stable for the
 * session report.
 *
 * @param {unknown} value Raw `path` argument.
 * @returns {string} Normalized relative path with `/` separators.
 */
export function parseProjectPath(value) {
  if (typeof value !== "string") {
    throw new ProjectError("invalid_argument", "path must be a string", { path: "path" });
  }
  if (value.length === 0) {
    throw new ProjectError("invalid_argument", "path must not be empty", { path: "path" });
  }
  if (value.length > PROJECT_MAX_PATH_CHARS) {
    throw new ProjectError(
      "invalid_argument",
      `path must be at most ${PROJECT_MAX_PATH_CHARS} characters`,
      { path: "path" },
    );
  }
  if (value.includes("\0")) {
    throw new ProjectError("invalid_argument", "path may not contain NUL", { path: "path" });
  }
  if (value.includes("\\")) {
    throw new ProjectError("path_escape", "path may not contain a backslash; use / as the separator", {
      path: "path",
    });
  }
  if (isAbsolute(value) || /^[A-Za-z]:/.test(value)) {
    throw new ProjectError(
      "path_escape",
      "path must be relative to the configured project root",
      { path: "path" },
    );
  }
  const segments = value.split("/").filter((segment) => segment !== "" && segment !== ".");
  if (segments.length === 0) {
    throw new ProjectError("invalid_argument", "path names no file", { path: "path" });
  }
  for (const segment of segments) {
    if (segment === "..") {
      throw new ProjectError("path_escape", "path may not contain a .. segment", { path: "path" });
    }
  }
  return segments.join("/");
}

/**
 * Resolve the host-configured allowed root once per call.
 *
 * @param {Record<string, string|undefined>} [env] Process environment.
 * @returns {Promise<string>} Canonical absolute root directory.
 */
export async function resolveProjectRoot(env = {}) {
  const configured = env?.[PROJECT_ROOT_ENV];
  if (typeof configured !== "string" || configured.length === 0) {
    throw new ProjectError(
      "project_unavailable",
      `${PROJECT_ROOT_ENV} must name the absolute allowed project root; filesystem project access stays off until the host sets it`,
    );
  }
  if (!isAbsolute(configured)) {
    throw new ProjectError(
      "project_unavailable",
      `${PROJECT_ROOT_ENV} must be an absolute path`,
    );
  }
  let root;
  try {
    root = await realpath(configured);
  } catch (error) {
    throw new ProjectError(
      "project_unavailable",
      `the configured project root is not readable: ${error.message}`,
    );
  }
  let info;
  try {
    info = await stat(root);
  } catch (error) {
    throw new ProjectError(
      "project_unavailable",
      `the configured project root is not readable: ${error.message}`,
    );
  }
  if (!info.isDirectory()) {
    throw new ProjectError(
      "project_unavailable",
      `${PROJECT_ROOT_ENV} must name a directory`,
    );
  }
  return root;
}

/**
 * Resolve an existing project file inside the root.
 *
 * @param {string} root Canonical root directory.
 * @param {string} requested Normalized relative path from {@link parseProjectPath}.
 * @returns {Promise<{path: string, relative: string, info: import('node:fs').Stats}>}
 *   Canonical file path, its root-relative form and its current stat.
 */
export async function resolveProjectFile(root, requested) {
  const candidate = join(root, ...requested.split("/"));
  let canonical;
  try {
    canonical = await realpath(candidate);
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "ENOTDIR") {
      throw new ProjectError("file_not_found", `no project file at ${requested}`, { path: "path" });
    }
    throw new ProjectError("read_failed", `could not resolve ${requested}: ${error.message}`, {
      path: "path",
    });
  }
  if (!insideRoot(root, canonical)) {
    throw new ProjectError(
      "path_escape",
      `${requested} resolves outside the configured project root`,
      { path: "path" },
    );
  }
  let info;
  if (canonical === root) {
    throw new ProjectError("not_a_file", `${requested} names a directory, not a file`, {
      path: "path",
    });
  }
  try {
    info = await stat(canonical);
  } catch (error) {
    throw new ProjectError("read_failed", `could not stat ${requested}: ${error.message}`, {
      path: "path",
    });
  }
  if (!info.isFile()) {
    throw new ProjectError("not_a_file", `${requested} is not a regular file`, { path: "path" });
  }
  return { path: canonical, relative: relative(root, canonical), info };
}

/**
 * Resolve a write target inside the root.
 *
 * The parent directory must already exist and stay inside the root; the final
 * component may be missing, but it may not be a symbolic link, so a save never
 * follows a link out of the root.
 *
 * @param {string} root Canonical root directory.
 * @param {string} requested Normalized relative path from {@link parseProjectPath}.
 * @returns {Promise<{path: string, relative: string, info: import('node:fs').Stats|null}>}
 *   Canonical target path, its root-relative form and the current stat, or null.
 */
export async function resolveProjectTarget(root, requested) {
  const candidate = join(root, ...requested.split("/"));
  const parent = dirname(candidate);
  let canonicalParent;
  try {
    canonicalParent = await realpath(parent);
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "ENOTDIR") {
      throw new ProjectError(
        "file_not_found",
        `the directory for ${requested} does not exist inside the project root`,
        { path: "path" },
      );
    }
    throw new ProjectError("read_failed", `could not resolve ${requested}: ${error.message}`, {
      path: "path",
    });
  }
  if (canonicalParent !== root && !insideRoot(root, canonicalParent)) {
    throw new ProjectError(
      "path_escape",
      `${requested} resolves outside the configured project root`,
      { path: "path" },
    );
  }
  const target = join(canonicalParent, basename(candidate));
  let info = null;
  try {
    info = await lstat(target);
  } catch (error) {
    if (error?.code !== "ENOENT") {
      throw new ProjectError("read_failed", `could not inspect ${requested}: ${error.message}`, {
        path: "path",
      });
    }
  }
  if (info !== null) {
    if (info.isSymbolicLink()) {
      throw new ProjectError(
        "path_escape",
        `${requested} is a symbolic link; a project save never writes through a link`,
        { path: "path" },
      );
    }
    if (!info.isFile()) {
      throw new ProjectError("not_a_file", `${requested} is not a regular file`, { path: "path" });
    }
  }
  return { path: target, relative: relative(root, target), info };
}

/** SHA-256 of one buffer, lowercase hex. */
function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Write one project file atomically from exact bytes.
 *
 * The same temporary-sibling, flush and rename step as {@link writeAtomically},
 * for a payload that is not text: the atlas preview sheet is a PNG, and a
 * preview written beside a project must never replace project bytes in place.
 *
 * @param {string} target Canonical target path.
 * @param {Buffer} bytes Exact file bytes.
 * @param {import('node:fs').Stats|null} existing Current stat, or null when the
 *   target does not exist yet.
 * @returns {Promise<{bytes: number, sha256: string}>} Written size and digest.
 */
export async function writeBytesAtomically(target, bytes, existing) {
  const directory = dirname(target);
  const name = basename(target);
  const temporary = join(
    directory,
    `.${name}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`,
  );
  const mode = existing === null ? 0o644 : existing.mode & 0o777;
  let handle = null;
  try {
    handle = await openFile(temporary, "wx", mode);
    await handle.writeFile(bytes);
    await handle.sync();
    if (existing !== null) await handle.chmod(mode);
    await handle.close();
    handle = null;
    await rename(temporary, target);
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
      // A temporary file that never got created or already went away is fine.
    }
    throw new ProjectError("write_failed", `could not write the project file: ${error.message}`, {
      path: "path",
    });
  }
  try {
    const directoryHandle = await openFile(directory, "r");
    await directoryHandle.sync();
    await directoryHandle.close();
  } catch {
    // Not supported here; the rename above is still the atomic step.
  }
  return { bytes: bytes.length, sha256: sha256(bytes) };
}


/**
 * Write one project file atomically.
 *
 * A temporary sibling is written, flushed and then renamed over the target, so
 * the target is either the previous file or the complete new text. Any failure
 * removes the temporary file and leaves the target untouched.
 *
 * @param {string} target Canonical target path.
 * @param {string} text Document text to write.
 * @param {import('node:fs').Stats|null} existing Current stat, or null when the
 *   target does not exist yet.
 * @returns {Promise<{bytes: number, sha256: string}>} Written size and digest.
 *
 * Exported so a composed tool that owns a sidecar file beside the document (the
 * atlas record reader and author) writes through the same atomic step and the
 * same root guards as a document save, instead of a second private writer.
 */
export async function writeAtomically(target, text, existing) {
  const directory = dirname(target);
  const name = basename(target);
  const temporary = join(
    directory,
    `.${name}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`,
  );
  const bytes = Buffer.from(text, "utf8");
  const mode = existing === null ? 0o644 : existing.mode & 0o777;
  let handle = null;
  try {
    handle = await openFile(temporary, "wx", mode);
    await handle.writeFile(bytes);
    await handle.sync();
    if (existing !== null) await handle.chmod(mode);
    await handle.close();
    handle = null;
    await rename(temporary, target);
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
      // A temporary file that never got created or already went away is fine.
    }
    throw new ProjectError("write_failed", `could not write the project file: ${error.message}`, {
      path: "path",
    });
  }
  // Flush the directory entry too, best effort: some platforms refuse a
  // directory descriptor, and the rename is already atomic without it.
  try {
    const directoryHandle = await openFile(directory, "r");
    await directoryHandle.sync();
    await directoryHandle.close();
  } catch {
    // Not supported here; the rename above is still the atomic step.
  }
  return { bytes: bytes.length, sha256: sha256(bytes) };
}

/** Format implied by a file name, or null. */
function formatFromName(name) {
  const lower = name.toLowerCase();
  if (lower.endsWith(".ron")) return "ron";
  if (lower.endsWith(".json")) return "json";
  return null;
}

/**
 * Parse one `animator_project` argument object.
 *
 * @param {unknown} args Tool arguments.
 * @returns {object} Validated request.
 */
export function parseProjectArgs(args) {
  if (!isPlainObject(args)) {
    throw new ProjectError("invalid_argument", "arguments must be an object");
  }
  const operation = args.operation;
  if (typeof operation !== "string" || !PROJECT_OPERATIONS.includes(operation)) {
    throw new ProjectError(
      "invalid_argument",
      `operation must be one of ${PROJECT_OPERATIONS.join(", ")}`,
      { path: "operation" },
    );
  }
  const allowed =
    operation === "context"
      ? ["operation"]
      : operation === "open"
        ? ["operation", "path"]
        : ["operation", "base_revision", "path", "format", "create", "overwrite"];
  for (const key of Object.keys(args)) {
    if (!allowed.includes(key)) {
      throw new ProjectError("invalid_argument", `unknown argument ${key}; allowed: ${allowed.join(", ")}`, {
        path: `arguments.${key}`,
      });
    }
  }
  const request = { operation };
  if (operation !== "context" && Object.hasOwn(args, "path")) {
    request.path = parseProjectPath(args.path);
  }
  if (operation === "open" && request.path === undefined) {
    throw new ProjectError("invalid_argument", "open needs a relative path", { path: "path" });
  }
  if (operation === "save") {
    const revision = args.base_revision;
    if (!Number.isSafeInteger(revision) || revision < 0) {
      throw new ProjectError("invalid_argument", "base_revision must be a non-negative integer", {
        path: "arguments.base_revision",
      });
    }
    request.base_revision = revision;
    if (Object.hasOwn(args, "format")) {
      if (typeof args.format !== "string" || !PROJECT_FORMATS.includes(args.format)) {
        throw new ProjectError(
          "invalid_argument",
          `format must be one of ${PROJECT_FORMATS.join(", ")}`,
          { path: "arguments.format" },
        );
      }
      request.format = args.format;
    }
    for (const key of ["create", "overwrite"]) {
      if (Object.hasOwn(args, key)) {
        if (typeof args[key] !== "boolean") {
          throw new ProjectError("invalid_argument", `${key} must be a boolean`, {
            path: `arguments.${key}`,
          });
        }
        request[key] = args[key];
      }
    }
    if (request.create === true && request.overwrite === true) {
      throw new ProjectError("invalid_argument", "create and overwrite are mutually exclusive", {
        path: "arguments.overwrite",
      });
    }
  }
  return request;
}

/**
 * Compose the opt-in project tool above one document owner.
 *
 * @param {{call: Function, close?: Function}} owner Injected document owner.
 * @param {object} [options] Composition options.
 * @param {Record<string, string|undefined>} [options.env] Host environment.
 * @returns {{call: Function, close?: Function}} Owner plus `animator_project`.
 */
export function composeProject(owner, { env = {} } = {}) {
  if (owner === null || typeof owner !== "object" || typeof owner.call !== "function") {
    throw new TypeError("composeProject(owner) requires an owner with { call }");
  }
  const inner = owner;
  const strict = scopedEditingFromEnv(env);
  /** The one file this session opened or last saved, or null. */
  let binding = null;

  /** Re-emit one refusal with its stable code and any structured fields. */
  /** Re-emit one refusal with its stable code and any structured fields. */
  function refuse(error, revision) {
    let code;
    let message;
    let rest = {};
    if (error instanceof Error) {
      code = typeof error.code === "string" ? error.code : undefined;
      message = error.message;
      rest = isPlainObject(error.details) ? { ...error.details } : {};
    } else if (isPlainObject(error)) {
      const { code: rawCode, message: rawMessage, ...others } = error;
      code = typeof rawCode === "string" ? rawCode : undefined;
      message = String(rawMessage ?? "");
      rest = others;
    } else {
      message = String(error);
    }
    for (const key of Object.keys(rest)) if (rest[key] === undefined) delete rest[key];
    const body = { code: typeof code === "string" ? code : "project_error", message, ...rest };
    const extra = Number.isSafeInteger(revision) ? { revision } : {};
    return textResult(JSON.stringify({ ok: false, ...extra, error: body }), true);
  }

  function succeed(body, revision) {
    return textResult(
      JSON.stringify({ ok: true, ...(Number.isSafeInteger(revision) ? { revision } : {}), ...body }),
      false,
    );
  }

  /** Current store revision and whether a document is loaded. */
  async function storeState() {
    const result = await inner.call("animator_inspect", { mode: "summary" });
    const envelope = envelopeOf(result);
    if (envelope !== null && envelope.ok === true && Number.isSafeInteger(envelope.revision)) {
      return { loaded: true, revision: envelope.revision };
    }
    return { loaded: false, revision: 0 };
  }

  /** Re-read the bound file and report whether it still matches the session. */
  async function diskState() {
    if (binding === null) return { changed: null };
    let bytes;
    try {
      bytes = await readFile(binding.path);
    } catch {
      return { changed: true };
    }
    return { changed: sha256(bytes) !== binding.sha256 };
  }

  async function contextCall() {
    const root = await resolveProjectRoot(env);
    const state = await storeState();
    const disk = await diskState();
    return succeed(
      {
        root,
        operations: [...PROJECT_OPERATIONS],
        formats: [...PROJECT_FORMATS],
        loaded: state.loaded,
        revision: state.loaded ? state.revision : null,
        path: binding === null ? null : binding.relative,
        format: binding === null ? null : binding.format,
        saved_revision: binding === null ? null : binding.revision,
        dirty: state.loaded && (binding === null || state.revision !== binding.revision),
        bytes: binding === null ? null : binding.bytes,
        sha256: binding === null ? null : binding.sha256,
        changed_on_disk: disk.changed,
        limits: {
          max_path_chars: PROJECT_MAX_PATH_CHARS,
          max_file_bytes: PROJECT_MAX_FILE_BYTES,
        },
      },
    );
  }

  async function openCall(request) {
    const root = await resolveProjectRoot(env);
    const file = await resolveProjectFile(root, request.path);
    if (file.info.size > PROJECT_MAX_FILE_BYTES) {
      throw new ProjectError(
        "file_too_large",
        `${file.relative} is ${file.info.size} bytes, above the ${PROJECT_MAX_FILE_BYTES} byte project file bound`,
        { path: "path" },
      );
    }
    let bytes;
    try {
      bytes = await readFile(file.path);
    } catch (error) {
      throw new ProjectError("read_failed", `could not read ${file.relative}: ${error.message}`, {
        path: "path",
      });
    }
    if (bytes.length > PROJECT_MAX_FILE_BYTES) {
      throw new ProjectError(
        "file_too_large",
        `${file.relative} is ${bytes.length} bytes, above the ${PROJECT_MAX_FILE_BYTES} byte project file bound`,
        { path: "path" },
      );
    }
    let content;
    try {
      content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      throw new ProjectError("not_text", `${file.relative} is not UTF-8 text`, { path: "path" });
    }
    if (content.charCodeAt(0) === 0xfeff) content = content.slice(1);
    const opened = await inner.call("animator_open", { content });
    const envelope = envelopeOf(opened);
    if (opened?.isError === true || envelope === null || envelope.ok !== true) {
      const body = isPlainObject(envelope?.error) ? envelope.error : { message: String(envelope) };
      const revision = Number.isSafeInteger(envelope?.revision) ? envelope.revision : undefined;
      return refuse({ ...body, path: file.relative }, revision);
    }
    const revision = Number.isSafeInteger(envelope.revision) ? envelope.revision : 0;
    binding = {
      path: file.path,
      relative: file.relative,
      format: envelope.format === "ron" ? "ron" : "json",
      sha256: sha256(bytes),
      bytes: bytes.length,
      revision,
    };
    return succeed(
      {
        root,
        path: binding.relative,
        format: binding.format,
        bytes: binding.bytes,
        sha256: binding.sha256,
        summary: envelope.summary,
      },
      revision,
    );
  }

  async function saveCall(request) {
    if (strict) {
      throw new ProjectError(
        "unscoped_write",
        "strict scoped editing refuses a project file save; it cannot be proven to stay inside the authorized layer clip and mask",
        { path: "tool" },
      );
    }
    const root = await resolveProjectRoot(env);
    if (request.path === undefined && binding === null) {
      throw new ProjectError(
        "path_required",
        "save needs a relative path or an open project file",
        { path: "path" },
      );
    }
    const target = await resolveProjectTarget(root, request.path ?? binding?.relative ?? "");
    const bound = binding !== null && binding.path === target.path;
    if (request.create === true && target.info !== null) {
      throw new ProjectError("target_exists", `${target.relative} already exists`, {
        path: "path",
      });
    }
    if (target.info !== null && !bound && request.overwrite !== true) {
      throw new ProjectError(
        "target_exists",
        `${target.relative} already exists and this session did not open it; pass overwrite: true to replace it`,
        { path: "path" },
      );
    }
    if (target.info === null && request.create !== true && !bound) {
      throw new ProjectError(
        "file_not_found",
        `${target.relative} does not exist; pass create: true to create it`,
        { path: "path" },
      );
    }
    if (bound) {
      let current = null;
      try {
        current = await readFile(target.path);
      } catch {
        current = null;
      }
      if (current === null || sha256(current) !== binding.sha256) {
        throw new ProjectError(
          "external_edit",
          `${target.relative} changed on disk since this session opened or saved it; reopen it instead of overwriting that edit`,
          { path: "path" },
        );
      }
    }
    const format =
      request.format ??
      (bound ? binding.format : formatFromName(target.relative));
    if (format === null) {
      throw new ProjectError(
        "format_required",
        `cannot infer a format from ${target.relative}; pass format: "ron" or format: "json"`,
        { path: "arguments.format" },
      );
    }
    const exported = await inner.call("animator_export", { format });
    const envelope = envelopeOf(exported);
    if (exported?.isError === true || envelope === null || envelope.ok !== true) {
      const body = isPlainObject(envelope?.error) ? envelope.error : { message: String(envelope) };
      const revision = Number.isSafeInteger(envelope?.revision) ? envelope.revision : undefined;
      return refuse(body, revision);
    }
    const revision = Number.isSafeInteger(envelope.revision) ? envelope.revision : 0;
    if (request.base_revision !== revision) {
      return refuse(
        {
          code: "revision_conflict",
          message: `base_revision ${request.base_revision} does not match current revision ${revision}`,
          expected: request.base_revision,
          actual: revision,
        },
        revision,
      );
    }
    if (typeof envelope.document !== "string") {
      return refuse({ code: "internal_error", message: "animator_export returned no document text" }, revision);
    }
    const written = await writeAtomically(target.path, envelope.document, target.info);
    const writtenFormat =
      envelope.format === "ron" || envelope.format === "json" ? envelope.format : format;
    binding = {
      path: target.path,
      relative: target.relative,
      format: writtenFormat,
      sha256: written.sha256,
      bytes: written.bytes,
      revision,
    };
    return succeed(
      {
        root,
        path: binding.relative,
        format: writtenFormat,
        bytes: written.bytes,
        sha256: written.sha256,
        created: target.info === null,
      },
      revision,
    );
  }

  async function projectCall(args) {
    let request;
    try {
      request = parseProjectArgs(args ?? {});
    } catch (error) {
      if (!(error instanceof ProjectError)) throw error;
      return refuse(error);
    }
    try {
      if (request.operation === "context") return await contextCall();
      if (request.operation === "open") return await openCall(request);
      return await saveCall(request);
    } catch (error) {
      if (!(error instanceof ProjectError)) throw error;
      return refuse({ code: error.code, message: error.message, ...error.details });
    }
  }

  return {
    async call(name, args) {
      if (name !== PROJECT_TOOL_NAME) return inner.call(name, args);
      return projectCall(args ?? {});
    },
    ...(typeof owner.close === "function"
      ? { close: (...closeArgs) => owner.close(...closeArgs) }
      : {}),
  };
}
