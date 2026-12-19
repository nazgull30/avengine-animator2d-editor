// Portable project IO for the animator editor.
//
// A project is one directory (or one ZIP archive) that holds `animator.ron`
// plus the PNG/WebP files its optional top-level `textures` map refers to. This
// module opens such a project for a directory handle, a `webkitdirectory`
// FileList or a ZIP blob, hands out its document bytes and a lazy texture
// lookup, and writes it back without ever re-encoding a payload byte.
//
// Guarantees:
// - no network access, no absolute paths, no path escape (see `path.ts`);
// - every read is bounded by `PortableIoLimits` before bytes are allocated;
// - ZIP entries are indexed from the central directory and inflated only when
//   requested, in memory, with the declared size and CRC verified;
// - writes reuse unchanged payload bytes exactly, write `animator.ron` last,
//   and never delete anything.
//
// The UI contract is `reports/portableio/api.md` in the role report directory
// and `README.md` next to this file.

import {
  checkLimit,
  fail,
  PortableIoError,
  resolveLimits,
  type PortableIoLimits,
} from "./errors";
import {
  claimPath,
  pathIndex,
  validateAssetId,
  validateRelativePath,
  validateTextureMap,
} from "./path";
import {
  ensureWritePermission,
  findWriteConflicts,
  readBlobBytes,
  readHandleBytes,
  walkDirectory,
  writeDirectoryFile,
  type DirectoryHandleLike,
} from "./directory";
import { buildZip, readZipEntry, readZipIndex, type ZipEntry } from "./zip";

export { PortableIoError, DEFAULT_LIMITS, type PortableIoErrorCode, type PortableIoLimits } from "./errors";
export {
  MAX_ASSET_ID_LENGTH,
  TEXTURE_EXTENSIONS,
  validateAssetId,
  validateRelativePath,
  validateTextureMap,
} from "./path";
export {
  ensureWritePermission,
  readBlobBytes,
  readHandleBytes,
  type DirectoryHandleLike,
  type FileHandleLike,
  type WritableStreamLike,
} from "./directory";

/** The document file name at the project root. Paths are relative to it. */
export const DOCUMENT_PATH = "animator.ron";

/**
 * The third-party terms a licensed project keeps beside its document. It is
 * copied byte for byte and is never treated as project data: it carries no
 * asset id, no path grammar rule and no re-encoding.
 */
export const LICENSE_PATH = "license.txt";

export type TextureMap = Readonly<Record<string, string>>;

export type ProjectFileInfo = {
  readonly path: string;
  readonly size: number;
};

type Entry = {
  readonly path: string;
  readonly size: number;
  read(): Promise<Uint8Array>;
};

export type ProjectTextures = {
  /** Asset id to canonical relative path, both validated. */
  readonly paths: ReadonlyMap<string, string>;
  has(asset: string): boolean;
  /** Lazily read a texture payload; safe to call repeatedly. */
  blob(asset: string): Promise<Blob>;
  /** The same payload as a `File`, ready for `ImageAssets.load`. */
  file(asset: string): Promise<File>;
};

export type ProjectSource = {
  readonly kind: "directory" | "zip";
  readonly documentPath: typeof DOCUMENT_PATH;
  readonly files: readonly ProjectFileInfo[];
  /** Exact `animator.ron` bytes. */
  readDocument(): Promise<Uint8Array>;
  /** Exact `animator.ron` bytes decoded as strict UTF-8. */
  readDocumentText(): Promise<string>;
  /** Exact bytes of one listed project file. */
  readFile(path: string): Promise<Uint8Array>;
  /** Bind a declared `textures` map to this project's files. */
  bindTextures(textures: TextureMap): ProjectTextures;
  /** Drop cached texture payloads. */
  clearCache(): void;
};

export type OpenOptions = {
  readonly limits?: Partial<PortableIoLimits>;
};

export type OpenFileListOptions = OpenOptions & {
  /**
   * Remove the single common first path segment a `webkitdirectory` FileList
   * adds (`mygame/parts/body.png` becomes `parts/body.png`). Defaults to true;
   * pass false when the names are already project-relative.
   */
  readonly stripRoot?: boolean;
};

const MIME: Record<string, string> = {
  png: "image/png",
  webp: "image/webp",
};

const IGNORED_BASENAMES = new Set([".DS_Store", "Thumbs.db", "desktop.ini"]);

function basename(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? path : path.slice(slash + 1);
}

/** Copy bytes into an ArrayBuffer-backed view, the shape `Blob` accepts. */
function blobPart(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  return new Uint8Array(bytes);
}

function ignored(path: string): boolean {
  return (
    path.startsWith("__MACOSX/") ||
    path === "__MACOSX" ||
    IGNORED_BASENAMES.has(basename(path))
  );
}

function pathRules(limits: PortableIoLimits) {
  return { limits, what: "project path" } as const;
}

/** Reject a payload that is not the image its extension claims. */
function checkImageMagic(bytes: Uint8Array, path: string): void {
  const extension = path.slice(path.lastIndexOf(".") + 1);
  const png =
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a;
  const webp =
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50;
  if ((extension === "png" && png) || (extension === "webp" && webp)) return;
  fail("texture_invalid", `"${path}" is not a ${extension.toUpperCase()} image`, {
    path,
  });
}

function makeSource(
  kind: ProjectSource["kind"],
  entries: Map<string, Entry>,
  limits: PortableIoLimits,
): ProjectSource {
  if (!entries.has(DOCUMENT_PATH))
    fail("document_missing", `the project has no ${DOCUMENT_PATH} at its root`);
  const blobs = new Map<string, Blob>();
  const files: ProjectFileInfo[] = [...entries.values()]
    .map((entry) => ({ path: entry.path, size: entry.size }))
    .sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));

  async function readDocument(): Promise<Uint8Array> {
    const entry = entries.get(DOCUMENT_PATH) as Entry;
    const bytes = await entry.read();
    checkLimit(bytes.length, limits.maxDocumentBytes, DOCUMENT_PATH, DOCUMENT_PATH);
    if (bytes.length === 0)
      fail("document_empty", `${DOCUMENT_PATH} is empty`, { path: DOCUMENT_PATH });
    return bytes;
  }

  return {
    kind,
    documentPath: DOCUMENT_PATH,
    files,
    readDocument,
    async readDocumentText() {
      const bytes = await readDocument();
      try {
        return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch (error) {
        fail("document_invalid_utf8", `${DOCUMENT_PATH} is not valid UTF-8`, {
          path: DOCUMENT_PATH,
          cause: error,
        });
      }
    },
    async readFile(path: string): Promise<Uint8Array> {
      const validated = validateRelativePath(path, pathRules(limits));
      const entry = entries.get(validated);
      if (!entry)
        fail("read_failed", `"${validated}" is not in this project`, { path: validated });
      return entry.read();
    },
    bindTextures(textures: TextureMap): ProjectTextures {
      const declared = validateTextureMap(textures, limits);
      const paths = new Map<string, string>();
      for (const [asset, path] of Object.entries(declared)) {
        const entry = entries.get(path);
        if (!entry)
          fail(
            "texture_missing",
            `textures.${asset} refers to "${path}", which is not in the project`,
            { path },
          );
        checkLimit(entry.size, limits.maxTextureBytes, `"${path}"`, path);
        paths.set(asset, path);
      }
      async function readBlob(asset: string): Promise<Blob> {
        const path = paths.get(validateAssetId(asset, "asset id"));
        if (path === undefined)
          fail("texture_missing", `"${asset}" has no texture in this project`, {
            path: asset,
          });
        const cached = blobs.get(path);
        if (cached) return cached;
        const entry = entries.get(path) as Entry;
        const bytes = await entry.read();
        checkLimit(bytes.length, limits.maxTextureBytes, `"${path}"`, path);
        checkImageMagic(bytes, path);
        const extension = path.slice(path.lastIndexOf(".") + 1);
        const blob = new Blob([blobPart(bytes)], {
          type: MIME[extension] ?? "application/octet-stream",
        });
        blobs.set(path, blob);
        return blob;
      }

      return {
        paths,
        has: (asset: string) => paths.has(validateAssetId(asset, "asset id")),
        blob: readBlob,
        async file(asset: string): Promise<File> {
          const path = paths.get(validateAssetId(asset, "asset id"));
          if (path === undefined)
            fail("texture_missing", `"${asset}" has no texture in this project`, {
              path: asset,
            });
          const blob = await readBlob(asset);
          return new File([blob], basename(path), { type: blob.type });
        },
      };
    },
    clearCache() {
      blobs.clear();
    },
  };
}

/**
 * Open a project from a `FileSystemDirectoryHandle`. The handle is walked once,
 * bounded; document and texture bytes are read only on demand.
 */
export async function openProjectDirectory(
  handle: DirectoryHandleLike,
  options: OpenOptions = {},
): Promise<ProjectSource> {
  const limits = resolveLimits(options.limits);
  const walked = await walkDirectory(handle, limits, (path) =>
    validateRelativePath(path, pathRules(limits)),
  );
  const entries = new Map<string, Entry>();
  const index = new Map<string, string>();
  for (const [path, file] of walked) {
    if (ignored(path)) continue;
    claimPath(index, path);
    if (file.size > limits.maxArchiveBytes)
      fail("limit_exceeded", `"${path}" is larger than the archive limit`, { path });
    entries.set(path, {
      path,
      size: file.size,
      // The document gets its own tighter bound so a huge animator.ron is
      // refused before it is read, not after.
      read: () =>
        readHandleBytes(
          file.handle,
          path,
          path === DOCUMENT_PATH ? limits.maxDocumentBytes : limits.maxTotalBytes,
        ),
    });
  }
  return makeSource("directory", entries, limits);
}

export type FileListEntryLike = {
  readonly name: string;
  readonly size: number;
  readonly webkitRelativePath?: string;
  arrayBuffer(): Promise<ArrayBuffer>;
};

/**
 * Open a project from a `<input type="file" webkitdirectory>` list (or any
 * iterable of file-like objects). Nothing is read until it is requested.
 */
export async function openProjectFileList(
  list: Iterable<FileListEntryLike>,
  options: OpenFileListOptions = {},
): Promise<ProjectSource> {
  const limits = resolveLimits(options.limits);
  const stripRoot = options.stripRoot ?? true;
  const items: { raw: string; file: FileListEntryLike }[] = [];
  let count = 0;
  for (const file of list) {
    count += 1;
    if (count > limits.maxEntries)
      fail("limit_exceeded", `project exceeds the ${limits.maxEntries}-file limit`, {
        detail: "entries",
      });
    const relative = (file.webkitRelativePath ?? "").trim();
    const raw = relative.length > 0 ? relative : String(file.name ?? "");
    if (raw.length === 0) fail("path_invalid", "a selected file has no name");
    if (typeof file.size === "number") checkLimit(file.size, limits.maxArchiveBytes, raw, raw);
    items.push({ raw: raw.replace(/^\/+/, ""), file });
  }
  if (stripRoot) {
    const firsts = new Set(items.map(({ raw }) => raw.split("/")[0]));
    const nested = items.every(({ raw }) => raw.split("/").length > 1);
    if (nested && firsts.size === 1) {
      const [root] = [...firsts];
      for (const item of items)
        item.raw = item.raw.slice(root.length + 1);
    }
  }

  const entries = new Map<string, Entry>();
  const index = new Map<string, string>();
  for (const { raw, file } of items) {
    const path = validateRelativePath(raw, pathRules(limits));
    if (ignored(path)) continue;
    claimPath(index, path);
    entries.set(path, {
      path,
      size: typeof file.size === "number" ? file.size : 0,
      async read(): Promise<Uint8Array> {
        let bytes: Uint8Array;
        try {
          bytes = new Uint8Array(await file.arrayBuffer());
        } catch (error) {
          fail("read_failed", `cannot read "${path}"`, { path, cause: error });
        }
        checkLimit(bytes.length, limits.maxTotalBytes, `"${path}"`, path);
        return bytes;
      },
    });
  }
  return makeSource("directory", entries, limits);
}

/**
 * Open a project from a ZIP blob. Only the central directory is read up front;
 * each payload is inflated on demand, bounded and CRC-checked. Nothing is
 * extracted to disk.
 */
export async function openProjectZip(
  file: Blob,
  options: OpenOptions = {},
): Promise<ProjectSource> {
  const limits = resolveLimits(options.limits);
  checkLimit(file.size, limits.maxArchiveBytes, "archive", DOCUMENT_PATH);
  const archive = await readBlobBytes(file, DOCUMENT_PATH, limits.maxArchiveBytes);
  const zipIndex = readZipIndex(archive, limits);
  const byName = new Map<string, ZipEntry>();
  for (const entry of zipIndex.entries) {
    if (entry.name.endsWith("/")) continue;
    byName.set(entry.name, entry);
  }

  const entries = new Map<string, Entry>();
  const index = new Map<string, string>();
  for (const [name, entry] of byName) {
    const path = validateRelativePath(name, pathRules(limits));
    if (ignored(path)) continue;
    claimPath(index, path);
    // Declared sizes are bounded per role before any payload is inflated.
    if (path === DOCUMENT_PATH)
      checkLimit(entry.uncompressedSize, limits.maxDocumentBytes, DOCUMENT_PATH, path);
    else if (path.endsWith(".png") || path.endsWith(".webp"))
      checkLimit(entry.uncompressedSize, limits.maxTextureBytes, `"${path}"`, path);
    entries.set(path, {
      path,
      size: entry.uncompressedSize,
      async read(): Promise<Uint8Array> {
        const bytes = readZipEntry(archive, entry, limits);
        checkLimit(bytes.length, limits.maxTotalBytes, `"${path}"`, path);
        return bytes;
      },
    });
  }
  return makeSource("zip", entries, limits);
}

export type TextureBytesSource = (
  asset: string,
  path: string,
) => Promise<Uint8Array | Blob | File | null | undefined>;

export type ProjectSaveInput = {
  /** Exact document bytes; the serializer is the caller's, not this module's. */
  readonly documentText: string | Uint8Array;
  /** Declared `textures` map, default empty. */
  readonly textures?: TextureMap;
  /** Bytes for declared paths the source project does not already hold. */
  readonly readTexture?: TextureBytesSource;
  /**
   * Exact `license.txt` bytes a save must carry, when the caller holds them
   * already: a rig offered by an example pack has no project source on disk,
   * so the terms travel with the open project instead. Nullish keeps the
   * source project's own `license.txt`, if it has one.
   */
  readonly license?: Uint8Array | null;
  /**
   * Extra project files a save must carry unchanged beside the document, such
   * as an opened `*.atlas.json` record. Third-party and machine-authored
   * bytes are copied verbatim, so members this editor does not model survive
   * a directory save and a ZIP export alike.
   */
  readonly extraFiles?: readonly ProjectWriteFile[];
};

export type ProjectWriteFile = {
  readonly path: string;
  readonly bytes: Uint8Array;
};

export type ProjectWritePlan = {
  /** Files to write; `animator.ron` is always last. */
  readonly writes: readonly ProjectWriteFile[];
  readonly totalBytes: number;
  /** Paths whose bytes are reused unchanged from the source project. */
  readonly reused: readonly string[];
  readonly textures: Readonly<Record<string, string>>;
};

async function toTextureBytes(
  value: Uint8Array | Blob | File,
  path: string,
  limits: PortableIoLimits,
): Promise<Uint8Array> {
  if (value instanceof Uint8Array) return value;
  if (typeof Blob !== "undefined" && value instanceof Blob)
    return readBlobBytes(value, path, limits.maxTextureBytes);
  fail("texture_invalid", `readTexture returned an unsupported value for "${path}"`, {
    path,
  });
}

/**
 * Bytes for one declared texture path.
 *
 * A supplied `readTexture` wins over the source project, because a user may
 * have replaced the art without changing the path; the source is only a
 * fallback when the callback is absent or returns nullish. A plan with no
 * source (Save As, or a ZIP of a never-saved rig) therefore works from the
 * callback alone.
 */
async function textureBytes(
  source: ProjectSource | null,
  asset: string,
  path: string,
  input: ProjectSaveInput,
  limits: PortableIoLimits,
  reused: string[],
): Promise<Uint8Array> {
  let bytes: Uint8Array | undefined;
  if (input.readTexture) {
    const value = await input.readTexture(asset, path);
    if (value != null) bytes = await toTextureBytes(value, path, limits);
  }
  if (bytes === undefined) {
    const existing = source?.files.find((file) => file.path === path);
    if (existing && source) {
      bytes = await source.readFile(path);
      reused.push(path);
    }
  }
  if (bytes === undefined)
    fail("texture_missing", `textures.${asset} refers to "${path}", which is missing`, {
      path,
    });
  checkLimit(bytes.length, limits.maxTextureBytes, `"${path}"`, path);
  checkImageMagic(bytes, path);
  return new Uint8Array(bytes);
}

/**
 * Exact `license.txt` bytes a save must carry, or undefined when the project
 * has none. Explicit bytes win because a rig opened from an example pack holds
 * its terms in memory; otherwise the source project's own file is reused
 * unchanged. Third-party text is never re-encoded, so CRLF and every other byte
 * survive a folder write and a ZIP export alike.
 */
async function licenceBytes(
  source: ProjectSource | null,
  input: ProjectSaveInput,
  limits: PortableIoLimits,
  reused: string[],
): Promise<Uint8Array | undefined> {
  if (input.license != null) {
    if (!(input.license instanceof Uint8Array))
      fail("read_failed", `${LICENSE_PATH} must be bytes, not ${typeof input.license}`, {
        path: LICENSE_PATH,
      });
    const bytes = new Uint8Array(input.license);
    checkLimit(bytes.length, limits.maxDocumentBytes, LICENSE_PATH, LICENSE_PATH);
    return bytes;
  }
  if (!source?.files.some(({ path }) => path === LICENSE_PATH)) return undefined;
  const bytes = await source.readFile(LICENSE_PATH);
  checkLimit(bytes.length, limits.maxDocumentBytes, LICENSE_PATH, LICENSE_PATH);
  reused.push(LICENSE_PATH);
  return new Uint8Array(bytes);
}

/**
 * Collect every byte a save needs before anything is written, so a missing or
 * oversized texture fails without a partially updated folder. Texture paths are
 * written in sorted order and `animator.ron` last. `source` may be null for
 * Save As and for a ZIP export of a rig that was never opened from disk.
 */
export async function planProjectWrite(
  source: ProjectSource | null,
  input: ProjectSaveInput,
  options: OpenOptions = {},
): Promise<ProjectWritePlan> {
  const limits = resolveLimits(options.limits);
  const textures = validateTextureMap(input.textures ?? {}, limits);
  let documentBytes: Uint8Array;
  if (typeof input.documentText === "string") {
    documentBytes = new TextEncoder().encode(input.documentText);
  } else if (input.documentText instanceof Uint8Array) {
    documentBytes = new Uint8Array(input.documentText);
  } else {
    fail("document_empty", `${DOCUMENT_PATH} must be text or bytes`, {
      path: DOCUMENT_PATH,
    });
  }
  if (documentBytes.length === 0)
    fail("document_empty", `${DOCUMENT_PATH} is empty`, { path: DOCUMENT_PATH });
  checkLimit(documentBytes.length, limits.maxDocumentBytes, DOCUMENT_PATH, DOCUMENT_PATH);
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(documentBytes);
  } catch (error) {
    fail("document_invalid_utf8", `${DOCUMENT_PATH} is not valid UTF-8`, {
      path: DOCUMENT_PATH,
      cause: error,
    });
  }

  const writes: ProjectWriteFile[] = [];
  const reused: string[] = [];
  const index = new Map<string, string>();
  claimPath(index, DOCUMENT_PATH);
  let totalBytes = 0;
  const paths = [...new Set(Object.values(textures))].sort();
  for (const path of paths) {
    const asset = Object.entries(textures).find(([, value]) => value === path)?.[0];
    if (asset === undefined)
      fail("path_invalid", `"${path}" is not declared by any asset`, { path });
    const bytes = await textureBytes(source, asset, path, input, limits, reused);
    totalBytes += bytes.length;
    checkLimit(totalBytes, limits.maxTotalBytes, "project size", path);
    writes.push({ path, bytes });
  }
  // The licence sits next to the document and travels with it: source bytes,
  // or the terms the open project was offered with. Either way it is written
  // unchanged, line endings included.
  const licence = await licenceBytes(source, input, limits, reused);
  if (licence) {
    totalBytes += licence.length;
    checkLimit(totalBytes, limits.maxTotalBytes, "project size", LICENSE_PATH);
    writes.push({ path: LICENSE_PATH, bytes: licence });
  }
  // Files the caller already holds, such as an opened atlas record, travel
  // unchanged beside the document. Their bytes are never re-encoded, so
  // members this editor does not model round-trip exactly.
  for (const extra of input.extraFiles ?? []) {
    if (index.has(extra.path)) continue;
    validateRelativePath(extra.path, {
      limits,
      what: "project file",
    });
    claimPath(index, extra.path);
    const bytes = new Uint8Array(extra.bytes);
    checkLimit(bytes.length, limits.maxDocumentBytes, `"${extra.path}"`, extra.path);
    totalBytes += bytes.length;
    checkLimit(totalBytes, limits.maxTotalBytes, "project size", extra.path);
    writes.push({ path: extra.path, bytes });
  }
  totalBytes += documentBytes.length;
  checkLimit(totalBytes, limits.maxTotalBytes, "project size", DOCUMENT_PATH);
  writes.push({ path: DOCUMENT_PATH, bytes: documentBytes });
  return { writes, totalBytes, reused, textures };
}

/** Existing files in the target folder that a plan would replace. */
export async function inspectProjectTarget(
  handle: DirectoryHandleLike,
  plan: ProjectWritePlan,
): Promise<{ conflicts: readonly string[] }> {
  if (typeof handle?.getFileHandle !== "function")
    fail("source_unavailable", "directory handle is not writable");
  return {
    conflicts: await findWriteConflicts(
      handle,
      plan.writes.map((write) => write.path),
    ),
  };
}

export type WriteProjectOptions = OpenOptions & {
  /**
   * Overwrite confirmation, owned by the UI. Called once with every existing
   * file the plan replaces; the write proceeds only when it resolves true.
   */
  readonly confirm?: (conflicts: readonly string[]) => Promise<boolean>;
  readonly onProgress?: (path: string, index: number, total: number) => void;
};

/**
 * Write a plan into a directory handle. Requires `readwrite`, asks before
 * replacing anything, writes `animator.ron` last and reports every file already
 * written when a write fails. It never deletes a file.
 */
export async function writeProjectDirectory(
  handle: DirectoryHandleLike,
  plan: ProjectWritePlan,
  options: WriteProjectOptions = {},
): Promise<{ written: readonly string[]; conflicts: readonly string[] }> {
  if (plan.writes.length === 0)
    fail("write_failed", "the plan has nothing to write", { detail: "empty plan" });
  if (plan.writes[plan.writes.length - 1].path !== DOCUMENT_PATH)
    fail("write_failed", `the plan must write ${DOCUMENT_PATH} last`, {
      path: DOCUMENT_PATH,
    });
  const limits = resolveLimits(options.limits);
  let totalBytes = 0;
  for (const write of plan.writes) {
    validateRelativePath(write.path, pathRules(limits));
    totalBytes += write.bytes.length;
  }
  checkLimit(totalBytes, limits.maxTotalBytes, "project size", DOCUMENT_PATH);

  await ensureWritePermission(handle);
  const { conflicts } = await inspectProjectTarget(handle, plan);
  if (conflicts.length > 0) {
    if (!options.confirm)
      fail(
        "confirm_required",
        `the folder already holds ${conflicts.length} file(s) this save would replace`,
        { partial: conflicts, detail: "overwrite" },
      );
    let allowed = false;
    try {
      allowed = (await options.confirm([...conflicts])) === true;
    } catch (error) {
      fail("confirm_declined", "overwrite confirmation failed", { cause: error });
    }
    if (!allowed)
      fail("confirm_declined", "save cancelled: existing files were not replaced", {
        partial: conflicts,
      });
  }

  const written: string[] = [];
  for (let index = 0; index < plan.writes.length; index += 1) {
    const write = plan.writes[index];
    try {
      await writeDirectoryFile(handle, write.path, write.bytes);
    } catch (error) {
      const partial = [...written];
      const failed =
        error instanceof PortableIoError
          ? error
          : new PortableIoError("write_failed", `cannot write "${write.path}"`, {
              path: write.path,
              cause: error,
            });
      throw new PortableIoError(
        "write_failed",
        `${failed.message}${partial.length > 0 ? ` (${partial.length} file(s) were already written)` : ""}`,
        { path: write.path, partial, cause: failed.cause ?? failed },
      );
    }
    written.push(write.path);
    options.onProgress?.(write.path, index, plan.writes.length);
  }
  return { written, conflicts };
}

export type ZipExportOptions = {
  /** `deflate` (default) compresses when smaller; `store` keeps it uncompressed. */
  readonly compression?: "deflate" | "store";
  readonly level?: number;
  readonly date?: Date;
};

/**
 * Build a ZIP archive for a plan. Payload bytes are copied unchanged, so
 * re-importing the archive returns byte-identical document and texture bytes.
 */
export function buildProjectZip(
  plan: ProjectWritePlan,
  options: ZipExportOptions = {},
): Blob {
  const bytes = buildZip(
    plan.writes.map((write) => ({ path: write.path, bytes: write.bytes })),
    options,
  );
  return new Blob([blobPart(bytes)], { type: "application/zip" });
}

/** True when `error` came from this module. */
export function isPortableIoError(error: unknown): error is PortableIoError {
  return error instanceof PortableIoError;
}

export { pathIndex };
