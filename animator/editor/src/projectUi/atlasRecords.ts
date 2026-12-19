// Saved atlas record sidecars, summarised for the editor.
//
// A portable project may carry one or more `*.atlas.json` records beside its
// document. A record is authored outside the document and the editor keeps it
// byte for byte, so reopening a folder or a package has to surface what the
// record declares without importing it: an `assets[]` entry that packs no
// region names artwork the record knows and the document does not draw, and
// inventing an attachment for it would bind a rectangle no record described.
//
// This module is pure and read-only. It decodes the saved bytes, parses each
// record with the same reader the import preview uses, and answers with plain
// rows: the record path, the sheet page, every explicit declaration with its
// packed bounds (or none, when unplaced), the text bytes are never rewritten
// and the document is never told anything. Records are ordered by path, and a
// declaration keeps the record's own order, so several sidecars surface the
// same way on every reopen.

import {
  cellOf,
  parseAtlasMetadata,
  type AuthoringIssue,
  type Rect,
} from "./atlasAuthoring";
import type { AtlasMetadata } from "../session/commands";
import { lockedAssetFor, normalizeTexturePath } from "./atlasLocks";

/** Whether the record packs a region for this explicit declaration. */
export type SavedDeclarationStatus = "placed" | "unplaced";

/** One `assets[]` entry of a saved record, as the viewer lists it. */
export type SavedDeclaration = {
  readonly asset: string;
  /** The member's own path, when it names one. */
  readonly path: string | null;
  /** Packed cell the same record also holds for this asset, else null. */
  readonly bounds: Rect | null;
  readonly status: SavedDeclarationStatus;
};

/** One saved record, without its bytes: the viewer only reads this summary. */
export type SavedAtlasRecord = {
  /** Project-relative path of the record file. */
  readonly path: string;
  /** Sheet file the record names, verbatim. */
  readonly image: string | null;
  /** Texture asset whose declared file is this sheet, when the document has one. */
  readonly page: string | null;
  readonly size: { readonly width: number; readonly height: number } | null;
  readonly regions: number;
  /** Explicit declarations in record order, the first spelling of one asset only. */
  readonly declarations: readonly SavedDeclaration[];
  readonly unplaced: number;
  /** Texture lock covering the page, so the viewer marks the record read-only. */
  readonly locked: string | null;
  /** Why the record could not be read, empty for a valid one. */
  readonly issues: readonly AuthoringIssue[];
};

/** The saved bytes of one sidecar, as the portable IO layer holds them. */
export type SavedRecordInput = {
  readonly path: string;
  readonly bytes: Uint8Array;
};

/** Stable order for record paths, so several sidecars never reshuffle. */
export function compareRecordPaths(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * The texture asset whose declared file is the record's sheet.
 *
 * The record names the sheet relative to itself, while the document names it
 * relative to the project root, so both spellings are tried against the
 * normalised texture map. The asset ids are visited in order, which keeps two
 * ids that declare the same file deterministic.
 */
function pageOf(
  recordPath: string,
  image: string,
  textures: Readonly<Record<string, string>>,
): string | null {
  const sheet = normalizeTexturePath(image);
  const slash = recordPath.lastIndexOf("/");
  const directory = slash < 0 ? "" : recordPath.slice(0, slash);
  const beside = normalizeTexturePath(directory ? `${directory}/${image}` : image);
  const declared = Object.entries(textures)
    .filter(([, path]) => typeof path === "string" && path.trim() !== "")
    .sort(([left], [right]) => compareRecordPaths(left, right));
  for (const [asset, path] of declared)
    if (normalizeTexturePath(path) === sheet) return asset;
  for (const [asset, path] of declared)
    if (normalizeTexturePath(path) === beside) return asset;
  return null;
}

/** The explicit declarations of one parsed record, in the file's own order. */
function declarationsOf(metadata: AtlasMetadata): SavedDeclaration[] {
  const regions = new Map<string, Rect>();
  for (const record of metadata.regions)
    if (typeof record.asset === "string" && !regions.has(record.asset))
      regions.set(record.asset, cellOf(record));
  const declarations: SavedDeclaration[] = [];
  const seen = new Set<string>();
  for (const entry of metadata.assets ?? []) {
    const asset = typeof entry?.asset === "string" ? entry.asset : "";
    if (!asset || seen.has(asset)) continue;
    seen.add(asset);
    const bounds = regions.get(asset) ?? null;
    declarations.push({
      asset,
      path: typeof entry.path === "string" ? entry.path : null,
      bounds,
      status: bounds ? "placed" : "unplaced",
    });
  }
  return declarations;
}

/**
 * Summarise the saved records of a reopened folder or package.
 *
 * `textures` and `lockedAssets` come from the document that was just opened:
 * the texture map resolves the sheet page, and the lock list marks a record
 * whose page the document protects. Neither is written, and a declaration
 * never becomes an attachment here.
 */
export function savedAtlasRecords(
  records: readonly SavedRecordInput[],
  textures: Readonly<Record<string, string>> = {},
  lockedAssets: readonly string[] = [],
): SavedAtlasRecord[] {
  const rows: SavedAtlasRecord[] = [];
  const ordered = [...records].sort((left, right) =>
    compareRecordPaths(left.path, right.path),
  );
  for (const record of ordered) {
    let text: string;
    try {
      text = new TextDecoder().decode(record.bytes);
    } catch {
      rows.push({
        path: record.path,
        image: null,
        page: null,
        size: null,
        regions: 0,
        declarations: [],
        unplaced: 0,
        locked: null,
        issues: [
          {
            code: "invalid_json",
            region: null,
            asset: null,
            message: "The record bytes are not UTF-8 text.",
          },
        ],
      });
      continue;
    }
    const { metadata, issues } = parseAtlasMetadata(text);
    if (!metadata) {
      rows.push({
        path: record.path,
        image: null,
        page: null,
        size: null,
        regions: 0,
        declarations: [],
        unplaced: 0,
        locked: null,
        issues,
      });
      continue;
    }
    const page = pageOf(record.path, metadata.image, textures);
    const declarations = declarationsOf(metadata);
    rows.push({
      path: record.path,
      image: metadata.image,
      page,
      size: { width: metadata.size.width, height: metadata.size.height },
      regions: metadata.regions.length,
      declarations,
      unplaced: declarations.filter((entry) => entry.status === "unplaced")
        .length,
      locked: page
        ? lockedAssetFor({ textures, locked_assets: lockedAssets }, page)
        : null,
      issues,
    });
  }
  return rows;
}
