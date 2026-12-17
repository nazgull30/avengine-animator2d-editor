/**
 * Pure grid planning for sprite sheet export: cell size, padding, columns and
 * the frame -> cell map. No DOM, no Pixi and no pixels, so the whole layout is
 * unit-testable numerically.
 *
 * A sprite sheet is one lossless PNG of the shared reel frames in output order,
 * laid out row major on a fixed grid. It carries no atlas metadata, trimming,
 * rotation or packing; texture atlas packing is a different product.
 */
import {
  MAX_REPEATS,
  MIN_REPEATS,
  PRESETS,
  VideoExportError,
  type VideoPreset,
} from "../render/plan";

export type SheetPreset = VideoPreset;

/** Accepted cell edge range, matching the PNG sequence frame range. */
export const MIN_CELL = 32;
export const MAX_CELL = 2160;
/** Gutter between cells and around the sheet, in pixels. */
export const MAX_PADDING = 128;
/** Hard ceiling on either sheet side, independent of the cell size. */
export const MAX_SHEET_SIDE = 8192;
/** Hard ceiling on the number of cells in one sheet. */
export const MAX_SHEET_CELLS = 4096;

/** Caller request; `clip` and `skin` follow the shared reel semantics. */
export type SheetOptions = {
  /** Clip id, or `null` for every clip as one reel in document order. */
  clip: string | null;
  /** Skin id, or `null` for the document default. */
  skin: string | null;
  preset: VideoPreset;
  /** Whole passes over each clip, 1..10, exactly like a video export. */
  repeats: number;
  /** `#RRGGBB` fill, or `transparent`. */
  background: string;
  cellWidth: number;
  cellHeight: number;
  /** Gutter between cells and around the sheet, in pixels. */
  padding: number;
  /** Fixed columns, or `null`/omitted for a near-square auto grid. */
  columns?: number | null;
};

/** A fully validated sprite sheet request. */
export type SheetSettings = {
  clip: string | null;
  skin: string | null;
  preset: VideoPreset;
  fps: number;
  repeats: number;
  background: string;
  transparent: boolean;
  cellWidth: number;
  cellHeight: number;
  padding: number;
  columns: number | null;
};

/** Resolved grid: one cell per reel frame, row major, last row possibly short. */
export type SheetLayout = {
  frameCount: number;
  columns: number;
  rows: number;
  cellWidth: number;
  cellHeight: number;
  padding: number;
  width: number;
  height: number;
};

/** Top-left pixel of one cell inside the sheet. */
export type SheetCell = {
  column: number;
  row: number;
  x: number;
  y: number;
};

function invalid(message: string): never {
  throw new VideoExportError("invalid_input", message);
}

const COLOR = /^#[0-9a-fA-F]{6}$/;

function integer(value: unknown, name: string, min: number, max: number): number {
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) {
    invalid(`${name} must be an integer from ${min} to ${max}`);
  }
  return value as number;
}

/** Validate and normalize a sprite sheet request; every rejection names a field. */
export function validateSheetOptions(options: SheetOptions): SheetSettings {
  if (!options || typeof options !== "object") invalid("options must be an object");
  const { clip, skin, preset, repeats, background } = options;
  if (clip !== null && typeof clip !== "string") invalid("clip must be a string or null");
  if (skin !== null && typeof skin !== "string") invalid("skin must be a string or null");
  if (!Object.hasOwn(PRESETS, preset)) {
    invalid(`preset must be one of ${Object.keys(PRESETS).join(", ")}`);
  }
  integer(repeats, "repeats", MIN_REPEATS, MAX_REPEATS);
  if (typeof background !== "string") invalid("background must be #RRGGBB or transparent");
  const transparent = background === "transparent";
  if (!transparent && !COLOR.test(background)) {
    invalid(`background must be #RRGGBB or transparent, not ${JSON.stringify(background)}`);
  }
  const cellWidth = integer(options.cellWidth, "cellWidth", MIN_CELL, MAX_CELL);
  const cellHeight = integer(options.cellHeight, "cellHeight", MIN_CELL, MAX_CELL);
  const padding = integer(options.padding, "padding", 0, MAX_PADDING);
  const requested = options.columns ?? null;
  const columns =
    requested === null ? null : integer(requested, "columns", 1, MAX_SHEET_CELLS);
  return {
    clip,
    skin,
    preset,
    fps: PRESETS[preset].fps,
    repeats,
    background,
    transparent,
    cellWidth,
    cellHeight,
    padding,
    columns,
  };
}

/** Fixed column count, or the near-square auto grid for this frame count. */
export function resolveColumns(frameCount: number, columns: number | null): number {
  if (columns !== null) return columns;
  return Math.max(1, Math.ceil(Math.sqrt(frameCount)));
}

/**
 * Layout the reel on a grid. Cells are `cellWidth` x `cellHeight`, every cell is
 * separated by `padding`, and the sheet keeps the same `padding` on all four
 * outer edges, so the sheet is
 * `columns * cellWidth + (columns + 1) * padding` wide and correspondingly tall.
 * A partial last row stays in the sheet and its unused cells stay empty.
 */
export function planSheetLayout(
  frameCount: number,
  settings: SheetSettings,
): SheetLayout {
  integer(frameCount, "frameCount", 1, MAX_SHEET_CELLS);
  const columns = resolveColumns(frameCount, settings.columns);
  integer(columns, "columns", 1, MAX_SHEET_CELLS);
  const rows = Math.ceil(frameCount / columns);
  const { cellWidth, cellHeight, padding } = settings;
  const width = columns * cellWidth + (columns + 1) * padding;
  const height = rows * cellHeight + (rows + 1) * padding;
  if (width > MAX_SHEET_SIDE || height > MAX_SHEET_SIDE) {
    throw new VideoExportError(
      "workload_exceeded",
      `A ${columns} x ${rows} sheet of ${cellWidth} x ${cellHeight} cells with ` +
        `${padding} px padding would be ${width} x ${height} px; the limit is ` +
        `${MAX_SHEET_SIDE} px per side. Use smaller cells, fewer columns or less padding.`,
    );
  }
  return { frameCount, columns, rows, cellWidth, cellHeight, padding, width, height };
}

/** Resolve one reel frame to its cell; frame order is row major. */
export function cellAt(layout: SheetLayout, index: number): SheetCell | null {
  if (!Number.isInteger(index) || index < 0 || index >= layout.frameCount) return null;
  const column = index % layout.columns;
  const row = Math.floor(index / layout.columns);
  const stride = { x: layout.cellWidth + layout.padding, y: layout.cellHeight + layout.padding };
  return {
    column,
    row,
    x: layout.padding + column * stride.x,
    y: layout.padding + row * stride.y,
  };
}
