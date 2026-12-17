// Browser-side checks for the PNG sequence encoder and decoder helpers.
//
// The synthetic reel paints known alpha levels and a moving opaque marker, so
// the ZIP entry names, frame boundaries, first/last frames and decoded RGBA can
// be judged without any image inspection tool.
import { unzipSync } from "fflate";
import { encodePngSequence, pngFrameNames } from "../src/video/codec/png";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message);
}

function equal(actual: unknown, expected: unknown, message: string): void {
  assert(
    JSON.stringify(actual) === JSON.stringify(expected),
    `${message}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`,
  );
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  const step = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += step) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + step));
  }
  return btoa(binary);
}

function bytesOf(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (character) => character.charCodeAt(0));
}

type Decoded = {
  width: number;
  height: number;
  colorType: number;
  corner: number[];
  clear: number;
  partial: number;
  opaque: number;
  checksum: number;
};

/** Decode one PNG entry and summarize its alpha without returning all pixels. */
export async function decodePng(text: string): Promise<Decoded> {
  const bytes = bytesOf(text);
  assert(
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47,
    "entry is not a PNG",
  );
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  const colorType = bytes[25];
  const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d");
    assert(context, "no 2D context for a decoded PNG");
    context.drawImage(bitmap, 0, 0);
    const pixels = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
    let clear = 0;
    let partial = 0;
    let opaque = 0;
    let checksum = 0x811c9dc5;
    for (let index = 0; index < pixels.length; index += 4) {
      const alpha = pixels[index + 3];
      if (alpha === 0) clear += 1;
      else if (alpha === 255) opaque += 1;
      else partial += 1;
      checksum = Math.imul(checksum ^ pixels[index], 0x01000193) >>> 0;
      checksum = Math.imul(checksum ^ pixels[index + 1], 0x01000193) >>> 0;
      checksum = Math.imul(checksum ^ pixels[index + 2], 0x01000193) >>> 0;
      checksum = Math.imul(checksum ^ alpha, 0x01000193) >>> 0;
    }
    return {
      width,
      height,
      colorType,
      corner: [...pixels.subarray(0, 4)],
      clear,
      partial,
      opaque,
      checksum,
    };
  } finally {
    bitmap.close();
  }
}

/** Encode known transparent and opaque reels and validate the ZIP contents. */
export async function synthetic() {
  const size = 64;
  const fps = 10;
  const frameCount = 5;
  const signal = new AbortController().signal;
  const progress: number[] = [];
  const names = pngFrameNames("synthetic", frameCount);
  equal(
    names,
    [
      "synthetic_0001.png",
      "synthetic_0002.png",
      "synthetic_0003.png",
      "synthetic_0004.png",
      "synthetic_0005.png",
    ],
    "synthetic entry names",
  );
  equal(
    pngFrameNames("synthetic", 10_000).at(-1),
    "synthetic_10000.png",
    "padding expands past four digits",
  );
  equal(
    pngFrameNames("clip one!", 2),
    ["clip_one_0001.png", "clip_one_0002.png"],
    "stem sanitization",
  );

  const paint = (canvas: HTMLCanvasElement, index: number, opaque: boolean) => {
    const context = canvas.getContext("2d");
    assert(context, "no 2D context for the synthetic frame");
    context.clearRect(0, 0, size, size);
    if (opaque) {
      context.fillStyle = "#112233";
      context.fillRect(0, 0, size, size);
    }
    context.fillStyle = "rgba(200, 10, 10, 0.5)";
    context.fillRect(0, 0, 16, 16);
    context.fillStyle = "rgba(0, 0, 0, 1)";
    context.fillRect(4 + index * 10, 40, 4, 4);
  };

  const transparent = await encodePngSequence({
    size,
    fps,
    frameCount,
    transparent: true,
    stem: "synthetic",
    signal,
    progress: (fraction) => progress.push(fraction),
    draw: (canvas, index) => paint(canvas, index, false),
  });
  assert(transparent.type === "application/zip", "transparent blob is not a ZIP");
  equal(transparent.png?.frames, frameCount, "transparent frame count");
  equal(progress.at(-1), 1, "progress ends at one");

  const entries = unzipSync(new Uint8Array(await transparent.arrayBuffer()));
  equal(Object.keys(entries).sort(), names, "ZIP entry names");
  const decoded = new Map<string, Decoded>();
  for (const name of names) {
    decoded.set(name, await decodePng(base64(entries[name])));
  }
  for (const [index, name] of names.entries()) {
    const frame = decoded.get(name)!;
    equal([frame.width, frame.height], [size, size], "PNG dimensions");
    equal(frame.colorType, 6, "PNG is 32-bit RGBA");
    // The half-transparent patch survives to the encoded image.
    assert(frame.corner[3] >= 120 && frame.corner[3] <= 136, "patch alpha");
    assert(frame.clear > 3_000, "frame keeps transparent pixels");
    const markerX = 4 + index * 10 + 2;
    const marker = await decodePixel(entries[name], markerX, 42);
    assert(marker[3] === 255, "opaque marker survives");
  }
  const firstMarker = await decodePixel(entries[names[0]], 6, 42);
  const firstFar = await decodePixel(entries[names[0]], 46, 42);
  const lastMarker = await decodePixel(entries[names[4]], 46, 42);
  const lastFar = await decodePixel(entries[names[4]], 6, 42);
  assert(firstMarker[3] === 255 && firstFar[3] === 0, "first frame boundary");
  assert(lastMarker[3] === 255 && lastFar[3] === 0, "last frame boundary");
  assert(
    decoded.get(names[0])!.checksum !== decoded.get(names[4])!.checksum,
    "first and last frame differ",
  );

  const opaque = await encodePngSequence({
    size,
    fps,
    frameCount: 2,
    transparent: false,
    stem: "opaque",
    signal,
    progress: () => {},
    draw: (canvas, index) => paint(canvas, index, true),
  });
  const opaqueEntries = unzipSync(new Uint8Array(await opaque.arrayBuffer()));
  equal(Object.keys(opaqueEntries).sort(), ["opaque_0001.png", "opaque_0002.png"], "opaque names");
  const opaqueFrame = await decodePng(base64(opaqueEntries["opaque_0001.png"]));
  const opaqueBackground = await decodePixel(opaqueEntries["opaque_0001.png"], 60, 60);
  equal(opaqueBackground, [17, 34, 51, 255], "opaque background is composited");
  equal(opaqueFrame.clear, 0, "opaque frame has no clear pixels");

  return {
    names,
    frames: frameCount,
    first: decoded.get(names[0])!,
    last: decoded.get(names[4])!,
    firstMarker,
    lastMarker,
    opaque: { ...opaqueFrame, background: opaqueBackground },
    zipBytes: transparent.size,
  };
}

async function decodePixel(
  bytes: Uint8Array,
  x: number,
  y: number,
): Promise<number[]> {
  const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d");
    assert(context, "no 2D context for a single pixel");
    context.drawImage(bitmap, 0, 0);
    return [...context.getImageData(x, y, 1, 1).data];
  } finally {
    bitmap.close();
  }
}
