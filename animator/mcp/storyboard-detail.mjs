// Cells, neighbouring poses and onion skins served from one stored sheet.
//
// `animator_storyboard` already returns a labelled contact sheet plus a
// revision-bound handle. This module answers detail requests against that
// handle by reusing the pixels it already rendered: a `crop` copies the cells a
// cell or time range names, `poses` lays the anchor cell and its temporal
// neighbours out as a strip, and `onion` ghosts those neighbours over the
// anchor in two tints. Every cell is copied pixel for pixel, caption band
// included, so timing and subject framing stay exactly those of the sheet the
// receipt described.
//
// Nothing here renders, reads a document or writes one. The stored capture is
// the source, so a detail request costs one bounded revision read in
// `storyboard.mjs` and no preview call. A crop is bounded by the captured
// sheet, a request names at most `MAX_DETAIL_CELLS` cells, and the encoded
// result is measured against `max_bytes` before it is returned.

import { decodePng, encodePng } from "./image-labels.mjs";

/** Detail kinds one stored sheet can answer without rendering again. */
export const DETAIL_KINDS = Object.freeze(["crop", "poses", "onion"]);

/** Largest number of cells one detail request may name. */
export const MAX_DETAIL_CELLS = 12;
/** Largest neighbour count on one side of the anchor cell. */
export const MAX_NEIGHBORS = 2;
/** Default neighbour count on one side of the anchor cell. */
export const DEFAULT_NEIGHBORS = 1;
/** Ghost opacity for the first neighbour on each side. */
export const GHOST_ALPHA = 0.35;
/** Second-neighbour ghost opacity. */
export const GHOST_ALPHA_FAR = 0.18;
/** Share of the tint colour mixed into a ghost pose. */
export const GHOST_TINT_STRENGTH = 0.5;
/** Ghost tints: the earlier pose is warm, the later one cool. */
export const GHOST_TINTS = Object.freeze({
  previous: Object.freeze([255, 72, 72]),
  next: Object.freeze([72, 128, 255]),
});
/** Smallest accepted `max_bytes`, matching the storyboard image budget. */
export const MIN_DETAIL_BYTES = 1024;
/** Largest accepted `max_bytes`: the base64 transport ceiling. */
export const MAX_DETAIL_BYTES = 4_718_592;
/** Two times closer than this name the same captured frame. */
const TIME_EPSILON_S = 1e-6;

const isPlainObject = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A refused detail request, carrying its stable error code. */
export class DetailError extends Error {
  constructor(code, message, extra) {
    super(message);
    this.name = "DetailError";
    this.code = code;
    this.extra = extra;
  }
}

/** The detail fields one request may carry. */
const DETAIL_FIELDS = [
  "kind",
  "cell",
  "cells",
  "time_s",
  "start_s",
  "end_s",
  "neighbors",
  "max_bytes",
];

/**
 * Validate one `detail` argument object.
 *
 * A detail request names its kind and one selector: a captured cell index, a
 * list of cell indices, one time, or a time range. `poses` and `onion` take one
 * anchor cell or time and an optional neighbour count.
 *
 * @param {unknown} value Raw `detail` argument.
 * @returns {{ok: true, detail: object}|{ok: false, message: string}}
 */
export function parseDetailRequest(value) {
  if (!isPlainObject(value)) return { ok: false, message: "detail must be an object" };
  for (const key of Object.keys(value)) {
    if (!DETAIL_FIELDS.includes(key)) return { ok: false, message: `unknown detail field ${key}` };
  }
  if (typeof value.kind !== "string" || !DETAIL_KINDS.includes(value.kind)) {
    return { ok: false, message: `kind must be one of ${DETAIL_KINDS.join(", ")}` };
  }
  const selectors = ["cell", "cells", "time_s"].filter((key) => value[key] !== undefined);
  const range = value.start_s !== undefined || value.end_s !== undefined;
  if (range) {
    if (value.start_s === undefined || value.end_s === undefined) {
      return { ok: false, message: "a time range needs both start_s and end_s" };
    }
    for (const key of ["start_s", "end_s"]) {
      const time = value[key];
      if (typeof time !== "number" || !Number.isFinite(time) || time < 0) {
        return { ok: false, message: `${key} must be a finite nonnegative number` };
      }
    }
    if (value.end_s <= value.start_s) {
      return { ok: false, message: "end_s must be greater than start_s" };
    }
  }
  if (selectors.length + (range ? 1 : 0) !== 1) {
    return { ok: false, message: "detail needs exactly one of cell, cells, time_s or start_s/end_s" };
  }
  const detail = { kind: value.kind };
  if (value.cell !== undefined) {
    if (!Number.isInteger(value.cell) || value.cell < 0) {
      return { ok: false, message: "cell must be a nonnegative integer" };
    }
    detail.cell = value.cell;
  }
  if (value.cells !== undefined) {
    if (!Array.isArray(value.cells) || value.cells.length < 1 || value.cells.length > MAX_DETAIL_CELLS) {
      return { ok: false, message: `cells must contain 1 to ${MAX_DETAIL_CELLS} cell indices` };
    }
    for (const cell of value.cells) {
      if (!Number.isInteger(cell) || cell < 0) {
        return { ok: false, message: "cells must contain nonnegative integers" };
      }
    }
    detail.cells = [...value.cells];
  }
  if (value.time_s !== undefined) {
    if (typeof value.time_s !== "number" || !Number.isFinite(value.time_s) || value.time_s < 0) {
      return { ok: false, message: "time_s must be a finite nonnegative number" };
    }
    detail.time_s = value.time_s;
  }
  if (range) {
    detail.start_s = value.start_s;
    detail.end_s = value.end_s;
  }
  if (detail.kind !== "crop") {
    if (detail.cells !== undefined) {
      return { ok: false, message: `${detail.kind} takes one cell or time_s, not cells` };
    }
    if (detail.start_s !== undefined) {
      return { ok: false, message: `${detail.kind} takes one cell or time_s, not a time range` };
    }
  }
  if (value.neighbors !== undefined) {
    if (detail.kind === "crop") {
      return { ok: false, message: "neighbors applies to poses and onion, not crop" };
    }
    if (
      !Number.isInteger(value.neighbors) ||
      value.neighbors < 1 ||
      value.neighbors > MAX_NEIGHBORS
    ) {
      return { ok: false, message: `neighbors must be an integer 1..${MAX_NEIGHBORS}` };
    }
    detail.neighbors = value.neighbors;
  }
  if (value.max_bytes !== undefined) {
    if (
      !Number.isInteger(value.max_bytes) ||
      value.max_bytes < MIN_DETAIL_BYTES ||
      value.max_bytes > MAX_DETAIL_BYTES
    ) {
      return { ok: false, message: `max_bytes must be an integer ${MIN_DETAIL_BYTES}..${MAX_DETAIL_BYTES}` };
    }
    detail.max_bytes = value.max_bytes;
  }
  return { ok: true, detail };
}

/** Where one row-major cell sits in the captured sheet, caption band included. */
function rectOfCell(layout, index) {
  const column = index % layout.columns;
  const row = Math.floor(index / layout.columns);
  return {
    x: column * layout.cell_width,
    y: row * (layout.cell_height + layout.caption_height),
    width: layout.cell_width,
    height: layout.cell_height + layout.caption_height,
  };
}

/** Copy one rectangle out of a decoded RGBA image. */
function copyRegion(source, rect) {
  const pixels = Buffer.alloc(rect.width * rect.height * 4);
  const rowBytes = rect.width * 4;
  for (let y = 0; y < rect.height; y += 1) {
    const from = ((rect.y + y) * source.width + rect.x) * 4;
    source.pixels.copy(pixels, y * rowBytes, from, from + rowBytes);
  }
  return { width: rect.width, height: rect.height, pixels };
}

/** Lay several equal-sized cells out left to right, in the order given. */
function stripOf(source, rects) {
  const width = rects.reduce((total, rect) => total + rect.width, 0);
  const height = rects.reduce((tallest, rect) => Math.max(tallest, rect.height), 0);
  const pixels = Buffer.alloc(width * height * 4);
  let left = 0;
  for (const rect of rects) {
    for (let y = 0; y < rect.height; y += 1) {
      const from = ((rect.y + y) * source.width + rect.x) * 4;
      const to = (y * width + left) * 4;
      source.pixels.copy(pixels, to, from, from + rect.width * 4);
    }
    left += rect.width;
  }
  return { width, height, pixels };
}

/** Blend one tinted ghost pose over a base image of the same size. */
function ghostOver(base, ghost, { alpha, tint }) {
  const pixels = base.pixels;
  for (let at = 0; at < pixels.length; at += 4) {
    const ghostAlpha = ghost.pixels[at + 3] / 255;
    if (ghostAlpha === 0) continue;
    const mix = alpha * ghostAlpha;
    for (let channel = 0; channel < 3; channel += 1) {
      const source = ghost.pixels[at + channel] * (1 - GHOST_TINT_STRENGTH) +
        tint[channel] * GHOST_TINT_STRENGTH;
      pixels[at + channel] = Math.round(pixels[at + channel] * (1 - mix) + source * mix);
    }
    pixels[at + 3] = Math.max(pixels[at + 3], Math.round(alpha * 255));
  }
}

/** Resolve one captured cell index, refusing an index the sheet does not have. */
function cellAt(frames, cell) {
  if (!Number.isInteger(cell) || cell < 0 || cell >= frames.length) {
    throw new DetailError(
      "cell_out_of_range",
      `cell ${cell} is not on this sheet, which captured cells 0..${frames.length - 1}`,
      { cells: frames.length },
    );
  }
  return cell;
}

/** The captured cell closest to one requested time, with its measured offset. */
function cellAtTime(frames, time) {
  let best = 0;
  for (let index = 1; index < frames.length; index += 1) {
    if (Math.abs(frames[index].time_s - time) < Math.abs(frames[best].time_s - time)) best = index;
  }
  return best;
}

/** The captured cells whose time falls inside one closed range. */
function cellsInRange(frames, start, end) {
  const inside = [];
  for (let index = 0; index < frames.length; index += 1) {
    const time = frames[index].time_s;
    if (time >= start - TIME_EPSILON_S && time <= end + TIME_EPSILON_S) inside.push(index);
  }
  if (inside.length === 0) {
    throw new DetailError(
      "not_captured",
      `no captured cell lies in ${start}..${end}s; the sheet captured ` +
        `${frames.map((frame) => `${frame.time_s}s`).join(", ")}`,
      { captured_s: frames.map((frame) => frame.time_s) },
    );
  }
  return inside;
}

/**
 * Check that a run of cells can be copied out as one rectangle.
 *
 * A single row is always a rectangle. A multi-row run has to start at the first
 * column and reach the last cell of its final row, otherwise the bounding box
 * would carry cells the caller never asked for.
 */
function cropRectOf(frames, indices, layout) {
  for (let position = 1; position < indices.length; position += 1) {
    if (indices[position] !== indices[position - 1] + 1) {
      throw new DetailError(
        "cells_not_contiguous",
        `cells ${indices.join(", ")} are not one contiguous run; a crop copies a rectangle of the sheet`,
        { cells: indices },
      );
    }
  }
  const first = indices[0];
  const last = indices[indices.length - 1];
  const firstRow = Math.floor(first / layout.columns);
  const lastRow = Math.floor(last / layout.columns);
  if (firstRow !== lastRow) {
    const startsRow = first % layout.columns === 0;
    const endsRow = last % layout.columns === layout.columns - 1 || last === frames.length - 1;
    if (!startsRow || !endsRow) {
      throw new DetailError(
        "cells_not_contiguous",
        `cells ${first}..${last} span rows without covering them; crop one row or a whole-row band`,
        { cells: indices },
      );
    }
  }
  const columnsWide = firstRow === lastRow ? indices.length : layout.columns;
  return {
    x: (first % layout.columns) * layout.cell_width,
    y: firstRow * (layout.cell_height + layout.caption_height),
    width: columnsWide * layout.cell_width,
    height: (lastRow - firstRow + 1) * (layout.cell_height + layout.caption_height),
  };
}

/**
 * Plan one detail answer against a stored sheet without touching its pixels.
 *
 * @param {object} detail Parsed detail request.
 * @param {{layout: object, frames: object[]}} record Stored storyboard body.
 * @returns {object} Cells to copy, the crop rectangle and any ghost list.
 */
export function planDetail(detail, { layout, frames }) {
  if (!Array.isArray(frames) || frames.length === 0) {
    throw new DetailError("detail_unavailable", "the stored sheet carries no captured frames");
  }
  const maxBytes = detail.max_bytes ?? MAX_DETAIL_BYTES;
  if (detail.kind === "crop") {
    let indices;
    if (detail.cells !== undefined) {
      indices = detail.cells.map((cell) => cellAt(frames, cell));
      indices = [...new Set(indices)].sort((left, right) => left - right);
    } else if (detail.cell !== undefined) {
      indices = [cellAt(frames, detail.cell)];
    } else if (detail.time_s !== undefined) {
      indices = [cellAtTime(frames, detail.time_s)];
    } else {
      indices = cellsInRange(frames, detail.start_s, detail.end_s);
    }
    if (indices.length > MAX_DETAIL_CELLS) {
      throw new DetailError(
        "invalid_argument",
        `the crop names ${indices.length} cells, over the ${MAX_DETAIL_CELLS}-cell bound`,
      );
    }
    return {
      kind: detail.kind,
      cells: indices,
      crop: cropRectOf(frames, indices, layout),
      max_bytes: maxBytes,
      ...(detail.time_s !== undefined ? { requested_s: detail.time_s } : {}),
      ...(detail.start_s !== undefined ? { range_s: [detail.start_s, detail.end_s] } : {}),
    };
  }
  const anchor = detail.cell !== undefined
    ? cellAt(frames, detail.cell)
    : cellAtTime(frames, detail.time_s);
  const neighbors = detail.neighbors ?? DEFAULT_NEIGHBORS;
  const ghosts = [];
  for (let distance = 1; distance <= neighbors; distance += 1) {
    const before = anchor - distance;
    const after = anchor + distance;
    const alpha = distance === 1 ? GHOST_ALPHA : GHOST_ALPHA_FAR;
    if (before >= 0) {
      ghosts.push({ index: before, side: "previous", alpha, tint: GHOST_TINTS.previous });
    }
    if (after < frames.length) {
      ghosts.push({ index: after, side: "next", alpha, tint: GHOST_TINTS.next });
    }
  }
  const indices = [...new Set([anchor, ...ghosts.map((ghost) => ghost.index)])].sort(
    (left, right) => left - right,
  );
  return {
    kind: detail.kind,
    cells: indices,
    anchor,
    neighbors,
    ghosts,
    center: indices.indexOf(anchor),
    max_bytes: maxBytes,
    ...(detail.time_s !== undefined ? { requested_s: detail.time_s } : {}),
  };
}

/** The frame-map entry of one cell, copied so a caller can trust its timing. */
function frameOf(frames, index) {
  return { ...frames[index], index };
}

/**
 * Compose one detail image from a stored sheet and describe it.
 *
 * @param {{capture: {data: string}, record: {layout: object, frames: object[]}, detail: object}} input
 * @returns {{body: object, image: {data: string, mimeType: string}}}
 */
export function buildDetail({ capture, record, detail }) {
  if (!isPlainObject(capture) || typeof capture.data !== "string") {
    throw new DetailError("detail_unavailable", "the stored sheet kept no pixels to reuse");
  }
  let sheet;
  try {
    sheet = decodePng(Buffer.from(capture.data, "base64"));
  } catch (error) {
    throw new DetailError(
      "preview_unsupported",
      `cannot read the stored sheet: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const plan = planDetail(detail, record);
  let image;
  const body = {
    detail: {
      kind: plan.kind,
      ...(plan.requested_s !== undefined ? { requested_s: Number(plan.requested_s.toFixed(3)) } : {}),
      ...(plan.range_s !== undefined
        ? { range_s: { start_s: Number(plan.range_s[0].toFixed(3)), end_s: Number(plan.range_s[1].toFixed(3)) } }
        : {}),
      reusable: true,
    },
    cells: plan.cells,
    frames: plan.cells.map((index) => frameOf(record.frames, index)),
    layout: {
      columns: record.layout.columns,
      rows: record.layout.rows,
      cell_width: record.layout.cell_width,
      cell_height: record.layout.cell_height,
      caption_height: record.layout.caption_height,
    },
  };
  if (plan.kind === "crop") {
    image = copyRegion(sheet, plan.crop);
    body.crop = plan.crop;
    body.detail.width = plan.crop.width;
    body.detail.height = plan.crop.height;
  } else {
    const anchorRect = rectOfCell(record.layout, plan.anchor);
    if (plan.kind === "onion") {
      image = copyRegion(sheet, anchorRect);
      for (const ghost of [...plan.ghosts].sort((left, right) => left.alpha - right.alpha)) {
        ghostOver(image, copyRegion(sheet, rectOfCell(record.layout, ghost.index)), ghost);
      }
      body.ghosts = plan.ghosts.map((ghost) => ({
        ...frameOf(record.frames, ghost.index),
        side: ghost.side,
        alpha: ghost.alpha,
        tint: [...ghost.tint],
      }));
      body.tint = { previous: [...GHOST_TINTS.previous], next: [...GHOST_TINTS.next] };
    } else {
      image = stripOf(
        sheet,
        plan.cells.map((index) => rectOfCell(record.layout, index)),
      );
      body.center = plan.center;
    }
    const anchorFrame = frameOf(record.frames, plan.anchor);
    body.anchor = anchorFrame;
    body.anchor_snapped_s = Number(
      Math.abs((plan.requested_s ?? anchorFrame.time_s) - anchorFrame.time_s).toFixed(3),
    );
    body.neighbors = plan.neighbors;
    body.detail.width = image.width;
    body.detail.height = image.height;
  }
  const encoded = encodePng(image);
  if (encoded.length > plan.max_bytes) {
    throw new DetailError(
      "image_budget_exceeded",
      `the ${plan.kind} encoded to ${encoded.length} bytes, over the ${plan.max_bytes} byte budget; ` +
        "request fewer cells or raise max_bytes",
      { bytes: encoded.length, max_bytes: plan.max_bytes },
    );
  }
  body.image = {
    mime: "image/png",
    bytes: encoded.length,
    max_bytes: plan.max_bytes,
    local_only: true,
    labels_painted: true,
  };
  return { body, image: { data: encoded.toString("base64"), mimeType: "image/png" } };
}
