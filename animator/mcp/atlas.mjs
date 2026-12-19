// Atlas pages over an opt-in filesystem project.
//
// A packed character atlas is one PNG sheet plus one `avengine.texture-atlas`
// JSON record. The connected editor reaches that record through its Project
// menu; the standalone stdio server has no browser, so this module reads the
// same record from project files below the guarded root that
// `animator_project` already resolves. The record actions read no document at
// all: the atlas record is a download, not a document member, so no rig
// snapshot is needed or returned. The `links` action is the one exception: it
// reads the already-open document through one read-only `animator_inspect`
// snapshot to join atlas regions with the skin attachments that draw them, and
// it never writes a revision.
//
// The record is the v1 shape plus the optional `trim`, `rotated`, `pivot` and
// page `assets[]` members the format contract reserves. A region is identified
// by its asset id inside one sheet, never by a file name, index or coordinate,
// so the tool reports `"<page path>#<asset>"` as the stable id of one region
// across pages.
//
// Actions, all read-only:
//
// - `pages` summarises 1..24 named atlas records: sheet dimensions, padding,
//   region and asset counts, trimmed and rotated counts, and the declared
//   image's measured header size. It answers with kilobytes, never the record.
// - `regions` returns one bounded page of compact region rows filtered by page,
//   asset id or a case-insensitive query, with the region's page coordinates,
//   original source dimensions, trim, quarter turns and alpha coverage measured
//   from the sheet pixels. A whole 512-region sheet is never returned at once.
// - `suggest` proposes regions for one page from its own pixels, using the
//   shared deterministic segmentation the editor and the evaluation read, and
//   returns one bounded page of compact proposals in page coordinates. It
//   takes explicit corrections in order — `merge`, `split`, `rect` (explicit
//   bounds), `accept` and `reject` — so a caller refines only what it can name
//   and never re-decodes to do it. A proposal never infers a pose, binds a
//   bone, touches the document, a lock or a revision; when a caller passes an
//   `asset_prefix`, each row also carries the `create` change the existing
//   `apply` operation already validates, so accepting a suggestion is one copy.
//   The page stops at both a row cap and a byte budget, and every reply states
//   the serialized bytes it used.
// - `preview` copies 1..12 selected regions from their sheets into one bounded,
//   labelled RGBA PNG. Each cell carries the asset name, page coordinates,
//   original dimensions, trim and rotation markers, keeps the artwork's alpha,
//   and the reply reports per-cell alpha as text next to the image.
// - `links` joins the loaded atlas records with the open document's skins in
//   both directions, one bounded page at a time: named or filtered regions to
//   the attachments that draw them (with an `unused` marker when nothing
//   does), and the attachments selected by `slot`, `bone` or `attachment` to
//   the regions they draw (with an `unresolved` marker when no loaded record
//   holds a match). A match needs both an identity (the region's asset id, or
//   the record's declared source path as an alias) and geometry: an
//   attachment that declares a rectangle draws only the region at exactly
//   that page rectangle, so one sheet's 40 rectangles never all match its 78
//   attachments. Two regions that share one page rectangle stay distinct
//   through their stable region ids and a shared-rectangle count.
// - `apply` authors one record in place. One ordered `changes` list carries
//   `create`, `crop`, `rename`, `adjust` and `import`, so a region is added,
//   trimmed, renamed, re-pivoted, given a quarter turn or replaced wholesale
//   from a packed record, and each step is validated against the same contract
//   the planner reads. A region rename is record-side; `document: true` also
//   renames the asset id across textures and attachments. `placements` names
//   the document attachments that sample the sheet: they are created or
//   re-pointed by one `import_atlas_metadata` command at the caller's
//   `base_revision`, so the edit is one revision and one undo step.
//   `preview: true` runs the identical record edits and the identical document
//   batch on a throwaway store and writes neither side; a commit validates the
//   document batch first, re-reads the record bytes it planned against, writes
//   the record atomically and then commits, restoring the record when the store
//   refuses. A record that no rename or placement binds is written without a
//   document batch, so the commit compares the caller's `base_revision` with
//   the open document before it writes: a stale value is refused with the same
//   `stale_revision` reply the batch would have produced, a supplied value with
//   no document open is refused with `document_unavailable`, and a file-only
//   edit that omits the revision still writes.
//
// An atlas edit spans two files that one document revision cannot hold: the
// record is a download and the placements live in the document. The composed
// tool therefore keeps the record states its own edits produced beside the
// placement states they were written for, so `animator_undo` and
// `animator_redo` move the record back in step with the attachments they
// restore instead of leaving the document describing a record it no longer
// matches. That journal is in memory and bounded, and it only covers records
// this session wrote: a record another editor changed is reported and never
// reverted, and a record-only edit that committed no revision is reported as
// outside document history instead of guessed at, though a supplied
// `base_revision` is still checked before it writes. `lock` and `unlock` name
// document attachments to authoring-lock in the same batch, and every reply
// states which lock kind the edit answered to.
//
// Paths are never guessed. Every atlas record and every sheet is resolved
// through the shared project guards in `project.mjs` (relative paths only,
// canonicalized below the configured root, no symlink escapes), the sheet is
// read relative to the record that names it, and every bound is refused before
// a pixel buffer allocates.

import { createHash } from "node:crypto";
import { open as openFile, readFile } from "node:fs/promises";
import { posix } from "node:path";

import {
  ATLAS_SEGMENTATION_LIMITS,
  AlphaSegmentationError,
  segmentAlpha,
} from "./atlas-segmentation.mjs";
import {
  LabelError,
  decodePng,
  encodePng,
  labelGeometry,
  paintChips,
} from "./image-labels.mjs";
import {
  ProjectError,
  parseProjectPath,
  resolveProjectFile,
  resolveProjectRoot,
  resolveProjectTarget,
  writeAtomically,
  writeBytesAtomically,
} from "./project.mjs";

/** The tool this module implements. */
export const ATLAS_TOOL_NAME = "animator_atlas";

/** Actions the standalone server implements. */
export const ATLAS_OPERATIONS = Object.freeze([
  "pages",
  "regions",
  "suggest",
  "preview",
  "links",
  "apply",
]);

/** Change kinds one `apply` call carries, each validated on its own. */
export const ATLAS_CHANGE_KINDS = Object.freeze([
  "create",
  "crop",
  "rename",
  "adjust",
  "import",
]);

/** Most changes one `apply` call may carry. */
export const MAX_APPLY_CHANGES = 32;
/** Most document placements one `apply` call may bind. */
export const MAX_PLACEMENTS = 32;
/** Most attachments one `apply` call may lock or unlock. */
export const MAX_LOCK_ATTACHMENTS = 32;
/** Most corrections one `suggest` call may carry, in order. */
export const MAX_SUGGEST_CORRECTIONS = 32;
/** Correction kinds the shared segmentation applies, each validated there. */
export const SUGGEST_CORRECTION_KINDS = Object.freeze([
  "merge",
  "split",
  "rect",
  "accept",
  "reject",
]);
/** Default and maximum proposal rows in one `suggest` page. */
export const DEFAULT_SUGGEST_LIMIT = 8;
export const MAX_SUGGEST_LIMIT = 24;
/** Largest serialized proposal payload in one `suggest` page, in bytes. */
export const MAX_SUGGEST_PAGE_BYTES = 8 * 1024;
/**
 * Document states the in-memory journal keeps, with the record bytes of each.
 *
 * An undo, redo or checkpoint restore restores the record one document state
 * was written with, and the store's own history is bounded, so this timeline is
 * bounded with it. A state older than the bound refuses before mutation rather
 * than restoring a record it cannot pair.
 */
const JOURNAL_LIMIT = 64;

/** Metadata format this reader understands. */
export const ATLAS_FORMAT = "avengine.texture-atlas";
/** Newest record version accepted here; older records keep working unchanged. */
export const ATLAS_MAX_VERSION = 2;
/** Most atlas records one call may name. */
export const MAX_ATLAS_PAGES = 24;
/** Largest accepted atlas metadata file. */
export const MAX_ATLAS_BYTES = 8 * 1024 * 1024;
/** Largest accepted sheet file, matching the per-image asset ceiling. */
export const MAX_PAGE_BYTES = 16 * 1024 * 1024;
/** Longest accepted sheet side, in pixels. */
export const MAX_PAGE_DIMENSION = 8192;
/** Largest accepted sheet pixel count. */
export const MAX_PAGE_PIXELS = 16_777_216;
/** Most regions one record may declare. */
export const MAX_PAGE_REGIONS = 512;
/** Default and maximum region rows in one `regions` page. */
export const DEFAULT_REGION_LIMIT = 16;
export const MAX_REGION_LIMIT = 64;
/** Default and maximum rows in one `links` page; one row is one match. */
export const DEFAULT_LINK_LIMIT = 12;
export const MAX_LINK_LIMIT = 32;
/** Most regions one `links` call may name explicitly. */
export const MAX_LINK_REGIONS = 12;
/** Largest serialized row payload in one `links` page, in bytes. */
export const MAX_LINK_PAGE_BYTES = 16 * 1024;
/** Most labelled cells in one preview sheet. */
export const MAX_PREVIEW_CELLS = 12;
/** Cell side bounds, in pixels. */
export const MIN_CELL_SIDE = 32;
export const MAX_CELL_SIDE = 256;
/** Most columns in one preview sheet. */
export const MAX_PREVIEW_COLUMNS = 4;
/** Largest accepted preview sheet pixel count. */
export const MAX_PREVIEW_PIXELS = 12 * 512 * 512;
/** Largest accepted preview PNG, matching the other preview envelopes. */
export const MAX_PREVIEW_BYTES = 4_718_592;
/** Transparent gutter the record reserves around every cell, in pixels. */
export const ATLAS_PADDING = 1;
/** Caption lines one preview cell carries: id and name, page rect, source. */
export const PREVIEW_CAPTION_LINES = 3;
/** Largest nearest magnification applied to one tiny preview region. */
export const MAX_PREVIEW_UPSCALE = 4;
/** Leading characters of a caption line that truncation never cuts. */
const CAPTION_PREFIX_CHARS = 6;
/** Characters of the stable region id inside one caption. */
const SHORT_REGION_ID_CHARS = 4;

const ASSET_ID_PATTERN = /^[A-Za-z_][A-Za-z0-9_.:-]{0,127}$/;
/** Attachment, slot and skin ids share the document id grammar. */
const ID_PATTERN = ASSET_ID_PATTERN;
/** Largest accepted attachment name or region source path. */
const MAX_NAME_CHARS = 128;
/** Largest accepted source path a region may carry. */
const MAX_SOURCE_PATH_CHARS = 512;
/** Largest integer a JSON-safe revision or bound may use. */
const MAX_JS_SAFE_INTEGER = 9_007_199_254_740_991;
/** Largest absolute pivot or size coordinate accepted, in source pixels. */
const MAX_COORDINATE = 1_000_000;
const QUARTER_TURNS = Object.freeze([0, 90, 180, 270]);
/** Largest accepted search string. */
const MAX_QUERY_CHARS = 64;

const isPlainObject = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** One stable atlas failure with an MCP error code. */
export class AtlasError extends Error {
  /**
   * @param {string} code Stable error code.
   * @param {string} message Human-readable explanation.
   * @param {object} [details] Extra fields merged into the error body.
   */
  constructor(code, message, details = {}) {
    super(message);
    this.name = "AtlasError";
    this.code = code;
    this.details = details;
  }
}

/** One bounded failure envelope. */
function fail(code, message, extra) {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify({
          ok: false,
          error: { code, message, ...(isPlainObject(extra) ? extra : {}) },
        }),
      },
    ],
    isError: true,
  };
}

/** One success envelope with no image item. */
function succeed(body) {
  return {
    content: [{ type: "text", text: JSON.stringify({ ok: true, ...body }) }],
    isError: false,
  };
}

/** One success envelope followed by the composed PNG item. */
function succeedWithImage(body, png) {
  return {
    content: [
      { type: "text", text: JSON.stringify({ ok: true, ...body }) },
      { type: "image", data: png.toString("base64"), mimeType: "image/png" },
    ],
    isError: false,
  };
}

/** SHA-256 of one buffer, lowercase hex. */
function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Bounded non-negative integer with a stated field name. */
function integerField(value, field, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new AtlasError(
      "invalid_argument",
      `${field} must be an integer in ${min}..${max}`,
      { path: `arguments.${field}` },
    );
  }
  return value;
}

/** Bounded boolean with a stated field name. */
function booleanField(value, field) {
  if (typeof value !== "boolean") {
    throw new AtlasError("invalid_argument", `${field} must be a boolean`, {
      path: `arguments.${field}`,
    });
  }
  return value;
}

/** Bounded project-relative path with a stated field name. */
function pathField(value, field) {
  try {
    return parseProjectPath(value);
  } catch (error) {
    if (error instanceof ProjectError) {
      throw new AtlasError(error.code, error.message, { ...error.details, path: field });
    }
    throw error;
  }
}

/** Normalize the `path`/`paths` pair into one bounded list of record paths. */
function pathsOf(args) {
  const single = args.path;
  const many = args.paths;
  if (single !== undefined && many !== undefined) {
    throw new AtlasError("invalid_argument", "pass either path or paths, not both", {
      path: "arguments.paths",
    });
  }
  let declared;
  if (many !== undefined) {
    if (!Array.isArray(many) || many.length === 0) {
      throw new AtlasError("invalid_argument", "paths must be a non-empty array", {
        path: "arguments.paths",
      });
    }
    if (many.length > MAX_ATLAS_PAGES) {
      throw new AtlasError(
        "too_many_pages",
        `at most ${MAX_ATLAS_PAGES} atlas records may be named per call, got ${many.length}`,
        { path: "arguments.paths", max_pages: MAX_ATLAS_PAGES },
      );
    }
    declared = many;
  } else if (single !== undefined) {
    declared = [single];
  } else {
    throw new AtlasError(
      "invalid_argument",
      "path or paths must name at least one atlas metadata file",
      { path: "arguments.paths" },
    );
  }
  const seen = new Set();
  const paths = [];
  for (const value of declared) {
    const path = pathField(value, many !== undefined ? "paths" : "path");
    if (seen.has(path)) continue;
    seen.add(path);
    paths.push(path);
  }
  return paths;
}

/** One bounded list of explicit region ids, deduplicated in request order. */
function regionIdsField(value, max, label) {
  if (!Array.isArray(value) || value.length === 0) {
    throw new AtlasError("invalid_argument", "regions must be a non-empty array of region ids", {
      path: "arguments.regions",
    });
  }
  if (value.length > max) {
    throw new AtlasError(
      "too_many_regions",
      `a ${label} holds at most ${max} regions, got ${value.length}`,
      { path: "arguments.regions", max_cells: max },
    );
  }
  const ids = [];
  for (const entry of value) {
    if (typeof entry !== "string" || entry.length === 0 || entry.length > 1200) {
      throw new AtlasError(
        "invalid_argument",
        "each region id must be a non-empty string of at most 1200 characters",
        { path: "arguments.regions" },
      );
    }
    if (ids.includes(entry)) continue;
    ids.push(entry);
  }
  return ids;
}

/**
 * Validate one `animator_atlas` argument object.
 *
 * @param {unknown} args Tool arguments.
 * @returns {object} Parsed request.
 */
export function parseAtlasArguments(args) {
  if (!isPlainObject(args)) {
    throw new AtlasError("invalid_argument", "arguments must be an object");
  }
  const operation = args.operation;
  if (typeof operation !== "string") {
    throw new AtlasError("invalid_argument", "operation must be a string", {
      path: "operation",
    });
  }
  if (!ATLAS_OPERATIONS.includes(operation)) {
    throw new AtlasError(
      "invalid_argument",
      `operation must be one of ${ATLAS_OPERATIONS.join(", ")}`,
      { path: "operation" },
    );
  }
  const allowed = {
    pages: ["operation", "path", "paths", "include_sha256"],
    regions: [
      "operation",
      "path",
      "paths",
      "page",
      "query",
      "asset",
      "trimmed",
      "rotated",
      "cursor",
      "limit",
      "include_alpha",
    ],
    suggest: [
      "operation",
      "path",
      "paths",
      "page",
      "cursor",
      "limit",
      "corrections",
      "alpha_cutoff",
      "solid_alpha",
      "connectivity",
      "min_area",
      "sparse_coverage",
      "max_regions",
      "asset_prefix",
      "include_dropped",
    ],
    preview: [
      "operation",
      "path",
      "paths",
      "page",
      "query",
      "asset",
      "trimmed",
      "rotated",
      "cursor",
      "limit",
      "regions",
      "cell_width",
      "cell_height",
      "columns",
      "save_path",
    ],
    links: [
      "operation",
      "path",
      "paths",
      "page",
      "query",
      "asset",
      "regions",
      "slot",
      "bone",
      "attachment",
      "unused",
      "cursor",
      "limit",
    ],
    apply: [
      "operation",
      "path",
      "base_revision",
      "preview",
      "sheet",
      "sheet_path",
      "skin",
      "placements",
      "changes",
      "lock",
      "unlock",
    ],
  }[operation];
  for (const key of Object.keys(args)) {
    if (!allowed.includes(key)) {
      throw new AtlasError(
        "invalid_argument",
        `unknown argument ${key} for ${operation}; allowed: ${allowed.join(", ")}`,
        { path: `arguments.${key}` },
      );
    }
  }
  if (operation === "apply") return parseApplyArguments(args);
  const request = { operation, paths: pathsOf(args) };
  if (operation === "pages") {
    if (args.include_sha256 !== undefined) {
      request.include_sha256 = booleanField(args.include_sha256, "include_sha256");
    }
    return request;
  }
  if (args.page !== undefined) {
    request.page = pathField(args.page, "page");
    if (!request.paths.includes(request.page)) {
      throw new AtlasError(
        "invalid_argument",
        `page ${request.page} is not among the named records; name it in paths to read it`,
        { path: "arguments.page" },
      );
    }
  }
  if (args.query !== undefined) {
    if (typeof args.query !== "string" || args.query.length > MAX_QUERY_CHARS) {
      throw new AtlasError(
        "invalid_argument",
        `query must be a string of at most ${MAX_QUERY_CHARS} characters`,
        { path: "arguments.query" },
      );
    }
    if (args.query.length > 0) request.query = args.query;
  }
  if (args.asset !== undefined) {
    if (typeof args.asset !== "string" || !ASSET_ID_PATTERN.test(args.asset)) {
      throw new AtlasError("invalid_argument", "asset must match the document asset id grammar", {
        path: "arguments.asset",
      });
    }
    request.asset = args.asset;
  }
  for (const key of ["trimmed", "rotated"]) {
    if (args[key] !== undefined) request[key] = booleanField(args[key], key);
  }
  if (args.cursor !== undefined) {
    request.cursor = integerField(args.cursor, "cursor", { min: 0, max: 1_000_000 });
  }
  if (operation === "suggest") {
    if (request.page === undefined) {
      if (request.paths.length !== 1) {
        throw new AtlasError(
          "suggest_page_required",
          `suggest proposes regions for exactly one record; name one path or set page, got ${request.paths.length} records`,
          { path: "arguments.paths", pages: request.paths.length },
        );
      }
      request.page = request.paths[0];
    }
    request.limit =
      args.limit === undefined
        ? DEFAULT_SUGGEST_LIMIT
        : integerField(args.limit, "limit", { min: 1, max: MAX_SUGGEST_LIMIT });
    if (args.alpha_cutoff !== undefined) {
      request.alpha_cutoff = unitNumberField(args.alpha_cutoff, "alpha_cutoff");
    }
    if (args.solid_alpha !== undefined) {
      request.solid_alpha = unitNumberField(args.solid_alpha, "solid_alpha");
    }
    if (
      request.alpha_cutoff !== undefined &&
      request.solid_alpha !== undefined &&
      request.solid_alpha < request.alpha_cutoff
    ) {
      throw new AtlasError(
        "invalid_argument",
        "solid_alpha must not be below alpha_cutoff",
        { path: "arguments.solid_alpha" },
      );
    }
    if (args.connectivity !== undefined) {
      request.connectivity = integerField(args.connectivity, "connectivity", { min: 4, max: 8 });
      if (request.connectivity !== 4 && request.connectivity !== 8) {
        throw new AtlasError("invalid_argument", "connectivity must be 4 or 8", {
          path: "arguments.connectivity",
        });
      }
    }
    if (args.min_area !== undefined) {
      request.min_area = integerField(args.min_area, "min_area", {
        min: 1,
        max: MAX_PAGE_PIXELS,
      });
    }
    if (args.sparse_coverage !== undefined) {
      request.sparse_coverage = unitNumberField(args.sparse_coverage, "sparse_coverage");
    }
    if (args.max_regions !== undefined) {
      request.max_regions = integerField(args.max_regions, "max_regions", {
        min: 1,
        max: ATLAS_SEGMENTATION_LIMITS.maxRegions,
      });
    }
    if (args.corrections !== undefined) {
      request.corrections = correctionsField(args.corrections);
    }
    if (args.asset_prefix !== undefined) {
      request.asset_prefix = assetPrefixField(args.asset_prefix);
    }
    if (args.include_dropped !== undefined) {
      request.include_dropped = booleanField(args.include_dropped, "include_dropped");
    }
    return request;
  }
  if (operation === "links") {
    for (const key of ["slot", "bone", "attachment"]) {
      if (args[key] === undefined) continue;
      if (typeof args[key] !== "string" || !ASSET_ID_PATTERN.test(args[key])) {
        throw new AtlasError(
          "invalid_argument",
          `${key} must match the document id grammar`,
          { path: `arguments.${key}` },
        );
      }
      request[key] = args[key];
    }
    if (args.regions !== undefined) {
      if (request.page !== undefined || args.query !== undefined || args.asset !== undefined) {
        throw new AtlasError(
          "invalid_argument",
          "name either regions or the page, query and asset filter, not both",
          { path: "arguments.regions" },
        );
      }
      request.regions = regionIdsField(args.regions, MAX_LINK_REGIONS, "links page");
    }
    if (args.unused !== undefined) {
      request.unused = booleanField(args.unused, "unused");
      if (request.slot !== undefined || request.bone !== undefined || request.attachment !== undefined) {
        throw new AtlasError(
          "invalid_argument",
          "unused filters regions and cannot combine with slot, bone or attachment",
          { path: "arguments.unused" },
        );
      }
    }
    request.limit =
      args.limit === undefined
        ? DEFAULT_LINK_LIMIT
        : integerField(args.limit, "limit", { min: 1, max: MAX_LINK_LIMIT });
    return request;
  }
  if (operation === "regions") {
    request.limit =
      args.limit === undefined
        ? DEFAULT_REGION_LIMIT
        : integerField(args.limit, "limit", { min: 1, max: MAX_REGION_LIMIT });
    if (args.include_alpha !== undefined) {
      request.include_alpha = booleanField(args.include_alpha, "include_alpha");
    }
    return request;
  }
  // preview
  request.limit =
    args.limit === undefined
      ? 4
      : integerField(args.limit, "limit", { min: 1, max: MAX_PREVIEW_CELLS });
  for (const key of ["cell_width", "cell_height"]) {
    request[key] =
      args[key] === undefined
        ? 160
        : integerField(args[key], key, { min: MIN_CELL_SIDE, max: MAX_CELL_SIDE });
  }
  if (args.columns !== undefined) {
    request.columns = integerField(args.columns, "columns", { min: 1, max: MAX_PREVIEW_COLUMNS });
  }
  if (args.regions !== undefined) {
    request.regions = regionIdsField(args.regions, MAX_PREVIEW_CELLS, "preview");
  }
  if (args.save_path !== undefined) {
    request.save_path = pathField(args.save_path, "save_path");
  }
  return request;
}
// --- suggest arguments ------------------------------------------------------

/**
 * One bounded number in 0..1, with a stated field name.
 *
 * The shared segmentation resolves the same option, so the two layers refuse
 * the same impossible value instead of one silently clamping it.
 */
function unitNumberField(value, field) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new AtlasError("invalid_argument", `arguments.${field} must be a number in 0..1`, {
      path: `arguments.${field}` },
    );
  }
  return value;
}

/**
 * One ordered correction list, validated for shape and bound here.
 *
 * The shared segmentation owns the geometry rules — an unknown id, a split
 * outside the sheet or a rectangle with no ink — so this layer only keeps the
 * list bounded and each entry a plain object with a known kind. Details stay
 * with the code that can still see the pixels.
 */
function correctionsField(value) {
  if (!Array.isArray(value)) {
    throw new AtlasError("invalid_argument", "corrections must be an array", {
      path: "arguments.corrections",
    });
  }
  if (value.length > MAX_SUGGEST_CORRECTIONS) {
    throw new AtlasError(
      "too_many_corrections",
      `at most ${MAX_SUGGEST_CORRECTIONS} corrections may be applied per call, got ${value.length}`,
      { path: "arguments.corrections", max_corrections: MAX_SUGGEST_CORRECTIONS },
    );
  }
  return value.map((correction, index) => {
    const label = `corrections[${index}]`;
    if (!isPlainObject(correction)) {
      throw new AtlasError("invalid_argument", `arguments.${label} must be an object`, {
        path: `arguments.${label}` },
      );
    }
    if (!SUGGEST_CORRECTION_KINDS.includes(correction.kind)) {
      throw new AtlasError(
        "invalid_argument",
        `arguments.${label}.kind must be one of ${SUGGEST_CORRECTION_KINDS.join(", ")}`,
        { path: `arguments.${label}.kind` },
      );
    }
    return correction;
  });
}

/**
 * One asset-id prefix safe to concatenate with a proposal's short hash.
 *
 * A suggested region has no authored name, so the tool never invents one. A
 * caller that wants ready-to-apply `create` changes passes the prefix it wants,
 * and every emitted id stays inside the document asset grammar.
 */
function assetPrefixField(value) {
  if (typeof value !== "string" || !/^[A-Za-z_][A-Za-z0-9_.:-]{0,119}$/.test(value)) {
    throw new AtlasError(
      "invalid_argument",
      "arguments.asset_prefix must start with a letter or underscore and carry at most 120 id characters, so prefix plus an eight-character proposal hash stays inside the asset id grammar",
      { path: "arguments.asset_prefix" },
    );
  }
  return value;
}

// --- apply arguments --------------------------------------------------------

/** One document asset id, with a stated field name. */
function assetField(value, field) {
  if (typeof value !== "string" || !ASSET_ID_PATTERN.test(value)) {
    throw new AtlasError(
      "invalid_argument",
      `arguments.${field} must match the document asset id grammar`,
      { path: `arguments.${field}` },
    );
  }
  return value;
}

/** One attachment, slot or skin id, with a stated field name. */
function idField(value, field) {
  if (typeof value !== "string" || !ID_PATTERN.test(value)) {
    throw new AtlasError(
      "invalid_argument",
      `arguments.${field} must be an id of at most 128 characters starting with a letter or underscore`,
      { path: `arguments.${field}` },
    );
  }
  return value;
}

/** One bounded finite coordinate, with a stated field name. */
function coordinateField(value, field) {
  if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > MAX_COORDINATE) {
    throw new AtlasError(
      "invalid_argument",
      `arguments.${field} must be a finite number within ±${MAX_COORDINATE}`,
      { path: `arguments.${field}` },
    );
  }
  return value;
}

/** One bounded optional string member, with a stated field name. */
function textField(value, field, max) {
  if (typeof value !== "string" || value.length === 0 || value.length > max) {
    throw new AtlasError(
      "invalid_argument",
      `arguments.${field} must be a non-empty string of at most ${max} characters`,
      { path: `arguments.${field}` },
    );
  }
  return value;
}

/** One source-pixel rectangle named by a change, in page or source pixels. */
function changeRectField(value, field) {
  if (!isPlainObject(value)) {
    throw new AtlasError("invalid_argument", `arguments.${field} must be a rectangle object`, {
      path: `arguments.${field}`,
    });
  }
  for (const key of Object.keys(value)) {
    if (!["x", "y", "width", "height"].includes(key)) {
      throw new AtlasError(
        "invalid_argument",
        `unknown argument ${key} for ${field}; allowed: x, y, width, height`,
        { path: `arguments.${field}.${key}` },
      );
    }
  }
  return {
    x: integerField(value.x, `${field}.x`, { min: 0, max: MAX_PAGE_DIMENSION }),
    y: integerField(value.y, `${field}.y`, { min: 0, max: MAX_PAGE_DIMENSION }),
    width: integerField(value.width, `${field}.width`, { min: 1, max: MAX_PAGE_DIMENSION }),
    height: integerField(value.height, `${field}.height`, { min: 1, max: MAX_PAGE_DIMENSION }),
  };
}

/** One source size named by a change, in source pixels. */
function changeSizeField(value, field) {
  if (!isPlainObject(value)) {
    throw new AtlasError("invalid_argument", `arguments.${field} must be a size object`, {
      path: `arguments.${field}`,
    });
  }
  for (const key of Object.keys(value)) {
    if (!["width", "height"].includes(key)) {
      throw new AtlasError(
        "invalid_argument",
        `unknown argument ${key} for ${field}; allowed: width, height`,
        { path: `arguments.${field}.${key}` },
      );
    }
  }
  return {
    width: integerField(value.width, `${field}.width`, { min: 1, max: MAX_PAGE_DIMENSION }),
    height: integerField(value.height, `${field}.height`, { min: 1, max: MAX_PAGE_DIMENSION }),
  };
}

/** One source-pixel pivot named by a change. */
function changePivotField(value, field) {
  if (!isPlainObject(value)) {
    throw new AtlasError("invalid_argument", `arguments.${field} must be a pivot object`, {
      path: `arguments.${field}`,
    });
  }
  for (const key of Object.keys(value)) {
    if (!["x", "y"].includes(key)) {
      throw new AtlasError(
        "invalid_argument",
        `unknown argument ${key} for ${field}; allowed: x, y`,
        { path: `arguments.${field}.${key}` },
      );
    }
  }
  return {
    x: coordinateField(value.x, `${field}.x`),
    y: coordinateField(value.y, `${field}.y`),
  };
}

/** One document attachment pivot override, in the document's own shape. */
function documentPivotField(value, field) {
  if (!isPlainObject(value)) {
    throw new AtlasError("invalid_argument", `arguments.${field} must be a pivot object`, {
      path: `arguments.${field}`,
    });
  }
  for (const key of Object.keys(value)) {
    if (!["offset", "rotation_rad"].includes(key)) {
      throw new AtlasError(
        "invalid_argument",
        `unknown argument ${key} for ${field}; allowed: offset, rotation_rad`,
        { path: `arguments.${field}.${key}` },
      );
    }
  }
  const offset = value.offset;
  if (!isPlainObject(offset)) {
    throw new AtlasError("invalid_argument", `arguments.${field}.offset must be { x, y }`, {
      path: `arguments.${field}.offset`,
    });
  }
  for (const key of Object.keys(offset)) {
    if (!["x", "y"].includes(key)) {
      throw new AtlasError(
        "invalid_argument",
        `unknown argument ${key} for ${field}.offset; allowed: x, y`,
        { path: `arguments.${field}.offset.${key}` },
      );
    }
  }
  return {
    offset: {
      x: coordinateField(offset.x, `${field}.offset.x`),
      y: coordinateField(offset.y, `${field}.offset.y`),
    },
    rotation_rad: coordinateField(value.rotation_rad, `${field}.rotation_rad`),
  };
}

/** One displayed-size override, in rig units. */
function documentSizeField(value, field) {
  if (!isPlainObject(value)) {
    throw new AtlasError("invalid_argument", `arguments.${field} must be a size object`, {
      path: `arguments.${field}`,
    });
  }
  for (const key of Object.keys(value)) {
    if (!["x", "y"].includes(key)) {
      throw new AtlasError(
        "invalid_argument",
        `unknown argument ${key} for ${field}; allowed: x, y`,
        { path: `arguments.${field}.${key}` },
      );
    }
  }
  const size = {
    x: coordinateField(value.x, `${field}.x`),
    y: coordinateField(value.y, `${field}.y`),
  };
  if (!(size.x > 0) || !(size.y > 0)) {
    throw new AtlasError("invalid_argument", `arguments.${field} must be positive`, {
      path: `arguments.${field}`,
    });
  }
  return size;
}

/** One document placement binding an atlas region to an attachment. */
function parsePlacement(value, index) {
  const label = `placements[${index}]`;
  if (!isPlainObject(value)) {
    throw new AtlasError("invalid_argument", `arguments.${label} must be an object`, {
      path: `arguments.${label}`,
    });
  }
  const allowed = ["attachment", "slot", "asset", "name", "size", "pivot"];
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      throw new AtlasError(
        "invalid_argument",
        `unknown argument ${key} for ${label}; allowed: ${allowed.join(", ")}`,
        { path: `arguments.${label}.${key}` },
      );
    }
  }
  const placement = {
    attachment: idField(value.attachment, `${label}.attachment`),
    slot: idField(value.slot, `${label}.slot`),
    asset: assetField(value.asset, `${label}.asset`),
  };
  if (value.name !== undefined) placement.name = textField(value.name, `${label}.name`, MAX_NAME_CHARS);
  if (value.size !== undefined) placement.size = documentSizeField(value.size, `${label}.size`);
  if (value.pivot !== undefined) placement.pivot = documentPivotField(value.pivot, `${label}.pivot`);
  return placement;
}

/** One ordered record change. */
function parseAtlasChange(value, index) {
  const label = `changes[${index}]`;
  if (!isPlainObject(value)) {
    throw new AtlasError("invalid_argument", `arguments.${label} must be an object`, {
      path: `arguments.${label}`,
    });
  }
  const kind = value.kind;
  if (typeof kind !== "string" || !ATLAS_CHANGE_KINDS.includes(kind)) {
    throw new AtlasError(
      "invalid_argument",
      `arguments.${label}.kind must be one of ${ATLAS_CHANGE_KINDS.join(", ")}`,
      { path: `arguments.${label}.kind` },
    );
  }
  const allowed = {
    create: [
      "kind",
      "asset",
      "path",
      "x",
      "y",
      "width",
      "height",
      "source",
      "trim",
      "rotated",
      "pivot",
    ],
    crop: ["kind", "asset", "rect"],
    rename: ["kind", "from", "to", "document"],
    adjust: ["kind", "asset", "x", "y", "source", "rotated", "trim", "pivot"],
    import: ["kind", "from"],
  }[kind];
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      throw new AtlasError(
        "invalid_argument",
        `unknown argument ${key} for ${kind}; allowed: ${allowed.join(", ")}`,
        { path: `arguments.${label}.${key}` },
      );
    }
  }
  if (kind === "import") {
    return { kind, from: pathField(value.from, `${label}.from`) };
  }
  if (kind === "rename") {
    const change = {
      kind,
      from: assetField(value.from, `${label}.from`),
      to: assetField(value.to, `${label}.to`),
      document: value.document === undefined ? false : booleanField(value.document, `${label}.document`),
    };
    return change;
  }
  const change = { kind, asset: assetField(value.asset, `${label}.asset`) };
  if (kind === "crop") {
    if (!Object.hasOwn(value, "rect")) {
      throw new AtlasError(
        "invalid_argument",
        `arguments.${label}.rect must be a rectangle, or null to clear the trim`,
        { path: `arguments.${label}.rect` },
      );
    }
    change.rect = value.rect === null ? null : changeRectField(value.rect, `${label}.rect`);
    return change;
  }
  if (kind === "create") {
    for (const key of ["x", "y", "width", "height"]) {
      const min = key === "width" || key === "height" ? 1 : 0;
      change[key] = integerField(value[key], `${label}.${key}`, {
        min,
        max: MAX_PAGE_DIMENSION,
      });
    }
    if (value.path !== undefined) {
      change.path = textField(value.path, `${label}.path`, MAX_SOURCE_PATH_CHARS);
    }
  } else {
    if (value.x !== undefined) {
      change.x = integerField(value.x, `${label}.x`, { min: 0, max: MAX_PAGE_DIMENSION });
    }
    if (value.y !== undefined) {
      change.y = integerField(value.y, `${label}.y`, { min: 0, max: MAX_PAGE_DIMENSION });
    }
    if (value.x === undefined && value.y === undefined && value.source === undefined
      && value.rotated === undefined && value.trim === undefined && value.pivot === undefined) {
      throw new AtlasError(
        "invalid_argument",
        `arguments.${label} must change at least one of x, y, source, rotated, trim or pivot`,
        { path: `arguments.${label}` },
      );
    }
  }
  if (value.source !== undefined) change.source = changeSizeField(value.source, `${label}.source`);
  if (value.rotated !== undefined) {
    if (!QUARTER_TURNS.includes(value.rotated)) {
      throw new AtlasError(
        "invalid_argument",
        `arguments.${label}.rotated must be one of ${QUARTER_TURNS.join(", ")}`,
        { path: `arguments.${label}.rotated` },
      );
    }
    change.rotated = value.rotated;
  }
  if (Object.hasOwn(value, "trim")) {
    change.trim = value.trim === null ? null : changeRectField(value.trim, `${label}.trim`);
  }
  if (Object.hasOwn(value, "pivot")) {
    change.pivot = value.pivot === null ? null : changePivotField(value.pivot, `${label}.pivot`);
  }
  return change;
}

/** One ordered change list. */
function parseAtlasChanges(value) {
  if (!Array.isArray(value) || value.length === 0) {
    throw new AtlasError("invalid_argument", "changes must be a non-empty array", {
      path: "arguments.changes",
    });
  }
  if (value.length > MAX_APPLY_CHANGES) {
    throw new AtlasError(
      "too_many_changes",
      `at most ${MAX_APPLY_CHANGES} changes may be applied per call, got ${value.length}`,
      { path: "arguments.changes", max_changes: MAX_APPLY_CHANGES },
    );
  }
  return value.map((change, index) => parseAtlasChange(change, index));
}

/** One `apply` argument object. */
function parseApplyArguments(args) {
  if (args.path === undefined) {
    throw new AtlasError("invalid_argument", "apply needs one record path in path", {
      path: "arguments.path",
    });
  }
  const path = pathField(args.path, "path");
  // A lock, an unlock or a placement is a complete edit: an empty change list
  // is refused only when the call names no other work, so applying a record as
  // read needs no no-op adjustment per region.
  const locksRequested =
    (Array.isArray(args.lock) && args.lock.length > 0) ||
    (Array.isArray(args.unlock) && args.unlock.length > 0);
  const placementsRequested = Array.isArray(args.placements) && args.placements.length > 0;
  const emptyChanges =
    args.changes === undefined || (Array.isArray(args.changes) && args.changes.length === 0);
  const request = {
    operation: "apply",
    paths: [path],
    path,
    // A file-only edit names no document revision, so an omitted value stays
    // omitted instead of being invented; the record digest check still guards
    // the bytes it read.
    base_revision:
      args.base_revision === undefined
        ? undefined
        : integerField(args.base_revision, "base_revision", {
            min: 0,
            max: MAX_JS_SAFE_INTEGER,
          }),
    preview: args.preview === undefined ? false : booleanField(args.preview, "preview"),
    changes:
      emptyChanges && (locksRequested || placementsRequested)
        ? []
        : parseAtlasChanges(args.changes),
  };
  if (args.sheet !== undefined) request.sheet = assetField(args.sheet, "sheet");
  if (args.sheet_path !== undefined) request.sheet_path = pathField(args.sheet_path, "sheet_path");
  if (args.skin !== undefined) request.skin = idField(args.skin, "skin");
  if (args.placements !== undefined) {
    if (!Array.isArray(args.placements)) {
      throw new AtlasError("invalid_argument", "placements must be an array", {
        path: "arguments.placements",
      });
    }
    if (args.placements.length > MAX_PLACEMENTS) {
      throw new AtlasError(
        "too_many_placements",
        `at most ${MAX_PLACEMENTS} placements may be applied per call, got ${args.placements.length}`,
        { path: "arguments.placements", max_placements: MAX_PLACEMENTS },
      );
    }
    request.placements = args.placements.map((placement, index) =>
      parsePlacement(placement, index),
    );
  }
  for (const key of ["lock", "unlock"]) {
    if (args[key] === undefined) continue;
    if (!Array.isArray(args[key])) {
      throw new AtlasError("invalid_argument", `${key} must be an array of attachment ids`, {
        path: `arguments.${key}`,
      });
    }
    if (args[key].length > MAX_LOCK_ATTACHMENTS) {
      throw new AtlasError(
        "too_many_locks",
        `at most ${MAX_LOCK_ATTACHMENTS} attachments may be ${key === "lock" ? "locked" : "unlocked"} per call, got ${args[key].length}`,
        { path: `arguments.${key}`, max_locks: MAX_LOCK_ATTACHMENTS },
      );
    }
    const ids = [];
    for (const [index, value] of args[key].entries()) {
      const id = idField(value, `${key}[${index}]`);
      if (!ids.includes(id)) ids.push(id);
    }
    if (ids.length > 0) request[key] = ids;
  }
  for (const id of request.lock ?? []) {
    if ((request.unlock ?? []).includes(id)) {
      throw new AtlasError(
        "invalid_argument",
        `${id} cannot be both locked and unlocked by one call`,
        { path: "arguments.lock", attachment: id },
      );
    }
  }
  return request;
}

// --- record reading ---------------------------------------------------------

/** One positive integer dimension from a record member. */
function recordDimension(value, field, path, max) {
  if (!Number.isSafeInteger(value) || value < 1 || value > max) {
    throw new AtlasError(
      "invalid_atlas",
      `${path}: ${field} must be an integer in 1..${max}`,
      { path, field },
    );
  }
  return value;
}

/** One non-negative rectangle from a record member. */
function recordRect(value, field, path) {
  if (!isPlainObject(value)) {
    throw new AtlasError("invalid_atlas", `${path}: ${field} must be an object`, {
      path,
      field,
    });
  }
  const rect = {};
  for (const key of ["x", "y", "width", "height"]) {
    const member = value[key];
    const min = key === "width" || key === "height" ? 1 : 0;
    if (!Number.isSafeInteger(member) || member < min || member > MAX_PAGE_DIMENSION) {
      throw new AtlasError(
        "invalid_atlas",
        `${path}: ${field}.${key} must be an integer in ${min}..${MAX_PAGE_DIMENSION}`,
        { path, field },
      );
    }
    rect[key] = member;
  }
  return rect;
}

/** Validate one region of one record. */
function validateRegion(record, path, index, size) {
  if (!isPlainObject(record)) {
    throw new AtlasError("invalid_atlas", `${path}: regions[${index}] must be an object`, {
      path,
      region: index,
    });
  }
  if (typeof record.asset !== "string" || !ASSET_ID_PATTERN.test(record.asset)) {
    throw new AtlasError(
      "invalid_atlas",
      `${path}: regions[${index}].asset must match the document asset id grammar`,
      { path, region: index },
    );
  }
  const asset = record.asset;
  for (const key of ["x", "y", "width", "height"]) {
    const value = record[key];
    const min = key === "width" || key === "height" ? 1 : 0;
    if (!Number.isSafeInteger(value) || value < min || value > MAX_PAGE_DIMENSION) {
      throw new AtlasError(
        "invalid_atlas",
        `${path}: region ${asset} has an invalid ${key}`,
        { path, asset, region: index },
      );
    }
  }
  const { x, y, width, height } = record;
  if (x + width > size.width || y + height > size.height) {
    throw new AtlasError(
      "region_out_of_bounds",
      `${path}: region ${asset} at ${x}:${y} ${width}x${height} leaves the ${size.width}x${size.height} sheet`,
      { path, asset, region: [x, y, width, height], size },
    );
  }
  let source;
  if (record.source === undefined) {
    source = { width, height };
  } else {
    if (!isPlainObject(record.source)) {
      throw new AtlasError("invalid_atlas", `${path}: region ${asset} source must be an object`, {
        path,
        asset,
      });
    }
    source = {
      width: recordDimension(record.source.width, "source.width", path, MAX_PAGE_DIMENSION),
      height: recordDimension(record.source.height, "source.height", path, MAX_PAGE_DIMENSION),
    };
  }
  let trim = null;
  if (record.trim !== undefined && record.trim !== null) {
    trim = recordRect(record.trim, "trim", path);
    if (trim.x + trim.width > source.width || trim.y + trim.height > source.height) {
      throw new AtlasError(
        "trim_out_of_bounds",
        `${path}: region ${asset} trim ${trim.x}:${trim.y} ${trim.width}x${trim.height} leaves the ${source.width}x${source.height} source`,
        { path, asset, trim, source },
      );
    }
  }
  let rotated = 0;
  if (record.rotated !== undefined && record.rotated !== null) {
    if (!QUARTER_TURNS.includes(record.rotated)) {
      throw new AtlasError(
        "invalid_atlas",
        `${path}: region ${asset} rotated must be one of ${QUARTER_TURNS.join(", ")}`,
        { path, asset, rotated: record.rotated },
      );
    }
    rotated = record.rotated;
  }
  let pivot = null;
  if (record.pivot !== undefined && record.pivot !== null) {
    if (
      !isPlainObject(record.pivot) ||
      !Number.isFinite(record.pivot.x) ||
      !Number.isFinite(record.pivot.y)
    ) {
      throw new AtlasError(
        "invalid_atlas",
        `${path}: region ${asset} pivot must be { x, y } numbers in source pixels`,
        { path, asset },
      );
    }
    pivot = { x: record.pivot.x, y: record.pivot.y };
  }
  if (rotated !== 0) {
    const expected = rotated === 180 ? source : { width: source.height, height: source.width };
    if (width !== expected.width || height !== expected.height) {
      throw new AtlasError(
        "rotated_dimensions",
        `${path}: region ${asset} is rotated ${rotated} but its ${width}x${height} cell does not match the ${expected.width}x${expected.height} rotated source`,
        { path, asset, rotated, cell: { width, height }, source },
      );
    }
  }
  let declaredPath = null;
  if (record.path !== undefined && record.path !== null) {
    if (typeof record.path !== "string" || record.path.length === 0) {
      throw new AtlasError(
        "invalid_atlas",
        `${path}: region ${asset} path must be a non-empty string or null`,
        { path, asset },
      );
    }
    declaredPath = record.path;
  }
  return { asset, path: declaredPath, x, y, width, height, source, trim, rotated, pivot };
}

/** Validate one parsed atlas metadata record. */
function validateRecord(record, path) {
  if (!isPlainObject(record)) {
    throw new AtlasError("invalid_atlas", `${path} does not contain a JSON object`, { path });
  }
  if (record.format !== ATLAS_FORMAT) {
    throw new AtlasError(
      "invalid_atlas",
      `${path} is not an ${ATLAS_FORMAT} record`,
      { path, format: typeof record.format === "string" ? record.format : null },
    );
  }
  const version = record.version;
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new AtlasError("invalid_atlas", `${path} has no integer version`, { path });
  }
  if (version > ATLAS_MAX_VERSION) {
    throw new AtlasError(
      "unsupported_version",
      `${path} is ${ATLAS_FORMAT} version ${version}; this reader understands 1..${ATLAS_MAX_VERSION}`,
      { path, version, max_version: ATLAS_MAX_VERSION },
    );
  }
  // The sheet path is guarded here, not only when the bytes are read: a record
  // that names a file outside the project root is a broken record, while a
  // sheet that is merely missing stays a page-row state.
  const sheet = declaredImagePath(path, record.image);
  if (sheet === null) {
    throw new AtlasError("invalid_atlas", `${path} has no image path`, { path });
  }
  if (!isPlainObject(record.size)) {
    throw new AtlasError("invalid_atlas", `${path} has no size object`, { path });
  }
  const size = {
    width: recordDimension(record.size.width, "size.width", path, MAX_PAGE_DIMENSION),
    height: recordDimension(record.size.height, "size.height", path, MAX_PAGE_DIMENSION),
  };
  if (size.width * size.height > MAX_PAGE_PIXELS) {
    throw new AtlasError(
      "invalid_atlas",
      `${path} sheet is ${size.width}x${size.height}, above the ${MAX_PAGE_PIXELS} pixel bound`,
      { path, size },
    );
  }
  let padding = ATLAS_PADDING;
  if (record.padding !== undefined) {
    if (!Number.isSafeInteger(record.padding) || record.padding < 0 || record.padding > 64) {
      throw new AtlasError("invalid_atlas", `${path} padding must be an integer in 0..64`, {
        path,
      });
    }
    padding = record.padding;
  }
  if (!Array.isArray(record.regions)) {
    throw new AtlasError("invalid_atlas", `${path} has no regions array`, { path });
  }
  if (record.regions.length > MAX_PAGE_REGIONS) {
    throw new AtlasError(
      "too_many_regions",
      `${path} declares ${record.regions.length} regions, above the ${MAX_PAGE_REGIONS} bound`,
      { path, max_regions: MAX_PAGE_REGIONS },
    );
  }
  const regions = [];
  const seen = new Set();
  record.regions.forEach((regionRecord, index) => {
    const region = validateRegion(regionRecord, path, index, size);
    if (seen.has(region.asset)) {
      throw new AtlasError(
        "duplicate_asset",
        `${path} declares region ${region.asset} twice; one asset is one region per sheet`,
        { path, asset: region.asset },
      );
    }
    seen.add(region.asset);
    regions.push(region);
  });
  // A stable order independent of how the sheet was written: asset id.
  regions.sort((left, right) => (left.asset < right.asset ? -1 : left.asset > right.asset ? 1 : 0));
  return {
    path,
    format: record.format,
    version,
    image: record.image,
    sheet,
    size,
    padding,
    regions,
    assets: Array.isArray(record.assets) ? record.assets.length : null,
  };
}

/**
 * Read and validate one atlas record below the project root.
 *
 * @param {string} root Canonical project root.
 * @param {string} requested Normalized root-relative record path.
 * @returns {Promise<object>} Validated page.
 */
async function loadPage(root, requested) {
  if (!requested.toLowerCase().endsWith(".json")) {
    throw new AtlasError(
      "unsupported_format",
      `${requested} is not a .json atlas metadata file`,
      { path: requested },
    );
  }
  const file = await resolveProjectFile(root, requested);
  if (file.info.size > MAX_ATLAS_BYTES) {
    throw new AtlasError(
      "file_too_large",
      `${file.relative} is ${file.info.size} bytes, above the ${MAX_ATLAS_BYTES} byte metadata bound`,
      { path: file.relative },
    );
  }
  const text = await readFile(file.path, "utf8");
  if (Buffer.byteLength(text, "utf8") > MAX_ATLAS_BYTES) {
    throw new AtlasError(
      "file_too_large",
      `${file.relative} is above the ${MAX_ATLAS_BYTES} byte metadata bound`,
      { path: file.relative },
    );
  }
  let record;
  try {
    record = JSON.parse(text);
  } catch (error) {
    throw new AtlasError("invalid_atlas", `${file.relative} is not valid JSON: ${error.message}`, {
      path: file.relative,
    });
  }
  // The parsed object and the exact text stay beside the validated view: the
  // authoring path re-uses untouched members verbatim, restores the previous
  // bytes when a document commit is refused after the record was written, and
  // compares this digest with the file again before it writes, so a record
  // another editor replaced in between is refused instead of overwritten.
  const validated = validateRecord(record, file.relative);
  return {
    ...validated,
    raw: record,
    text,
    digest: sha256(Buffer.from(text, "utf8")),
  };
}

/**
 * Root-relative path of the sheet one record names, guarded by the project.
 *
 * The sheet path is resolved relative to the record that names it, exactly like
 * a document texture path is resolved relative to its document, so one atlas
 * folder can be moved without rewriting the record. A path that leaves the
 * project root or is absolute is refused here, before any bytes are opened.
 *
 * @returns {string} Normalized root-relative sheet path.
 */
function declaredImagePath(pagePath, image) {
  if (typeof image !== "string" || image.length === 0) return null;
  const base = posix.dirname(pagePath);
  const value = image.replace(/^\.\//, "");
  try {
    return parseProjectPath(base === "." ? value : `${base}/${value}`);
  } catch (error) {
    if (error instanceof ProjectError) {
      throw new AtlasError(
        error.code,
        `${pagePath} names sheet ${image}: ${error.message}`,
        { path: pagePath, image },
      );
    }
    throw error;
  }
}

/**
 * Read one sheet's leading bytes and measured header dimensions.
 *
 * @returns {Promise<{path: string, bytes: number, width: number, height: number,
 *   format: 'png'|'webp', sha256?: string}>}
 */
async function sheetHeader(root, page, includeSha256) {
  const path = page.sheet;
  const file = await resolveProjectFile(root, path);
  if (file.info.size > MAX_PAGE_BYTES) {
    throw new AtlasError(
      "file_too_large",
      `${file.relative} is ${file.info.size} bytes, above the ${MAX_PAGE_BYTES} byte sheet bound`,
      { path: file.relative },
    );
  }
  const length = includeSha256 === true ? file.info.size : Math.min(30, file.info.size);
  const head = Buffer.alloc(length);
  const handle = await openFile(file.path, "r");
  try {
    if (length > 0) await handle.read(head, 0, length, 0);
  } finally {
    await handle.close();
  }
  const summary = { path, bytes: file.info.size };
  if (includeSha256 === true) summary.sha256 = sha256(head);
  const header = pngOrWebpHeader(head, file.relative);
  return { ...summary, ...header };
}

/** Measured dimensions of one sheet header, without importing a decoder. */
function pngOrWebpHeader(bytes, path) {
  const tag = (index) => bytes.toString("latin1", index, index + 4);
  let format = null;
  let width = 0;
  let height = 0;
  if (bytes.length >= 24 && bytes.readUInt32BE(8) === 13 && tag(12) === "IHDR") {
    format = "png";
    width = bytes.readUInt32BE(16);
    height = bytes.readUInt32BE(20);
  } else if (bytes.length >= 30 && tag(0) === "RIFF" && tag(8) === "WEBP") {
    format = "webp";
    const chunk = tag(12);
    if (chunk === "VP8X") {
      width = 1 + bytes.readUIntLE(24, 3);
      height = 1 + bytes.readUIntLE(27, 3);
    } else if (chunk === "VP8L" && bytes[20] === 0x2f) {
      const packed = bytes.readUInt32LE(21);
      width = 1 + (packed & 0x3fff);
      height = 1 + ((packed >>> 14) & 0x3fff);
    } else if (chunk === "VP8 ") {
      width = bytes.readUInt16LE(26) & 0x3fff;
      height = bytes.readUInt16LE(28) & 0x3fff;
    }
  }
  if (
    format === null ||
    width < 1 ||
    height < 1 ||
    width > MAX_PAGE_DIMENSION ||
    height > MAX_PAGE_DIMENSION ||
    width * height > MAX_PAGE_PIXELS
  ) {
    throw new AtlasError(
      "image_unreadable",
      `${path} is not a PNG or WebP sheet within the ${MAX_PAGE_DIMENSION} pixel and ${MAX_PAGE_PIXELS} pixel bounds`,
      { path },
    );
  }
  return { format, width, height };
}

/**
 * Decode one sheet, bounded by the page header and the record's own size.
 *
 * Only PNG is decoded: alpha coverage and the labelled preview both read the
 * pixels, and no WebP decoder exists in this Node process.
 */
async function decodeSheet(root, page, cache) {
  const path = page.sheet;
  const cached = cache.get(path);
  if (cached !== undefined) return cached;
  const file = await resolveProjectFile(root, path);
  if (file.info.size > MAX_PAGE_BYTES) {
    throw new AtlasError(
      "file_too_large",
      `${file.relative} is ${file.info.size} bytes, above the ${MAX_PAGE_BYTES} byte sheet bound`,
      { path: file.relative },
    );
  }
  const bytes = await readFile(file.path);
  const header = pngOrWebpHeader(bytes, file.relative);
  if (header.format !== "png") {
    throw new AtlasError(
      "unsupported_format",
      `${file.relative} is WebP; alpha coverage and the labelled preview decode PNG bytes only`,
      { path: file.relative, mime: "image/webp" },
    );
  }
  if (header.width !== page.size.width || header.height !== page.size.height) {
    throw new AtlasError(
      "sheet_size_mismatch",
      `${file.relative} is ${header.width}x${header.height} but ${page.path} declares ${page.size.width}x${page.size.height}`,
      {
        path: file.relative,
        sheet: { width: header.width, height: header.height },
        declared: page.size,
      },
    );
  }
  let image;
  try {
    image = decodePng(bytes);
  } catch (error) {
    throw new AtlasError(
      "image_unreadable",
      `${file.relative} could not be decoded: ${error.message}`,
      { path: file.relative },
    );
  }
  cache.set(path, image);
  return image;
}

// --- pixels -----------------------------------------------------------------

/** Copy one whole-pixel rectangle out of a decoded RGBA image. */
function cropImage(image, x, y, width, height) {
  const pixels = Buffer.alloc(width * height * 4);
  const rowBytes = width * 4;
  for (let row = 0; row < height; row += 1) {
    const from = ((y + row) * image.width + x) * 4;
    image.pixels.copy(pixels, row * rowBytes, from, from + rowBytes);
  }
  return { width, height, pixels };
}

/** Rotate one decoded image a quarter turn counter-clockwise. */
function rotateQuarterBack(image, turns) {
  let current = image;
  for (let turn = 0; turn < turns; turn += 1) {
    const width = current.height;
    const height = current.width;
    const pixels = Buffer.alloc(width * height * 4);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        // CCW: out(dx, dy) = src(W - 1 - dy, dx), so the source column
        // shrinks as the output row grows and the source row is the output
        // column.
        const from = (x * current.width + (current.width - 1 - y)) * 4;
        const to = (y * width + x) * 4;
        current.pixels.copy(pixels, to, from, from + 4);
      }
    }
    current = { width, height, pixels };
  }
  return current;
}

/** Nearest-neighbour resample of one decoded RGBA image. */
function resampleImage(image, width, height) {
  if (width === image.width && height === image.height) return image;
  const pixels = Buffer.alloc(width * height * 4);
  const columns = Array.from({ length: width }, (_, x) =>
    Math.min(image.width - 1, Math.floor((x * image.width) / width)),
  );
  for (let y = 0; y < height; y += 1) {
    const sourceRow = Math.min(image.height - 1, Math.floor((y * image.height) / height));
    for (let x = 0; x < width; x += 1) {
      const from = (sourceRow * image.width + columns[x]) * 4;
      image.pixels.copy(pixels, (y * width + x) * 4, from, from + 4);
    }
  }
  return { width, height, pixels };
}

/** Alpha coverage and the opaque bounding box of one decoded image. */
function alphaStats(image) {
  let covered = 0;
  let opaque = 0;
  let left = image.width;
  let top = image.height;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      const alpha = image.pixels[(y * image.width + x) * 4 + 3];
      if (alpha === 0) continue;
      covered += 1;
      if (alpha === 255) opaque += 1;
      if (x < left) left = x;
      if (y < top) top = y;
      if (x > right) right = x;
      if (y > bottom) bottom = y;
    }
  }
  const total = image.width * image.height;
  return {
    covered,
    opaque,
    coverage: total === 0 ? 0 : Number((covered / total).toFixed(4)),
    bbox:
      right < 0
        ? null
        : [left, top, right - left + 1, bottom - top + 1],
  };
}

/**
 * Reconstruct one region's source pixels from its sheet cell.
 *
 * The record's `rotated` quarter turns are undone, then `trim` is cropped from
 * the reconstructed source, so the returned `visible` image is what the region
 * looks like before packing. Alpha is measured on the untrimmed source, which
 * keeps its bounding box meaningful next to the record's own coordinates.
 */
function regionPixels(sheet, page, region) {
  const cell = cropImage(sheet, region.x, region.y, region.width, region.height);
  const source = rotateQuarterBack(cell, region.rotated / 90);
  if (source.width !== region.source.width || source.height !== region.source.height) {
    throw new AtlasError(
      "rotated_dimensions",
      `${page.path}: region ${region.asset} reconstructs to ${source.width}x${source.height}, not the declared source ${region.source.width}x${region.source.height}`,
      { path: page.path, asset: region.asset, source: region.source },
    );
  }
  let visible = source;
  if (region.trim !== null) {
    const { x, y, width, height } = region.trim;
    if (x + width > source.width || y + height > source.height) {
      throw new AtlasError(
        "trim_out_of_bounds",
        `${page.path}: region ${region.asset} trim leaves the reconstructed ${source.width}x${source.height} source`,
        { path: page.path, asset: region.asset, trim: region.trim },
      );
    }
    visible = cropImage(source, x, y, width, height);
  }
  return { source, visible, alpha: alphaStats(source) };
}

// --- queries ----------------------------------------------------------------

/** Stable id of one region: the record path and the asset id inside it. */
function regionId(page, region) {
  return `${page.path}#${region.asset}`;
}

/** One compact region row, without a null-valued optional member. */
function regionRow(page, region, alpha) {
  return {
    id: regionId(page, region),
    page: page.path,
    asset: region.asset,
    x: region.x,
    y: region.y,
    width: region.width,
    height: region.height,
    source: region.source,
    ...(region.path === null ? {} : { path: region.path }),
    ...(region.trim === null ? {} : { trim: region.trim }),
    ...(region.rotated === 0 ? {} : { rotated: region.rotated }),
    ...(region.pivot === null ? {} : { pivot: region.pivot }),
    ...(alpha === undefined ? {} : { alpha }),
  };
}

/** One compact page summary. */
function pageSummary(page, header, imageError) {
  const trimmed = page.regions.filter((region) => region.trim !== null).length;
  const rotated = page.regions.filter((region) => region.rotated !== 0).length;
  return {
    page: page.path,
    format: page.format,
    version: page.version,
    size: page.size,
    padding: page.padding,
    regions: page.regions.length,
    trimmed,
    rotated,
    ...(page.assets === null ? {} : { assets: page.assets }),
    image:
      header === null
        ? { path: page.image, readable: false, ...(imageError ?? {}) }
        : { ...header, readable: true },
  };
}

/** Filtered region list in page order, then asset id order. */
function collectRegions(pages, request) {
  const query = request.query === undefined ? null : request.query.toLowerCase();
  const rows = [];
  for (const page of pages) {
    if (request.page !== undefined && page.path !== request.page) continue;
    for (const region of page.regions) {
      if (request.asset !== undefined && region.asset !== request.asset) continue;
      if (query !== null && !region.asset.toLowerCase().includes(query)) continue;
      if (request.trimmed !== undefined && (region.trim !== null) !== request.trimmed) continue;
      if (request.rotated !== undefined && (region.rotated !== 0) !== request.rotated) continue;
      rows.push({ page, region });
    }
  }
  return rows;
}

/** Find one region by its stable id, refusing an id that names no region. */
function regionById(pages, id) {
  const at = id.lastIndexOf("#");
  if (at <= 0) {
    throw new AtlasError(
      "unknown_region",
      `region id ${id} must be "<page path>#<asset>"; read ids from operation: "regions"`,
      { path: "arguments.regions", region: id },
    );
  }
  const pagePath = id.slice(0, at);
  const asset = id.slice(at + 1);
  const page = pages.find((candidate) => candidate.path === pagePath);
  if (page === undefined) {
    throw new AtlasError(
      "unknown_region",
      `region id ${id} names ${pagePath}, which is not among the loaded records`,
      { path: "arguments.regions", region: id, pages: pages.map((candidate) => candidate.path) },
    );
  }
  const region = page.regions.find((candidate) => candidate.asset === asset);
  if (region === undefined) {
    throw new AtlasError(
      "unknown_region",
      `${pagePath} has no region ${asset}`,
      { path: "arguments.regions", region: id, page: pagePath },
    );
  }
  return { page, region };
}

// --- preview composition ----------------------------------------------------

/**
 * Fit one label line into a fixed cell width.
 *
 * The bundled font advances six pixels per character, so a longer line is
 * shortened with an explicit ellipsis rather than clipped into a different
 * label. The leading `keep` characters survive so a stable region id is never
 * cut, and the tail survives so a meaningful suffix such as a file extension
 * or a trim marker still names the artwork. The geometry is recomputed for
 * the shortened lines, which can raise the font scale of a short label.
 */
function fitLine(line, capacity, keep) {
  if (line.length <= capacity) return line;
  const head = Math.max(0, Math.min(keep, capacity - 1));
  const room = capacity - head - 3;
  if (room <= 0) return line.slice(0, capacity);
  const tail = Math.max(1, Math.min(room, Math.ceil(room / 3)));
  const middle = room - tail;
  return `${line.slice(0, head)}${line.slice(head, head + middle)}...${line.slice(-tail)}`;
}

/** Fit every caption line of one cell, keeping only the first line's prefix. */
function fitLines(lines, capacity, keep = 0) {
  return lines.map((line, index) => fitLine(line, capacity, index === 0 ? keep : 0));
}

/**
 * Compose one labelled preview sheet from selected regions.
 *
 * The artwork keeps its own alpha on a transparent backdrop, so a trimmed
 * region shows exactly its opaque pixels. Each cell's caption band reserves
 * room for every caption line and carries the stable short id and asset name,
 * the page coordinates, the original source dimensions and the zoom, trim or
 * rotation markers. Artwork is centred inside the cell, so the reserved gutter
 * keeps neighbouring sprites apart, and no label pixel can reach the artwork
 * or run past the sheet edge.
 *
 * @param {ReadonlyArray<{lines: string[], keep?: number, image: object|null}>} cells
 *   Cells in row-major order; `image: null` renders a hollow cell for a
 *   missing sheet, and `keep` is how many leading characters survive a
 *   shortened first line.
 * @returns {{image: object, geometry: object, chips: object[], texts: string[][]}}
 */
function composePreview(cells, { cellWidth, cellHeight, columns }) {
  const rows = Math.ceil(cells.length / columns);
  let geometry = labelGeometry({
    cell_width: cellWidth,
    cell_height: cellHeight,
    max_chars: 1,
    line_count: PREVIEW_CAPTION_LINES,
  });
  let capacity = Math.max(
    4,
    Math.floor((cellWidth - 2 * geometry.inset) / geometry.advance),
  );
  let texts = cells.map((cell) => fitLines(cell.lines, capacity, cell.keep ?? 0));
  geometry = labelGeometry({
    cell_width: cellWidth,
    cell_height: cellHeight,
    max_chars: texts.reduce(
      (widest, lines) => Math.max(widest, ...lines.map((line) => line.length)),
      1,
    ),
    line_count: PREVIEW_CAPTION_LINES,
  });
  capacity = Math.max(4, Math.floor((cellWidth - 2 * geometry.inset) / geometry.advance));
  texts = cells.map((cell) => fitLines(cell.lines, capacity, cell.keep ?? 0));
  const band = geometry.band_height;
  const width = cellWidth * columns;
  const height = rows * (cellHeight + band);
  const sheet = { width, height, pixels: Buffer.alloc(width * height * 4) };
  const chips = [];
  cells.forEach((cell, index) => {
    const column = index % columns;
    const row = Math.floor(index / columns);
    const originX = column * cellWidth;
    const originY = row * (cellHeight + band);
    if (cell.image !== null) {
      const image = cell.image;
      const x = originX + Math.floor((cellWidth - image.width) / 2);
      const y = originY + Math.floor((cellHeight - image.height) / 2);
      const rowBytes = image.width * 4;
      for (let line = 0; line < image.height; line += 1) {
        image.pixels.copy(
          sheet.pixels,
          ((y + line) * width + x) * 4,
          line * rowBytes,
          line * rowBytes + rowBytes,
        );
      }
    }
    chips.push({
      rect: {
        x: originX,
        y: originY + cellHeight,
        width: cellWidth,
        height: band,
      },
      geometry,
      lines: texts[index],
    });
  });
  const painted = paintChips(sheet, chips);
  return { image: painted.image, geometry, chips: painted.chips, texts };
}

// --- calls ------------------------------------------------------------------

/** Read every named record, refusing the first unreadable one. */
async function loadPages(root, paths) {
  const pages = [];
  const seen = new Set();
  for (const path of paths) {
    const page = await loadPage(root, path);
    if (seen.has(page.path)) continue;
    seen.add(page.path);
    pages.push(page);
  }
  return pages;
}

/** One `pages` page: compact summaries and measured sheet headers. */
async function pagesCall(root, request) {
  const pages = await loadPages(root, request.paths);
  const summaries = [];
  for (const page of pages) {
    let header;
    try {
      header = await sheetHeader(root, page, request.include_sha256 === true);
    } catch (error) {
      if (!(error instanceof ProjectError) && !(error instanceof AtlasError)) throw error;
      // A declared sheet that is missing or unreadable is reported on the page
      // row instead of failing the whole listing: the metadata is still true.
      summaries.push(
        pageSummary(page, null, {
          code: error.code,
          message: error.message,
        }),
      );
      continue;
    }
    summaries.push(pageSummary(page, header));
  }
  return succeed({
    operation: "pages",
    pages: summaries,
    total_pages: summaries.length,
    returned: summaries.length,
    truncated: false,
    limits: limitsOf({ max_pages: MAX_ATLAS_PAGES }),
  });
}

/** Shared limits block, so one reply teaches every bound it obeyed. */
function limitsOf(extra) {
  return {
    max_pages: MAX_ATLAS_PAGES,
    max_atlas_bytes: MAX_ATLAS_BYTES,
    max_page_bytes: MAX_PAGE_BYTES,
    max_page_pixels: MAX_PAGE_PIXELS,
    max_page_regions: MAX_PAGE_REGIONS,
    max_region_limit: MAX_REGION_LIMIT,
    max_preview_cells: MAX_PREVIEW_CELLS,
    max_cell_side: MAX_CELL_SIDE,
    max_preview_pixels: MAX_PREVIEW_PIXELS,
    max_preview_bytes: MAX_PREVIEW_BYTES,
    max_preview_upscale: MAX_PREVIEW_UPSCALE,
    ...(isPlainObject(extra) ? extra : {}),
  };
}

/** One `regions` page: compact rows, filtered, paged and alpha-measured. */
async function regionsCall(root, request) {
  const pages = await loadPages(root, request.paths);
  const selected = collectRegions(pages, request);
  const cursor = request.cursor ?? 0;
  if (cursor > selected.length) {
    throw new AtlasError(
      "cursor_out_of_range",
      `cursor ${cursor} is past the ${selected.length} matching regions`,
      { path: "arguments.cursor", total: selected.length },
    );
  }
  const limit = Math.min(request.limit, MAX_REGION_LIMIT);
  const slice = selected.slice(cursor, cursor + limit);
  const sheets = new Map();
  const rows = [];
  for (const { page, region } of slice) {
    let alpha;
    if (request.include_alpha !== false) {
      try {
        const sheet = await decodeSheet(root, page, sheets);
        alpha = regionPixels(sheet, page, region).alpha;
      } catch (error) {
        if (!(error instanceof AtlasError) && !(error instanceof ProjectError)) throw error;
        alpha = { available: false, code: error.code, message: error.message };
      }
    }
    rows.push(regionRow(page, region, alpha));
  }
  const next = cursor + rows.length;
  return succeed({
    operation: "regions",
    pages: pages.map((page) => ({
      page: page.path,
      size: page.size,
      padding: page.padding,
      regions: page.regions.length,
    })),
    rows,
    total: selected.length,
    returned: rows.length,
    cursor,
    next_cursor: next < selected.length ? next : null,
    truncated: next < selected.length,
    limits: limitsOf(),
  });
}

// --- suggestions -----------------------------------------------------------

/**
 * One page's alpha plane, copied out of a decoded RGBA sheet.
 *
 * The shared segmentation reads only alpha, so one byte per pixel replaces the
 * four-byte decode before the label grid allocates: a 4096 × 4096 page costs
 * 16 MiB here instead of 64 MiB, and the RGBA buffer can be collected.
 */
function alphaPlaneOf(image) {
  const area = image.width * image.height;
  const plane = new Uint8Array(area);
  for (let index = 0; index < area; index += 1) plane[index] = image.pixels[index * 4 + 3];
  return plane;
}

/** The shared segmentation options one `suggest` request resolved. */
function suggestSettings(request) {
  const options = { maxPixels: MAX_PAGE_PIXELS };
  if (request.alpha_cutoff !== undefined) options.alphaCutoff = request.alpha_cutoff;
  if (request.solid_alpha !== undefined) options.solidAlpha = request.solid_alpha;
  if (request.connectivity !== undefined) options.connectivity = request.connectivity;
  if (request.min_area !== undefined) options.minArea = request.min_area;
  if (request.sparse_coverage !== undefined) options.sparseCoverage = request.sparse_coverage;
  if (request.max_regions !== undefined) options.maxRegions = request.max_regions;
  if (request.corrections !== undefined) options.corrections = request.corrections;
  return options;
}

/**
 * One compact proposal row.
 *
 * Only non-null members are emitted. `ambiguities` carries codes alone, so a
 * long detail never pushes a row out of the byte budget; the full detail stays
 * available from the shared segmentation when a caller imports the module.
 * A row names an asset and its ready-to-apply `create` change only when the
 * caller supplied an `asset_prefix`: nothing here invents a region name.
 */
function suggestRow(proposal, request) {
  const row = {
    id: proposal.id,
    rect: proposal.rect,
    pixels: proposal.pixels,
    coverage: proposal.coverage,
    confidence: proposal.confidence,
  };
  if (proposal.manual === true) row.manual = true;
  if (proposal.ambiguities.length > 0) {
    row.ambiguities = proposal.ambiguities.map((entry) => entry.code);
  }
  if (request.asset_prefix !== undefined) {
    row.asset = `${request.asset_prefix}${proposal.id.slice(2)}`;
    row.change = {
      kind: "create",
      asset: row.asset,
      x: proposal.rect.x,
      y: proposal.rect.y,
      width: proposal.rect.width,
      height: proposal.rect.height,
    };
  }
  return row;
}

/** One bounded dropped-component summary, with optional compact rows. */
function suggestDropped(segmentation, request) {
  const reasons = {};
  for (const entry of segmentation.dropped) {
    reasons[entry.reason.code] = (reasons[entry.reason.code] ?? 0) + 1;
  }
  const summary = {
    count: segmentation.stats.dropped,
    reasons,
    truncated: segmentation.droppedTruncated,
  };
  if (request.include_dropped === true) {
    summary.rows = segmentation.dropped.map((entry) => ({
      id: entry.id,
      rect: entry.rect,
      pixels: entry.pixels,
      code: entry.reason.code,
    }));
  }
  return summary;
}

/**
 * One `suggest` page: proposals for one record, corrected, paged and bounded.
 *
 * Read-only in every direction. The record and its sheet are resolved through
 * the shared project guards, the shared segmentation owns the geometry of
 * every merge, split, explicit rectangle, accept and reject, and no document,
 * attachment, lock or revision is read or written, so a suggestion can never
 * infer a pose or bind a bone.
 */
async function suggestCall(root, request) {
  const page = await loadPage(root, request.page);
  const sheets = new Map();
  const image = await decodeSheet(root, page, sheets);
  const alpha = alphaPlaneOf(image);
  sheets.clear();
  let segmentation;
  try {
    segmentation = segmentAlpha(
      { width: image.width, height: image.height, alpha },
      suggestSettings(request),
    );
  } catch (error) {
    // The shared module states the exact correction or image that failed, so
    // the code travels unchanged instead of becoming an atlas_failed string.
    if (error instanceof AlphaSegmentationError) {
      throw new AtlasError(error.code, error.message, { path: "arguments.corrections" });
    }
    throw error;
  }
  const cursor = request.cursor ?? 0;
  const proposals = segmentation.regions;
  if (cursor > proposals.length) {
    throw new AtlasError(
      "cursor_out_of_range",
      `cursor ${cursor} is past the ${proposals.length} proposals`,
      { path: "arguments.cursor", total: proposals.length },
    );
  }
  const rows = [];
  let bytes = 2;
  for (let index = cursor; index < proposals.length; index += 1) {
    if (rows.length >= request.limit) break;
    const row = suggestRow(proposals[index], request);
    const size = Buffer.byteLength(JSON.stringify(row), "utf8") + (rows.length === 0 ? 0 : 1);
    if (rows.length > 0 && bytes + size > MAX_SUGGEST_PAGE_BYTES) break;
    rows.push(row);
    bytes += size;
  }
  const next = cursor + rows.length;
  const body = {
    operation: "suggest",
    page: page.path,
    sheet: { path: page.sheet, width: image.width, height: image.height },
    settings: segmentation.settings,
    stats: segmentation.stats,
    rows,
    total: proposals.length,
    returned: rows.length,
    cursor,
    next_cursor: next < proposals.length ? next : null,
    truncated: next < proposals.length,
    dropped: suggestDropped(segmentation, request),
    limits: limitsOf({
      default_suggest_limit: DEFAULT_SUGGEST_LIMIT,
      max_suggest_limit: MAX_SUGGEST_LIMIT,
      max_suggest_page_bytes: MAX_SUGGEST_PAGE_BYTES,
      max_suggest_corrections: MAX_SUGGEST_CORRECTIONS,
    }),
  };
  // The reply states its own serialized size, measured before this field was
  // added, so a caller can watch a page stay compact without re-serializing it.
  body.bytes = Buffer.byteLength(JSON.stringify(body), "utf8");
  return succeed(body);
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

/**
 * One read-only document snapshot for `links`.
 *
 * The atlas record is not a document member, so this action reads the already
 * open document through the ordinary `animator_inspect` snapshot instead of
 * inventing a second notion of "the open rig". A missing document is
 * `not_loaded`: nothing is opened and no revision moves.
 *
 * @param {{call: Function}} inner Document owner.
 * @returns {Promise<{revision: number, document: object}>}
 */
async function documentSnapshot(inner) {
  const result = await inner.call("animator_inspect", { mode: "snapshot" });
  const envelope = envelopeOf(result);
  if (result?.isError === true || envelope === null || envelope.ok !== true) {
    const error = isPlainObject(envelope?.error) ? envelope.error : {};
    const code = typeof error.code === "string" ? error.code : "not_loaded";
    if (code === "not_loaded") {
      throw new AtlasError(
        "not_loaded",
        "operation links needs an open document; load one with animator_open or animator_project { operation: \"open\" } first",
        { tool: "animator_inspect" },
      );
    }
    throw new AtlasError(
      code,
      typeof error.message === "string" ? error.message : "animator_inspect failed",
    );
  }
  if (!Number.isSafeInteger(envelope.revision) || !isPlainObject(envelope.document)) {
    throw new AtlasError("internal_error", "animator_inspect returned no document or revision");
  }
  return { revision: envelope.revision, document: envelope.document };
}

/** One comparable path: no leading `./`, forward slashes, no `.` segments. */
function comparablePath(value) {
  const normalized = posix.normalize(value.replace(/^\.\//, ""));
  return normalized === "." ? "" : normalized;
}

/** Declared document texture paths, keyed by asset id. */
function texturePathsOf(document) {
  const paths = new Map();
  if (!isPlainObject(document.textures)) return paths;
  for (const [asset, value] of Object.entries(document.textures)) {
    if (typeof value === "string") paths.set(asset, comparablePath(value));
  }
  return paths;
}

/**
 * Every image-bearing attachment in every skin, in document order.
 *
 * One usage keeps the stable identity `<skin>/<slot>#<attachment>`: attachment
 * ids repeat across slot groups and skins, so both are part of the identity
 * rather than context. A geometric attachment carries no `asset` and draws no
 * atlas region, so it never becomes a link candidate.
 */
function rigUsages(document) {
  const slots = new Map();
  for (const slot of Array.isArray(document.slots) ? document.slots : []) {
    if (isPlainObject(slot) && typeof slot.id === "string") slots.set(slot.id, slot);
  }
  const usages = [];
  for (const skin of Array.isArray(document.skins) ? document.skins : []) {
    if (!isPlainObject(skin) || typeof skin.id !== "string" || !Array.isArray(skin.slots)) continue;
    for (const group of skin.slots) {
      if (!isPlainObject(group) || typeof group.slot !== "string") continue;
      const slot = slots.get(group.slot);
      const bone = isPlainObject(slot) && typeof slot.bone === "string" ? slot.bone : null;
      for (const attachment of Array.isArray(group.attachments) ? group.attachments : []) {
        if (!isPlainObject(attachment) || typeof attachment.id !== "string") continue;
        const kind = isPlainObject(attachment.kind) ? attachment.kind : null;
        const kindName = kind !== null && typeof kind.kind === "string" ? kind.kind : null;
        const asset = kind !== null && typeof kind.asset === "string" ? kind.asset : null;
        const region =
          kind !== null &&
          Array.isArray(kind.region) &&
          kind.region.length === 4 &&
          kind.region.every((value) => Number.isSafeInteger(value))
            ? [...kind.region]
            : null;
        usages.push({
          id: `${skin.id}/${group.slot}#${attachment.id}`,
          skin: skin.id,
          slot: group.slot,
          bone,
          attachment: attachment.id,
          kind: kindName,
          asset,
          region,
        });
      }
    }
  }
  return usages;
}

/**
 * How one attachment refers to one atlas region: alias identity plus geometry.
 *
 * Identity alone is not a match, because one sheet is sampled by every
 * attachment that names it while each attachment draws one packed rectangle:
 * testing the alias alone pairs all of them with all regions, a product whose
 * size is attachments times rectangles. When the attachment declares a
 * `region`, only the region at exactly that page rectangle matches; without
 * one the attachment covers the whole page, so the alias alone decides.
 */
function regionMatch(region, usage, texturePaths) {
  if (usage.asset === null) return null;
  const identity = regionIdentity(region, usage, texturePaths);
  if (identity === null) return null;
  return regionRectMatches(region, usage.region) ? identity : null;
}

/** `asset` or `path` identity between one region and one attachment, or null. */
function regionIdentity(region, usage, texturePaths) {
  if (region.asset === usage.asset) return "asset";
  const declared = texturePaths.get(usage.asset) ?? null;
  const regionPath = region.path === null ? null : comparablePath(region.path);
  if (regionPath !== null) {
    if (regionPath === usage.asset) return "path";
    if (declared !== null && regionPath === declared) return "path";
  }
  if (declared !== null && comparablePath(region.asset) === declared) return "path";
  return null;
}

/** Whether a declared attachment rectangle is the region's own page cell. */
function regionRectMatches(region, rect) {
  if (rect === null) return true;
  return (
    region.x === rect[0] &&
    region.y === rect[1] &&
    region.width === rect[2] &&
    region.height === rect[3]
  );
}

/** How many loaded regions occupy exactly one page rectangle. */
function sharedRects(pages) {
  const counts = new Map();
  for (const page of pages) {
    for (const region of page.regions) {
      const key = `${region.x}:${region.y}:${region.width}:${region.height}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return counts;
}

/** The compact region side of one link row. */
function linkRegionSide(page, region, shared) {
  return {
    id: regionId(page, region),
    page: page.path,
    asset: region.asset,
    x: region.x,
    y: region.y,
    width: region.width,
    height: region.height,
    shared_rect: shared,
  };
}

/** The compact attachment side of one link row. */
function linkUsageSide(usage) {
  return {
    id: usage.id,
    skin: usage.skin,
    slot: usage.slot,
    bone: usage.bone,
    attachment: usage.attachment,
    kind: usage.kind,
    asset: usage.asset,
    region: usage.region,
  };
}

/**
 * One bounded page of region-to-usage matches, read in either direction.
 *
 * Without `slot`, `bone` or `attachment` the traversal starts at regions: each
 * selected region reports every attachment that draws it, or one `unused` row
 * when nothing does. With one of those filters it starts at usages: each
 * selected attachment reports the regions it draws, or one `unresolved` row
 * when none of the loaded records holds a match. Both directions accept the
 * same region filters, page from the same integer `cursor`, and never write a
 * revision. Both directions call one predicate, so the forward and reverse
 * walks report the same set of region-to-attachment edges.
 */
async function linksCall(root, request, inner) {
  const pages = await loadPages(root, request.paths);
  const snapshot = await documentSnapshot(inner);
  const texturePaths = texturePathsOf(snapshot.document);
  const usages = rigUsages(snapshot.document).filter((usage) => usage.asset !== null);
  const shared = sharedRects(pages);
  const rectKey = (region) => `${region.x}:${region.y}:${region.width}:${region.height}`;
  const candidates =
    request.regions === undefined
      ? collectRegions(pages, request)
      : request.regions.map((id) => regionById(pages, id));
  const selected =
    request.slot === undefined && request.bone === undefined && request.attachment === undefined
      ? null
      : usages.filter(
          (usage) =>
            (request.slot === undefined || usage.slot === request.slot) &&
            (request.bone === undefined || usage.bone === request.bone) &&
            (request.attachment === undefined || usage.attachment === request.attachment),
        );
  if (selected !== null && selected.length === 0) {
    const filters = [];
    for (const key of ["slot", "bone", "attachment"]) {
      if (request[key] !== undefined) filters.push(`${key} ${request[key]}`);
    }
    throw new AtlasError(
      "not_found",
      `no image attachment belongs to ${filters.join(", ")}`,
      { filters },
    );
  }
  const rows = [];
  const matchedRegions = new Set();
  const matchedUsages = new Set();
  let unusedRegions = 0;
  if (selected === null) {
    for (const { page, region } of candidates) {
      const side = linkRegionSide(page, region, shared.get(rectKey(region)));
      const matches = [];
      for (const usage of usages) {
        const match = regionMatch(region, usage, texturePaths);
        if (match !== null) matches.push({ usage, match });
      }
      if (matches.length === 0) {
        unusedRegions += 1;
        if (request.unused !== false) {
          rows.push({ region: side, usage: null, match: null, unused: true });
        }
        continue;
      }
      if (request.unused === true) continue;
      matchedRegions.add(regionId(page, region));
      for (const { usage, match } of matches) {
        matchedUsages.add(usage.id);
        rows.push({ region: side, usage: linkUsageSide(usage), match });
      }
    }
  } else {
    for (const usage of selected) {
      let matched = false;
      for (const { page, region } of candidates) {
        const match = regionMatch(region, usage, texturePaths);
        if (match === null) continue;
        matched = true;
        matchedRegions.add(regionId(page, region));
        matchedUsages.add(usage.id);
        rows.push({
          region: linkRegionSide(page, region, shared.get(rectKey(region))),
          usage: linkUsageSide(usage),
          match,
        });
      }
      if (!matched) {
        rows.push({ region: null, usage: linkUsageSide(usage), match: null, unresolved: true });
      }
    }
  }
  const cursor = request.cursor ?? 0;
  if (cursor > rows.length) {
    throw new AtlasError(
      "cursor_out_of_range",
      `cursor ${cursor} is past the ${rows.length} matching links`,
      { path: "arguments.cursor", total: rows.length },
    );
  }
  const page = [];
  let bytes = 2;
  for (let index = cursor; index < rows.length; index += 1) {
    if (page.length >= request.limit) break;
    const row = rows[index];
    const size = Buffer.byteLength(JSON.stringify(row), "utf8") + (page.length === 0 ? 0 : 1);
    if (page.length > 0 && bytes + size > MAX_LINK_PAGE_BYTES) break;
    page.push(row);
    bytes += size;
  }
  const next = cursor + page.length;
  const considered = selected === null ? usages.length : selected.length;
  return succeed({
    operation: "links",
    direction: selected === null ? "regions" : "usages",
    document: { revision: snapshot.revision },
    pages: pages.map((entry) => ({
      page: entry.path,
      size: entry.size,
      regions: entry.regions.length,
    })),
    rows: page,
    total: rows.length,
    returned: page.length,
    cursor,
    next_cursor: next < rows.length ? next : null,
    truncated: next < rows.length,
    summary: {
      regions: candidates.length,
      usages: considered,
      matched_regions: matchedRegions.size,
      matched_usages: matchedUsages.size,
      unused_regions: selected === null ? unusedRegions : candidates.length - matchedRegions.size,
      unresolved_usages: considered - matchedUsages.size,
    },
    limits: limitsOf({
      default_link_limit: DEFAULT_LINK_LIMIT,
      max_link_limit: MAX_LINK_LIMIT,
      max_link_regions: MAX_LINK_REGIONS,
      max_link_page_bytes: MAX_LINK_PAGE_BYTES,
    }),
  });
}

/**
 * Refuse a preview save at a path that already belongs to project art.
 *
 * A preview is a review copy, so its target must never be a page's own sheet
 * image or a texture the open document declares. Two declarations of one file
 * are one texture, so the guard compares the normalized paths: a save aimed at
 * a locked alias is refused with the alias ids that hold the lock, and any
 * other source image is refused as art, whether or not bytes are on disk yet.
 *
 * @param {string} requested Normalized relative `save_path` argument.
 * @param {{path: string, relative: string}} target Resolved write target.
 * @param {readonly object[]} pages Loaded atlas pages.
 * @param {object|null} document Open document snapshot, or null when none is.
 * @returns {void}
 */
function previewSaveGuard(requested, target, pages, document) {
  const relative = comparablePath(target.relative);
  const owners = new Map();
  const own = (path, owner) => {
    const key = comparablePath(path);
    if (!key) return;
    const list = owners.get(key) ?? [];
    list.push(owner);
    owners.set(key, list);
  };
  for (const page of pages) {
    own(page.sheet, { kind: "sheet", name: page.path });
  }
  for (const [asset, path] of texturePathsOf(document ?? {})) {
    own(path, { kind: "texture", name: asset });
  }
  const owners_ = owners.get(relative);
  if (owners_ === undefined) return;
  const locked = new Set(
    Array.isArray(document?.locked_assets)
      ? document.locked_assets.filter((asset) => typeof asset === "string")
      : [],
  );
  const aliases = owners_
    .filter((owner) => owner.kind === "texture" && locked.has(owner.name))
    .map((owner) => owner.name)
    .sort();
  if (aliases.length > 0) {
    throw new AtlasError(
      "save_target_locked",
      `${requested} is the locked texture alias ${aliases.join(", ")}; unlock it before a preview writes bytes beside it`,
      { path: "arguments.save_path", aliases },
    );
  }
  const names = [...new Set(owners_.map((owner) => owner.name))].sort();
  throw new AtlasError(
    "save_target_source_image",
    `${requested} is the source image ${names.join(", ")} already declares; a preview never replaces project art`,
    { path: "arguments.save_path", sources: names },
  );
}

/** One labelled preview sheet from selected regions. */
async function previewCall(root, request, inner) {
  const pages = await loadPages(root, request.paths);
  const sheets = new Map();
  let cells;
  if (request.regions !== undefined) {
    cells = request.regions.map((id) => regionById(pages, id));
  } else {
    const selected = collectRegions(pages, request);
    const cursor = request.cursor ?? 0;
    if (cursor > selected.length) {
      throw new AtlasError(
        "cursor_out_of_range",
        `cursor ${cursor} is past the ${selected.length} matching regions`,
        { path: "arguments.cursor", total: selected.length },
      );
    }
    cells = selected.slice(cursor, cursor + request.limit);
  }
  if (cells.length === 0) {
    throw new AtlasError(
      "no_regions",
      "the selection matched no region; read operation: \"regions\" to see what the filter matches",
      { path: request.regions === undefined ? "arguments.query" : "arguments.regions" },
    );
  }
  const columns = Math.min(request.columns ?? Math.min(4, cells.length), cells.length);
  const probe = labelGeometry({
    cell_width: request.cell_width,
    cell_height: request.cell_height,
    max_chars: 1,
    line_count: PREVIEW_CAPTION_LINES,
  });
  // The artwork never touches its cell edge: the reserved gutter keeps
  // neighbouring sprites apart and the caption band clear of the pixels.
  const gutter = probe.padding;
  const prepared = [];
  const reported = [];
  for (const [index, { page, region }] of cells.entries()) {
    let sheet = null;
    let pixels = null;
    try {
      sheet = await decodeSheet(root, page, sheets);
      pixels = regionPixels(sheet, page, region);
    } catch (error) {
      if (!(error instanceof AtlasError) && !(error instanceof ProjectError)) throw error;
      reported.push({
        ...regionRow(page, region, { available: false, code: error.code, message: error.message }),
        rendered: false,
      });
      prepared.push({ image: null, lines: previewLines(page, region), keep: CAPTION_PREFIX_CHARS });
      continue;
    }
    // Small regions are magnified with nearest pixels, bounded so a single
    // frame never fills the sheet with one sprite, and the caption states the
    // applied zoom; larger regions still shrink to fit the cell.
    const areaWidth = Math.max(1, request.cell_width - 2 * gutter);
    const areaHeight = Math.max(1, request.cell_height - 2 * gutter);
    const fit = Math.min(
      areaWidth / pixels.visible.width,
      areaHeight / pixels.visible.height,
      MAX_PREVIEW_UPSCALE,
    );
    const fitted = resampleImage(
      pixels.visible,
      Math.max(1, Math.floor(pixels.visible.width * fit)),
      Math.max(1, Math.floor(pixels.visible.height * fit)),
    );
    const zoom = Number((fitted.width / pixels.visible.width).toFixed(2));
    prepared.push({
      image: fitted,
      lines: previewLines(page, region, zoom),
      keep: CAPTION_PREFIX_CHARS,
    });
    reported.push({
      ...regionRow(page, region, pixels.alpha),
      rendered: true,
      cell: {
        width: fitted.width,
        height: fitted.height,
        scale: zoom,
        source: { width: pixels.visible.width, height: pixels.visible.height },
      },
    });
  }
  const composed = composePreview(prepared, {
    cellWidth: request.cell_width,
    cellHeight: request.cell_height,
    columns,
  });
  if (composed.image.width * composed.image.height > MAX_PREVIEW_PIXELS) {
    throw new AtlasError(
      "preview_too_large",
      `the ${composed.image.width}x${composed.image.height} preview sheet exceeds the ${MAX_PREVIEW_PIXELS} pixel bound; lower cell_width, cell_height or the cell count`,
      { path: "arguments.cell_width" },
    );
  }
  const png = encodePng(composed.image);
  if (png.length > MAX_PREVIEW_BYTES) {
    throw new AtlasError(
      "preview_too_large",
      `the preview PNG is ${png.length} bytes, above the ${MAX_PREVIEW_BYTES} byte bound; lower cell_width, cell_height or the cell count`,
      { bytes: png.length, max_bytes: MAX_PREVIEW_BYTES },
    );
  }
  reported.forEach((row, index) => {
    row.chip = composed.chips[index];
  });
  const body = {
    operation: "preview",
    pages: pages.map((page) => ({ page: page.path, size: page.size, image: page.image })),
    cells: reported,
    returned: reported.length,
    total: cells.length,
    truncated: false,
    columns,
    sheet: {
      width: composed.image.width,
      height: composed.image.height,
      bytes: png.length,
      sha256: sha256(png),
    },
    labels: {
      geometry: composed.geometry,
      texts: composed.texts,
      lines: PREVIEW_CAPTION_LINES,
      gutter,
    },
    limits: limitsOf({ min_cell_side: MIN_CELL_SIDE }),
  };
  if (request.save_path === undefined) return succeedWithImage(body, png);
  // A caller that saves the sheet reviews it as a file. The reply then carries
  // the path and the text receipt only, so no image bytes enter a model
  // context, and the target is refused rather than replaced when it already
  // names project art or an existing file.
  const target = await resolveProjectTarget(root, request.save_path);
  let snapshot = null;
  try {
    snapshot = await documentSnapshot(inner);
  } catch (error) {
    // A review copy needs no open document: the page's own sheet and record
    // paths still guard the target, and a texture the document declares is
    // simply not known yet.
    if (!(error instanceof AtlasError) || error.code !== "not_loaded") throw error;
  }
  previewSaveGuard(request.save_path, target, pages, snapshot?.document ?? null);
  if (target.info !== null) {
    throw new AtlasError(
      "save_target_exists",
      `${request.save_path} already exists; a preview never replaces project bytes`,
      { path: "arguments.save_path" },
    );
  }
  const written = await writeBytesAtomically(target.path, png, null);
  body.sheet.saved = { path: target.relative, bytes: written.bytes, sha256: written.sha256 };
  body.bytes = Buffer.byteLength(JSON.stringify(body), "utf8");
  return succeed(body);
}

// --- record authoring -------------------------------------------------------

/** Normalized deep copy of one validated region. */
function regionModel(region) {
  return {
    asset: region.asset,
    path: region.path,
    x: region.x,
    y: region.y,
    width: region.width,
    height: region.height,
    source: { width: region.source.width, height: region.source.height },
    trim: region.trim === null ? null : { ...region.trim },
    rotated: region.rotated,
    pivot: region.pivot === null ? null : { ...region.pivot },
  };
}

/**
 * Working copy of one validated record that a change mutates in place.
 *
 * The raw parsed record is kept beside the normalized model so a write re-uses
 * every untouched region object as it was read and preserves any member this
 * reader does not know about: an edit is a difference in the record, never a
 * rewrite of it.
 */
function modelOf(page, raw) {
  return {
    raw,
    format: page.format,
    version: page.version,
    image: page.image,
    size: { width: page.size.width, height: page.size.height },
    padding: page.padding,
    assets: Array.isArray(raw.assets)
      ? raw.assets.map((entry) => (isPlainObject(entry) ? { ...entry } : { asset: entry }))
      : null,
    regions: page.regions.map(regionModel),
    touched: new Set(),
  };
}

/** One modelled region by asset id, refusing an undeclared asset. */
function findRegionModel(model, asset, recordPath) {
  const region = model.regions.find((candidate) => candidate.asset === asset);
  if (region === undefined) {
    throw new AtlasError(
      "unknown_region",
      `${recordPath} declares no region ${asset}; read ids from operation: "regions"`,
      { path: recordPath, asset },
    );
  }
  return region;
}

/** Cell extents a source takes after its packing quarter turn. */
function turnedExtents(source, rotated) {
  return rotated === 90 || rotated === 270
    ? { width: source.height, height: source.width }
    : { width: source.width, height: source.height };
}

/** Add one region; the final validation checks its bounds and dimensions. */
function createRegion(model, change, recordPath) {
  if (model.regions.some((region) => region.asset === change.asset)) {
    throw new AtlasError(
      "duplicate_asset",
      `${recordPath} already declares region ${change.asset}; adjust it instead of creating it`,
      { path: recordPath, asset: change.asset },
    );
  }
  const rotated = change.rotated ?? 0;
  const source = change.source ?? turnedExtents(
    { width: change.width, height: change.height },
    rotated,
  );
  const region = {
    asset: change.asset,
    path: change.path ?? null,
    x: change.x,
    y: change.y,
    width: change.width,
    height: change.height,
    source: { width: source.width, height: source.height },
    trim: change.trim ?? null,
    rotated,
    pivot: change.pivot ?? null,
  };
  model.regions.push(region);
  model.touched.add(region.asset);
  if (model.assets !== null && !model.assets.some((entry) => entry.asset === region.asset)) {
    model.assets.push({ asset: region.asset });
  }
  return `created ${region.asset} at ${region.x}:${region.y} ${region.width}x${region.height}`;
}

/** Set or clear one region's opaque sub-rectangle. */
function cropRegion(model, change, recordPath) {
  const region = findRegionModel(model, change.asset, recordPath);
  region.trim = change.rect === null ? null : { ...change.rect };
  model.touched.add(region.asset);
  if (change.rect === null) return `cleared the trim of ${region.asset}`;
  const { x, y, width, height } = change.rect;
  return `cropped ${region.asset} to ${x}:${y} ${width}x${height}`;
}

/**
 * Rename one region, and the page asset index entry that names it.
 *
 * The record's region key is a source-part id, which the document does not
 * carry, so a region rename is record-side unless the caller also asks for the
 * document asset of the same id to be renamed across textures and attachments.
 */
function renameRegion(model, change, recordPath) {
  const declared = model.regions.find((candidate) => candidate.asset === change.from);
  if (change.to !== change.from && model.regions.some((candidate) => candidate.asset === change.to)) {
    throw new AtlasError(
      "duplicate_asset",
      `${recordPath} already declares region ${change.to}`,
      { path: recordPath, asset: change.to },
    );
  }
  if (declared === undefined) {
    if (!change.document) {
      throw new AtlasError(
        "unknown_region",
        `${recordPath} declares no region ${change.from}; pass document: true to rename only the document asset`,
        { path: recordPath, asset: change.from },
      );
    }
    return `renamed document asset ${change.from} to ${change.to}`;
  }
  declared.asset = change.to;
  model.touched.add(change.to);
  if (model.assets !== null) {
    for (const entry of model.assets) if (entry.asset === change.from) entry.asset = change.to;
  }
  return change.document
    ? `renamed region and document asset ${change.from} to ${change.to}`
    : `renamed region ${change.from} to ${change.to}`;
}

/** Move one region, or re-derive its cell from a new source or quarter turn. */
function adjustRegion(model, change, recordPath) {
  const region = findRegionModel(model, change.asset, recordPath);
  const notes = [];
  if (change.source !== undefined) {
    region.source = { width: change.source.width, height: change.source.height };
    notes.push(`source ${region.source.width}x${region.source.height}`);
  }
  if (change.rotated !== undefined) {
    region.rotated = change.rotated;
    notes.push(`rotated ${region.rotated}`);
  }
  // The cell always follows the packed source, exactly like the schema's own
  // quarter-turn edit, so a record can never carry a cell that disagrees.
  const extents = turnedExtents(region.source, region.rotated);
  region.width = extents.width;
  region.height = extents.height;
  if (change.x !== undefined) {
    region.x = change.x;
    notes.push(`x ${region.x}`);
  }
  if (change.y !== undefined) {
    region.y = change.y;
    notes.push(`y ${region.y}`);
  }
  if (change.trim !== undefined) {
    region.trim = change.trim === null ? null : { ...change.trim };
    notes.push(region.trim === null ? "trim cleared" : "trim set");
  }
  if (change.pivot !== undefined) {
    region.pivot = change.pivot === null ? null : { ...change.pivot };
    notes.push(region.pivot === null ? "pivot cleared" : "pivot set");
  }
  model.touched.add(region.asset);
  return `adjusted ${region.asset}: ${notes.join(", ")}`;
}

/** Replace the whole record from one packed sheet record on disk. */
async function importRecord(model, change, root) {
  const imported = await loadPage(root, change.from);
  model.raw = imported.raw;
  model.format = imported.format;
  model.version = imported.version;
  model.image = imported.image;
  model.size = { width: imported.size.width, height: imported.size.height };
  model.padding = imported.padding;
  model.assets = Array.isArray(imported.raw.assets)
    ? imported.raw.assets.map((entry) => (isPlainObject(entry) ? { ...entry } : { asset: entry }))
    : null;
  model.regions = imported.regions.map(regionModel);
  model.touched = new Set(model.regions.map((region) => region.asset));
  return `imported ${model.regions.length} regions from ${change.from}`;
}

/** Apply one parsed change to the working model. */
async function applyChange(model, change, root, recordPath) {
  switch (change.kind) {
    case "create":
      return createRegion(model, change, recordPath);
    case "crop":
      return cropRegion(model, change, recordPath);
    case "rename":
      return renameRegion(model, change, recordPath);
    case "adjust":
      return adjustRegion(model, change, recordPath);
    default:
      return importRecord(model, change, root);
  }
}

/** One region as the writer emits it, in the schema's member order. */
function regionObject(region, original) {
  const known = ["asset", "path", "x", "y", "width", "height", "source", "trim", "rotated", "pivot"];
  const out = { asset: region.asset };
  if (region.path !== null) out.path = region.path;
  out.x = region.x;
  out.y = region.y;
  out.width = region.width;
  out.height = region.height;
  // A source is written only when it carries information the cell does not: a
  // rotated region names the untrimmed extents it was packed from, and a
  // record that already declared a source keeps declaring it. A version 1
  // record that names none stays exactly as the legacy planner wrote it.
  const declared = isPlainObject(original) && Object.hasOwn(original, "source");
  if (declared || region.rotated !== 0) {
    out.source = { width: region.source.width, height: region.source.height };
  }
  if (region.trim !== null) out.trim = { ...region.trim };
  if (region.rotated !== 0) out.rotated = region.rotated;
  if (region.pivot !== null) out.pivot = { ...region.pivot };
  // Members this reader does not model survive the edit; a member it does model
  // is written from the model only, so clearing one never resurrects the old
  // value from the record that was read.
  for (const [key, value] of Object.entries(isPlainObject(original) ? original : {})) {
    if (!known.includes(key)) out[key] = value;
  }
  return out;
}

/** The record object one model writes and one document command carries. */
function recordObjectOf(model) {
  const raw = isPlainObject(model.raw) ? model.raw : {};
  const out = { ...raw };
  out.format = model.format;
  out.version = model.version;
  out.image = model.image;
  out.size = { width: model.size.width, height: model.size.height };
  // A record that leaves `padding` out keeps leaving it out: the default is the
  // schema's own, so writing it back would change bytes without changing
  // meaning, and a legacy planner record would stop round-tripping.
  if (Object.hasOwn(raw, "padding") || model.padding !== ATLAS_PADDING) {
    out.padding = model.padding;
  } else {
    delete out.padding;
  }
  const originals = new Map();
  for (const entry of Array.isArray(raw.regions) ? raw.regions : []) {
    if (isPlainObject(entry) && typeof entry.asset === "string") originals.set(entry.asset, entry);
  }
  out.regions = [...model.regions]
    .sort((left, right) => (left.asset < right.asset ? -1 : left.asset > right.asset ? 1 : 0))
    .map((region) => {
      const original = originals.get(region.asset);
      if (original !== undefined && !model.touched.has(region.asset)) return original;
      return regionObject(region, original);
    });
  if (model.assets === null) delete out.assets;
  else out.assets = model.assets.map((entry) => ({ ...entry }));
  return out;
}

/** Validate one model through the same contract the reader applies to disk. */
function validateModel(model, recordPath) {
  const record = recordObjectOf(model);
  return { record, page: validateRecord(record, recordPath) };
}

/** Map one continuous source-pixel point into its packed cell. */
function sourcePointToCell(source, turns, x, y) {
  switch (turns) {
    case 90:
      return [source.height - y, x];
    case 180:
      return [source.width - x, source.height - y];
    case 270:
      return [y, source.width - x];
    default:
      return [x, y];
  }
}

/** Map one source-pixel rectangle into its packed cell, as the schema does. */
function sourceRectToCell(source, turns, rect) {
  const corners = [
    sourcePointToCell(source, turns, rect.x, rect.y),
    sourcePointToCell(source, turns, rect.x + rect.width, rect.y),
    sourcePointToCell(source, turns, rect.x, rect.y + rect.height),
    sourcePointToCell(source, turns, rect.x + rect.width, rect.y + rect.height),
  ];
  const xs = corners.map((corner) => corner[0]);
  const ys = corners.map((corner) => corner[1]);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  return {
    x: Math.round(minX),
    y: Math.round(minY),
    width: Math.round(Math.max(...xs) - minX),
    height: Math.round(Math.max(...ys) - minY),
  };
}

/**
 * Where one region puts its artwork on the sheet, in document terms.
 *
 * This mirrors the schema's own placement derivation: the attachment samples
 * the visible cell and carries the packing turn, and its pivot offset is the
 * untrimmed source centre re-expressed against the record pivot, so a crop
 * moves the sampled pixels without moving the drawn artwork.
 */
function placementOf(region) {
  const source = region.source;
  const trim = region.trim ?? { x: 0, y: 0, width: source.width, height: source.height };
  const cell = sourceRectToCell(source, region.rotated, trim);
  const pivot = region.pivot ?? { x: source.width / 2, y: source.height / 2 };
  return {
    region: [region.x + cell.x, region.y + cell.y, cell.width, cell.height],
    size: { x: cell.width, y: cell.height },
    pivot: {
      offset: { x: source.width / 2 - pivot.x, y: pivot.y - source.height / 2 },
      rotation_rad: (region.rotated * Math.PI) / 180,
    },
  };
}

/** Resolve every named placement against the edited record. */
function resolvePlacements(page, placements) {
  return placements.map((placement) => {
    const region = page.regions.find((candidate) => candidate.asset === placement.asset);
    if (region === undefined) {
      throw new AtlasError(
        "unknown_region",
        `placement ${placement.attachment} names asset ${placement.asset}, which ${page.path} does not declare`,
        { path: "arguments.placements", attachment: placement.attachment, asset: placement.asset },
      );
    }
    const resolved = placementOf(region);
    return {
      attachment: placement.attachment,
      slot: placement.slot,
      asset: placement.asset,
      ...(placement.name === undefined ? {} : { name: placement.name }),
      region: resolved.region,
      size: placement.size ?? resolved.size,
      pivot: placement.pivot ?? resolved.pivot,
      rotated: region.rotated,
      trimmed: region.trim !== null,
    };
  });
}

/** The document commands one `apply` call carries, in commit order. */
function commandsOf(request, record, plan) {
  const commands = [];
  // An unlock runs before the placement commands, because the store refuses an
  // edit to an attachment that is still listed, and the matching lock runs last,
  // so unlocking, editing and re-locking stay one atomic batch.
  if (plan !== null && plan.unlockCommand !== null) commands.push(plan.unlockCommand);
  for (const change of request.changes) {
    if (change.kind !== "rename" || !change.document) continue;
    commands.push({ type: "rename_asset", from: change.from, to: change.to });
  }
  const placements = request.placements ?? [];
  if (placements.length > 0) {
    commands.push({
      type: "import_atlas_metadata",
      atlas: record,
      sheet: request.sheet,
      ...(request.sheet_path === undefined ? {} : { sheet_path: request.sheet_path }),
      skin: request.skin,
      placements: placements.map((placement) => ({
        attachment: placement.attachment,
        name: placement.name ?? "",
        slot: placement.slot,
        asset: placement.asset,
        ...(placement.size === undefined ? {} : { size: placement.size }),
        ...(placement.pivot === undefined ? {} : { pivot: placement.pivot }),
      })),
    });
  }
  if (plan !== null && plan.lockCommand !== null) commands.push(plan.lockCommand);
  return commands;
}

/**
 * Measure the sheet the edited record names.
 *
 * A readable sheet must agree with the declared size, because a record whose
 * size disagrees places every region on the wrong pixels. A sheet that cannot
 * be read is reported instead of refusing the edit: a record stays authorable
 * while the artwork is still being packed.
 */
async function sheetCheck(root, recordPath, model) {
  const sheet = declaredImagePath(recordPath, model.image);
  if (sheet === null) {
    throw new AtlasError("invalid_atlas", `${recordPath} has no image path`, { path: recordPath });
  }
  let header;
  try {
    header = await sheetHeader(root, { sheet }, false);
  } catch (error) {
    if (!(error instanceof AtlasError) && !(error instanceof ProjectError)) throw error;
    return { path: sheet, readable: false, code: error.code, message: error.message };
  }
  if (header.width !== model.size.width || header.height !== model.size.height) {
    throw new AtlasError(
      "sheet_mismatch",
      `${recordPath} declares a ${model.size.width}x${model.size.height} sheet but ${sheet} measures ${header.width}x${header.height}`,
      { path: recordPath, declared: { ...model.size }, measured: { width: header.width, height: header.height } },
    );
  }
  return { path: sheet, readable: true, format: header.format, bytes: header.bytes, width: header.width, height: header.height };
}

/** Bounded before/after summary of one record's regions. */
function recordSummary(before, after, limit = 16) {
  const beforeByAsset = new Map(before.map((region) => [region.asset, region]));
  const afterByAsset = new Map(after.map((region) => [region.asset, region]));
  const added = after.filter((region) => !beforeByAsset.has(region.asset));
  const removed = before.filter((region) => !afterByAsset.has(region.asset));
  const changed = [];
  for (const region of after) {
    const previous = beforeByAsset.get(region.asset);
    if (previous === undefined) continue;
    const fields = ["path", "x", "y", "width", "height", "source", "trim", "rotated", "pivot"]
      .filter((key) => JSON.stringify(previous[key]) !== JSON.stringify(region[key]));
    if (fields.length > 0) changed.push({ asset: region.asset, fields });
  }
  const cap = (rows) => rows.slice(0, limit);
  return {
    count_before: before.length,
    count_after: after.length,
    added: cap(added.map((region) => region.asset)),
    removed: cap(removed.map((region) => region.asset)),
    changed: cap(changed),
    truncated:
      added.length > limit || removed.length > limit || changed.length > limit,
  };
}


/** One `animator_apply` request for the commands of this edit. */
function applyPayload(commands, request, preview) {
  const command = commands.length === 1 ? commands[0] : { type: "batch", commands };
  return {
    base_revision: request.base_revision,
    command,
    ...(preview ? { preview: true } : {}),
  };
}

/** Run one document batch through the store, or refuse loudly. */
async function documentCall(inner, payload) {
  let result;
  try {
    result = await inner.call("animator_apply", payload);
  } catch (error) {
    throw new AtlasError(
      "document_unavailable",
      `the document tool failed: ${error instanceof Error ? error.message : String(error)}`,
      { path: "arguments.base_revision" },
    );
  }
  const envelope = envelopeOf(result);
  if (envelope === null) {
    throw new AtlasError(
      "document_unavailable",
      "the document tool returned a reply that is not an envelope",
      { path: "arguments.base_revision" },
    );
  }
  return envelope;
}

/** The compact preview block of one document dry run. */
function documentPreviewOf(envelope) {
  return {
    revision: envelope.revision,
    next_revision: envelope.next_revision,
    change_count: envelope.change_count,
    truncated: envelope.truncated === true,
    changed_node_ids: Array.isArray(envelope.changed_node_ids)
      ? envelope.changed_node_ids.slice(0, 16)
      : [],
  };
}

/** Re-emit one document refusal with its stable code and bounded fields. */
function documentRefusal(envelope, baseRevision, extra = {}) {
  const error = isPlainObject(envelope.error) ? envelope.error : {};
  const code = typeof error.code === "string" ? error.code : "document_refused";
  const message =
    typeof error.message === "string" ? error.message : "the document refused the atlas edit";
  const document = { base_revision: baseRevision };
  if (Number.isSafeInteger(envelope.revision)) document.revision = envelope.revision;
  for (const key of ["expected", "actual", "path", "tool"]) {
    if (typeof error[key] === "string" || Number.isSafeInteger(error[key])) {
      document[key] = error[key];
    }
  }
  return new AtlasError(code, message, { document, ...extra });
}

/** The document history tools whose step this module keeps in step. */
const HISTORY_TOOL_NAMES = Object.freeze(["animator_undo", "animator_redo"]);

/** Whether one forwarded call adopts a different document. */
function replacesDocument(name, args) {
  if (name === "animator_open") return true;
  return name === "animator_project" && isPlainObject(args) && args.operation === "open";
}

/** Digest of one record text, lowercase hex. */
function digestOfText(text) {
  return sha256(Buffer.from(text, "utf8"));
}

/** One snapshot document from the document tool, or null when it has none. */
async function journalSnapshot(inner) {
  let result;
  try {
    result = await inner.call("animator_inspect", { mode: "snapshot" });
  } catch {
    return null;
  }
  const envelope = envelopeOf(result);
  if (envelope === null || envelope.ok !== true || !isPlainObject(envelope.document)) return null;
  return envelope.document;
}

/**
 * The live document revision, or null when no document is open.
 *
 * A record-only edit sends no document batch, so this read-only snapshot is
 * the only thing that can compare the caller's `base_revision` with the
 * document the record was authored beside.
 */
async function liveRevision(inner) {
  let result;
  try {
    result = await inner.call("animator_inspect", { mode: "snapshot" });
  } catch {
    return null;
  }
  const envelope = envelopeOf(result);
  if (envelope === null || envelope.ok !== true) return null;
  return Number.isSafeInteger(envelope.revision) ? envelope.revision : null;
}

/**
 * Refuse one record-only edit whose base_revision cannot be honoured.
 *
 * A stale value reuses the document batch's own code, message and fields, so a
 * caller reads the same `stale_revision` reply whether the edit also names a
 * placement or writes metadata alone. An explicitly supplied value with no
 * open document is refused with `document_unavailable`, because that write
 * precondition cannot be verified. A file-only edit that omits the revision
 * has no precondition and stays authorable on its own.
 */
async function refuseStaleRecordRevision(inner, baseRevision) {
  if (baseRevision === undefined) return;
  const live = await liveRevision(inner);
  if (live === null) {
    throw new AtlasError(
      "document_unavailable",
      `base_revision ${baseRevision} cannot be checked because no document is open`,
      {
        path: "arguments.base_revision",
        document: { base_revision: baseRevision, applied: false },
      },
    );
  }
  if (live === baseRevision) return;
  throw new AtlasError(
    "stale_revision",
    `base_revision ${baseRevision} does not match current revision ${live}`,
    {
      document: {
        base_revision: baseRevision,
        revision: live,
        expected: baseRevision,
        actual: live,
      },
    },
  );
}

/** Start tracking one record path, so a history step keeps it in step. */
function journalOf(session, path) {
  let record = session.records.get(path);
  if (record === undefined) {
    record = {};
    session.records.set(path, record);
  }
  return record;
}

/** One independent copy of one state's record bytes. */
function stateCopy(state) {
  return new Map(state ?? []);
}

/** The state the journal is currently on, created on first use. */
function currentState(session) {
  if (session.cursor < 0) {
    session.states.push(new Map());
    session.cursor = 0;
  }
  return session.states[session.cursor];
}

/** Drop every state after the cursor, the redo tail a new edit invalidates. */
function trimStates(session) {
  if (session.cursor >= 0) session.states.length = session.cursor + 1;
}

/** Keep the observed states bounded like the store's own undo history. */
function boundStates(session) {
  while (session.states.length > JOURNAL_LIMIT) {
    if (session.states.length - 1 > session.cursor) session.states.pop();
    else {
      session.states.shift();
      session.cursor -= 1;
    }
  }
}

/** Drop the whole journal, for a document that just went away. */
function clearJournal(session) {
  session.records.clear();
  session.states.length = 0;
  session.cursor = -1;
  session.checkpoints.clear();
  session.revision = null;
}

/** One record text with the digest the guard compares. */
function recordText(text) {
  return { text, sha256: digestOfText(text) };
}

/** Record one page's bytes on the state the journal is currently on. */
function journalState(session, path, text) {
  currentState(session).set(path, recordText(text));
}

/**
 * Follow one committed revision with the record bytes it wrote.
 *
 * The document state before the edit is the state the journal is on, so its
 * record bytes are replaced there and the state after the edit is appended.
 * A new commit drops the redo tail, exactly as the store's own history does.
 */
function journalCommit(session, path, beforeText, afterText) {
  journalOf(session, path);
  trimStates(session);
  currentState(session).set(path, recordText(beforeText));
  const after = stateCopy(session.states[session.cursor]);
  after.set(path, recordText(afterText));
  session.states.push(after);
  session.cursor += 1;
  boundStates(session);
}

/** Read one tracked record as it is on disk now, or null when it is gone. */
async function currentRecordText(root, path) {
  const target = await resolveProjectTarget(root, path);
  if (target.info === null) return null;
  return readFile(target.path, "utf8");
}

/** Add one block to a forwarded tool reply without changing its verdict. */
function annotate(result, block) {
  const envelope = envelopeOf(result);
  if (envelope === null || !Array.isArray(result.content)) return result;
  const content = [...result.content];
  const first = content[0];
  if (!isPlainObject(first) || typeof first.text !== "string") return result;
  content[0] = { ...first, text: JSON.stringify({ ...envelope, atlas_record: block }) };
  return { ...result, content };
}

/**
 * Refuse a step when a tracked record holds bytes this session never wrote.
 *
 * The record is external state, so nothing may be reverted over an edit that
 * arrived from outside: every tracked record is read before the document moves
 * and bytes the journal does not hold refuse the whole step.
 */
async function refuseExternalWrites(root, session, operation) {
  const state = session.states[session.cursor];
  for (const path of session.records.keys()) {
    const entry = state === undefined ? undefined : state.get(path);
    if (entry === undefined) {
      throw new AtlasError(
        "atlas_unreconciled",
        `${path} is tracked but the current document state has no journaled record for it, so the ${operation} was refused and nothing was written`,
        { path, operation },
      );
    }
    let text = null;
    try {
      text = await currentRecordText(root, path);
    } catch (error) {
      if (!(error instanceof ProjectError)) throw error;
      text = null;
    }
    const digest = text === null ? null : digestOfText(text);
    if (digest !== entry.sha256) {
      throw new AtlasError(
        "atlas_changed",
        `${path} was written outside this session, so the ${operation} was refused rather than reverted over that edit`,
        { path, operation },
      );
    }
  }
}

/** The record bytes one step needs, refusing what the journal cannot prove. */
function plannedTexts(session, state, operation) {
  const texts = new Map();
  for (const path of session.records.keys()) {
    const entry = state === undefined ? undefined : state.get(path);
    if (entry === undefined) {
      throw new AtlasError(
        "atlas_unreconciled",
        `${path} has no journaled record for the document state the ${operation} returns to, so the ${operation} was refused before the document moved`,
        { path, operation },
      );
    }
    texts.set(path, entry);
  }
  return texts;
}

/** Move every tracked record to the bytes one journaled state holds. */
async function writeRecordTexts(root, texts) {
  const reports = [];
  for (const [path, entry] of texts) {
    let current = null;
    try {
      current = await currentRecordText(root, path);
    } catch (error) {
      if (!(error instanceof ProjectError)) throw error;
    }
    if (current !== null && digestOfText(current) === entry.sha256) {
      reports.push({ path, restored: true, written: false, sha256: entry.sha256 });
      continue;
    }
    try {
      const target = await resolveProjectTarget(root, path);
      const written = await writeAtomically(target.path, entry.text, target.info);
      reports.push({
        path,
        restored: true,
        written: true,
        bytes: written.bytes,
        sha256: written.sha256,
      });
    } catch (error) {
      if (!(error instanceof ProjectError)) throw error;
      reports.push({ path, restored: false, code: error.code, reason: error.message });
    }
  }
  return reports;
}

/** The record bytes the journal holds for the current state. */
function capturedCheckpoint(session) {
  const state = session.states[session.cursor];
  const texts = new Map();
  for (const path of session.records.keys()) {
    const entry = state === undefined ? undefined : state.get(path);
    if (entry !== undefined) texts.set(path, entry);
  }
  return texts;
}

/** Track one forwarded call whose revision moved, without inspecting it. */
function observeForwarded(name, args, result, session) {
  const envelope = envelopeOf(result);
  if (envelope === null || envelope.ok !== true) return;
  const revision = typeof envelope.revision === "number" ? envelope.revision : null;
  if (revision !== null) {
    if (session.revision === null) {
      session.revision = revision;
    } else if (revision !== session.revision) {
      const delta = revision - session.revision;
      if (session.records.size > 0) {
        if (delta > 0) {
          trimStates(session);
          const base = stateCopy(session.states[session.cursor]);
          for (let step = 0; step < delta; step += 1) {
            session.states.push(new Map(base));
            session.cursor += 1;
          }
          boundStates(session);
        } else {
          clearJournal(session);
        }
      }
      session.revision = revision;
    }
  }
  if (name === "animator_checkpoint" && isPlainObject(args)) {
    const operation = args.operation;
    const checkpoint = typeof args.name === "string" ? args.name : null;
    if (operation === "save" && checkpoint !== null && session.records.size > 0) {
      session.checkpoints.set(checkpoint, capturedCheckpoint(session));
    } else if (operation === "drop" && checkpoint !== null) {
      session.checkpoints.delete(checkpoint);
    }
  }
}

/**
 * Run one undo or redo with the records this session wrote kept in step.
 *
 * The journal mirrors the store's history one state at a time, so a step is
 * planned from the state it returns to rather than guessed from the document
 * afterwards: the destination must hold journaled bytes for every tracked page,
 * and a redo tail or a state older than the journal refuses before mutation.
 * Every tracked record is read first, so bytes from outside are reported
 * instead of reverted.
 */
async function historyWithRecords(inner, root, name, args, session) {
  if (session.records.size === 0) return inner.call(name, args);
  const step = name === HISTORY_TOOL_NAMES[0] ? "undo" : "redo";
  const destinationIndex = session.cursor + (step === "undo" ? -1 : 1);
  const destination = session.states[destinationIndex];
  if (destination === undefined) {
    throw new AtlasError(
      "atlas_unreconciled",
      `this session holds no journaled record for the document state the ${step} returns to, so the ${step} was refused before the document moved`,
      { operation: step },
    );
  }
  const texts = plannedTexts(session, destination, step);
  await refuseExternalWrites(root, session, step);
  const result = await inner.call(name, args);
  const envelope = envelopeOf(result);
  if (envelope === null || envelope.ok !== true) return result;
  session.cursor = destinationIndex;
  session.revision = typeof envelope.revision === "number" ? envelope.revision : session.revision;
  return annotate(result, await writeRecordTexts(root, texts));
}

/**
 * Restore one checkpoint with the record bytes its state was paired with.
 *
 * A restore commits a forward revision, so it is planned like a new edit: the
 * saved checkpoint is read only when the journal paired it with record bytes,
 * the tracked records are checked for outside writes first, and the restored
 * state is appended to the journal as the new current state.
 */
async function checkpointWithRecords(inner, root, args, session) {
  const name = typeof args.name === "string" ? args.name : null;
  const saved = name === null ? undefined : session.checkpoints.get(name);
  if (saved === undefined) {
    throw new AtlasError(
      "atlas_unreconciled",
      `checkpoint ${name === null ? "" : name} was not saved while the journal paired its record bytes, so the restore was refused before the document moved`,
      { operation: "restore" },
    );
  }
  const texts = plannedTexts(session, saved, "restore");
  await refuseExternalWrites(root, session, "restore");
  const result = await inner.call("animator_checkpoint", args);
  const envelope = envelopeOf(result);
  if (envelope === null || envelope.ok !== true) return result;
  trimStates(session);
  const state = stateCopy(session.states[session.cursor]);
  for (const [path, entry] of texts) state.set(path, entry);
  session.states.push(state);
  session.cursor += 1;
  boundStates(session);
  session.revision = typeof envelope.revision === "number" ? envelope.revision : session.revision;
  return annotate(result, await writeRecordTexts(root, texts));
}

/** The document lock list of one snapshot, empty when it declares none. */
function lockedAttachmentsOf(document) {
  const list = isPlainObject(document) ? document.locked_attachments : null;
  return Array.isArray(list) ? list.filter((id) => typeof id === "string") : [];
}

/** The `set_locked_attachments` commands one `apply` call carries, in order. */
function lockPlanOf(request, document) {
  const lock = request.lock ?? [];
  const unlock = request.unlock ?? [];
  if (lock.length === 0 && unlock.length === 0) return null;
  const current = lockedAttachmentsOf(document);
  const remaining = current.filter((id) => !unlock.includes(id));
  const final = [...remaining];
  for (const id of lock) if (!final.includes(id)) final.push(id);
  const same = (left, right) =>
    left.length === right.length && left.every((id, index) => id === right[index]);
  return {
    current,
    final,
    requested: { lock, unlock },
    unlockCommand: same(remaining, current)
      ? null
      : { type: "set_locked_attachments", attachments: remaining },
    lockCommand: same(final, remaining)
      ? null
      : { type: "set_locked_attachments", attachments: final },
  };
}

/** Which placements this edit names that the document already locks. */
function lockedPlacementsOf(plan, placements) {
  if (plan === null) return [];
  return placements
    .map((placement) => placement.attachment)
    .filter((attachment, index, list) => list.indexOf(attachment) === index)
    .filter((attachment) => plan.current.includes(attachment));
}

/** What guards one image-side edit, stated in every reply. */
function guardOf(baseRevision, { locked = [], locks = false } = {}) {
  return {
    base_revision: baseRevision,
    lock_kinds: locks || locked.length > 0 ? "attachment" : "none",
    locked_attachments: locked,
    note:
      baseRevision === undefined
        ? "no document revision was supplied, so this file-only edit is guarded by the record digest it read"
        : locked.length > 0
          ? `attachment locks cover image-side state: ${locked.join(", ")} ${locked.length === 1 ? "is" : "are"} locked, so the batch is refused until it is unlocked, and nothing is written on either side`
          : "no attachment this edit names is locked, so the base_revision check and the single atomic batch guard the edit",
  };
}

/**
 * One `apply` call: edit the record, bind the document, preview or commit.
 */
async function applyCall(inner, root, request, session) {
  const page = await loadPage(root, request.path);
  const before = page.regions.map(regionModel);
  const model = modelOf(page, page.raw);
  const steps = [];
  for (const [index, change] of request.changes.entries()) {
    let result;
    try {
      result = await applyChange(model, change, root, request.path);
      validateModel(model, request.path);
    } catch (error) {
      if (error instanceof AtlasError) {
        throw new AtlasError(
          error.code,
          `changes[${index}] (${change.kind}): ${error.message}`,
          { ...error.details, change: index, kind: change.kind },
        );
      }
      throw error;
    }
    steps.push({ index, kind: change.kind, result });
  }
  const record = recordObjectOf(model);
  const edited = validateRecord(record, request.path);
  const placements = request.placements ?? [];
  if (placements.length > 0 && (request.sheet === undefined || request.skin === undefined)) {
    throw new AtlasError(
      "invalid_argument",
      "placements need both sheet and skin, so the record is bound to one texture id and one skin",
      { path: "arguments.placements" },
    );
  }
  const sheet = await sheetCheck(root, request.path, model);
  const resolved = resolvePlacements(edited, placements);
  // The document lock list decides the lock commands and the guard, and the
  // snapshot before the edit is the placement state the old record belongs to.
  const snapshotBefore =
    request.lock !== undefined || request.unlock !== undefined || placements.length > 0
      ? await journalSnapshot(inner)
      : null;
  const plan = lockPlanOf(request, snapshotBefore);
  const summary = recordSummary(before, edited.regions);
  const commands = commandsOf(request, record, plan);
  // A record-only edit sends no document batch, so nothing else would compare
  // the caller's base_revision with the live document. The check runs before
  // the preview return and before the record is read for a write, so a stale
  // caller, or one whose revision cannot be verified, never writes metadata
  // the document has already moved past. A file-only edit that omits the
  // revision keeps writing on the strength of its record digest.
  if (commands.length === 0) {
    await refuseStaleRecordRevision(inner, request.base_revision);
  }
  const limits = limitsOf({
    max_apply_changes: MAX_APPLY_CHANGES,
    max_placements: MAX_PLACEMENTS,
  });
  const base = {
    operation: "apply",
    page: request.path,
    changes: steps,
    regions: edited.regions.length,
    record: { path: request.path, ...summary },
    sheet,
    placements: resolved,
    commands: commands.map((command) => command.type),
    guard: guardOf(request.base_revision, {
      locks: plan !== null,
      locked: lockedPlacementsOf(plan, resolved),
    }),
    locks: plan === null ? null : { requested: plan.requested, locked_after: plan.final },
    limits,
  };
  const document = { base_revision: request.base_revision, applied: false };
  if (request.preview) {
    if (commands.length > 0) {
      const dry = await documentCall(inner, applyPayload(commands, request, true));
      if (dry.ok !== true) throw documentRefusal(dry, request.base_revision);
      document.preview = documentPreviewOf(dry);
    } else {
      document.reason = "no rename was requested and no placement binds an attachment";
    }
    return succeed({
      ...base,
      preview: true,
      applied: false,
      record: { ...base.record, written: false, bytes: null, sha256: null },
      document,
    });
  }
  if (commands.length === 0) {
    document.reason = "no rename was requested and no placement binds an attachment";
  }
  if (commands.length > 0) {
    // The document batch is proven against the live revision before the record
    // changes, so a refused placement never leaves a half-applied edit behind.
    const dry = await documentCall(inner, applyPayload(commands, request, true));
    if (dry.ok !== true) throw documentRefusal(dry, request.base_revision);
    document.preview = documentPreviewOf(dry);
  }
  const target = await resolveProjectTarget(root, request.path);
  // Another editor may have written the same record after this call read it.
  // Those bytes are the newer authored state, so the edit stops here with both
  // sides untouched instead of overwriting an edit this call never saw.
  const current = await readFile(target.path, "utf8");
  const currentDigest = digestOfText(current);
  if (currentDigest !== page.digest) {
    throw new AtlasError(
      "atlas_changed",
      `${request.path} changed on disk after it was read, so the edit was refused and nothing was written`,
      {
        path: request.path,
        expected_sha256: page.digest,
        actual_sha256: currentDigest,
        document: { base_revision: request.base_revision, applied: false },
      },
    );
  }
  // A placement-only apply changes no region, so the record keeps the exact
  // bytes it was read from instead of being rewritten in canonical form.
  const text = request.changes.length === 0 ? page.text : `${JSON.stringify(record, null, 2)}\n`;
  let written;
  try {
    written = await writeAtomically(target.path, text, target.info);
  } catch (error) {
    if (error instanceof ProjectError) {
      throw new AtlasError(error.code, error.message, error.details);
    }
    throw error;
  }
  let journaled = false;
  if (commands.length > 0) {
    const applied = await documentCall(inner, applyPayload(commands, request, false));
    if (applied.ok !== true) {
      let rollback = "the previous record bytes were restored";
      try {
        await writeAtomically(target.path, page.text, target.info);
      } catch (error) {
        rollback = `the record could not be restored: ${
          error instanceof Error ? error.message : String(error)
        }`;
        // The two sides may no longer agree, so no history step may restore a
        // record this session cannot vouch for any more.
        session.records.delete(request.path);
      }
      throw documentRefusal(applied, request.base_revision, { rollback });
    }
    document.applied = true;
    document.revision = applied.revision;
    // One commit is one observed state: the bytes before the edit stay on the
    // current state and the bytes after it become the new current state.
    journalCommit(session, request.path, page.text, text);
    journaled = true;
    session.revision = applied.revision;
    document.undo_record =
      "one undo restores the placements and the record bytes this edit replaced";
  } else {
    // A record-only edit commits no revision, so it is outside document
    // history. A page the journal already tracks adopts the new bytes on the
    // current state, so a history step still restores the bytes before it.
    if (session.records.has(request.path)) journalState(session, request.path, text);
  }
  return succeed({
    ...base,
    preview: false,
    applied: true,
    record: {
      ...base.record,
      written: true,
      bytes: written.bytes,
      sha256: written.sha256,
      undo: journaled,
    },
    document,
  });
}

/** Stable four-hex id of one region, distinct from its place in a preview. */
function shortRegionId(page, region) {
  return sha256(regionId(page, region)).slice(0, SHORT_REGION_ID_CHARS);
}

/**
 * The caption lines of one preview cell.
 *
 * The first line leads with the region's stable short id, so two captions
 * stay distinct after truncation even when their names share a prefix. The
 * tail keeps the source dimensions, the bounded magnification applied to a
 * tiny region and the trim or quarter-turn markers the record declares.
 */
function previewLines(page, region, zoom = 1) {
  const lines = [
    `#${shortRegionId(page, region)} ${region.asset}`,
    `${region.x}:${region.y} ${region.width}x${region.height}`,
  ];
  const tail = [`src ${region.source.width}x${region.source.height}`];
  if (zoom !== 1) tail.push(`${zoom}x`);
  if (region.rotated !== 0) tail.push(`r${region.rotated}`);
  if (region.trim !== null) tail.push(`t${region.trim.width}x${region.trim.height}`);
  lines.push(tail.join(" "));
  return lines;
}

/** The guarded project root, or one stated refusal. */
async function projectRoot(env) {
  try {
    return await resolveProjectRoot(env);
  } catch (error) {
    if (error instanceof ProjectError) throw error;
    throw new AtlasError("project_unavailable", error.message);
  }
}

/**
 * Compose the standalone atlas tool over one document owner.
 *
 * @param {{call: Function, close?: Function}} owner Document owner.
 * @param {{env?: Record<string, string|undefined>}} [options]
 * @returns {{call: Function, close?: Function}} Owner plus the atlas tool.
 */
export function composeAtlas(owner, { env = process.env } = {}) {
  if (owner === null || typeof owner !== "object" || typeof owner.call !== "function") {
    throw new TypeError("composeAtlas(owner) requires an owner with { call }");
  }
  const inner = owner;
  // The journal mirrors the document history: one observed state carries the
  // record bytes authored with it, the cursor is the current state, and the
  // checkpoint map pairs a saved name with the bytes it was saved beside.
  const session = {
    records: new Map(),
    states: [],
    cursor: -1,
    checkpoints: new Map(),
    revision: null,
  };

  async function dispatch(request) {
    const root = await projectRoot(env);
    if (request.operation === "pages") return pagesCall(root, request);
    if (request.operation === "regions") return regionsCall(root, request);
    if (request.operation === "suggest") return suggestCall(root, request);
    if (request.operation === "preview") return previewCall(root, request, inner);
    if (request.operation === "links") return linksCall(root, request, inner);
    return applyCall(inner, root, request, session);
  }

  /** One owner refusal in the atlas failure shape. */
  function forwardedFailure(error) {
    if (error instanceof AlphaSegmentationError) {
      return fail(error.code, error.message);
    }
    if (error instanceof AtlasError) return fail(error.code, error.message, error.details);
    if (error instanceof ProjectError) return fail(error.code, error.message, error.details);
    return fail("atlas_failed", error instanceof Error ? error.message : String(error));
  }

  /**
   * Forward one call, keeping the journal in step with the document history.
   *
   * Undo, redo and checkpoint restore are planned from the journal state they
   * return to; every other call is forwarded and then observed, so an unrelated
   * edit between two atlas edits stays on the timeline instead of shifting it.
   */
  async function forward(name, args) {
    if (name === "animator_checkpoint" && isPlainObject(args)) {
      if (args.operation === "restore" && session.records.size > 0) {
        return checkpointWithRecords(inner, await projectRoot(env), args, session);
      }
    }
    if (name === ATLAS_TOOL_NAME) return dispatch(parseAtlasArguments(args ?? {}));
    if (HISTORY_TOOL_NAMES.includes(name) && session.records.size > 0) {
      return historyWithRecords(inner, await projectRoot(env), name, args, session);
    }
    const result = await inner.call(name, args);
    if (replacesDocument(name, args) && envelopeOf(result)?.ok === true) {
      // Loading another document drops the journal: the record states it kept
      // belong to the document states of the document that just went away.
      clearJournal(session);
    } else {
      observeForwarded(name, args, result, session);
    }
    return result;
  }

  return {
    async call(name, args) {
      try {
        return await forward(name, args);
      } catch (error) {
        if (error instanceof LabelError) return fail(error.code, error.message);
        return forwardedFailure(error);
      }
    },
    ...(typeof owner.close === "function"
      ? { close: (...closeArgs) => owner.close(...closeArgs) }
      : {}),
  };
}
