// Secondary preview surface: pose sheets rendered by the shared Rust renderer.
//
// `renderPreview` and `renderComparisonPreview` sample one or two document
// versions through the session, then hand every pose to
// [`renderSheet`](./render.ts), which captures each cell on one offscreen
// Rust device. Nothing here reads or changes the editor's stage, camera,
// transport, selection or history, and the caller keeps ownership of the
// session and its image textures.

import type { ImageAssets } from "../imageAssets";
import { documentAssets, sampledAssets } from "../capture/assets";
import type { MotionPath } from "../motionPath";
import { speedPathSampler } from "../overlays";
import { toStageSample, type AnimatorSession } from "../session";
import { sampleForStage } from "../sampleForStage";
import { buildBalanceOverlay } from "../silhouetteBalance";
import { renderSheet } from "./render";
import {
  overlayFlags,
  type ComparisonVersion,
  type Current,
  type Pose,
  type PreviewFlags,
  type PreviewOptions,
  type VersionPoses,
} from "./types";

export { previewDeviceStats } from "./render";
export type {
  ComparisonVersion,
  PreviewOptions,
  PreviewOverlay,
} from "./types";

/** Sample every requested playhead of one version, plus its overlay inputs. */
function sampleVersion(
  session: AnimatorSession,
  current: Current,
  options: PreviewOptions,
  flags: PreviewFlags,
): VersionPoses {
  const clip = options.clip ?? current.clip;
  const skin = options.skin ?? current.skin;
  const snapshot = session.snapshot();
  const poses: Pose[] = options.times_s.map((time_s) => {
    const sample = toStageSample(
      sampleForStage(session, { clip, skin, pose: null, time_s }),
    );
    const pose: Pose = { time_s, sample };
    if (flags.balance)
      pose.balance = buildBalanceOverlay(sample, () =>
        session.balance(
          clip ? { clip, pose: null, skin, time_s } : { pose: null, skin },
        ),
      );
    return pose;
  });
  let speedPath: MotionPath | undefined;
  if (flags.motionPath) {
    if (!clip) throw Error("motion_path requires a clip");
    const clipInfo = snapshot.document.clips.find((item) => item.id === clip);
    if (!clipInfo) throw Error(`motion_path: unknown clip ${clip}`);
    const requested =
      options.node ?? current.node ?? snapshot.document.skeleton.nodes[0]?.id;
    if (!requested) throw Error("motion_path requires a node");
    if (!snapshot.document.skeleton.nodes.some((item) => item.id === requested))
      throw Error(`motion_path: unknown node ${requested}`);
    speedPath = speedPathSampler(session, clipInfo, skin)(requested);
  }
  return {
    label: "",
    session,
    clip,
    skin,
    ron: session.exportRon().document,
    skeleton: snapshot.document.skeleton.nodes.map((node) => ({
      id: node.id,
      length: node.length ?? null,
    })),
    pixels_per_unit: snapshot.document.units?.pixels_per_unit ?? 1,
    poses,
    ...(speedPath ? { speedPath } : {}),
  };
}

/**
 * Render normalized requests without touching the editor's canvas or state.
 *
 * A multi-sample sheet reserves an 18 px footer per cell, while a single
 * selected frame overlays a compact timestamp bar on its lower edge and keeps
 * the full-height fitted pose. Every pose shares one fit computed from the
 * union of captured artwork, joint origins and any requested overlay extent.
 */
export async function renderPreview(
  session: AnimatorSession,
  images: ImageAssets,
  current: Current,
  options: PreviewOptions,
): Promise<string> {
  const flags = overlayFlags(options);
  const version = sampleVersion(session, current, options, flags);
  return renderSheet({
    versions: [version],
    assets: documentAssets(
      images,
      sampledAssets(version.poses.map((pose) => pose.sample)),
    ),
    options,
    flags,
    compare: false,
  });
}

/**
 * Render two document versions in one synchronized sheet at identical timestamps
 * and one common scale fit from the union of both versions' bounds.
 *
 * Each timestamp batch renders one row per version, so matching timestamps share
 * a column and the same visible time label. The renderer only samples the two
 * sessions; it never loads, edits or changes either document or its history.
 */
export async function renderComparisonPreview(
  versions: readonly [ComparisonVersion, ComparisonVersion],
  images: ImageAssets,
  current: Current,
  options: PreviewOptions,
): Promise<string> {
  const flags = overlayFlags(options);
  const built = versions.map((version, index) => ({
    ...sampleVersion(version.session, current, options, flags),
    label: version.label ?? (index === 0 ? "A" : "B"),
  }));
  return renderSheet({
    versions: built,
    assets: documentAssets(
      images,
      sampledAssets(
        built.flatMap((version) => version.poses.map((pose) => pose.sample)),
      ),
    ),
    options,
    flags,
    compare: true,
  });
}
