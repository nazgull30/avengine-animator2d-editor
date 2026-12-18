import { useLayoutEffect, useState } from "react";
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Plus, Trash2, X } from "lucide-react";
import { chainError } from "../ConstraintSetup";
import type { Clip, Constraint, Interpolation, Node, PathKeyChannel, ScalarKey } from "../session/types";
import { defaultModifier, modifierLabels } from "./defaults";
import { Parameters } from "./Parameters";
import { SecondaryMotion } from "./SecondaryMotion";
import type { ModifierKind, ModifierType } from "./types";
import "./stack.css";

export type StackEntry = Omit<Constraint, "kind"> & { kind: Constraint["kind"] | ModifierKind };
export type StackClip = Pick<Clip, "id" | "name" | "duration_s"> & {
  influence_tracks?: readonly { constraint: string; keys: readonly ScalarKey[] }[];
  path_tracks?: readonly { constraint: string; start: readonly ScalarKey[]; spacing: readonly ScalarKey[] }[];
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
          {clip && (k.kind === "bone_path" || k.kind === "weighted_path") &&
            <PathKeys {...{ entry, clip, playhead, onIntent }} />}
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
