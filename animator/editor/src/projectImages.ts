// Project image retention and texture planning.
//
// This module owns the `textures` map from an asset id to a canonical
// forward-slash PNG/WebP path relative to `animator.ron`. It never parses or
// rewrites the document and never re-encodes or resamples an image: the exact
// bytes a project supplied (or a user replaced) are what a save writes back.
//
// It deliberately does not import `portable/io`. The IO layer is reached
// through the narrow structural shapes below, so this module is independent of
// the storage implementation and can be exercised with plain objects.

export type ImageKind = "png" | "webp";
export type TextureMap = Readonly<Record<string, string>>;

/** Schema `MAX_ID_LEN`; `portable/path.ts` and `ImageAssets` agree on it. */
export const MAX_ASSET_ID_LENGTH = 128;

export type TextureLimits = {
  readonly maxPathLength: number;
  readonly maxPathSegments: number;
  readonly maxAssetIdLength: number;
  /** Longest generated file stem, before the collision suffix and extension. */
  readonly maxSlugLength: number;
};

export const DEFAULT_TEXTURE_LIMITS: TextureLimits = Object.freeze({
  maxPathLength: 512,
  maxPathSegments: 32,
  maxAssetIdLength: MAX_ASSET_ID_LENGTH,
  maxSlugLength: 96,
});

const ASSET_ID = /^[A-Za-z_][A-Za-z0-9_.:-]*$/;
const FORBIDDEN = new Set(["\\", ":", "%", "?", "#"]);
const TEXTURE_EXTENSIONS = ["png", "webp"] as const;

export type ProjectImageIssueCode =
  | "asset_invalid"
  | "path_invalid"
  | "path_duplicate"
  | "path_case_collision"
  | "texture_extension"
  | "texture_missing"
  | "texture_invalid"
  | "extension_mismatch"
  | "read_failed"
  | "stale";

export type ProjectImageIssue = {
  readonly code: ProjectImageIssueCode;
  readonly asset?: string;
  readonly path?: string;
  /** Short machine-readable reason; the UI composes its own sentence. */
  readonly detail: string;
  /** True when a save must not proceed with this plan as it stands. */
  readonly blocking: boolean;
};

/** A content problem that makes the planned `textures` map unsavable. */
export class ProjectImagesError extends Error {
  readonly issues: readonly ProjectImageIssue[];

  constructor(issues: readonly ProjectImageIssue[]) {
    super(
      issues.length === 1
        ? issues[0].detail
        : `${issues.length} blocking texture issues: ${issues
            .map((issue) => issue.detail)
            .join("; ")}`,
    );
    this.name = "ProjectImagesError";
    this.issues = issues;
  }
}

/** Narrow view of a validated project source (`portable/io` `ProjectSource`). */
export type ImageSourceView = {
  readonly files: readonly { readonly path: string; readonly size: number }[];
  readFile(path: string): Promise<Uint8Array>;
};

/** Narrow view of `ProjectSource.bindTextures(textures)`. */
export type CandidateTextures = {
  readonly paths: ReadonlyMap<string, string>;
  file(asset: string): Promise<File>;
};

export type ImageLoadTarget = {
  load(asset: string, file: File): Promise<boolean>;
};

export type ImageRegistryView = {
  ids(): readonly string[];
  file(asset: string): File | undefined;
};

// ---------------------------------------------------------------------------
// Bytes

function isControl(code: number): boolean {
  return code <= 0x1f || (code >= 0x7f && code <= 0x9f);
}

function startsWith(bytes: Uint8Array, signature: readonly number[]): boolean {
  if (bytes.length < signature.length) return false;
  for (let index = 0; index < signature.length; index += 1)
    if (bytes[index] !== signature[index]) return false;
  return true;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const RIFF_SIGNATURE = [0x52, 0x49, 0x46, 0x46];
const WEBP_SIGNATURE = [0x57, 0x45, 0x42, 0x50];

/**
 * PNG or WebP from the leading magic bytes alone. Nothing is decoded, so this
 * is safe for a payload that turns out to be corrupt after its header.
 */
export function imageKindOf(bytes: Uint8Array): ImageKind | null {
  if (startsWith(bytes, PNG_SIGNATURE)) return "png";
  if (
    bytes.length >= 12 &&
    startsWith(bytes, RIFF_SIGNATURE) &&
    startsWith(bytes.subarray(8, 12), WEBP_SIGNATURE)
  )
    return "webp";
  return null;
}

export async function fileImageKind(file: Blob): Promise<ImageKind | null> {
  const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  return imageKindOf(header);
}

export function textureSuffix(kind: ImageKind): ".png" | ".webp" {
  return kind === "png" ? ".png" : ".webp";
}

// ---------------------------------------------------------------------------
// Grammar

function limitsOf(overrides?: Partial<TextureLimits>): TextureLimits {
  const limits = { ...DEFAULT_TEXTURE_LIMITS, ...overrides };
  for (const [name, value] of Object.entries(limits))
    if (!Number.isSafeInteger(value) || value <= 0)
      throw new RangeError(`texture limit ${name} must be a positive integer`);
  return limits;
}

/** `null` when the id is acceptable, else a short reason. */
export function assetIdProblem(
  id: unknown,
  limits: Partial<TextureLimits> = {},
): string | null {
  const resolved = limitsOf(limits);
  if (typeof id !== "string" || id.length === 0)
    return "asset id must be a non-empty string";
  if (id.length > resolved.maxAssetIdLength)
    return `asset id exceeds ${resolved.maxAssetIdLength} characters`;
  if (!ASSET_ID.test(id)) return `asset id "${id}" is not a valid identifier`;
  return null;
}

export type PathProblem = {
  readonly code: ProjectImageIssueCode;
  readonly detail: string;
};

/**
 * Check one project-relative texture path. `null` means it is canonical and
 * safe. Rules mirror `portable/path.ts`, which mirrors the schema: being
 * stricter here would reject a document the schema accepts.
 */
export function texturePathProblem(
  path: unknown,
  options: { readonly limits?: Partial<TextureLimits>; readonly texture?: boolean } = {},
): PathProblem | null {
  const limits = limitsOf(options.limits);
  const texture = options.texture ?? true;
  if (typeof path !== "string" || path.length === 0)
    return { code: "path_invalid", detail: "texture path must be a non-empty string" };
  if (path.length > limits.maxPathLength)
    return {
      code: "path_invalid",
      detail: `texture path exceeds ${limits.maxPathLength} characters`,
    };
  if (path.startsWith("/") || path.startsWith("~"))
    return { code: "path_invalid", detail: "texture path must be relative" };
  for (let index = 0; index < path.length; index += 1) {
    const character = path[index];
    if (isControl(path.charCodeAt(index)))
      return {
        code: "path_invalid",
        detail: "texture path must not contain control characters",
      };
    if (FORBIDDEN.has(character))
      return {
        code: "path_invalid",
        detail: `texture path must not contain "${character}"`,
      };
  }
  const segments = path.split("/");
  if (segments.length > limits.maxPathSegments)
    return {
      code: "path_invalid",
      detail: `texture path exceeds ${limits.maxPathSegments} segments`,
    };
  for (const segment of segments) {
    if (segment.length === 0)
      return {
        code: "path_invalid",
        detail: "texture path must not contain an empty segment",
      };
    if (segment === "." || segment === "..")
      return {
        code: "path_invalid",
        detail: "texture path must not contain dot segments",
      };
    if (segment !== segment.trim())
      return {
        code: "path_invalid",
        detail: "texture path must not pad a segment with spaces",
      };
  }
  if (!texture) return null;
  const last = segments[segments.length - 1];
  const dot = last.lastIndexOf(".");
  if (dot <= 0)
    return { code: "texture_extension", detail: "texture path must end in .png or .webp" };
  const extension = last.slice(dot + 1);
  if (!(TEXTURE_EXTENSIONS as readonly string[]).includes(extension))
    return { code: "texture_extension", detail: "texture path must end in .png or .webp" };
  return null;
}

function mapEntries(map: ReadonlyMap<string, string>): [string, string][] {
  return [...map.entries()].sort(([left], [right]) => compareIds(left, right));
}

function entriesOf(map: TextureMap): [string, string][] {
  return Object.keys(map)
    .sort(compareIds)
    .map((id) => [id, map[id]] as [string, string]);
}

function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function errorDetail(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error) return error;
  return "unknown error";
}

function errorCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error)
    return String((error as { code?: unknown }).code);
  return undefined;
}

type AliasMap = Map<string, string[]>;

function addAlias(aliases: AliasMap, path: string, asset: string) {
  const group = aliases.get(path);
  if (group) group.push(asset);
  else aliases.set(path, [asset]);
}

// ---------------------------------------------------------------------------
// Loading a candidate registry from a project

export type LoadProjectImagesOptions = {
  /** `source.files` for a listing preflight; skips `file()` for absent paths. */
  readonly files?: readonly { readonly path: string; readonly size: number }[];
};

export type LoadProjectImagesResult = {
  /** Ids the registry now holds; sorted. */
  readonly loaded: readonly string[];
  /** Ids superseded by a newer load before this one published. */
  readonly stale: readonly string[];
  /** Declared ids whose file the project does not list. */
  readonly missing: readonly string[];
  /** Files present, but whose first bytes are not PNG or WebP. */
  readonly invalid: readonly string[];
  /** Any other read or decode failure. */
  readonly failed: readonly string[];
  /** One path shared by several asset ids; every id is still loaded. */
  readonly aliases: ReadonlyMap<string, readonly string[]>;
  readonly issues: readonly ProjectImageIssue[];
};

/**
 * Load every declared texture into a registry (normally `ImageAssets`).
 *
 * The provided `CandidateTextures` is the already-validated binding from
 * `ProjectSource.bindTextures`, so this never touches a URL or an absolute
 * path: it only asks the project for bytes it lists. A declared file the
 * project does not list is reported and skipped instead of read. Failures are
 * collected per asset so one bad image cannot stop the rest.
 */
export async function loadProjectImages(
  images: ImageLoadTarget,
  textures: CandidateTextures,
  options: LoadProjectImagesOptions = {},
): Promise<LoadProjectImagesResult> {
  const loaded: string[] = [];
  const stale: string[] = [];
  const missing: string[] = [];
  const invalid: string[] = [];
  const failed: string[] = [];
  const aliases: AliasMap = new Map();
  const issues: ProjectImageIssue[] = [];
  const listed = options.files ? new Set(options.files.map((file) => file.path)) : null;

  for (const [asset, path] of mapEntries(textures.paths)) {
    const idProblem = assetIdProblem(asset);
    if (idProblem) {
      issues.push({ code: "asset_invalid", asset, path, detail: idProblem, blocking: true });
      continue;
    }
    const pathProblem = texturePathProblem(path);
    if (pathProblem) {
      issues.push({ code: pathProblem.code, asset, path, detail: pathProblem.detail, blocking: true });
      continue;
    }
    addAlias(aliases, path, asset);
    if (listed && !listed.has(path)) {
      missing.push(asset);
      issues.push({
        code: "texture_missing",
        asset,
        path,
        detail: `"${path}" is not in the project`,
        blocking: true,
      });
      continue;
    }
    let file: File;
    try {
      file = await textures.file(asset);
    } catch (error) {
      const code = errorCode(error) === "texture_missing" ? "texture_missing" : "read_failed";
      (code === "texture_missing" ? missing : failed).push(asset);
      issues.push({ code, asset, path, detail: errorDetail(error), blocking: true });
      continue;
    }
    const kind = await fileImageKind(file);
    if (!kind) {
      invalid.push(asset);
      issues.push({
        code: "texture_invalid",
        asset,
        path,
        detail: `"${path}" is not a PNG or WebP image`,
        blocking: true,
      });
      continue;
    }
    let accepted: boolean;
    try {
      accepted = await images.load(asset, file);
    } catch (error) {
      const decodeFailure = /invalid PNG\/WebP/.test(errorDetail(error));
      if (decodeFailure) invalid.push(asset);
      else failed.push(asset);
      issues.push({
        code: decodeFailure ? "texture_invalid" : "read_failed",
        asset,
        path,
        detail: errorDetail(error),
        blocking: true,
      });
      continue;
    }
    if (accepted) loaded.push(asset);
    else {
      stale.push(asset);
      issues.push({
        code: "stale",
        asset,
        path,
        detail: `a newer load replaced "${asset}" before it published`,
        blocking: false,
      });
    }
  }

  const sorted = (values: string[]) => Object.freeze([...values].sort(compareIds));
  return {
    loaded: sorted(loaded),
    stale: sorted(stale),
    missing: sorted(missing),
    invalid: sorted(invalid),
    failed: sorted(failed),
    aliases,
    issues,
  };
}


// ---------------------------------------------------------------------------
// Planning a save

export type ProjectImagePlanEntry = {
  readonly asset: string;
  /** Project-relative output path. */
  readonly path: string;
  /** `null` when the registry holds no bytes; the source file is used. */
  readonly kind: ImageKind | null;
  readonly origin: "declared" | "generated";
  /** The source project already holds different bytes at this path. */
  readonly replaced: boolean;
};

export type ProjectImagesPlanOptions = {
  /** Declared `textures` map of the open document; default empty. */
  readonly textures?: TextureMap;
  /** Opened project for reuse and replacement checks; `null` for Save As. */
  readonly source?: ImageSourceView | null;
  /** Folder prefix for generated paths; default `"textures"`. */
  readonly directory?: string;
  /** Compare registry bytes with source bytes; default true. */
  readonly checkReuse?: boolean;
  readonly limits?: Partial<TextureLimits>;
};

export type ProjectImagePlan = {
  /** The map to serialize as the document's `textures`. */
  readonly textures: Readonly<Record<string, string>>;
  readonly entries: readonly ProjectImagePlanEntry[];
  /** One path shared by several ids, kept for the caller's diagnostics. */
  readonly aliases: ReadonlyMap<string, readonly string[]>;
  /** Declared paths whose source bytes already equal the registry bytes. */
  readonly reused: readonly string[];
  readonly issues: readonly ProjectImageIssue[];
  /**
   * Exact registry bytes, keyed by asset. Returns `null` for an asset the
   * registry does not hold so the save falls back to the source project.
   */
  readTexture(asset: string, path: string): Promise<File | null>;
  /** Throw `ProjectImagesError` listing every blocking issue. */
  assertComplete(): void;
};

async function sameBytes(file: Blob, source: ImageSourceView, path: string): Promise<boolean> {
  const listed = source.files.find((info) => info.path === path);
  if (!listed || listed.size !== file.size) return false;
  const sourceBytes = await source.readFile(path);
  const localBytes = new Uint8Array(await file.arrayBuffer());
  if (localBytes.length !== sourceBytes.length) return false;
  for (let index = 0; index < localBytes.length; index += 1)
    if (localBytes[index] !== sourceBytes[index]) return false;
  return true;
}

function slugFor(asset: string, maxLength: number): string {
  let slug = asset
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[-._]+/, "")
    .replace(/[-._]+$/, "");
  if (slug.length > maxLength) slug = slug.slice(0, maxLength).replace(/[-._]+$/, "");
  return slug || "image";
}

function generatedPath(
  asset: string,
  kind: ImageKind,
  taken: ReadonlySet<string>,
  directory: string,
  limits: TextureLimits,
): string {
  const slug = slugFor(asset, limits.maxSlugLength);
  const suffix = textureSuffix(kind);
  for (let attempt = 1; attempt <= 10_000; attempt += 1) {
    const stem = attempt === 1 ? slug : `${slug}-${attempt}`;
    const path = `${directory}/${stem}${suffix}`;
    if (!taken.has(path.toLowerCase())) return path;
  }
  throw new ProjectImagesError([
    {
      code: "path_duplicate",
      asset,
      detail: `no free generated texture path for "${asset}"`,
      blocking: true,
    },
  ]);
}

/**
 * Plan the `textures` map a save should serialize, plus the exact bytes for
 * every asset the registry holds.
 *
 * Declared ids keep their declared path and their exact replacement bytes:
 * nothing is renamed, re-encoded or dropped. An asset without a declared entry
 * gets a deterministic, collision-free path whose suffix comes from its magic
 * bytes. Anything the plan cannot represent is returned as an issue and
 * `assertComplete()` fails instead of writing a lossy document.
 */
export async function planProjectImages(
  registry: ImageRegistryView,
  options: ProjectImagesPlanOptions = {},
): Promise<ProjectImagePlan> {
  const limits = limitsOf(options.limits);
  const directory = options.directory ?? "textures";
  const directoryProblem = texturePathProblem(directory, { limits, texture: false });
  if (directoryProblem) {
    throw new ProjectImagesError([
      {
        code: directoryProblem.code,
        path: directory,
        detail: `generated texture directory ${directoryProblem.detail}`,
        blocking: true,
      },
    ]);
  }

  const issues: ProjectImageIssue[] = [];
  const source = options.source ?? null;
  const declared: [string, string][] = [];
  const aliases: AliasMap = new Map();
  const declaredAssets = new Set<string>();

  for (const [asset, path] of entriesOf(options.textures ?? {})) {
    const idProblem = assetIdProblem(asset, limits);
    if (idProblem) {
      issues.push({ code: "asset_invalid", asset, path, detail: idProblem, blocking: true });
      continue;
    }
    const pathProblem = texturePathProblem(path, { limits });
    if (pathProblem) {
      issues.push({
        code: pathProblem.code,
        asset,
        path: typeof path === "string" ? path : undefined,
        detail: pathProblem.detail,
        blocking: true,
      });
      continue;
    }
    declared.push([asset, path]);
    declaredAssets.add(asset);
    addAlias(aliases, path, asset);
  }

  // A duplicate or case-colliding declared path cannot be written as declared.
  const byLowerPath = new Map<string, string>();
  for (const [asset, path] of declared) {
    const lower = path.toLowerCase();
    const previous = byLowerPath.get(lower);
    if (previous !== undefined) {
      const exact = declared.find(([id]) => id === previous)?.[1] === path;
      issues.push({
        code: exact ? "path_duplicate" : "path_case_collision",
        asset,
        path,
        detail: `textures.${previous} and textures.${asset} both claim "${path}"`,
        blocking: true,
      });
    } else {
      byLowerPath.set(lower, asset);
    }
  }

  const registryIds = [...registry.ids()].sort(compareIds);
  const seenRegistry = new Set<string>();
  for (const asset of registryIds) {
    const idProblem = assetIdProblem(asset, limits);
    if (idProblem) {
      issues.push({ code: "asset_invalid", asset, detail: idProblem, blocking: true });
      continue;
    }
    seenRegistry.add(asset);
  }

  const entries: ProjectImagePlanEntry[] = [];
  const bytes = new Map<string, File>();
  const reused: string[] = [];
  const taken = new Set(byLowerPath.keys());

  for (const [asset, path] of declared) {
    const file = seenRegistry.has(asset) ? registry.file(asset) : undefined;
    if (!file) {
      const inSource = source?.files.some((info) => info.path === path) ?? false;
      issues.push({
        code: "texture_missing",
        asset,
        path,
        detail: inSource
          ? `textures.${asset} is not held locally; the project bytes at "${path}" are used`
          : `textures.${asset} refers to "${path}", which is missing`,
        blocking: !inSource,
      });
      entries.push({ asset, path, kind: null, origin: "declared", replaced: false });
      continue;
    }
    const kind = await fileImageKind(file);
    if (!kind) {
      issues.push({
        code: "texture_invalid",
        asset,
        path,
        detail: `the bytes bound to ${asset} are not a PNG or WebP image`,
        blocking: true,
      });
      entries.push({ asset, path, kind: null, origin: "declared", replaced: false });
      continue;
    }
    if (!path.endsWith(textureSuffix(kind))) {
      issues.push({
        code: "extension_mismatch",
        asset,
        path,
        detail: `"${path}" holds ${kind.toUpperCase()} bytes; the suffix and the bytes disagree`,
        blocking: true,
      });
      entries.push({ asset, path, kind, origin: "declared", replaced: false });
      continue;
    }
    let replaced = false;
    if (source) {
      const listed = source.files.find((info) => info.path === path);
      replaced = listed !== undefined && listed.size !== file.size;
      if (!replaced && listed !== undefined && options.checkReuse !== false) {
        try {
          if (await sameBytes(file, source, path)) reused.push(path);
          else replaced = true;
        } catch (error) {
          // A source read failure never invalidates a replacement save: the
          // registry bytes are still exact and are what the plan writes.
          issues.push({
            code: "read_failed",
            asset,
            path,
            detail: errorDetail(error),
            blocking: false,
          });
        }
      }
    }
    bytes.set(asset, file);
    entries.push({ asset, path, kind, origin: "declared", replaced });
  }

  for (const asset of registryIds) {
    if (declaredAssets.has(asset)) continue;
    const file = registry.file(asset);
    if (!file) {
      issues.push({
        code: "texture_missing",
        asset,
        detail: `${asset} is in the registry but holds no bytes; it cannot be saved`,
        blocking: true,
      });
      continue;
    }
    const kind = await fileImageKind(file);
    if (!kind) {
      issues.push({
        code: "texture_invalid",
        asset,
        detail: `the bytes bound to ${asset} are not a PNG or WebP image`,
        blocking: true,
      });
      continue;
    }
    const path = generatedPath(asset, kind, taken, directory, limits);
    taken.add(path.toLowerCase());
    const replaced = source?.files.some((info) => info.path === path) ?? false;
    bytes.set(asset, file);
    entries.push({ asset, path, kind, origin: "generated", replaced });
  }

  entries.sort((left, right) => compareIds(left.asset, right.asset));
  const textures: Record<string, string> = {};
  for (const entry of entries) textures[entry.asset] = entry.path;
  const frozenIssues = Object.freeze(issues.slice());
  const plan: ProjectImagePlan = {
    textures: Object.freeze(textures),
    entries: Object.freeze(entries),
    aliases,
    reused: Object.freeze(reused),
    issues: frozenIssues,
    async readTexture(asset: string, path: string) {
      const entry = entries.find((candidate) => candidate.asset === asset);
      if (!entry || entry.path !== path) return null;
      return bytes.get(asset) ?? null;
    },
    assertComplete() {
      const blocking = frozenIssues.filter((issue) => issue.blocking);
      if (blocking.length) throw new ProjectImagesError(blocking);
    },
  };
  return plan;
}
