// One preview sheet drawn by the shared Rust offscreen renderer.
//
// The surface keeps the shape the editor already publishes — cells with a
// timestamp footer, a comparison row per document version and diagnostic
// overlays — but the artwork itself no longer comes from a PixiJS application.
// Every cell is a real frame of the shared Rust renderer, read back from its own
// colour target, so a preview is exactly the pose the request named and needs no
// presented canvas, camera or transport from the editor.
//
// One offscreen device serves the whole sheet: the document text is reloaded on
// that device between versions, and the device is released when the sheet is
// encoded. Overlays are renderer-independent Canvas2D descriptions from
// `renderer/overlays`, projected through the same fitted camera as the artwork.

import type {
  CaptureAssets,
  CaptureFrame,
  CaptureSession,
} from "../capture/frame";
import { openCapture } from "../capture/frame";
import type { CaptureCamera } from "../capture/request";
import { artworkBounds, fitArtworkCamera, touchesArtworkEdge } from "../capture/fit";
import { unionBounds, unionPoint, type BoundsRect } from "../video/render/fit";
import { traceAlphaContours, type OverlayContour } from "../silhouetteBalance";
import { paintOverlay } from "../renderer/overlays/canvas";
import { balanceOverlay } from "../renderer/overlays/balance";
import { motionOverlay } from "../renderer/overlays/path";
import { skeletalOverlay } from "../renderer/overlays/skeletal";
import { skeletonFromSample } from "../renderer/overlays/live";
import type { ViewTransform } from "../renderer/overlays/transform";
import type { OverlayPrimitive } from "../renderer/overlays/primitives";
import type { Pose, PreviewFlags, PreviewOptions, VersionPoses } from "./types";

/** Smallest probe scale; below this a fit is accepted from a clipped probe. */
const MIN_PROBE_SCALE = 1 / 64;

/** Sheet backdrop behind transparent cells, unchanged from the canvas sheet. */
const SHEET_BACKGROUND = "#20242c";

/** Footer height a multi-frame or comparison sheet reserves per cell. */
const FOOTER_HEIGHT = 18;

/** Device lifecycle counters for checks and diagnostics. */
const devices = { opened: 0, closed: 0, backend: "" as string };

/** Opens, releases and the last renderer generation of this module's devices. */
export function previewDeviceStats(): {
  opened: number;
  closed: number;
  backend: string;
} {
  return { ...devices };
}

type SheetInput = {
  readonly versions: readonly VersionPoses[];
  readonly assets: CaptureAssets;
  readonly options: PreviewOptions;
  readonly flags: PreviewFlags;
  readonly compare: boolean;
};

type SheetGeometry = {
  width: number;
  height: number;
  viewport: number;
  columns: number;
  rows: number;
  footer: number;
  versionRows: number;
  samples: number;
};

function geometryOf(input: SheetInput): SheetGeometry {
  const { cell_width: width, cell_height: height, columns: requested } = input.options;
  const samples = input.versions[0]?.poses.length ?? 0;
  const columns = Math.min(requested, samples);
  const footer = input.compare || samples > 1 ? FOOTER_HEIGHT : 0;
  return {
    width,
    height,
    footer,
    columns,
    rows: columns ? Math.ceil(samples / columns) : 0,
    viewport: height - footer,
    versionRows: input.compare ? input.versions.length : 1,
    samples,
  };
}

function sourceOf(version: VersionPoses, assets: CaptureAssets) {
  return { ron: version.ron, assets };
}

/** Reload the session's document only when the version text actually changed. */
async function loadVersion(
  session: CaptureSession,
  loaded: { ron: string | null },
  version: VersionPoses,
  assets: CaptureAssets,
): Promise<void> {
  if (loaded.ron === version.ron) return;
  await session.reload(sourceOf(version, assets));
  loaded.ron = version.ron;
}

/**
 * Stage-space points the fit must cover beyond the artwork.
 *
 * Joint origins keep a rig visible even when every attachment is transparent,
 * and a requested motion path or balance report extends the union so its
 * markers stay in frame. Stage Y is down, matching the captured pixels.
 */
function extentPoints(
  version: VersionPoses,
  pose: Pose,
  flags: PreviewFlags,
): { x: number; y: number }[] {
  const points: { x: number; y: number }[] = [];
  for (const { world } of pose.sample.nodes) {
    if (Number.isFinite(world.tx) && Number.isFinite(world.ty))
      points.push({ x: world.tx, y: -world.ty });
  }
  if (flags.balance && pose.balance?.report) {
    const report = pose.balance.report;
    const { x, y } = report.center_of_mass.center;
    if (Number.isFinite(x) && Number.isFinite(y)) points.push({ x, y: -y });
    for (const point of report.support_points) {
      if (Number.isFinite(point.world.x) && Number.isFinite(point.world.y))
        points.push({ x: point.world.x, y: -point.world.y });
    }
  }
  if (flags.motionPath && version.speedPath)
    for (const point of version.speedPath.points) {
      if (Number.isFinite(point.x) && Number.isFinite(point.y))
        points.push({ x: point.x, y: -point.y });
    }
  return points;
}

/**
 * Camera that fits every version and every playhead into one cell.
 *
 * One probe frame per pose reports the artwork pixels the shared pass actually
 * drew; a probe that reaches the cell edge may have clipped larger artwork, so
 * the probe scale halves and repeats. Joint origins and requested overlay
 * extents join the same union, which is why both versions of a comparison share
 * one pixel scale instead of being fitted separately.
 */
async function fitCamera(
  session: CaptureSession,
  input: SheetInput,
  geometry: SheetGeometry,
  loaded: { ron: string | null },
): Promise<CaptureCamera> {
  const width = geometry.width;
  const height = geometry.viewport;
  let probeScale = 1;
  for (;;) {
    const probe: CaptureCamera = {
      scale: probeScale,
      origin_px: [width / 2, height / 2],
    };
    let union: BoundsRect | null = null;
    let clipped = false;
    for (const version of input.versions) {
      await loadVersion(session, loaded, version, input.assets);
      const unit = version.pixels_per_unit * probeScale;
      for (const pose of version.poses) {
        const frame = await session.frame({
          width,
          height,
          clip: version.clip,
          skin: version.skin,
          pose: null,
          time_s: pose.time_s,
          camera: probe,
          alpha: 1,
        });
        const bounds = artworkBounds(frame.rgba, width, height);
        if (bounds) {
          union = unionBounds(union, bounds);
          if (touchesArtworkEdge(bounds, width, height)) clipped = true;
        }
        for (const point of extentPoints(version, pose, input.flags))
          union = unionPoint(
            union,
            width / 2 + point.x * unit,
            height / 2 + point.y * unit,
          );
      }
    }
    if (probeScale <= MIN_PROBE_SCALE || (!clipped && union)) {
      if (!union) return probe;
      return fitArtworkCamera(union, { width, height, camera: probe }, { width, height });
    }
    probeScale /= 2;
  }
}

/** Alpha channel of one readback, as the contour tracer expects it. */
function alphaOf(frame: CaptureFrame): Uint8Array {
  const alpha = new Uint8Array(frame.width * frame.height);
  for (let index = 0; index < alpha.length; index += 1)
    alpha[index] = frame.rgba[index * 4 + 3] ?? 0;
  return alpha;
}

/**
 * Rendered silhouette of one captured cell, in document space.
 *
 * The tracer works in image pixels, so every contour corner is mapped back
 * through the same presentation the frame was captured with; rings are
 * reversed because document space is Y-up.
 */
function silhouetteOf(
  frame: CaptureFrame,
  camera: CaptureCamera,
  unit: number,
): OverlayContour[] {
  if (!(unit > 0) || !Number.isFinite(unit)) return [];
  const [originX, originY] = camera.origin_px;
  const height = frame.height;
  return traceAlphaContours(alphaOf(frame), frame.width, frame.height)
    .map((contour) =>
      contour
        .map((point) => ({
          x: (point.x - originX) / unit,
          y: (height - point.y - originY) / unit,
        }))
        .reverse(),
    )
    .filter((contour) => contour.length >= 3);
}

/** Move one screen-space primitive by one cell offset. */
function offset(primitive: OverlayPrimitive, dx: number, dy: number): OverlayPrimitive {
  switch (primitive.kind) {
    case "line":
      return {
        ...primitive,
        x1: primitive.x1 + dx,
        y1: primitive.y1 + dy,
        x2: primitive.x2 + dx,
        y2: primitive.y2 + dy,
      };
    case "polyline":
    case "polygon":
      return {
        ...primitive,
        points: primitive.points.map((point) => ({ x: point.x + dx, y: point.y + dy })),
      };
    case "circle":
      return { ...primitive, x: primitive.x + dx, y: primitive.y + dy };
    case "rect":
      return { ...primitive, x: primitive.x + dx, y: primitive.y + dy };
  }
}

/** Every overlay description for one cell, in paint order. */
function cellOverlays(
  version: VersionPoses,
  pose: Pose,
  frame: CaptureFrame,
  camera: CaptureCamera,
  unit: number,
  flags: PreviewFlags,
): OverlayPrimitive[] {
  // The renderer maps a document point to `y = height - offset - value * unit`,
  // so the overlay origin sits one frame height above the presentation offset.
  const view: ViewTransform = {
    x: camera.origin_px[0],
    y: frame.height - camera.origin_px[1],
    scale: unit,
  };
  const primitives: OverlayPrimitive[] = [];
  if (flags.bones) {
    const { bones, joints } = skeletonFromSample(pose.sample, version.skeleton, "");
    primitives.push(...skeletalOverlay({ view, bones, joints }).primitives);
  }
  if (flags.motionPath && version.speedPath)
    primitives.push(...motionOverlay({ view, motion: version.speedPath }).primitives);
  if (flags.balance && pose.balance)
    primitives.push(
      ...balanceOverlay({
        view,
        balance: {
          ...pose.balance,
          silhouette:
            pose.balance.silhouette.length > 0
              ? pose.balance.silhouette
              : silhouetteOf(frame, camera, unit),
        },
      }).primitives,
    );
  return primitives;
}

/** Timestamp label of one cell, matching the canvas sheet's placement. */
function paintLabel(
  ctx: CanvasRenderingContext2D,
  label: string,
  x: number,
  y: number,
  width: number,
  height: number,
  footer: number,
) {
  if (footer) {
    ctx.fillStyle = "#f1f5ff";
    ctx.fillText(label, x + width / 2, y + height - 5, width - 4);
    return;
  }
  // A single selected frame keeps the full-height fitted pose, so the timestamp
  // sits in a bar on its lower edge instead of a reserved footer.
  const bar = Math.min(width - 8, Math.ceil(ctx.measureText(label).width) + 12);
  ctx.fillStyle = "rgba(24, 28, 36, 0.82)";
  ctx.fillRect(x + (width - bar) / 2, y + height - 23, bar, 17);
  ctx.fillStyle = "#f1f5ff";
  ctx.fillText(label, x + width / 2, y + height - 10, width - 20);
}

/** Version chip drawn in the top-left corner of a comparison cell. */
function paintChip(
  ctx: CanvasRenderingContext2D,
  label: string,
  x: number,
  y: number,
  width: number,
) {
  const chip = Math.min(width - 8, Math.ceil(ctx.measureText(label).width) + 10);
  ctx.fillStyle = "rgba(24, 28, 36, 0.82)";
  ctx.fillRect(x + 4, y + 4, chip, 17);
  ctx.fillStyle = "#f1f5ff";
  ctx.textAlign = "left";
  ctx.fillText(label, x + 9, y + 17, width - 18);
  ctx.textAlign = "center";
}

/** Reusable frame canvas that blits one readback into the sheet. */
function blitter(ctx: CanvasRenderingContext2D) {
  const cell = document.createElement("canvas");
  const cellContext = cell.getContext("2d");
  if (!cellContext) throw Error("Preview requires Canvas 2D");
  return (frame: CaptureFrame, x: number, y: number) => {
    if (cell.width !== frame.width || cell.height !== frame.height) {
      cell.width = frame.width;
      cell.height = frame.height;
    }
    cellContext.putImageData(
      new ImageData(new Uint8ClampedArray(frame.rgba), frame.width, frame.height),
      0,
      0,
    );
    ctx.drawImage(cell, x, y);
  };
}

/**
 * Render the requested versions into one PNG sheet.
 *
 * The sheet is composed over an opaque backdrop so transparent cells show the
 * sheet colour, and every cell is drawn at the fitted camera. One device is
 * opened for the sheet and released before the PNG is returned, even when a
 * frame fails.
 */
export async function renderSheet(input: SheetInput): Promise<string> {
  const geometry = geometryOf(input);
  if (!geometry.samples || !geometry.columns)
    throw Error("a preview needs at least one timestamp");
  const { width, height, viewport, columns, versionRows, footer } = geometry;
  const sheet = document.createElement("canvas");
  sheet.width = columns * width;
  sheet.height = Math.max(1, geometry.rows * versionRows * height);
  const ctx = sheet.getContext("2d");
  if (!ctx) throw Error("Preview requires Canvas 2D");
  ctx.fillStyle = SHEET_BACKGROUND;
  ctx.fillRect(0, 0, sheet.width, sheet.height);
  ctx.fillStyle = "#f1f5ff";
  ctx.font = "12px monospace";
  ctx.textAlign = "center";
  const first = input.versions[0];
  if (!first) throw Error("a preview needs at least one version");
  const session = await openCapture(sourceOf(first, input.assets), {
    width,
    height: viewport,
  });
  devices.opened += 1;
  devices.backend = session.backend;
  try {
    // The probe pass leaves the session on the last version it measured, so the
    // render pass starts from an unknown document and reloads on first use.
    const loaded: { ron: string | null } = { ron: null };
    const camera = await fitCamera(session, input, geometry, loaded);
    const blit = blitter(ctx);
    for (const [versionIndex, version] of input.versions.entries()) {
      await loadVersion(session, loaded, version, input.assets);
      const unit = camera.scale * version.pixels_per_unit;
      for (const [index, pose] of version.poses.entries()) {
        const column = index % columns;
        const timeRow = Math.floor(index / columns);
        const x = column * width;
        const y = (timeRow * versionRows + (input.compare ? versionIndex : 0)) * height;
        const frame = await session.frame({
          width,
          height: viewport,
          clip: version.clip,
          skin: version.skin,
          pose: null,
          time_s: pose.time_s,
          camera,
          alpha: 0,
        });
        blit(frame, x, y);
        const overlays = cellOverlays(version, pose, frame, camera, unit, input.flags);
        if (overlays.length > 0) {
          // Overlays are projected in cell pixels and offset by the cell origin,
          // so one painter covers every cell of the sheet; the clip keeps a
          // marker out of the timestamp footer.
          ctx.save();
          ctx.beginPath();
          ctx.rect(x, y, width, viewport);
          ctx.clip();
          paintOverlay(
            ctx,
            { primitives: overlays.map((primitive) => offset(primitive, x, y)) },
            { ratio: 1 },
          );
          ctx.restore();
        }
        paintLabel(ctx, `${Number(pose.time_s.toFixed(3))}s`, x, y, width, height, footer);
        if (input.compare) paintChip(ctx, version.label, x, y, width);
      }
    }
    const png = sheet.toDataURL("image/png").split(",")[1];
    if (!png) throw Error("Could not encode preview PNG");
    return png;
  } finally {
    // The caller's ImageAssets keeps owning the texels the session uploaded.
    session.close();
    devices.closed += 1;
    sheet.width = 0;
    sheet.height = 0;
  }
}
