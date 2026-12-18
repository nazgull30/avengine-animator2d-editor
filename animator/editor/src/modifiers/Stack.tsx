import { useLayoutEffect, useState } from "react";
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Plus, Trash2, X } from "lucide-react";
import { chainError } from "../ConstraintSetup";
import type { Clip, Constraint, Interpolation, Node, PathDeform, PathDeformKey, PathKeyChannel, ScalarKey } from "../session/types";
import { offsetMap, sampleOffset, trackPoints } from "../pathDeform.ts";
import { defaultModifier, modifierLabels } from "./defaults";
import { Parameters } from "./Parameters";
import { SecondaryMotion } from "./SecondaryMotion";
import type { ModifierKind, ModifierType } from "./types";
import "./stack.css";

export type StackEntry = Omit<Constraint, "kind"> & { kind: Constraint["kind"] | ModifierKind };
export type StackClip = Pick<Clip, "id" | "name" | "duration_s"> & {
  influence_tracks?: readonly { constraint: string; keys: readonly ScalarKey[] }[];
  path_tracks?: readonly { constraint: string; start: readonly ScalarKey[]; spacing: readonly ScalarKey[]; deform?: PathDeform }[];
};
export type StackIntent =
  | { type: "matchPose"; to: "ik" | "fk"; id: string; clipId: string; time_s: number }
  | { type: "add"; kind: ModifierKind }
  | { type: "addChain"; links: Constraint[] }
  | { type: "move"; id: string; direction: -1 | 1 }
  | { type: "patch"; id: string; changes: Partial<Pick<StackEntry, "name" | "enabled" | "blend">> | { kind: ModifierKind } }
  | { type: "delete"; id: string }
  | { type: "setKey"; id: string; clipId: string; key: ScalarKey }
  | { type: "removeKey"; id: string; clipId: string; time_s: number }
  | { type: "setPathKey"; id: string; clipId: string; channel: PathKeyChannel; key: ScalarKey }
  | { type: "removePathKey"; id: string; clipId: string; channel: PathKeyChannel; time_s: number }
  | { type: "setPathDeformKey"; id: string; clipId: string; key: PathDeformKey }
  | { type: "removePathDeformKey"; id: string; clipId: string; time_s: number }
  | { type: "seek"; clipId: string; time_s: number }
  | { type: "bake"; clipId: string; fps: number }
  | { type: "addIK" }
  | { type: "editIK"; id: string };

export interface StackProps {
  constraints: readonly StackEntry[];
  nodes: Node[];
  clips: readonly StackClip[];
  activeClipId: string | null;
  playhead: number;
  selectedNodeId: string | null;
  onIntent: (intent: StackIntent) => void;
  selectPath?: (id: string | null) => void;
}

const types = Object.keys(modifierLabels) as ModifierType[];
const percent = (n: number) => Number((100 * n).toFixed(8));
const displayTime = (seconds: number) => Number(seconds.toFixed(5));
const displayNumber = (value: number) => Number(value.toFixed(5));
function curve(mode: string): Interpolation {
  if (mode === "cubic_bezier") return { mode, control1: { x: 0.42, y: 0 }, control2: { x: 0.58, y: 1 } };
  return { mode: mode === "stepped" ? "stepped" : "linear" };
}

function Field({ label, value, commit }: {
  label: string; value: string | number; commit: (text: string) => void;
}) {
  const numeric = typeof value === "number";
  return <label>{label}
    <input key={value} defaultValue={value} {...(numeric ? { type: "number", min: 0, max: 100, step: "any", required: true } : {})}
      onKeyDown={event => {
        if (event.key === "Escape" || event.key === "Enter") {
          event.preventDefault();
          event.stopPropagation();
          if (event.key === "Escape") event.currentTarget.value = String(value);
          event.currentTarget.blur();
        }
      }}
      onBlur={({ currentTarget: input }) => {
        const next = input.value;
        const changed = numeric ? input.valueAsNumber !== value : next !== value;
        const valid = input.validity.valid;
        input.value = String(value);
        if (changed && valid) commit(next);
      }} />
  </label>;
}

function Keys({ entry, clip, playhead, onIntent }: Pick<StackProps, "playhead" | "onIntent"> & {
  entry: StackEntry; clip: StackClip;
}) {
  const id = entry.id, clipId = clip.id;
  const keys = clip.influence_tracks?.find(t => t.constraint === id)?.keys ?? [];
  const current = keys.find(k => k.time_s === playhead);
  const valid = playhead >= 0 && playhead <= clip.duration_s;
  const initial = current?.value ?? entry.blend;
  return <div className="ms-keys">
    <strong>Influence · {clip.name || clipId}</strong>
    {entry.kind.kind === "two_bone_ik" && <>
      <strong>Match pose · {displayTime(playhead)} s</strong>
      <div className="ms-row">
        {(["fk", "ik"] as const).map(to => <button key={to} type="button" className="ms-grow"
          disabled={!valid || !entry.enabled}
          onClick={() => onIntent({ type: "matchPose", to, id, clipId, time_s: playhead })}>
          {to === "fk" ? "IK → FK" : "FK → IK"}
        </button>)}
      </div>
      <small>{entry.enabled ? "Use IK → FK at positive influence, FK → IK at zero." : "Enable this modifier to match poses."}</small>
    </>}
    {!keys.length && <small>No keys. Uses base influence.</small>}
    {keys.map(k => <div className="ms-row" key={k.time_s}>
      <button type="button" className="ms-grow" aria-current={current === k}
        title={`${k.time_s} s · ${percent(k.value)}%`} aria-label={`${k.time_s} s · ${percent(k.value)}%`}
        onClick={() => onIntent({ type: "seek", clipId, time_s: k.time_s })}>
        {displayTime(k.time_s)} s · {percent(k.value)}%
      </button>
      <button type="button" aria-label={`Remove key at ${k.time_s} s`}
        onClick={() => onIntent({ type: "removeKey", clipId, id, time_s: k.time_s })}><X size={14} /></button>
    </div>)}
    <form key={JSON.stringify([clipId, playhead, current, initial])} onSubmit={event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const mode = String(data.get("mode"));
      const interpolation = current?.interpolation.mode === mode ? current.interpolation : curve(mode);
      const value = Number(data.get("percent"));
      onIntent({ type: "setKey", id, clipId, key: { time_s: playhead, interpolation,
        value: value === percent(initial) ? initial : value / 100 } });
    }}>
      <div className="ms-pair">
        <label>Key %<input type="number" name="percent" required min={0} max={100} step="any" defaultValue={percent(initial)} /></label>
        <label>Interpolation<select aria-label="Interpolation" name="mode" defaultValue={current?.interpolation.mode ?? "linear"}>
          <option value="stepped">Stepped</option><option value="linear">Linear</option><option value="cubic_bezier">Cubic</option>
        </select></label>
      </div>
      <button disabled={!valid}>{current ? "Update" : "Add"} key · {displayTime(playhead)} s</button>
    </form>
  </div>;
}

/// The two scalar channels a path constraint keys: the arc length of the first
/// joint and the distance between consecutive joints.
const pathChannels = [
  { channel: "start" as const, label: "Path position", unit: "u" },
  { channel: "spacing" as const, label: "Spacing", unit: "u" },
];

function PathKeys({ entry, clip, playhead, onIntent }: Pick<StackProps, "playhead" | "onIntent"> & {
  entry: StackEntry; clip: StackClip;
}) {
  const id = entry.id, clipId = clip.id;
  const track = clip.path_tracks?.find(t => t.constraint === id);
  const valid = playhead >= 0 && playhead <= clip.duration_s;
  const authored = entry.kind.kind === "bone_path" || entry.kind.kind === "weighted_path"
    ? { start: entry.kind.start, spacing: entry.kind.spacing }
    : { start: 0, spacing: 1 };
  return <div className="ms-keys">
    <strong>Path keys · {clip.name || clipId}</strong>
    <small>Position moves the chain along the path; spacing sets the distance between joints.</small>
    {pathChannels.map(({ channel, label, unit }) => {
      const keys = track?.[channel] ?? [];
      const current = keys.find(k => k.time_s === playhead);
      const initial = current?.value ?? authored[channel];
      return <div key={channel} className="ms-path-channel">
        <strong>{label} · {displayTime(playhead)} s</strong>
        {!keys.length && <small>No keys. Uses {displayNumber(authored[channel])} {unit}.</small>}
        {keys.map(k => <div className="ms-row" key={k.time_s}>
          <button type="button" className="ms-grow" aria-current={current === k}
            title={`${k.time_s} s · ${displayNumber(k.value)} ${unit}`}
            aria-label={`${label} key at ${k.time_s} s · ${displayNumber(k.value)} ${unit}`}
            onClick={() => onIntent({ type: "seek", clipId, time_s: k.time_s })}>
            {displayTime(k.time_s)} s · {displayNumber(k.value)} {unit}
          </button>
          <button type="button" aria-label={`Remove ${label} key at ${k.time_s} s`}
            onClick={() => onIntent({ type: "removePathKey", id, clipId, channel, time_s: k.time_s })}><X size={14} /></button>
        </div>)}
        <form key={JSON.stringify([clipId, channel, playhead, current, initial])} onSubmit={event => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const mode = String(data.get("mode"));
          const interpolation = current?.interpolation.mode === mode ? current.interpolation : curve(mode);
          const value = Number(data.get("value"));
          onIntent({ type: "setPathKey", id, clipId, channel, key: { time_s: playhead, interpolation,
            value: value === initial ? initial : value } });
        }}>
          <div className="ms-pair">
            <label>{label} ({unit})<input type="number" name="value" required step="any"
              min={channel === "spacing" ? "0.000001" : undefined} defaultValue={displayNumber(initial)} /></label>
            <label>Interpolation<select aria-label="Interpolation" name="mode" defaultValue={current?.interpolation.mode ?? "linear"}>
              <option value="stepped">Stepped</option><option value="linear">Linear</option><option value="cubic_bezier">Cubic</option>
            </select></label>
          </div>
          <button disabled={!valid}>{current ? "Update" : "Add"} {label.toLowerCase()} key · {displayTime(playhead)} s</button>
        </form>
      </div>;
    })}
  </div>;
}

/// Sparse knots and handles keyed on the path itself.
///
/// The key list is this constraint's timeline inside the clip, the readout is
/// the value the runtime samples at the playhead, and the curve preview spans
/// the clip's whole time range. Adding a key at the playhead replaces that
/// time's offsets instead of touching any other key, so re-keying never
/// reorders or drops existing deformation, position or spacing keys.
function PathDeformKeys({ entry, clip, playhead, onIntent }: Pick<StackProps, "playhead" | "onIntent"> & {
  entry: StackEntry; clip: StackClip;
}) {
  const id = entry.id, clipId = clip.id;
  const kind = entry.kind;
  const path = kind.kind === "bone_path" || kind.kind === "weighted_path" ? kind : undefined;
  const track = clip.path_tracks?.find(t => t.constraint === id);
  const deform = track?.deform;
  const keys = deform?.keys ?? [];
  const points = path ? trackPoints(deform, path) : [];
  const [point, choosePoint] = useState(0);
  const current = keys.find(k => k.time_s === playhead);
  const valid = playhead >= 0 && playhead <= clip.duration_s && !!path;
  const authored = offsetMap(current).get(point) ?? { x: 0, y: 0 };
  const sampled = sampleOffset(keys, playhead, point);
  // Both offset channels over the clip, sampled with each key's interpolation.
  const polyline = (index: number, axis: "x" | "y") => {
    const steps = 32;
    return Array.from({ length: steps + 1 }, (_, step) => {
      const time = clip.duration_s * (step / steps);
      const value = sampleOffset(keys, time, index)[axis];
      const scale = Math.max(1, ...keys.map(k => Math.abs(offsetMap(k).get(index)?.[axis] ?? 0)));
      return `${(100 * step) / steps},${40 - ((value / scale) * 18 + 20)}`;
    }).join(" ");
  };
  return <div className="ms-keys">
    <strong>Deform keys · {clip.name || clipId}</strong>
    <small>Sparse knots and handles of the curve itself, over {displayNumber(clip.duration_s)} s. Position and spacing keys stay untouched.</small>
    {!keys.length && <small>No deform keys. Every clip uses the authored curve.</small>}
    {keys.map(k => {
      const count = k.offsets.length;
      return <div className="ms-row" key={k.time_s}>
        <button type="button" className="ms-grow" aria-current={current === k}
          title={`${k.time_s} s · ${count} points · ${k.interpolation.mode}`}
          aria-label={`Deform key at ${k.time_s} s · ${count} points · ${k.interpolation.mode}`}
          onClick={() => onIntent({ type: "seek", clipId, time_s: k.time_s })}>
          {displayTime(k.time_s)} s · {count} {count === 1 ? "point" : "points"} · {k.interpolation.mode}
        </button>
        <button type="button" aria-label={`Remove deform key at ${k.time_s} s`}
          onClick={() => onIntent({ type: "removePathDeformKey", clipId, id, time_s: k.time_s })}><X size={14} /></button>
      </div>;
    })}
    {keys.length > 0 && <svg className="ms-curve" viewBox="0 0 100 40" role="img" aria-label="Deform curve"
      data-point={point} data-keys={keys.length} data-duration-s={clip.duration_s}>
      <line x1="0" y1="20" x2="100" y2="20" className="ms-curve-axis" />
      {(["x", "y"] as const).map(axis => <polyline key={axis} points={polyline(point, axis)}
        className="ms-curve-line" data-axis={axis} fill="none" />)}
      <line x1={(100 * playhead) / (clip.duration_s || 1)} y1="0" x2={(100 * playhead) / (clip.duration_s || 1)}
        y2="40" className="ms-curve-playhead" />
    </svg>}
    {path && <form key={JSON.stringify([clipId, point, playhead, current, authored])} onSubmit={event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const mode = String(data.get("mode"));
      const interpolation = current?.interpolation.mode === mode ? current.interpolation : curve(mode);
      const offset = { x: Number(data.get("x")), y: Number(data.get("y")) };
      const offsets = keys.length && current
        ? [...offsetMap(current)].map(([index, value]) => index === point ? [index, offset] as [number, { x: number; y: number }] : [index, value] as [number, { x: number; y: number }])
        : (offset.x || offset.y ? [[point, offset] as [number, { x: number; y: number }]] : []);
      const sparse = offsets.filter(([, value]) => value.x !== 0 || value.y !== 0)
        .sort(([a], [b]) => a - b).map(([index, value]) => ({ point: index, offset: value }));
      onIntent({ type: "setPathDeformKey", clipId, id,
        key: { time_s: playhead, offsets: sparse, interpolation } });
    }}>
      <div className="ms-pair">
        <label>Point<select aria-label="Deform point" name="point" value={point}
          onChange={event => choosePoint(Number(event.currentTarget.value))}>
          {points.map((_, index) => <option key={index} value={index}>{index}</option>)}
        </select></label>
        <label>Offset X (u)<input type="number" name="x" required step="any" defaultValue={displayNumber(authored.x)} /></label>
      </div>
      <div className="ms-pair">
        <label>Offset Y (u)<input type="number" name="y" required step="any" defaultValue={displayNumber(authored.y)} /></label>
        <label>Interpolation<select aria-label="Deform interpolation" name="mode" defaultValue={current?.interpolation.mode ?? "linear"}>
          <option value="stepped">Stepped</option><option value="linear">Linear</option><option value="cubic_bezier">Cubic</option>
        </select></label>
      </div>
      <small>Point {point} at {displayTime(playhead)} s samples {displayNumber(sampled.x)}, {displayNumber(sampled.y)} u.</small>
      <button disabled={!valid}>{current ? "Update" : "Add"} deform key · {displayTime(playhead)} s</button>
      <button type="button" disabled={!valid || !current}
        onClick={() => onIntent({ type: "setPathDeformKey", clipId, id,
          key: { time_s: playhead, offsets: [], interpolation: current?.interpolation ?? { mode: "linear" } } })}>
        Key rest state · {displayTime(playhead)} s
      </button>
    </form>}
  </div>;
}

export function Stack({ constraints, nodes, clips, activeClipId, playhead, selectedNodeId, onIntent, selectPath }: StackProps) {
  const [expanded, expand] = useState<string | null>(null);
  const pathId = constraints.find(c => c.id === expanded && c.kind.kind === "bone_path")?.id;
  useLayoutEffect(() => {
    selectPath?.(pathId ?? null);
    return () => selectPath?.(null);
  }, [pathId, selectPath]);
  const [type, choose] = useState<ModifierType>("look_at");
  const duration = Math.max(0, ...clips.map(c => c.duration_s));
  const clip = clips.find(c => c.id === activeClipId);
  const kind = defaultModifier(type, nodes, duration, selectedNodeId, constraints);
  return <section className="modifier-stack" aria-label="Modifier stack">
    <div className="ms-row"><strong className="ms-grow">Modifiers · {constraints.length}</strong>
      <button type="button" disabled={!nodes.length} onClick={() => onIntent({ type: "addIK" })}>Add IK</button>
    </div>
    <div className="ms-row">
      <select className="ms-grow" aria-label="Modifier type" value={type} onChange={e => choose(e.target.value as ModifierType)}>
        {types.map(t => <option key={t} value={t}>{modifierLabels[t]}</option>)}
      </select>
      <button type="button" aria-label="Add modifier" disabled={!kind} onClick={() => kind && onIntent({ type: "add", kind })}><Plus size={16} /></button>
    </div>
    {!kind && <small>{!nodes.length ? "Add a joint first." : type === "foot_lock" ? "Add a clip with duration first." :
      type === "parameter_driver" ? "No unused translation or scale channel for a new driver." :
      type === "copy_transform" ? "Requires two joints." : "Requires a three-joint chain and separate target."}</small>}
    <SecondaryMotion nodes={nodes} constraints={constraints} selected={selectedNodeId}
      add={links => onIntent({ type: "addChain", links })} />
    {!constraints.length && <small>No modifiers. Add one above to start the stack.</small>}
    {constraints.map((entry, index) => {
      const { id, enabled, name, blend, kind: k } = entry;
      const title = name || id;
      const open = expanded === id;
      const error = k.kind === "ik" && chainError(nodes, k);
      return <article key={id}>
        <div className="ms-row">
          <input type="checkbox" aria-label={`Enable ${title}`} checked={enabled} disabled={!enabled && !!error}
            onChange={() => onIntent({ type: "patch", id, changes: { enabled: !enabled } })} />
          <button type="button" className="ms-grow ms-title" title={title} aria-expanded={open} onClick={() => expand(open ? null : id)}>
            {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}<span>{title}</span>
          </button>
          {([-1, 1] as const).map(direction => <button key={direction} type="button"
            aria-label={`Move ${title} ${direction < 0 ? "up" : "down"}`} disabled={!constraints[index + direction]}
            onClick={() => onIntent({ type: "move", id, direction })}>
            {direction < 0 ? <ArrowUp size={14} /> : <ArrowDown size={14} />}
          </button>)}
        </div>
        {open && <div className="ms-detail">
          <div className="ms-row"><strong className="ms-grow">{k.kind === "ik" ? "IK" : k.kind === "transform" ? "Transform" : k.kind === "bone_path" ? "Bone path" : modifierLabels[k.kind]}</strong>
            <button type="button" aria-label={`Delete ${title}`} onClick={() => onIntent({ type: "delete", id })}><Trash2 size={14} /></button>
          </div>
          <Field label="Name" value={name} commit={name => onIntent({ type: "patch", id, changes: { name } })} />
          <Field label="Base influence %" value={percent(blend)} commit={v => onIntent({ type: "patch", id, changes: { blend: Number(v) / 100 } })} />
          {k.kind === "bone_path" ? <small>{k.path.closed ? "Closed" : "Open"} · {k.chain.join(" → ")}<br />Drag points on stage with Select joint and Show skeleton. Esc cancels. Applies to all clips.</small> : k.kind === "ik" ? <>
            <small>{k.chain.join(" → ")} → {k.target}</small>
            {error && <small role="alert">{error}</small>}
            <button type="button" onClick={() => onIntent({ type: "editIK", id })}>Edit IK</button>
          </> : k.kind === "transform" ? <small>{k.node} → {k.target}</small> :
            <Parameters key={id} nodes={nodes} duration={duration} value={k} onChange={kind => onIntent({ type: "patch", id, changes: { kind } })} />}
          {clip && <Keys {...{ entry, clip, playhead, onIntent }} />}
          {clip && (k.kind === "bone_path" || k.kind === "weighted_path") && <>
            <PathKeys {...{ entry, clip, playhead, onIntent }} />
            <PathDeformKeys {...{ entry, clip, playhead, onIntent }} />
          </>}
        </div>}
      </article>;
    })}
    {clip ? <><small>Bake replaces the active clip in place. Use Undo to restore it.</small>
    <form className="ms-row ms-bake" onSubmit={event => {
      event.preventDefault();
      onIntent({ type: "bake", clipId: clip.id, fps: Number(new FormData(event.currentTarget).get("fps")) });
    }}>
      <label className="ms-grow">FPS<input name="fps" type="number" required min={1} max={120} step={1} defaultValue={30} /></label>
      <button disabled={!constraints.length || !clip.duration_s}>Bake clip</button>
    </form></> : <small>Select a clip to key influence or bake.</small>}
  </section>;
}
