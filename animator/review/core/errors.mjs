export const REVIEW_ERROR_CODES = Object.freeze([
  "invalid_argument",
  "unsupported_mode",
  "missing_texture",
  "unknown_id",
  "stale_revision",
  "revision_conflict",
  "path_escape",
  "file_not_found",
  "target_exists",
  "output_conflict",
  "budget_exceeded",
  "concurrent_limit",
  "render_unavailable",
  "render_failed",
  "wasm_package_unavailable",
  "cancelled",
  "job_expired",
  "write_failed",
  "unscoped_write",
  "invalid_deck",
  "unsupported_format",
  "decode_error",
]);

export class ReviewError extends Error {
  constructor(code, message, details = {}) {
    super(message || code);
    this.name = "ReviewError";
    this.code = code;
    this.details = details && typeof details === "object" ? details : {};
  }

  toJSON() {
    return { code: this.code, message: this.message, details: this.details };
  }
}

export function reviewError(code, message, details = {}) {
  return new ReviewError(code, message, details);
}

export function isReviewError(value) {
  return value instanceof ReviewError || Boolean(value && value.name === "ReviewError" && typeof value.code === "string");
}

export function asReviewError(error, fallbackCode = "invalid_argument", fallbackMessage) {
  if (isReviewError(error)) {
    return error instanceof ReviewError
      ? error
      : new ReviewError(error.code, error.message || fallbackMessage || error.code, error.details || {});
  }
  const message = fallbackMessage || (error && error.message) || String(error);
  return new ReviewError(fallbackCode, message, {});
}
