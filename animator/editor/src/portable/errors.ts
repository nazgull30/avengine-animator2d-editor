// Portable project IO: the single error type and the resource bounds every
// reader and writer applies. Nothing in this directory throws a bare Error.

export type PortableIoErrorCode =
  | "source_unavailable"
  | "path_invalid"
  | "path_duplicate"
  | "path_case_collision"
  | "asset_invalid"
  | "document_missing"
  | "document_empty"
  | "document_invalid_utf8"
  | "limit_exceeded"
  | "texture_missing"
  | "texture_invalid"
  | "texture_extension"
  | "zip_corrupt"
  | "zip_unsupported"
  | "handle_not_permitted"
  | "confirm_required"
  | "confirm_declined"
  | "write_failed"
  | "read_failed";

export type PortableIoErrorOptions = {
  path?: string;
  detail?: string;
  partial?: readonly string[];
  cause?: unknown;
};

/** Every failure from `src/portable` carries a stable code and, when known, the
 * project-relative path or archive entry that caused it. */
export class PortableIoError extends Error {
  readonly code: PortableIoErrorCode;
  readonly path?: string;
  readonly detail?: string;
  readonly partial?: readonly string[];

  constructor(
    code: PortableIoErrorCode,
    message: string,
    options: PortableIoErrorOptions = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "PortableIoError";
    this.code = code;
    if (options.path !== undefined) this.path = options.path;
    if (options.detail !== undefined) this.detail = options.detail;
    if (options.partial !== undefined) this.partial = [...options.partial];
  }
}

export function fail(
  code: PortableIoErrorCode,
  message: string,
  options: PortableIoErrorOptions = {},
): never {
  throw new PortableIoError(code, message, options);
}

/**
 * Reader and writer bounds. They exist so a hostile or corrupt archive cannot
 * allocate or inflate unbounded data, and so a project folder walk cannot run
 * away. Values are deliberately generous for authored art projects.
 */
export type PortableIoLimits = {
  /** Files or ZIP entries visited in one open. */
  readonly maxEntries: number;
  /** Total bytes of the archive blob or of all walked file sizes. */
  readonly maxArchiveBytes: number;
  /** `animator.ron` bytes. */
  readonly maxDocumentBytes: number;
  /** One texture payload, compressed or not. */
  readonly maxTextureBytes: number;
  /** Sum of every payload read or written in one operation. */
  readonly maxTotalBytes: number;
  /** Characters in one project-relative path. */
  readonly maxPathLength: number;
  /** Slash-separated segments in one path. */
  readonly maxPathSegments: number;
  /** Nested directories walked from a directory handle. */
  readonly maxDepth: number;
};

export const DEFAULT_LIMITS: PortableIoLimits = Object.freeze({
  maxEntries: 4096,
  maxArchiveBytes: 512 * 1024 * 1024,
  maxDocumentBytes: 64 * 1024 * 1024,
  maxTextureBytes: 32 * 1024 * 1024,
  maxTotalBytes: 512 * 1024 * 1024,
  maxPathLength: 512,
  maxPathSegments: 32,
  maxDepth: 16,
});

export function resolveLimits(
  overrides: Partial<PortableIoLimits> = {},
): PortableIoLimits {
  const limits: PortableIoLimits = { ...DEFAULT_LIMITS, ...overrides };
  for (const [name, value] of Object.entries(limits)) {
    if (!Number.isSafeInteger(value) || value <= 0)
      fail("limit_exceeded", `${name} must be a positive integer`, {
        detail: name,
      });
  }
  return limits;
}

export function checkLimit(
  actual: number,
  limit: number,
  what: string,
  path?: string,
): void {
  if (actual > limit)
    fail(
      "limit_exceeded",
      `${what} exceeds the ${limit}-byte limit`,
      path === undefined ? { detail: what } : { detail: what, path },
    );
}
