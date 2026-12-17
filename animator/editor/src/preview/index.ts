import { Application, Bounds } from "pixi.js";
import { destroyApp } from "../pixiApp";
import { scene, type Camera } from "../Stage";
import type { ImageAssets } from "../imageAssets";
import type { MotionPath } from "../motionPath";
import type { Overlays } from "../overlays";
import { speedPathSampler } from "../overlays";
import { toStageSample, type AnimatorSession } from "../session";
import type { StageSample } from "../sampleStage";
import { sampleForStage } from "../sampleForStage";
import {
  buildBalanceOverlay,
  type BalanceOverlay,
} from "../silhouetteBalance";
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
type Pose = { time_s: number; sample: StageSample; balance?: BalanceOverlay };
type VersionPoses = {
  label: string;
  session: AnimatorSession;
  clip: string | null;
  skin: string;
  poses: Pose[];
  speedPath?: MotionPath;
};
type Current = { clip: string | null; skin: string; node?: string | null };
function overlayFlags(options: PreviewOptions) {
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
function balanceFor(
  session: AnimatorSession,
  clip: string | null,
  skin: string,
  pose: Pose,
): BalanceOverlay {
  return pose.balance ?? buildBalanceOverlay(pose.sample, () =>
    session.balance(
      clip
        ? { clip, pose: null, skin, time_s: pose.time_s }
        : { pose: null, skin },
    ),
  );
}
function sampleVersion(
  session: AnimatorSession,
  current: Current,
  options: PreviewOptions,
  flags: ReturnType<typeof overlayFlags>,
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
          clip
            ? { clip, pose: null, skin, time_s }
            : { pose: null, skin },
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
    if (
      !snapshot.document.skeleton.nodes.some((item) => item.id === requested)
    )
      throw Error(`motion_path: unknown node ${requested}`);
    speedPath = speedPathSampler(session, clipInfo, skin)(requested);
  }
  return { label: "", session, clip, skin, poses, speedPath };
}
function overlaysFor(
  version: VersionPoses,
  pose: Pose,
  flags: ReturnType<typeof overlayFlags>,
): Overlays | undefined {
  if (!flags.motionPath && !flags.balance) return undefined;
  return {
    past: [],
    future: [],
    onion: false,
    trail: false,
    ...(version.speedPath ? { path: version.speedPath } : {}),
    ...(flags.balance
      ? { balance: balanceFor(version.session, version.clip, version.skin, pose) }
      : {}),
  };
}
async function renderSheet(
  versions: VersionPoses[],
  images: ImageAssets,
  options: PreviewOptions,
  compare: boolean,
): Promise<string> {
  const { cell_width: width, cell_height: height } = options;
  const flags = overlayFlags(options);
  const sampleCount = versions[0]?.poses.length ?? 0;
  const columns = Math.min(options.columns, sampleCount);
  const footer = compare || sampleCount > 1 ? 18 : 0;
  const viewport = height - footer;
  const versionRows = compare ? versions.length : 1;
  const sheet = document.createElement("canvas");
  sheet.width = columns * width;
  sheet.height =
    (columns ? Math.ceil(sampleCount / columns) : 0) *
    versionRows *
    height;
  const ctx = sheet.getContext("2d");
  if (!ctx) throw Error("Preview requires Canvas 2D");
  ctx.fillStyle = "#20242c";
  ctx.fillRect(0, 0, sheet.width, sheet.height);
  ctx.fillStyle = "#f1f5ff";
  ctx.font = "12px monospace";
  ctx.textAlign = "center";
  const app = new Application();
  await app.init({
    width,
    height: viewport,
    resolution: 1,
    preference: "webgl",
    antialias: true,
    backgroundAlpha: 0,
    autoStart: false,
  });
  try {
    const draw = scene(app);
    const props = {
      images,
      selected: "",
      select: () => {},
      setCamera: () => {},
      grid: false,
      pan: false,
      preview: false,
    };
    // Measure Stage art, not just joint origins. Ignore screen-sized markers
    // during fitting, but leave room for them even at the smallest cell size.
    // A comparison uses the union of both versions so they share one pixel scale.
    // Requested overlays extend the fit so motion paths and balance markers stay visible.
    const bounds = new Bounds();
    const camera: Camera = { x: 0, y: 0, zoom: 1 };
    for (const version of versions) {
      for (const pose of version.poses) {
        const { sample } = pose;
        // Fit unclipped artwork: inverse stencils don't bound the visible pixels.
        draw({
          ...props,
          camera,
          sample: { ...sample, slot_clips: undefined },
          bones: false,
        });
        const art = app.stage.getLocalBounds();
        if (art.isValid) bounds.addBounds(art);
        for (const { world } of sample.nodes) {
          bounds.addFrame(world.tx, -world.ty, world.tx, -world.ty);
        }
        if (flags.balance && pose.balance?.report) {
          const report = pose.balance.report;
          const { x, y } = report.center_of_mass.center;
          if (Number.isFinite(x) && Number.isFinite(y))
            bounds.addFrame(x, -y, x, -y);
          for (const point of report.support_points) {
            if (Number.isFinite(point.world.x) && Number.isFinite(point.world.y))
              bounds.addFrame(point.world.x, -point.world.y, point.world.x, -point.world.y);
          }
        }
      }
      for (const point of version.speedPath?.points ?? []) {
        if (Number.isFinite(point.x) && Number.isFinite(point.y))
          bounds.addFrame(point.x, -point.y, point.x, -point.y);
      }
    }
    if (bounds.isValid) {
      camera.center = {
        x: bounds.x + bounds.width / 2,
        y: bounds.y + bounds.height / 2,
      };
      const zoom = Math.min(
        (width - 16) / bounds.width,
        (viewport - 16) / bounds.height,
      );
      if (Number.isFinite(zoom)) camera.zoom = zoom;
    }
    versions.forEach((version, versionIndex) => {
      version.poses.forEach((pose, index) => {
        const { sample, time_s } = pose;
        const column = index % columns;
        const timeRow = Math.floor(index / columns);
        const x = column * width;
        const y =
          (timeRow * versionRows + (compare ? versionIndex : 0)) * height;
        draw({
          ...props,
          camera,
          sample,
          bones: flags.bones,
          overlays: overlaysFor(version, pose, flags),
        });
        ctx.drawImage(app.canvas, x, y);
        const label = `${Number(time_s.toFixed(3))}s`;
        if (footer) {
          ctx.fillStyle = "#f1f5ff";
          ctx.fillText(label, x + width / 2, y + height - 5, width - 4);
        } else {
          // A single selected frame keeps the full-height fitted pose, so overlay
          // the timestamp on its lower edge instead of reserving a footer.
          const bar = Math.min(
            width - 8,
            Math.ceil(ctx.measureText(label).width) + 12,
          );
          ctx.fillStyle = "rgba(24, 28, 36, 0.82)";
          ctx.fillRect(x + (width - bar) / 2, y + height - 23, bar, 17);
          ctx.fillStyle = "#f1f5ff";
          ctx.fillText(label, x + width / 2, y + height - 10, width - 20);
        }
        if (compare) {
          const chip = Math.min(
            width - 8,
            Math.ceil(ctx.measureText(version.label).width) + 10,
          );
          ctx.fillStyle = "rgba(24, 28, 36, 0.82)";
          ctx.fillRect(x + 4, y + 4, chip, 17);
          ctx.fillStyle = "#f1f5ff";
          ctx.textAlign = "left";
          ctx.fillText(version.label, x + 9, y + 17, width - 18);
          ctx.textAlign = "center";
        }
      });
    });
    const png = sheet.toDataURL("image/png").split(",")[1];
    if (!png) throw Error("Could not encode preview PNG");
    return png;
  } finally {
    // The session's ImageAssets owns sprite textures and their sources.
    destroyApp(app);
    sheet.width = sheet.height = 0;
  }
}
/** Render normalized requests without touching the editor's canvas or state. */
export async function renderPreview(
  session: AnimatorSession,
  images: ImageAssets,
  current: Current,
  options: PreviewOptions,
): Promise<string> {
  const flags = overlayFlags(options);
  const version = sampleVersion(session, current, options, flags);
  return renderSheet([version], images, options, false);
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
  const built = versions.map((version, index) => {
    const sampled = sampleVersion(version.session, current, options, flags);
    return {
      ...sampled,
      label: version.label ?? (index === 0 ? "A" : "B"),
    };
  });
  return renderSheet(built, images, options, true);
}
