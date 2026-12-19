// Accepted atlas regions saved as unplaced declarations.
//
// A suggestion that is accepted before a slot is chosen still has a home: the
// `avengine.texture-atlas` record one project carries beside its document. A
// region in that record is a declaration, and the document is free to place it
// later or never, so nothing here creates a slot, an attachment or a dummy
// placement. The record is the same contract the schema crate validates and the
// authoring import previews: `regions[]` rows carry the asset id, the page cell
// and the source size, and members this editor does not model stay byte-exact.
//
// Everything is pure: a caller supplies the rows, the page and the bytes of the
// record already on disk, and receives the file path and text to stage. No
// document command, lock or revision is read or written here.

/** One whole-pixel page rectangle, the cell an accepted region describes. */
export type DeclarationRect = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};

/** One accepted region, before it becomes a record declaration. */
export type DeclarationRow = {
  readonly asset: string;
  /** Document-relative source path the project declares, when it has one. */
  readonly path?: string | null;
  readonly rect: DeclarationRect;
};

/** The page the accepted regions were measured on. */
export type DeclarationPage = {
  /** Sheet file the page draws, as the record names it. */
  readonly image: string;
  readonly width: number;
  readonly height: number;
  /** Transparent gutter the record should carry; defaults to one pixel. */
  readonly padding?: number;
};

/** One project file, in the shape the portable writer already accepts. */
export type DeclarationFile = {
  readonly path: string;
  readonly bytes: Uint8Array;
};

/** One built record: where it goes, its text and what it changed. */
export type DeclarationRecord = {
  readonly path: string;
  readonly text: string;
  /** Asset ids appended by this call, in input order. */
  readonly added: readonly string[];
  /** Asset ids the record already declared, left exactly as they were. */
  readonly kept: readonly string[];
};

/** One stable refusal while building a declaration record. */
export class AtlasDeclarationError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "AtlasDeclarationError";
    this.code = code;
  }
}

const FORMAT = "avengine.texture-atlas";
const ASSET_PATTERN = /^[A-Za-z_][A-Za-z0-9_.:-]{0,127}$/;

function fail(code: string, message: string): never {
  throw new AtlasDeclarationError(code, message);
}

/**
 * Record path a project stages declarations in.
 *
 * The name follows the same `<stem>.atlas.json` shape the atlas build writes, so
 * a record authored here is the one the authoring panel imports and the
 * portable save carries beside the document.
 */
export function declarationPath(filename: string): string {
  const stem = filename
    .replace(/\.(ron|json|psd|png|webp|jpg|jpeg)$/i, "")
    .replace(/\.atlas$/i, "");
  return `${stem || "project"}.atlas.json`;
}

function positive(value: number, field: string) {
  if (!Number.isInteger(value) || value < 1) fail("invalid_record", `${field} must be a positive whole number`);
  return value;
}

function rectOf(rect: DeclarationRect, asset: string): DeclarationRect {
  if (!Number.isInteger(rect.x) || rect.x < 0) fail("invalid_rect", `${asset} has a negative x`);
  if (!Number.isInteger(rect.y) || rect.y < 0) fail("invalid_rect", `${asset} has a negative y`);
  positive(rect.width, `${asset} width`);
  positive(rect.height, `${asset} height`);
  return rect;
}

function textOf(file: DeclarationFile | null | undefined): unknown | null {
  if (!file) return null;
  let decoded: string;
  try {
    decoded = new TextDecoder("utf-8", { fatal: true }).decode(file.bytes);
  } catch {
    fail("invalid_record", `${file.path} is not UTF-8 text`);
  }
  try {
    return JSON.parse(decoded);
  } catch {
    fail("invalid_record", `${file.path} is not a readable atlas record`);
  }
}

function isPlain(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Build the record text one batch of accepted regions is staged as.
 *
 * An existing record is merged, never replaced: its page members, `assets[]`
 * index, unmodelled fields and every region it already declares stay exactly as
 * they were, and only asset ids the record does not hold are appended. Rows are
 * written in asset-id order, which is the order the schema crate documents, so
 * the same acceptances always produce the same bytes.
 */
export function declarationRecord(
  rows: readonly DeclarationRow[],
  page: DeclarationPage,
  existing?: DeclarationFile | null,
): DeclarationRecord {
  if (!rows.length) fail("no_regions", "no accepted region is left to declare");
  positive(page.width, "page width");
  positive(page.height, "page height");
  const padding = page.padding === undefined ? 1 : page.padding;
  if (!Number.isInteger(padding) || padding < 0)
    fail("invalid_record", "padding must be a whole number of pixels");
  const record = existing ? textOf(existing) : null;
  if (record !== null && !isPlain(record))
    fail("invalid_record", `${existing?.path ?? "the record"} is not an atlas record object`);
  const base: Record<string, unknown> = record === null ? {} : { ...record };
  if (record === null) {
    base.format = FORMAT;
    base.version = 2;
    base.image = page.image;
    base.size = { width: page.width, height: page.height };
    base.padding = padding;
    base.regions = [];
    base.assets = [];
  } else {
    if (base.format !== FORMAT)
      fail("invalid_record", `${existing?.path ?? "the record"} is not an ${FORMAT} record`);
    if (typeof base.version === "number" && base.version > 2)
      fail(
        "unsupported_version",
        `${existing?.path ?? "the record"} is version ${base.version}, newer than this editor writes`,
      );
    if (!Array.isArray(base.regions)) fail("invalid_record", `${existing?.path ?? "the record"} has no regions array`);
    if (base.assets !== undefined && !Array.isArray(base.assets))
      fail("invalid_record", `${existing?.path ?? "the record"} has an assets member that is not an array`);
    if (base.assets === undefined) base.assets = [];
  }
  const regions = base.regions as unknown[];
  const assets = base.assets as unknown[];
  const mine = new Set<string>();
  const added: string[] = [];
  const kept: string[] = [];
  for (const row of rows) {
    const asset = row.asset.trim();
    if (!ASSET_PATTERN.test(asset)) fail("invalid_asset", `"${row.asset}" is not a document asset id`);
    if (mine.has(asset)) fail("duplicate_asset", `${asset} is accepted twice in one batch`);
    mine.add(asset);
    const declared = regions.some(
      (region) => isPlain(region) && region.asset === asset,
    );
    const indexed = assets.some(
      (entry) => isPlain(entry) && entry.asset === asset,
    );
    if (declared || indexed) {
      // A declaration the record already holds is never rewritten: an unplaced
      // row keeps its cell, and a region the document samples keeps its trim.
      kept.push(asset);
      continue;
    }
    const rect = rectOf(row.rect, asset);
    const declaration: Record<string, unknown> = {
      asset,
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      source: { width: rect.width, height: rect.height },
    };
    if (row.path) declaration.path = row.path;
    regions.push(declaration);
    // The page-level index makes the same row a declaration a reopened project
    // lists without an import, while the region keeps the rectangle it was
    // accepted at and the document still samples neither.
    const indexedRow: Record<string, unknown> = {
      asset,
      source: { width: rect.width, height: rect.height },
    };
    if (row.path) indexedRow.path = row.path;
    assets.push(indexedRow);
    added.push(asset);
  }
  if (added.length === 0) fail("already_declared", "every accepted region is already declared in the record");
  regions.sort((left, right) => {
    const a = isPlain(left) && typeof left.asset === "string" ? left.asset : "";
    const b = isPlain(right) && typeof right.asset === "string" ? right.asset : "";
    return a < b ? -1 : a > b ? 1 : 0;
  });
  base.regions = regions;
  // Existing declarations keep their order and the new rows follow them, so a
  // reopened list reads in the record's own order.
  base.assets = assets;
  const path = existing?.path ?? declarationPath(page.image);
  return {
    path,
    text: `${JSON.stringify(base, null, 2)}\n`,
    added,
    kept,
  };
}

/**
 * Remove `path` from a staged list, so a caller can replace or drop a record it
 * staged earlier without touching a record the project opened with.
 */
export function withoutStaged(
  staged: readonly DeclarationFile[],
  path: string,
): DeclarationFile[] {
  return staged.filter((file) => file.path !== path);
}

/** The staged list with `record` as its only entry for that path. */
export function withStaged(
  staged: readonly DeclarationFile[],
  record: DeclarationRecord,
): DeclarationFile[] {
  return [
    ...withoutStaged(staged, record.path),
    { path: record.path, bytes: new TextEncoder().encode(record.text) },
  ].sort((left, right) => left.path.localeCompare(right.path));
}

/**
 * Every record file a save writes: staged declarations win over the bytes the
 * project opened with, and an untouched record stays byte-exact.
 */
export function mergeRecords(
  opened: readonly DeclarationFile[],
  staged: readonly DeclarationFile[],
): DeclarationFile[] {
  const byPath = new Map<string, DeclarationFile>();
  for (const file of opened) byPath.set(file.path, file);
  for (const file of staged) byPath.set(file.path, file);
  return [...byPath.values()].sort((left, right) => left.path.localeCompare(right.path));
}
