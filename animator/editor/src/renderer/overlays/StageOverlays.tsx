// Canvas2D editing overlays over the shared stage.
//
// The Rust stage presents artwork only, so bones, joints, gizmo handles and
// motion guides need a separate surface that reads the same sample and camera.
// This component is that surface: it sizes one canvas to the pane at the capped
// device pixel ratio, projects through `stageView`/`overlayTransform` and paints
// the renderer-independent descriptions from `live.ts`.
//
// Handles are real DOM targets positioned by the same projection, so the drag
// the user sees and the command the editor applies share one world point. A
// drag keeps the grab offset, commits one revisioned command on release and
// leaves Escape or a lost pointer capture as a no-op. The canvas itself never
// takes pointer input; a click on artwork stays with the renderer's own pick.

import { useEffect, useMemo, useRef, useState } from "react";
import type { MotionPath } from "../../motionPath";
import type { StageSample } from "../../sampleStage";
import type { BonePath, Vec2 } from "../../session/types";
import type { BalanceOverlay } from "../../silhouetteBalance.ts";
import {
  overlayTransform,
  screenToWorld as stageScreenToWorld,
  stageView,
  type Camera,
} from "../../editorCamera";
import { worldToScreen as overlayWorldToScreen } from "./transform.ts";
import type { Handle, StagePosing } from "../../gizmo/pose";
import { handles as poseHandles, previewGesture } from "../../gizmo/pose";
import { pathOverlay as posePathOverlay, deformOverlay } from "../../gizmo/path";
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
  /** Rendered silhouette rings, support points and centre of mass. */
  balance?: BalanceOverlay;
  /** Region selection from the atlas viewer: its bone and attachment ids. */
  atlas?: { bone: string | null; attachments: readonly string[] } | null;
  /** Editing pose for gizmo handles; undefined disables dragging. */
  posing?: StagePosing;
  /** Direct motion-path points authored outside the playhead. */
  pathPoints?: Handle[];
  /**
   * Publish the live draft a drag is previewing, or `undefined` when no
   * drag is active. The Rust stage renders it before the release commits.
   */
  onDraft?(draft: DraftPose | undefined): void;
  select?(id: string): void;
};

type Draft = { id: string; time_s?: number; point: Vec2 };
/** One live pose and the draft document the Rust stage renders for it. */
export type DraftPose = { sample: StageSample; ron: string };
type Gesture = {
  pointer: number;
  target: HTMLElement;
  handle: Handle;
  startClient: Vec2;
  startScreen: Vec2;
  startWorld: Vec2;
  moved: boolean;
  /** Draft sampler; a path point only moves its key, not the pose. */
  scratch?: ReturnType<typeof previewGesture>;
};

function ratioNow() {
  const ratio = typeof devicePixelRatio === "number" ? devicePixelRatio : 1;
  return Math.min(Math.max(ratio, 1), MAX_RATIO);
}

export function StageOverlays(props: StageOverlaysProps) {
  const host = useRef<HTMLDivElement>(null),
    canvas = useRef<HTMLCanvasElement>(null),
    gesture = useRef<Gesture | null>(null),
    draftSink = useRef(props.onDraft);
  draftSink.current = props.onDraft;
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [ratio, setRatio] = useState(ratioNow);
  const [draft, setDraft] = useState<Draft>();
  /** Live pose from the draft document while a drag is in flight. */
  const [live, setLive] = useState<StageSample>();
  const [hint, setHint] = useState(""),
    [refusal, setRefusal] = useState("");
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
  // One pose for the overlay and the draft the Rust stage presents.
  const sample = live ?? props.sample;
  const grips = useMemo(() => {
    const posing = props.posing;
    if (!posing) return [] as Handle[];
    if ("pathId" in posing) {
      if (posing.deform) {
        const { clip, time_s, keys } = posing.deform;
        const key = keys.find((entry) => entry.time_s === time_s);
        const overlay = deformOverlay(
          clip,
          posing.pathId,
          posing.constraint,
          time_s,
          key,
        );
        return [...overlay.items, ...(props.pathPoints ?? [])];
      }
      const screen = (point: Vec2) => overlayWorldToScreen(view, point);
      const overlay = posePathOverlay(
        posing.pathId,
        posing.constraint as BonePath,
        screen,
        draft?.id,
        draft?.point,
      );
      return [...overlay.items, ...(props.pathPoints ?? [])];
    }
    const items = poseHandles(
      posing,
      sample,
      props.selected,
      Math.abs(view.scale),
    );
    return props.pathPoints?.length
      ? [...items, ...props.pathPoints]
      : items;
  }, [props.posing, sample, props.selected, props.pathPoints, view, draft]);
  const draws = useMemo(() => {
    if (!size.width || !size.height) return [];
    return liveOverlays({
      view,
      sample,
      skeleton: props.skeleton,
      selected: props.selected,
      bones: props.bones,
      extent: props.grid ? { width: size.width, height: size.height } : undefined,
      motion: props.motion,
      path: props.path,
      balance: props.balance,
      atlas: props.atlas?.attachments,
      handles: grips,
      moving: draft?.id,
      draft: draft?.point,
    });
  }, [
    view,
    sample,
    props.sample,
    props.skeleton,
    props.selected,
    props.bones,
    props.grid,
    props.motion,
    props.path,
    props.balance,
    props.atlas,
    grips,
    draft,
    size.width,
    size.height,
  ]);
  useEffect(() => {
    const element = canvas.current,
      target = host.current;
    if (!element || !target) return;
    const surface = fitOverlayCanvas(element, size.width, size.height, ratio);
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
    target.dataset.balance = String(props.balance?.silhouette.length ?? 0);
    target.dataset.atlas = String(props.atlas?.attachments.length ?? 0);
  }, [draws, size.width, size.height, ratio, view, props.balance]);
  useEffect(() => {
    if (!gesture.current) return;
    const cancel = (event: KeyboardEvent) => {
      if (event.key === "Escape") finish(undefined, false);
    };
    window.addEventListener("keydown", cancel);
    return () => window.removeEventListener("keydown", cancel);
  });
  // A stage that outlives this layer must not keep the last draft.
  useEffect(
    () => () => {
      gesture.current?.scratch?.dispose();
      gesture.current = null;
      draftSink.current?.(undefined);
    },
    [],
  );
  function finish(point: Vec2 | undefined, apply: boolean) {
    const drag = gesture.current;
    gesture.current = null;
    setDraft(undefined);
    setLive(undefined);
    setHint("");
    if (!drag) return;
    props.onDraft?.(undefined);
    drag.scratch?.dispose();
    if (drag.target.hasPointerCapture(drag.pointer))
      drag.target.releasePointerCapture(drag.pointer);
    if (!apply || !point) return;
    const posing = props.posing;
    if (!posing) return;
    try {
      const command = drag.handle.command(point);
      posing.mutate(() =>
        posing.session.apply(posing.snapshot.revision, command),
      );
    } catch (error) {
      setRefusal(String(error));
    }
  }
  function start(event: React.PointerEvent<HTMLElement>, handle: Handle) {
    if (event.altKey || event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    event.stopPropagation();
    setRefusal("");
    setHint(handle.label);
    if (handle.blocked) {
      if (handle.kind === "target") props.select?.(handle.id);
      setHint(handle.blocked);
      return;
    }
    // A detached path point writes its own key on release, so no live preview
    // can expose a refused lock: preflight the same command once on a scratch
    // session and report the refusal on the stage instead of releasing into
    // the status line.
    if (props.posing && handle.time_s !== undefined) {
      const check = previewGesture(props.posing);
      try {
        check.preview(handle.command(handle.point));
      } catch (error) {
        setRefusal(String(error));
        return;
      } finally {
        check.dispose();
      }
    }
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    const startScreen = overlayWorldToScreen(view, handle.point);
    // A detached path point writes its own key, so the playhead pose stays
    // committed; every other handle previews a draft document live.
    const scratch =
      props.posing && handle.time_s === undefined
        ? previewGesture(props.posing)
        : undefined;
    gesture.current = {
      pointer: event.pointerId,
      target,
      handle,
      startClient: { x: event.clientX, y: event.clientY },
      startScreen,
      startWorld: stageScreenToWorld(stage, startScreen),
      moved: false,
      scratch,
    };
  }
  function move(event: React.PointerEvent<HTMLElement>, finishDrag: boolean) {
    const drag = gesture.current;
    if (!drag || event.pointerId !== drag.pointer) return;
    const dx = event.clientX - drag.startClient.x,
      dy = event.clientY - drag.startClient.y;
    if (Math.hypot(dx, dy) < 2) {
      if (finishDrag) {
        finish(undefined, false);
        if (drag.handle.kind === "target" || drag.handle.kind === "point")
          props.select?.(drag.handle.id);
      }
      return;
    }
    drag.moved = true;
    const under = stageScreenToWorld(stage, {
      x: drag.startScreen.x + dx,
      y: drag.startScreen.y + dy,
    });
    const point = {
      x: drag.handle.point.x + (under.x - drag.startWorld.x),
      y: drag.handle.point.y + (under.y - drag.startWorld.y),
    };
    if (finishDrag) finish(point, true);
    else {
      if (drag.scratch) {
        // The same command the release would apply, sampled and serialized
        // without touching the committed revision.
        try {
          const next = drag.scratch.preview(drag.handle.command(point));
          setLive(next.sample);
          props.onDraft?.(next);
        } catch (error) {
          finish(undefined, false);
          setRefusal(String(error));
          return;
        }
      }
      setDraft({ id: drag.handle.id, time_s: drag.handle.time_s, point });
      setHint(
        `${drag.handle.label}   ·   ${point.x.toFixed(2)}, ${point.y.toFixed(2)}`
      );
    }
  }
  return (
    <div
      ref={host}
      className="stageOverlays"
      data-primitives="0"
      data-labels="0"
      data-hint={hint || refusal}
    >
      <canvas ref={canvas} aria-hidden="true" />
      {grips.map((handle) => {
        // A detached point shares its id with the joint handle, so the key
        // time keeps the drag on the one grip the user grabbed.
        const point =
          draft && draft.id === handle.id && draft.time_s === handle.time_s
            ? draft.point
            : handle.point;
        const screen = overlayWorldToScreen(view, point);
        return (
          <button
            key={`${handle.kind}:${handle.id}:${handle.time_s ?? ""}`}
            type="button"
            className={`overlayHandle ${handle.kind}`}
            style={{ left: `${screen.x}px`, top: `${screen.y}px` }}
            aria-label={handle.label}
            aria-disabled={!!handle.blocked}
            data-handle={handle.id}
            data-kind={handle.kind}
            onPointerDown={(event) => start(event, handle)}
            onPointerMove={(event) => move(event, false)}
            onPointerUp={(event) => move(event, true)}
            onPointerCancel={(event) => {
              if (gesture.current?.pointer === event.pointerId)
                finish(undefined, false);
            }}
            onLostPointerCapture={(event) => {
              if (gesture.current?.pointer === event.pointerId)
                finish(undefined, false);
            }}
            onPointerEnter={() => {
              if (!gesture.current) setHint(handle.blocked ?? "");
            }}
            onPointerLeave={() => {
              if (!gesture.current) setHint("");
            }}
          />
        );
      })}
      {(hint || refusal) && (
        <output className="overlayHint" role="status">
          {refusal || hint}
        </output>
      )}
    </div>
  );
}
