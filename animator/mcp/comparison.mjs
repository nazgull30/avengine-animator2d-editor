// Bounded comparison sheets over the existing preview machinery.
//
// `animator_compare` renders two sides of one document — motion variants named
// by their clips, or a before/after pair — into one sheet whose rows are the
// sides and whose columns are synchronized sample positions. The sides share
// one cell size, one column count and one sample plan, so the rows can be read
// against each other without rescaling either one. Planning is a pure function
// of each side's clip timeline and the requested basis: explicit seconds keep
// the same times on both rows, while normalized phase maps each column onto its
// own side's duration, which is what keeps clips of unequal length comparable
// instead of silently truncating one of them.
//
// The module is additive. It reuses the preview tools both modes already own
// (`animator_preview` in a connected editor, `animator_native_preview` over the
// standalone store), forwards only arguments those schemas advertise, and keeps
// the storyboard module and its defaults untouched. The only pixels it adds are
// the column headers above the artwork and one row label below each side, so a
// returned sheet can be read without the compact metadata beside it.

import {
  contrastRatio,
  decodePng,
  encodePng,
  labelGeometry,
  paintChips,
  unpaintableText,
} from "./image-labels.mjs";

import {
  DEFAULT_CELL_PX,
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_PIXELS,
  DEFAULT_SAMPLE_COUNT,
  MAX_CELL_PX,
  MAX_COLUMNS,
  MAX_IMAGE_BYTES,
  MAX_SAMPLES,
  MIN_CELL_PX,
  MIN_SAMPLES,
  TIMELINE_FPS,
  imageBytes,
  pngSize,
} from "./storyboard.mjs";

/** The additive tool this module implements. */
export const COMPARISON_TOOL = "animator_compare";

/** Largest accepted number of synchronized columns. */
export const MAX_COMPARE_COLUMNS = MAX_COLUMNS;
/** Default column count of a sampled comparison. */
export const DEFAULT_COMPARE_SAMPLES = DEFAULT_SAMPLE_COUNT;
/** Exactly two rows: a variant pair or a before/after pair. */
export const COMPARE_ROWS = 2;
/** Relative duration difference above which `auto` uses normalized phase. */
export const PHASE_THRESHOLD = 0.01;
/** Largest accepted side label. */
export const MAX_LABEL_CHARS = 24;
/** Tolerance below which two planned times count as one column. */
const TIME_EPSILON_S = 1e-6;
/** Framing that makes both preview rows share one camera and one scale. */
export const SHARED_FRAMING = "document";

const isPlainObject = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** One bounded failure envelope, keeping the revision when it is known. */
function fail(revision, code, message, extra) {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify({
          ok: false,
          ...(Number.isSafeInteger(revision) ? { revision } : {}),
          error: { code, message, ...(isPlainObject(extra) ? extra : {}) },
        }),
      },
    ],
    isError: true,
  };
}

/** The text envelope of one successful call, followed by the sheet image. */
function succeed(body, image) {
  return {
    content: [
      { type: "text", text: JSON.stringify({ ok: true, ...body }) },
      ...(image ? [{ type: "image", data: image.data, mimeType: image.mimeType }] : []),
    ],
    isError: false,
  };
}

/** Parse the JSON text envelope one owner call returned, or `null`. */
function envelopeOf(result) {
  if (!isPlainObject(result) || !Array.isArray(result.content)) return null;
  const first = result.content[0];
  if (!isPlainObject(first) || typeof first.text !== "string") return null;
  try {
    const parsed = JSON.parse(first.text);
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** The first image item of one owner result, or `null`. */
function imageOf(result) {
  if (!isPlainObject(result) || !Array.isArray(result.content)) return null;
  for (const item of result.content) {
    if (!isPlainObject(item) || item.type !== "image") continue;
    if (typeof item.data !== "string" || item.data.length === 0) continue;
    return {
      data: item.data,
      mimeType: typeof item.mimeType === "string" ? item.mimeType : "image/png",
    };
  }
  return null;
}

/** A failure raised while planning, carrying its MCP error code. */
export class ComparisonError extends Error {
  constructor(code, message, extra) {
    super(message);
    this.name = "ComparisonError";
    this.code = code;
    this.extra = extra;
  }
}

/**
 * Validate one `animator_compare` argument object.
 *
 * @param {unknown} args Tool arguments.
 * @param {{mode: "standalone"|"bridge"}} options Live owner mode.
 * @returns {{ok: true, request: object}|{ok: false, message: string}}
 */
export function parseComparisonArgs(args, { mode = "standalone" } = {}) {
  if (!isPlainObject(args)) return { ok: false, message: "arguments must be an object" };
  const allowed = [
    "sides",
    "project",
    "start_s",
    "end_s",
    "sample_count",
    "times_s",
    "phase",
    "basis",
    "layout",
    "image_budget",
  ];
  for (const key of Object.keys(args)) {
    if (!allowed.includes(key)) return { ok: false, message: `unknown field ${key}` };
  }
  const project = args.project;
  if (mode === "standalone") {
    if (typeof project !== "string" || project.length === 0 || project.length > 256) {
      return { ok: false, message: "project must be a nonempty string of at most 256 characters" };
    }
  } else if (project !== undefined) {
    return { ok: false, message: "project locates sidecar assets and is standalone-only" };
  }
  if (!Array.isArray(args.sides) || args.sides.length !== COMPARE_ROWS) {
    return { ok: false, message: `sides must be an array of exactly ${COMPARE_ROWS} sides` };
  }
  const sides = [];
  const labels = new Set();
  for (let index = 0; index < args.sides.length; index += 1) {
    const side = args.sides[index];
    if (!isPlainObject(side)) return { ok: false, message: `sides[${index}] must be an object` };
    for (const key of Object.keys(side)) {
      if (!["label", "clip", "skin"].includes(key)) {
        return { ok: false, message: `unknown side field ${key}` };
      }
    }
    if (typeof side.clip !== "string" || side.clip.length === 0 || side.clip.length > 256) {
      return { ok: false, message: `sides[${index}].clip must be a nonempty string of at most 256 characters` };
    }
    if (side.skin !== undefined && (typeof side.skin !== "string" || side.skin.length > 256)) {
      return { ok: false, message: `sides[${index}].skin must be a string of at most 256 characters` };
    }
    const fallback = index === 0 ? "A" : "B";
    const label = side.label ?? fallback;
    if (typeof label !== "string" || label.length === 0 || label.length > MAX_LABEL_CHARS) {
      return { ok: false, message: `sides[${index}].label must be a nonempty string of at most ${MAX_LABEL_CHARS} characters` };
    }
    if (labels.has(label)) return { ok: false, message: `duplicate side label ${label}` };
    labels.add(label);
    sides.push({
      label,
      clip: side.clip,
      ...(side.skin !== undefined ? { skin: side.skin } : {}),
    });
  }
  for (const key of ["start_s", "end_s"]) {
    const value = args[key];
    if (value === undefined) continue;
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
      return { ok: false, message: `${key} must be a finite nonnegative number` };
    }
  }
  if (args.start_s !== undefined && args.end_s !== undefined && args.end_s <= args.start_s) {
    return { ok: false, message: "end_s must be greater than start_s" };
  }
  const basis = args.basis ?? "auto";
  if (!["auto", "seconds", "phase"].includes(basis)) {
    return { ok: false, message: "basis must be one of auto, seconds, phase" };
  }
  if (args.times_s !== undefined && args.phase !== undefined) {
    return { ok: false, message: "pass either times_s or phase, not both" };
  }
  let times;
  if (args.times_s !== undefined) {
    if (args.sample_count !== undefined) {
      return { ok: false, message: "pass either times_s or sample_count, not both" };
    }
    if (!Array.isArray(args.times_s) || args.times_s.length < MIN_SAMPLES || args.times_s.length > MAX_COMPARE_COLUMNS) {
      return { ok: false, message: `times_s must contain 1 to ${MAX_COMPARE_COLUMNS} times` };
    }
    for (const time of args.times_s) {
      if (typeof time !== "number" || !Number.isFinite(time) || time < 0) {
        return { ok: false, message: "times_s must contain finite nonnegative numbers" };
      }
    }
    times = [...args.times_s];
  }
  let phases;
  if (args.phase !== undefined) {
    if (args.sample_count !== undefined) {
      return { ok: false, message: "pass either phase or sample_count, not both" };
    }
    if (!Array.isArray(args.phase) || args.phase.length < MIN_SAMPLES || args.phase.length > MAX_COMPARE_COLUMNS) {
      return { ok: false, message: `phase must contain 1 to ${MAX_COMPARE_COLUMNS} fractions` };
    }
    for (const phase of args.phase) {
      if (typeof phase !== "number" || !Number.isFinite(phase) || phase < 0 || phase > 1) {
        return { ok: false, message: "phase must contain finite fractions 0..1" };
      }
    }
    phases = [...args.phase];
  }
  let sampleCount = DEFAULT_COMPARE_SAMPLES;
  if (args.sample_count !== undefined) {
    if (
      typeof args.sample_count !== "number" ||
      !Number.isInteger(args.sample_count) ||
      args.sample_count < MIN_SAMPLES ||
      args.sample_count > MAX_COMPARE_COLUMNS
    ) {
      return { ok: false, message: `sample_count must be an integer ${MIN_SAMPLES}..${MAX_COMPARE_COLUMNS}` };
    }
    sampleCount = args.sample_count;
  }
  if (basis === "phase" && (args.times_s !== undefined || args.start_s !== undefined || args.end_s !== undefined)) {
    return { ok: false, message: "basis phase is exclusive with times_s, start_s and end_s" };
  }
  if (phases !== undefined && basis !== "phase") {
    return { ok: false, message: "phase implies basis phase" };
  }
  const layout = args.layout;
  if (layout !== undefined) {
    if (!isPlainObject(layout)) return { ok: false, message: "layout must be an object" };
    for (const key of Object.keys(layout)) {
      if (!["cell_width", "cell_height"].includes(key)) {
        return { ok: false, message: `unknown layout field ${key}` };
      }
    }
  }
  const readCell = (key) => {
    const value = layout?.[key];
    if (value === undefined) return undefined;
    if (typeof value !== "number" || !Number.isInteger(value) || value < MIN_CELL_PX || value > MAX_CELL_PX) {
      return `${key} must be an integer ${MIN_CELL_PX}..${MAX_CELL_PX}`;
    }
    return value;
  };
  const cellWidth = readCell("cell_width");
  if (typeof cellWidth === "string") return { ok: false, message: cellWidth };
  const cellHeight = readCell("cell_height");
  if (typeof cellHeight === "string") return { ok: false, message: cellHeight };
  const budget = args.image_budget;
  if (budget !== undefined) {
    if (!isPlainObject(budget)) return { ok: false, message: "image_budget must be an object" };
    for (const key of Object.keys(budget)) {
      if (!["max_pixels", "max_bytes"].includes(key)) {
        return { ok: false, message: `unknown image_budget field ${key}` };
      }
    }
    for (const key of ["max_pixels", "max_bytes"]) {
      const value = budget[key];
      if (value === undefined) continue;
      if (typeof value !== "number" || !Number.isInteger(value) || value < 1024) {
        return { ok: false, message: `${key} must be an integer of at least 1024` };
      }
      const ceiling = key === "max_bytes" ? MAX_IMAGE_BYTES : MAX_SAMPLES * MAX_CELL_PX * MAX_CELL_PX;
      if (value > ceiling) return { ok: false, message: `${key} must not exceed ${ceiling}` };
    }
  }
  return {
    ok: true,
    request: {
      ...(mode === "standalone" ? { project } : {}),
      sides,
      ...(times !== undefined ? { times_s: times } : {}),
      ...(phases !== undefined ? { phase: phases } : {}),
      ...(args.start_s !== undefined ? { start_s: args.start_s } : {}),
      ...(args.end_s !== undefined ? { end_s: args.end_s } : {}),
      basis,
      sample_count: sampleCount,
      layout: {
        ...(cellWidth !== undefined ? { cell_width: cellWidth } : {}),
        ...(cellHeight !== undefined ? { cell_height: cellHeight } : {}),
      },
      image_budget: {
        max_pixels: budget?.max_pixels ?? DEFAULT_MAX_PIXELS,
        max_bytes: budget?.max_bytes ?? DEFAULT_MAX_BYTES,
      },
    },
  };
}

/** Round one planned time onto the timeline's frames. */
function frameOf(timeS) {
  return Math.max(0, Math.round(timeS * TIMELINE_FPS));
}

/** Sort and drop near-duplicate fractions while keeping the first. */
function normalizePhases(phases) {
  const sorted = [...phases].sort((left, right) => left - right);
  const unique = [];
  for (const phase of sorted) {
    const previous = unique[unique.length - 1];
    if (previous !== undefined && Math.abs(previous - phase) <= TIME_EPSILON_S) continue;
    unique.push(phase);
  }
  return unique;
}

/** Sort and drop near-duplicate seconds while keeping the first. */
function normalizeTimes(times) {
  const sorted = [...times].sort((left, right) => left - right);
  const unique = [];
  for (const time of sorted) {
    const previous = unique[unique.length - 1];
    if (previous !== undefined && Math.abs(previous - time) <= TIME_EPSILON_S) continue;
    unique.push(time);
  }
  return unique;
}

/** Phase columns and their per-side seconds for one synchronized plan. */
function phaseColumns(phases, sides) {
  return phases.map((phase) => ({
    phase: Number(phase.toFixed(4)),
    times_s: sides.map((side) => (side.duration_s > 0 ? Number((phase * side.duration_s).toFixed(3)) : 0)),
  }));
}

/** Equal normalized columns across the full clip of each side. */
function phasePlan(count, sides) {
  if (count <= 1) return phaseColumns([0], sides);
  const looping = sides.every((side) => side.looping === true);
  const denominator = looping ? count : count - 1;
  const phases = [];
  for (let index = 0; index < count; index += 1) phases.push(index / denominator);
  return phaseColumns(phases, sides);
}

/**
 * Plan synchronized columns from two side timelines.
 *
 * @param {object} request Parsed request.
 * @param {Array<{label: string, clip: string, duration_s: number, looping: boolean}>} sides
 * @returns {object} Basis, columns, row labels and range report.
 */
export function planComparison(request, sides) {
  const durations = sides.map((side) =>
    Number.isFinite(side.duration_s) && side.duration_s > 0 ? side.duration_s : 0,
  );
  const withTimeline = sides.map((side, index) => ({
    ...side,
    duration_s: durations[index],
  }));
  const known = durations.filter((duration) => duration > 0);
  const shortest = known.length > 0 ? Math.min(...known) : 0;
  let basis = request.basis;
  if (request.times_s !== undefined) {
    if (basis === "phase") {
      throw new ComparisonError("invalid_argument", "times_s is exclusive with basis phase");
    }
    basis = "seconds";
  } else if (request.phase !== undefined) {
    basis = "phase";
  } else if (basis === "auto") {
    const longest = known.length > 0 ? Math.max(...known) : 0;
    basis = longest > 0 && shortest < longest * (1 - PHASE_THRESHOLD) ? "phase" : "seconds";
  }
  let columns;
  let range;
  let truncatedTo = null;
  if (basis === "phase") {
    if (request.start_s !== undefined || request.end_s !== undefined) {
      throw new ComparisonError(
        "invalid_argument",
        "basis phase samples each side's full clip and ignores start_s and end_s; use basis seconds for a shared window",
      );
    }
    const phases =
      request.phase !== undefined
        ? normalizePhases(request.phase).slice(0, MAX_COMPARE_COLUMNS)
        : null;
    columns = phases !== null
      ? phaseColumns(phases, withTimeline)
      : phasePlan(request.sample_count, withTimeline);
    range = { start_s: 0, end_s: null };
  } else {
    if (shortest > 0) {
      for (const time of request.times_s ?? []) {
        if (time > shortest + TIME_EPSILON_S) {
          throw new ComparisonError(
            "invalid_argument",
            `time_s ${time} is past the shorter clip duration ${Number(shortest.toFixed(3))}s; use basis phase for clips of unequal length`,
          );
        }
      }
    }
    const start = request.start_s ?? 0;
    if (shortest > 0 && start > shortest + TIME_EPSILON_S) {
      throw new ComparisonError(
        "invalid_argument",
        `start_s ${start} is past the shorter clip duration ${Number(shortest.toFixed(3))}s`,
      );
    }
    let end = request.end_s ?? (shortest > 0 ? shortest : start);
    if (shortest > 0 && end > shortest + TIME_EPSILON_S) {
      truncatedTo = Number(shortest.toFixed(3));
      end = shortest;
    }
    range = { start_s: Number(start.toFixed(3)), end_s: Number(end.toFixed(3)) };
    let times;
    if (request.times_s !== undefined) {
      times = normalizeTimes(request.times_s).slice(0, MAX_COMPARE_COLUMNS);
    } else {
      const count = request.sample_count;
      const span = end - start;
      if (count <= 1 || span <= TIME_EPSILON_S) {
        times = [start];
      } else {
        const step = span / (count - 1);
        times = [];
        for (let index = 0; index < count; index += 1) {
          times.push(Math.min(start + index * step, end));
        }
      }
    }
    columns = times.map((time) => ({
      times_s: withTimeline.map(() => Number(time.toFixed(3))),
      ...(basis === "seconds" ? { frame: frameOf(time), label: `${time.toFixed(3)}s` } : {}),
    }));
  }
  for (const column of columns) {
    if (column.phase !== undefined) {
      column.label = `${Math.round(column.phase * 100)}%`;
    }
  }
  return {
    basis,
    rows: COMPARE_ROWS,
    sides: withTimeline,
    columns,
    ...(truncatedTo !== null ? { truncated_to_s: truncatedTo } : {}),
    range,
  };
}

/** Largest text that fits one chip width at the given geometry. */
function fitText(text, geometry, width) {
  let trimmed = text;
  const fits = () => trimmed.length * geometry.advance - geometry.scale + 2 * geometry.padding * geometry.scale <= width - 2 * geometry.inset;
  while (trimmed.length > 1 && !fits()) trimmed = trimmed.slice(0, -1);
  return trimmed;
}

/**
 * Fit the comparison sheet inside one pixel budget.
 *
 * Columns are fixed by the sample plan and rows by the two sides, so only the
 * cell side shrinks. The header and footer bands are measured at each candidate
 * size, which keeps the budget honest instead of reserving a fixed estimate.
 */
export function fitComparisonLayout({
  columns,
  cell_width: requestedWidth,
  cell_height: requestedHeight,
  budget,
  header_chars = 8,
  footer_chars = 8,
}) {
  let width = requestedWidth ?? DEFAULT_CELL_PX;
  let height = requestedHeight ?? DEFAULT_CELL_PX;
  const measure = () => {
    const rowWidth = columns * width;
    const header = labelGeometry({ cell_width: width, cell_height: height, max_chars: header_chars });
    const footer = labelGeometry({ cell_width: rowWidth, cell_height: height, max_chars: footer_chars });
    return {
      headerHeight: header.band_height,
      footerHeight: footer.band_height,
      header,
      footer,
      width: rowWidth,
      height: header.band_height + COMPARE_ROWS * (height + footer.band_height),
      pixels: rowWidth * header.band_height + COMPARE_ROWS * rowWidth * (height + footer.band_height),
    };
  };
  let measured = measure();
  while (measured.pixels > budget.max_pixels) {
    const scale = Math.sqrt(budget.max_pixels / measured.pixels);
    const nextWidth = Math.max(MIN_CELL_PX, Math.floor((width * scale) / 8) * 8);
    const nextHeight = Math.max(MIN_CELL_PX, Math.floor((height * scale) / 8) * 8);
    if (nextWidth === width && nextHeight === height) {
      throw new ComparisonError(
        "image_budget_exceeded",
        `a ${COMPARE_ROWS}x${columns} comparison at ${MIN_CELL_PX}px cells needs ${measured.pixels} pixels, over the ${budget.max_pixels} budget`,
      );
    }
    width = nextWidth;
    height = nextHeight;
    measured = measure();
  }
  return {
    columns,
    rows: COMPARE_ROWS,
    cell_width: width,
    cell_height: height,
    header_height: measured.headerHeight,
    footer_height: measured.footerHeight,
    width: measured.width,
    height: measured.height,
    artwork_width: width * columns,
    artwork_height: height * COMPARE_ROWS,
    pixels: measured.pixels,
    header_geometry: measured.header,
    footer_geometry: measured.footer,
  };
}

/** Copy one decoded artwork sheet into its row of the comparison canvas. */
function copyRow(target, source, offsetY) {
  const rowBytes = target.width * 4;
  source.pixels.copy(target.pixels, offsetY * rowBytes, 0, source.height * rowBytes);
}

/**
 * Refuse a label the bundled font cannot paint.
 *
 * A character outside the font used to paint nothing, leaving a blank chip
 * that the receipt still described as a name. Failing here keeps the pixels and
 * the metadata in agreement.
 */
function assertPaintable(lines, what) {
  for (const line of lines) {
    for (const text of line) {
      const missing = unpaintableText(text);
      if (missing.length > 0) {
        throw new ComparisonError(
          "invalid_argument",
          `${what} ${JSON.stringify(text)} contains characters the 5x7 label font cannot paint: ${missing.join(", ")}`,
        );
      }
    }
  }
}

/**
 * The header chip of every column and the footer chip of every row.
 *
 * The comparison sheet owns this placement, so receipts can read a chip's text
 * back out of the returned PNG with the same rectangles that painted it.
 */
export function comparisonLabelChips(layout) {
  const header = [];
  for (let column = 0; column < layout.columns; column += 1) {
    header.push({
      x: column * layout.cell_width,
      y: 0,
      width: layout.cell_width,
      height: layout.header_height,
    });
  }
  const footer = [];
  for (let row = 0; row < COMPARE_ROWS; row += 1) {
    footer.push({
      x: 0,
      y: layout.header_height + row * (layout.cell_height + layout.footer_height) + layout.cell_height,
      width: layout.width,
      height: layout.footer_height,
    });
  }
  return { header, footer };
}

/** The geometry fields a receipt needs to read its own pixels back. */
function geometryReceipt(geometry) {
  return {
    scale: geometry.scale,
    advance: geometry.advance,
    glyph_width: geometry.glyph_width,
    glyph_height: geometry.glyph_height,
    line_gap: geometry.line_gap,
    padding: geometry.padding,
    inset: geometry.inset,
  };
}

/**
 * Compose the labelled comparison sheet from two rendered artwork rows.
 *
 * Both preview calls return a one-row grid of the same cell size and columns,
 * so this step only stacks them, then adds one header chip per column and one
 * label chip per side. No artwork pixel is scaled or cropped.
 *
 * @returns {{image: object, data: string, header_texts: string[][], footer_texts: string[][]}}
 */
export function composeComparisonSheet({ layout, column_lines, row_lines, images }) {
  if (images.length !== COMPARE_ROWS) {
    throw new ComparisonError("preview_mismatch", `expected ${COMPARE_ROWS} artwork rows, got ${images.length}`);
  }
  const width = layout.width;
  const height = layout.height;
  const composed = { width, height, pixels: Buffer.alloc(width * height * 4) };
  for (let row = 0; row < COMPARE_ROWS; row += 1) {
    const image = images[row];
    if (image.width !== layout.artwork_width || image.height !== layout.cell_height) {
      throw new ComparisonError(
        "preview_mismatch",
        `artwork row ${row} is ${image.width}x${image.height}, expected ${layout.artwork_width}x${layout.cell_height}`,
      );
    }
    copyRow(composed, image, layout.header_height + row * (layout.cell_height + layout.footer_height));
  }
  const header = layout.header_geometry;
  const footer = layout.footer_geometry;
  const labelChips = comparisonLabelChips(layout);
  const chips = [];
  column_lines.forEach((lines, column) => {
    chips.push({
      rect: labelChips.header[column],
      geometry: header,
      lines: lines.map((line) => fitText(line, header, layout.cell_width)),
    });
  });
  row_lines.forEach((lines, row) => {
    chips.push({
      rect: labelChips.footer[row],
      geometry: footer,
      lines: lines.map((line) => fitText(line, footer, width)),
    });
  });
  const painted = paintChips(composed, chips);
  const encoded = encodePng(painted.image);
  return {
    image: painted.image,
    data: encoded.toString("base64"),
    header_texts: painted.texts.slice(0, column_lines.length),
    footer_texts: painted.texts.slice(column_lines.length),
    geometry: { header, footer },
  };
}

/** Sample count the motion summary is asked for, matching the storyboard planner. */
const ANALYSIS_SAMPLES = 24;

/** Sample one clip's duration, looping and revision through `animator_analyze`. */
async function timelineOf(owner, side) {
  const envelope = envelopeOf(
    await owner.call("animator_analyze", {
      clip: side.clip,
      ...(side.skin !== undefined ? { skin: side.skin } : {}),
      sample_count: ANALYSIS_SAMPLES,
      mode: "summary",
    }),
  );
  if (!envelope || envelope.ok !== true) {
    const error = isPlainObject(envelope?.error) ? envelope.error : {};
    throw new ComparisonError(
      typeof error.code === "string" ? error.code : "invalid_argument",
      typeof error.message === "string" ? error.message : `cannot analyze clip ${side.clip}`,
    );
  }
  const summary = isPlainObject(envelope.summary) ? envelope.summary : {};
  return {
    duration_s: typeof summary.duration_s === "number" ? summary.duration_s : 0,
    looping: summary.looping === true,
    revision: Number.isSafeInteger(envelope.revision) ? envelope.revision : null,
  };
}


/**
 * Compose the comparison tool over one document owner.
 *
 * @param {{call: Function, close?: Function}} owner Document owner.
 * @param {{mode?: "standalone"|"bridge"}} [options] Owner mode.
 * @returns {{call: Function, close?: Function}}
 */
export function composeComparison(owner, { mode = "standalone" } = {}) {
  if (owner === null || typeof owner !== "object" || typeof owner.call !== "function") {
    throw new TypeError("composeComparison(owner) requires an owner with { call }");
  }
  let queue = Promise.resolve();

  function serialize(task) {
    const run = queue.then(task, task);
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async function planCall(request) {
    const discovery = [];
    let defaultSkin;
    const resolved = [];
    for (const side of request.sides) {
      let skin = side.skin;
      if (skin === undefined) {
        if (defaultSkin === undefined) {
          const envelope = envelopeOf(await owner.call("animator_inspect", { mode: "summary" }));
          discovery.push("animator_inspect");
          const summary = isPlainObject(envelope?.summary) ? envelope.summary : null;
          const found = summary?.default_skin;
          if (typeof found !== "string" || found.length === 0) {
            throw new ComparisonError(
              "invalid_argument",
              `skin was omitted for clip ${side.clip} and the document has no default_skin`,
            );
          }
          defaultSkin = found;
        }
        skin = defaultSkin;
      }
      resolved.push({ ...side, skin });
    }
    const timelines = [];
    for (const side of resolved) {
      timelines.push(await timelineOf(owner, side));
      discovery.push("animator_analyze");
    }
    const revisions = timelines
      .map((timeline) => timeline.revision)
      .filter((revision) => Number.isSafeInteger(revision));
    if (revisions.length > 1 && revisions.some((revision) => revision !== revisions[0])) {
      throw new ComparisonError(
        "revision_changed",
        `the document changed while reading the two sides (${revisions.join(", ")}); retry the comparison`,
        { revision: revisions[revisions.length - 1] },
      );
    }
    const sides = resolved.map((side, index) => ({
      ...side,
      ...timelines[index],
    }));
    const plan = planComparison(request, sides);
    const headerLinesFor = (column) =>
      column.phase !== undefined
        ? [column.label, "phase"]
        : [`#${frameOf(column.times_s[0])}`, column.label];
    const footerLines = (side) => [
      side.label,
      side.duration_s > 0 ? `${side.duration_s.toFixed(3)}s` : "unknown",
    ];
    const columnLines = plan.columns.map(headerLinesFor);
    const rowLines = plan.sides.map(footerLines);
    assertPaintable(columnLines, "column header");
    assertPaintable(rowLines, "row label");
    const headerChars = columnLines.reduce(
      (longest, lines) => Math.max(longest, ...lines.map((line) => line.length)),
      1,
    );
    const footerChars = rowLines.reduce(
      (longest, lines) => Math.max(longest, ...lines.map((line) => line.length)),
      1,
    );
    const layout = fitComparisonLayout({
      columns: plan.columns.length,
      cell_width: request.layout.cell_width,
      cell_height: request.layout.cell_height,
      budget: request.image_budget,
      header_chars: headerChars,
      footer_chars: footerChars,
    });
    const previewName = mode === "standalone" ? "animator_native_preview" : "animator_preview";
    const images = [];
    for (let index = 0; index < plan.sides.length; index += 1) {
      const side = plan.sides[index];
      const times = plan.columns.map((column) => column.times_s[index]);
      const forwarded = {
        ...(mode === "standalone" ? { project: request.project } : {}),
        clip: side.clip,
        ...(side.skin !== undefined ? { skin: side.skin } : {}),
        times_s: times,
        cell_width: layout.cell_width,
        cell_height: layout.cell_height,
        columns: plan.columns.length,
        ...(mode === "standalone" ? { framing: SHARED_FRAMING } : {}),
      };
      const rendered = await owner.call(previewName, forwarded);
      discovery.push(previewName);
      if (rendered?.isError === true) {
        const envelope = envelopeOf(rendered);
        const error = isPlainObject(envelope?.error) ? envelope.error : {};
        return fail(
          Number.isSafeInteger(envelope?.revision) ? envelope.revision : undefined,
          typeof error.code === "string" ? error.code : "preview_failed",
          typeof error.message === "string" ? error.message : "the preview renderer refused a comparison row",
        );
      }
      const image = imageOf(rendered);
      if (!image) return fail(undefined, "preview_failed", "the preview renderer returned no image");
      const envelope = envelopeOf(rendered);
      const revision = Number.isSafeInteger(envelope?.revision) ? envelope.revision : undefined;
      if (revision !== undefined && revisions.length > 0 && revision !== revisions[0]) {
        return fail(
          revision,
          "revision_changed",
          `the document moved to revision ${revision} while rendering row ${side.label}; retry the comparison`,
        );
      }
      const renderedTimes = Array.isArray(envelope?.times_s) ? envelope.times_s : null;
      if (
        renderedTimes !== null &&
        (renderedTimes.length !== times.length ||
          renderedTimes.some((time, at) => typeof time !== "number" || Math.abs(time - times[at]) > TIME_EPSILON_S))
      ) {
        return fail(
          revision,
          "preview_mismatch",
          `row ${side.label} sampled [${renderedTimes.join(", ")}] instead of [${times.join(", ")}]`,
        );
      }
      const size = pngSize(image.data);
      if (size === null) {
        return fail(revision, "preview_mismatch", `row ${side.label} returned bytes without a PNG header`);
      }
      if (size.width !== layout.artwork_width || size.height !== layout.cell_height) {
        return fail(
          revision,
          "preview_mismatch",
          `row ${side.label} returned ${size.width}x${size.height}, expected ${layout.artwork_width}x${layout.cell_height}`,
        );
      }
      images.push(decodePng(Buffer.from(image.data, "base64")));
    }
    const composed = composeComparisonSheet({
      layout,
      column_lines: columnLines,
      row_lines: rowLines,
      images,
    });
    const bytes = imageBytes(composed.data);
    if (bytes > request.image_budget.max_bytes) {
      return fail(
        revisions[0],
        "image_budget_exceeded",
        `the labelled comparison encoded to ${bytes} bytes, over the ${request.image_budget.max_bytes} byte budget; lower cell_width, cell_height or sample_count`,
        { bytes, max_bytes: request.image_budget.max_bytes },
      );
    }
    const revision = revisions.length > 0 ? revisions[0] : undefined;
    const body = {
      ...(revision !== undefined ? { revision } : {}),
      comparison: true,
      basis: plan.basis,
      framing: mode === "standalone" ? SHARED_FRAMING : "clip",
      sides: plan.sides.map((side, index) => ({
        label: side.label,
        clip: side.clip,
        ...(side.skin !== undefined ? { skin: side.skin } : {}),
        duration_s: side.duration_s > 0 ? Number(side.duration_s.toFixed(3)) : null,
        looping: side.looping === true,
        row: index,
      })),
      range: plan.range,
      ...(plan.truncated_to_s !== undefined ? { truncated_to_s: plan.truncated_to_s } : {}),
      sample_count: plan.columns.length,
      columns: plan.columns.map((column, index) => ({
        index,
        ...(column.phase !== undefined ? { phase: column.phase } : {}),
        ...(column.frame !== undefined ? { frame: column.frame } : {}),
        label: column.label,
        times_s: column.times_s,
        header: composed.header_texts[index],
      })),
      layout: {
        columns: layout.columns,
        rows: layout.rows,
        cell_width: layout.cell_width,
        cell_height: layout.cell_height,
        header_height: layout.header_height,
        footer_height: layout.footer_height,
        width: layout.width,
        height: layout.height,
        pixels: layout.pixels,
        artwork_width: layout.artwork_width,
        artwork_height: layout.artwork_height,
      },
      labels: {
        painted: true,
        font: "5x7",
        columns: composed.geometry.header.scale,
        rows: composed.geometry.footer.scale,
        rows_text: composed.footer_texts,
        header_texts: composed.header_texts,
        header_geometry: geometryReceipt(composed.geometry.header),
        footer_geometry: geometryReceipt(composed.geometry.footer),
        placement: "header_and_footer",
        chip_color: composed.geometry.header.chip,
        ink: composed.geometry.header.ink,
        contrast: contrastRatio(composed.geometry.header.ink, composed.geometry.header.chip),
      },
      image: {
        mime: "image/png",
        bytes,
        max_bytes: request.image_budget.max_bytes,
        local_only: true,
        labels_painted: true,
      },
      discovery,
    };
    return succeed(body, { data: composed.data, mimeType: "image/png" });
  }

  return {
    async call(name, args) {
      if (name !== COMPARISON_TOOL) return owner.call(name, args);
      return serialize(async () => {
        try {
          const parsed = parseComparisonArgs(args ?? {}, { mode });
          if (!parsed.ok) {
            return fail(undefined, "invalid_argument", `parse arguments: ${parsed.message}`);
          }
          return await planCall(parsed.request);
        } catch (error) {
          if (error instanceof ComparisonError) {
            const revision = isPlainObject(error.extra) ? error.extra.revision : undefined;
            return fail(revision, error.code, error.message, error.extra);
          }
          return fail(undefined, "comparison_failed", error instanceof Error ? error.message : String(error));
        }
      });
    },
    ...(typeof owner.close === "function" ? { close: (...closeArgs) => owner.close(...closeArgs) } : {}),
  };
}
