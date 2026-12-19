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
} from "./project.mjs";

/** The tool this module implements. */
export const ATLAS_TOOL_NAME = "animator_atlas";

/** Actions the standalone server implements. */
export const ATLAS_OPERATIONS = Object.freeze(["pages", "regions", "preview", "links"]);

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
  return validateRecord(record, file.relative);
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

/** One labelled preview sheet from selected regions. */
async function previewCall(root, request) {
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
  return succeedWithImage(
    {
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
    },
    png,
  );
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

  async function dispatch(request) {
    let root;
    try {
      root = await resolveProjectRoot(env);
    } catch (error) {
      if (error instanceof ProjectError) throw error;
      throw new AtlasError("project_unavailable", error.message);
    }
    if (request.operation === "pages") return pagesCall(root, request);
    if (request.operation === "regions") return regionsCall(root, request);
    if (request.operation === "links") return linksCall(root, request, inner);
    return previewCall(root, request);
  }

  return {
    async call(name, args) {
      if (name !== ATLAS_TOOL_NAME) return inner.call(name, args);
      try {
        return await dispatch(parseAtlasArguments(args ?? {}));
      } catch (error) {
        if (error instanceof AtlasError) return fail(error.code, error.message, error.details);
        if (error instanceof ProjectError) {
          return fail(error.code, error.message, error.details);
        }
        if (error instanceof LabelError) return fail(error.code, error.message);
        return fail(
          "atlas_failed",
          error instanceof Error ? error.message : String(error),
        );
      }
    },
    ...(typeof owner.close === "function"
      ? { close: (...closeArgs) => owner.close(...closeArgs) }
      : {}),
  };
}
