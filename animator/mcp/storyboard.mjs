// Bounded storyboard planning over the existing preview machinery.
//
// `animator_storyboard` names a clip, a range, a sample count and a layout, and
// answers one bounded contact sheet plus a compact frame map. Planning is a pure
// function of the clip timeline (`duration_s`, `looping`), the requested range
// and the sampling mode, so the same times and labels reach either renderer:
// bridge mode forwards the resolved `times_s` to the connected editor's
// `animator_preview`, and standalone mode forwards them to
// `animator_native_preview`. Neither preview schema changes, so discovery,
// compatibility and every existing preview call stay as they were.
//
// Metadata comes from tools that already exist: `animator_analyze` in summary
// mode reports `duration_s`, `looping` and the motion peaks that make issue
// sampling possible, and `animator_select` pages one clip's events. Both are
// bounded reads, so planning never reads a document snapshot.
//
// A frame map is revision-bound: the handle it carries names the revision the
// image was rendered from and expires after a short, documented lifetime, so a
// caller can refer to a plan it already paid for without re-rendering it and can
// never reuse one against a newer document.
// The same handle addresses the pixels it captured. `storyboard-detail.mjs`
// answers a `crop`, `poses` or `onion` detail by copying cells of that stored
// sheet, so a follow-up look at one cell, its neighbours or a ghosted overlay
// costs one revision read and no render, and refuses a stale or expired handle
// exactly as a frame-map replay does.

import { randomBytes } from "node:crypto";

import {
  contrastRatio,
  decodePng,
  encodePng,
  labelGeometry,
  labelLines,
  paintLabels,
} from "./image-labels.mjs";
import {
  buildDetail,
  DetailError,
  parseDetailRequest,
} from "./storyboard-detail.mjs";
import {
  representativeContextCount,
  selectRepresentativePlan,
} from "./frame-selection.mjs";

/** The additive tool this module implements. */
export const STORYBOARD_TOOL = "animator_storyboard";

/** Timeline rate the frame numbers use, matching the editor timeline. */
export const TIMELINE_FPS = 24;

/** Smallest accepted cell side in pixels, matching the preview tools. */
export const MIN_CELL_PX = 64;
/** Largest accepted cell side in pixels, matching the preview tools. */
export const MAX_CELL_PX = 512;
/** Largest accepted number of sampled cells, matching the preview tools. */
export const MAX_SAMPLES = 12;
/** Largest accepted number of columns, matching the preview tools. */
export const MAX_COLUMNS = 6;
/** Smallest accepted number of sampled cells. */
export const MIN_SAMPLES = 1;
/** Default sample count of an interval plan. */
export const DEFAULT_SAMPLE_COUNT = 4;
/** Default sampled cell side in pixels. */
export const DEFAULT_CELL_PX = 256;
/** Default sheet pixel budget: two megapixels. */
export const DEFAULT_MAX_PIXELS = 2_000_000;
/** Default encoded-image budget: 1.5 MB. */
export const DEFAULT_MAX_BYTES = 1_500_000;
/** Base64 PNG transport ceiling: 6 MiB of base64, as the bridge and CLI bound it. */
export const MAX_IMAGE_BYTES = 4_718_592;
/** Hard pixel ceiling, matching the native preview's sheet bound. */
export const MAX_SHEET_PIXELS = MAX_SAMPLES * MAX_CELL_PX * MAX_CELL_PX;
/** Default lifetime of one revision-bound frame map handle. */
export const DEFAULT_HANDLE_TTL_MS = 120_000;
/** Largest number of frame maps one process keeps. */
export const DEFAULT_HANDLE_LIMIT = 16;
/** Sample count the motion summary is asked for when issue sampling is requested. */
const ANALYSIS_SAMPLES = 24;
/** Tolerance below which two planned times count as the same cell. */
const TIME_EPSILON_S = 1e-6;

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
    return { data: item.data, mimeType: typeof item.mimeType === "string" ? item.mimeType : "image/png" };
  }
  return null;
}

/** Decoded byte length of one base64 image body. */
export function imageBytes(data) {
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return Math.floor((data.length * 3) / 4) - padding;
}

/** Encoded PNG width and height read from its IHDR, or `null` when it is not one. */
export function pngSize(data) {
  const header = Buffer.from(data.slice(0, 48), "base64");
  if (header.length < 24 || header.readUInt32BE(0) !== 0x89504e47) return null;
  if (header.toString("ascii", 12, 16) !== "IHDR") return null;
  return { width: header.readUInt32BE(16), height: header.readUInt32BE(20) };
}

/** A failure raised while planning, carrying its MCP error code. */
export class StoryboardError extends Error {
  constructor(code, message, extra) {
    super(message);
    this.name = "StoryboardError";
    this.code = code;
    this.extra = extra;
  }
}

/**
 * Validate one `animator_storyboard` argument object.
 *
 * A handle request may carry one `detail` object, which is validated here and
 * answered from the stored capture rather than a new render.
 *
 * @param {unknown} args Tool arguments.
 * @param {{mode: "standalone"|"bridge"}} options Live owner mode.
 * @returns {{ok: true, request: object}|{ok: false, message: string}}
 */
export function parseStoryboardArgs(args, { mode = "standalone" } = {}) {
  if (!isPlainObject(args)) return { ok: false, message: "arguments must be an object" };
  const allowed = [
    "clip",
    "skin",
    "project",
    "start_s",
    "end_s",
    "sample_count",
    "mode",
    "times_s",
    "include_events",
    "layout",
    "image_budget",
    "handle",
    "detail",
  ];
  for (const key of Object.keys(args)) {
    if (!allowed.includes(key)) return { ok: false, message: `unknown field ${key}` };
  }
  if (args.handle !== undefined) {
    if (typeof args.handle !== "string" || args.handle.length < 8 || args.handle.length > 128) {
      return { ok: false, message: "handle must be a frame map handle string" };
    }
    for (const key of Object.keys(args)) {
      if (key === "handle" || key === "detail") continue;
      return { ok: false, message: `handle replay accepts only handle and detail, not ${key}` };
    }
    const detail = args.detail === undefined ? undefined : parseDetailRequest(args.detail);
    if (detail !== undefined && !detail.ok) {
      return { ok: false, message: `parse detail: ${detail.message}` };
    }
    return { ok: true, request: { handle: args.handle, ...(detail ? { detail: detail.detail } : {}) } };
  }
  if (args.detail !== undefined) {
    return { ok: false, message: "detail needs the handle of a previous storyboard" };
  }
  if (typeof args.clip !== "string" || args.clip.length === 0 || args.clip.length > 256) {
    return { ok: false, message: "clip must be a nonempty string of at most 256 characters" };
  }
  if (args.skin !== undefined && (typeof args.skin !== "string" || args.skin.length > 256)) {
    return { ok: false, message: "skin must be a string of at most 256 characters" };
  }
  const project = args.project;
  if (mode === "standalone") {
    if (typeof project !== "string" || project.length === 0 || project.length > 256) {
      return { ok: false, message: "project must be a nonempty string of at most 256 characters" };
    }
  } else if (project !== undefined) {
    return { ok: false, message: "project locates sidecar assets and is standalone-only" };
  }
  for (const key of ["start_s", "end_s"]) {
    const value = args[key];
    if (value === undefined) continue;
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
      return { ok: false, message: `${key} must be a finite nonnegative number` };
    }
  }
  if (
    args.start_s !== undefined &&
    args.end_s !== undefined &&
    args.end_s <= args.start_s
  ) {
    return { ok: false, message: "end_s must be greater than start_s" };
  }
  const sampling = args.mode ?? "times";
  if (!["times", "events", "issues", "representative"].includes(sampling)) {
    return { ok: false, message: "mode must be one of times, events, issues, representative" };
  }
  if (args.include_events !== undefined && typeof args.include_events !== "boolean") {
    return { ok: false, message: "include_events must be a boolean" };
  }
  if (args.include_events === true && sampling !== "times") {
    return { ok: false, message: "include_events only merges into the times plan" };
  }
  let sampleCount = DEFAULT_SAMPLE_COUNT;
  if (args.sample_count !== undefined) {
    if (
      typeof args.sample_count !== "number" ||
      !Number.isInteger(args.sample_count) ||
      args.sample_count < MIN_SAMPLES ||
      args.sample_count > MAX_SAMPLES
    ) {
      return { ok: false, message: `sample_count must be an integer ${MIN_SAMPLES}..${MAX_SAMPLES}` };
    }
    sampleCount = args.sample_count;
  }
  let times;
  if (args.times_s !== undefined) {
    if (sampling !== "times") {
      return { ok: false, message: "times_s requires mode times" };
    }
    if (args.sample_count !== undefined) {
      return { ok: false, message: "pass either times_s or sample_count, not both" };
    }
    if (!Array.isArray(args.times_s) || args.times_s.length < 1 || args.times_s.length > MAX_SAMPLES) {
      return { ok: false, message: `times_s must contain 1 to ${MAX_SAMPLES} times` };
    }
    for (const time of args.times_s) {
      if (typeof time !== "number" || !Number.isFinite(time) || time < 0) {
        return { ok: false, message: "times_s must contain finite nonnegative numbers" };
      }
    }
    times = [...args.times_s];
  }
  const layout = args.layout;
  if (layout !== undefined) {
    if (!isPlainObject(layout)) return { ok: false, message: "layout must be an object" };
    for (const key of Object.keys(layout)) {
      if (!["columns", "cell_width", "cell_height"].includes(key)) {
        return { ok: false, message: `unknown layout field ${key}` };
      }
    }
  }
  const readCell = (key) => {
    const value = layout?.[key];
    if (value === undefined) return undefined;
    if (
      typeof value !== "number" ||
      !Number.isInteger(value) ||
      value < MIN_CELL_PX ||
      value > MAX_CELL_PX
    ) {
      return `${key} must be an integer ${MIN_CELL_PX}..${MAX_CELL_PX}`;
    }
    return value;
  };
  const cellWidth = readCell("cell_width");
  if (typeof cellWidth === "string") return { ok: false, message: cellWidth };
  const cellHeight = readCell("cell_height");
  if (typeof cellHeight === "string") return { ok: false, message: cellHeight };
  let columns = layout?.columns;
  if (columns !== undefined) {
    if (
      typeof columns !== "number" ||
      !Number.isInteger(columns) ||
      columns < 1 ||
      columns > MAX_COLUMNS
    ) {
      return { ok: false, message: `columns must be an integer 1..${MAX_COLUMNS}` };
    }
  }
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
      const ceiling = key === "max_bytes" ? MAX_IMAGE_BYTES : MAX_SHEET_PIXELS;
      if (value > ceiling) {
        return { ok: false, message: `${key} must not exceed ${ceiling}` };
      }
    }
  }
  return {
    ok: true,
    request: {
      clip: args.clip,
      ...(args.skin !== undefined ? { skin: args.skin } : {}),
      ...(mode === "standalone" ? { project } : {}),
      ...(args.start_s !== undefined ? { start_s: args.start_s } : {}),
      ...(args.end_s !== undefined ? { end_s: args.end_s } : {}),
      mode: sampling,
      include_events: args.include_events === true,
      sample_count: sampleCount,
      ...(times ? { times_s: times } : {}),
      layout: {
        ...(columns !== undefined ? { columns } : {}),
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

/** A readable frame-and-timestamp label, bounded to a small cell width. */
export function labelOf(timeS) {
  const frame = frameOf(timeS);
  const seconds = timeS.toFixed(3);
  return `#${frame} ${seconds}s`;
}

/** Sort, drop near-duplicate times and keep the first kind that named one. */
function normalizeTimes(entries) {
  const sorted = [...entries].sort((left, right) => left.time_s - right.time_s);
  const unique = [];
  for (const entry of sorted) {
    const previous = unique[unique.length - 1];
    if (previous && Math.abs(previous.time_s - entry.time_s) <= TIME_EPSILON_S) continue;
    unique.push(entry);
  }
  return unique;
}

/**
 * Equal-interval plan over one range.
 *
 * A non-looping range keeps its end frame, so `N` samples span `start..end`
 * inclusively. A looping clip that is sampled over its whole duration instead
 * uses `duration / N`, because its last frame is its first frame; the plan
 * records that as `loop_end` rather than paying one cell for a duplicate.
 */
function intervalPlan({ start_s: start, end_s: end, sample_count: count, looping }) {
  const span = end - start;
  if (count <= 1 || span <= TIME_EPSILON_S) {
    return { times: [start], loopEnd: false };
  }
  const closed = !looping;
  const step = closed ? span / (count - 1) : span / count;
  const times = [];
  for (let index = 0; index < count; index += 1) {
    const time = start + index * step;
    if (time > end + TIME_EPSILON_S) break;
    times.push(Math.min(time, end));
  }
  return { times, loopEnd: !closed };
}

/**
 * Plan one storyboard without rendering it.
 *
 * @param {object} request Parsed request.
 * @param {object} meta Clip metadata: `duration_s`, `looping`, `events`, `issues`.
 * @returns {object} The frame map, layout and irregular-interval report.
 */
export function planStoryboard(request, meta) {
  const duration = Number.isFinite(meta.duration_s) && meta.duration_s > 0 ? meta.duration_s : 0;
  const looping = meta.looping === true;
  const start = request.start_s ?? 0;
  if (duration > 0 && start > duration) {
    throw new StoryboardError(
      "invalid_argument",
      `start_s ${start} is past the clip duration ${Number(duration.toFixed(3))}s`,
    );
  }
  const end = request.end_s ?? duration;
  if (duration > 0 && end > duration + TIME_EPSILON_S) {
    throw new StoryboardError(
      "invalid_argument",
      `end_s ${end} is past the clip duration ${Number(duration.toFixed(3))}s`,
    );
  }
  const range = { start_s: start, end_s: end > start ? end : start };
  let plan;
  let kind = "interval";
  let loopEnd = false;
  let fallback = null;
  let selectionReport = null;
  if (request.times_s) {
    kind = "explicit";
    const wrapped = request.times_s.map((requested) => {
      if (duration > 0 && looping && requested > duration + TIME_EPSILON_S) {
        const time = requested % duration;
        return { time_s: time, requested_s: requested, wrapped: true };
      }
      if (duration > 0 && requested > duration + TIME_EPSILON_S) {
        throw new StoryboardError(
          "invalid_argument",
          `time_s ${requested} is past the clip duration ${Number(duration.toFixed(3))}s`,
        );
      }
      return { time_s: requested };
    });
    plan = normalizeTimes(wrapped).slice(0, MAX_SAMPLES);
  } else if (request.mode === "events") {
    const events = (meta.events ?? [])
      .filter((time) => time >= range.start_s - TIME_EPSILON_S && time <= range.end_s + TIME_EPSILON_S)
      .map((time) => ({ time_s: time, kind: "event" }));
    if (events.length === 0) {
      throw new StoryboardError(
        "no_samples",
        "the clip has no events inside the requested range; use mode times or pass times_s",
      );
    }
    plan = normalizeTimes(events).slice(0, MAX_SAMPLES);
    kind = "event";
  } else if (request.mode === "issues") {
    const issues = (meta.issues ?? [])
      .filter((time) => time >= range.start_s - TIME_EPSILON_S && time <= range.end_s + TIME_EPSILON_S)
      .map((time) => ({ time_s: time, kind: "issue" }));
    if (issues.length === 0) {
      fallback = "interval";
    } else {
      plan = normalizeTimes(issues).slice(0, MAX_SAMPLES);
      kind = "issue";
    }
  } else if (request.mode === "representative") {
    const representative = meta.representative ?? {};
    const contextCount = representativeContextCount(request.sample_count);
    const context = intervalPlan({
      start_s: range.start_s,
      end_s: range.end_s,
      sample_count: Math.max(1, contextCount),
      looping: looping && range.end_s >= duration - TIME_EPSILON_S && range.start_s === 0,
    });
    const selection = selectRepresentativePlan({
      duration_s: duration,
      looping,
      start_s: range.start_s,
      end_s: range.end_s,
      sample_count: request.sample_count,
      context_times: context.times.slice(0, contextCount),
      peaks: representative.peaks ?? [],
      findings: representative.findings ?? [],
      contact_windows: representative.contact_windows ?? [],
    });
    if (selection.entries.length === 0) {
      fallback = "interval";
    } else {
      plan = selection.entries.map((entry) => ({ ...entry }));
      kind = "representative";
      loopEnd = context.loopEnd;
      selectionReport = {
      requested_sample_count: selection.requested_sample_count,
      selected: selection.selected_count,
      context: selection.context_count,
      candidates: selection.candidate_count,
      dropped: selection.dropped_count,
      categories: selection.counts,
      sources: ["motion_summary", "motion_report", "contact_windows", "clip_timeline"],
      flagged_intervals: selection.intervals,
      dropped_candidates: selection.dropped.slice(0, MAX_SAMPLES).map((entry) => ({
        time_s: Number(entry.time_s.toFixed(3)),
        kind: entry.kind,
        reason: entry.reason,
      })),
      };
    }
  }
  if (!plan) {
    const interval = intervalPlan({
      start_s: range.start_s,
      end_s: range.end_s,
      sample_count: request.sample_count,
      looping: looping && range.end_s >= duration - TIME_EPSILON_S && range.start_s === 0,
    });
    loopEnd = interval.loopEnd;
    const times = interval.times.map((time) => ({ time_s: time }));
    if (request.include_events && (meta.events ?? []).length > 0) {
      for (const time of meta.events) {
        if (time < range.start_s - TIME_EPSILON_S || time > range.end_s + TIME_EPSILON_S) continue;
        if (times.length >= MAX_SAMPLES) break;
        times.push({ time_s: time, kind: "event" });
      }
    }
    plan = normalizeTimes(times).slice(0, MAX_SAMPLES);
  }
  const times = plan.map((entry) => entry.time_s);
  const nominal =
    times.length > 1 ? (times[times.length - 1] - times[0]) / (times.length - 1) : 0;
  const tolerance = Math.max(TIME_EPSILON_S, nominal * 0.01);
  const irregularIntervals = [];
  for (let index = 1; index < times.length; index += 1) {
    const gap = times[index] - times[index - 1];
    if (Math.abs(gap - nominal) <= tolerance) continue;
    irregularIntervals.push({
      from_s: Number(times[index - 1].toFixed(3)),
      to_s: Number(times[index].toFixed(3)),
      gap_s: Number(gap.toFixed(3)),
    });
    plan[index] = { ...plan[index], irregular: true };
  }
  return {
    kind,
    clip_looping: looping,
    loop_end: loopEnd,
    duration_s: duration > 0 ? Number(duration.toFixed(3)) : null,
    range: { start_s: Number(range.start_s.toFixed(3)), end_s: Number(range.end_s.toFixed(3)) },
    ...(fallback ? { fallback } : {}),
    ...(selectionReport ? { representative: selectionReport } : {}),
    ...(Number.isSafeInteger(meta.issue_count) ? { issue_count: meta.issue_count } : {}),
    times,
    plan,
    nominal_s: Number(nominal.toFixed(3)),
    irregular: irregularIntervals,
  };
}

/** Column count and row count for one sample count and layout. */
export function gridOf(count, columns) {
  const width = Math.max(1, Math.min(columns ?? Math.min(4, count), count, MAX_COLUMNS));
  return { columns: width, rows: Math.ceil(count / width) };
}

/**
 * Fit the sheet inside one image budget by shrinking cells, then columns.
 *
 * The cell side stays at least `MIN_CELL_PX`, so an image the budget cannot hold
 * is refused instead of silently rendered smaller than the preview tools accept.
 */
export function fitLayout({ count, layout, budget, max_chars: maxChars = 0 }) {
  const grid = gridOf(count, layout.columns);
  const requestedWidth = layout.cell_width ?? DEFAULT_CELL_PX;
  const requestedHeight = layout.cell_height ?? DEFAULT_CELL_PX;
  const bandFor = (width, height) =>
    maxChars > 0
      ? labelGeometry({ cell_width: width, cell_height: height, max_chars: maxChars }).band_height
      : 0;
  const pixels = (width, height, columns) =>
    columns * width * Math.ceil(count / columns) * (height + bandFor(width, height));
  let width = requestedWidth;
  let height = requestedHeight;
  let columns = grid.columns;
  const shrink = () => {
    const scale = Math.sqrt(budget.max_pixels / pixels(width, height, columns));
    const nextWidth = Math.max(MIN_CELL_PX, Math.floor((width * scale) / 8) * 8);
    const nextHeight = Math.max(MIN_CELL_PX, Math.floor((height * scale) / 8) * 8);
    if (nextWidth === width && nextHeight === height) return false;
    width = nextWidth;
    height = nextHeight;
    return true;
  };
  while (pixels(width, height, columns) > budget.max_pixels) {
    if (width === MIN_CELL_PX && height === MIN_CELL_PX) {
      if (columns === 1) {
        throw new StoryboardError(
          "image_budget_exceeded",
          `a ${count}-cell sheet at ${MIN_CELL_PX}px cells with captions needs ${pixels(width, height, columns)} pixels, over the ${budget.max_pixels} budget`,
        );
      }
      columns = 1;
      continue;
    }
    if (!shrink()) {
      if (columns === 1) {
        throw new StoryboardError(
          "image_budget_exceeded",
          `a ${count}-cell sheet with captions needs more than the ${budget.max_pixels} pixel budget`,
        );
      }
      columns = 1;
    }
  }
  const rows = Math.ceil(count / columns);
  const captionHeight = bandFor(width, height);
  return {
    columns,
    rows,
    cell_width: width,
    cell_height: height,
    caption_height: captionHeight,
    artwork_width: columns * width,
    artwork_height: rows * height,
    width: columns * width,
    height: rows * (height + captionHeight),
    pixels: columns * width * rows * (height + captionHeight),
    clamped: width !== requestedWidth || height !== requestedHeight || columns !== grid.columns,
  };
}

/**
 * Revision-bound frame map handles.
 *
 * One process keeps at most `limit` plans for `ttlMs` each. A handle names the
 * revision it was built from, so reading one under another revision is a miss
 * rather than a plan for a document it never measured.
 */
export class StoryboardHandles {
  constructor({
    ttlMs = DEFAULT_HANDLE_TTL_MS,
    limit = DEFAULT_HANDLE_LIMIT,
    now = () => Date.now(),
  } = {}) {
    this.ttlMs = ttlMs;
    this.limit = limit;
    this.now = now;
    this.entries = new Map();
  }

  put(revision, record, capture = null) {
    this.sweep();
    const token = randomBytes(4).toString("hex");
    const handle = `sb-${revision}-${token}`;
    const expires = this.now() + this.ttlMs;
    this.entries.set(handle, {
      revision,
      record,
      capture,
      expires_at_ms: expires,
      created_ms: this.now(),
    });
    while (this.entries.size > this.limit) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      this.entries.delete(oldest.value);
    }
    return { handle, expires_at_ms: expires };
  }

  /** Read one plan, or `null` when it expired, was evicted or is unknown. */
  get(handle) {
    const entry = this.entries.get(handle);
    if (!entry) return null;
    if (entry.expires_at_ms <= this.now()) {
      this.entries.delete(handle);
      return null;
    }
    return entry;
  }

  /** Drop every expired entry. */
  sweep() {
    const now = this.now();
    for (const [handle, entry] of this.entries) {
      if (entry.expires_at_ms <= now) this.entries.delete(handle);
    }
  }
}

/** Sample the motion summary for duration, looping and issue times. */
async function motionMeta(owner, { clip, skin, sample_count }) {
  const envelope = envelopeOf(
    await owner.call("animator_analyze", { clip, skin, sample_count, mode: "summary" }),
  );
  if (!envelope || envelope.ok !== true) {
    const error = isPlainObject(envelope?.error) ? envelope.error : {};
    throw new StoryboardError(
      typeof error.code === "string" ? error.code : "invalid_argument",
      typeof error.message === "string" ? error.message : "cannot analyze the clip",
    );
  }
  const summary = isPlainObject(envelope.summary) ? envelope.summary : {};
  const issues = [];
  const peaks = [];
  for (const key of ["velocity_peak", "acceleration_peak", "jerk_peak", "path_turn_peak"]) {
    const peak = summary[key];
    if (!isPlainObject(peak) || typeof peak.time_s !== "number") continue;
    const magnitude = Object.entries(peak).find(
      ([name, value]) => name !== "time_s" && name !== "node" && typeof value === "number" && value > 0,
    );
    if (!magnitude) continue;
    issues.push(peak.time_s);
    peaks.push({
      reason: key,
      time_s: peak.time_s,
      ...(typeof peak.node === "string" ? { node: peak.node } : {}),
      value: magnitude[1],
    });
  }
  return { summary, issues, peaks, revision: envelope.revision };
}

/** The default skin of a document, read only when a call needs one. */
async function defaultSkin(owner) {
  const envelope = envelopeOf(await owner.call("animator_inspect", { mode: "summary" }));
  const summary = isPlainObject(envelope?.summary) ? envelope.summary : null;
  const skin = summary?.default_skin;
  if (typeof skin === "string" && skin.length > 0) return skin;
  throw new StoryboardError("invalid_argument", "skin was omitted and the document has no default_skin");
}

/** Every event time of one clip, bounded by the sampled-cell ceiling. */
async function eventTimes(owner, clip) {
  const envelope = envelopeOf(
    await owner.call("animator_select", {
      kinds: ["event"],
      clip,
      limit: MAX_SAMPLES,
    }),
  );
  if (!envelope || envelope.ok !== true) {
    const error = isPlainObject(envelope?.error) ? envelope.error : {};
    throw new StoryboardError(
      typeof error.code === "string" ? error.code : "invalid_argument",
      typeof error.message === "string" ? error.message : `cannot read events of clip ${clip}`,
    );
  }
  const targets = Array.isArray(envelope.targets) ? envelope.targets : [];
  return targets
    .map((target) => (isPlainObject(target) ? target.time_s : null))
    .filter((time) => typeof time === "number" && Number.isFinite(time) && time >= 0);
}
/** Contact windows of one clip, read from the document rather than guessed. */
async function contactWindows(owner, clip) {
  const envelope = envelopeOf(
    await owner.call("animator_inspect", { mode: "contact_windows", clip }),
  );
  if (!envelope || envelope.ok !== true) {
    const error = isPlainObject(envelope?.error) ? envelope.error : {};
    throw new StoryboardError(
      typeof error.code === "string" ? error.code : "invalid_argument",
      typeof error.message === "string"
        ? error.message
        : `cannot read contact windows of clip ${clip}`,
    );
  }
  const tolerance = typeof envelope.max_slide_units === "number" ? envelope.max_slide_units : null;
  const windows = (Array.isArray(envelope.windows) ? envelope.windows : [])
    .filter(
      (window) =>
        isPlainObject(window) &&
        typeof window.node === "string" &&
        typeof window.start_s === "number" &&
        typeof window.end_s === "number" &&
        window.end_s > window.start_s,
    )
    .map((window) => ({
      node: window.node,
      start_s: window.start_s,
      end_s: window.end_s,
      ...(tolerance !== null ? { max_slide_units: tolerance } : {}),
    }));
  return { windows, max_slide_units: tolerance };
}

/** The aggregated motion report's findings, read with the same contact windows. */
async function motionReportFindings(owner, { clip, skin, contact_windows: windows }) {
  const request = {
    clip,
    skin,
    sample_count: ANALYSIS_SAMPLES,
    mode: "report",
    report: { frame_rate: TIMELINE_FPS },
  };
  if (windows.length > 0) request.contact_windows = windows;
  const envelope = envelopeOf(await owner.call("animator_analyze", request));
  if (!envelope || envelope.ok !== true) {
    const error = isPlainObject(envelope?.error) ? envelope.error : {};
    throw new StoryboardError(
      typeof error.code === "string" ? error.code : "invalid_argument",
      typeof error.message === "string"
        ? error.message
        : `cannot read the motion report of clip ${clip}`
    );
  }
  const report = isPlainObject(envelope.report) ? envelope.report : {};
  return Array.isArray(report.findings) ? report.findings : [];
}

/**
 * Paint the frame labels into one returned sheet.
 *
 * The preview tools keep returning the artwork they always did; this is the one
 * place a storyboard adds pixels. A sheet whose PNG shape the reader does not
 * accept is refused rather than returned unlabelled, because a frame map beside
 * an unlabelled image is exactly what this step exists to prevent.
 */
function decoratedSheet(image, { layout, frames }) {
  let decoded;
  try {
    decoded = decodePng(Buffer.from(image.data, "base64"));
  } catch (error) {
    return {
      ok: false,
      code: "preview_unsupported",
      message: `cannot label the returned sheet: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const painted = paintLabels(decoded, { layout, frames });
  return {
    ok: true,
    data: encodePng(painted.image).toString("base64"),
    geometry: painted.geometry,
    chips: painted.chips,
    texts: painted.texts,
    contrast: contrastRatio(painted.geometry.ink, painted.geometry.chip),
  };
}

/**
 * Compose the storyboard tool over one document owner.
 *
 * Bridge mode leaves `animator_preview` untouched and only adds one name;
 * standalone mode forwards to `animator_native_preview`, which already owns the
 * local sidecar and asset root. Every forwarded argument is one the target
 * preview tool already advertises.
 *
 * @param {{call: Function, close?: Function}} owner Document owner.
 * @param {{mode?: "standalone"|"bridge", ttlMs?: number, limit?: number, now?: Function}} [options]
 * @returns {{call: Function, close?: Function}}
 */
export function composeStoryboard(
  owner,
  { mode = "standalone", ttlMs = DEFAULT_HANDLE_TTL_MS, limit = DEFAULT_HANDLE_LIMIT, now } = {},
) {
  if (owner === null || typeof owner !== "object" || typeof owner.call !== "function") {
    throw new TypeError("composeStoryboard(owner) requires an owner with { call }");
  }
  const handles = new StoryboardHandles({
    ttlMs,
    limit,
    ...(typeof now === "function" ? { now } : {}),
  });
  let queue = Promise.resolve();

  function serialize(task) {
    const run = queue.then(task, task);
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** One bounded revision read, used to prove a replay still matches the document. */
  async function currentRevision() {
    const envelope = envelopeOf(await owner.call("animator_inspect", { mode: "summary" }));
    return Number.isSafeInteger(envelope?.revision) ? envelope.revision : null;
  }

  /** Re-emit a stored frame map, or one detail of it, without rendering again. */
  async function replay(handle, detail) {
    const entry = handles.get(handle);
    if (!entry) {
      return fail(
        undefined,
        "handle_expired",
        "the frame map handle expired, was evicted or belongs to another process",
      );
    }
    const revision = await currentRevision();
    if (revision !== null && revision !== entry.revision) {
      return fail(
        revision,
        "handle_stale",
        `the frame map belongs to revision ${entry.revision}; the document is at ${revision}`,
      );
    }
    if (detail !== undefined) {
      try {
        const built = buildDetail({ capture: entry.capture, record: entry.record, detail });
        return succeed(
          {
            ...built.body,
            clip: entry.record.clip,
            revision: entry.revision,
            handle,
            expires_at_ms: entry.expires_at_ms,
            // A detail request copies the stored capture and reads one revision
            // summary; it never renders, analyzes or lists the document again.
            discovery: ["animator_inspect"],
            cached: true,
            reused_capture: true,
          },
          built.image,
        );
      } catch (error) {
        if (error instanceof DetailError) {
          return fail(entry.revision, error.code, error.message, error.extra);
        }
        return fail(
          entry.revision,
          "storyboard_failed",
          error instanceof Error ? error.message : String(error),
        );
      }
    }
    return succeed({
      ...entry.record,
      revision: entry.revision,
      handle,
      expires_at_ms: entry.expires_at_ms,
      // A replay reads one revision summary and nothing else, so it reports
      // that cost rather than the plan's original discovery list.
      discovery: ["animator_inspect"],
      cached: true,
    });
  }

  async function planCall(request) {
    const discovery = [];
    let skin = request.skin;
    const meta = { duration_s: 0, looping: false, events: [], issues: [] };
    const needsTimeline = request.times_s === undefined;
    if (needsTimeline) {
      if (skin === undefined) {
        skin = await defaultSkin(owner);
        discovery.push("animator_inspect");
      }
      const analyzed = await motionMeta(owner, {
        clip: request.clip,
        skin,
        sample_count: ANALYSIS_SAMPLES,
      });
      discovery.push("animator_analyze");
      meta.duration_s = analyzed.summary.duration_s;
      meta.looping = analyzed.summary.looping;
      meta.issues = analyzed.issues;
      meta.issue_count = analyzed.summary.issue_count;
      if (request.mode === "events" || request.include_events) {
        meta.events = await eventTimes(owner, request.clip);
        discovery.push("animator_select");
      }
      if (request.mode === "representative") {
        const windows = await contactWindows(owner, request.clip);
        discovery.push("animator_inspect");
        meta.representative = {
          peaks: analyzed.peaks,
          contact_windows: windows.windows,
        };
        meta.representative.findings = await motionReportFindings(owner, {
          clip: request.clip,
          skin,
          contact_windows: windows.windows,
        });
        discovery.push("animator_analyze");
      }
    }
    const plan = planStoryboard(request, meta);
    const labelMaxChars = plan.plan.reduce((longest, entry) => {
      const lines = labelLines(frameOf(entry.time_s), entry.time_s, entry.irregular === true, 3);
      return Math.max(longest, ...lines.map((line) => line.length));
    }, 1);
    const layout = fitLayout({
      count: plan.times.length,
      layout: request.layout,
      budget: request.image_budget,
      max_chars: labelMaxChars,
    });
    const forwarded = {
      ...(mode === "standalone" ? { project: request.project } : {}),
      clip: request.clip,
      ...(skin !== undefined ? { skin } : {}),
      times_s: plan.times,
      cell_width: layout.cell_width,
      cell_height: layout.cell_height,
      columns: layout.columns,
    };
    const previewName = mode === "standalone" ? "animator_native_preview" : "animator_preview";
    const rendered = await owner.call(previewName, forwarded);
    if (rendered?.isError === true) {
      const envelope = envelopeOf(rendered);
      const error = isPlainObject(envelope?.error) ? envelope.error : {};
      return fail(
        Number.isSafeInteger(envelope?.revision) ? envelope.revision : undefined,
        typeof error.code === "string" ? error.code : "preview_failed",
        typeof error.message === "string" ? error.message : "the preview renderer refused the sheet",
      );
    }
    const image = imageOf(rendered);
    if (!image) return fail(undefined, "preview_failed", "the preview renderer returned no image");
    const renderedEnvelope = envelopeOf(rendered);
    const revision = Number.isSafeInteger(renderedEnvelope?.revision)
      ? renderedEnvelope.revision
      : undefined;
    const renderedTimes = Array.isArray(renderedEnvelope?.times_s)
      ? renderedEnvelope.times_s
      : null;
    if (
      renderedTimes !== null &&
      (renderedTimes.length !== plan.times.length ||
        renderedTimes.some(
          (time, index) =>
            typeof time !== "number" ||
            Math.abs(time - plan.times[index]) > TIME_EPSILON_S,
        ))
    ) {
      return fail(
        revision,
        "preview_mismatch",
        `the preview sampled ${renderedTimes.length} times that do not match the frame map` +
          ` [${plan.times.join(", ")}]; it reported [${renderedTimes.join(", ")}]`,
      );
    }
    const sheet = pngSize(image.data);
    if (sheet === null) {
      return fail(revision, "preview_mismatch", "the preview returned bytes without a PNG header");
    }
    if (sheet.width !== layout.artwork_width || sheet.height !== layout.artwork_height) {
      return fail(
        revision,
        "preview_mismatch",
        `the preview returned ${sheet.width}x${sheet.height}, but the ${layout.columns}x${layout.rows}` +
          ` artwork grid of ${layout.cell_width}x${layout.cell_height} cells is` +
          ` ${layout.artwork_width}x${layout.artwork_height}`,
      );
    }
    const frames = plan.plan.map((entry, index) => {
      const column = index % layout.columns;
      const row = Math.floor(index / layout.columns);
      const irregular = entry.irregular === true;
      return {
        index,
        cell: { column, row },
        frame: frameOf(entry.time_s),
        time_s: Number(entry.time_s.toFixed(3)),
        label: labelOf(entry.time_s),
        ...(entry.kind ? { kind: entry.kind } : {}),
        ...(entry.reason ? { reason: entry.reason } : {}),
        ...(entry.node ? { node: entry.node } : {}),
        ...(entry.check ? { check: entry.check } : {}),
        ...(entry.severity ? { severity: entry.severity } : {}),
        ...(entry.intentional === true ? { intentional: true } : {}),
        ...(typeof entry.uncertainty_s === "number"
          ? { uncertainty_s: entry.uncertainty_s }
          : {}),
        ...(entry.requested_s !== undefined
          ? { requested_s: Number(entry.requested_s.toFixed(3)), wrapped: true }
          : {}),
        ...(irregular ? { irregular: true } : {}),
      };
    });
    const labelled = decoratedSheet(image, { layout, frames });
    if (!labelled.ok) return fail(revision, labelled.code, labelled.message);
    const bytes = imageBytes(labelled.data);
    if (bytes > request.image_budget.max_bytes) {
      return fail(
        revision,
        "image_budget_exceeded",
        `the labelled sheet encoded to ${bytes} bytes, over the ${request.image_budget.max_bytes} byte budget; lower cell_width, cell_height or sample_count`,
        { bytes, max_bytes: request.image_budget.max_bytes },
      );
    }
    labelled.texts.forEach((lines, index) => {
      frames[index].label_lines = lines;
      frames[index].label_chip = labelled.chips[index];
    });
    const body = {
      ...(revision !== undefined ? { revision } : {}),
      clip: request.clip,
      ...(skin !== undefined ? { skin } : {}),
      sampling: plan.kind,
      ...(plan.fallback ? { fallback: plan.fallback } : {}),
      duration_s: plan.duration_s,
      looping: plan.clip_looping,
      loop_end: plan.loop_end,
      range: plan.range,
      sample_count: plan.times.length,
      nominal_s: plan.nominal_s,
      regular: plan.irregular.length === 0,
      irregular: plan.irregular,
      layout,
      labels: {
        painted: true,
        font: "5x7",
        scale: labelled.geometry.scale,
        geometry: labelled.geometry,
        chip: { width: layout.cell_width, height: layout.caption_height },
        caption_height: layout.caption_height,
        placement: "below_artwork",
        chip_color: labelled.geometry.chip,
        ink: labelled.geometry.ink,
        irregular_ink: labelled.geometry.ink_irregular,
        contrast: labelled.contrast,
        irregular_marked: plan.irregular.length > 0,
      },
      image: {
        mime: image.mimeType,
        bytes,
        max_bytes: request.image_budget.max_bytes,
        local_only: true,
        labels_painted: true,
      },
      ...(plan.issue_count !== undefined ? { issue_count: plan.issue_count } : {}),
      ...(plan.representative ? { representative: plan.representative } : {}),
      discovery,
      frames,
    };
    const capture = {
      data: labelled.data,
      mime: image.mimeType,
      width: layout.width,
      height: layout.height,
    };
    const stored = handles.put(revision ?? 0, body, capture);
    return succeed({ ...body, ...stored }, { data: labelled.data, mimeType: image.mimeType });
  }

  return {
    async call(name, args) {
      if (name !== STORYBOARD_TOOL) return owner.call(name, args);
      return serialize(async () => {
        try {
          const parsed = parseStoryboardArgs(args ?? {}, { mode });
          if (!parsed.ok) {
            return fail(undefined, "invalid_argument", `parse arguments: ${parsed.message}`);
          }
          if (parsed.request.handle !== undefined) {
            return replay(parsed.request.handle, parsed.request.detail);
          }
          return await planCall(parsed.request);
        } catch (error) {
          if (error instanceof StoryboardError) {
            const revision = isPlainObject(error.extra) ? error.extra.revision : undefined;
            return fail(revision, error.code, error.message, error.extra);
          }
          return fail(
            undefined,
            "storyboard_failed",
            error instanceof Error ? error.message : String(error),
          );
        }
      });
    },
    ...(typeof owner.close === "function"
      ? { close: (...closeArgs) => owner.close(...closeArgs) }
      : {}),
  };
}
