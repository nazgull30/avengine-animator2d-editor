import { useLayoutEffect, useRef, useState } from "react";
import type { StageSample } from "../sampleStage";
import type { Vec2 } from "../session/types";
import { handles, previewGesture, type Handle, type StagePosing } from "./pose";
import { pathOverlay } from "./path";
import "./gizmo.css";

type Props = {
  posing: StagePosing;
  base: StageSample;
  selected: string;
  select: (id: string) => void;
  view: { x: number; y: number; scale: number };
  preview: (sample?: StageSample) => void;
  pathPoints?: Handle[];
};
type Gesture = {
  pointer: number;
  element: SVGGElement;
  handle: Handle;
  start: Vec2;
  scratch: ReturnType<typeof previewGesture>;
};

export function Gizmos({ posing, selected, select, base, view, preview, pathPoints }: Props) {
  const active = useRef<Gesture | null>(null);
  const [hint, setHint] = useState("");
  const [refusal, setRefusal] = useState("");
  const [draft, setDraft] = useState<{ sample?: StageSample; point: Vec2 }>();
  const { x, y, scale } = view;
  function cancel() {
    const drag = active.current;
    setHint("");
    setRefusal("");
    if (!drag) return;
    active.current = null;
    drag.scratch.dispose();
    if (drag.element.hasPointerCapture(drag.pointer)) drag.element.releasePointerCapture(drag.pointer);
    preview();
    setDraft(undefined);
  }
  useLayoutEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") cancel();
    };
    window.addEventListener("keydown", key);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("blur", cancel);
      cancel();
    };
  }, [base, selected, posing.snapshot, posing.autoKey, posing.time_s, x, y, scale]);

  function interrupt(e: React.PointerEvent) {
    if (active.current?.pointer === e.pointerId) cancel();
  }
  function start(e: React.PointerEvent<SVGGElement>, handle: Handle) {
    if (e.altKey || e.button !== 0 || !e.isPrimary || active.current) return;
    e.preventDefault();
    e.stopPropagation();
    setRefusal("");
    if (handle.blocked) {
      if (handle.kind === "target") select(handle.id);
      setHint(handle.blocked);
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    active.current = {
      pointer: e.pointerId, element: e.currentTarget, handle,
      start: { x: e.clientX, y: e.clientY }, scratch: previewGesture(posing),
    };
    setHint(handle.label);
  }
  function move(e: React.PointerEvent, finish: boolean) {
    const drag = active.current;
    if (!drag || e.pointerId !== drag.pointer) return;
    const { handle, start } = drag;
    const dx = e.clientX - start.x, dy = e.clientY - start.y;
    if (Math.hypot(dx, dy) < 2) {
      if (finish) {
        cancel();
        if (handle.kind === "target") select(handle.id);
      } else {
        preview();
        setDraft(undefined);
        setHint(handle.label);
      }
      return;
    }
    // Screen delta retains the original grab offset even on the label. The
    // renderer flips Y; Preview's camera reflection has no editing surface.
    const point = { x: handle.point.x + dx / scale, y: handle.point.y - dy / scale };
    try {
      const command = handle.command(point);
      // A direct path point keeps the playhead pose; only the point moves.
      if (handle.detached) {
        if (finish) {
          // Preflight on the scratch session so a refused lock reaches this
          // gesture's output instead of only the document-level message.
          drag.scratch.sample(command);
          cancel();
          posing.mutate(() => posing.session.apply(posing.snapshot.revision, command));
        } else {
          setDraft({ point });
          setHint(`${handle.label}   ·   ${point.x.toFixed(2)}, ${point.y.toFixed(2)}`);
        }
        return;
      }
      const sample = drag.scratch.sample(command);
      if (finish) {
        cancel();
        posing.mutate(() => posing.session.apply(posing.snapshot.revision, command));
      } else {
        preview(sample);
        setDraft({ sample, point });
        setHint(`${handle.label}   ·   ${point.x.toFixed(2)}, ${point.y.toFixed(2)}`);
      }
    } catch (error) {
      cancel();
      setRefusal(String(error));
    }
  }
  const screen = (p: Vec2) => ({ x: x + p.x * scale, y: y - p.y * scale });
  const overlay = "pathId" in posing
    ? posing.constraint.kind === "bone_path"
      ? pathOverlay(posing.pathId, posing.constraint, screen, active.current?.handle.id, draft?.point)
      : { items: [], curve: undefined }
    : { items: handles(posing, draft?.sample ?? base, selected, scale), curve: undefined };
  const { curve } = overlay;
  const items = pathPoints?.length ? [...overlay.items, ...pathPoints] : overlay.items;
  return <div className="poseGizmos">
    <svg width="1" height="1">
      {curve && <path className="bonePath" d={curve} fill="none" stroke="#ffbc68" strokeWidth="2" />}
      {items.map(h => {
        const held = active.current?.handle;
        const dragging = held?.kind === h.kind && held.id === h.id && held.time_s === h.time_s;
        const center = screen(dragging && draft ? draft.point : h.point);
        const link = h.link && screen(h.link);
        const pole = h.kind === "pole";
        const caption = h.kind === "aim" ? "Look at" : h.kind === "lock" ? "Lock" : "Target";
        return <g key={`${h.kind}:${h.id}`} transform={`translate(${center.x} ${center.y})`}
          className={`poseHandle ${h.kind}${dragging ? " dragging" : ""}`}
          aria-label={h.label} aria-disabled={!!h.blocked} data-node={h.id} data-time={h.time_s}
          onPointerDown={e => start(e, h)} onPointerMove={e => move(e, false)}
          onPointerUp={e => move(e, true)} onPointerCancel={interrupt} onLostPointerCapture={interrupt}
          onPointerEnter={() => { if (!active.current) setHint(h.blocked ?? (pole || h.kind === "aim" || h.kind === "lock" ? h.label : "")); }}
          onPointerLeave={() => { if (!active.current) setHint(""); }}>
          <title>{h.blocked || h.label}</title>
          {link && <line x2={link.x - center.x} y2={link.y - center.y} />}
          <circle r={curve ? 9 : 13} fill="transparent" stroke="none" />
          {h.kind === "anchor" ? <rect x="-5" y="-5" width="10" height="10" /> :
            h.kind === "point" ? <path d="M0 -7 L7 0 0 7 -7 0Z" /> :
            h.kind === "control" ? <circle r="5" /> : h.kind === "joint" ? <path fill="none" d="M-16 0h5 M11 0h5 M0 -16v5 M0 11v5" /> : <>
            {pole ? <path strokeDasharray={h.proposed && !dragging ? "4 2" : undefined}
              d="M0 -10 L10 0 0 10 -10 0Z M-4 0H4 M0 -4V4" /> : <>
              <circle r="9" />
              <path d="M-13 0h8 M5 0h8 M0 -13v8 M0 5v8" />
              <circle r="2" fill="currentColor" />
            </>}
            <rect x={pole ? -52 : 14} y="-9" width={pole ? 38 : 48} height="18" rx="5" strokeWidth="1" />
            <text x={pole ? -33 : 38} y="3.5" textAnchor="middle">{pole ? (h.proposed && !dragging ? "+ Pole" : "Pole") : caption}</text>
          </>}
        </g>;
      })}
    </svg>
    {(refusal || hint) && <output>{refusal || hint}</output>}
  </div>;
}
