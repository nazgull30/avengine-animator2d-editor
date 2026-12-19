// Region authoring for the texture atlas viewer: the geometry of drawing and
// adjusting a rectangle, the validation of a packed sheet record and the
// document commands one drawing, adjustment, crop, rename or import produces.
//
// Everything here is pure. No DOM, no React, no WASM: the viewer supplies the
// page size, the attachments it already holds and the pointer positions, and
// this module answers with rectangles, refusals or typed commands. Validation
// mirrors the schema crate's record rules field for field, so a record this
// module accepts is the record the document store accepts, and a refusal is
// reported before anything is written.
//
// Trim and rotation are never resolved here: a record keeps its `trim`,
// `rotated` and `pivot` members, and `import_atlas_metadata` resolves them into
// the attachment's region, size and pivot on the Rust side. A rectangle that is
// only moved or resized keeps the attachment's rotation because the command
// never rewrites the pivot unless the caller asks for one.

import type {
  AtlasMetadata,
  AtlasPlacement,
  AtlasRegion,
  AtlasRegionRecord,
  AtlasCommand,
  CreateImageAttachmentCommand,
  CropImageAttachmentRegionCommand,
  ImportAtlasMetadataCommand,
  RenameAssetCommand,
  SetImageAttachmentRegionCommand,
} from "../session/commands";
import type { AssetId, AttachmentId, Pivot, SkinId, SlotId, Vec2 } from "../session/types";

/** Record format the schema reader accepts. */
export const ATLAS_FORMAT = "avengine.texture-atlas";
/** Oldest accepted record version. */
export const ATLAS_MIN_VERSION = 1;
/** Newest accepted record version. */
export const ATLAS_VERSION = 2;
/** Largest accepted sheet side in pixels. */
export const ATLAS_MAX_DIMENSION = 8192;
/** Largest accepted sheet area in pixels. */
export const ATLAS_MAX_PIXELS = 16_777_216;
/** Largest accepted number of regions per sheet. */
export const ATLAS_MAX_REGIONS = 512;
/** Largest accepted transparent gutter per side. */
export const ATLAS_MAX_PADDING = 64;
/** Smallest rectangle the drawing and adjustment gestures produce. */
export const MIN_REGION_PX = 1;

export type Rect = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};

export type PageSize = { readonly width: number; readonly height: number };

/** Which part of a rectangle a drag moves: a corner, an edge or the body. */
export type RegionHandle =
  | "nw"
  | "n"
  | "ne"
  | "e"
  | "se"
  | "s"
  | "sw"
  | "w"
  | "move";

export const REGION_HANDLES: readonly RegionHandle[] = [
  "nw",
  "n",
  "ne",
  "e",
  "se",
  "s",
  "sw",
  "w",
];

/**
 * One refusal or remark about a record or a region.
 *
 * `code` is the schema reader's stable code where the rule has one, so the
 * panel localizes by code and never rewords the store's own explanation.
 */
export type AuthoringIssue = {
  readonly code: string;
  /** Region index in `regions`, or null for a record-level issue. */
  readonly region: number | null;
  readonly asset: string | null;
  /** The schema reader's English explanation, shown verbatim as a detail. */
  readonly message: string;
};

/** What one region row of an import does to the document. */
export type ImportRowStatus = "create" | "update" | "unplaced" | "invalid";

export type ImportRow = {
  readonly index: number;
  readonly asset: string;
  readonly path: string | null;
  /** The packed cell; the part of the sheet this asset occupies, or null
   * for an explicit unplaced declaration that names no cell. */
  readonly cell: Rect | null;
  /** The opaque part of the cell when the record trims, else null. */
  readonly trim: Rect | null;
  /** Quarter turns the record applies while packing, in degrees. */
  readonly rotated: number;
  /** Attachment id this row creates or updates. */
  readonly attachment: string;
  readonly name: string;
  readonly status: ImportRowStatus;
  readonly reason: string | null;
};

export type ImportPlan = {
  readonly rows: readonly ImportRow[];
  readonly placements: readonly AtlasPlacement[];
  /** Declarations the record names without a placement or a cell. */
  readonly unplaced: number;
  /** True when every row is valid, so the import may be applied. */
  readonly ready: boolean;
};

export type ExistingAttachment = {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly asset: string;
};

export type ImportTarget = {
  readonly sheet: AssetId;
  readonly sheetPath: string | null;
  readonly skin: SkinId;
  readonly slot: SlotId;
  /** Attachments already in the target slot, across the target skin. */
  readonly attachments: readonly ExistingAttachment[];
  /** Attachment ids the document protects; an update to one is refused. */
  readonly locked?: readonly string[];
  /** Texture asset ids the document protects; placing any is refused. */
  readonly lockedAssets?: readonly string[];
};

function isInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The v1 identifier grammar the document store enforces: `[A-Za-z_][\w.:-]{0,127}`. */
export function isIdentifier(value: string) {
  if (!value || value.length > 128) return false;
  if (!/^[A-Za-z_]/.test(value)) return false;
  return /^[A-Za-z_][A-Za-z0-9_.:-]*$/.test(value);
}

function rectOf(value: unknown): Rect | null {
  if (!isRecord(value)) return null;
  const { x, y, width, height } = value;
  if (!isInteger(x) || !isInteger(y) || !isInteger(width) || !isInteger(height))
    return null;
  return { x, y, width, height };
}

/** Whether a rectangle has a positive extent and stays inside a page. */
export function rectInside(rect: Rect, size: PageSize) {
  return (
    rect.width >= 1 &&
    rect.height >= 1 &&
    rect.x >= 0 &&
    rect.y >= 0 &&
    rect.x + rect.width <= size.width &&
    rect.y + rect.height <= size.height
  );
}

/** Normalize a drag between two page-pixel points into a whole-pixel rectangle. */
export function rectFromPoints(
  a: { x: number; y: number },
  b: { x: number; y: number },
  size: PageSize,
  min = MIN_REGION_PX,
): Rect | null {
  const left = Math.min(a.x, b.x);
  const top = Math.min(a.y, b.y);
  const right = Math.max(a.x, b.x);
  const bottom = Math.max(a.y, b.y);
  const x = Math.max(0, Math.min(Math.round(left), size.width - min));
  const y = Math.max(0, Math.min(Math.round(top), size.height - min));
  const width = Math.max(
    min,
    Math.min(Math.round(right) - x, size.width - x),
  );
  const height = Math.max(
    min,
    Math.min(Math.round(bottom) - y, size.height - y),
  );
  if (width < min || height < min) return null;
  return { x, y, width, height };
}

/** Move a rectangle by whole pixels, keeping it inside the page. */
export function moveRegion(rect: Rect, dx: number, dy: number, size: PageSize): Rect {
  return {
    x: Math.max(0, Math.min(rect.x + Math.round(dx), size.width - rect.width)),
    y: Math.max(0, Math.min(rect.y + Math.round(dy), size.height - rect.height)),
    width: rect.width,
    height: rect.height,
  };
}

/**
 * Drag one handle by whole pixels. A corner moves both edges, an edge moves
 * one, and the opposite edge stays put, so the rectangle never jumps. The
 * result stays inside the page and never falls below `min` on either side.
 */
export function resizeRegion(
  rect: Rect,
  handle: RegionHandle,
  dx: number,
  dy: number,
  size: PageSize,
  min = MIN_REGION_PX,
): Rect {
  if (handle === "move") return moveRegion(rect, dx, dy, size);
  let left = rect.x;
  let top = rect.y;
  let right = rect.x + rect.width;
  let bottom = rect.y + rect.height;
  const stepX = Math.round(dx);
  const stepY = Math.round(dy);
  if (handle.includes("w")) left = left + stepX;
  if (handle.includes("e")) right = right + stepX;
  if (handle.includes("n")) top = top + stepY;
  if (handle.includes("s")) bottom = bottom + stepY;
  left = Math.max(0, Math.min(left, right - min));
  top = Math.max(0, Math.min(top, bottom - min));
  right = Math.min(size.width, Math.max(right, left + min));
  bottom = Math.min(size.height, Math.max(bottom, top + min));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** Handle anchor points in page pixels, for painting and for hit testing. */
export function handlePoints(rect: Rect) {
  const x = rect.x;
  const y = rect.y;
  const right = rect.x + rect.width;
  const bottom = rect.y + rect.height;
  const midX = x + rect.width / 2;
  const midY = y + rect.height / 2;
  return [
    { handle: "nw" as RegionHandle, x, y },
    { handle: "n" as RegionHandle, x: midX, y },
    { handle: "ne" as RegionHandle, x: right, y },
    { handle: "e" as RegionHandle, x: right, y: midY },
    { handle: "se" as RegionHandle, x: right, y: bottom },
    { handle: "s" as RegionHandle, x: midX, y: bottom },
    { handle: "sw" as RegionHandle, x, y: bottom },
    { handle: "w" as RegionHandle, x, y: midY },
  ];
}

/**
 * Which handle a page-pixel point grabs. Corners win over edges and edges over
 * the body, so a small rectangle still resizes from a corner.
 */
export function hitRegion(
  rect: Rect,
  point: { x: number; y: number },
  tolerance: number,
): RegionHandle | null {
  const candidates = handlePoints(rect).filter(
    (handle) =>
      Math.abs(handle.x - point.x) <= tolerance &&
      Math.abs(handle.y - point.y) <= tolerance,
  );
  const corner = candidates.find((handle) => handle.handle.length === 2);
  if (corner) return corner.handle;
  if (candidates.length) return candidates[0].handle;
  const inside =
    point.x >= rect.x &&
    point.y >= rect.y &&
    point.x <= rect.x + rect.width &&
    point.y <= rect.y + rect.height;
  return inside ? "move" : null;
}

/** One page-pixel rectangle as the `[x, y, width, height]` the store reads. */
export function regionOf(rect: Rect): AtlasRegion {
  return [rect.x, rect.y, rect.width, rect.height];
}

/** Parse a rectangle back out of a stored region. */
export function rectOfRegion(region: readonly number[]): Rect {
  return { x: region[0], y: region[1], width: region[2], height: region[3] };
}

/**
 * Split a page rectangle into a draft plus everything wrong with it. The
 * drawing gesture uses this for the inline preview, so the Apply control is
 * disabled exactly when the store would refuse the rectangle.
 */
export function rectProblem(
  rect: Rect,
  size: PageSize,
): "empty" | "outside" | null {
  if (!rectInside(rect, size)) {
    if (rect.width < 1 || rect.height < 1) return "empty";
    return "outside";
  }
  return null;
}

/**
 * Read and validate one packed sheet record.
 *
 * The record is parsed losslessly: `trim`, `rotated`, `pivot`, `source`,
 * `assets` and any member a newer version adds stay in the object that is sent
 * back to the store, so importing a sheet never silently drops them.
 */
export function parseAtlasMetadata(text: string): {
  metadata: AtlasMetadata | null;
  issues: readonly AuthoringIssue[];
} {
  const issues: AuthoringIssue[] = [];
  const fail = (code: string, message: string) => {
    issues.push({ code, region: null, asset: null, message });
    return { metadata: null, issues };
  };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return fail(
      "invalid_json",
      `The file is not JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!isRecord(parsed))
    return fail("invalid_record", "The record must be a JSON object.");
  const format = parsed.format;
  if (format !== ATLAS_FORMAT)
    return fail(
      "invalid_record",
      `format must be ${ATLAS_FORMAT}, got ${String(format)}`,
    );
  const version = parsed.version;
  if (!isInteger(version) || version < ATLAS_MIN_VERSION)
    return fail(
      "invalid_record",
      `version must be at least ${ATLAS_MIN_VERSION}`,
    );
  if (version > ATLAS_VERSION)
    return fail(
      "unsupported_version",
      `version ${version} is newer than the supported ${ATLAS_VERSION}`,
    );
  const image = parsed.image;
  if (typeof image !== "string" || !image)
    return fail("invalid_record", "image must name the sheet file");
  const sheet = isRecord(parsed.size)
    ? rectOf({
        x: 0,
        y: 0,
        width: parsed.size.width,
        height: parsed.size.height,
      })
    : null;
  if (
    !sheet ||
    sheet.width < 1 ||
    sheet.height < 1 ||
    sheet.width > ATLAS_MAX_DIMENSION ||
    sheet.height > ATLAS_MAX_DIMENSION
  )
    return fail(
      "invalid_record",
      `size must be a 1..=${ATLAS_MAX_DIMENSION} pixel page, got ${JSON.stringify(parsed.size)}`,
    );
  if (sheet.width * sheet.height > ATLAS_MAX_PIXELS)
    return fail(
      "invalid_record",
      `sheet ${sheet.width}x${sheet.height} is above the ${ATLAS_MAX_PIXELS} pixel bound`,
    );
  const padding = parsed.padding ?? 1;
  if (!isInteger(padding) || padding < 0 || padding > ATLAS_MAX_PADDING)
    return fail("invalid_record", `padding must be at most ${ATLAS_MAX_PADDING}`);
  const regions = parsed.regions;
  if (!Array.isArray(regions))
    return fail("invalid_record", "regions must be an array");
  if (regions.length > ATLAS_MAX_REGIONS)
    return fail(
      "too_many_regions",
      `${regions.length} regions are above the ${ATLAS_MAX_REGIONS} region bound`,
    );
  const seen = new Set<string>();
  regions.forEach((entry, index) => {
    if (!isRecord(entry)) {
      issues.push({
        code: "invalid_record",
        region: index,
        asset: null,
        message: "region must be an object",
      });
      return;
    }
    const asset = entry.asset;
    const label = `region ${index} (${String(asset)})`;
    if (typeof asset !== "string" || !isIdentifier(asset)) {
      issues.push({
        code: "invalid_record",
        region: index,
        asset: typeof asset === "string" ? asset : null,
        message: `${label}: asset must match the document asset id grammar`,
      });
      return;
    }
    if (seen.has(asset)) issues.push({
      code: "duplicate_asset",
      region: index,
      asset,
      message: `${asset} is declared twice; one asset is one region per sheet`,
    });
    seen.add(asset);
    const cell = rectOf(entry);
    if (!cell || cell.width < 1 || cell.height < 1) {
      issues.push({
        code: "invalid_record",
        region: index,
        asset,
        message: `${label}: cell must be whole pixels with a positive extent`,
      });
      return;
    }
    if (
      cell.x + cell.width > sheet.width ||
      cell.y + cell.height > sheet.height
    ) {
      issues.push({
        code: "region_out_of_bounds",
        region: index,
        asset,
        message: `${label}: cell ${cell.x}:${cell.y} ${cell.width}x${cell.height} leaves the ${sheet.width}x${sheet.height} sheet`,
      });
      return;
    }
    const source = isRecord(entry.source) ? rectOf({
      x: 0,
      y: 0,
      width: entry.source.width,
      height: entry.source.height,
    }) : null;
    if (entry.source !== undefined && (!source || source.width < 1 || source.height < 1))
      issues.push({
        code: "invalid_record",
        region: index,
        asset,
        message: `${label}: source must be a positive pixel size`,
      });
    const resolved = source ?? { x: 0, y: 0, width: cell.width, height: cell.height };
    const turns = entry.rotated ?? 0;
    if (!isInteger(turns) || ![0, 90, 180, 270].includes(turns)) {
      issues.push({
        code: "invalid_record",
        region: index,
        asset,
        message: `${label}: rotated must be one of 0, 90, 180, 270, got ${String(turns)}`,
      });
      return;
    }
    if (turns !== 0) {
      const expected =
        turns === 180
          ? resolved
          : { x: 0, y: 0, width: resolved.height, height: resolved.width };
      if (cell.width !== expected.width || cell.height !== expected.height)
        issues.push({
          code: "rotated_dimensions",
          region: index,
          asset,
          message: `${label}: rotated ${turns} but the ${cell.width}x${cell.height} cell does not match the ${expected.width}x${expected.height} rotated source`,
        });
    }
    if (entry.trim !== undefined) {
      const trim = rectOf(entry.trim);
      if (!trim || trim.width < 1 || trim.height < 1)
        issues.push({
          code: "invalid_record",
          region: index,
          asset,
          message: `${label}: trim must be whole pixels with a positive extent`,
        });
      else if (
        trim.x + trim.width > resolved.width ||
        trim.y + trim.height > resolved.height
      )
        issues.push({
          code: "trim_out_of_bounds",
          region: index,
          asset,
          message: `${label}: trim ${trim.x}:${trim.y} ${trim.width}x${trim.height} leaves the ${resolved.width}x${resolved.height} source`,
        });
    }
    if (entry.pivot !== undefined) {
      const pivot = entry.pivot;
      const finite =
        isRecord(pivot) &&
        typeof pivot.x === "number" &&
        typeof pivot.y === "number" &&
        Number.isFinite(pivot.x) &&
        Number.isFinite(pivot.y);
      if (!finite)
        issues.push({
          code: "invalid_record",
          region: index,
          asset,
          message: `${label}: pivot must be finite source-pixel coordinates`,
        });
    }
    if (entry.path !== undefined && entry.path !== null && typeof entry.path !== "string")
      issues.push({
        code: "invalid_record",
        region: index,
        asset,
        message: `${label}: path must be a non-empty string or absent`,
      });
    else if (entry.path === "")
      issues.push({
        code: "invalid_record",
        region: index,
        asset,
        message: `${label}: path must be a non-empty string or absent`,
      });
  });
  // Explicit unplaced declarations are only reported, never placed: a
  // `assets[]` entry with no region names no cell, so inventing an attachment
  // would bind a dummy rectangle the record never declared.
  if (parsed.assets !== undefined) {
    if (!Array.isArray(parsed.assets))
      issues.push({
        code: "invalid_record",
        region: null,
        asset: null,
        message: "assets must be an array when present",
      });
    else
      parsed.assets.forEach((entry, index) => {
        if (!isRecord(entry) || typeof entry.asset !== "string") {
          issues.push({
            code: "invalid_record",
            region: null,
            asset: null,
            message: `assets[${index}]: asset must be an identifier string`,
          });
          return;
        }
        if (!isIdentifier(entry.asset))
          issues.push({
            code: "invalid_record",
            region: null,
            asset: entry.asset,
            message: `assets[${index}] (${entry.asset}): asset must match the document asset id grammar`,
          });
      });
  }
  const metadata = parsed as unknown as AtlasMetadata;
  return { metadata, issues };
}

/** The packed cell of one record, as a rectangle. */
export function cellOf(record: AtlasRegionRecord): Rect {
  return {
    x: record.x,
    y: record.y,
    width: record.width,
    height: record.height,
  };
}

/** The record's opaque sub-rectangle, or null when it packs the whole cell. */
export function trimOf(record: AtlasRegionRecord): Rect | null {
  const trim = record.trim;
  if (!trim) return null;
  return { x: trim.x, y: trim.y, width: trim.width, height: trim.height };
}

/**
 * Plan one import: which attachments it creates, which it updates in place,
 * which regions the store would refuse and which declarations are unplaced.
 *
 * A placement is planned only for a valid region, because one invalid region
 * makes the whole atomic command fail. Rows list every region and every
 * explicit `assets[]` declaration that names no region, so an invalid or
 * unplaced entry is visible in the preview instead of silently dropped. An
 * unplaced declaration never becomes an attachment: it names no cell, so a
 * dummy rectangle would bind artwork the record never described.
 */
export function importPlan(
  metadata: AtlasMetadata,
  target: ImportTarget,
  issues: readonly AuthoringIssue[] = [],
): ImportPlan {
  const refused = new Map<string, string>();
  for (const issue of issues)
    if (issue.asset) refused.set(issue.asset, issue.message);
  const existing = new Map<string, ExistingAttachment>();
  for (const attachment of target.attachments)
    if (
      attachment.kind === "image" ||
      attachment.kind === "mesh" ||
      attachment.kind === "linked_mesh"
    )
      if (!existing.has(attachment.asset)) existing.set(attachment.asset, attachment);

  const locked = new Set(target.locked ?? []);
  const lockedAssets = new Set(target.lockedAssets ?? []);
  const rows: ImportRow[] = [];
  const placements: AtlasPlacement[] = [];
  const declared = new Set(metadata.regions.map((record) => record.asset));
  const used = new Set(target.attachments.map((attachment) => attachment.id));
  for (const [index, record] of metadata.regions.entries()) {
    const cell = cellOf(record);
    const known = existing.get(record.asset) ?? null;
    const reason =
      refused.get(record.asset) ??
      (!isIdentifier(record.asset)
        ? "asset must match the document asset id grammar"
        : known && lockedAssets.has(record.asset)
          ? `texture ${record.asset} is locked, so its regions stay untouched`
          : lockedAssets.has(record.asset)
            ? `texture ${record.asset} is locked, so no attachment can sample it`
            : known && locked.has(known.id)
              ? `${known.id} is locked against authoring, so this region cannot be updated`
              : null);
    let attachment = known?.id ?? "";
    if (!attachment) {
      const base = `${target.slot}.${record.asset}`;
      attachment = base;
      let suffix = 2;
      while (used.has(attachment)) {
        attachment = `${base}.${suffix}`;
        suffix += 1;
      }
    }
    const status: ImportRowStatus = reason
      ? "invalid"
      : known
        ? "update"
        : "create";
    if (status !== "invalid") used.add(attachment);
    rows.push({
      index,
      asset: record.asset,
      path: record.path ?? null,
      cell,
      trim: trimOf(record),
      rotated: record.rotated ?? 0,
      attachment,
      name: known?.name || record.asset,
      status,
      reason,
    });
    if (status === "invalid") continue;
    // The record itself resolves region, size and pivot, including trim and
    // quarter turns; the placement only names the attachment it lands on.
    placements.push({
      attachment,
      name: known?.name || record.asset,
      slot: target.slot,
      asset: record.asset,
    });
  }
  // An `assets[]` entry without a region is an explicit unplaced declaration:
  // the record names the asset but packs no cell for it, so it is reported and
  // carried in the record while the document gains no attachment.
  const seen = new Set(rows.map((row) => row.asset));
  let unplaced = 0;
  for (const [position, asset] of (metadata.assets ?? []).entries()) {
    const id = typeof asset?.asset === "string" ? asset.asset : null;
    if (!id || declared.has(id) || seen.has(id)) continue;
    seen.add(id);
    unplaced += 1;
    rows.push({
      index: metadata.regions.length + position,
      asset: id,
      path: typeof asset.path === "string" ? asset.path : null,
      cell: null,
      trim: null,
      rotated: 0,
      attachment: "",
      name: id,
      status: "unplaced",
      reason: null,
    });
  }
  return {
    rows,
    placements,
    unplaced,
    ready: placements.length > 0 && rows.every((row) => row.status !== "invalid"),
  };
}

/** The one revisioned command a planned import applies. */
export function importCommand(
  metadata: AtlasMetadata,
  target: Pick<ImportTarget, "sheet" | "sheetPath" | "skin">,
  plan: ImportPlan,
): ImportAtlasMetadataCommand {
  return {
    type: "import_atlas_metadata",
    atlas: metadata,
    sheet: target.sheet,
    sheet_path: target.sheetPath,
    skin: target.skin,
    placements: [...plan.placements],
  };
}

/**
 * Replace the list of attachments the document locks against authoring.
 *
 * The list is the whole lock set, so unlocking passes the list without that
 * id. A lock covers an attachment's name, pivot and every member of its kind,
 * including the image region, the drawn size and the sampled asset, and it is
 * narrow: other attachments of the same slot, skin or sheet stay editable.
 */
export function setLockedAttachmentsCommand(
  attachments: readonly string[],
): {
  type: "set_locked_attachments";
  attachments: AttachmentId[];
} {
  return { type: "set_locked_attachments", attachments: [...attachments] };
}

/** The lock list with one attachment toggled, ready for the store. */
export function toggleAttachmentLock(
  locked: readonly string[],
  attachment: string,
): string[] {
  return locked.includes(attachment)
    ? locked.filter((id) => id !== attachment)
    : [...locked, attachment];
}

/** Rename one asset id, refusing an invalid or taken target before writing. */
export function renameCommand(
  from: AssetId,
  to: AssetId,
  taken: readonly AssetId[],
): { command: RenameAssetCommand } | { problem: string } {
  if (!isIdentifier(to))
    return { problem: "The new asset id must match the document id grammar." };
  if (to === from) return { problem: "The new asset id is the current one." };
  if (taken.includes(to))
    return { problem: `${to} is already an asset of this project.` };
  return { command: { type: "rename_asset", from, to } };
}

/**
 * Draw a new image attachment over an explicit page rectangle.
 *
 * `size` is the rig-unit size the attachment draws at, so a person can keep a
 * sheet's density (pixels per unit) instead of guessing it.
 */
export function drawCommand(input: {
  slot: SlotId;
  asset: AssetId;
  attachment: AttachmentId;
  name?: string;
  rect: Rect;
  size: Vec2;
  pivot?: Pivot | null;
}): CreateImageAttachmentCommand {
  return {
    type: "create_image_attachment",
    slot: input.slot,
    id: input.attachment,
    name: input.name ?? input.attachment,
    asset: input.asset,
    region: regionOf(input.rect),
    pivot: input.pivot ?? null,
    size: input.size,
  };
}

/**
 * Move or resize one existing image region.
 *
 * The pivot is left out, so the attachment keeps its rotation and offset; only
 * a caller that passes `pivot` rewrites them.
 */
export function adjustCommand(input: {
  slot: SlotId;
  attachment: AttachmentId;
  rect: Rect;
  size?: Vec2 | null;
  pivot?: Pivot | null;
}): SetImageAttachmentRegionCommand {
  const command: SetImageAttachmentRegionCommand = {
    type: "set_image_attachment_region",
    slot: input.slot,
    attachment: input.attachment,
    region: { type: "region", region: regionOf(input.rect) },
  };
  if (input.size) command.size = input.size;
  if (input.pivot) command.pivot = input.pivot;
  return command;
}

/**
 * Crop one image region, keeping the artwork where it is on the stage.
 *
 * The store moves the pivot by the same amount as the crop, so the sampled
 * pixels stay put; the pivot rotation is untouched. A whole-image attachment
 * cannot be cropped because the document never recorded its drawn extent, and
 * a mesh region follows geometry this command does not touch.
 */
export function cropCommand(input: {
  slot: SlotId;
  attachment: AttachmentId;
  crop: Rect;
  current: Rect | null;
  kind: string;
}): { command: CropImageAttachmentRegionCommand } | { problem: string } {
  if (input.kind !== "image")
    return { problem: "Only image attachments carry a crop-able region." };
  if (!input.current)
    return {
      problem:
        "This attachment samples the whole image, so the document records no drawn extent to crop.",
    };
  const crop = input.crop;
  if (crop.width < 1 || crop.height < 1)
    return { problem: "A crop needs at least one pixel on each side." };
  if (
    crop.x < input.current.x ||
    crop.y < input.current.y ||
    crop.x + crop.width > input.current.x + input.current.width ||
    crop.y + crop.height > input.current.y + input.current.height
  )
    return { problem: "The crop must stay inside the current region." };
  if (
    crop.width === input.current.width &&
    crop.height === input.current.height &&
    crop.x === input.current.x &&
    crop.y === input.current.y
  )
    return { problem: "The crop matches the current region, so nothing changes." };
  return {
    command: {
      type: "crop_image_attachment_region",
      slot: input.slot,
      attachment: input.attachment,
      region: regionOf(crop),
    },
  };
}

/** Every command this module builds, for a type-level closure check. */
export type AuthoringCommand = AtlasCommand;

/** Rig-unit size that keeps a page's pixel density for a new rectangle. */
export function densitySize(
  rect: Rect,
  sample: { region: Rect; size: Vec2 } | null,
): Vec2 {
  if (!sample || sample.region.width < 1 || sample.region.height < 1)
    return { x: rect.width, y: rect.height };
  const perPixelX = sample.size.x / sample.region.width;
  const perPixelY = sample.size.y / sample.region.height;
  return {
    x: Math.round(rect.width * perPixelX * 1000) / 1000,
    y: Math.round(rect.height * perPixelY * 1000) / 1000,
  };
}
