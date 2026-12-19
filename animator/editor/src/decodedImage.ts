// Renderer-neutral decoded image.
//
// A project image is decoded once, into the browser's own bitmap resource and,
// on demand, the straight-alpha RGBA8 texels every renderer consumes. The
// owning registry closes the decode; the WebGPU upload and the temporary
// PixiJS adapter borrow the same image, so neither re-runs `createImageBitmap`.
//
// Ownership is explicit: whoever calls `decodeImage` owns the result and must
// `dispose()` it. Disposal is idempotent, closes the bitmap, drops cached
// texels and makes later reads throw instead of serving a released image.

/** Straight-alpha RGBA8 texels, `width * height * 4` bytes, top-down. */
export type DecodedRgba = {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
};

export type DecodedImage = {
  readonly width: number;
  readonly height: number;
  /**
   * Alpha layout of `bitmap`: straight bytes avoid a premultiply round trip, so
   * PNG and WebP lossless texels agree. `rgba8()` keeps the same straight
   * alpha for GPU upload.
   */
  readonly alpha: "straight";
  /** The decoded bitmap resource, borrowed from this image until disposal. */
  readonly bitmap: ImageBitmap;
  /** Rasterise to straight RGBA8 once; later calls return the same bytes. */
  rgba8(): Promise<DecodedRgba>;
  readonly disposed: boolean;
  dispose(): void;
};

/** Decode one image blob; the caller owns the result and must dispose it. */
export async function decodeImage(blob: Blob): Promise<DecodedImage> {
  const bitmap = await createImageBitmap(blob, {
    premultiplyAlpha: "none",
  });
  // A closed bitmap reports zero dimensions, so keep the decode-time size.
  const width = bitmap.width;
  const height = bitmap.height;
  let cached: DecodedRgba | undefined;
  let disposed = false;

  return {
    width,
    height,
    alpha: "straight",
    bitmap,
    get disposed() {
      return disposed;
    },
    async rgba8() {
      if (disposed) throw Error("decoded image disposed");
      if (!cached) {
        const canvas =
          typeof OffscreenCanvas === "function"
            ? new OffscreenCanvas(width, height)
            : Object.assign(document.createElement("canvas"), {
                width,
                height,
              });
        const context = canvas.getContext("2d");
        if (!context) throw Error("no 2D context to decode a project image");
        context.drawImage(bitmap as unknown as CanvasImageSource, 0, 0);
        // `getImageData` un-premultiplies, so the renderer receives straight
        // alpha regardless of the decoder's internal layout.
        const data = context.getImageData(0, 0, width, height).data;
        cached = {
          width,
          height,
          data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
        };
      }
      return cached;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cached = undefined;
      bitmap.close();
    },
  };
}
