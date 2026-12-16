/** Errors surfaced by the browser-only video encoder. */
export type VideoEncodeErrorCode =
  | "invalid_input"
  | "aborted"
  | "transparent_unsupported"
  | "codec_unavailable"
  | "frame_draw"
  | "encoder_failed"
  | "size_limit_exceeded";

export class VideoEncodeError extends Error {
  readonly code: VideoEncodeErrorCode;

  constructor(code: VideoEncodeErrorCode, message: string) {
    super(message);
    this.name = "VideoEncodeError";
    this.code = code;
  }
}

/** Rejection used when the caller aborts through its `AbortSignal`. */
export function abortError(): Error {
  return new DOMException("Video encoding aborted", "AbortError");
}

export function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortError();
}
