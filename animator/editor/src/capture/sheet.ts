// Deterministic frame order for a captured sheet.
//
// A sheet is the PNG worker's output: exact cells, row-major by timestamp, no
// scaling and no labels. The grid, cell size, gutter and outer padding come from
// the sprite sheet export the video dialog already uses, so a captured sheet and
// a stage sheet address the same pixels. Compositing is plain byte copying over
// an optional background, so a Node check can assert frame order, padding and
// transparency without a GPU or a browser.
//
// An opaque `#RRGGBB` background is composited here, not in the shared Rust
// pass: the pass clears with one fixed colour, so cells are captured keyed
// (alpha 0) and the requested fill sits underneath the artwork.

import {
  MAX_SHEET_CELLS,
  cellAt,
  planSheetLayout,
  validateSheetOptions,
  type SheetLayout as ExportSheetLayout,
  type SheetSettings,
} from "../video/sheet/plan";
import { openCapture, type CaptureFrame, type CaptureSource } from "./frame";
import { fitCaptureCamera } from "./fit";
import { encodePngBase64, type RawImage } from "./png";
import { mirroredCamera } from "../video/capture/preview";
import {
  CaptureRequestError,
  reelFrames,
  type CaptureCamera,
  type CaptureReelFrame,
  type CaptureReelFramesInput,
} from "./request";

export { MAX_PADDING, MAX_SHEET_CELLS, MAX_SHEET_SIDE } from "../video/sheet/plan";

/** One captured frame as the compositor sees it. */
export type SheetFrame = {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
};

/** Cell geometry of one sheet. */
export type SheetLayout = {
  readonly columns: number;
  readonly rows: number;
  readonly width: number;
  readonly height: number;
  readonly cell_width: number;
  readonly cell_height: number;
};

/** Cell geometry for `frames` laid out in at most `columns` columns. */
export function sheetLayout(
  frames: readonly Pick<SheetFrame, "width" | "height">[],
  columns: number,
): SheetLayout {
  if (frames.length === 0) throw Error("a sheet needs at least one frame");
  const first = frames[0];
  if (!first) throw Error("a sheet needs at least one frame");
  if (!Number.isInteger(columns) || columns < 1 || columns > frames.length) {
    throw Error(`columns must be an integer 1..${frames.length}`);
  }
  for (const frame of frames) {
    if (frame.width !== first.width || frame.height !== first.height) {
      throw Error("every sheet frame must have the same size");
    }
  }
  const rows = Math.ceil(frames.length / columns);
  return {
    columns,
    rows,
    width: columns * first.width,
    height: rows * first.height,
    cell_width: first.width,
    cell_height: first.height,
  };
}

/**
 * Copy frames into one row-major RGBA8 sheet.
 *
 * Frame `i` sits at column `i % columns` and row `floor(i / columns)`, which is
 * the order the caller requested its timestamps in.
 */
export function composeSheet(
  frames: readonly SheetFrame[],
  columns: number,
): { layout: SheetLayout; rgba: Uint8Array } {
  const layout = sheetLayout(frames, columns);
  const rgba = new Uint8Array(layout.width * layout.height * 4);
  frames.forEach((frame, index) => {
    const column = index % layout.columns;
    const row = Math.floor(index / layout.columns);
    for (let y = 0; y < frame.height; y += 1) {
      const from = y * frame.width * 4;
      const to = ((row * frame.height + y) * layout.width + column * frame.width) * 4;
      rgba.set(frame.rgba.subarray(from, from + frame.width * 4), to);
    }
  });
  return { layout, rgba };
}

/** Caller request for one captured sprite sheet. */
export type CaptureSheetRequest = CaptureReelFramesInput & {
  /** Cell width in pixels; the shared sprite sheet export allows 32..2160. */
  readonly width: number;
  /** Cell height in pixels; the shared sprite sheet export allows 32..2160. */
  readonly height: number;
  readonly skin: string;
  readonly clip?: string | null;
  readonly pose?: string | null;
  /** Explicit camera; omitted measures the cells and fits artwork instead. */
  readonly camera?: CaptureCamera;
  /** Explicit evaluation plan JSON, installed for every cell. */
  readonly plan?: string;
  /** Reflect the finished cells once on X, for a mirrored Preview. */
  readonly mirror_x?: boolean;
  /**
   * Alpha written to the shared clear background, 0..1.
   *
   * Defaults to 0 so an opaque `background` shows through captured background
   * pixels and the padding stays one solid colour.
   */
  readonly alpha?: number;
  /** `#RRGGBB` fill behind every cell and the gutter, or `transparent`. */
  readonly background: string;
  /** Gutter between cells and around the sheet, in pixels; defaults to 0. */
  readonly padding?: number;
  /** Fixed columns, or `null`/omitted for a near-square grid. */
  readonly columns?: number | null;
  readonly signal?: AbortSignal;
  readonly onProgress?: (fraction: number) => void;
};

/** Validated grid one captured sheet will use. */
export type CaptureSheetPlan = {
  readonly settings: SheetSettings;
  readonly layout: ExportSheetLayout;
  readonly times_s: readonly number[];
  readonly alpha: number;
};

/** One encoded sheet plus the geometry and per-cell receipts it came from. */
export type CaptureSheet = {
  /** Bare base64 PNG bytes. */
  readonly png: string;
  readonly layout: ExportSheetLayout;
  /** Sampler time per cell, in the requested order. */
  readonly times_s: readonly number[];
  /** Background pixels the shared pass cleared, per cell. */
  readonly background: readonly number[];
  readonly frames: readonly CaptureFrame[];
  readonly adapter: string;
};

type Rgb = readonly [number, number, number];

function invalid(message: string): never {
  throw new CaptureRequestError("invalid_request", message);
}

function wrapped<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    if (error instanceof CaptureRequestError) throw error;
    return invalid(error instanceof Error ? error.message : String(error));
  }
}

/** Resolve a `#RRGGBB` fill, or `null` for a transparent sheet. */
export function sheetBackground(background: string): Rgb | null {
  if (background === "transparent") return null;
  if (typeof background !== "string" || !/^#[0-9a-fA-F]{6}$/.test(background)) {
    return invalid(`background must be #RRGGBB or transparent, not ${JSON.stringify(background)}`);
  }
  return [
    parseInt(background.slice(1, 3), 16),
    parseInt(background.slice(3, 5), 16),
    parseInt(background.slice(5, 7), 16),
  ];
}

/**
 * Resolve one sheet request before any device is created.
 *
 * Cell size, padding, columns and the 8192-pixel side ceiling come from the
 * shared sprite sheet plan, so a captured sheet is rejected exactly where the
 * dialog rejects one. The alpha defaults to 0 because the requested fill is
 * composited after capture; a caller may still ask for a faded clear backdrop.
 */
export function planCaptureSheet(request: CaptureSheetRequest): CaptureSheetPlan {
  if (!request || typeof request !== "object") invalid("a sheet request must be an object");
  if (typeof request.skin !== "string" || request.skin.length === 0) {
    invalid("skin must be a non-empty id");
  }
  const frames = reelFrames(request, MAX_SHEET_CELLS);
  const alpha = request.alpha === undefined ? 0 : request.alpha;
  if (typeof alpha !== "number" || !Number.isFinite(alpha) || alpha < 0 || alpha > 1) {
    invalid("alpha must be in 0..1");
  }
  const settings = wrapped(() =>
    validateSheetOptions({
      clip: request.clip ?? null,
      skin: request.skin,
      // Preset and repeats only shape the shared reel; a captured sheet names
      // its frames directly, so the preset does not affect its grid.
      preset: "standard",
      repeats: 1,
      background: request.background,
      cellWidth: request.width,
      cellHeight: request.height,
      padding: request.padding ?? 0,
      columns: request.columns ?? null,
    }),
  );
  const layout = wrapped(() => planSheetLayout(frames.length, settings));
  return {
    settings,
    layout,
    times_s: frames.map((frame) => frame.time_s),
    alpha,
  };
}

function over(dst: Uint8Array, to: number, src: Uint8Array, from: number): void {
  const alpha = src[from + 3];
  if (alpha === undefined) return;
  if (alpha === 255) {
    dst[to] = src[from] ?? 0;
    dst[to + 1] = src[from + 1] ?? 0;
    dst[to + 2] = src[from + 2] ?? 0;
    dst[to + 3] = 255;
    return;
  }
  if (alpha === 0) return;
  const sa = alpha / 255;
  const da = ((dst[to + 3] ?? 0) / 255) * (1 - sa);
  const out = sa + da;
  dst[to] = Math.round(((src[from] ?? 0) * sa + (dst[to] ?? 0) * da) / out);
  dst[to + 1] = Math.round(((src[from + 1] ?? 0) * sa + (dst[to + 1] ?? 0) * da) / out);
  dst[to + 2] = Math.round(((src[from + 2] ?? 0) * sa + (dst[to + 2] ?? 0) * da) / out);
  dst[to + 3] = Math.round(out * 255);
}

/**
 * Composite captured cells onto the padded grid of the shared sheet export.
 *
 * The fill covers the gutter, the outer padding and unused cells of a partial
 * last row. Cells are copied at `cellAt` positions without scaling. A
 * `transparent` background leaves the sheet keyed, so padding pixels stay
 * `0,0,0,0` and every captured alpha survives.
 */
export function composeSheetImage(
  frames: readonly SheetFrame[],
  layout: ExportSheetLayout,
  background: string,
): RawImage {
  const fill = sheetBackground(background);
  if (frames.length !== layout.frameCount) {
    invalid(`a ${layout.frameCount}-cell sheet needs ${layout.frameCount} frames, got ${frames.length}`);
  }
  for (const frame of frames) {
    if (frame.width !== layout.cellWidth || frame.height !== layout.cellHeight) {
      invalid(`every sheet frame must be ${layout.cellWidth}x${layout.cellHeight}`);
    }
  }
  const rgba = new Uint8Array(layout.width * layout.height * 4);
  if (fill) {
    for (let at = 0; at < rgba.length; at += 4) {
      rgba[at] = fill[0];
      rgba[at + 1] = fill[1];
      rgba[at + 2] = fill[2];
      rgba[at + 3] = 255;
    }
  }
  frames.forEach((frame, index) => {
    const cell = cellAt(layout, index);
    if (!cell) invalid(`no sheet cell for output index ${index}`);
    for (let y = 0; y < frame.height; y += 1) {
      for (let x = 0; x < frame.width; x += 1) {
        const to = ((cell.y + y) * layout.width + cell.x + x) * 4;
        over(rgba, to, frame.rgba, (y * frame.width + x) * 4);
      }
    }
  });
  return { width: layout.width, height: layout.height, rgba };
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new DOMException("Sprite sheet capture aborted", "AbortError");
}

function reportProgress(
  progress: ((fraction: number) => void) | undefined,
  reported: number,
  fraction: number,
): number {
  const value = Math.min(1, Math.max(0, fraction));
  if (progress && value > reported) progress(value);
  return Math.max(reported, value);
}

/**
 * Capture every timestamp into one padded PNG sheet through one session.
 *
 * Every cell uses the same explicit camera, so a sheet compares frames at one
 * scale and one backdrop. `signal` aborts at the next frame boundary and always
 * releases the session; a repeated export renders the same cells and encodes the
 * same bytes.
 */
export async function captureSpriteSheet(
  source: CaptureSource,
  request: CaptureSheetRequest,
  options: { module?: unknown } = {},
): Promise<CaptureSheet> {
  const plan = planCaptureSheet(request);
  const { layout } = plan;
  const reelFramesList: readonly CaptureReelFrame[] = reelFrames(request, MAX_SHEET_CELLS);
  throwIfAborted(request.signal);
  const session = await openCapture(source, {
    width: layout.cellWidth,
    height: layout.cellHeight,
    module: options.module,
  });
  try {
    const fitted =
      request.camera ??
      (await fitCaptureCamera(session, {
        width: layout.cellWidth,
        height: layout.cellHeight,
        skin: request.skin,
        pose: request.pose ?? null,
        frames: reelFramesList,
        ...(request.plan ? { plan: request.plan } : {}),
      }));
    const camera = request.mirror_x
      ? mirroredCamera(fitted, layout.cellWidth)
      : fitted;
    const frames: CaptureFrame[] = [];
    let reported = 0;
    for (const reelFrame of reelFramesList) {
      throwIfAborted(request.signal);
      frames.push(
        await session.frame({
          width: layout.cellWidth,
          height: layout.cellHeight,
          clip: reelFrame.clip,
          skin: request.skin,
          pose: request.pose ?? null,
          time_s: reelFrame.time_s,
          camera,
          alpha: plan.alpha,
          ...(request.plan ? { plan: request.plan } : {}),
        }),
      );
      reported = reportProgress(
        request.onProgress,
        reported,
        frames.length / reelFramesList.length,
      );
    }
    throwIfAborted(request.signal);
    const image = composeSheetImage(frames, layout, plan.settings.background);
    const png = await encodePngBase64(image);
    return {
      png,
      layout,
      times_s: frames.map((frame) => frame.time_s),
      background: frames.map((frame) => frame.background),
      frames,
      adapter: session.adapter,
    };
  } finally {
    session.close();
  }
}
