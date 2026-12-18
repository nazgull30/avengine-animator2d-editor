/** Internal options shared by the container encoders. */
export interface CodecRequest {
  /** Square output edge in pixels; width and height are both `size`. */
  size: number;
  fps: number;
  frameCount: number;
  transparent: boolean;
  /** Repaints the whole canvas for frame `index`; async sources may await. */
  draw: (canvas: HTMLCanvasElement, index: number) => void | Promise<void>;
  signal: AbortSignal;
  progress: (fraction: number) => void;
}

/** One encoder attempt for a fixed bitrate. */
export interface AttemptOptions {
  bitrate: number;
}

export type MuxKind = "mp4" | "webm" | "gif";
