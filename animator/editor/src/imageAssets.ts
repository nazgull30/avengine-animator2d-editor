import { imageHeaderPixels } from "./imageHeader";
import { decodeImage, type DecodedImage } from "./decodedImage";

export type AssetId = string;
export type ImageRegion = readonly [number, number, number, number];

/** Rectangle inside a decoded bitmap, in the coordinates a project region stores. */
export type ImageViewRegion = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};

/**
 * Renderer-neutral view of one image or one region of it: the decoded bitmap a
 * renderer uploads or draws, plus the source rectangle to read from it.
 */
export type ImageView = {
  readonly width: number;
  readonly height: number;
  /** Borrowed from the decoded image until the asset is replaced. */
  readonly bitmap: ImageBitmap;
  readonly region: ImageViewRegion;
};

/** The two byte changes a document lock can refuse. */
export type ByteAction = "replace" | "remove";

/**
 * Reason a byte change is refused, or `null` when it may proceed.
 *
 * The editor installs one built from the document snapshot, so a locked
 * texture keeps its bytes without this module knowing what a lock is. The
 * answer is computed before a decode starts and before any binding moves, so a
 * refusal changes neither bytes nor history.
 */
export type ByteGuard = (id: AssetId, action: ByteAction) => string | null;

type Entry = {
  file: File;
  image: DecodedImage;
  /** Neutral views, cached so repeated region requests share one object. */
  views: Map<string, ImageView>;
};

function release(entry: Entry) {
  entry.views.clear();
  entry.image.dispose();
}

async function decode(file: File) {
  // File names and MIME labels are not authoritative. Never load a URL.
  const header = new Uint8Array(await file.slice(0, 30).arrayBuffer());
  // Dimensions are bounded before untrusted bytes reach the bitmap decoder.
  imageHeaderPixels(header);
  return decodeImage(file);
}

/**
 * A stored region must name whole pixels inside the decoded image, so an atlas
 * frame or preview can never read past the bitmap or sample leftover texels.
 */
function regionRect(
  id: AssetId,
  image: DecodedImage,
  region: ImageRegion,
): ImageViewRegion | string {
  if (
    !Array.isArray(region) ||
    region.length !== 4 ||
    !Array.from(region).every(
      (n) => Number.isInteger(n) && n >= 0 && n <= 65535,
    )
  )
    return `${id}: invalid image region`;
  const [x, y, width, height] = region;
  if (
    !width ||
    !height ||
    x + width > image.width ||
    y + height > image.height
  )
    return `${id}: invalid image region`;
  return { x, y, width, height };
}

export class ImageAssets {
  private entries = new Map<AssetId, Entry>();
  private pending = new Map<AssetId, symbol>();
  private failures = new Map<AssetId, string>();
  private listeners = new Set<() => void>();
  private revisions = new Map<AssetId, number>();
  private published = 0;
  private started = 0;

  /** Includes failed replacements, which leave the published generation intact. */
  get loadStarts() { return this.started; }
  get loading() { return this.pending.size !== 0; }

  private disposed = false;

  /**
   * Bumped on every publish, clear and dispose. Capture it before an async
   * step and compare afterwards to detect a stale view; `load` additionally
   * returns `false` when its own decode was superseded.
   */
  get generation(): number {
    return this.published;
  }

  /** Generation that last published this asset; `0` when it holds none. */
  revision(id: AssetId): number {
    return this.entries.has(id) ? (this.revisions.get(id) ?? 0) : 0;
  }

  ids(): readonly AssetId[] {
    return [...this.entries.keys()].sort();
  }

  subscribe(listener: () => void) {
    if (!this.disposed) this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** The document's refusal for replacing this binding's bytes, if any. */
  private byteGuard: ByteGuard | null = null;

  private notify() {
    for (const listener of this.listeners) listener();
  }

  /** The exact bytes this asset was loaded from, unchanged. */
  file(id: AssetId) {
    return this.entries.get(id)?.file;
  }

  blob(id: AssetId): Blob | undefined {
    return this.entries.get(id)?.file;
  }
  /**
   * Install the refusal a locked texture answers with, or `null` to lift it.
   * The editor rebuilds it from every snapshot, so locking and unlocking take
   * effect on the next byte change without reopening the project.
   */
  setByteGuard(guard: ByteGuard | null) {
    this.byteGuard = guard;
  }

  /** Reason a byte change is refused right now, or `null` when it may proceed. */
  byteRefusal(id: AssetId, action: ByteAction): string | null {
    try {
      return this.byteGuard?.(id, action) ?? null;
    } catch {
      // A guard that cannot answer must never become a reason to lose bytes.
      return null;
    }
  }

  /**
   * Answer for a locked texture before its bytes are read or replaced.
   *
   * A lock covers the file this binding already holds: replacing those bytes
   * would change the locked texture itself, so the request stops before the
   * decode, publishes nothing and leaves the previous image in place. A first
   * binding is not refused, because opening a project binds the bytes its own
   * document declares.
   */
  private refuseReplace(id: AssetId) {
    if (!this.entries.has(id)) return;
    const refusal = this.byteRefusal(id, "replace");
    if (refusal) throw Error(refusal);
  }

  /** Last request wins; a superseded decode returns false and publishes nothing. */
  async load(id: AssetId, file: File): Promise<boolean> {
    if (this.disposed) throw Error("ImageAssets disposed");
    if (!/^[A-Za-z_][A-Za-z0-9_.:-]{0,127}$/.test(id))
      throw Error("invalid AssetId");
    this.refuseReplace(id);
    const request = Symbol();
    this.started++;
    this.pending.set(id, request);
    let next: Entry;
    let image: DecodedImage | undefined;
    try {
      image = await decode(file);
      if (this.pending.get(id) !== request) {
        image.dispose();
        return false;
      }
      next = {
        file,
        image,
        views: new Map(),
      };
    } catch (error) {
      image?.dispose();
      if (this.pending.get(id) !== request) return false;
      this.pending.delete(id);
      const message = `${id}: invalid PNG/WebP`;
      if (!this.entries.has(id)) {
        this.failures.set(id, message);
        this.published += 1;
        this.notify();
      }
      throw Error(message, { cause: error });
    }
    this.pending.delete(id);
    this.failures.delete(id);
    const previous = this.entries.get(id);
    this.entries.set(id, next);
    this.revisions.set(id, ++this.published);
    if (previous) release(previous);
    this.notify();
    return true;
  }

  /**
   * Drop one image and its bytes; a pending load for it can no longer publish.
   *
   * A locked texture keeps its file, so the drop is refused with the lock's
   * reason before anything is released; a pending load for an unlocked asset
   * can no longer publish.
   */
  clear(id: AssetId): boolean {
    if (this.disposed) return false;
    const refusal = this.entries.has(id) ? this.byteRefusal(id, "remove") : null;
    if (refusal) throw Error(refusal);
    const hadPending = this.pending.delete(id);
    const entry = this.entries.get(id);
    const hadFailure = this.failures.delete(id);
    if (!entry && !hadPending && !hadFailure) return false;
    this.entries.delete(id);
    this.revisions.delete(id);
    this.published += 1;
    if (entry) release(entry);
    this.notify();
    return true;
  }

  /**
   * Move one binding to a new asset id without re-reading its bytes.
   *
   * Renaming a document asset changes the textures key, not the file or its
   * path, so the decoded bitmap and the exact bytes stay valid under the new
   * id. A pending load moves with it, and a failed decode keeps its message.
   */
  rename(from: AssetId, to: AssetId): boolean {
    if (
      this.disposed ||
      from === to ||
      this.entries.has(to) ||
      this.pending.has(to) ||
      this.failures.has(to)
    )
      return false;
    const entry = this.entries.get(from);
    const pending = this.pending.get(from);
    const failure = this.failures.get(from);
    if (!entry && pending === undefined && failure === undefined) return false;
    if (entry) {
      this.entries.delete(from);
      this.entries.set(to, entry);
      const revision = this.revisions.get(from);
      this.revisions.delete(from);
      if (revision !== undefined) this.revisions.set(to, revision);
    }
    if (pending !== undefined) {
      this.pending.delete(from);
      this.pending.set(to, pending);
    }
    if (failure !== undefined) {
      this.failures.delete(from);
      this.failures.set(to, failure);
    }
    this.published += 1;
    this.notify();
    return true;
  }

  /** The decoded image a GPU upload reads; borrowed until replacement. */
  decoded(id: AssetId): DecodedImage | undefined {
    const entry = this.entries.get(id);
    return entry && !entry.image.disposed ? entry.image : undefined;
  }

  /**
   * A renderer-neutral view of one image or one of its regions. Identical
   * requests share one cached object, so a consumer can compare identities
   * and React dependencies stay stable until the asset is replaced.
   */
  view(id: AssetId, region?: ImageRegion | null): ImageView | string {
    const entry = this.entries.get(id);
    if (!entry || entry.image.disposed)
      return this.failures.get(id) ?? `${id}: missing image`;
    const rect =
      region == null
        ? { x: 0, y: 0, width: entry.image.width, height: entry.image.height }
        : regionRect(id, entry.image, region);
    if (typeof rect === "string") return rect;
    const key = `${rect.x},${rect.y},${rect.width},${rect.height}`;
    let view = entry.views.get(key);
    if (!view) {
      view = {
        width: rect.width,
        height: rect.height,
        bitmap: entry.image.bitmap,
        region: rect,
      };
      entry.views.set(key, view);
    }
    return view;
  }

  dispose() {
    this.disposed = true;
    this.pending.clear();
    this.failures.clear();
    this.revisions.clear();
    for (const entry of this.entries.values()) release(entry);
    this.entries.clear();
    this.published += 1;
    this.notify();
    this.listeners.clear();
  }
}

/**
 * Move browser bindings across an asset rename in the document.
 *
 * `rename_asset` changes the textures key but never the path or the file
 * bytes, so a binding loaded for the old id is still the right image for the
 * new id. `previous` and `next` are the document textures maps on either
 * side of one revisioned command; the return value counts moved bindings.
 */
export function adoptAssetRenames(
  images: ImageAssets,
  previous: Readonly<Record<string, string>>,
  next: Readonly<Record<string, string>>,
): number {
  const declared = new Set(Object.keys(next));
  const previousByPath = new Map<string, string[]>();
  for (const [id, path] of Object.entries(previous)) {
    if (declared.has(id)) continue;
    const ids = previousByPath.get(path);
    if (ids) ids.push(id);
    else previousByPath.set(path, [id]);
  }
  const nextByPath = new Map<string, string[]>();
  for (const [id, path] of Object.entries(next)) {
    const ids = nextByPath.get(path);
    if (ids) ids.push(id);
    else nextByPath.set(path, [id]);
  }
  let moved = 0;
  for (const [path, ids] of previousByPath) {
    const target = nextByPath.get(path);
    if (ids.length !== 1 || target?.length !== 1) continue;
    const [from] = ids;
    const [to] = target;
    if (from !== to && images.rename(from, to)) moved += 1;
  }
  return moved;
}
