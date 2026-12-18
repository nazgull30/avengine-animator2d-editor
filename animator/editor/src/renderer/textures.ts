// Decode one project image into straight-alpha RGBA8 for the GPU upload.
//
// The native host decodes the same PNG bytes with the `png` crate; the browser
// decodes through `createImageBitmap` and a 2D canvas. Both hand the renderer
// straight RGBA8 texels, uploaded once per asset, never per frame.

export type RgbaImage = {
  width: number;
  height: number;
  /** `width * height * 4` bytes, top-down. */
  data: Uint8Array;
};

/** Decode a project image file to RGBA8; rejects rather than uploading garbage. */
export async function decodeRgba8(blob: Blob): Promise<RgbaImage> {
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas =
      typeof OffscreenCanvas === "function"
        ? new OffscreenCanvas(bitmap.width, bitmap.height)
        : Object.assign(document.createElement("canvas"), {
            width: bitmap.width,
            height: bitmap.height,
          });
    const context = canvas.getContext("2d");
    if (!context) throw Error("no 2D context to decode a project image");
    context.drawImage(bitmap as unknown as CanvasImageSource, 0, 0);
    const data = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
    return {
      width: bitmap.width,
      height: bitmap.height,
      data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
    };
  } finally {
    bitmap.close();
  }
}
