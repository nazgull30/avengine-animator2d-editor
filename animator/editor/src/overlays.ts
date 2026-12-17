import { fps } from "./model";
import { motionPathFromPositions, type MotionPath } from "./motionPath";
import type { BalanceOverlay } from "./silhouetteBalance";
import { sampleForStage } from "./sampleForStage";
import type { StageSample } from "./sampleStage";
import type { AnimatorSession } from "./session";

export type Neighbor = { distance: number; sample: StageSample };
export type Overlays = {
  past: Neighbor[];
  future: Neighbor[];
  onion: boolean;
  trail: boolean;
  path?: MotionPath;
  balance?: BalanceOverlay;
  error?: string;
};

// One cache per workspace snapshot, clip and skin. Keep this independent of
// selection, camera and the playback clock so a sliding window reuses poses.
export function overlaySampler(
  session: Pick<AnimatorSession, "sample" | "mesh">,
  clip: { id: string; duration_s: number },
  skin: string,
) {
  const end = Math.ceil(clip.duration_s * fps);
  const cache = new Map<number, StageSample>();
  function read(frame: number) {
    const cached = cache.get(frame);
    if (cached) return cached;
    const sample = sampleForStage(session, {
      clip: clip.id,
      skin,
      pose: null,
      time_s: Math.min(frame / fps, clip.duration_s),
    });
    if (cache.size >= 32) cache.delete(cache.keys().next().value!);
    cache.set(frame, sample);
    return sample;
  }
  return (frame: number, loop: boolean, onion: boolean, trail: boolean) => {
    const result: Overlays = { past: [], future: [], onion, trail };
    if (!end || (!onion && !trail)) return result;
    // Playback wraps [0, end); a non-looping clip also shows its exact end.
    const radius = loop ? Math.min(10, Math.floor(end / 2)) : 10;
    for (const sign of [-1, 1]) {
      const available = loop
        ? radius
        : Math.min(radius, sign < 0 ? frame : end - frame);
      if (!available) continue;
      const ghost = Math.min(4, available);
      const side = sign < 0 ? result.past : result.future;
      try {
        for (let distance = 1; distance <= available; distance++) {
          if (!trail && distance !== ghost) continue;
          const index = frame + sign * distance;
          side.push({
            distance,
            sample: read(loop ? (index + end) % end : index),
          });
        }
      } catch (error) {
        // Never bridge a missing pose or interrupt the current frame.
        result.error = `Overlay: ${String(error)}`;
      }
    }
    return result;
  };
}

// Measure the selected joint over the whole clip on the frame grid, using the
// same uniform sample count and finite differences as Motion analysis.
export function speedPathSampler(
  session: Pick<AnimatorSession, "sample" | "mesh">,
  clip: { id: string; duration_s: number },
  skin: string,
) {
  const end = Math.ceil(clip.duration_s * fps);
  const count = Math.max(2, end + 1);
  return (node: string): MotionPath => {
    const positions: { x: number; y: number }[] = [];
    for (let index = 0; index < count; index++) {
      const time_s =
        index + 1 === count
          ? clip.duration_s
          : (index * clip.duration_s) / (count - 1);
      const sample = sampleForStage(session, {
        clip: clip.id,
        skin,
        pose: null,
        time_s,
      });
      const world = sample.nodes.find((candidate) => candidate.id === node)?.world;
      if (!world)
        throw new Error(`Joint ${node} is missing from the sampled pose.`);
      positions.push({ x: world.tx, y: world.ty });
    }
    return motionPathFromPositions(positions, clip.duration_s);
  };
}
