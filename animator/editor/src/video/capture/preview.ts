// Preview-pose capture plans: the editor's Preview settings as capture JSON.
//
// The editor preview is not part of the document. A mix layer stack, a mirror
// and the angle modifier are preview-only state that the live stage shows and
// the document text cannot carry, so an export of the posed preview has to name
// the plan it wants rendered. This module turns those settings into the JSON the
// shared Rust capture installs, so the export renders exactly the pose the
// Preview surface shows without mutating the document, its history or the
// transport.
//
// The plan carries no time: the capture seeks one installed plan, and the angle
// preset's fade envelope is resolved at the playhead of every sampled frame by
// the same runtime sampler the editor previews with.

import type { AnglePreset } from "../../session/session";
import type { CaptureCamera } from "../../capture/request";

/** The editor's Preview angle modifier: one preset and one caller angle. */
export type PreviewAngle = {
  readonly preset: AnglePreset;
  readonly angle_deg: number;
};

/** Explicit non-document inputs one Preview-pose export renders. */
export type PreviewCapture = {
  /** Evaluation plan JSON, resolved for the exported skin. */
  readonly plan: string;
  /** True when the Preview surface is mirrored, reflected once on X. */
  readonly mirrored: boolean;
};

/**
 * Re-target one stage plan at another skin.
 *
 * The dialog exports the skin it selects, while the live stage plan was built
 * for the skin the editor is presenting, so only the `skin` field changes.
 */
export function withPlanSkin(plan: string, skin: string): string {
  const parsed: unknown = JSON.parse(plan);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new TypeError("a preview plan must be a JSON object");
  }
  return JSON.stringify({ ...(parsed as Record<string, unknown>), skin });
}

/** Plan JSON for one clip rendered with the Preview angle modifier applied. */
export function anglePlan(clip: string, skin: string, angle: PreviewAngle): string {
  return JSON.stringify({
    skin,
    pose: null,
    clip,
    layers: [],
    crossfade: null,
    angle: { preset: angle.preset, angle_deg: angle.angle_deg },
  });
}

/**
 * Plan JSON for one Preview pose.
 *
 * The angle modifier replaces the clip's own pose, exactly like the preview
 * surface samples it; otherwise the stage plan (a mix layer stack, a crossfade
 * or one clean clip) is re-targeted at the exported skin.
 */
export function previewPosePlan(input: {
  readonly clip: string;
  readonly skin: string;
  readonly stagePlan: string;
  readonly angle?: PreviewAngle;
}): string {
  const { clip, skin, stagePlan, angle } = input;
  if (angle && angle.preset.joints.length > 0) return anglePlan(clip, skin, angle);
  return withPlanSkin(stagePlan, skin);
}

/**
 * Reflect one capture camera about the centre of its target.
 *
 * A mirrored Preview surface flips the finished frame once around its own
 * vertical centre, so the camera keeps its scale and mirrored content lands on
 * the same pixels: the presentation origin moves to `width - origin_x` and the
 * frame is reflected on X about that origin.
 */
export function mirroredCamera(camera: CaptureCamera, width: number): CaptureCamera {
  return {
    scale: camera.scale,
    origin_px: [width - camera.origin_px[0], camera.origin_px[1]],
    mirror_x: true,
  };
}
