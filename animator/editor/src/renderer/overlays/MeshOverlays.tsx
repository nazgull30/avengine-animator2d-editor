// Canvas2D mesh and weight overlays over the shared Rust stage.
//
// The Rust stage presents artwork only. This layer draws the mesh wireframe
// accents, influence-coloured vertices, per-bone weight locks and the
// corrective and deform preview accents from `mesh.ts` on the same camera as
// the presented frame, including the device pixel ratio and the preview mirror.
//
// Mesh editing and weight painting stay in their existing components
// (`MeshSetup` and `WeightBrush`); `children` receives the centred camera those
// components already use, so the input and the drawing share one projection.

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Vec2 } from "../../session/types";
import { stageView, overlayTransform, type Camera } from "../../editorCamera";
import { meshOverlay, type MeshWeights } from "./mesh";
import { fitOverlayCanvas, paintOverlay } from "./canvas";

/** The stage caps the backing store at two device pixels per CSS pixel. */
const MAX_RATIO = 2;

/** One concrete mesh as the sampled frame and document describe it. */
export type MeshOverlayMesh = {
  positions: readonly Vec2[];
  triangles: readonly (readonly [number, number, number])[];
  weights?: MeshWeights;
  /** Vertices the sampled keyed deformation track moves. */
  deform?: readonly number[];
};

/** Centred camera the existing mesh input components already accept. */
export type MeshInputView = { x: number; y: number; scale: number };

export type MeshOverlaysProps = {
  camera: Camera;
  pixelsPerUnit?: number;
  /** Preview reflection, exactly as the renderer applies it. */
  mirrored?: boolean;
  preview?: boolean;
  mesh?: MeshOverlayMesh;
  /** Active influence bone; without it only the wireframe is drawn. */
  bone?: string;
  /** Show every vertex at weight zero even when the bone row is new. */
  painting?: boolean;
  selected?: number;
  /** Brush centre in world units, radius in screen pixels. */
  brush?: { center: Vec2; radius: number };
  /** Corrective offsets the current pose blends, in document space. */
  corrective?: readonly { vertex: number; offset: Vec2 }[];
  /** Existing input components mounted with the same centred camera. */
  children?: (view: MeshInputView) => ReactNode;
};

function ratioNow() {
  const ratio = typeof devicePixelRatio === "number" ? devicePixelRatio : 1;
  return Math.min(Math.max(ratio, 1), MAX_RATIO);
}

export function MeshOverlays(props: MeshOverlaysProps) {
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
  const drawn = useMemo(() => {
    const mesh = props.mesh;
    if (!mesh || !size.width || !size.height) return undefined;
    return meshOverlay({
      positions: mesh.positions,
      triangles: mesh.triangles,
      view,
      weights: mesh.weights,
      bone: props.bone,
      painting: props.painting,
      selected: props.selected,
      brush: props.brush,
      corrective: props.corrective,
      deform: mesh.deform,
    });
  }, [
    props.mesh,
    props.bone,
    props.painting,
    props.selected,
    props.brush,
    props.corrective,
    view,
    size.width,
    size.height,
  ]);
  useEffect(() => {
    const element = canvas.current,
      target = host.current;
    if (!element || !target) return;
    const surface = fitOverlayCanvas(element, size.width, size.height, ratio);
    const context = element.getContext("2d");
    let primitives = 0;
    if (context && drawn) {
      primitives = paintOverlay(context, drawn, {
        ratio: surface.ratio,
      }).primitives;
    }
    target.dataset.primitives = String(primitives);
    target.dataset.markers = String(drawn?.markers.length ?? 0);
    target.dataset.locks = String(drawn?.markers.filter((m) => m.locked).length ?? 0);
    target.dataset.corrective = String(drawn?.corrective.length ?? 0);
    target.dataset.deform = String(drawn?.deform.length ?? 0);
    target.dataset.ratio = String(surface.ratio);
    target.dataset.scale = String(view.scale);
    target.dataset.origin = `${view.x},${view.y}`;
    target.dataset.mirror = String(!!view.mirror);
  }, [drawn, size.width, size.height, ratio, view]);
  const input = useMemo<MeshInputView>(
    () => ({
      x: stage.originX - size.width / 2,
      y: stage.originY - size.height / 2,
      scale: stage.scale,
    }),
    [stage, size.width, size.height],
  );
  return (
    <>
      <div
        ref={host}
        className="meshOverlays"
        data-primitives="0"
        data-markers="0"
        data-ratio="1"
      >
        <canvas ref={canvas} aria-hidden="true" />
      </div>
      {props.children?.(input)}
    </>
  );
}
