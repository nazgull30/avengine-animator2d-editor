import { ImageSource, Rectangle, Texture } from "pixi.js";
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
type Entry = {
  file: File;
  image: DecodedImage;
  /** Built on first `resolve`, so a GPU-only consumer never uploads to Pixi. */
  texture: Texture | null;
  frames: Map<string, Texture>;
  /** Neutral views, cached so repeated region requests share one object. */
  views: Map<string, ImageView>;
};

function release(entry: Entry) {
  entry.views.clear();
  for (const frame of entry.frames.values()) frame.destroy();
  entry.texture?.destroy(true);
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
 * Temporary PixiJS adapter: the same decoded bitmap the GPU path uploads,
 * wrapped as a texture with the factory's scale mode and premultiplied alpha.
 */
function pixiTexture(image: DecodedImage): Texture {
  return new Texture({
    source: new ImageSource({
      resource: image.bitmap,
      alphaMode: "premultiplied-alpha",
      scaleMode: "nearest", // Do not sample neighboring atlas regions.
    }),
  });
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

  /** Last request wins; a superseded decode returns false and publishes nothing. */
  async load(id: AssetId, file: File): Promise<boolean> {
    if (this.disposed) throw Error("ImageAssets disposed");
    if (!/^[A-Za-z_][A-Za-z0-9_.:-]{0,127}$/.test(id))
      throw Error("invalid AssetId");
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
        texture: null,
        frames: new Map(),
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

  /** Drop one texture and its bytes; a pending load for it can no longer publish. */
  clear(id: AssetId): boolean {
    if (this.disposed) return false;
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

  resolve(id: AssetId, region?: ImageRegion | null): Texture | string {
    const entry = this.entries.get(id);
    if (!entry || entry.image.disposed)
      return this.failures.get(id) ?? `${id}: missing image`;
    const texture = entry.texture ?? (entry.texture = pixiTexture(entry.image));
    if (region == null) return texture;
    const rect = regionRect(id, entry.image, region);
    if (typeof rect === "string") return rect;
    const { x, y, width, height } = rect;
    const key = `${x},${y},${width},${height}`;
    const { frames } = entry;
    let frame = frames.get(key);
    if (!frame) {
      frame = new Texture({
        source: texture.source,
        frame: new Rectangle(x, y, width, height),
      });
      frames.set(key, frame);
    }
    return frame;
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
