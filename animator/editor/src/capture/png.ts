// PNG encoding for one captured frame or sheet.
//
// Encoding happens in an `OffscreenCanvas` (with a detached DOM canvas as the
// fallback), never on the editor's stage canvas: a capture must not depend on a
// presented canvas or on a snapshot of one, which is what made earlier canvas
// captures lag a seek. The result is bare base64 without a data-url prefix, the
// same shape the MCP bridge and the video worker transfer.

/** One RGBA8 image to encode. */
export type RawImage = {
  readonly width: number;
  readonly height: number;
  /** Top-down RGBA8, `width * height * 4` bytes. */
  readonly rgba: Uint8Array;
};

function context(width: number, height: number) {
  if (typeof OffscreenCanvas === "function") {
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d");
    if (!context) throw Error("no 2D context to encode a capture");
    return { canvas, context };
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw Error("no 2D context to encode a capture");
  return { canvas, context };
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let at = 0; at < bytes.length; at += chunk) {
    binary += String.fromCharCode(...bytes.subarray(at, at + chunk));
  }
  return btoa(binary);
}

/** Encode one image as bare base64 PNG bytes. */
export async function encodePngBase64(image: RawImage): Promise<string> {
  const { width, height, rgba } = image;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw Error("a capture image needs positive integer dimensions");
  }
  if (rgba.length !== width * height * 4) {
    throw Error(`a ${width}x${height} capture needs ${width * height * 4} bytes`);
  }
  const { canvas, context: ctx } = context(width, height);
  const pixels = ctx.createImageData(width, height);
  pixels.data.set(rgba);
  ctx.putImageData(pixels, 0, 0);
  if (canvas instanceof OffscreenCanvas) {
    const blob = await canvas.convertToBlob({ type: "image/png" });
    return base64(new Uint8Array(await blob.arrayBuffer()));
  }
  const url = canvas.toDataURL("image/png");
  const prefix = "data:image/png;base64,";
  if (!url.startsWith(prefix)) throw Error("a capture did not encode as PNG");
  canvas.width = canvas.height = 0;
  return url.slice(prefix.length);
}
