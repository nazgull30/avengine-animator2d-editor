import { useState } from "react";
import { chains, modifierLabels, outside } from "./defaults";
import type {
  Chain, Coefficients, LockWindow, ParametersProps, PathInfluence, Point, RigNode, WeightedPath,
  WeightedPoint, WeightedSegment,
} from "./types";
import "./parameters.css";

type Field<T> = { label: string; value: T; change: (next: T) => void; hint?: string };
const unit = (v: number) => v >= 0 && v <= 1;
const positive = (v: number) => v > 0;
const turn = (min: number, max: number) => min <= max && max - min <= 2 * Math.PI;

function Numeric({ label, value, change, hint, degrees, valid }: Field<number> & {
  degrees?: boolean; valid?: (value: number) => boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const display = degrees ? Number((value * 180 / Math.PI).toPrecision(5)) : value;
  const raw = draft ?? String(display);
  const next = degrees ? Number(raw) * Math.PI / 180 : Number(raw);
  const invalid = draft !== null && (!raw || !Number.isFinite(next) || (valid && !valid(next)));
  return <label title={hint ?? label}>
    <span>{label}</span>
    <input type="number" step="any" aria-invalid={!!invalid} value={raw}
      onChange={event => setDraft(event.currentTarget.value)}
      onKeyDown={event => {
        if (event.key === "Enter" || event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          if (event.key === "Escape") setDraft(null);
          else if (!invalid) event.currentTarget.blur();
        }
      }}
      onBlur={() => {
        setDraft(null);
        if (draft !== null && !invalid && Number(raw) !== display) change(next);
      }} />
  </label>;
}

function Choice({ label, value, change, nodes, hint }: Field<string> & { nodes: readonly RigNode[] }) {
  return <label title={hint ?? `Choose ${label.toLowerCase()} from the rig`}>
    <span>{label}</span>
    <select aria-label={label} value={value} onChange={event => change(event.currentTarget.value)}>
      {nodes.map(n => <option key={n.id} value={n.id}>{n.name || n.id}{n.name && n.name !== n.id ? ` · ${n.id}` : ""}</option>)}
    </select>
  </label>;
}

function Vector({ label, value, change }: Field<Point>) {
  return <div className="mp-pair">{(["x", "y"] as const).map(axis =>
    <Numeric key={axis} label={`${label} ${axis.toUpperCase()}`} value={value[axis]}
      change={v => change({ ...value, [axis]: v })} />)}</div>;
}

function Toggle({ label, hint, value, change }: Field<boolean>) {
  return <label className="mp-toggle" title={hint}>
    <input type="checkbox" checked={value} onChange={e => change(e.currentTarget.checked)} />{label}
  </label>;
}

function Windows({ value, change, duration }: Omit<Field<LockWindow[]>, "label"> & { duration: number }) {
  const last = value[value.length - 1].end_s;
  const gap = [...value, { start_s: duration }].findIndex((w, i) =>
    w.start_s > (value[i - 1]?.end_s ?? 0));
  function insert() {
    const index = last < duration ? value.length : gap;
    if (index < 0) return;
    const start_s = value[index - 1]?.end_s ?? 0;
    const end_s = Math.min(value[index]?.start_s ?? duration, start_s + 0.3);
    change([...value.slice(0, index), { start_s, end_s }, ...value.slice(index)]);
  }
  return <div className="mp-windows">
    {value.map((w, i) => {
      const lower = value[i - 1]?.end_s ?? 0;
      const upper = value[i + 1]?.start_s ?? duration;
      const update = (patch: Partial<LockWindow>) => change(value.map((item, j) => i === j ? { ...w, ...patch } : item));
      return <div key={i} className="mp-window" role="group" aria-label={`Window ${i + 1}`}>
        <Numeric label="Start (s)" value={w.start_s} hint={`From ${lower} s to before ${w.end_s} s`}
          valid={v => lower <= v && v < w.end_s} change={start_s => update({ start_s })} />
        <Numeric label="End (s)" value={w.end_s} hint={`After ${w.start_s} s, up to ${upper} s`}
          valid={v => w.start_s < v && v <= upper} change={end_s => update({ end_s })} />
        <button type="button" title={`Remove window ${i + 1}`} aria-label={`Remove window ${i + 1}`}
          disabled={value.length === 1} onClick={() => change(value.filter((_, j) => i !== j))}>−</button>
      </div>;
    })}
    <button type="button" disabled={gap < 0} title={gap < 0 ? "Shorten a window to make room" : "Insert in available clip time"}
      onClick={insert}>+ Add window</button>
  </div>;
}

const sumWeight = (entries: readonly PathInfluence[]) =>
  entries.reduce((total, entry) => total + (Number.isFinite(entry.weight) ? entry.weight : 0), 0);

/** Point editors and per-point driver-bone influences for a weighted path. */
function WeightedFields({ v, nodes, onChange }: {
  v: WeightedPath; nodes: readonly RigNode[]; onChange: (next: WeightedPath) => void;
}) {
  const segmentAt = (index: number, update: (segment: WeightedSegment) => WeightedSegment) =>
    onChange({ ...v, path: { ...v.path, segments: v.path.segments.map((s, i) => i === index ? update(s) : s) } });
  const equalized = (point: WeightedPoint, influences: PathInfluence[]): WeightedPoint => ({
    ...point,
    influences: influences.map(entry => ({ ...entry, weight: Number((1 / influences.length).toFixed(12)) })),
  });
  const addInfluence = (point: WeightedPoint) => {
    const list = point.influences ?? [];
    const used = new Set(list.map(entry => entry.node));
    const node = nodes.find(entry => !used.has(entry.id))?.id ?? nodes[0]?.id;
    if (!node) return point;
    return equalized(point, [...list, { node, weight: 1 }]);
  };
  const removeInfluence = (point: WeightedPoint, index: number) => {
    const list = (point.influences ?? []).filter((_, i) => i !== index);
    return list.length ? equalized(point, list) : { ...point, influences: [] };
  };
  const setWeight = (point: WeightedPoint, index: number, weight: number): WeightedPoint => {
    const list = point.influences ?? [];
    if (list.length <= 1) return { ...point, influences: list.map((entry, i) => i === index ? { ...entry, weight: 1 } : entry) };
    const clamped = Math.min(1, Math.max(0, Number.isFinite(weight) ? weight : 0));
    const rest = Number(((1 - clamped) / (list.length - 1)).toFixed(12));
    return { ...point, influences: list.map((entry, i) => i === index ? { ...entry, weight: clamped } : { ...entry, weight: rest }) };
  };
  const PointFields = ({ label, point, set }: { label: string; point: WeightedPoint; set: (next: WeightedPoint) => void }) =>
    <fieldset className="mp-weighted-point">
      <legend>{label}</legend>
      <Vector label="Point" value={point.point} change={p => set({ ...point, point: p })} />
      {(point.influences ?? []).map((influence, index) => <div className="mp-pair" key={`${influence.node}-${index}`}>
        <Choice label="Driver" nodes={nodes} value={influence.node}
          change={node => set({ ...point, influences: (point.influences ?? []).map((e, i) => i === index ? { ...e, node } : e) })} />
        <Numeric label="Weight" value={influence.weight} valid={n => n >= 0 && n <= 1}
          change={n => set(setWeight(point, index, n))} />
        <button type="button" aria-label={`Remove driver ${index + 1}`} onClick={() => set(removeInfluence(point, index))}>×</button>
      </div>)}
      <div className="mp-pair">
        <button type="button" disabled={!nodes.length} onClick={() => set(addInfluence(point))}>+ driver</button>
        <button type="button" disabled={!point.influences?.length} onClick={() => set(equalized(point, [...(point.influences ?? [])]))}>Normalize</button>
        <small>{point.influences?.length ? `sum ${Number(sumWeight(point.influences).toFixed(6))}` : "free point"}</small>
      </div>
    </fieldset>;
  const points: { label: string; point: WeightedPoint; set: (next: WeightedPoint) => void }[] = [
    { label: "Start", point: v.path.start, set: p => onChange({ ...v, path: { ...v.path, start: p } }) },
  ];
  v.path.segments.forEach((segment, index) => {
    if (segment.kind === "cubic") {
      points.push({ label: `Segment ${index + 1} control 1`, point: segment.control1,
        set: p => segmentAt(index, s => s.kind === "cubic" ? { ...s, control1: p } : s) });
      points.push({ label: `Segment ${index + 1} control 2`, point: segment.control2,
        set: p => segmentAt(index, s => s.kind === "cubic" ? { ...s, control2: p } : s) });
    }
    points.push({ label: `Segment ${index + 1} end`, point: segment.to,
      set: p => segmentAt(index, s => ({ ...s, to: p })) });
  });
  const last = v.path.segments.at(-1)?.to.point ?? v.path.start.point;
  return <>
    <label title="Comma-separated contiguous root-to-tip chain"><span>Chain</span>
      <input defaultValue={v.chain.join(", ")} aria-label="Chain" onBlur={event => {
        const chain = event.currentTarget.value.split(",").map(id => id.trim()).filter(Boolean);
        if (chain.length) onChange({ ...v, chain }); else event.currentTarget.value = v.chain.join(", ");
      }} onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }} /></label>
    <div className="mp-pair">
      <Numeric label="Spacing" value={v.spacing} valid={n => n > 0} change={spacing => onChange({ ...v, spacing })} />
      <Numeric label="Start length" value={v.start} change={start => onChange({ ...v, start })} />
    </div>
    <label title="Tangent seats each joint on its sample; chain scale spans each sample with the preceding bone">
      <span>Placement</span>
      <select aria-label="Placement" value={v.mode ?? "tangent"}
        onChange={event => onChange({ ...v,
          mode: event.currentTarget.value === "chain_scale" ? "chain_scale" : undefined })}>
        <option value="tangent">Tangent</option>
        <option value="chain_scale">Chain scale</option>
      </select>
    </label>
    <Toggle label="Closed path" value={!!v.path.closed}
      change={closed => onChange({ ...v, path: { ...v.path, closed } })} />
    {points.map(({ label, point, set }) => <PointFields key={label} label={label} point={point} set={set} />)}
    <div className="mp-pair">
      <button type="button" onClick={() => onChange({ ...v, path: { ...v.path, segments: [...v.path.segments,
        { kind: "line", to: { point: { x: last.x + 3, y: last.y } } }] } })}>+ line segment</button>
      <button type="button" onClick={() => onChange({ ...v, path: { ...v.path, segments: [...v.path.segments,
        { kind: "cubic", control1: { point: { x: last.x + 1, y: last.y + 1 } },
          control2: { point: { x: last.x + 2, y: last.y + 1 } }, to: { point: { x: last.x + 3, y: last.y } } }] } })}>+ cubic segment</button>
      <button type="button" disabled={v.path.segments.length <= 1}
        onClick={() => onChange({ ...v, path: { ...v.path, segments: v.path.segments.slice(0, -1) } })}>− segment</button>
    </div>
    <small>Weights normalize to one. A driver may not sit in the chain it seats.</small>
  </>;
}

export function Parameters({ value: v, nodes, duration, onChange, disabled }: ParametersProps) {
  function fields() {
    switch (v.kind) {
      case "look_at": return <>
        <Vector label="Target" value={v.target} change={target => onChange({ ...v, target })} />
        <Numeric label="Offset (°)" degrees value={v.offset_rad} change={offset_rad => onChange({ ...v, offset_rad })} />
        <Toggle label="Limit angle" hint="Bound local rotation" value={v.max_angle_rad != null}
          change={enabled => onChange({ ...v, max_angle_rad: enabled ? Math.PI / 2 : null })} />
        {v.max_angle_rad != null && <Numeric label="Maximum (°)" degrees hint="Positive angle in degrees" valid={positive}
          value={v.max_angle_rad} change={max_angle_rad => onChange({ ...v, max_angle_rad })} />}
      </>;
      case "rotation_limit": return <div className="mp-pair">
        <Numeric label="Minimum (°)" degrees value={v.min_rad} valid={min => turn(min, v.max_rad)}
          hint="At most one turn below maximum" change={min_rad => onChange({ ...v, min_rad })} />
        <Numeric label="Maximum (°)" degrees value={v.max_rad} valid={max => turn(v.min_rad, max)}
          hint="At most one turn above minimum" change={max_rad => onChange({ ...v, max_rad })} />
      </div>;
      case "spring_bone": return <>
        <div className="mp-pair">
          <Numeric label="Stiffness" hint="Zero or greater" value={v.stiffness} valid={n => n >= 0}
            change={stiffness => onChange({ ...v, stiffness })} />
          <Numeric label="Mass (kg)" hint="Greater than zero" value={v.mass ?? 1} valid={n => n > 0}
            change={mass => onChange({ ...v, mass })} />
          <Numeric label="Damping" hint="0 to 1" value={v.damping} valid={unit} change={damping => onChange({ ...v, damping })} />
        </div>
        <Vector label="Gravity" value={v.gravity} change={gravity => onChange({ ...v, gravity })} />
        <div className="mp-pair">
          <Numeric label="Max offset" hint="Positive distance" value={v.max_offset} valid={positive}
            change={max_offset => onChange({ ...v, max_offset })} />
          <Numeric label="Capacity" hint="1–256 slots, enough for all saved samples" value={v.history.capacity}
            valid={n => Number.isInteger(n) && n >= Math.max(1, v.history.samples.length) && n <= 256}
            change={capacity => onChange({ ...v, history: { ...v.history, capacity } })} />
        </div>
        <small>History · {v.history.samples.length} / {v.history.capacity} samples</small>
      </>;
      case "foot_lock": return <>
        <Vector label="Anchor" value={v.anchor} change={anchor => onChange({ ...v, anchor })} />
        <Windows value={v.windows} duration={duration} change={windows => onChange({ ...v, windows })} />
      </>;
      case "two_bone_ik": {
        const options = chains(nodes);
        const limit = (key: "stretch_limit" | "squash_limit", label: string, hint: string) => {
          const value = v[key];
          return <>
            <Toggle label={`Limit ${label.toLowerCase()}`} hint={hint} value={value != null}
              change={enabled => {
                const next = { ...v };
                if (enabled) next[key] = 0;
                else delete next[key];
                onChange(next);
              }} />
            {value != null && <Numeric label={`${label} limit`} hint={hint} value={value}
              valid={key === "stretch_limit" ? n => n >= 0 : unit}
              change={n => onChange({ ...v, [key]: n })} />}
          </>;
        };
        const chainField = (key: keyof Chain, label: string, matches: (c: Chain) => boolean) => {
          const choices = options.filter(matches);
          const ids = new Set(choices.map(c => c[key]));
          return <Choice label={label} value={v[key]} nodes={nodes.filter(n => ids.has(n.id))}
            hint="Choose a contiguous chain; downstream nodes follow the parent" change={id => {
              const chain = choices.find(c => c[key] === id)!;
              const target = outside(chain, v.target) ? v.target : nodes.find(n => outside(chain, n.id))!.id;
              onChange({ ...v, ...chain, target });
            }} />;
        };
        return <>
          {chainField("root", "Root", () => true)}
          {chainField("mid", "Mid", c => c.root === v.root)}
          {chainField("tip", "Tip", c => c.mid === v.mid)}
          <Choice label="Target" value={v.target} nodes={nodes.filter(n => outside(v, n.id))}
            change={target => onChange({ ...v, target })} />
          <Toggle label="Pole point" hint="Guide the bend with a document-space point" value={v.pole != null}
            change={enabled => onChange({ ...v, pole: enabled ? { x: 0, y: 1 } : null })} />
          {v.pole && <Vector label="Pole" value={v.pole} change={pole => onChange({ ...v, pole })} />}
          {limit("stretch_limit", "Stretch", "Extra reach fraction ≥ 0 (0.25 allows 25% longer). Off keeps fixed reach.")}
          {limit("squash_limit", "Squash", "Shortening fraction from 0 to 1 (0.25 allows 25% shorter). Off keeps fixed length.")}
        </>;
      }
      case "parameter_driver": {
        const channels: Record<keyof Coefficients, string> = {
          translation_x: "Move X", translation_y: "Move Y", rotation: "Rotation (°)", scale_x: "Scale X", scale_y: "Scale Y",
        };
        const endpoint = (side: "driver" | "target", label: string) => {
          const channel = `${side}_channel` as const;
          const degrees = v[channel] === "rotation";
          return <div>
            <Choice label={label} nodes={nodes} value={v[side]} change={id => onChange({ ...v, [side]: id })} />
            <label><span>{label} channel</span>
              <select aria-label={`${label} channel`} value={v[channel]}
                onChange={event => onChange({ ...v, [channel]: event.currentTarget.value })}>
                {Object.entries(channels).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
              </select>
            </label>
            <div className="mp-pair">{(["from", "to"] as const).map(bound => {
              const key = `${side}_${bound}` as const;
              return <Numeric key={key} label={`${label} ${bound}${degrees ? " (°)" : ""}`} degrees={degrees}
                value={v[key]} change={value => onChange({ ...v, [key]: value })} />;
            })}</div>
          </div>;
        };
        return <>{endpoint("driver", "Driver")}{endpoint("target", "Target")}
          <small>Local values clamp at both ends. Use distinct driver endpoints.</small></>;
      }
      case "weighted_path":
        return <WeightedFields v={v} nodes={nodes} onChange={onChange} />;
      case "copy_transform": {
        const coefficient = (key: keyof Coefficients, label: string) => {
          return <Numeric label={label} hint="0 leaves the channel unchanged; 1 copies fully" valid={unit}
            value={v.coefficients[key]} change={n => onChange({ ...v, coefficients: { ...v.coefficients, [key]: n } })} />;
        };
        return <>
          <Choice label="Source" nodes={nodes} value={v.source} hint="Selecting the target swaps source and target"
            change={source => onChange({ ...v, source, target: source === v.target ? v.source : v.target })} />
          <Choice label="Target" nodes={nodes.filter(n => n.id !== v.source)} value={v.target}
            change={target => onChange({ ...v, target })} />
          <div className="mp-pair">
            {coefficient("translation_x", "Move X")}{coefficient("translation_y", "Move Y")}
            {coefficient("scale_x", "Scale X")}{coefficient("scale_y", "Scale Y")}
            {coefficient("rotation", "Rotation")}
          </div>
        </>;
      }
    }
  }
  return <fieldset className="modifier-parameters" disabled={disabled} aria-label={`${modifierLabels[v.kind]} parameters`}>
    {"node" in v && <Choice label="Node" nodes={nodes} value={v.node} change={node => onChange({ ...v, node })} />}
    {fields()}
  </fieldset>;
}
