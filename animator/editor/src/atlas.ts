// Texture atlas planning.
//
// Regions are placed with a deterministic shelf pack: inputs are ordered by
// height, width and then asset id, so the same images always produce the same
// coordinates regardless of load order. Each asset keeps its own identity in
// the metadata; file names are never used to tell two assets apart.
//
// This module is free of DOM and project-document imports. It reads only
// `{ id, width, height }` rows and never changes a document.

/** Longest allowed atlas side, matching the per-image header limit. */
export const ATLAS_MAX_DIMENSION = 8192;
/** Largest allowed atlas pixel count; a 4096 × 4096 sheet exactly fits. */
export const ATLAS_MAX_PIXELS = 16777216;
/** Most images one atlas may hold. */
export const ATLAS_MAX_ASSETS = 512;
/** Transparent gutter on every side of every region, in pixels. */
export const ATLAS_PADDING = 1;
const WIDTH_STEP = 64;

export type AtlasItem = {
  readonly id: string;
  readonly width: number;
  readonly height: number;
};

export type AtlasRegion = {
  readonly asset: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};

export type AtlasPlan = {
  readonly width: number;
  readonly height: number;
  readonly padding: number;
  /** Sorted by asset id, independent of where each region was placed. */
  readonly regions: readonly AtlasRegion[];
};

export type AtlasIssueCode =
  | "empty"
  | "duplicate_asset"
  | "invalid_dimension"
  | "asset_too_large"
  | "too_many_assets"
  | "missing_image"
  | "too_large";

export type AtlasIssue = {
  readonly code: AtlasIssueCode;
  readonly asset?: string;
  /** Actionable sentence; the UI shows it unchanged. */
  readonly detail: string;
};

export class AtlasError extends Error {
  readonly issues: readonly AtlasIssue[];
  constructor(issues: readonly AtlasIssue[]) {
    super(
      issues.length === 1
        ? issues[0].detail
        : `Cannot pack a texture atlas: ${issues
            .map((issue) => issue.detail)
            .join(" ")}`,
    );
    this.name = "AtlasError";
    this.issues = issues;
  }
}

export type AtlasMetadata = {
  readonly format: "avengine.texture-atlas";
  readonly version: 1;
  readonly image: string;
  readonly size: { readonly width: number; readonly height: number };
  readonly padding: number;
  readonly regions: readonly {
    readonly asset: string;
    readonly path: string | null;
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
    readonly source: { readonly width: number; readonly height: number };
  }[];
};

type Placed = AtlasRegion;

function validDimension(value: number) {
  return Number.isInteger(value) && value > 0;
}

/**
 * Deterministic shelf packing for one candidate atlas width. Cells include the
 * transparent gutter, so a region's coordinates never touch a neighbour.
 */
function attempt(
  items: readonly AtlasItem[],
  width: number,
  padding: number,
): { height: number; placed: Placed[] } | null {
  let x = 0;
  let y = 0;
  let rowHeight = 0;
  const placed: Placed[] = [];
  for (const item of items) {
    const cellWidth = item.width + padding * 2;
    const cellHeight = item.height + padding * 2;
    if (cellWidth > width) return null;
    if (x + cellWidth > width) {
      y += rowHeight;
      x = 0;
      rowHeight = 0;
    }
    placed.push({
      asset: item.id,
      x: x + padding,
      y: y + padding,
      width: item.width,
      height: item.height,
    });
    x += cellWidth;
    rowHeight = Math.max(rowHeight, cellHeight);
  }
  return { height: y + rowHeight, placed };
}

/**
 * Plan a packed atlas or throw an `AtlasError` whose details say what to do.
 * The returned regions are sorted by asset id; placement order is internal.
 */
export function planAtlas(
  items: readonly AtlasItem[],
  options: {
    readonly maxDimension?: number;
    readonly maxPixels?: number;
    readonly maxAssets?: number;
    readonly padding?: number;
  } = {},
): AtlasPlan {
  const maxDimension = options.maxDimension ?? ATLAS_MAX_DIMENSION;
  const maxPixels = options.maxPixels ?? ATLAS_MAX_PIXELS;
  const maxAssets = options.maxAssets ?? ATLAS_MAX_ASSETS;
  const padding = options.padding ?? ATLAS_PADDING;
  const issues: AtlasIssue[] = [];
  if (items.length === 0)
    issues.push({
      code: "empty",
      detail: "This project has no bound or declared images to pack.",
    });
  if (items.length > maxAssets)
    issues.push({
      code: "too_many_assets",
      detail: `${items.length} images exceed the ${maxAssets} image atlas limit; pack fewer images.`,
    });
  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item.id))
      issues.push({
        code: "duplicate_asset",
        asset: item.id,
        detail: `${item.id} appears twice; asset ids must be unique.`,
      });
    seen.add(item.id);
    if (!validDimension(item.width) || !validDimension(item.height)) {
      issues.push({
        code: "invalid_dimension",
        asset: item.id,
        detail: `${item.id} has an invalid image size; replace the image and try again.`,
      });
      continue;
    }
    if (
      item.width + padding * 2 > maxDimension ||
      item.height + padding * 2 > maxDimension
    )
      issues.push({
        code: "asset_too_large",
        asset: item.id,
        detail: `${item.id} is ${item.width}×${item.height}; an atlas side is limited to ${maxDimension} px, so replace it with a smaller image.`,
      });
  }
  if (issues.length) throw new AtlasError(issues);

  const ordered = [...items].sort(
    (a, b) =>
      b.height - a.height ||
      b.width - a.width ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  const smallestWidth = Math.max(
    ...ordered.map((item) => item.width + padding * 2),
  );
  const start = Math.ceil(smallestWidth / WIDTH_STEP) * WIDTH_STEP;
  let best:
    | { width: number; height: number; placed: Placed[] }
    | undefined;
  for (let width = start; width <= maxDimension; width += WIDTH_STEP) {
    const packed = attempt(ordered, width, padding);
    if (!packed || packed.height > maxDimension) continue;
    if (
      !best ||
      packed.height * width < best.height * best.width ||
      (packed.height * width === best.height * best.width && width < best.width)
    )
      best = { width, height: packed.height, placed: packed.placed };
  }
  if (!best)
    throw new AtlasError([
      {
        code: "too_large",
        detail: `The ${items.length} images cannot fit a ${maxDimension} px atlas; remove or shrink some textures and try again.`,
      },
    ]);
  if (best.width * best.height > maxPixels)
    throw new AtlasError([
      {
        code: "too_large",
        detail: `The smallest layout is ${best.width}×${best.height} (${best.width * best.height} pixels), above the ${maxPixels} pixel atlas limit; remove or shrink some textures and try again.`,
      },
    ]);
  return {
    width: best.width,
    height: best.height,
    padding,
    regions: best.placed
      .sort((a, b) => (a.asset < b.asset ? -1 : a.asset > b.asset ? 1 : 0)),
  };
}

/** Machine-readable region map; `image` is the downloaded sheet's file name. */
export function atlasMetadata(
  plan: AtlasPlan,
  image: string,
  paths: Readonly<Record<string, string>> = {},
): AtlasMetadata {
  return {
    format: "avengine.texture-atlas",
    version: 1,
    image,
    size: { width: plan.width, height: plan.height },
    padding: plan.padding,
    regions: plan.regions.map((region) => ({
      asset: region.asset,
      path: paths[region.asset] ?? null,
      x: region.x,
      y: region.y,
      width: region.width,
      height: region.height,
      source: { width: region.width, height: region.height },
    })),
  };
}

export function atlasJson(
  plan: AtlasPlan,
  image: string,
  paths: Readonly<Record<string, string>> = {},
): string {
  return JSON.stringify(atlasMetadata(plan, image, paths), null, 2) + "\n";
}
