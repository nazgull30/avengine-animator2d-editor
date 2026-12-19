// Standalone image assets over an opt-in filesystem project.
//
// The connected editor owns texture bytes in a browser registry. The standalone
// stdio server has no browser, so this module binds the same `animator_assets`
// tool to project files instead: an asset is a `document.textures` entry, a
// document-relative PNG/WebP path, and the bytes on disk under the guarded
// project root the `animator_project` tool already resolves.
//
// Paths are never guessed here. Every read and write goes through the shared
// project guards in `project.mjs` (relative paths only, canonicalized below the
// configured root, no symlink escapes), and the current project and document
// binding are read from `animator_project { operation: "context" }` instead of a
// second, private notion of "the open project".
//
// Actions:
//
// - `list` reports every declared asset, its file state, header dimensions and
//   whether the native preview sidecar can render it (PNG only).
// - `bind` declares an existing project image as one asset, or re-points an
//   asset when `rebind` is set. The declaration is one atomic
//   `replace_document`, so it is a normal revision and undo step.
// - `replace` swaps the bytes of a bound asset from another project image while
//   keeping its id and every attachment that names it. The new image must still
//   hold every explicit `image`, `mesh` or `linked_mesh` region that samples the
//   asset; a refusal happens before the target is touched, so the previous
//   bytes and the document revision stay exactly as they were. A target that
//   any locked asset declares, directly or through another asset id on the same
//   resolved file, is refused with `invalid_argument` before any byte is read
//   from the source.
// - `unbind` removes the declaration and optionally the file, refusing a shared
//   path.
// - `convert` replaces one image attachment with a textured mesh traced from the
//   bound artwork. Alpha coverage is extracted by `image-alpha.mjs` from the
//   declared PNG bytes and committed with the existing
//   `convert_image_attachment_to_mesh` command, so the revision check, the
//   atomic edit and undo are the document store's own.
//
// The remaining bridge actions (`export`, `import`, `reference`,
// `clear_reference`, `read`, `write`, `finish`, `cancel`) need a browser tab or
// a ZIP transfer and are answered with `unsupported_operation` naming the
// standalone reason. WebP bytes are a valid declaration, replacement and
// contour source; the native preview sidecar still needs PNG and reports that
// explicitly.
//
// Under strict scoped editing only `list` stays available: `bind`, `replace`,
// `unbind` and `convert` are refused with `unscoped_write` before any file byte
// or revision changes, because a texture replacement writes the file directly
// and no revision check can pin it to the authorized layer.

import { createHash, randomBytes } from "node:crypto";
import { open as openFile, readFile, rename, unlink } from "node:fs/promises";
import { basename, dirname, join, posix } from "node:path";

import {
  ImageAlphaError,
  MAX_CONVERT_COVERAGE,
  MAX_IMAGE_DIMENSION,
  MAX_IMAGE_PIXELS,
  decodeWebp,
  imageHeader,
  isWebp,
  readAlphaMask,
} from "./image-alpha.mjs";
import { ProjectError, parseProjectPath, resolveProjectFile, resolveProjectTarget } from "./project.mjs";
import { scopedEditingFromEnv } from "./scope.mjs";

/** The tool this module implements; the connected editor keeps its own handler. */
export const ASSETS_TOOL_NAME = "animator_assets";

/** Actions the standalone server implements itself. */
export const STANDALONE_ASSET_ACTIONS = Object.freeze([
  "list",
  "bind",
  "replace",
  "unbind",
  "convert",
]);

/** Bridge actions that need a browser tab or a ZIP transfer. */
export const UNSUPPORTED_ASSET_ACTIONS = Object.freeze([
  "export",
  "import",
  "reference",
  "clear_reference",
  "read",
  "write",
  "finish",
  "cancel",
]);

/** Largest accepted image file, matching the bridge's per-image ceiling. */
export const MAX_ASSET_BYTES = 16 * 1024 * 1024;
/** Largest accepted declared asset count, matching the bridge's binding ceiling. */
export const MAX_ASSET_BINDINGS = 512;
/** Largest number of region violations reported in one refusal. */
const MAX_VIOLATIONS = 8;

const ASSET_ID_PATTERN = /^[A-Za-z_][A-Za-z0-9_.:-]{0,127}$/;
const IMAGE_EXTENSION = /\.(png|webp)$/i;

const isPlainObject = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** One stable asset failure with an MCP error code. */
export class AssetError extends Error {
  /**
   * @param {string} code Stable error code.
   * @param {string} message Human-readable explanation.
   * @param {object} [details] Extra fields merged into the error body.
   */
  constructor(code, message, details = {}) {
    super(message);
    this.name = "AssetError";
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
          error: { code, message, ...(isPlainObject(extra) ? extra : {}) },
        }),
      },
    ],
    isError: true,
  };
}

/** One success envelope. */
function succeed(body) {
  return {
    content: [{ type: "text", text: JSON.stringify({ ok: true, ...body }) }],
    isError: false,
  };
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

/** MIME label of one validated header format. */
function mimeOf(format) {
  return format === "webp" ? "image/webp" : "image/png";
}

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

/** Express one root-relative path relative to the document, or refuse. */
function declaredPath(context, path) {
  const base = documentBase(context);
  const rest = base === "" ? path : posix.relative(base, path);
  if (rest === "" || rest.startsWith("..") || posix.isAbsolute(rest)) {
    throw new AssetError(
      "outside_document",
      `${path} is outside the document directory ${base || "."}; declare assets inside it because document texture paths are document-relative`,
      { path },
    );
  }
  return parseProjectPath(rest);
}

/**
 * Locked asset ids whose declared texture resolves to one target file.
 *
 * The lock list protects authored bytes, so a replacement or a file removal
 * compares the resolved target with every declared path, not only the id the
 * caller named: two asset ids may declare the same file, and a different
 * document-relative spelling still resolves to it. Resolving both sides through
 * the shared project guards is what makes that comparison an alias check.
 */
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
      // A declaration that no longer resolves cannot alias the target; the
      // document guard still protects its own path.
      continue;
    }
    if (resolved.path === targetPath) found.push(asset);
  }
  return found;
}

/** Refuse a byte change on a file that any locked asset declares. */
async function ensureTargetUnlocked(context, document, targetPath, relativePath) {
  const locked = await lockedTargetsOf(context, document, targetPath);
  if (locked.length === 0) return;
  const [first] = locked;
  throw new AssetError(
    "invalid_argument",
    `asset ${JSON.stringify(first)} is locked; unlock it with set_locked_assets before editing ${relativePath}`,
    { asset: first, path: relativePath, locked },
  );
}

/** Validate one asset id. */
function assetId(value) {
  if (typeof value !== "string" || !ASSET_ID_PATTERN.test(value)) {
    throw new AssetError("invalid_argument", "asset must match the document asset id grammar", {
      path: "asset",
    });
  }
  return value;
}

/** Independent region checks against one candidate image size. */
function regionViolations(context, document, asset, width, height) {
  const violations = [];
  for (const skin of Array.isArray(document.skins) ? document.skins : []) {
    for (const slotSkin of Array.isArray(skin.slots) ? skin.slots : []) {
      for (const attachment of Array.isArray(slotSkin.attachments) ? slotSkin.attachments : []) {
        const kind = attachment.kind;
        if (!isPlainObject(kind) || typeof kind.kind !== "string") continue;
        if (!["image", "mesh", "linked_mesh"].includes(kind.kind)) continue;
        if (kind.asset !== asset) continue;
        const region = kind.region;
        if (region === undefined || region === null) continue;
        if (!Array.isArray(region) || region.length !== 4) continue;
        const [x, y, w, h] = region;
        if (
          !Number.isInteger(x) ||
          !Number.isInteger(y) ||
          !Number.isInteger(w) ||
          !Number.isInteger(h)
        )
          continue;
        if (x + w > width || y + h > height) {
          violations.push({
            slot: slotSkin.slot,
            attachment: attachment.id,
            region,
            image: { width, height },
          });
        }
      }
    }
  }
  return violations;
}

/** Refuse a candidate image that cannot hold one of the asset's regions. */
function checkRegions(context, document, asset, width, height) {
  const violations = regionViolations(context, document, asset, width, height);
  if (violations.length === 0) return;
  const first = violations[0];
  throw new AssetError(
    "region_out_of_bounds",
    `${width}x${height} cannot hold region [${first.region.join(", ")}] used by slot ${first.slot} / attachment ${first.attachment}`,
    {
      asset,
      region: first.region,
      image: first.image,
      slot: first.slot,
      attachment: first.attachment,
      violations: violations.slice(0, MAX_VIOLATIONS),
    },
  );
}

/** Read one bounded project image and validate its header. */
async function readImage(root, path) {
  const file = await resolveProjectFile(root, path);
  if (file.info.size > MAX_ASSET_BYTES) {
    throw new AssetError(
      "file_too_large",
      `${file.relative} is ${file.info.size} bytes, above the ${MAX_ASSET_BYTES} byte image bound`,
      { path },
    );
  }
  const bytes = await readFile(file.path);
  if (bytes.length > MAX_ASSET_BYTES) {
    throw new AssetError(
      "file_too_large",
      `${file.relative} is ${bytes.length} bytes, above the ${MAX_ASSET_BYTES} byte image bound`,
      { path },
    );
  }
  let header;
  try {
    if (isWebp(bytes)) {
      // The shared WASM decoder validates the complete static image and its
      // dimensions, with stable error codes matching the Rust crate.
      const decoded = decodeWebp(bytes);
      header = { format: "webp", width: decoded.width, height: decoded.height };
    } else {
      header = imageHeader(bytes);
    }
  } catch (error) {
    throw new AssetError(error.code ?? "invalid_image", error.message, { path });
  }
  return { file, bytes, header };
}

/** Write one project image atomically, like the project save. */
async function writeImage(target, bytes) {
  const directory = dirname(target.path);
  const name = basename(target.path);
  const temporary = join(
    directory,
    `.${name}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`,
  );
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
    throw new AssetError("write_failed", `could not write ${target.relative}: ${error.message}`, {
      path: target.relative,
    });
  }
}

/** One read-only snapshot of the loaded document. */
async function snapshotOf(inner) {
  const result = await inner.call("animator_inspect", { mode: "snapshot" });
  const envelope = envelopeOf(result);
  if (result?.isError === true || envelope === null || envelope.ok !== true) {
    const code = typeof envelope?.error?.code === "string" ? envelope.error.code : "not_loaded";
    const message =
      typeof envelope?.error?.message === "string"
        ? envelope.error.message
        : "no document is loaded";
    throw new AssetError(code, message);
  }
  if (!Number.isSafeInteger(envelope.revision) || !isPlainObject(envelope.document)) {
    throw new AssetError("internal_error", "animator_inspect returned no document or revision");
  }
  return { revision: envelope.revision, document: envelope.document };
}

/** One `animator_apply` command at an exact base revision. */
async function applyCommand(inner, baseRevision, command) {
  const result = await inner.call("animator_apply", {
    base_revision: baseRevision,
    command,
  });
  const envelope = envelopeOf(result);
  if (result?.isError === true || envelope === null || envelope.ok !== true) {
    const error = isPlainObject(envelope?.error) ? envelope.error : { message: String(envelope) };
    throw new AssetError(
      typeof error.code === "string" ? error.code : "apply_failed",
      typeof error.message === "string" ? error.message : "animator_apply failed",
      { ...error, code: undefined, message: undefined },
    );
  }
  return envelope;
}

/** Replace one document at a revision, so texture declarations stay undoable. */
async function replaceDocument(inner, baseRevision, document) {
  return applyCommand(inner, baseRevision, { type: "replace_document", document });
}

/** Count the attachments that reference one asset, for the listing. */
function referenceCount(document, asset) {
  let count = 0;
  for (const skin of Array.isArray(document.skins) ? document.skins : []) {
    for (const slotSkin of Array.isArray(skin.slots) ? skin.slots : []) {
      for (const attachment of Array.isArray(slotSkin.attachments) ? slotSkin.attachments : []) {
        if (attachment?.kind?.asset === asset) count += 1;
      }
    }
  }
  return count;
}

/** Parse one action's allowed argument set. */
function parseArguments(args) {
  if (!isPlainObject(args)) throw new AssetError("invalid_argument", "arguments must be an object");
  const action = args.action;
  if (typeof action !== "string") {
    throw new AssetError("invalid_argument", "action must be a string", { path: "action" });
  }
  if (UNSUPPORTED_ASSET_ACTIONS.includes(action)) {
    throw new AssetError(
      "unsupported_operation",
      `animator_assets ${action} needs a connected editor browser tab or a ZIP transfer; the standalone server has no browser session`,
      {
        action,
        mode: "standalone",
        supported: [...STANDALONE_ASSET_ACTIONS],
      },
    );
  }
  if (!STANDALONE_ASSET_ACTIONS.includes(action)) {
    throw new AssetError(
      "invalid_argument",
      `action must be one of ${[...STANDALONE_ASSET_ACTIONS, ...UNSUPPORTED_ASSET_ACTIONS].join(", ")}`,
      { path: "action" },
    );
  }
  const allowed = {
    list: ["action", "include_sha256"],
    bind: ["action", "base_revision", "asset", "path", "rebind"],
    replace: ["action", "base_revision", "asset", "source"],
    unbind: ["action", "base_revision", "asset", "remove_file"],
    convert: ["action", "base_revision", "slot", "attachment", "threshold", "grid_step"],
  }[action];
  for (const key of Object.keys(args)) {
    if (!allowed.includes(key)) {
      throw new AssetError(
        "invalid_argument",
        `unknown argument ${key} for ${action}; allowed: ${allowed.join(", ")}`,
        { path: `arguments.${key}` },
      );
    }
  }
  const request = { action };
  if (action === "list") {
    if (args.include_sha256 !== undefined) {
      if (typeof args.include_sha256 !== "boolean") {
        throw new AssetError("invalid_argument", "include_sha256 must be a boolean", {
          path: "arguments.include_sha256",
        });
      }
      request.include_sha256 = args.include_sha256;
    }
    return request;
  }
  const revision = args.base_revision;
  if (!Number.isSafeInteger(revision) || revision < 0) {
    throw new AssetError("invalid_argument", "base_revision must be a non-negative integer", {
      path: "arguments.base_revision",
    });
  }
  request.base_revision = revision;
  if (action === "bind") {
    request.asset = assetId(args.asset);
    request.path = parseProjectPath(args.path);
    if (!IMAGE_EXTENSION.test(request.path)) {
      throw new AssetError("unsupported_format", "path must name a .png or .webp image", {
        path: "path",
      });
    }
    if (args.rebind !== undefined) {
      if (typeof args.rebind !== "boolean") {
        throw new AssetError("invalid_argument", "rebind must be a boolean", {
          path: "arguments.rebind",
        });
      }
      request.rebind = args.rebind;
    }
    return request;
  }
  if (action === "replace") {
    request.asset = assetId(args.asset);
    request.source = parseProjectPath(args.source);
    if (!IMAGE_EXTENSION.test(request.source)) {
      throw new AssetError("unsupported_format", "source must name a .png or .webp image", {
        path: "source",
      });
    }
    return request;
  }
  if (action === "unbind") {
    request.asset = assetId(args.asset);
    if (args.remove_file !== undefined) {
      if (typeof args.remove_file !== "boolean") {
        throw new AssetError("invalid_argument", "remove_file must be a boolean", {
          path: "arguments.remove_file",
        });
      }
      request.remove_file = args.remove_file;
    }
    return request;
  }
  // convert
  request.slot = assetId(args.slot);
  request.attachment = assetId(args.attachment);
  if (args.threshold !== undefined) {
    if (
      typeof args.threshold !== "number" ||
      !Number.isFinite(args.threshold) ||
      args.threshold < 0 ||
      args.threshold > 1
    ) {
      throw new AssetError("invalid_argument", "threshold must be a number in 0..1", {
        path: "arguments.threshold",
      });
    }
    request.threshold = args.threshold;
  }
  if (args.grid_step !== undefined) {
    if (
      !Number.isInteger(args.grid_step) ||
      args.grid_step < 1 ||
      args.grid_step > 65535
    ) {
      throw new AssetError("invalid_argument", "grid_step must be an integer in 1..65535", {
        path: "arguments.grid_step",
      });
    }
    request.grid_step = args.grid_step;
  }
  return request;
}

/**
 * Compose the standalone asset tool over one document owner.
 *
 * @param {{call: Function, close?: Function}} owner Document owner.
 * @param {{env?: Record<string, string|undefined>}} [options]
 * @returns {{call: Function, close?: Function}} Owner plus standalone assets.
 */
export function composeAssets(owner, { env = process.env } = {}) {
  if (owner === null || typeof owner !== "object" || typeof owner.call !== "function") {
    throw new TypeError("composeAssets(owner) requires an owner with { call }");
  }
  const inner = owner;
  const strict = scopedEditingFromEnv(env);

  /** Current project context from the shared project tool. */
  async function projectContext() {
    const result = await inner.call("animator_project", { operation: "context" });
    const envelope = envelopeOf(result);
    if (result?.isError === true || envelope === null || envelope.ok !== true) {
      const error = isPlainObject(envelope?.error) ? envelope.error : {};
      throw new AssetError(
        typeof error.code === "string" ? error.code : "project_unavailable",
        typeof error.message === "string"
          ? error.message
          : "no project context is configured",
      );
    }
    if (envelope.loaded !== true || typeof envelope.path !== "string") {
      throw new AssetError(
        "no_project",
        "open a project file with animator_project { operation: \"open\" } before using assets",
      );
    }
    return {
      root: envelope.root,
      path: envelope.path,
      revision: envelope.revision,
      dirty: envelope.dirty === true,
    };
  }

  /** List one declared asset, bounded to its header and file state. */
  async function describe(context, document, asset, value, includeSha256) {
    const entry = {
      asset,
      path: value,
      bound: false,
      references: referenceCount(document, asset),
      native_preview: false,
    };
    let path;
    try {
      path = documentPath(context, value);
    } catch (error) {
      entry.error = error.message;
      return entry;
    }
    entry.root_path = path;
    let headerBytes;
    let file;
    try {
      // Resolve through the guards so a symlink cannot leave the root.
      file = await resolveProjectFile(context.root, path);
      if (includeSha256) {
        headerBytes = await readFile(file.path);
      } else {
        const length = Math.min(30, file.info.size);
        headerBytes = Buffer.alloc(length);
        if (length > 0) {
          const handle = await openFile(file.path, "r");
          try {
            await handle.read(headerBytes, 0, length, 0);
          } finally {
            await handle.close();
          }
        }
      }
    } catch {
      return entry;
    }
    entry.bound = true;
    entry.bytes = file.info.size;
    if (includeSha256) entry.sha256 = sha256(headerBytes);
    try {
      const header = imageHeader(headerBytes);
      entry.mime = mimeOf(header.format);
      entry.width = header.width;
      entry.height = header.height;
      entry.native_preview = header.format === "png";
      if (header.format === "webp") {
        entry.note = "the native preview sidecar decodes PNG only; convert this asset to PNG to render it";
      }
    } catch (error) {
      Object.assign(entry, { error: error.message });
    }
    return entry;
  }

  async function listCall(request) {
    const context = await projectContext();
    const snapshot = await snapshotOf(inner);
    if (snapshot.revision !== context.revision) {
      throw new AssetError(
        "revision_conflict",
        `the document moved from ${context.revision} to ${snapshot.revision}; list again`,
        { expected: context.revision, actual: snapshot.revision },
      );
    }
    const textures = isPlainObject(snapshot.document.textures)
      ? snapshot.document.textures
      : {};
    const assets = Object.keys(textures).sort();
    const returned = assets.slice(0, MAX_ASSET_BINDINGS);
    const entries = [];
    for (const asset of returned) {
      entries.push(
        await describe(context, snapshot.document, asset, textures[asset], request.include_sha256 === true),
      );
    }
    return succeed({
      revision: snapshot.revision,
      project: context.path,
      path: context.path,
      assets: entries,
      total: assets.length,
      returned: entries.length,
      truncated: assets.length > returned.length,
      limits: {
        max_bindings: MAX_ASSET_BINDINGS,
        max_image_bytes: MAX_ASSET_BYTES,
        max_dimension: MAX_IMAGE_DIMENSION,
        max_pixels: MAX_IMAGE_PIXELS,
        max_convert_coverage: MAX_CONVERT_COVERAGE,
      },
      unsupported: [...UNSUPPORTED_ASSET_ACTIONS],
    });
  }

  async function bindCall(request) {
    const context = await projectContext();
    const snapshot = await snapshotOf(inner);
    if (snapshot.revision !== request.base_revision) {
      throw new AssetError(
        "revision_conflict",
        `base_revision ${request.base_revision} is stale`,
        { expected: request.base_revision, actual: snapshot.revision },
      );
    }
    const value = declaredPath(context, request.path);
    const source = await readImage(context.root, request.path);
    const textures = isPlainObject(snapshot.document.textures)
      ? { ...snapshot.document.textures }
      : {};
    const current = textures[request.asset];
    if (typeof current === "string") {
      if (current === value) {
        return succeed({
          revision: snapshot.revision,
          asset: request.asset,
          path: current,
          changed: false,
          bytes: source.bytes.length,
          mime: mimeOf(source.header.format),
          width: source.header.width,
          height: source.header.height,
          native_preview: source.header.format === "png",
        });
      }
      if (request.rebind !== true) {
        throw new AssetError(
          "already_bound",
          `${request.asset} is already declared as ${current}; pass rebind: true to re-point it`,
          { asset: request.asset, path: current, requested: value },
        );
      }
    } else if (Object.keys(textures).length >= MAX_ASSET_BINDINGS) {
      throw new AssetError(
        "too_many_assets",
        `the document already declares ${MAX_ASSET_BINDINGS} assets`,
        { max_bindings: MAX_ASSET_BINDINGS },
      );
    }
    // Re-pointing or declaring must still hold every region that names the
    // asset, exactly like a byte replacement.
    checkRegions(context, snapshot.document, request.asset, source.header.width, source.header.height);
    textures[request.asset] = value;
    const document = { ...snapshot.document, textures };
    const applied = await replaceDocument(inner, request.base_revision, document);
    return succeed({
      revision: applied.revision,
      asset: request.asset,
      path: value,
      changed: true,
      bytes: source.bytes.length,
      mime: mimeOf(source.header.format),
      width: source.header.width,
      height: source.header.height,
      native_preview: source.header.format === "png",
      ...(source.header.format === "webp"
        ? {
            note: "the native preview sidecar decodes PNG only; convert this asset to PNG to render it",
          }
        : {}),
    });
  }

  async function replaceCall(request) {
    const context = await projectContext();
    const snapshot = await snapshotOf(inner);
    if (snapshot.revision !== request.base_revision) {
      throw new AssetError(
        "revision_conflict",
        `base_revision ${request.base_revision} is stale`,
        { expected: request.base_revision, actual: snapshot.revision },
      );
    }
    const textures = isPlainObject(snapshot.document.textures)
      ? snapshot.document.textures
      : {};
    const declared = textures[request.asset];
    if (typeof declared !== "string") {
      throw new AssetError(
        "not_bound",
        `${request.asset} is not declared in document.textures; bind it first`,
        { asset: request.asset },
      );
    }
    const targetPath = documentPath(context, declared);
    const target = await resolveProjectTarget(context.root, targetPath);
    if (target.info === null) {
      throw new AssetError("file_not_found", `the bound file ${declared} does not exist`, {
        asset: request.asset,
        path: declared,
      });
    }
    await ensureTargetUnlocked(context, snapshot.document, target.path, declared);
    const source = await readImage(context.root, request.source);
    if (source.file.path === target.path) {
      throw new AssetError(
        "same_file",
        `source and the bound file ${declared} are the same file`,
        { asset: request.asset, path: declared },
      );
    }
    // Validate the complete new image before touching the bound bytes.
    checkRegions(context, snapshot.document, request.asset, source.header.width, source.header.height);
    const previous = await readFile(target.path);
    if (sha256(previous) === sha256(source.bytes)) {
      return succeed({
        revision: snapshot.revision,
        asset: request.asset,
        path: declared,
        changed: false,
        bytes: previous.length,
        sha256: sha256(previous),
        mime: mimeOf(source.header.format),
        width: source.header.width,
        height: source.header.height,
        native_preview: source.header.format === "png",
      });
    }
    await writeImage(target, source.bytes);
    return succeed({
      revision: snapshot.revision,
      asset: request.asset,
      path: declared,
      changed: true,
      bytes: source.bytes.length,
      sha256: sha256(source.bytes),
      mime: mimeOf(source.header.format),
      width: source.header.width,
      height: source.header.height,
      native_preview: source.header.format === "png",
      ...(source.header.format === "webp"
        ? {
            note: "the native preview sidecar decodes PNG only; convert this asset to PNG to render it",
          }
        : {}),
    });
  }

  async function unbindCall(request) {
    const context = await projectContext();
    const snapshot = await snapshotOf(inner);
    if (snapshot.revision !== request.base_revision) {
      throw new AssetError(
        "revision_conflict",
        `base_revision ${request.base_revision} is stale`,
        { expected: request.base_revision, actual: snapshot.revision },
      );
    }
    const textures = isPlainObject(snapshot.document.textures)
      ? { ...snapshot.document.textures }
      : {};
    const declared = textures[request.asset];
    if (typeof declared !== "string") {
      throw new AssetError("not_bound", `${request.asset} is not declared`, {
        asset: request.asset,
      });
    }
    let target = null;
    if (request.remove_file === true) {
      target = await resolveProjectTarget(context.root, documentPath(context, declared));
      await ensureTargetUnlocked(context, snapshot.document, target.path, declared);
      const shared = Object.entries(textures)
        .filter(([asset, value]) => asset !== request.asset && value === declared)
        .map(([asset]) => asset);
      if (shared.length > 0) {
        throw new AssetError(
          "shared_path",
          `${declared} is also declared by ${shared.join(", ")}; unbind without remove_file`,
          { asset: request.asset, path: declared, assets: shared },
        );
      }
    }
    delete textures[request.asset];
    const document = { ...snapshot.document, textures };
    if (Object.keys(textures).length === 0) delete document.textures;
    const applied = await replaceDocument(inner, request.base_revision, document);
    let fileRemoved = false;
    if (target !== null && target.info !== null) {
      try {
        await unlink(target.path);
        fileRemoved = true;
      } catch (error) {
        return succeed({
          revision: applied.revision,
          asset: request.asset,
          path: declared,
          removed: true,
          file_removed: false,
          warning: `the declaration was removed but ${declared} could not be deleted: ${error.message}`,
        });
      }
    }
    return succeed({
      revision: applied.revision,
      asset: request.asset,
      path: declared,
      removed: true,
      file_removed: fileRemoved,
      ...(request.remove_file === true
        ? { note: "undo restores the declaration; a deleted file stays deleted" }
        : {}),
    });
  }

  /** Find one attachment and the texture facts a conversion needs. */
  function findAttachment(document, slot, attachmentId) {
    for (const skin of Array.isArray(document.skins) ? document.skins : []) {
      for (const slotSkin of Array.isArray(skin.slots) ? skin.slots : []) {
        if (slotSkin.slot !== slot) continue;
        for (const attachment of Array.isArray(slotSkin.attachments) ? slotSkin.attachments : []) {
          if (attachment.id === attachmentId) return attachment;
        }
      }
    }
    return null;
  }

  async function convertCall(request) {
    const context = await projectContext();
    const snapshot = await snapshotOf(inner);
    if (snapshot.revision !== request.base_revision) {
      throw new AssetError(
        "revision_conflict",
        `base_revision ${request.base_revision} is stale`,
        { expected: request.base_revision, actual: snapshot.revision },
      );
    }
    const attachment = findAttachment(snapshot.document, request.slot, request.attachment);
    if (attachment === null) {
      throw new AssetError(
        "unknown_id",
        `slot ${request.slot} has no attachment ${request.attachment}`,
        { slot: request.slot, attachment: request.attachment },
      );
    }
    const kind = attachment.kind;
    if (!isPlainObject(kind) || kind.kind !== "image") {
      throw new AssetError(
        "not_an_image",
        `attachment ${request.attachment} is ${kind?.kind ?? "unknown"}, not an image attachment`,
        { slot: request.slot, attachment: request.attachment, kind: kind?.kind ?? null },
      );
    }
    const asset = kind.asset;
    const textures = isPlainObject(snapshot.document.textures)
      ? snapshot.document.textures
      : {};
    const declared = textures[asset];
    if (typeof declared !== "string") {
      throw new AssetError(
        "not_bound",
        `attachment ${request.attachment} names asset ${asset}, which is not declared in document.textures; bind it first`,
        { asset, attachment: request.attachment },
      );
    }
    const path = documentPath(context, declared);
    const source = await readImage(context.root, path);
    const region = Array.isArray(kind.region) ? kind.region : null;
    let mask;
    try {
      mask = readAlphaMask(source.bytes, region);
    } catch (error) {
      throw new AssetError(error.code ?? "invalid_image", error.message, {
        asset,
        path: declared,
        ...(region === null ? {} : { region }),
      });
    }
    const command = {
      type: "convert_image_attachment_to_mesh",
      slot: request.slot,
      attachment: request.attachment,
      alpha: {
        width: mask.width,
        height: mask.height,
        coverage: Array.from(mask.coverage),
      },
      ...(request.threshold === undefined ? {} : { threshold: request.threshold }),
      ...(request.grid_step === undefined ? {} : { grid_step: request.grid_step }),
    };
    // The command owns the revision check and the atomic replacement; a failed
    // call leaves the document, history and file bytes untouched.
    const applied = await applyCommand(inner, request.base_revision, command);
    let counts = null;
    try {
      const after = await snapshotOf(inner);
      const converted = findAttachment(after.document, request.slot, request.attachment);
      if (isPlainObject(converted?.kind) && Array.isArray(converted.kind.vertices)) {
        counts = {
          vertices: converted.kind.vertices.length,
          triangles: Array.isArray(converted.kind.triangles) ? converted.kind.triangles.length : 0,
        };
      }
    } catch {
      // The edit committed; the counts are a convenience, not a condition.
    }
    return succeed({
      revision: applied.revision,
      slot: request.slot,
      attachment: request.attachment,
      asset,
      path: declared,
      mask: { width: mask.width, height: mask.height },
      ...(region === null ? { region: null } : { region }),
      ...(counts ?? {}),
    });
  }

  return {
    async call(name, args) {
      if (name !== ASSETS_TOOL_NAME) return inner.call(name, args);
      let revision = 0;
      try {
        const request = parseArguments(args ?? {});
        revision = Number.isSafeInteger(request.base_revision) ? request.base_revision : 0;
        // Strict scoped editing authorizes only the typed selected edit. `list`
        // stays available because it only reads headers; every other action
        // either writes texture bytes or commits a declaration no revision
        // check can pin to the authorized clip, so it is refused before the
        // file or the store is touched.
        if (strict && request.action !== "list") {
          return fail(
            undefined,
            "unscoped_write",
            `strict scoped editing refuses animator_assets ${request.action}; a texture byte or declaration write cannot be proven to stay inside the authorized layer clip and mask`,
            { tool: ASSETS_TOOL_NAME, action: request.action, path: "action", mode: "standalone" },
          );
        }
        if (request.action === "list") return await listCall(request);
        if (request.action === "bind") return await bindCall(request);
        if (request.action === "replace") return await replaceCall(request);
        if (request.action === "unbind") return await unbindCall(request);
        return await convertCall(request);
      } catch (error) {
        if (error instanceof AssetError) {
          return fail(revision, error.code, error.message, error.details);
        }
        if (error instanceof ImageAlphaError) {
          return fail(revision, error.code, error.message);
        }
        if (error instanceof ProjectError) {
          return fail(revision, error.code, error.message, error.details);
        }
        return fail(
          revision,
          "asset_failed",
          error instanceof Error ? error.message : String(error),
        );
      }
    },
    ...(typeof owner.close === "function"
      ? { close: (...closeArgs) => owner.close(...closeArgs) }
      : {}),
  };
}
