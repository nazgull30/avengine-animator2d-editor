import { fps } from "./model.ts";
import type { StageSample } from "./sampleStage";

// A pinned pose is one sampled frame kept exactly as it was captured. Playback,
// scrubbing and camera changes never resample it, so it stays visible and
// stationary as a drawing reference behind the current pose.
export type PinnedPose = {
  sample: StageSample;
  clip: string | null;
  skin: string;
  time_s: number;
};

export function pinPose(
  sample: StageSample,
  clip: string | null,
  skin: string,
  time_s: number,
): PinnedPose {
  return { sample, clip, skin, time_s };
}

export function pinnedPoseLabel(pinned: PinnedPose) {
  return `Pinned pose · ${pinned.clip ?? "Setup"} · F ${Math.round(pinned.time_s * fps)}`;
}

// View-only state: the pin never enters the document, history, autosave drafts
// or an export, and an export renderer is never handed this sample.
export function pinnedStageSample(
  pinned: PinnedPose | undefined,
  shown: boolean,
) {
  return shown ? pinned?.sample : undefined;
}
