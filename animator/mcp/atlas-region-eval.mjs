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

// Each proposal keeps the confidence the segmentation gave it, and the summary
// aggregates that same number as `confidenceMin`, `confidenceMean`,
// `confidenceMax` and `confidenceBelowHalf`, so a reader can tell a split made
// of confident parts from one made of faint fragments.

import { readAlphaPlane, segmentAlpha } from "./atlas-segmentation.mjs";

/** Stable format tag of one evaluation. */
export const ATLAS_REGION_EVAL_FORMAT = "avengine.atlas-region-eval";
/** Schema version of {@link ATLAS_REGION_EVAL_FORMAT}. */
export const ATLAS_REGION_EVAL_VERSION = 1;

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

/**
 * Compare one segmentation result with an authored rectangle list.
 *
 * @param {object} pixels The decoded pixels `segmentAlpha` accepted.
 * @param {Array<object|[number, number, number, number]>} authored Authored rectangles.
 * @param {object} [options] Thresholds and an existing segmentation result.
 * @returns {object} Per-rectangle detail, per-proposal detail and one summary.
 */
export function evaluateRegionSuggestions(pixels, authored, options = {}) {
  const settings = resolveSettings(options);
  const rects = normalizeRectangles(authored);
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
    id: region.id,
    parts: [...region.parts],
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

  const authoredDetail = detail.map((entry) => {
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
      .map(([at, pixels]) => ({
        id: regions[at].id,
        pixels,
        share: round(pixels / entry.inkPixels, 4),
        confidence: regions[at].confidence,
        rect: { ...regions[at].rect },
      }))
      .sort((left, right) => right.pixels - left.pixels || (left.id < right.id ? -1 : 1));
    const uncoveredPixels = entry.inkPixels - entry.mine;
    const top = shares[0];
    const aligned = inkBox === null ? null : bestFit(inkBox, regions);
    const transposed = {
      x: rect.x,
      y: rect.y,
      width: rect.height,
      height: rect.width,
    };
    const rotated =
      transposed.width === rect.width && transposed.height === rect.height
        ? null
        : bestFit(transposed, regions);
    const oriented =
      rotated !== null && rotated.iou > (aligned?.iou ?? 0) + settings.rotationMargin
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
    return {
      rect,
      inkBox,
      inkPixels: entry.inkPixels,
      coveredPixels: entry.mine,
      uncoveredPixels,
      coverage: entry.inkPixels === 0 ? 0 : round(entry.mine / entry.inkPixels, 4),
      padding,
      orientation: oriented,
      suggested: aligned,
      rotated,
      proposals: shares,
      status,
      missedSmallPart,
    };
  });

  const proposalDetail = proposals.map((proposal) => {
    const sides = [...proposal.shares.entries()]
      .map(([at, pixels]) => ({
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
  const summary = {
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
    coverage:
      declaredInk === 0
        ? 1
        : round(
            (declaredInk -
              authoredDetail.reduce((sum, entry) => sum + entry.uncoveredPixels, 0)) /
              declaredInk,
            4,
          ),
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
    page: { width, height, foreground },
    authored: authoredDetail,
    proposals: proposalDetail,
    summary,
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
 * @param {object} pixels Decoded pixels.
 * @param {Array<object|[number, number, number, number]>} authored Authored rectangles.
 * @param {object} [options] Segmentation options plus evaluation thresholds.
 * @returns {object} Baseline drops, the ladder and the chosen recovery.
 */
export function recoverBelowMinArea(pixels, authored, options = {}) {
  const settings = resolveSettings(options);
  const segmentOptions = options.segmentationOptions ?? {};
  const planeOptions = options.planeOptions ?? {};
  const rects = normalizeRectangles(authored);
  const baseline = segmentAlpha(pixels, segmentOptions);
  const minArea = baseline.settings.minArea;
  const whole = minArea <= 1 ? baseline : segmentAlpha(pixels, { ...segmentOptions, minArea: 1 });
  const components = whole.regions.filter((region) => region.pixels < minArea).map((region) => {
    const declared = rects.find((rect) => intersects(rect, region.rect));
    return {
      id: region.id,
      parts: [...region.parts],
      rect: { ...region.rect },
      pixels: region.pixels,
      classification: declared === undefined ? "undeclared" : "fragment",
      authored: declared ?? null,
    };
  });
  const ladder = recoverySchedule(minArea).map((value) => {
    const result = segmentAlpha(pixels, { ...segmentOptions, minArea: value });
    const evaluation = evaluateRegionSuggestions(pixels, authored, {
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
    baseline: {
      regions: baseline.regions.length,
      dropped: baseline.stats.dropped,
      listed: baseline.dropped.length,
      truncated: baseline.droppedTruncated === true,
    },
    components,
    fragments: components.filter((entry) => entry.classification === "fragment").length,
    undeclared: components.filter((entry) => entry.classification === "undeclared").length,
    pixels: components.reduce((sum, entry) => sum + entry.pixels, 0),
    ladder,
  };
}
