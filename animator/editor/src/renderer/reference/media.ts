// Local reference media as a renderer-independent layer description.
//
// An image or a pause-and-seek video is a local-only overlay behind the stage.
// The plan resolves the contain fit, the user offset/scale, the opacity and the
// paused seek target once, so a DOM layer, a canvas encoder or a WebGPU overlay
// draw the same thing. Plan time is the editor clock; a positive `offset_s`
// starts the reference later in its source and `loop` wraps it, exactly like
// `mapSourceTime` for the DOM follower.

import { mapSourceTime, type ReferenceSettings } from "../../reference/media.ts";

export type ReferenceMediaKind = "image" | "video";
export type ReferenceMediaSource = {
  name: string;
  kind: ReferenceMediaKind;
  /** Object URL owned by the workspace, never written to a document. */
  url?: string;
};

export type MediaSize = { width: number; height: number };
export type MediaRect = MediaSize & { x: number; y: number };

/** The controls clamp scale to the same bounds, so a plan never inverts. */
export const minReferenceScale = 0.01;
export const maxReferenceScale = 100;

function extent(value: number) {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

/** A straight-through opacity in the 0..1 range the renderer blends with. */
export function clampReferenceOpacity(value: number) {
  return clamp(Number.isFinite(value) ? value : 0, 0, 1);
}

export function clampReferenceScale(value: number) {
  return clamp(
    Number.isFinite(value) ? value : 1,
    minReferenceScale,
    maxReferenceScale,
  );
}

/** Contain-fit inside the view, the same letterboxing as `object-fit: contain`. */
export function containRect(
  source: MediaSize,
  view: MediaSize,
): MediaRect | undefined {
  const width = extent(source.width);
  const height = extent(source.height);
  const viewWidth = extent(view.width);
  const viewHeight = extent(view.height);
  if (!width || !height || !viewWidth || !viewHeight) return;
  const fit = Math.min(viewWidth / width, viewHeight / height);
  const fittedWidth = width * fit;
  const fittedHeight = height * fit;
  return {
    x: (viewWidth - fittedWidth) / 2,
    y: (viewHeight - fittedHeight) / 2,
    width: fittedWidth,
    height: fittedHeight,
  };
}

/**
 * The fitted content scaled about the view centre and moved by the pixel
 * offset, matching the CSS transform on the DOM ghost layer.
 */
export function referenceRect(
  source: MediaSize,
  view: MediaSize,
  settings: Pick<ReferenceSettings, "x" | "y" | "scale">,
): MediaRect | undefined {
  const content = containRect(source, view);
  if (!content) return;
  const scale = clampReferenceScale(settings.scale);
  const cx = extent(view.width) / 2;
  const cy = extent(view.height) / 2;
  const dx = Number.isFinite(settings.x) ? settings.x : 0;
  const dy = Number.isFinite(settings.y) ? settings.y : 0;
  return {
    x: cx + dx + (content.x - cx) * scale,
    y: cy + dy + (content.y - cy) * scale,
    width: content.width * scale,
    height: content.height * scale,
  };
}

/** The same rect on a device-pixel surface; a high-DPI encoder needs no extra path. */
export function referenceRectInDevicePixels(
  plan: Pick<ReferenceMediaPlan, "rect">,
  ratio = 1,
): MediaRect {
  const factor = Number.isFinite(ratio) && ratio > 0 ? ratio : 1;
  const { x, y, width, height } = plan.rect;
  return {
    x: x * factor,
    y: y * factor,
    width: width * factor,
    height: height * factor,
  };
}

export type ReferenceMediaPlan = {
  layer: "reference";
  kind: ReferenceMediaKind;
  name: string;
  /** Hidden media keeps its placement so re-showing it does not refit. */
  visible: boolean;
  opacity: number;
  /** CSS-pixel rect of the visible content, before the device pixel ratio. */
  rect: MediaRect;
  /** Source time a paused video should present; absent for a still image. */
  seek_s?: number;
  loop: boolean;
  speed: number;
};

export type ReferenceMediaInput = {
  source?: ReferenceMediaSource;
  settings: ReferenceSettings;
  /** Editor playhead in seconds. */
  time_s: number;
  /** Source duration; zero or unknown for a still image or an undecoded video. */
  duration_s: number;
  view: MediaSize;
  /** Intrinsic source size, known for an image and after `loadedmetadata`. */
  natural: MediaSize;
};

export function planReferenceMedia(
  input: ReferenceMediaInput,
): ReferenceMediaPlan | undefined {
  const { source, settings } = input;
  if (!source) return;
  const rect = referenceRect(input.natural, input.view, settings);
  if (!rect) return;
  const duration =
    Number.isFinite(input.duration_s) && input.duration_s > 0
      ? input.duration_s
      : 0;
  // A still image has no seek; an undecoded video must not queue one either.
  const seek =
    source.kind === "video" && duration
      ? mapSourceTime(input.time_s, duration, settings)
      : undefined;
  return {
    layer: "reference",
    kind: source.kind,
    name: source.name,
    visible: settings.visible,
    opacity: clampReferenceOpacity(settings.opacity),
    rect,
    ...(seek === undefined ? {} : { seek_s: seek }),
    loop: settings.loop,
    speed:
      Number.isFinite(settings.speed) && settings.speed > 0 ? settings.speed : 1,
  };
}
