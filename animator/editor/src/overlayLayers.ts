import { Container, Graphics } from "pixi.js";
import type { ImageAssets } from "./imageAssets";
import type { Neighbor, Overlays } from "./overlays";
import { sampleLayers, type StageSample } from "./sampleStage";

export function overlayLayers(art: (index: number) => Graphics) {
  const ghosts = new Container(),
    trail = new Graphics();
  ghosts.eventMode = trail.eventMode = "none";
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
  }
  return { ghosts, trail, update };
}
