// Sprite sheet encoder: composite one losslessly encoded PNG of every reel
// frame, laid out on the planned grid. The caller's `draw` callback paints one
// cell exactly as the PNG sequence and video paths paint a frame, so cell size,
// camera, frame boundaries and transparency stay identical to the shared reel
// plan. Nothing is scaled, skipped, trimmed or packed here.
import { throwIfAborted, VideoEncodeError } from "../codec/errors";
import { cellAt, MAX_SHEET_CELLS, MAX_SHEET_SIDE, type SheetLayout } from "./plan";

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47];
const COLOR = /^#[0-9a-fA-F]{6}$/;
/** Yield to the event loop this often while compositing, to stay interruptible. */
const YIELD_EVERY = 32;

export type SheetRequest = {
  layout: SheetLayout;
  /** Keep the alpha channel instead of filling the caller's background. */
  transparent: boolean;
  /** `#RRGGBB` fill behind the whole sheet when `transparent` is false. */
  background: string;
  /** Paints one cell for a frame index; the canvas is cleared before each call. */
  draw: (canvas: HTMLCanvasElement, index: number) => void;
  signal: AbortSignal;
  progress: (fraction: number) => void;
};

/** Geometry reported back for the dialog and the regression checks. */
export type SheetInfo = {
  frames: number;
  columns: number;
  rows: number;
  width: number;
  height: number;
  cellWidth: number;
  cellHeight: number;
  padding: number;
};

export type EncodedSheet = Blob & { sheet: SheetInfo };

function invalid(message: string): never {
  throw new VideoEncodeError("invalid_input", message);
}

function validate(request: SheetRequest): SheetRequest {
  if (!request || typeof request !== "object") invalid("request must be an object");
  const { layout } = request;
  if (!layout || typeof layout !== "object") invalid("layout must be an object");
  const positive = (value: unknown, name: string): number => {
    if (!Number.isInteger(value) || (value as number) < 1) {
      invalid(`${name} must be a positive integer`);
    }
    return value as number;
  };
  positive(layout.frameCount, "layout.frameCount");
  positive(layout.columns, "layout.columns");
  positive(layout.rows, "layout.rows");
  positive(layout.cellWidth, "layout.cellWidth");
  positive(layout.cellHeight, "layout.cellHeight");
  if (!Number.isInteger(layout.padding) || layout.padding < 0) {
    invalid("layout.padding must be a non-negative integer");
  }
  if (layout.frameCount > MAX_SHEET_CELLS) {
    invalid(`layout.frameCount must not exceed ${MAX_SHEET_CELLS}`);
  }
  if (
    layout.width !== layout.columns * layout.cellWidth + (layout.columns + 1) * layout.padding ||
    layout.height !== layout.rows * layout.cellHeight + (layout.rows + 1) * layout.padding
  ) {
    invalid("layout size does not match its cells and padding");
  }
  if (layout.width > MAX_SHEET_SIDE || layout.height > MAX_SHEET_SIDE) {
    invalid(`a sheet side must not exceed ${MAX_SHEET_SIDE} px`);
  }
  if (typeof request.transparent !== "boolean") invalid("transparent must be a boolean");
  if (
    !request.transparent &&
    (typeof request.background !== "string" || !COLOR.test(request.background))
  ) {
    invalid("background must be #RRGGBB when the sheet is opaque");
  }
  if (typeof request.draw !== "function") invalid("draw must be a function");
  if (typeof request.progress !== "function") invalid("progress must be a function");
  if (!request.signal || typeof request.signal.aborted !== "boolean") {
    invalid("signal must be an AbortSignal");
  }
  return request;
}

function encodePng(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new VideoEncodeError("encoder_failed", "Canvas could not encode the sprite sheet"));
        return;
      }
      blob.arrayBuffer().then((buffer) => resolve(new Uint8Array(buffer)), reject);
    }, "image/png");
  });
}

/** Composite the whole reel into one PNG blob and report its grid. */
export async function encodeSheet(request: SheetRequest): Promise<EncodedSheet> {
  const options = validate(request);
  const { layout, signal, progress } = options;
  const sheet = document.createElement("canvas");
  sheet.width = layout.width;
  sheet.height = layout.height;
  const context = sheet.getContext("2d");
  if (!context) {
    throw new VideoEncodeError("encoder_failed", "Canvas 2D is unavailable");
  }
  if (!options.transparent) {
    // Padding and unused cells of a partial last row share this fill.
    context.fillStyle = options.background;
    context.fillRect(0, 0, layout.width, layout.height);
  }
  const cell = document.createElement("canvas");
  cell.width = layout.cellWidth;
  cell.height = layout.cellHeight;
  const cellContext = cell.getContext("2d");
  if (!cellContext) {
    throw new VideoEncodeError("encoder_failed", "Canvas 2D is unavailable");
  }

  throwIfAborted(signal);
  for (let index = 0; index < layout.frameCount; index += 1) {
    throwIfAborted(signal);
    const origin = cellAt(layout, index);
    if (!origin) {
      throw new VideoEncodeError(
        "invalid_input",
        `No sheet cell for output index ${index}`,
      );
    }
    cellContext.clearRect(0, 0, layout.cellWidth, layout.cellHeight);
    try {
      options.draw(cell, index);
    } catch (error) {
      throw new VideoEncodeError(
        "frame_draw",
        `Frame ${index + 1} could not be painted: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    context.drawImage(cell, origin.x, origin.y);
    progress(Math.min(1, (index + 1) / layout.frameCount));
    if ((index + 1) % YIELD_EVERY === 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }
  throwIfAborted(signal);

  const bytes = await encodePng(sheet);
  if (
    bytes.length < PNG_SIGNATURE.length ||
    PNG_SIGNATURE.some((byte, position) => bytes[position] !== byte)
  ) {
    throw new VideoEncodeError("encoder_failed", "The assembled sprite sheet is not a PNG image");
  }
  const info: SheetInfo = {
    frames: layout.frameCount,
    columns: layout.columns,
    rows: layout.rows,
    width: layout.width,
    height: layout.height,
    cellWidth: layout.cellWidth,
    cellHeight: layout.cellHeight,
    padding: layout.padding,
  };
  return Object.assign(new Blob([bytes as BlobPart], { type: "image/png" }), {
    sheet: info,
  });
}
