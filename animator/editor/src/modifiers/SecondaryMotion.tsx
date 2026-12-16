import { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { Constraint } from "../session/types";
import type { RigNode } from "./types";
import { presets, springLinks, springPath, type Preset } from "./springChain";

const controls = [
  ["stiffness", "Stiffness", 0.001, 1e6], ["damping", "Damping", 0, 1],
  ["mass", "Mass (kg)", Number.MIN_VALUE, Number.MAX_VALUE],
  ["gravityX", "Gravity X", -1e6, 1e6], ["gravityY", "Gravity Y", -1e6, 1e6],
  ["offset", "Max offset", 0.001, 1e6], ["falloff", "Falloff %", 0, 100],
] as const;

export function SecondaryMotion({ nodes, constraints, selected, add }: {
  nodes: RigNode[]; constraints: readonly Constraint[]; selected: string | null; add: (links: Constraint[]) => void;
}) {
  const [open, toggle] = useState(false);
  const [root, setRoot] = useState("");
  const [tip, setTip] = useState("");
  const [preset, choose] = useState<Preset>("Hair");
  const [fields, edit] = useState(presets.Hair);
  const parents = new Set(nodes.map(n => n.parent));
  const roots = nodes.filter(n => parents.has(n.id));
  const trigger = <button type="button" aria-expanded={open} onClick={() => {
    if (!open) {
      setRoot(roots.find(n => n.id === selected)?.id ?? "");
      setTip("");
    }
    toggle(!open);
  }}>{open ? <ChevronDown size={14} /> : <ChevronRight size={14} />} Secondary motion</button>;
  if (!open) return trigger;
  if (!roots.length) return <>{trigger}<small>Parent two or more joints to create a chain.</small></>;

  const byId = new Map(nodes.map(n => [n.id, n]));
  const tips = root ? nodes.filter(n => springPath(byId, root, n.id).length) : [];
  const path = springPath(byId, root, tip);
  const occupied = new Set(constraints.flatMap(c => c.kind.kind === "spring_bone" ? [c.kind.node] : []));
  const conflict = path.find(n => occupied.has(n.id));
  const invalid = controls.find(([key, , min, max]) => !fields[key] ||
    !(Number(fields[key]) >= min && Number(fields[key]) <= max));
  const option = (n: RigNode) => <option key={n.id} value={n.id}>{n.name && n.name !== n.id ? `${n.name} · ` : ""}{n.id}</option>;
  return <>{trigger}<div className="ms-detail ms-chain">
    <label>Chain root<select aria-label="Chain root" value={root} onChange={e => { setRoot(e.target.value); setTip(""); }}>
      <option value="">Choose a joint</option>{roots.map(option)}
    </select></label>
    <label>Chain tip<select aria-label="Chain tip" value={tip} disabled={!root} onChange={e => setTip(e.target.value)}>
      <option value="">Choose a descendant</option>{tips.map(option)}
    </select></label>
    <small aria-live="polite">{path.length ? <><strong>{path.length} links</strong> · {path.map(n => n.name || n.id).join(" → ")}</> :
      "Select a path of 2–64 joints, including both ends."}</small>
    <div className="ms-row" role="group" aria-label="Spring presets">
      {(Object.keys(presets) as Preset[]).map(name => <button key={name} type="button" className="ms-grow"
        aria-pressed={preset === name} onClick={() => { choose(name); edit(presets[name]); }}>{name}</button>)}
    </div>
    <div className="ms-pair">{controls.map(([key, label, min, max]) => <label key={key}>{label}
      <input type="number" step="any" min={min} max={max} required value={fields[key]}
        onChange={e => edit({ ...fields, [key]: e.target.value })} />
    </label>)}</div>
    {invalid ? <small role="alert">{invalid[0] === "mass" ? "Mass must be greater than zero." :
      `${invalid[1]} must be between ${invalid[2]} and ${invalid[3]}.`}</small> :
      <small>Stiffness · {fields.stiffness} → {Number((Number(fields.stiffness) * (1 - Number(fields.falloff) / 100)).toPrecision(4))} at tip</small>}
    {conflict && <small role="alert">{conflict.name || conflict.id} already has a spring. Choose another path or remove it first.</small>}
    <button type="button" disabled={!path.length || !!conflict || !!invalid} onClick={() => {
      add(springLinks(path, preset, fields, constraints));
      toggle(false);
    }}>Add spring chain</button>
  </div></>;
}
