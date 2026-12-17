import { Container, Graphics } from "pixi.js";
import type { ImageAssets } from "./imageAssets";
import type { MotionPath } from "./motionPath";
import type { Neighbor, Overlays } from "./overlays";
import { sampleLayers, type StageSample } from "./sampleStage";

export function overlayLayers(art: (index: number) => Graphics) {
  const ghosts = new Container(),
    trail = new Graphics(),
    path = new Graphics();
  ghosts.eventMode = trail.eventMode = path.eventMode = "none";
  function side(color: number) {
    const layer = sampleLayers(art);
    ghosts.addChild(layer.body, layer.overlay);
    layer.body.tint = color;
    layer.body.alpha = 0.32;
    layer.overlay.alpha = 0.65;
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
  const past = side(0x56caff),
    future = side(0xff799e);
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
  }
  return { ghosts, trail, path, update };
}
