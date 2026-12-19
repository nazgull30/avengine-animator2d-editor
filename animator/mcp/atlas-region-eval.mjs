// Evaluation of blind atlas alpha suggestions against authored rectangles.
//
// The segmentation module proposes regions from pixels alone and knows nothing
// about how a project already describes its parts. This module is the other
// side of that: it reads an authored rectangle list, compares it with one
// segmentation result and reports where the blind suggestion agrees, where it
// splits one authored part, where it merges several, and which ink no kept
// proposal holds.
//
// It is evaluation-only. Nothing here runs in the editor, the standalone server
// or a build: a caller imports it from a check or a receipt script, feeds it the
// same decoded pixels `segmentAlpha` saw, and reads numbers. Nothing is inferred
// about a pose, an attachment or a project, and no project is written.
//
// Three facts make the comparison fair rather than flattering:
//
// * Authored rectangles are not tight. A packed sheet often carries a 1 px
//   transparent border inside the declared box, so a flawless proposal has a
//   smaller rectangle than the author's. Every authored rectangle therefore
//   reports its ink bounding box and the padding on each side, and the shape
//   comparison is scored against the tighter box while the authored box stays
//   in the report.
// * A packed sheet can hold a quarter-turned sprite while the authored box
//   describes the upright shape, so the same ink fit is scored again against a
//   transposed candidate box. `orientation` says which candidate won, and no
//   correction is implied.
// * Ink ownership is measured per pixel, not per rectangle: every foreground
//   pixel is attributed to the first kept proposal whose rectangle holds it and
//   to the first authored rectangle that declares it. Shares are therefore exact
//   counts, and a rectangle that overlaps another cannot inflate them.
//
// Classification is deliberately conservative and generic, with no fixture
// constants:
//
// * `matched` — one proposal holds at least `matchShare` of an authored part's
//   ink.
// * `split` — two or more proposals each hold at least `splitShare` and none
//   reaches `matchShare`.
// * `missed` — no kept proposal holds any of its ink. When at least
//   `missShare` of that ink belongs to components the result dropped below
//   `minArea`, the authored part is reported as a missed small part.
// * `partial` — everything else.
// * `owned` proposals hold ink of at most one authored part; `merge` proposals
//   hold at least `mergeShare` of the ink of two or more authored parts;
//   `incidental` proposals hold no authored ink and no more pixels than
//   `minArea`; `undeclared` proposals hold no authored ink and are larger, so
//   they are real content the authored list does not describe.
//
// Recovery stays adjustable rather than tuned. `recoverBelowMinArea` reports
// every component the baseline `minArea` dropped, including the ones the result
// list truncates, and evaluates a halving ladder down to one pixel so a caller
// can choose a lower minimum area on evidence. It changes no default.
//
// Pages. An authored list can repeat coordinates on more than one page, and a
// content hash repeats whenever two pages hold the same sprite at the same
// place, so every identity is page-qualified: a proposal is `${pageId}:${rgId}`,
// an authored rectangle is `${pageId}:a1`, `a2`, … in reading order, and a
// component id inside `parts` carries the same prefix. `evaluateAtlasPages`
// compares a page list as one report and repeats the coordinate of any authored
// rectangle that occurs on more than one page, with each page's classification,
// so repeated coordinates are visible rather than collapsed.
//
// Manual corrections. `corrections` replaces declared bounds on evidence: a
// `rect` correction tightens or widens one authored box (a clipped page edge, a
// padded export), an `add` correction declares a part the authored list omitted,
// and a `replace` correction collapses several declared boxes into one whose
// bounds the author re-measured. A correction is never inferred: it is echoed
// with its note, the declared bounds stay in the report beside the corrected
// ones, and an unmatched target raises `unknown_authored` instead of silently
// doing nothing. `replaced` keeps each collapsed box beside the id it held when
// the correction was applied, because the surviving part is renumbered into
// reading order afterwards. Thresholds are untouched by corrections.
//
// Rotation conventions. The sheet's coordinate space is source pixels with a
// top-left origin and y growing down. A transposed candidate is the authored box
// turned by a quarter, and two anchorings are reported because neither is
// implied by the data: `top-left` keeps the authored corner and swaps the
// extents, `centered` keeps the authored centre and swaps the extents, rounded to
// whole pixels. Alpha cannot say which way a sprite was turned, so a winning
// transposed candidate carries a `rotation_not_inferable` ambiguity; when both
// fits are within `rotationMargin` the entry also carries `rotation_ambiguous`.
//
// Pixel coverage is not a rectangle match. `coverage` counts ink pixels a kept
// proposal holds; `rectangleMatches` counts authored rectangles whose best
// proposal is the authored box exactly; `inkBoxMatches` counts those whose best
// proposal is the tight ink box. A sheet can reach full coverage with no
// rectangle match at all, which is why both numbers are reported and why a
// matched part whose proposal has other bounds carries `pixel_coverage_only`.

// Each proposal keeps the confidence the segmentation gave it, and the summary
// aggregates that same number as `confidenceMin`, `confidenceMean`,
// `confidenceMax` and `confidenceBelowHalf`, so a reader can tell a split made
// of confident parts from one made of faint fragments.

import { readAlphaPlane, segmentAlpha } from "./atlas-segmentation.mjs";

/** Stable format tag of one evaluation. */
export const ATLAS_REGION_EVAL_FORMAT = "avengine.atlas-region-eval";
/** Schema version of {@link ATLAS_REGION_EVAL_FORMAT}. */
export const ATLAS_REGION_EVAL_VERSION = 1;
/** Page id used when a single page is evaluated without one. */
export const ATLAS_REGION_EVAL_DEFAULT_PAGE = "p1";

/** Comparison defaults; every report echoes the resolved values. */
export const ATLAS_REGION_EVAL_DEFAULTS = Object.freeze({
  /** One proposal this share of an authored part's ink is a match. */
  matchShare: 0.9,
  /** Smallest share a proposal must hold to count as a side of a split. */
  splitShare: 0.1,
  /** Smallest share an authored part must hold to count as a merge side. */
  mergeShare: 0.1,
  /** Share of uncovered ink that makes a missed part a missed small part. */
  missShare: 0.5,
  /** How far a transposed candidate must win before it is called rotated. */
  rotationMargin: 0.1,
});

/** One stable evaluation failure. */
export class AtlasRegionEvalError extends Error {
  /**
   * @param {string} code Stable error code.
   * @param {string} message Human-readable explanation.
   */
  constructor(code, message) {
    super(message);
    this.name = "AtlasRegionEvalError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new AtlasRegionEvalError(code, message);
}

function isRatio(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

function resolveSettings(options) {
  if (options === null || typeof options !== "object" || Array.isArray(options))
    fail("invalid_options", "options must be an object");
  const settings = { ...ATLAS_REGION_EVAL_DEFAULTS };
  for (const key of Object.keys(ATLAS_REGION_EVAL_DEFAULTS)) {
    const value = options[key];
    if (value === undefined) continue;
    if (!isRatio(value)) fail("invalid_options", `${key} must be a ratio from 0 to 1`);
    settings[key] = value;
  }
  return settings;
}

function round(value, digits) {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
}

/** Normalise one author-supplied rectangle. */
function authoredRect(entry) {
  const source = Array.isArray(entry)
    ? { x: entry[0], y: entry[1], width: entry[2], height: entry[3] }
    : entry;
  if (source === null || typeof source !== "object")
    fail("invalid_rectangles", "an authored rectangle must be an object or a four-number array");
  const { x, y, width, height } = source;
  if (![x, y, width, height].every((value) => Number.isInteger(value)))
    fail("invalid_rectangles", "an authored rectangle needs integer x, y, width and height");
  if (x < 0 || y < 0) fail("invalid_rectangles", "an authored rectangle must not start before 0,0");
  if (width < 1 || height < 1)
    fail("invalid_rectangles", "an authored rectangle needs a positive width and height");
  return { x, y, width, height };
}

/**
 * Normalise, de-duplicate and order the authored rectangle list.
 *
 * Duplicate rectangles collapse, because an authored list is usually read from
 * attachments that share coordinates: 78 spineboy attachments carry 40 distinct
 * rectangles. Reading order is the output order, so two runs compare directly.
 *
 * @param {Array<object|[number, number, number, number]>} entries Rectangles.
 * @returns {Array<{x: number, y: number, width: number, height: number}>} Rectangles.
 */
export function normalizeRectangles(entries) {
  if (!Array.isArray(entries)) fail("invalid_rectangles", "the authored list must be an array");
  const seen = new Set();
  const rects = [];
  for (const entry of entries) {
    const rect = authoredRect(entry);
    const key = `${rect.x},${rect.y},${rect.width},${rect.height}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rects.push(rect);
  }
  rects.sort(
    (left, right) =>
      left.y - right.y || left.x - right.x || left.height - right.height || left.width - right.width,
  );
  return rects;
}

const AUTHORED_PATTERN = /region:\s*Some\(\s*\(\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*\)\s*\)/g;

/**
 * Read the authored region rectangles out of one document's text.
 *
 * Every `region: Some((x, y, width, height))` becomes a rectangle, which is the
 * shape the document stores for an image attachment. The caller supplies the
 * text, so this stays independent of a document parser and is only ever used to
 * evaluate a sheet whose parts are already authored.
 *
 * @param {string} text Document text, such as `animator.ron`.
 * @returns {Array<{x: number, y: number, width: number, height: number}>} Rectangles.
 */
export function authoredRectanglesFromText(text) {
  if (typeof text !== "string") fail("invalid_rectangles", "the document text must be a string");
  const entries = [];
  for (const match of text.matchAll(AUTHORED_PATTERN))
    entries.push([Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4])]);
  return normalizeRectangles(entries);
}

function intersects(left, right) {
  return (
    left.x < right.x + right.width &&
    right.x < left.x + left.width &&
    left.y < right.y + right.height &&
    right.y < left.y + left.height
  );
}

function holds(rect, x, y) {
  return x >= rect.x && y >= rect.y && x < rect.x + rect.width && y < rect.y + rect.height;
}

function sameRect(left, right) {
  return (
    left.x === right.x &&
    left.y === right.y &&
    left.width === right.width &&
    left.height === right.height
  );
}

function intersectionOverUnion(left, right) {
  if (!intersects(left, right)) return 0;
  const x0 = Math.max(left.x, right.x);
  const y0 = Math.max(left.y, right.y);
  const x1 = Math.min(left.x + left.width, right.x + right.width);
  const y1 = Math.min(left.y + left.height, right.y + right.height);
  const intersection = (x1 - x0) * (y1 - y0);
  const union = left.width * left.height + right.width * right.height - intersection;
  return union === 0 ? 0 : intersection / union;
}

/** The best proposal for one candidate box, with its exact intersection. */
function bestFit(candidate, regions) {
  let best = null;
  for (const region of regions) {
    const iou = intersectionOverUnion(candidate, region.rect);
    if (best === null || iou > best.iou) best = { id: region.id, rect: { ...region.rect }, iou };
  }
  return best;
}

/** The page id a single-page call reports under. */
function pageName(options) {
  const page = options.pageId ?? ATLAS_REGION_EVAL_DEFAULT_PAGE;
  if (typeof page !== "string" || page.length === 0)
    fail("invalid_options", "pageId must be a non-empty string");
  return page;
}

/** One page-qualified, stable identity. */
function qualified(page, prefix, index) {
  return `${page}:${prefix}${index + 1}`;
}

/**
 * The two quarter-turn anchorings of one authored box.
 *
 * `top-left` keeps the authored corner and swaps the extents; `centered` keeps
 * the authored centre and swaps the extents, rounded to whole pixels. Both are
 * reported because the sheet alone does not say which packing was used, and a
 * square box has no distinct transpose.
 */
function transposeRect(rect, convention) {
  if (convention === "centered")
    return {
      x: Math.round(rect.x + (rect.width - rect.height) / 2),
      y: Math.round(rect.y + (rect.height - rect.width) / 2),
      width: rect.height,
      height: rect.width,
    };
  return { x: rect.x, y: rect.y, width: rect.height, height: rect.width };
}

/** Score both transposed anchorings against the proposals. */
function rotationCandidates(rect, regions) {
  if (rect.width === rect.height) return { candidates: [], best: null };
  const candidates = ["top-left", "centered"].map((convention) => {
    const candidate = transposeRect(rect, convention);
    const fit = bestFit(candidate, regions);
    return {
      convention,
      rect: candidate,
      iou: fit === null ? 0 : round(fit.iou, 4),
      id: fit === null ? null : fit.id,
    };
  });
  let best = null;
  for (const candidate of candidates)
    if (best === null || candidate.iou > best.iou) best = candidate;
  return { candidates, best };
}

/** Validate the corrections a caller passes, keeping only this page's. */
function normalizeCorrections(list, page) {
  if (list === undefined) return [];
  if (!Array.isArray(list)) fail("invalid_corrections", "corrections must be an array");
  const resolved = [];
  for (const entry of list) {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry))
      fail("invalid_corrections", "a correction must be an object");
    const kind = entry.kind;
    if (kind !== "rect" && kind !== "add" && kind !== "replace")
      fail("invalid_corrections", `unknown correction kind ${JSON.stringify(kind)}`);
    if (entry.page !== undefined && entry.page !== null && entry.page !== page) continue;
    const note = entry.note === undefined ? null : entry.note;
    if (note !== null && typeof note !== "string")
      fail("invalid_corrections", "a correction note must be a string");
    const target = (value) => {
      if (typeof value === "number" && Number.isInteger(value) && value >= 1)
        return { index: value };
      if (typeof value === "string" && value.length > 0) return { id: value };
      if (value !== null && typeof value === "object" && !Array.isArray(value))
        return { rect: authoredRect(value) };
      return fail("invalid_corrections", "a correction target is a 1-based index, an id or a rectangle");
    };
    let targets = [];
    if (kind === "replace") {
      if (!Array.isArray(entry.targets) || entry.targets.length === 0)
        fail("invalid_corrections", "a replace correction needs a non-empty targets list");
      targets = entry.targets.map(target);
    } else if (kind === "rect") {
      targets = [target(entry.target)];
    }
    resolved.push({ kind, bounds: authoredRect(entry.bounds), note, targets });
  }
  return resolved;
}

/** Apply validated corrections to one normalised authored list. */
function applyCorrections(page, rects, corrections) {
  const parts = rects.map((rect, index) => ({
    id: qualified(page, "a", index),
    rect,
    declared: rect,
    corrected: false,
    declaredBy: "author",
    notes: [],
    replaced: [],
  }));
  const applied = [];
  const locate = (target) => {
    const matches = [];
    const wanted = target.id === undefined ? null : target.id.replace(`${page}:`, "");
    for (let at = 0; at < parts.length; at += 1) {
      const part = parts[at];
      if (target.index !== undefined && at + 1 === target.index) matches.push(at);
      else if (wanted !== null && (part.id === target.id || part.id === `${page}:${wanted}`))
        matches.push(at);
      else if (target.rect !== undefined && sameRect(part.rect, target.rect)) matches.push(at);
    }
    return matches;
  };
  for (const correction of corrections) {
    if (correction.kind === "add") {
      parts.push({
        id: "",
        rect: correction.bounds,
        declared: correction.bounds,
        corrected: true,
        declaredBy: "correction",
        notes: correction.note === null ? [] : [correction.note],
        replaced: [],
      });
      applied.push({ kind: "add", id: null, declared: null, bounds: correction.bounds, note: correction.note });
      continue;
    }
    const keys = new Set();
    for (const target of correction.targets) {
      const matches = locate(target);
      if (matches.length === 0)
        fail("unknown_authored", `no authored rectangle matches ${JSON.stringify(target)}`);
      for (const at of matches) keys.add(at);
    }
    const order = [...keys].sort((left, right) => left - right);
    const kept = parts[order[0]];
    kept.replaced = kept.replaced.concat(
      order.slice(1).map((at) => ({
        rect: { ...parts[at].declared },
        previousId: parts[at].id,
      })),
    );
    kept.rect = correction.bounds;
    kept.corrected = true;
    if (correction.note !== null) kept.notes.push(correction.note);
    applied.push({
      kind: correction.kind,
      id: kept.id,
      declared: kept.declared,
      bounds: kept.rect,
      note: correction.note,
    });
    for (const at of order.slice(1).reverse()) parts.splice(at, 1);
  }
  for (let at = 0; at < parts.length; at += 1) parts[at].id = qualified(page, "a", at);
  return { parts, applied };
}

/**
 * Compare one segmentation result with an authored rectangle list.
 *
 * @param {object} pixels The decoded pixels `segmentAlpha` accepted.
 * @param {Array<object|[number, number, number, number]>} authored Authored rectangles.
 * @param {object} [options] Thresholds, a page id, corrections and an existing
 *   segmentation result.
 * @returns {object} Per-rectangle detail, per-proposal detail and one summary.
 */
export function evaluateRegionSuggestions(pixels, authored, options = {}) {
  const settings = resolveSettings(options);
  const page = pageName(options);
  const corrections = normalizeCorrections(options.corrections, page);
  const resolved = applyCorrections(page, normalizeRectangles(authored), corrections);
  const parts = resolved.parts;
  const rects = parts.map((part) => part.rect);
  const segmentation =
    options.segmentation ?? segmentAlpha(pixels, options.segmentationOptions ?? {});
  if (segmentation === null || typeof segmentation !== "object" || !Array.isArray(segmentation.regions))
    fail("invalid_segmentation", "a segmentation result with regions is required");
  const plane = readAlphaPlane(pixels, options.planeOptions ?? {});
  const { width, height, alpha } = plane;
  const cutoff = Math.min(
    255,
    Math.max(1, Math.round((options.alphaCutoff ?? segmentation.settings?.alphaCutoff ?? 0.05) * 255)),
  );
  const minArea = options.minArea ?? segmentation.settings?.minArea ?? 16;
  const regions = segmentation.regions;

  const inked = (index) => alpha[index] >= cutoff;
  const authoredOwners = new Int32Array(width * height).fill(-1);
  const proposalAt = new Int32Array(width * height).fill(-1);
  let foreground = 0;
  let declaredInk = 0;

  // One pass attributes every foreground pixel to the first declaring authored
  // rectangle and the first holding proposal, in reading order.
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      if (!inked(index)) continue;
      foreground += 1;
      for (let at = 0; at < rects.length; at += 1) {
        if (!holds(rects[at], x, y)) continue;
        authoredOwners[index] = at;
        declaredInk += 1;
        break;
      }
      for (let at = 0; at < regions.length; at += 1) {
        if (!holds(regions[at].rect, x, y)) continue;
        proposalAt[index] = at;
        break;
      }
    }
  }

  const detail = rects.map((rect) => ({
    rect,
    inkPixels: 0,
    minX: width,
    minY: height,
    maxX: -1,
    maxY: -1,
    owners: new Map(),
    mine: 0,
  }));
  const proposals = regions.map((region) => ({
    id: `${page}:${region.id}`,
    parts: region.parts.map((part) => `${page}:${part}`),
    rect: { ...region.rect },
    pixels: region.pixels,
    confidence: region.confidence,
    shares: new Map(),
    authoredInk: 0,
  }));

  // Authored ownership stays exclusive so per-rectangle shares never sum past
  // one, while a proposal counts every authored pixel its rectangle holds: two
  // rectangles can both cover one part, and a merge must see both authored
  // parts even when an earlier proposal already claimed the pixel.
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      if (!inked(index)) continue;
      const authoredAt = authoredOwners[index];
      if (authoredAt < 0) continue;
      const entry = detail[authoredAt];
      entry.inkPixels += 1;
      if (x < entry.minX) entry.minX = x;
      if (y < entry.minY) entry.minY = y;
      if (x > entry.maxX) entry.maxX = x;
      if (y > entry.maxY) entry.maxY = y;
      const owner = proposalAt[index];
      if (owner >= 0) {
        entry.owners.set(owner, (entry.owners.get(owner) ?? 0) + 1);
        entry.mine += 1;
      }
      for (let at = 0; at < regions.length; at += 1) {
        if (!holds(regions[at].rect, x, y)) continue;
        proposals[at].shares.set(authoredAt, (proposals[at].shares.get(authoredAt) ?? 0) + 1);
        proposals[at].authoredInk += 1;
      }
    }
  }

  const qualify = (fit) =>
    fit === null ? null : { ...fit, id: `${page}:${fit.id}`, rect: { ...fit.rect }, iou: round(fit.iou, 4) };

  const authoredDetail = detail.map((entry, at) => {
    const part = parts[at];
    const rect = entry.rect;
    const inkBox =
      entry.maxX < 0
        ? null
        : {
            x: entry.minX,
            y: entry.minY,
            width: entry.maxX - entry.minX + 1,
            height: entry.maxY - entry.minY + 1,
          };
    const padding =
      inkBox === null
        ? null
        : {
            left: inkBox.x - rect.x,
            top: inkBox.y - rect.y,
            right: rect.x + rect.width - (inkBox.x + inkBox.width),
            bottom: rect.y + rect.height - (inkBox.y + inkBox.height),
          };
    const shares = [...entry.owners.entries()]
      .map(([owner, pixels]) => ({
        id: proposals[owner].id,
        pixels,
        share: round(pixels / entry.inkPixels, 4),
        confidence: regions[owner].confidence,
        rect: { ...regions[owner].rect },
      }))
      .sort((left, right) => right.pixels - left.pixels || (left.id < right.id ? -1 : 1));
    const uncoveredPixels = entry.inkPixels - entry.mine;
    const top = shares[0];
    const suggested = qualify(inkBox === null ? null : bestFit(inkBox, regions));
    const rotated = qualify(
      rect.width === rect.height ? null : bestFit(transposeRect(rect, "top-left"), regions),
    );
    const rotation = rotationCandidates(rect, regions);
    if (rotation.best !== null) rotation.best = qualify(rotation.best);
    rotation.candidates = rotation.candidates.map((candidate) => ({
      ...candidate,
      id: candidate.id === null ? null : `${page}:${candidate.id}`,
    }));
    const oriented =
      rotation.best !== null && rotation.best.iou > (suggested?.iou ?? 0) + settings.rotationMargin
        ? "rotated"
        : "aligned";
    const sides = shares.filter((side) => side.share >= settings.splitShare);
    let status = "partial";
    if (entry.inkPixels === 0) status = "empty";
    else if (entry.mine === 0) status = "missed";
    else if (top !== undefined && top.share >= settings.matchShare) status = "matched";
    else if (sides.length >= 2) status = "split";
    const missedSmallPart =
      status === "missed" && uncoveredPixels / Math.max(1, entry.inkPixels) >= settings.missShare;
    const boundsMatch = suggested !== null && sameRect(suggested.rect, rect);
    const inkMatch = suggested !== null && inkBox !== null && sameRect(suggested.rect, inkBox);
    const ambiguities = [];
    const note = (code, detailText) => ambiguities.push({ code, detail: detailText });
    if (padding !== null && (padding.left > 0 || padding.top > 0 || padding.right > 0 || padding.bottom > 0))
      note("padded_bounds", "the authored box carries a transparent border the ink does not fill");
    if (
      inkBox !== null &&
      (inkBox.x === 0 ||
        inkBox.y === 0 ||
        inkBox.x + inkBox.width >= width ||
        inkBox.y + inkBox.height >= height)
    )
      note("edge_clipped", "the ink reaches the page edge, so the declared part may be cut");
    if (
      rect.x + rect.width > width ||
      rect.y + rect.height > height
    )
      note("declared_outside_page", "the authored box extends past the page");
    if (suggested !== null && inkBox !== null && !inkMatch)
      note("bounds_differ", "the best proposal is not the tight ink box");
    if (status === "matched" && !boundsMatch)
      note("pixel_coverage_only", "the match counts ink, not the authored bounds");
    if (
      rotation.best !== null &&
      rotation.best.iou > 0 &&
      Math.abs(rotation.best.iou - (suggested?.iou ?? 0)) <= settings.rotationMargin
    )
      note("rotation_ambiguous", "the transposed and upright fits are within the rotation margin");
    if (oriented === "rotated")
      note(
        "rotation_not_inferable",
        "alpha shows a transposed footprint but not which way the source was turned",
      );
    if (status === "split" && sides.every((side) => side.confidence < 0.5))
      note("low_confidence_split", "no side of the split reaches half confidence");
    if (part.corrected)
      note("manual_correction", "the declared bounds were replaced by an explicit correction");
    return {
      id: part.id,
      rect,
      declared: part.declared,
      corrected: part.corrected,
      declaredBy: part.declaredBy,
      corrections: part.notes,
      replaced: part.replaced,
      inkBox,
      inkPixels: entry.inkPixels,
      coveredPixels: entry.mine,
      uncoveredPixels,
      coverage: entry.inkPixels === 0 ? 0 : round(entry.mine / entry.inkPixels, 4),
      padding,
      orientation: oriented,
      rotation,
      suggested,
      rotated,
      boundsMatch,
      inkMatch,
      proposals: shares,
      status,
      missedSmallPart,
      ambiguities,
    };
  });

  const proposalDetail = proposals.map((proposal) => {
    const sides = [...proposal.shares.entries()]
      .map(([at, pixels]) => ({
        id: parts[at].id,
        rect: rects[at],
        pixels,
        share: round(pixels / Math.max(1, proposal.authoredInk), 4),
      }))
      .sort((left, right) => right.pixels - left.pixels);
    const merged = sides.filter((side) => side.share >= settings.mergeShare);
    let status = "owned";
    if (proposal.authoredInk === 0) status = proposal.pixels <= minArea ? "incidental" : "undeclared";
    else if (merged.length >= 2) status = "merge";
    return {
      id: proposal.id,
      page,
      parts: proposal.parts,
      rect: proposal.rect,
      pixels: proposal.pixels,
      authoredInk: proposal.authoredInk,
      confidence: proposal.confidence,
      authored: sides,
      status,
    };
  });

  const count = (status, list) => list.filter((entry) => entry.status === status).length;
  const confidences = proposalDetail
    .map((proposal) => proposal.confidence)
    .filter((value) => typeof value === "number" && Number.isFinite(value))
    .sort((left, right) => left - right);
  const confidenceMin = confidences.length === 0 ? null : confidences[0];
  const confidenceMax =
    confidences.length === 0 ? null : confidences[confidences.length - 1];
  const confidenceMean =
    confidences.length === 0
      ? null
      : round(
          confidences.reduce((sum, value) => sum + value, 0) / confidences.length,
          3,
        );
  const confidenceBelowHalf = confidences.filter((value) => value < 0.5).length;
  const droppedList = Array.isArray(segmentation.dropped) ? segmentation.dropped : [];
  const droppedFragments = droppedList.filter((drop) =>
    rects.some((rect) => intersects(rect, drop.rect)),
  ).length;
  const droppedUndeclared = droppedList.length - droppedFragments;
  const ious = authoredDetail
    .map((entry) => entry.suggested)
    .filter((fit) => fit !== null)
    .map((fit) => fit.iou);
  const inkCoverage =
    declaredInk === 0
      ? 1
      : round(
          (declaredInk -
            authoredDetail.reduce((sum, entry) => sum + entry.uncoveredPixels, 0)) /
            declaredInk,
          4,
        );
  const summary = {
    page,
    authored: rects.length,
    matched: count("matched", authoredDetail),
    splits: count("split", authoredDetail),
    missed: count("missed", authoredDetail),
    missedSmallParts: authoredDetail.filter((entry) => entry.missedSmallPart).length,
    partial: count("partial", authoredDetail),
    empty: count("empty", authoredDetail),
    paddedRectangles: authoredDetail.filter(
      (entry) =>
        entry.padding !== null &&
        (entry.padding.left > 0 ||
          entry.padding.top > 0 ||
          entry.padding.right > 0 ||
          entry.padding.bottom > 0),
    ).length,
    rotatedRectangles: authoredDetail.filter((entry) => entry.orientation === "rotated").length,
    rotatedTopLeft: authoredDetail.filter(
      (entry) => entry.orientation === "rotated" && entry.rotation.best?.convention === "top-left",
    ).length,
    rotatedCentered: authoredDetail.filter(
      (entry) => entry.orientation === "rotated" && entry.rotation.best?.convention === "centered",
    ).length,
    coverage: inkCoverage,
    inkCoverage,
    rectangleMatches: authoredDetail.filter((entry) => entry.boundsMatch).length,
    inkBoxMatches: authoredDetail.filter((entry) => entry.inkMatch).length,
    rectangleIouMean: ious.length === 0 ? null : round(ious.reduce((sum, value) => sum + value, 0) / ious.length, 4),
    corrected: parts.filter((part) => part.corrected && part.declaredBy === "author").length,
    added: parts.filter((part) => part.declaredBy === "correction").length,
    ambiguousAuthored: authoredDetail.filter((entry) => entry.ambiguities.length > 0).length,
    rotatedNotInferable: authoredDetail.filter((entry) =>
      entry.ambiguities.some((item) => item.code === "rotation_not_inferable"),
    ).length,
    foreground,
    declaredInk,
    undeclaredInk: foreground - declaredInk,
    uncoveredPixels: authoredDetail.reduce((sum, entry) => sum + entry.uncoveredPixels, 0),
    proposals: proposalDetail.length,
    ownedProposals: count("owned", proposalDetail),
    merges: count("merge", proposalDetail),
    incidentalProposals: count("incidental", proposalDetail),
    undeclaredProposals: count("undeclared", proposalDetail),
    dropped: droppedList.length,
    droppedFragments,
    droppedUndeclared,
    droppedListed: droppedList.length,
    droppedUnlisted:
      (segmentation.stats?.dropped ?? droppedList.length) - droppedList.length,
    droppedPixels: droppedList.reduce((sum, drop) => sum + drop.pixels, 0),
    droppedTruncated: segmentation.droppedTruncated === true,
    minArea,
    confidenceMin,
    confidenceMean,
    confidenceMax,
    confidenceBelowHalf,
  };

  return {
    format: ATLAS_REGION_EVAL_FORMAT,
    version: ATLAS_REGION_EVAL_VERSION,
    settings: { ...settings, minArea },
    page: { id: page, width, height, foreground },
    corrections: { applied: resolved.applied.length, list: resolved.applied },
    authored: authoredDetail,
    proposals: proposalDetail,
    summary,
  };
}

/**
 * Compare a list of pages as one report.
 *
 * Each page keeps its own authored list, corrections, classification and
 * page-qualified identities; the summary adds the totals, the per-page rows, the
 * ids of any pages whose dropped list truncated and every authored coordinate
 * that repeats on more than one page. Recovery is opt-in because it re-runs the
 * segmentation: pass `recovery: true` to add one filtered-fragment report per
 * page.
 *
 * @param {Array<{id: string, pixels: object, authored?: Array<object>, corrections?: Array<object>}>} pages Pages.
 * @param {object} [options] Thresholds, global corrections and `recovery`.
 * @returns {object} Per-page evaluations and one aggregate summary.
 */
export function evaluateAtlasPages(pages, options = {}) {
  const settings = resolveSettings(options);
  if (!Array.isArray(pages) || pages.length === 0)
    fail("invalid_pages", "pages must be a non-empty array");
  const globalCorrections = options.corrections ?? [];
  if (!Array.isArray(globalCorrections)) fail("invalid_corrections", "corrections must be an array");
  const seen = new Set();
  for (const page of pages) {
    if (page === null || typeof page !== "object" || Array.isArray(page))
      fail("invalid_pages", "a page must be an object with an id and pixels");
    if (typeof page.id !== "string" || page.id.length === 0)
      fail("invalid_pages", "every page needs a non-empty id");
    if (seen.has(page.id)) fail("invalid_pages", `duplicate page id ${page.id}`);
    seen.add(page.id);
  }
  for (const correction of globalCorrections) {
    if (correction === null || typeof correction !== "object" || Array.isArray(correction))
      fail("invalid_corrections", "a correction must be an object");
    if (typeof correction.page !== "string" || !seen.has(correction.page))
      fail("invalid_corrections", "a page-list correction must name one of the page ids");
  }
  const reports = pages.map((entry, index) => {
    const corrections = [...globalCorrections, ...(entry.corrections ?? [])];
    const evaluation = evaluateRegionSuggestions(entry.pixels, entry.authored ?? [], {
      ...options,
      pageId: entry.id,
      corrections,
    });
    const recovery =
      options.recovery === true
        ? recoverBelowMinArea(entry.pixels, entry.authored ?? [], {
            ...options,
            pageId: entry.id,
            corrections,
          })
        : null;
    return { page: entry.id, index, evaluation, recovery };
  });

  const coordinatePages = new Map();
  for (const report of reports)
    for (const entry of report.evaluation.authored) {
      const key = `${entry.rect.x},${entry.rect.y},${entry.rect.width},${entry.rect.height}`;
      const list = coordinatePages.get(key) ?? [];
      list.push({ page: report.page, id: entry.id, status: entry.status });
      coordinatePages.set(key, list);
    }
  const repeated = [...coordinatePages.entries()]
    .filter(([, list]) => list.length > 1)
    .map(([key, list]) => {
      const [x, y, width, height] = key.split(",").map(Number);
      return { rect: { x, y, width, height }, pages: list };
    })
    .sort(
      (left, right) =>
        left.rect.y - right.rect.y || left.rect.x - right.rect.x || left.rect.width - right.rect.width,
    );

  const perPage = reports.map((report) => {
    const { summary } = report.evaluation;
    return {
      page: report.page,
      pageIndex: report.index,
      size: `${report.evaluation.page.width}x${report.evaluation.page.height}`,
      authored: summary.authored,
      matched: summary.matched,
      splits: summary.splits,
      merges: summary.merges,
      missed: summary.missed,
      missedSmallParts: summary.missedSmallParts,
      partial: summary.partial,
      empty: summary.empty,
      proposals: summary.proposals,
      ownedProposals: summary.ownedProposals,
      incidentalProposals: summary.incidentalProposals,
      undeclaredProposals: summary.undeclaredProposals,
      coverage: summary.coverage,
      inkCoverage: summary.inkCoverage,
      rectangleMatches: summary.rectangleMatches,
      inkBoxMatches: summary.inkBoxMatches,
      ambiguousAuthored: summary.ambiguousAuthored,
      rotatedRectangles: summary.rotatedRectangles,
      corrected: summary.corrected,
      added: summary.added,
      dropped: summary.dropped,
      droppedListed: summary.droppedListed,
      droppedUnlisted: summary.droppedUnlisted,
      droppedFragments: summary.droppedFragments,
      droppedUndeclared: summary.droppedUndeclared,
      droppedPixels: summary.droppedPixels,
      droppedTruncated: summary.droppedTruncated,
      fragments: report.recovery === null ? null : report.recovery.fragments,
      undeclaredFragments: report.recovery === null ? null : report.recovery.undeclared,
      fragmentPixels: report.recovery === null ? null : report.recovery.pixels,
    };
  });
  const total = (key) =>
    perPage.reduce((sum, row) => sum + (typeof row[key] === "number" ? row[key] : 0), 0);
  const declaredInk = reports.reduce((sum, report) => sum + report.evaluation.summary.declaredInk, 0);
  const uncoveredPixels = reports.reduce(
    (sum, report) => sum + report.evaluation.summary.uncoveredPixels,
    0,
  );
  const inkCoverage =
    declaredInk === 0 ? 1 : round((declaredInk - uncoveredPixels) / declaredInk, 4);
  const summary = {
    pages: perPage.length,
    pageIds: perPage.map((row) => row.page),
    authored: total("authored"),
    matched: total("matched"),
    splits: total("splits"),
    merges: total("merges"),
    missed: total("missed"),
    missedSmallParts: total("missedSmallParts"),
    partial: total("partial"),
    empty: total("empty"),
    proposals: total("proposals"),
    ownedProposals: total("ownedProposals"),
    incidentalProposals: total("incidentalProposals"),
    undeclaredProposals: total("undeclaredProposals"),
    rectangleMatches: total("rectangleMatches"),
    inkBoxMatches: total("inkBoxMatches"),
    corrected: total("corrected"),
    added: total("added"),
    ambiguousAuthored: total("ambiguousAuthored"),
    rotatedRectangles: total("rotatedRectangles"),
    foreground: reports.reduce((sum, report) => sum + report.evaluation.summary.foreground, 0),
    declaredInk,
    undeclaredInk: reports.reduce((sum, report) => sum + report.evaluation.summary.undeclaredInk, 0),
    uncoveredPixels,
    coverage: inkCoverage,
    inkCoverage,
    dropped: total("dropped"),
    droppedListed: total("droppedListed"),
    droppedUnlisted: total("droppedUnlisted"),
    droppedFragments: total("droppedFragments"),
    droppedUndeclared: total("droppedUndeclared"),
    droppedPixels: total("droppedPixels"),
    fragments: perPage.every((row) => row.fragments === null) ? null : total("fragments"),
    undeclaredFragments: perPage.every((row) => row.undeclaredFragments === null)
      ? null
      : total("undeclaredFragments"),
    fragmentPixels: perPage.every((row) => row.fragmentPixels === null) ? null : total("fragmentPixels"),
    truncatedPages: perPage.filter((row) => row.droppedTruncated).map((row) => row.page),
    repeatedCoordinates: repeated.length,
    minArea: reports[0].evaluation.summary.minArea,
    perPage,
  };
  return {
    format: ATLAS_REGION_EVAL_FORMAT,
    version: ATLAS_REGION_EVAL_VERSION,
    settings: { ...settings, minArea: summary.minArea },
    summary,
    pages: reports.map((report) => ({
      page: report.page,
      index: report.index,
      evaluation: report.evaluation,
      recovery: report.recovery,
    })),
    repeated,
  };
}

/** The halving ladder from `minArea` down to one pixel, largest first. */
export function recoverySchedule(minArea) {
  if (!Number.isInteger(minArea) || minArea < 1)
    fail("invalid_options", "minArea must be a positive integer");
  const schedule = [minArea];
  let value = minArea;
  while (value > 1) {
    value = Math.max(1, Math.floor(value / 2));
    if (schedule[schedule.length - 1] !== value) schedule.push(value);
  }
  return schedule;
}

/**
 * Enumerate every component the baseline minimum area dropped, then measure a
 * halving ladder of lower minimum areas.
 *
 * The baseline result lists at most its dropped cap, so a sheet that drops more
 * components than that hides the smallest ones. One extra call at `minArea: 1`
 * returns every component, so each drop keeps an id and a part list a caller can
 * address, and each one is classified as a fragment of an authored part
 * (incidental antialiasing noise) or as undeclared ink (a real small region).
 *
 * `filtered` repeats the two counts, separated by classification and pixels, so
 * a caller can quote the fragment recovery without re-counting the components.
 *
 * @param {object} pixels Decoded pixels.
 * @param {Array<object|[number, number, number, number]>} authored Authored rectangles.
 * @param {object} [options] Segmentation options, a page id, corrections and
 *   evaluation thresholds.
 * @returns {object} Baseline drops, the ladder and the chosen recovery.
 */
export function recoverBelowMinArea(pixels, authored, options = {}) {
  const settings = resolveSettings(options);
  const page = pageName(options);
  const segmentOptions = options.segmentationOptions ?? {};
  const planeOptions = options.planeOptions ?? {};
  const corrections = normalizeCorrections(options.corrections, page);
  const resolved = applyCorrections(page, normalizeRectangles(authored), corrections);
  const rects = resolved.parts.map((part) => part.rect);
  const baseline = segmentAlpha(pixels, segmentOptions);
  const minArea = baseline.settings.minArea;
  const whole = minArea <= 1 ? baseline : segmentAlpha(pixels, { ...segmentOptions, minArea: 1 });
  const components = whole.regions.filter((region) => region.pixels < minArea).map((region) => {
    const declared = rects.find((rect) => intersects(rect, region.rect));
    return {
      id: `${page}:${region.id}`,
      parts: region.parts.map((part) => `${page}:${part}`),
      rect: { ...region.rect },
      pixels: region.pixels,
      classification: declared === undefined ? "undeclared" : "fragment",
      authored: declared ?? null,
    };
  });
  const fragments = components.filter((entry) => entry.classification === "fragment");
  const undeclared = components.filter((entry) => entry.classification === "undeclared");
  const ladder = recoverySchedule(minArea).map((value) => {
    const result = segmentAlpha(pixels, { ...segmentOptions, minArea: value });
    const evaluation = evaluateRegionSuggestions(pixels, rects, {
      pageId: page,
      segmentation: result,
      segmentationOptions: segmentOptions,
      planeOptions,
      matchShare: settings.matchShare,
      splitShare: settings.splitShare,
      mergeShare: settings.mergeShare,
      missShare: settings.missShare,
      rotationMargin: settings.rotationMargin,
    });
    return {
      minArea: value,
      kept: result.regions.length,
      dropped: result.stats.dropped,
      matched: evaluation.summary.matched,
      splits: evaluation.summary.splits,
      merges: evaluation.summary.merges,
      missed: evaluation.summary.missed,
      missedSmallParts: evaluation.summary.missedSmallParts,
      coverage: evaluation.summary.coverage,
      confidenceMean: evaluation.summary.confidenceMean,
      incidentalProposals: evaluation.summary.incidentalProposals,
      undeclaredProposals: evaluation.summary.undeclaredProposals,
    };
  });
  return {
    format: ATLAS_REGION_EVAL_FORMAT,
    version: ATLAS_REGION_EVAL_VERSION,
    settings: { ...settings, minArea },
    page,
    corrections: { applied: resolved.applied.length, list: resolved.applied },
    baseline: {
      regions: baseline.regions.length,
      dropped: baseline.stats.dropped,
      listed: baseline.dropped.length,
      truncated: baseline.droppedTruncated === true,
    },
    components,
    fragments: fragments.length,
    undeclared: undeclared.length,
    pixels: components.reduce((sum, entry) => sum + entry.pixels, 0),
    filtered: {
      fragments: fragments.length,
      undeclared: undeclared.length,
      fragmentPixels: fragments.reduce((sum, entry) => sum + entry.pixels, 0),
      undeclaredPixels: undeclared.reduce((sum, entry) => sum + entry.pixels, 0),
      recoveredAtLowest:
        ladder[ladder.length - 1].kept - ladder[0].kept,
    },
    ladder,
  };
}
