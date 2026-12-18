// Shared data model for the preview surface.
//
// The preview only ever names poses: a timestamp, the sampled pose the runtime
// returned for it, and the balance report that timestamp produced. Rendering and
// sampling are separate modules so neither has to know the other's internals.

import type { MotionPath } from "../motionPath";
import type { StageSample } from "../sampleStage";
import type { BalanceOverlay } from "../silhouetteBalance";
import type { AnimatorSession } from "../session";

/** Diagnostic overlays a preview may add on top of the clean pose. */
export type PreviewOverlay =
  | "bones"
  | "motion_path"
  | "speed_path"
  | "speed"
  | "silhouette_balance"
  | "silhouette"
  | "balance";

export type PreviewOptions = {
  clip?: string;
  skin?: string;
  times_s: readonly number[];
  cell_width: number;
  cell_height: number;
  columns: number;
  bones: boolean;
  /** Requested diagnostic overlays; omitted keeps the clean export. */
  overlays?: readonly string[];
  /** Motion path overlay uses this document node, defaulting to the selection or first node. */
  node?: string;
};

export type ComparisonVersion = {
  session: AnimatorSession;
  /** Short cell label; defaults to `A` for the first version and `B` for the second. */
  label?: string;
};

/** Overlay layers one preview request asked for materialised. */
export type PreviewFlags = {
  bones: boolean;
  motionPath: boolean;
  balance: boolean;
};

/** One sampled cell: the playhead, its pose and its optional balance report. */
export type Pose = {
  time_s: number;
  sample: StageSample;
  balance?: BalanceOverlay;
};

/** One document version sampled at every requested playhead. */
export type VersionPoses = {
  label: string;
  session: AnimatorSession;
  clip: string | null;
  skin: string;
  /** Document text the version renders from, so the renderer reloads it. */
  ron: string;
  /** Authored bone lengths, for the skeletal overlay. */
  skeleton: readonly { id: string; length: number | null }[];
  pixels_per_unit: number;
  poses: Pose[];
  speedPath?: MotionPath;
};

/** Selected clip, skin and node of the live editor. */
export type Current = { clip: string | null; skin: string; node?: string | null };

/** Materialised overlay flags for one request. */
export function overlayFlags(options: PreviewOptions): PreviewFlags {
  const requested = options.overlays ?? [];
  return {
    bones: options.bones || requested.includes("bones"),
    motionPath: requested.some(
      (name) => name === "motion_path" || name === "speed_path" || name === "speed",
    ),
    balance: requested.some(
      (name) =>
        name === "silhouette_balance" ||
        name === "silhouette" ||
        name === "balance",
    ),
  };
}
