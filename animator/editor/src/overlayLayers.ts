import { Container, Graphics } from "pixi.js";
import type { BalanceOverlay } from "./silhouetteBalance";
import type { ImageAssets } from "./imageAssets";
import type { MotionPath } from "./motionPath";
import type { Neighbor, Overlays } from "./overlays";
import { sampleLayers, type StageSample } from "./sampleStage";

export function overlayLayers(art: (index: number) => Graphics) {
  const ghosts = new Container(),
    trail = new Graphics(),
    path = new Graphics(),
    balance = new Graphics();
  ghosts.eventMode = trail.eventMode = path.eventMode = balance.eventMode = "none";
  function side(color: number, bodyAlpha: number) {
    const layer = sampleLayers(art);
    ghosts.addChild(layer.body, layer.overlay);
    layer.body.tint = color;
    layer.body.alpha = bodyAlpha;
    layer.overlay.alpha = Math.min(0.9, bodyAlpha * 2);
    return (
      neighbors: Neighbor[],
      options: Overlays | undefined,
      selected: string,
      current: StageSample | undefined,
      scale: number,
      images?: ImageAssets,
    ) => {
      const ghost =
        options?.onion && neighbors[Math.min(neighbors.length, 4) - 1];
      layer.body.visible = layer.overlay.visible = !!ghost;
      if (ghost) {
        layer.update(
          ghost.sample,
          () => {},
          (mark) => {
            mark.skew.set(0);
            mark.scale.set(1 / scale);
            mark.clear().circle(0, 0, 3).fill(color);
          },
          images,
        );
      }
      if (!options?.trail) return;
      const origin = current?.nodes.find((n) => n.id === selected)?.world;
      if (!origin) return;
      let previous = origin;
      for (const { sample, distance } of neighbors) {
        const point = sample.nodes.find((n) => n.id === selected)?.world;
        if (!point) break;
        const alpha = 1 - distance * 0.055;
        trail
          .moveTo(previous.tx, -previous.ty)
          .lineTo(point.tx, -point.ty)
          .stroke({ width: 2 / scale, color, alpha });
        trail
          .circle(point.tx, -point.ty, 2.7 / scale)
          .fill({ color, alpha })
          .stroke({ width: 1 / scale, color: 0x18202d, alpha });
        previous = point;
      }
    };
  }
  function drawPath(motionPath: MotionPath | undefined, scale: number) {
    path.clear();
    const points = motionPath?.points ?? [];
    for (let index = 1; index < points.length; index++) {
      const previous = points[index - 1],
        point = points[index];
      path
        .moveTo(previous.x, -previous.y)
        .lineTo(point.x, -point.y)
        .stroke({
          width: 3 / scale,
          color: point.color,
          alpha: 0.96,
          cap: "round",
          join: "round",
        });
    }
    points.forEach((point, index) => {
      const endpoint = index === 0 || index + 1 === points.length;
      path
        .circle(point.x, -point.y, (endpoint ? 4 : 2.3) / scale)
        .fill({ color: point.color, alpha: 0.98 })
        .stroke({ width: 1 / scale, color: 0x18202d, alpha: 0.85 });
    });
  }
  function contourArea(points: { x: number; y: number }[]) {
    let area = 0;
    for (let index = 0; index < points.length; index++) {
      const a = points[index];
      const b = points[(index + 1) % points.length];
      area += a.x * b.y - b.x * a.y;
    }
    return area / 2;
  }
  function drawBalance(overlay: BalanceOverlay | undefined, scale: number) {
    balance.clear();
    if (!overlay) return;
    for (const points of overlay.silhouette) {
      if (points.length === 1) {
        const point = points[0];
        balance
          .circle(point.x, -point.y, 3 / scale)
          .fill({ color: 0x74d8ff, alpha: 0.95 });
      } else if (points.length === 2) {
        balance
          .moveTo(points[0].x, -points[0].y)
          .lineTo(points[1].x, -points[1].y)
          .stroke({
            width: 2.5 / scale,
            color: 0x74d8ff,
            alpha: 0.95,
            cap: "round",
          });
      } else if (points.length > 2) {
        balance.moveTo(points[0].x, -points[0].y);
        for (const point of points.slice(1))
          balance.lineTo(point.x, -point.y);
        balance.closePath();
        // Outer rings are counter-clockwise; leave clockwise holes unfilled.
        if (contourArea(points) > 0)
          balance.fill({ color: 0x74d8ff, alpha: 0.05 });
        balance.stroke({
          width: 2.5 / scale,
          color: 0x74d8ff,
          alpha: 0.95,
          join: "round",
        });
      }
    }
    const report = overlay.report;
    if (!report) return;
    for (const point of report.support_points) {
      const { x, y } = point.world;
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      balance
        .circle(x, -y, 5 / scale)
        .fill({ color: 0x74f4d0, alpha: 0.98 })
        .stroke({ width: 1.5 / scale, color: 0x18202d, alpha: 0.9 });
      balance
        .moveTo(x - 7 / scale, -y)
        .lineTo(x + 7 / scale, -y)
        .moveTo(x, -y - 7 / scale)
        .lineTo(x, -y + 7 / scale)
        .stroke({ width: 1 / scale, color: 0x18202d, alpha: 0.8 });
    }
    const center = report.center_of_mass.center;
    if (Number.isFinite(center.x) && Number.isFinite(center.y)) {
      const cx = center.x;
      const cy = -center.y;
      balance
        .circle(cx, cy, 7 / scale)
        .stroke({ width: 2 / scale, color: 0xffbe61, alpha: 0.98 });
      balance
        .moveTo(cx - 11 / scale, cy)
        .lineTo(cx + 11 / scale, cy)
        .moveTo(cx, cy - 11 / scale)
        .lineTo(cx, cy + 11 / scale)
        .stroke({ width: 2 / scale, color: 0xffbe61, alpha: 0.98, cap: "round" });
      balance
        .circle(cx, cy, 2.4 / scale)
        .fill({ color: 0xff9842, alpha: 1 })
        .stroke({ width: 1 / scale, color: 0x18202d, alpha: 0.9 });
    }
  }
  const past = side(0x56caff, 0.4),
    future = side(0xff799e, 0.24);
  function update(
    options: Overlays | undefined,
    selected: string,
    current: StageSample | undefined,
    scale: number,
    images?: ImageAssets,
  ) {
    trail.clear();
    past(options?.past ?? [], options, selected, current, scale, images);
    future(options?.future ?? [], options, selected, current, scale, images);
    drawPath(options?.path, scale);
    drawBalance(options?.balance, scale);
  }
  return { ghosts, trail, path, balance, update };
}
