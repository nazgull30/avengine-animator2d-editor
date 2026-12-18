// Canvas2D editing overlays over the shared stage.
//
// The Rust stage presents artwork only, so bones, joints and motion guides need
// a separate surface that reads the same sample and camera. This component is
// that surface: it sizes one canvas to the pane at the capped device pixel
// ratio, projects through `stageView`/`overlayTransform` and paints the
// renderer-independent descriptions from `live.ts`.
//
// The layer never takes pointer input. Selection stays with the renderer's own
// hit test, which inverts the same camera, so a click and a drawn handle cannot
// disagree. Painting is synchronous after a resize or a prop change; no frame
// loop is started here.

import { useEffect, useMemo, useRef, useState } from "react";
import type { MotionPath } from "../../motionPath";
import type { StageSample } from "../../sampleStage";
import type { BonePath } from "../../session/types";
import {
  overlayTransform,
  stageView,
  type Camera,
} from "../../editorCamera";
import { fitOverlayCanvas, paintOverlay } from "./canvas";
import { liveOverlays, type SkeletonBoneLength } from "./live";

/** The stage caps the backing store at two device pixels per CSS pixel. */
const MAX_RATIO = 2;

export type StageOverlaysProps = {
  sample: StageSample;
  skeleton?: readonly SkeletonBoneLength[];
  selected: string;
  /** Draw the skeletal layer; the panel's skeleton toggle owns this value. */
  bones: boolean;
  /** Draw world axes across the pane. */
  grid?: boolean;
  camera: Camera;
  pixelsPerUnit?: number;
  /** Preview reflection, exactly as the renderer applies it. */
  mirrored?: boolean;
  preview?: boolean;
  /** Sampled speed path of the selected joint. */
  motion?: MotionPath;
  /** Authored bone path currently edited by a path constraint. */
  path?: BonePath["path"];
};

function ratioNow() {
  const ratio =
    typeof devicePixelRatio === "number" ? devicePixelRatio : 1;
  return Math.min(Math.max(ratio, 1), MAX_RATIO);
}

export function StageOverlays(props: StageOverlaysProps) {
  const host = useRef<HTMLDivElement>(null),
    canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [ratio, setRatio] = useState(ratioNow);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const measure = () =>
      setSize({ width: el.clientWidth, height: el.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    const device = () => setRatio(ratioNow());
    window.addEventListener("resize", device);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", device);
    };
  }, []);
  const mirror = !!props.preview && !!props.mirrored;
  const stage = useMemo(
    () =>
      stageView(
        props.camera,
        props.pixelsPerUnit ?? 1,
        size.width,
        size.height,
        ratio,
        mirror,
      ),
    [props.camera, props.pixelsPerUnit, size.width, size.height, ratio, mirror],
  );
  const view = useMemo(() => overlayTransform(stage), [stage]);
  const draws = useMemo(() => {
    if (!size.width || !size.height) return [];
    return liveOverlays({
      view,
      sample: props.sample,
      skeleton: props.skeleton,
      selected: props.selected,
      bones: props.bones,
      extent: props.grid ? { width: size.width, height: size.height } : undefined,
      motion: props.motion,
      path: props.path,
    });
  }, [
    view,
    props.sample,
    props.skeleton,
    props.selected,
    props.bones,
    props.grid,
    props.motion,
    props.path,
    size.width,
    size.height,
  ]);
  useEffect(() => {
    const element = canvas.current,
      target = host.current;
    if (!element || !target) return;
    const surface = fitOverlayCanvas(
      element,
      size.width,
      size.height,
      ratio,
    );
    const context = element.getContext("2d");
    let primitives = 0,
      labels = 0;
    if (context) {
      for (const draw of draws) {
        const painted = paintOverlay(context, draw, { ratio: surface.ratio });
        primitives += painted.primitives;
        labels += painted.labels.length;
      }
    }
    target.dataset.primitives = String(primitives);
    target.dataset.labels = String(labels);
    target.dataset.ratio = String(surface.ratio);
    target.dataset.scale = String(view.scale);
    target.dataset.origin = `${view.x},${view.y}`;
    target.dataset.mirror = String(!!view.mirror);
  }, [draws, size.width, size.height, ratio, view]);
  return (
    <div
      ref={host}
      className="stageOverlays"
      aria-hidden="true"
      data-primitives="0"
      data-labels="0"
    >
      <canvas ref={canvas} />
    </div>
  );
}
