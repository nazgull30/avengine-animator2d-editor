// File System Access API helpers.
//
// The browser owns directory handles; this module only speaks the small
// structural subset below, so the same code runs against a real
// `FileSystemDirectoryHandle` and against the mocks the tests use. Nothing here
// reads a URL or touches the network.

import { checkLimit, fail, type PortableIoLimits } from "./errors";
import { claimPath } from "./path";

export type PermissionStateName = "granted" | "denied" | "prompt";

export type WritableStreamLike = {
  write(data: Uint8Array | Blob | string): Promise<void>;
  close(): Promise<void>;
  abort?(reason?: unknown): Promise<void>;
};

export type FileHandleLike = {
  readonly kind?: string;
  readonly name: string;
  getFile(): Promise<File>;
  createWritable(options?: { keepExistingData?: boolean }): Promise<WritableStreamLike>;
};

export type DirectoryHandleLike = {
  readonly kind?: string;
  readonly name: string;
  getDirectoryHandle(
    name: string,
    options?: { create?: boolean },
  ): Promise<DirectoryHandleLike>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FileHandleLike>;
  values?(): AsyncIterableIterator<DirectoryHandleLike | FileHandleLike>;
  queryPermission?(descriptor: { mode: "read" | "readwrite" }): Promise<PermissionStateName>;
  requestPermission?(descriptor: {
    mode: "read" | "readwrite";
  }): Promise<PermissionStateName>;
};

const IGNORED_NAMES = new Set([".DS_Store", "Thumbs.db", "desktop.ini"]);

export type WalkedFile = {
  readonly path: string;
  readonly size: number;
  readonly handle: FileHandleLike;
};

/**
 * Walk one directory handle breadth-first, returning file handles keyed by
 * their project-relative path. Entry count, depth and total declared size are
 * bounded before any file content is read.
 */
export async function walkDirectory(
  root: DirectoryHandleLike,
  limits: PortableIoLimits,
  validate: (path: string) => string,
): Promise<Map<string, WalkedFile>> {
  if (typeof root?.getFileHandle !== "function")
    fail("source_unavailable", "directory handle is not readable");
  const files = new Map<string, WalkedFile>();
  const index = new Map<string, string>();
  let entries = 0;
  let totalBytes = 0;

  type Level = { path: string; handle: DirectoryHandleLike; depth: number };
  const queue: Level[] = [{ path: "", handle: root, depth: 0 }];
  while (queue.length > 0) {
    const level = queue.shift() as Level;
    if (typeof level.handle.values !== "function")
      fail("source_unavailable", "directory handle cannot be listed", {
        path: level.path || undefined,
      });
    for await (const entry of level.handle.values()) {
      entries += 1;
      if (entries > limits.maxEntries)
        fail("limit_exceeded", `project exceeds the ${limits.maxEntries}-file limit`, {
          detail: "entries",
        });
      const name = String(entry?.name ?? "");
      if (name.length === 0 || IGNORED_NAMES.has(name)) continue;
      const path = level.path === "" ? name : `${level.path}/${name}`;
      const validated = validate(path);
      if (entry.kind === "directory") {
        if (level.depth + 1 > limits.maxDepth)
          fail("limit_exceeded", `project exceeds the ${limits.maxDepth}-level limit`, {
            path: validated,
            detail: "depth",
          });
        queue.push({
          path: validated,
          handle: entry as DirectoryHandleLike,
          depth: level.depth + 1,
        });
        continue;
      }
      const file = entry as FileHandleLike;
      if (typeof file.getFile !== "function")
        fail("source_unavailable", "directory entry is not a file", { path: validated });
      // A listing can repeat a name or hold two names that differ only by case;
      // the Map below would silently collapse them, so claim before storing.
      claimPath(index, validated);
      let size = 0;
      try {
        size = (await file.getFile()).size;
      } catch (error) {
        fail("read_failed", `cannot stat "${validated}"`, {
          path: validated,
          cause: error,
        });
      }
      totalBytes += size;
      checkLimit(totalBytes, limits.maxTotalBytes, "project size", validated);
      files.set(validated, { path: validated, size, handle: file });
    }
  }
  return files;
}

/** Read one file handle as bytes, rejecting anything over `limit`. */
export async function readHandleBytes(
  handle: FileHandleLike,
  path: string,
  limit: number,
): Promise<Uint8Array> {
  let file: File;
  try {
    file = await handle.getFile();
  } catch (error) {
    fail("read_failed", `cannot open "${path}"`, { path, cause: error });
  }
  checkLimit(file.size, limit, `"${path}"`, path);
  try {
    return new Uint8Array(await file.arrayBuffer());
  } catch (error) {
    fail("read_failed", `cannot read "${path}"`, { path, cause: error });
  }
}

/** Read any Blob (File, or a slice of a ZIP blob) as bytes. */
export async function readBlobBytes(
  blob: Blob,
  path: string,
  limit: number,
): Promise<Uint8Array> {
  checkLimit(blob.size, limit, `"${path}"`, path);
  try {
    return new Uint8Array(await blob.arrayBuffer());
  } catch (error) {
    fail("read_failed", `cannot read "${path}"`, { path, cause: error });
  }
}

/** True when the handle already holds `path` as a file. */
export async function targetExists(
  root: DirectoryHandleLike,
  path: string,
): Promise<boolean> {
  const segments = path.split("/");
  let directory = root;
  for (const segment of segments.slice(0, -1)) {
    try {
      directory = await directory.getDirectoryHandle(segment);
    } catch {
      return false;
    }
  }
  try {
    await directory.getFileHandle(segments[segments.length - 1]);
    return true;
  } catch {
    return false;
  }
}

/** Every existing file in the target that a write would replace. */
export async function findWriteConflicts(
  root: DirectoryHandleLike,
  paths: readonly string[],
): Promise<string[]> {
  const conflicts: string[] = [];
  for (const path of paths) if (await targetExists(root, path)) conflicts.push(path);
  return conflicts;
}

/**
 * Require `readwrite` on the handle. Only call `requestPermission` from a user
 * gesture (`showDirectoryPicker({ mode: "readwrite" })` already grants it).
 */
export async function ensureWritePermission(
  root: DirectoryHandleLike,
): Promise<void> {
  if (typeof root?.getFileHandle !== "function")
    fail("source_unavailable", "directory handle is not writable");
  if (typeof root.queryPermission !== "function") return;
  let state: PermissionStateName;
  try {
    state = await root.queryPermission({ mode: "readwrite" });
  } catch (error) {
    fail("handle_not_permitted", "cannot query write permission", { cause: error });
  }
  if (state !== "granted")
    fail(
      "handle_not_permitted",
      "the project folder is not open for writing; pick it again with write access",
      { detail: state },
    );
}

/**
 * Write one file, creating its parent directories. The handle is obtained with
 * `create: true` and the stream is always closed, so a failed write leaves a
 * writable stream no longer open.
 */
export async function writeDirectoryFile(
  root: DirectoryHandleLike,
  path: string,
  bytes: Uint8Array,
): Promise<void> {
  const segments = path.split("/");
  let directory = root;
  for (const segment of segments.slice(0, -1)) {
    try {
      directory = await directory.getDirectoryHandle(segment, { create: true });
    } catch (error) {
      fail("write_failed", `cannot create the "${segment}" folder`, {
        path,
        cause: error,
      });
    }
  }
  const name = segments[segments.length - 1];
  let stream: WritableStreamLike | undefined;
  try {
    const file = await directory.getFileHandle(name, { create: true });
    stream = await file.createWritable();
    await stream.write(bytes);
    await stream.close();
    stream = undefined;
  } catch (error) {
    if (stream?.abort) {
      try {
        await stream.abort(error);
      } catch {
        // The write already failed; a second failure adds nothing.
      }
    }
    fail("write_failed", `cannot write "${path}"`, { path, cause: error });
  }
}
