// Browser-side checks for the sprite sheet layout and encoder.
//
// The synthetic grid paints one known colour per frame, so cell placement,
// padding pixels, frame order, the partial last row and background
// compositing can all be judged from decoded RGBA numbers without any image
// inspection tool.
import { encodeSheet } from "../src/video/sheet/encode";
import {
  cellAt,
  planSheetLayout,
  validateSheetOptions,
  type SheetLayout,
} from "../src/video/sheet/plan";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message);
}

function equal(actual: unknown, expected: unknown, message: string): void {
  assert(
    JSON.stringify(actual) === JSON.stringify(expected),
    `${message}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`,
  );
}

function bytesOf(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (character) => character.charCodeAt(0));
}

type Analytic = {
  width: number;
  height: number;
  colorType: number;
  clear: number;
  partial: number;
  opaque: number;
  checksum: number;
};

async function canvasOf(text: string): Promise<{
  bitmap: ImageBitmap;
  context: OffscreenCanvasRenderingContext2D;
}> {
  const bytes = bytesOf(text);
  assert(
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47,
    "the sprite sheet is not a PNG",
  );
  const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext("2d");
  assert(context, "no 2D context for a decoded sheet");
  context.drawImage(bitmap, 0, 0);
  return { bitmap, context };
}

/** Dimensions, colour type and alpha census of a decoded PNG. */
export async function analyze(text: string): Promise<Analytic> {
  const bytes = bytesOf(text);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const { bitmap, context } = await canvasOf(text);
  try {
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
      width: view.getUint32(16),
      height: view.getUint32(20),
      colorType: bytes[25],
      clear,
      partial,
      opaque,
      checksum,
    };
  } finally {
    bitmap.close();
  }
}

/** RGBA at each requested point; the caller supplies the coordinates. */
export async function probe(
  text: string,
  points: readonly (readonly [number, number])[],
): Promise<number[][]> {
  const { bitmap, context } = await canvasOf(text);
  try {
    return points.map(([x, y]) => [...context.getImageData(x, y, 1, 1).data]);
  } finally {
    bitmap.close();
  }
}

/** Alpha census inside each requested [x, y, width, height] rectangle. */
export async function regions(
  text: string,
  rects: readonly (readonly [number, number, number, number])[],
): Promise<{ clear: number; partial: number; opaque: number }[]> {
  const { bitmap, context } = await canvasOf(text);
  try {
    return rects.map(([x, y, width, height]) => {
      const pixels = context.getImageData(x, y, width, height).data;
      let clear = 0;
      let partial = 0;
      let opaque = 0;
      for (let index = 3; index < pixels.length; index += 4) {
        const alpha = pixels[index];
        if (alpha === 0) clear += 1;
        else if (alpha === 255) opaque += 1;
        else partial += 1;
      }
      return { clear, partial, opaque };
    });
  } finally {
    bitmap.close();
  }
}

function settingsOf(overrides: Record<string, unknown> = {}) {
  return validateSheetOptions({
    clip: null,
    skin: null,
    preset: "compact",
    repeats: 1,
    background: "transparent",
    cellWidth: 32,
    cellHeight: 40,
    padding: 3,
    columns: 2,
    ...overrides,
  });
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  const step = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += step) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + step));
  }
  return btoa(binary);
}

async function rejected(
  run: () => Promise<unknown>,
  message: string,
): Promise<{ code: string; text: string }> {
  try {
    await run();
  } catch (error) {
    const failure = error as Error & { code?: string };
    return { code: failure.code ?? "", text: failure.message };
  }
  throw Error(message);
}

function rejection(run: () => unknown, message: string): { code: string; text: string } {
  try {
    run();
  } catch (error) {
    const failure = error as Error & { code?: string };
    return { code: failure.code ?? "", text: failure.message };
  }
  throw Error(message);
}

/** Grid arithmetic, including the partial last row and the size ceiling. */
export function layout() {
  const settings = settingsOf({ columns: 3 });
  const layout: SheetLayout = planSheetLayout(7, settings);
  equal(layout.columns, 3, "columns");
  equal(layout.rows, 3, "rows for a partial last row");
  // 3 * 32 + 4 * 3 = 108; 3 * 40 + 4 * 3 = 132.
  equal([layout.width, layout.height], [108, 132], "sheet dimensions");
  equal(cellAt(layout, 0), { column: 0, row: 0, x: 3, y: 3 }, "first cell");
  equal(cellAt(layout, 2), { column: 2, row: 0, x: 73, y: 3 }, "third cell");
  equal(cellAt(layout, 3), { column: 0, row: 1, x: 3, y: 46 }, "row wrap");
  equal(cellAt(layout, 6), { column: 0, row: 2, x: 3, y: 89 }, "last partial cell");
  equal(cellAt(layout, 7), null, "no cell past the frame count");
  equal(cellAt(layout, -1), null, "no cell before the first frame");

  const auto = planSheetLayout(48, settingsOf({ columns: null }));
  equal([auto.columns, auto.rows], [7, 7], "auto grid is near-square");
  const autoOdd = planSheetLayout(7, settingsOf({ columns: null }));
  equal([autoOdd.columns, autoOdd.rows], [3, 3], "auto grid rounds up");

  const oversize = rejection(
    () => planSheetLayout(64, settingsOf({ cellWidth: 2160, cellHeight: 2160, columns: 8 })),
    "an oversized sheet must be rejected",
  );
  equal(oversize.code, "workload_exceeded", "oversize code");
  assert(/limit is 8192 px per side/.test(oversize.text), "oversize message names the limit");

  equal(
    rejection(
      () => validateSheetOptions({
        clip: null,
        skin: null,
        preset: "compact",
        repeats: 1,
        background: "transparent",
        cellWidth: 8,
        cellHeight: 32,
        padding: 0,
      }),
      "a tiny cell must be rejected",
    ).code,
    "invalid_input",
    "cell range code",
  );
  equal(
    rejection(
      () => validateSheetOptions({
        clip: null,
        skin: null,
        preset: "compact",
        repeats: 1,
        background: "transparent",
        cellWidth: 32,
        cellHeight: 32,
        padding: -1,
      }),
      "negative padding must be rejected",
    ).code,
    "invalid_input",
    "padding range code",
  );

  return {
    layout,
    auto: [auto.columns, auto.rows],
    maxSide: 8192,
    oversize,
  };
}

/** Encode a known 5-frame grid and read it back pixel by pixel. */
export async function synthetic() {
  const layout = planSheetLayout(5, settingsOf());
  equal([layout.columns, layout.rows], [2, 3], "synthetic grid");
  // 2 * 32 + 3 * 3 = 73; 3 * 40 + 4 * 3 = 132.
  equal([layout.width, layout.height], [73, 132], "synthetic dimensions");
  const signal = new AbortController().signal;
  const progress: number[] = [];
  const paint = (canvas: HTMLCanvasElement, index: number) => {
    const context = canvas.getContext("2d");
    assert(context, "no 2D context for a synthetic cell");
    // Inset by two pixels so each cell keeps a clear border of its own.
    context.fillStyle = `rgb(${40 + index * 30}, 90, 160)`;
    context.fillRect(2, 2, layout.cellWidth - 4, layout.cellHeight - 4);
  };

  const transparent = await encodeSheet({
    layout,
    transparent: true,
    background: "transparent",
    signal,
    progress: (fraction) => progress.push(fraction),
    draw: paint,
  });
  equal(transparent.type, "image/png", "sheet blob type");
  equal(progress.at(-1), 1, "progress ends at one");
  equal(
    [transparent.sheet.width, transparent.sheet.height, transparent.sheet.frames],
    [73, 132, 5],
    "reported sheet info",
  );
  const text = base64(new Uint8Array(await transparent.arrayBuffer()));
  const analytic = await analyze(text);
  equal([analytic.width, analytic.height], [73, 132], "PNG dimensions");
  equal(analytic.colorType, 6, "PNG is 32-bit RGBA");
  assert(analytic.clear > 1_000, "a transparent sheet keeps clear pixels");

  const points: [number, number][] = [
    [0, 0], // outer padding, top left
    [72, 131], // outer padding, bottom right
    [34, 3], // gutter between cell 0 and cell 1
    [3, 44], // gutter below the first row
    [5, 5], // cell 0 interior
    [40, 5], // cell 1 interior
    [5, 48], // cell 2 interior (second row)
    [5, 91], // cell 4 interior (partial last row)
    [38, 91], // unused cell of the partial last row
  ];
  const pixels = await probe(text, points);
  equal(pixels[0], [0, 0, 0, 0], "top-left padding is transparent");
  equal(pixels[1], [0, 0, 0, 0], "bottom-right padding is transparent");
  equal(pixels[2], [0, 0, 0, 0], "column gutter is transparent");
  equal(pixels[3], [0, 0, 0, 0], "row gutter is transparent");
  equal(pixels[4], [40, 90, 160, 255], "frame 0 in the first cell");
  equal(pixels[5], [70, 90, 160, 255], "frame 1 in the second cell");
  equal(pixels[6], [100, 90, 160, 255], "frame 2 wraps to the second row");
  equal(pixels[7], [160, 90, 160, 255], "frame 4 in the partial last row");
  equal(pixels[8], [0, 0, 0, 0], "unused cell stays empty");

  const opaque = await encodeSheet({
    layout,
    transparent: false,
    background: "#112233",
    signal,
    progress: () => {},
    draw: paint,
  });
  const opaqueText = base64(new Uint8Array(await opaque.arrayBuffer()));
  const opaquePixels = await probe(opaqueText, points);
  equal(opaquePixels[0], [17, 34, 51, 255], "opaque padding takes the background");
  equal(opaquePixels[2], [17, 34, 51, 255], "opaque gutter takes the background");
  equal(opaquePixels[8], [17, 34, 51, 255], "opaque unused cell takes the background");
  equal(opaquePixels[4], [40, 90, 160, 255], "opaque cell keeps the frame");
  equal((await analyze(opaqueText)).clear, 0, "an opaque sheet has no clear pixels");

  const mismatch = await rejected(
    () => encodeSheet({
      layout: { ...layout, width: layout.width + 1 },
      transparent: true,
      background: "transparent",
      signal,
      progress: () => {},
      draw: paint,
    }),
    "a mismatched layout size must be rejected",
  );
  equal(mismatch.code, "invalid_input", "layout mismatch code");

  return {
    layout,
    frames: 5,
    pixels,
    opaque: opaquePixels,
    clear: analytic.clear,
    opaqueClear: (await analyze(opaqueText)).clear,
    mismatch,
    bytes: transparent.size,
  };
}
