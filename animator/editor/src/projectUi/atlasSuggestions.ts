// Alpha region suggestions for the texture atlas viewer.
//
// This module is the editor's typed adapter over the shared segmentation in
// `animator/mcp/atlas-segmentation.mjs`, the one implementation the standalone
// MCP server and the browser bundle both link. It reads already-decoded texels
// and returns proposals, drops and counts; it never decodes an image, infers a
// pose, binds an attachment or mutates a document, lock or revision.
//
// Everything is a pure function of the texels and an explicit correction list,
// so the viewer previews exactly what a later apply would create: a merge, a
// split, a rejection or a re-bounded rectangle is one declarative correction,
// and re-running the same inputs gives the same proposal ids in the same order.

import {
  ATLAS_SEGMENTATION_FORMAT,
  ATLAS_SEGMENTATION_LIMITS,
  ATLAS_SEGMENTATION_VERSION,
  segmentAlpha,
} from "../../../mcp/atlas-segmentation.mjs";

/** One source-pixel rectangle, top-left origin, as a region attachment stores it. */
export type SuggestionRect = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};

/** One reason a proposal is not a perfect region. */
export type SuggestionAmbiguity = {
  readonly code: string;
  readonly detail: string;
  readonly with?: string;
};

/** One proposed region, in the shape the shared segmentation reports. */
export type SuggestionRegion = {
  readonly id: string;
  readonly parts: readonly string[];
  readonly rect: SuggestionRect;
  readonly pixels: number;
  readonly solid: number;
  readonly coverage: number;
  readonly confidence: number;
  readonly manual: boolean;
  readonly ambiguities: readonly SuggestionAmbiguity[];
};

/** One component the segmentation filtered out, kept for an explicit accept. */
export type SuggestionDrop = {
  readonly id: string;
  readonly parts: readonly string[];
  readonly rect: SuggestionRect;
  readonly pixels: number;
  readonly reason: { readonly code: string; readonly detail: string };
};

export type SuggestionStats = {
  readonly pixels: number;
  readonly foreground: number;
  readonly partial: number;
  readonly background: number;
  readonly components: number;
  readonly kept: number;
  readonly dropped: number;
  readonly corrections: number;
};

export type SuggestionSettings = {
  readonly alphaCutoff: number;
  readonly solidAlpha: number;
  readonly connectivity: number;
  readonly minArea: number;
  readonly sparseCoverage: number;
  readonly maxRegions: number;
  readonly maxPixels: number;
};

/** One segmentation result, plain JSON with no typed array left in it. */
export type SuggestionResult = {
  readonly format: string;
  readonly version: number;
  readonly width: number;
  readonly height: number;
  readonly settings: SuggestionSettings;
  readonly regions: readonly SuggestionRegion[];
  readonly dropped: readonly SuggestionDrop[];
  readonly droppedTruncated: boolean;
  readonly stats: SuggestionStats;
};

/** Decoded straight RGBA rows, the shape the viewer already holds. */
export type SuggestionPixels = {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
};

/**
 * One declarative correction, applied in order to a working copy of the label
 * grid. `ids` addresses a proposal in the state at that point, so a caller
 * appends corrections instead of editing a proposal in place.
 */
export type SuggestionCorrection =
  | { readonly kind: "merge"; readonly ids: readonly string[] }
  | {
      readonly kind: "split";
      readonly ids: readonly string[];
      readonly axis: "x" | "y";
      readonly at: number;
    }
  | {
      readonly kind: "split" | "rect";
      readonly ids: readonly string[];
      readonly rect: SuggestionRect;
    }
  | { readonly kind: "accept" | "reject"; readonly ids: readonly string[] };

/** Hard bounds the shared module documents, re-exported for the viewer. */
export const SUGGESTION_LIMITS = Object.freeze({
  maxDimension: ATLAS_SEGMENTATION_LIMITS.maxDimension,
  maxPixels: ATLAS_SEGMENTATION_LIMITS.maxPixels,
  maxRegions: ATLAS_SEGMENTATION_LIMITS.maxRegions,
  maxCorrections: ATLAS_SEGMENTATION_LIMITS.maxCorrections,
  maxDropped: ATLAS_SEGMENTATION_LIMITS.maxDropped,
});

/** One stable segmentation refusal, with the shared module's own code. */
export class AtlasSuggestionError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "AtlasSuggestionError";
    this.code = code;
  }
}

function fail(code: string, message: string): never {
  throw new AtlasSuggestionError(code, message);
}

/**
 * Segment one decoded sheet into proposals.
 *
 * Bounds are checked before the shared call allocates anything, and a refusal
 * from the shared module keeps its own code. The correction list is bounded
 * too, so one call cannot grow past the documented correction budget.
 */
export function suggestRegions(
  pixels: SuggestionPixels,
  corrections: readonly SuggestionCorrection[] = [],
): SuggestionResult {
  const { width, height, data } = pixels;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1
  )
    fail("invalid_image", "the sheet needs positive integer dimensions");
  if (width > SUGGESTION_LIMITS.maxDimension || height > SUGGESTION_LIMITS.maxDimension)
    fail(
      "invalid_image",
      `the sheet exceeds ${SUGGESTION_LIMITS.maxDimension} pixels per axis`,
    );
  if (width * height > SUGGESTION_LIMITS.maxPixels)
    fail("invalid_image", `the sheet exceeds ${SUGGESTION_LIMITS.maxPixels} pixels`);
  if (!data || data.length < width * height * 4)
    fail("invalid_image", "the decoded texels are shorter than the sheet");
  if (corrections.length > SUGGESTION_LIMITS.maxCorrections)
    fail(
      "too_many_corrections",
      `at most ${SUGGESTION_LIMITS.maxCorrections} corrections per sheet`,
    );
  try {
    const result = segmentAlpha(
      { width, height, data, stride: 4, alphaOffset: 3 },
      { corrections: [...corrections] },
    ) as unknown as SuggestionResult;
    if (
      result.format !== ATLAS_SEGMENTATION_FORMAT ||
      result.version !== ATLAS_SEGMENTATION_VERSION
    )
      fail("invalid_result", "the segmentation result has an unknown format");
    return result;
  } catch (failure) {
    const code =
      failure instanceof Error && "code" in failure
        ? String((failure as { code: unknown }).code)
        : "segmentation_failed";
    const message = failure instanceof Error ? failure.message : String(failure);
    throw new AtlasSuggestionError(code, message);
  }
}

/** How many proposals the result keeps, filters out and corrected. */
export function suggestionCounts(result: SuggestionResult | null) {
  const stats = result?.stats;
  return {
    kept: result?.regions.length ?? 0,
    filtered: stats?.dropped ?? 0,
    truncated: result?.droppedTruncated ?? false,
    corrections: stats?.corrections ?? 0,
    foreground: stats?.foreground ?? 0,
  };
}

/** Whether two explicit rectangles name the same page pixels. */
export function sameRect(left: SuggestionRect, right: SuggestionRect) {
  return (
    left.x === right.x &&
    left.y === right.y &&
    left.width === right.width &&
    left.height === right.height
  );
}

/** Smallest rectangle holding every one of some proposals. */
export function unionRect(regions: readonly SuggestionRegion[]): SuggestionRect | null {
  if (!regions.length) return null;
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const region of regions) {
    left = Math.min(left, region.rect.x);
    top = Math.min(top, region.rect.y);
    right = Math.max(right, region.rect.x + region.rect.width);
    bottom = Math.max(bottom, region.rect.y + region.rect.height);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * Record asset ids for accepted regions saved as unplaced declarations.
 *
 * A declaration lives in the atlas record, not in a slot, so its id names the
 * page asset and the proposal index and is suffixed past anything the caller
 * says is already taken. Nothing is bound to a skin, slot or attachment.
 */
export function suggestionDeclarationIds(
  asset: string,
  count: number,
  taken: ReadonlySet<string> = new Set(),
): string[] {
  const used = new Set(taken);
  const ids: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const base = `${asset}.region_${index + 1}`;
    let candidate = base;
    let suffix = 2;
    while (used.has(candidate)) {
      candidate = `${base}.${suffix}`;
      suffix += 1;
    }
    used.add(candidate);
    ids.push(candidate);
  }
  return ids;
}

/**
 * Attachment ids for a batch of new regions.
 *
 * Ids are minted from the target slot, the page asset and the proposal index,
 * then suffixed past anything the document already holds, so an apply never
 * renames, updates or unlocks an existing attachment.
 */
export function suggestionAttachmentIds(
  slot: string,
  asset: string,
  count: number,
  taken: ReadonlySet<string>,
): string[] {
  const used = new Set(taken);
  const ids: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const base = `${slot}.${asset}.region_${index + 1}`;
    let candidate = base;
    let suffix = 2;
    while (used.has(candidate)) {
      candidate = `${base}.${suffix}`;
      suffix += 1;
    }
    used.add(candidate);
    ids.push(candidate);
  }
  return ids;
}
