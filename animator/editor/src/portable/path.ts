// Path and identifier grammar for a portable project.
//
// The rules mirror the schema slice (`animator/crates/schema/src/validate.rs`):
// an `AssetId` is an identifier, a texture value is a canonical forward-slash
// relative PNG/WebP path. Being stricter here is a defect; being looser would
// let a document reference something the schema rejects.

import { fail, type PortableIoLimits } from "./errors";

/** Schema `MAX_ID_LEN` and the `ImageAssets` id regex agree on this bound. */
export const MAX_ASSET_ID_LENGTH = 128;

const ASSET_ID = /^[A-Za-z_][A-Za-z0-9_.:-]*$/;
const FORBIDDEN = new Set(["\\", ":", "%", "?", "#"]);
export const TEXTURE_EXTENSIONS = ["png", "webp"] as const;

function isControl(code: number): boolean {
  return code <= 0x1f || (code >= 0x7f && code <= 0x9f);
}

/** Validate an image `AssetId` key of the `textures` map. */
export function validateAssetId(value: unknown, field = "asset"): string {
  if (typeof value !== "string" || value.length === 0)
    fail("asset_invalid", `${field} must be a non-empty string`);
  if (value.length > MAX_ASSET_ID_LENGTH)
    fail("asset_invalid", `${field} exceeds ${MAX_ASSET_ID_LENGTH} characters`, {
      path: value,
    });
  if (!ASSET_ID.test(value))
    fail("asset_invalid", `${field} "${value}" is not a valid identifier`, {
      path: value,
    });
  return value;
}

export type PathRules = {
  /** Limit set used for the length and segment bounds. */
  readonly limits: Pick<PortableIoLimits, "maxPathLength" | "maxPathSegments">;
  /** Reject a path whose last segment is not `x.png` / `x.webp`. */
  readonly texture?: boolean;
  /** Field name used in messages, e.g. `texture path`. */
  readonly what?: string;
};

/**
 * Validate one project-relative path and return it unchanged.
 *
 * Rejected: absolute paths (`/x`, `~x`), traversal and dot segments, backslashes,
 * empty segments, `:`, `%`, `?`, `#`, control characters, empty values, paths
 * over the length or segment bound, and — for textures — anything that is not a
 * lowercase `.png`/`.webp` file.
 */
export function validateRelativePath(value: unknown, rules: PathRules): string {
  const what = rules.what ?? "path";
  if (typeof value !== "string" || value.length === 0)
    fail("path_invalid", `${what} must be a non-empty string`);
  if (value.length > rules.limits.maxPathLength)
    fail("path_invalid", `${what} exceeds ${rules.limits.maxPathLength} characters`, {
      path: value,
    });
  if (value.startsWith("/") || value.startsWith("~"))
    fail("path_invalid", `${what} must be relative`, { path: value });
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    const code = value.charCodeAt(index);
    if (isControl(code))
      fail("path_invalid", `${what} must not contain control characters`, {
        path: value,
      });
    if (FORBIDDEN.has(character))
      fail("path_invalid", `${what} must not contain "${character}"`, {
        path: value,
      });
  }
  const segments = value.split("/");
  if (segments.length > rules.limits.maxPathSegments)
    fail("path_invalid", `${what} exceeds ${rules.limits.maxPathSegments} segments`, {
      path: value,
    });
  for (const segment of segments) {
    if (segment.length === 0)
      fail("path_invalid", `${what} must not contain an empty segment`, {
        path: value,
      });
    if (segment === "." || segment === "..")
      fail("path_invalid", `${what} must not contain dot segments`, { path: value });
    if (segment !== segment.trim())
      fail("path_invalid", `${what} must not pad a segment with spaces`, {
        path: value,
      });
  }
  if (rules.texture) {
    const last = segments[segments.length - 1];
    const dot = last.lastIndexOf(".");
    if (dot <= 0)
      fail("texture_extension", `${what} must end in .png or .webp`, { path: value });
    const extension = last.slice(dot + 1);
    if (!(TEXTURE_EXTENSIONS as readonly string[]).includes(extension))
      fail("texture_extension", `${what} must end in .png or .webp`, { path: value });
  }
  return value;
}

/** Validate a whole `textures` map and return it as an ordered, frozen record. */
export function validateTextureMap(
  textures: unknown,
  limits: PortableIoLimits,
): Readonly<Record<string, string>> {
  if (textures == null) return Object.freeze({});
  if (typeof textures !== "object" || Array.isArray(textures))
    fail("asset_invalid", "textures must be a map from asset id to path");
  const entries = Object.entries(textures as Record<string, unknown>);
  const seenIds = new Set<string>();
  const seenPaths = new Map<string, string>();
  const result: Record<string, string> = {};
  for (const [id, path] of entries) {
    const asset = validateAssetId(id, "textures key");
    if (seenIds.has(asset))
      fail("asset_invalid", `duplicate asset id "${asset}"`, { path: asset });
    seenIds.add(asset);
    const relative = validateRelativePath(path, {
      limits,
      texture: true,
      what: `textures.${asset}`,
    });
    const previous = seenPaths.get(relative.toLowerCase());
    if (previous !== undefined)
      fail(
        previous === relative ? "path_duplicate" : "path_case_collision",
        previous === relative
          ? `texture path "${relative}" is used by two assets`
          : `texture paths "${previous}" and "${relative}" differ only by case`,
        { path: relative },
      );
    seenPaths.set(relative.toLowerCase(), relative);
    result[asset] = relative;
  }
  return Object.freeze(result);
}

/** Register a path in a duplicate/case-collision index. */
export function claimPath(
  index: Map<string, string>,
  path: string,
): void {
  const key = path.toLowerCase();
  const previous = index.get(key);
  if (previous === undefined) {
    index.set(key, path);
    return;
  }
  if (previous === path)
    fail("path_duplicate", `"${path}" appears twice in the project`, { path });
  fail(
    "path_case_collision",
    `"${previous}" and "${path}" differ only by case`,
    { path },
  );
}

/** Case-insensitive index of every project path, used by every reader. */
export function pathIndex(paths: Iterable<string>): Map<string, string> {
  const index = new Map<string, string>();
  for (const path of paths) claimPath(index, path);
  return index;
}
