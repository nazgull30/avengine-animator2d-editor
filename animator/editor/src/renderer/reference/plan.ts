// One renderer-independent plan for every guide beneath the artwork.
//
// The plan is plain data: reference media placement and seek target, onion
// ghosts sampled through the injected frame provider, the pinned pose and the
// resolved layer order. Nothing here knows about PixiJS or WebGPU, so the DOM
// layer, the PixiJS stage and a future WebGPU overlay encoder consume the same
// numbers.
//
// Guides are editing aids. `withoutGuides` returns the plan an export is allowed
// to render, so a clean export stays free of reference media, ghosts and pins.

import type { PinnedPose } from "../../pinnedPose.ts";
import type { ReferenceSettings } from "../../reference/media.ts";
import type { ViewTransform } from "../overlays/transform.ts";
import {
  planOnionSkins,
  planPinnedPose,
  type GhostFrameProvider,
  type OnionGhost,
  type PinnedLayer,
} from "./ghosts.ts";
import {
  planReferenceMedia,
  type MediaSize,
  type ReferenceMediaPlan,
  type ReferenceMediaSource,
} from "./media.ts";
import { sortByGuideLayer } from "./order.ts";

export type ReferenceGuide = ReferenceMediaPlan | OnionGhost | PinnedLayer;

export type ReferencePlanInput = {
  source?: ReferenceMediaSource;
  settings: ReferenceSettings;
  /** Editor playhead in seconds. */
  time_s: number;
  /** Reference source duration; zero for a still image or an undecoded video. */
  duration_s: number;
  /** Stage view in CSS pixels, the same box the DOM layer fills. */
  view: MediaSize;
  /** Intrinsic reference size, known for an image and after `loadedmetadata`. */
  natural: MediaSize;
  frame: number;
  frame_count: number;
  loop: boolean;
  onion: boolean;
  fps?: number;
  clip_duration_s?: number;
  ghosts_per_side?: number;
  /** The pinned pose is a workspace capture, never a document field. */
  pinned?: PinnedPose;
  /** Preview and export never draw editing guides. */
  preview: boolean;
  camera?: ViewTransform;
  selected?: string;
};

export type ReferencePlan = {
  media?: ReferenceMediaPlan;
  ghosts: OnionGhost[];
  pinned?: PinnedLayer;
  /** Set when the frame provider refused a neighbouring frame. */
  error?: string;
};

/** No source, no ghosts, no pin: an export renders exactly this. */
export function emptyReferencePlan(): ReferencePlan {
  return { ghosts: [] };
}

/** A clean export never receives guides; the plan above is all of them. */
export function withoutGuides(): ReferencePlan {
  return emptyReferencePlan();
}

export function planReferenceLayers(
  input: ReferencePlanInput,
  frames: GhostFrameProvider,
): ReferencePlan {
  const media = planReferenceMedia({
    source: input.source,
    settings: input.settings,
    time_s: input.time_s,
    duration_s: input.duration_s,
    view: input.view,
    natural: input.natural,
  });
  const onion = planOnionSkins(
    {
      onion: input.onion,
      frame: input.frame,
      frame_count: input.frame_count,
      loop: input.loop,
      fps: input.fps,
      duration_s: input.clip_duration_s,
      per_side: input.ghosts_per_side,
    },
    frames,
    input.camera,
    input.selected,
  );
  const pinned = planPinnedPose(input.pinned, {
    preview: input.preview,
    view: input.camera,
    selected: input.selected,
  });
  return {
    ...(media === undefined ? {} : { media }),
    ghosts: onion.ghosts,
    ...(pinned === undefined ? {} : { pinned }),
    ...(onion.error === undefined ? {} : { error: onion.error }),
  };
}

/** Every guide in the plan, bottom to top, ignoring visibility. */
export function referenceGuides(plan: ReferencePlan): ReferenceGuide[] {
  return sortByGuideLayer<ReferenceGuide>([
    ...(plan.media ? [plan.media] : []),
    ...plan.ghosts,
    ...(plan.pinned ? [plan.pinned] : []),
  ]);
}

export function referenceGuideCount(plan: ReferencePlan) {
  return (plan.media ? 1 : 0) + plan.ghosts.length + (plan.pinned ? 1 : 0);
}
