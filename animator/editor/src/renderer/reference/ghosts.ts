// Onion skins and the pinned pose as renderer-independent guide layers.
//
// The editor already samples neighbouring frames through `overlaySampler`; this
// module turns that window into a description any renderer can draw: the same
// document frame, tinted and alpha-blended, in the shared guide layer order.
// The frame provider is injected, so the caller owns sampling, caching and
// failure handling while the plan itself stays pure and testable in Node.

import { fps as defaultFps } from "../../model.ts";
import { pinnedStageSample, type PinnedPose } from "../../pinnedPose.ts";
import type { StageSample } from "../../sampleStage.ts";
import {
  worldToScreen,
  type ScreenPoint,
  type ViewTransform,
} from "../overlays/transform.ts";

export type GhostRole = "past" | "future";

export type GhostTint = {
  color: number;
  body_alpha: number;
  overlay_alpha: number;
};

/** Matches the PixiJS onion colours and their overlay doubling. */
export const ghostTints: Record<GhostRole, GhostTint> = {
  past: { color: 0x56caff, body_alpha: 0.4, overlay_alpha: 0.8 },
  future: { color: 0xff799e, body_alpha: 0.24, overlay_alpha: 0.48 },
};

/** Matches the captured-pose layer drawn below the current artwork. */
export const pinnedTint: GhostTint = {
  color: 0x9fe8ff,
  body_alpha: 0.3,
  overlay_alpha: 0.55,
};

/** Marker radius in screen pixels, matching the existing ghost joint dot. */
export const ghostMarkerRadius = 3;

export type GuideMarker = ScreenPoint & { radius: number };

/**
 * The selected joint on the guide, projected with the shared `ViewTransform`.
 * The radius stays in screen pixels so a ghost marker keeps its size on zoom.
 */
export function guideMarker(
  sample: StageSample,
  view: ViewTransform | undefined,
  selected: string | undefined,
): GuideMarker | undefined {
  if (!view || !selected) return;
  const world = sample.nodes.find((node) => node.id === selected)?.world;
  if (!world || !Number.isFinite(world.tx) || !Number.isFinite(world.ty)) return;
  return {
    ...worldToScreen(view, { x: world.tx, y: world.ty }),
    radius: ghostMarkerRadius,
  };
}

/** Samples the document at one time; `undefined` means that frame is missing. */
export type GhostFrameProvider = (time_s: number) => StageSample | undefined;

export type OnionOptions = {
  onion: boolean;
  /** Current frame index on the clip frame grid. */
  frame: number;
  /** Frames in the clip, `ceil(duration_s * fps)`. */
  frame_count: number;
  loop: boolean;
  fps?: number;
  /** Clip length, so the last frame never lands past the end. */
  duration_s?: number;
  /** Ghosts per side, 1 through 4; the nearest one draws on top. */
  per_side?: number;
};

export type OnionGhost = {
  layer: GhostRole;
  role: GhostRole;
  /** Frames away from the current frame, at least 1. */
  distance: number;
  /** Frame index the ghost was sampled at, wrapped when the clip loops. */
  frame: number;
  time_s: number;
  sample: StageSample;
  tint: GhostTint;
  marker?: GuideMarker;
};

export type OnionWindow = {
  ghosts: OnionGhost[];
  /** Set when the frame provider refused a neighbouring frame. */
  error?: string;
};

/**
 * Same window as the PixiJS onion skin: up to four frames back and forward, the
 * farthest one by default, past before future. A missing or throwing frame is
 * skipped instead of interrupting the current pose.
 */
export function planOnionSkins(
  options: OnionOptions,
  frames: GhostFrameProvider,
  view?: ViewTransform,
  selected?: string,
): OnionWindow {
  const result: OnionWindow = { ghosts: [] };
  const end = Math.max(0, Math.floor(options.frame_count));
  if (!options.onion || !end) return result;
  const perSide = Math.min(
    4,
    Math.max(1, Math.floor(options.per_side ?? 1)),
  );
  const fps =
    Number.isFinite(options.fps) && (options.fps ?? 0) > 0
      ? (options.fps as number)
      : defaultFps;
  const radius = options.loop ? Math.min(10, Math.floor(end / 2)) : 10;
  for (const sign of [-1, 1] as const) {
    const role: GhostRole = sign < 0 ? "past" : "future";
    const available = options.loop
      ? radius
      : Math.min(radius, sign < 0 ? options.frame : end - options.frame);
    if (!available) continue;
    const farthest = Math.min(4, available);
    const nearest = Math.max(1, farthest - perSide + 1);
    // Farthest first, so the nearest ghost is drawn last and stays on top.
    for (let distance = farthest; distance >= nearest; distance--) {
      const index = options.frame + sign * distance;
      const frame = options.loop ? ((index % end) + end) % end : index;
      const rawTime = frame / fps;
      const duration =
        Number.isFinite(options.duration_s) && (options.duration_s ?? 0) > 0
          ? (options.duration_s as number)
          : 0;
      const time_s = duration ? Math.min(rawTime, duration) : rawTime;
      let sample: StageSample | undefined;
      try {
        sample = frames(time_s);
      } catch (error) {
        result.error = `Overlay: ${String(error)}`;
        continue;
      }
      if (!sample) continue;
      const marker = guideMarker(sample, view, selected);
      result.ghosts.push({
        layer: role,
        role,
        distance,
        frame,
        time_s,
        sample,
        tint: ghostTints[role],
        ...(marker === undefined ? {} : { marker }),
      });
    }
  }
  return result;
}

export type PinnedLayer = {
  layer: "pinned";
  sample: StageSample;
  clip: string | null;
  skin: string;
  time_s: number;
  tint: GhostTint;
  marker?: GuideMarker;
};

export type PinnedOptions = {
  /** Preview and export never draw the pin. */
  preview: boolean;
  view?: ViewTransform;
  selected?: string;
};

/**
 * The captured frame exactly as it was pinned: the sample is never resampled,
 * so playback and scrubbing leave the reference stationary.
 */
export function planPinnedPose(
  pinned: PinnedPose | undefined,
  options: PinnedOptions,
): PinnedLayer | undefined {
  const sample = pinnedStageSample(pinned, !options.preview);
  if (!pinned || !sample) return;
  const marker = guideMarker(sample, options.view, options.selected);
  return {
    layer: "pinned",
    sample,
    clip: pinned.clip,
    skin: pinned.skin,
    time_s: pinned.time_s,
    tint: pinnedTint,
    ...(marker === undefined ? {} : { marker }),
  };
}
