import { useLayoutEffect, useRef, useState } from "react";
import { Application, Bounds } from "pixi.js";
import { destroyApp } from "../pixiApp";
import { scene, type Camera } from "../Stage";
import type { ImageAssets } from "../imageAssets";
import { toStageSample } from "../session";
import type { Sample } from "../session/types";

// One offscreen renderer; both halves are copied before the browser paints.
// Keep a common, expanding envelope so motion cannot re-center either side.
function painter(app: Application, canvas: HTMLCanvasElement, images: ImageAssets) {
  const draw = scene(app);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw Error("Canvas unavailable");
  const props = {
    images, selected: "", select: () => {}, setCamera: () => {},
    grid: false, bones: false, preview: true, pan: false,
  };
  let bounds = new Bounds();
  let last = "";
  return (samples: Sample[], group: string, bones: boolean) => {
    const scale = Math.min(devicePixelRatio, 2);
    const width = Math.floor(canvas.clientWidth * scale / samples.length);
    const height = Math.floor(canvas.clientHeight * scale);
    if (!width || !height) return;
    if (canvas.width !== width * samples.length || canvas.height !== height) {
      canvas.width = width * samples.length;
      canvas.height = height;
    }
    if (app.screen.width !== width || app.screen.height !== height) app.renderer.resize(width, height);
    if (group !== last) {
      last = group;
      bounds = new Bounds();
    }
    const poses = samples.map(toStageSample);
    const camera: Camera = { x: 0, y: 0, zoom: 1 };
    for (const sample of poses) {
      draw({ ...props, camera, sample });
      const art = app.stage.getLocalBounds();
      if (art.isValid) bounds.addBounds(art);
      for (const { world } of sample.nodes) bounds.addFrame(world.tx, -world.ty, world.tx, -world.ty);
    }
    if (bounds.isValid) {
      camera.center = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
      camera.zoom = Math.min(width / Math.max(1, bounds.width), height / Math.max(1, bounds.height)) * .82;
    }
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    poses.forEach((sample, i) => {
      draw({ ...props, camera, sample, previewBones: bones || !sample.drawables.length });
      ctx.drawImage(app.canvas, i * width, 0);
    });
  };
}

export function Monitor({ images, samples, group, bones }: {
  images: ImageAssets; samples: Sample[]; group: string; bones: boolean;
}) {
  const surface = useRef<HTMLCanvasElement>(null);
  const redraw = useRef<() => void>(() => {});
  const [error, fail] = useState("");
  const frame = useRef({ samples, group, bones });
  useLayoutEffect(() => {
    frame.current = { samples, group, bones };
    redraw.current();
  }, [samples, group, bones]);
  useLayoutEffect(() => {
    const canvas = surface.current!;
    const app = new Application();
    let disposed = false, ready = false;
    const observer = new ResizeObserver(() => redraw.current());
    const unsubscribe = images.subscribe(() => redraw.current());
    const destroy = () => destroyApp(app);
    app.init({ preference: "webgl", autoStart: false, antialias: true, backgroundAlpha: 0, resolution: 1 })
      .then(() => {
        if (disposed) return destroy();
        ready = true;
        const paint = painter(app, canvas, images);
        redraw.current = () => {
          const { samples, group, bones } = frame.current;
          try {
            paint(samples, group, bones);
          } catch (e) {
            fail(String(e));
          }
        };
        observer.observe(canvas);
        redraw.current();
      }).catch(e => { if (!disposed) fail(String(e)); });
    return () => {
      disposed = true;
      observer.disconnect();
      unsubscribe();
      redraw.current = () => {};
      if (ready) destroy();
    };
  }, [images]);
  return <div className="rhMonitor">
    <canvas ref={surface} aria-label="Character preview" />
    {samples.length === 2 && <div className="rhDivider" />}
    {error && <span role="alert">{error}</span>}
  </div>;
}
