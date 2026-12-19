// Deterministic alpha segmentation for atlas region suggestions.
//
// One implementation serves both the manual editor and the standalone Node MCP
// server: this module has no DOM, no Node built-in and no project-document
// import, so the browser bundle can import the same file the standalone server
// links. It reads only decoded pixels and returns *proposals*; it never infers a
// pose, binds an attachment or mutates a project, lock or revision.
//
// Input is decoded alpha, either RGBA rows (`stride: 4`, `alphaOffset: 3`) or a
// packed alpha plane (`stride: 1`). 8-bit arrays carry 0..255, `Float32Array`
// and `Float64Array` carry 0..1; nothing is decoded here, so a caller keeps its
// own PNG or WebP decoder.
//
// Bounds. Every side is capped at `maxDimension` and the pixel count at
// `maxPixels`, both checked before anything allocates, so one call cannot grow
// past a documented grid: the label grid is `4 * pixels` bytes, a packed alpha
// copy at most `pixels`, and the kept group index lists total `4 * pixels` over
// the image. A 4096 × 4096 sheet, the largest accepted page, therefore peaks
// near 150 MiB; a caller that needs a smaller bound passes `maxPixels`.
//
// Transparency and antialiasing. A pixel is foreground when its alpha reaches
// `alphaCutoff` and *solid* when it reaches `solidAlpha`. Fringes between the
// two stay in the shape instead of being cut off, and a group with no solid
// pixel is reported with the `faint` ambiguity rather than dropped silently.
// Groups below `minArea` are not proposals; they are reported under `dropped`
// so a caller can accept one explicitly without re-decoding.
//
// Identity. A proposal id is a content hash of its rectangle, pixel count, part
// list and a cheap pixel signature, so repeated runs over the same pixels give
// the same ids in the same order whatever the provisional label numbering was.
// `parts` names the connected components a proposal was assembled from, which
// is also what a correction can address after a merge or split changed the
// geometry.
//
// Corrections are declarative and applied in order to a working copy of the
// label grid:
//   { kind: "merge", ids?: string[], parts?: string[] }  one proposal
//   { kind: "split", ids?, parts?, axis: "x"|"y", at }   keeps x < at
//   { kind: "split", ids?, parts?, rect }                keeps pixels inside
//   { kind: "rect", ids?, parts?, rect }                 keeps pixels inside and
//                                                       reports that rectangle
//   { kind: "accept", ids?, parts? }                     keep below minArea
//   { kind: "reject", ids?, parts? }                     drop with a reason
// `ids` names a proposal in the state at that point, `parts` names any of the
// components a proposal was built from, so a caller can address a group after
// its geometry changed without predicting a hash. A correction that names
// nothing throws `unknown_region`; a split side with no pixel becomes a
// `split_empty` drop instead of a zero-area proposal, and a rectangle that
// holds no pixel becomes a `rect_empty` drop. `rect` is the explicit-geometry
// correction: the proposal keeps only the ink inside the rectangle and reports
// that rectangle, so an authored, padded or rotated box replaces a fitted one
// without re-segmenting by hand. The rectangle must lie inside the sheet, which
// keeps every reported box addressable as a source-pixel region.
//
// The result is plain JSON: no Map, typed array or function survives into it.
//
// Result shape:
//   { format, version, width, height, settings,
//     regions: [{ id, parts, rect: { x, y, width, height }, pixels, solid,
//                 coverage, confidence, manual,
//                 ambiguities: [{ code, detail, with? }] }],
//     dropped: [{ id, parts, rect, pixels, reason: { code, detail } }],
//     droppedTruncated,
//     stats: { pixels, foreground, partial, background, components, kept,
//              dropped, corrections } }
// A rectangle is a source-pixel box with a top-left origin, the space a region
// attachment already stores. Ambiguity codes are `touching` (an edge contact
// only a correction can create), `adjacent` (rectangles within one pixel),
// `diagonal_contact` (corner only), `fragmented` (ink below sparseCoverage),
// `faint` (no solid pixel), `clipped` (touches the sheet edge), `hairline`
// `manual_merge` / `manual_split` / `manual_rect` codes. Confidence weights solid
// ink, filled rectangle and size against minArea, then subtracts one penalty per
// ambiguity; it is deterministic and only ranks a proposal.
//
// `mergeProposals` sums two measured proposals without pixels and
// `splitProposal` re-reads the sheet to cut one.

/** Stable format tag of one segmentation result. */
export const ATLAS_SEGMENTATION_FORMAT = "avengine.atlas-alpha-segmentation";
/** Schema version of {@link ATLAS_SEGMENTATION_FORMAT}. */
export const ATLAS_SEGMENTATION_VERSION = 1;

/** Hard bounds of one segmentation call. */
export const ATLAS_SEGMENTATION_LIMITS = Object.freeze({
  /** Longest accepted side of one decoded sheet, in pixels. */
  maxDimension: 8192,
  /** Largest accepted pixel count of one decoded sheet. */
  maxPixels: 16777216,
  /** Most proposals one result may hold. */
  maxRegions: 2048,
  /** Most corrections one call may apply. */
  maxCorrections: 512,
  /** Most dropped components one result lists before truncating. */
  maxDropped: 32,
});

/** Option defaults; every result echoes the resolved values. */
const DEFAULTS = Object.freeze({
  alphaCutoff: 0.05,
  solidAlpha: 0.5,
  connectivity: 4,
  minArea: 16,
  sparseCoverage: 0.15,
  maxRegions: 1024,
  maxPixels: ATLAS_SEGMENTATION_LIMITS.maxPixels,
});

const OPTION_KEYS = new Set([...Object.keys(DEFAULTS), "corrections"]);
const CORRECTION_KINDS = new Set(["merge", "split", "rect", "accept", "reject"]);
const CONFIDENCE_PENALTY = Object.freeze({
  touching: 0.1,
  adjacent: 0.08,
  diagonal_contact: 0.12,
  fragmented: 0.15,
  faint: 0.18,
  clipped: 0.08,
  hairline: 0.06,
  below_min_area: 0.25,
});

/** One stable segmentation failure. */
export class AlphaSegmentationError extends Error {
  /**
   * @param {string} code Stable error code.
   * @param {string} message Human-readable explanation.
   */
  constructor(code, message) {
    super(message);
    this.name = "AlphaSegmentationError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new AlphaSegmentationError(code, message);
}

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function integerOption(source, key, min, max) {
  const value = source[key] ?? DEFAULTS[key];
  if (!Number.isInteger(value) || value < min || value > max)
    fail("invalid_options", `${key} must be an integer from ${min} to ${max}`);
  return value;
}

function numberOption(source, key, min, max) {
  const value = source[key] ?? DEFAULTS[key];
  if (!isFiniteNumber(value) || value < min || value > max)
    fail("invalid_options", `${key} must be a number from ${min} to ${max}`);
  return value;
}

/** Resolve the options object into the values the result echoes back. */
function resolveOptions(options) {
  if (options === null || typeof options !== "object" || Array.isArray(options))
    fail("invalid_options", "options must be an object");
  for (const key of Object.keys(options))
    if (!OPTION_KEYS.has(key)) fail("invalid_options", `unknown option ${key}`);
  const alphaCutoff = numberOption(options, "alphaCutoff", 0, 1);
  const solidAlpha = numberOption(options, "solidAlpha", 0, 1);
  if (solidAlpha < alphaCutoff)
    fail("invalid_options", "solidAlpha must not be below alphaCutoff");
  const connectivity = integerOption(options, "connectivity", 4, 8);
  if (connectivity !== 4 && connectivity !== 8)
    fail("invalid_options", "connectivity must be 4 or 8");
  const minArea = integerOption(options, "minArea", 1, ATLAS_SEGMENTATION_LIMITS.maxPixels);
  const sparseCoverage = numberOption(options, "sparseCoverage", 0, 1);
  const maxRegions = integerOption(options, "maxRegions", 1, ATLAS_SEGMENTATION_LIMITS.maxRegions);
  const maxPixels = integerOption(options, "maxPixels", 1, ATLAS_SEGMENTATION_LIMITS.maxPixels);
  const corrections = options.corrections ?? [];
  if (!Array.isArray(corrections))
    fail("invalid_options", "corrections must be an array");
  if (corrections.length > ATLAS_SEGMENTATION_LIMITS.maxCorrections)
    fail(
      "too_many_corrections",
      `at most ${ATLAS_SEGMENTATION_LIMITS.maxCorrections} corrections per call`,
    );
  return {
    alphaCutoff,
    solidAlpha,
    connectivity,
    minArea,
    sparseCoverage,
    maxRegions,
    maxPixels,
    corrections,
  };
}

function isFloatArray(data) {
  return data instanceof Float32Array || data instanceof Float64Array;
}

function isByteArray(data) {
  return data instanceof Uint8Array || data instanceof Uint8ClampedArray;
}

/** Read the packed alpha plane, copying only when the layout needs it. */
function alphaPlane(input, settings) {
  if (input === null || typeof input !== "object")
    fail("invalid_image", "pixels must be an object");
  const width = input.width;
  const height = input.height;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1)
    fail("invalid_image", "width and height must be positive integers");
  const dimension = ATLAS_SEGMENTATION_LIMITS.maxDimension;
  if (width > dimension || height > dimension)
    fail("image_too_large", `a side must not exceed ${dimension} pixels`);
  const area = width * height;
  if (area > settings.maxPixels)
    fail("image_too_large", `the sheet must not exceed ${settings.maxPixels} pixels`);

  const shorthand = input.alpha;
  const data = shorthand ?? input.data;
  if (!isByteArray(data) && !isFloatArray(data))
    fail(
      "unsupported_data",
      "data must be a Uint8Array, Uint8ClampedArray or Float32Array",
    );
  const stride = shorthand !== undefined ? 1 : (input.stride ?? (data.length === area ? 1 : 4));
  if (stride !== 1 && stride !== 4) fail("unsupported_stride", "stride must be 1 or 4");
  const alphaOffset = shorthand !== undefined ? 0 : (input.alphaOffset ?? stride - 1);
  if (!Number.isInteger(alphaOffset) || alphaOffset < 0 || alphaOffset >= stride)
    fail("unsupported_stride", "alphaOffset must lie inside the stride");
  if (data.length < area * stride)
    fail("invalid_image", "data is shorter than width × height × stride");
  if (stride === 1 && alphaOffset === 0 && !isFloatArray(data))
    return { width, height, area, alpha: data };

  const alpha = new Uint8Array(area);
  const float = isFloatArray(data);
  for (let index = 0; index < area; index += 1) {
    const raw = data[index * stride + alphaOffset];
    const byte = float ? Math.round(raw * 255) : Math.round(raw);
    alpha[index] = byte < 0 ? 0 : byte > 255 ? 255 : byte;
  }
  return { width, height, area, alpha };
}

function findRoot(parent, label) {
  let root = label;
  while (parent[root - 1] !== root) root = parent[root - 1];
  let walk = label;
  while (parent[walk - 1] !== root) {
    const next = parent[walk - 1];
    parent[walk - 1] = root;
    walk = next;
  }
  return root;
}

/** Label the foreground with one provisional label per connected component. */
function provisionalLabels(alpha, width, height, cutByte, connectivity) {
  const area = alpha.length;
  const labels = new Int32Array(area);
  let parent = new Int32Array(1024);
  let nextLabel = 1;
  const ensure = (count) => {
    if (count <= parent.length) return;
    let size = parent.length;
    while (size < count) size *= 2;
    const grown = new Int32Array(size);
    grown.set(parent);
    parent = grown;
  };
  const join = (left, right) => {
    const rootLeft = findRoot(parent, left);
    const rootRight = findRoot(parent, right);
    if (rootLeft === rootRight) return rootLeft;
    const low = rootLeft < rootRight ? rootLeft : rootRight;
    const high = rootLeft < rootRight ? rootRight : rootLeft;
    parent[high - 1] = low;
    return low;
  };

  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      const index = row + x;
      if (alpha[index] < cutByte) continue;
      let label = 0;
      const consider = (neighbour) => {
        if (neighbour <= 0) return;
        label = label === 0 ? neighbour : join(label, neighbour);
      };
      if (x > 0) consider(labels[index - 1]);
      if (y > 0) {
        consider(labels[index - width]);
        if (connectivity === 8) {
          if (x > 0) consider(labels[index - width - 1]);
          if (x + 1 < width) consider(labels[index - width + 1]);
        }
      }
      if (label === 0) {
        ensure(nextLabel);
        parent[nextLabel - 1] = nextLabel;
        label = nextLabel;
        nextLabel += 1;
      }
      labels[index] = label;
    }
  }
  return { labels, parent, nextLabel };
}

function round(value, digits) {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
}

function fnv1a(text) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function measure(indices, width, alpha, solidByte) {
  const count = indices.length;
  if (count === 0)
    return {
      rect: { x: 0, y: 0, width: 0, height: 0 },
      count: 0,
      solid: 0,
      coverage: 0,
      signature: 0,
    };
  const first = indices[0];
  let minX = first % width;
  let maxX = minX;
  let minY = (first - minX) / width;
  let maxY = minY;
  let solid = 0;
  let signature = 0;
  for (let step = 0; step < count; step += 1) {
    const index = indices[step];
    const x = index % width;
    const y = (index - x) / width;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (alpha[index] >= solidByte) solid += 1;
    signature = (signature + Math.imul(index + 1, 0x9e3779b1)) >>> 0;
  }
  const rect = { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
  return { rect, count, solid, coverage: count / (rect.width * rect.height), signature };
}

function proposalId(measured, parts) {
  const rect = measured.rect;
  const text = `${rect.x},${rect.y},${rect.width},${rect.height}|${measured.count}|${measured.signature >>> 0}|${parts.join(",")}`;
  return `rg${fnv1a(text).toString(16).padStart(8, "0")}`;
}

function confidenceOf(measured, settings, ambiguities, belowMinArea) {
  const solidRatio = measured.count === 0 ? 0 : measured.solid / measured.count;
  const filled = Math.min(1, measured.coverage / 0.6);
  const sizeScore = Math.min(1, measured.count / Math.max(1, settings.minArea * 8));
  let penalty = 0;
  for (const ambiguity of ambiguities)
    if (ambiguity.code in CONFIDENCE_PENALTY) penalty += CONFIDENCE_PENALTY[ambiguity.code];
  if (belowMinArea) penalty = Math.max(penalty, CONFIDENCE_PENALTY.below_min_area);
  const score = 0.45 * solidRatio + 0.35 * filled + 0.2 * sizeScore - penalty;
  return round(Math.min(0.99, Math.max(0.05, score)), 3);
}

/** Whether two rectangles are separated by at most one transparent pixel. */
function nearby(left, right) {
  return (
    left.x <= right.x + right.width + 1 &&
    right.x <= left.x + left.width + 1 &&
    left.y <= right.y + right.height + 1 &&
    right.y <= left.y + left.height + 1
  );
}

/**
 * Read only the alpha plane of one decoded sheet.
 *
 * The same input layout and the same bounds {@link segmentAlpha} accepts,
 * returned as one normalised 0..255 plane. An evaluation that has to look at
 * ink again, without proposing anything, uses this instead of decoding a second
 * time and weaving its own stride and threshold rules.
 *
 * @param {{width: number, height: number, data?: Uint8Array|Float32Array, alpha?: Uint8Array|Float32Array, stride?: number, alphaOffset?: number}} pixels Decoded pixels.
 * @param {{alphaCutoff?: number, maxPixels?: number}} [options] Bounds and threshold.
 * @returns {{width: number, height: number, area: number, alpha: Uint8Array}} The normalised plane.
 */
export function readAlphaPlane(pixels, options = {}) {
  const settings = resolveOptions(options);
  const plane = alphaPlane(pixels, settings);
  return { width: plane.width, height: plane.height, area: plane.area, alpha: plane.alpha };
}

/**
 * Segment one decoded sheet into atlas region proposals.
 *
 * @param {{width: number, height: number, data?: Uint8Array|Uint8ClampedArray|Float32Array|Float64Array, alpha?: Uint8Array|Uint8ClampedArray|Float32Array|Float64Array, stride?: number, alphaOffset?: number}} pixels Decoded pixels.
 * @param {{alphaCutoff?: number, solidAlpha?: number, connectivity?: 4|8, minArea?: number, sparseCoverage?: number, maxRegions?: number, maxPixels?: number, corrections?: object[]}} [options] Thresholds, filters and corrections.
 * @returns {object} Proposals, drops, statistics and the effective settings.
 */
export function segmentAlpha(pixels, options = {}) {
  const settings = resolveOptions(options);
  const plane = alphaPlane(pixels, settings);
  const width = plane.width;
  const height = plane.height;
  const area = plane.area;
  const alpha = plane.alpha;
  const cutByte = Math.min(255, Math.max(1, Math.round(settings.alphaCutoff * 255)));
  const solidByte = Math.min(255, Math.max(1, Math.round(settings.solidAlpha * 255)));

  const provisional = provisionalLabels(alpha, width, height, cutByte, settings.connectivity);
  const labels = provisional.labels;
  const parent = provisional.parent;
  const nextLabel = provisional.nextLabel;

  const rootCounts = new Int32Array(nextLabel);
  let foreground = 0;
  let partial = 0;
  for (let index = 0; index < area; index += 1) {
    const label = labels[index];
    if (label === 0) continue;
    const root = findRoot(parent, label);
    labels[index] = root;
    rootCounts[root] += 1;
    foreground += 1;
    const value = alpha[index];
    if (value >= cutByte && value < solidByte) partial += 1;
  }
  const rootToComponent = new Int32Array(nextLabel);
  let components = 0;
  for (let root = 1; root < nextLabel; root += 1) {
    if (rootCounts[root] === 0) continue;
    components += 1;
    rootToComponent[root] = components;
  }
  const sizes = new Int32Array(components + 1);
  for (let index = 0; index < area; index += 1) {
    const label = labels[index];
    if (label === 0) continue;
    const component = rootToComponent[label];
    labels[index] = component;
    sizes[component] += 1;
  }

  // One index list per part keeps merges and splits linear in the pixels they
  // touch while the label grid stays the only whole-image allocation.
  const lists = new Array(components + 1);
  for (let component = 1; component <= components; component += 1)
    lists[component] = new Int32Array(sizes[component]);
  const filled = new Int32Array(components + 1);
  for (let index = 0; index < area; index += 1) {
    const component = labels[index];
    if (component === 0) continue;
    lists[component][filled[component]] = index;
    filled[component] += 1;
  }

  const groups = new Map();
  const byId = new Map();
  const partOwner = new Map();
  const partCentre = new Map();
  const dropped = [];
  let droppedCount = 0;
  let nextGroupLabel = components + 1;
  const applied = [];

  /** Measure one index list, applying an explicit rectangle when a correction set one. */
  function measureIndices(indices, rect) {
    const measured = measure(indices, width, alpha, solidByte);
    if (rect !== undefined && rect !== null) {
      measured.rect = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
      measured.coverage = measured.count / (rect.width * rect.height);
    }
    return measured;
  }

  function addGroup(label, indices, parts, flags) {
    const measured = measureIndices(indices, flags.rect);
    const group = {
      label,
      indices,
      parts,
      flags,
      measured,
      id: proposalId(measured, parts),
    };
    groups.set(label, group);
    byId.set(group.id, group);
    for (const part of parts) partOwner.set(part, label);
    return group;
  }

  function removeGroup(group) {
    groups.delete(group.label);
    if (byId.get(group.id) === group) byId.delete(group.id);
    for (const part of group.parts)
      if (partOwner.get(part) === group.label) partOwner.delete(part);
  }

  function resolveTargets(correction) {
    if (correction === null || typeof correction !== "object" || Array.isArray(correction))
      fail("invalid_correction", "a correction must be an object");
    if (!CORRECTION_KINDS.has(correction.kind))
      fail("invalid_correction", "a correction kind must be merge, split, rect, accept or reject");
    const ids = correction.ids ?? [];
    const parts = correction.parts ?? [];
    if (!Array.isArray(ids) || !Array.isArray(parts))
      fail("invalid_correction", "ids and parts must be arrays");
    if (ids.length === 0 && parts.length === 0)
      fail("invalid_correction", `a ${correction.kind} correction needs ids or parts`);
    const targets = new Set();
    for (const id of ids) {
      const group = byId.get(id);
      if (group === undefined) fail("unknown_region", `no proposal has id ${id}`);
      targets.add(group.label);
    }
    for (const part of parts) {
      const label = partOwner.get(part);
      if (label === undefined) fail("unknown_region", `no proposal holds part ${part}`);
      targets.add(label);
    }
    return [...targets].sort((left, right) => left - right);
  }

  /** Whether one pixel index lies inside a validated explicit rectangle. */
  function rectHolds(rect, index) {
    const px = index % width;
    const py = (index - px) / width;
    return px >= rect.x && px < rect.x + rect.width && py >= rect.y && py < rect.y + rect.height;
  }

  /** Validate the rectangle an explicit `rect` correction reports. */
  function explicitRect(correction) {
    const rect = correction.rect;
    if (rect === null || typeof rect !== "object" || Array.isArray(rect))
      fail("invalid_correction", "a rect correction needs a rectangle");
    const { x, y, width: rectWidth, height: rectHeight } = rect;
    if (![x, y, rectWidth, rectHeight].every((value) => Number.isInteger(value)))
      fail("invalid_correction", "a rect needs integer x, y, width and height");
    if (rectWidth < 1 || rectHeight < 1)
      fail("invalid_correction", "a rect needs a positive width and height");
    if (x < 0 || y < 0 || x + rectWidth > width || y + rectHeight > height)
      fail(
        "invalid_correction",
        `a rect must lie inside the ${width} x ${height} sheet`
      );
    return { x, y, width: rectWidth, height: rectHeight };
  }

  function splitTest(correction) {
    if (correction.rect !== undefined && correction.rect !== null) {
      const rect = correction.rect;
      if (typeof rect !== "object")
        fail("invalid_correction", "a split rect must be an object");
      const x = rect.x;
      const y = rect.y;
      const w = rect.width;
      const h = rect.height;
      if (![x, y, w, h].every((value) => Number.isInteger(value)) || w < 0 || h < 0)
        fail("invalid_correction", "a split rect needs integer x, y, width and height");
      return (index) => {
        const px = index % width;
        const py = (index - px) / width;
        return px >= x && px < x + w && py >= y && py < y + h;
      };
    }
    const axis = correction.axis;
    const at = correction.at;
    if (axis !== "x" && axis !== "y")
      fail("invalid_correction", "a split needs axis x or y with at, or a rect");
    if (!Number.isInteger(at)) fail("invalid_correction", "a split at must be an integer");
    return axis === "x"
      ? (index) => index % width < at
      : (index) => (index - (index % width)) / width < at;
  }

  function applyCorrection(correction) {
    const targets = resolveTargets(correction);
    if (correction.kind === "merge") {
      if (targets.length < 2)
        fail("invalid_correction", "a merge correction needs two proposals");
      const survivor = groups.get(targets[0]);
      const indices = [];
      const parts = new Set(survivor.parts);
      const flags = {
        manual: true,
        accepted: survivor.flags.accepted,
        ops: [...survivor.flags.ops, "merge"],
      };
      for (const label of targets) {
        const group = groups.get(label);
        for (let step = 0; step < group.indices.length; step += 1)
          indices.push(group.indices[step]);
        for (const part of group.parts) parts.add(part);
        flags.accepted = flags.accepted || group.flags.accepted;
      }
      for (const label of targets) removeGroup(groups.get(label));
      return addGroup(survivor.label, Int32Array.from(indices), [...parts].sort(), flags);
    }
    if (correction.kind === "accept") {
      for (const label of targets) {
        const group = groups.get(label);
        removeGroup(group);
        addGroup(group.label, group.indices, group.parts, {
          manual: true,
          accepted: true,
          ops: group.flags.ops,
        });
      }
      return null;
    }
    if (correction.kind === "reject") {
      for (const label of targets) {
        const group = groups.get(label);
        dropped.push({
          id: group.id,
          parts: group.parts,
          rect: group.measured.rect,
          pixels: group.measured.count,
          reason: { code: "manual_reject", detail: "rejected by an explicit correction" },
        });
        removeGroup(group);
        droppedCount += 1;
      }
      return null;
    }
    if (correction.kind === "rect") {
      if (targets.length !== 1)
        fail("invalid_correction", "a rect correction needs exactly one proposal");
      const rect = explicitRect(correction);
      const group = groups.get(targets[0]);
      const inside = [];
      for (let step = 0; step < group.indices.length; step += 1) {
        const index = group.indices[step];
        if (rectHolds(rect, index)) inside.push(index);
      }
      const keptParts = [];
      for (const part of group.parts) {
        const centre = partCentre.get(part);
        const representative = Math.floor(centre.y) * width + Math.floor(centre.x);
        if (rectHolds(rect, representative)) keptParts.push(part);
      }
      removeGroup(group);
      const flags = {
        manual: true,
        accepted: group.flags.accepted,
        rect,
        ops: [...group.flags.ops, "rect"],
      };
      if (inside.length === 0) {
        droppedCount += 1;
        dropped.push({
          id: group.id,
          parts: group.parts,
          rect,
          pixels: 0,
          reason: {
            code: "rect_empty",
            detail: "the explicit rectangle held no pixel and was not kept",
          },
        });
        return null;
      }
      return addGroup(
        group.label,
        Int32Array.from(inside),
        keptParts.length > 0 ? keptParts.sort() : group.parts,
        flags,
      );
    }
    if (targets.length !== 1)
      fail("invalid_correction", "a split correction needs exactly one proposal");
    const group = groups.get(targets[0]);
    const test = splitTest(correction);
    const inside = [];
    const outside = [];
    for (let step = 0; step < group.indices.length; step += 1) {
      const index = group.indices[step];
      (test(index) ? inside : outside).push(index);
    }
    const insideParts = [];
    const outsideParts = [];
    for (const part of group.parts) {
      const centre = partCentre.get(part);
      const representative = Math.floor(centre.y) * width + Math.floor(centre.x);
      (test(representative) ? insideParts : outsideParts).push(part);
    }
    removeGroup(group);
    const flags = {
      manual: true,
      accepted: group.flags.accepted,
      ops: [...group.flags.ops, "split"],
    };
    if (inside.length === 0 || outside.length === 0) {
      const kept = inside.length === 0 ? outside : inside;
      const keptParts = inside.length === 0 ? outsideParts : insideParts;
      dropped.push({
        id: group.id,
        parts: group.parts,
        rect: group.measured.rect,
        pixels: 0,
        reason: {
          code: "split_empty",
          detail: "one side of the split held no pixel and was not kept",
        },
      });
      return addGroup(group.label, Int32Array.from(kept), keptParts.sort(), flags);
    }
    addGroup(group.label, Int32Array.from(inside), insideParts.sort(), flags);
    return addGroup(nextGroupLabel++, Int32Array.from(outside), outsideParts.sort(), flags);
  }

  for (let component = 1; component <= components; component += 1) {
    const indices = lists[component];
    if (indices.length === 0) continue;
    const part = `c${component - 1}`;
    const box = measure(indices, width, alpha, solidByte).rect;
    partCentre.set(part, { x: box.x + (box.width - 1) / 2, y: box.y + (box.height - 1) / 2 });
    addGroup(component, indices, [part], { manual: false, accepted: false, ops: [] });
  }
  for (const correction of settings.corrections) {
    applyCorrection(correction);
    applied.push(correction.kind);
  }

  // Rebuild the label grid from the surviving groups so neighbour contacts are
  // read from the final partition, not from the provisional components.
  labels.fill(0);
  for (const group of groups.values())
    for (let step = 0; step < group.indices.length; step += 1)
      labels[group.indices[step]] = group.label;

  const contacts = new Map();
  const contact = (leftIndex, rightIndex, corner) => {
    const left = labels[leftIndex];
    const right = labels[rightIndex];
    if (left === 0 || right === 0 || left === right) return;
    const low = left < right ? left : right;
    const high = left < right ? right : left;
    const key = `${low}:${high}`;
    let pair = contacts.get(key);
    if (pair === undefined) {
      pair = { low, high, corner: false, edge: false };
      contacts.set(key, pair);
    }
    if (corner) pair.corner = true;
    else pair.edge = true;
  };
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      const index = row + x;
      if (labels[index] === 0) continue;
      if (x + 1 < width) contact(index, index + 1, false);
      if (y + 1 < height) {
        contact(index, index + width, false);
        if (x > 0) contact(index, index + width - 1, true);
        if (x + 1 < width) contact(index, index + width + 1, true);
      }
    }
  }

  const kept = [];
  for (const group of groups.values()) {
    const measured = measureIndices(group.indices, group.flags.rect);
    const belowMinArea = measured.count < settings.minArea;
    if (belowMinArea && !group.flags.accepted) {
      droppedCount += 1;
      dropped.push({
        id: group.id,
        parts: group.parts,
        rect: measured.rect,
        pixels: measured.count,
        reason: {
          code: "below_min_area",
          detail: `${measured.count} pixels is below minArea ${settings.minArea}`,
        },
      });
      continue;
    }
    kept.push({ group, measured, belowMinArea });
  }

  const cornerPartners = new Map();
  const edgePartners = new Map();
  const nearPartners = new Map();
  const partnersOf = (side, label) => {
    let list = side.get(label);
    if (list === undefined) {
      list = new Set();
      side.set(label, list);
    }
    return list;
  };
  const idOfLabel = new Map();
  for (const entry of kept) idOfLabel.set(entry.group.label, entry.group.id);
  for (const pair of contacts.values()) {
    if (pair.corner && !pair.edge) {
      if (idOfLabel.has(pair.high)) partnersOf(cornerPartners, pair.low).add(idOfLabel.get(pair.high));
      if (idOfLabel.has(pair.low)) partnersOf(cornerPartners, pair.high).add(idOfLabel.get(pair.low));
    }
    if (pair.edge) {
      if (idOfLabel.has(pair.high)) partnersOf(edgePartners, pair.low).add(idOfLabel.get(pair.high));
      if (idOfLabel.has(pair.low)) partnersOf(edgePartners, pair.high).add(idOfLabel.get(pair.low));
    }
  }
  for (let left = 0; left < kept.length; left += 1) {
    for (let right = left + 1; right < kept.length; right += 1) {
      if (!nearby(kept[left].measured.rect, kept[right].measured.rect)) continue;
      partnersOf(nearPartners, kept[left].group.label).add(kept[right].group.id);
      partnersOf(nearPartners, kept[right].group.label).add(kept[left].group.id);
    }
  }

  const proposals = [];
  for (const entry of kept) {
    const group = entry.group;
    const measured = entry.measured;
    const ambiguities = [];
    const corners = [...(cornerPartners.get(group.label) ?? new Set())].sort();
    if (corners.length > 0)
      ambiguities.push({
        code: "diagonal_contact",
        detail: "another proposal touches this one only corner to corner",
        with: corners.slice(0, 4),
      });
    const edges = [...(edgePartners.get(group.label) ?? new Set())].sort();
    if (edges.length > 0)
      ambiguities.push({
        code: "touching",
        detail: "another proposal shares an edge with this one after a correction",
        with: edges.slice(0, 4),
      });
    const near = [...(nearPartners.get(group.label) ?? new Set())]
      .filter((id) => !corners.includes(id) && !edges.includes(id))
      .sort();
    if (near.length > 0)
      ambiguities.push({
        code: "adjacent",
        detail: "another proposal's rectangle is within one pixel of this one",
        with: near.slice(0, 4),
      });
    if (measured.coverage < settings.sparseCoverage)
      ambiguities.push({
        code: "fragmented",
        detail: `ink fills ${round(measured.coverage, 3)} of the rectangle, below sparseCoverage ${settings.sparseCoverage}`,
      });
    if (measured.solid === 0)
      ambiguities.push({
        code: "faint",
        detail: "no pixel reaches solidAlpha, so the shape is antialiased fringe only",
      });
    if (
      measured.rect.x === 0 ||
      measured.rect.y === 0 ||
      measured.rect.x + measured.rect.width >= width ||
      measured.rect.y + measured.rect.height >= height
    )
      ambiguities.push({
        code: "clipped",
        detail: "the rectangle touches the sheet edge and the shape may be cut off",
      });
    if (measured.rect.width === 1 || measured.rect.height === 1)
      ambiguities.push({
        code: "hairline",
        detail: "the rectangle is one pixel wide or tall",
      });
    if (entry.belowMinArea)
      ambiguities.push({
        code: "below_min_area",
        detail: `kept by an explicit correction although ${measured.count} pixels is below minArea ${settings.minArea}`,
      });
    for (const op of group.flags.ops)
      ambiguities.push({
        code:
          op === "merge"
            ? "manual_merge"
            : op === "rect"
              ? "manual_rect"
              : "manual_split",
        detail:
          op === "merge"
            ? "assembled from several proposals by an explicit merge"
            : op === "rect"
              ? "the reported rectangle was set by an explicit correction"
              : "produced by an explicit split",
      });
    proposals.push({
      id: group.id,
      parts: group.parts,
      rect: measured.rect,
      pixels: measured.count,
      solid: measured.solid,
      coverage: round(measured.coverage, 4),
      confidence: confidenceOf(measured, settings, ambiguities, entry.belowMinArea),
      manual: group.flags.manual,
      ambiguities,
    });
  }

  const byReadingOrder = (left, right) =>
    left.rect.y - right.rect.y ||
    left.rect.x - right.rect.x ||
    left.rect.width - right.rect.width ||
    left.rect.height - right.rect.height ||
    (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
  proposals.sort(byReadingOrder);
  let regions = proposals;
  if (proposals.length > settings.maxRegions) {
    const ranked = [...proposals].sort(
      (left, right) =>
        right.pixels - left.pixels ||
        left.rect.y - right.rect.y ||
        left.rect.x - right.rect.x ||
        (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
    );
    regions = ranked.slice(0, settings.maxRegions).sort(byReadingOrder);
    for (const extra of ranked.slice(settings.maxRegions)) {
      droppedCount += 1;
      dropped.push({
        id: extra.id,
        parts: extra.parts,
        rect: extra.rect,
        pixels: extra.pixels,
        reason: {
          code: "region_limit",
          detail: `kept the ${settings.maxRegions} largest proposals only`,
        },
      });
    }
  }
  const sortedDropped = dropped
    .slice()
    .sort(
      (left, right) =>
        right.pixels - left.pixels ||
        left.rect.y - right.rect.y ||
        left.rect.x - right.rect.x ||
        (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
    );
  const dropLimit = ATLAS_SEGMENTATION_LIMITS.maxDropped;
  return {
    format: ATLAS_SEGMENTATION_FORMAT,
    version: ATLAS_SEGMENTATION_VERSION,
    width,
    height,
    settings: {
      alphaCutoff: settings.alphaCutoff,
      solidAlpha: settings.solidAlpha,
      connectivity: settings.connectivity,
      minArea: settings.minArea,
      sparseCoverage: settings.sparseCoverage,
      maxRegions: settings.maxRegions,
      maxPixels: settings.maxPixels,
    },
    regions,
    dropped: sortedDropped.slice(0, dropLimit),
    droppedTruncated: sortedDropped.length > dropLimit,
    stats: {
      pixels: area,
      foreground,
      partial,
      background: area - foreground,
      components,
      kept: regions.length,
      dropped: droppedCount,
      corrections: applied.length,
    },
  };
}

/**
 * Merge whole proposals without re-reading pixels.
 *
 * The arithmetic path for a caller that already holds a result and only needs
 * the union rectangle, the summed coverage and a lowered confidence. The union
 * rectangle is not retightened, so pass a `merge` correction to
 * {@link segmentAlpha} when pixel-accurate geometry matters.
 *
 * @param {{regions: object[], settings?: object}} segmentation Result of `segmentAlpha`.
 * @param {string[]} ids Two or more proposal ids.
 * @returns {object} The merged proposal.
 */
export function mergeProposals(segmentation, ids) {
  if (segmentation === null || typeof segmentation !== "object" || !Array.isArray(segmentation.regions))
    fail("invalid_image", "a segmentation result with regions is required");
  if (!Array.isArray(ids) || ids.length < 2)
    fail("invalid_correction", "a merge needs two proposal ids");
  const found = [];
  for (const id of ids) {
    const region = segmentation.regions.find((entry) => entry.id === id);
    if (region === undefined) fail("unknown_region", `no proposal has id ${id}`);
    found.push(region);
  }
  const minX = Math.min(...found.map((region) => region.rect.x));
  const minY = Math.min(...found.map((region) => region.rect.y));
  const maxX = Math.max(...found.map((region) => region.rect.x + region.rect.width));
  const maxY = Math.max(...found.map((region) => region.rect.y + region.rect.height));
  const rect = { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  const pixels = found.reduce((sum, region) => sum + region.pixels, 0);
  const solid = found.reduce((sum, region) => sum + region.solid, 0);
  const parts = [...new Set(found.flatMap((region) => region.parts))].sort();
  const ambiguities = found.flatMap((region) => region.ambiguities);
  ambiguities.push({
    code: "manual_merge",
    detail: "assembled from several proposals by an explicit merge",
  });
  const measured = {
    rect,
    count: pixels,
    solid,
    coverage: pixels / (rect.width * rect.height),
    signature: 0,
  };
  const settings = {
    minArea: segmentation.settings?.minArea ?? DEFAULTS.minArea,
    sparseCoverage: segmentation.settings?.sparseCoverage ?? DEFAULTS.sparseCoverage,
  };
  return {
    id: proposalId(measured, parts),
    parts,
    rect,
    pixels,
    solid,
    coverage: round(measured.coverage, 4),
    confidence: confidenceOf(measured, settings, ambiguities, false),
    manual: true,
    ambiguities,
  };
}

/**
 * Split one proposal along a pixel line or rectangle.
 *
 * The pixel path needs the decoded sheet again: a rectangle alone cannot say
 * which side of a cut holds which ink. Both sides come back in the proposal
 * shape, an empty side is omitted, and the merged parts follow the bbox centre
 * of the component they came from, so a part the cut crosses is listed once.
 *
 * @param {object} pixels The same decoded pixels `segmentAlpha` received.
 * @param {{regions: object[], settings?: object}} segmentation Result to split.
 * @param {string} id Proposal id to split.
 * @param {{axis: "x"|"y", at: number} | {rect: {x: number, y: number, width: number, height: number}}} line Cut description.
 * @returns {object[]} One or two proposals.
 */
export function splitProposal(pixels, segmentation, id, line) {
  if (segmentation === null || typeof segmentation !== "object" || !Array.isArray(segmentation.regions))
    fail("invalid_image", "a segmentation result with regions is required");
  const region = segmentation.regions.find((entry) => entry.id === id);
  if (region === undefined) fail("unknown_region", `no proposal has id ${id}`);
  const settings = segmentation.settings ?? {};
  const result = segmentAlpha(pixels, {
    alphaCutoff: settings.alphaCutoff ?? DEFAULTS.alphaCutoff,
    solidAlpha: settings.solidAlpha ?? DEFAULTS.solidAlpha,
    connectivity: settings.connectivity ?? DEFAULTS.connectivity,
    minArea: 1,
    sparseCoverage: settings.sparseCoverage ?? DEFAULTS.sparseCoverage,
    maxRegions: settings.maxRegions ?? DEFAULTS.maxRegions,
    maxPixels: settings.maxPixels ?? DEFAULTS.maxPixels,
    // A merged proposal has to be rebuilt before it can be cut, because the
    // fresh call sees its parts as separate components again.
    corrections:
      region.parts.length > 1
        ? [
            { kind: "merge", parts: region.parts },
            { kind: "split", parts: region.parts, ...line },
          ]
        : [{ kind: "split", parts: region.parts, ...line }],
  });
  return result.regions.filter((entry) => entry.manual);
}
