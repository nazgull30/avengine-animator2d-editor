import { useState } from "react";
import { RotateCcw } from "lucide-react";
import { jointAlias, jointTokens } from "../jointMap";
import type { Node } from "../session/types";
import "./transferOptions.css";

export type TransferSettings = {
  speed: number;
  amplitude: number;
  mirror: boolean;
  /** Source IDs. Omitted means full body; an empty selection is not transferable. */
  included_nodes?: string[];
};

export const DEFAULT_TRANSFER_SETTINGS: TransferSettings = {
  speed: 1,
  amplitude: 1,
  mirror: false,
};

type SourceJoint = Pick<Node, "id" | "name" | "parent">;
type Props = {
  nodes: readonly SourceJoint[];
  value: TransferSettings;
  onChange: (settings: TransferSettings) => void;
};

// Body presets intentionally leave root motion, props and secondary parts out.
// A subtree, in contrast, includes every descendant regardless of role.
function region(node: SourceJoint) {
  const { role } = jointAlias(node);
  if (role === "torso") {
    const hips = jointTokens(node.id).concat(jointTokens(node.name))
      .some((token) => ["pelvis", "hip", "hips"].includes(token));
    return hips ? "Lower" : "Upper";
  }
  if (["head", "upperarm", "forearm", "hand"].includes(role)) return "Upper";
  if (["thigh", "shin", "foot"].includes(role)) return "Lower";
}

function subtree(nodes: readonly SourceJoint[], root: string) {
  const children = new Map<string, string[]>();
  for (const { id, parent } of nodes) {
    if (parent === null) continue;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent)!.push(id);
  }
  const selected = new Set([root]);
  for (const id of selected) {
    for (const child of children.get(id) ?? []) selected.add(child);
  }
  return selected;
}

export function TransferOptions({ nodes, value, onChange }: Props) {
  const { speed, amplitude, mirror, included_nodes } = value;
  const [root, setRoot] = useState("");
  const all = nodes.map(({ id }) => id);
  const selected = new Set(included_nodes ?? all);
  const included = all.filter((id) => selected.has(id));
  const count = included.length;
  const branch = root && included_nodes ? subtree(nodes, root) : null;
  const isBranch = branch && branch.size === count && included.every((id) => branch.has(id));
  const apply = (ids: Set<string>) => onChange({
    ...value,
    included_nodes: all.filter((id) => ids.has(id)),
  });

  return (
    <section className="transferOptions" aria-label="Transfer options">
      <div className="toFactors">
        {(["speed", "amplitude"] as const).map((field) => {
          const isSpeed = field === "speed";
          const title = isSpeed ? "Speed" : "Amplitude";
          return (
            <label key={field} title={isSpeed ? "Playback speed" : "Motion relative to the rest pose"}>
              {title}
              <input type="range" aria-label={title} min={isSpeed ? 0.1 : 0} max={isSpeed ? 4 : 2}
                step={0.05} value={value[field]} aria-valuetext={`${value[field]}×`}
                onChange={(e) => onChange({ ...value, [field]: e.currentTarget.valueAsNumber })} />
              <output>{value[field].toFixed(2)}×</output>
            </label>
          );
        })}
        <label title="Reflect the pose horizontally without swapping joints">
          <input type="checkbox" checked={mirror}
            onChange={(e) => onChange({ ...value, mirror: e.currentTarget.checked })} />
          Mirror
        </label>
        <button type="button" onClick={() => onChange({ ...DEFAULT_TRANSFER_SETTINGS })}>
          <RotateCcw size={13} /> Reset
        </button>
      </div>
      <div className="toRegions" role="group" aria-label="Source joint presets">
        <button type="button" aria-pressed={!included_nodes}
          onClick={() => onChange({ speed, amplitude, mirror })}>Full body</button>
        {(["Upper", "Lower"] as const).map((part) => {
          const ids = nodes.filter((node) => region(node) === part).map(({ id }) => id);
          return (
            <button type="button" key={part} disabled={!ids.length} title={ids.join(", ") || "No matching joints"}
              aria-pressed={!!included_nodes && !!ids.length && count === ids.length && ids.every((id) => selected.has(id))}
              onClick={() => apply(new Set(ids))}>{part} body</button>
          );
        })}
        <select aria-label="Select source subtree" value={isBranch ? root : ""} onChange={(e) => {
          setRoot(e.currentTarget.value);
          apply(subtree(nodes, e.currentTarget.value));
        }}>
          <option value="" disabled>Subtree…</option>
          {all.map((id) => <option key={id} value={id}>{id}</option>)}
        </select>
      </div>
      <details>
        <summary>
          Custom joints · {count}/{all.length} selected
          {included_nodes && count > 0 && <span> · {included.join(", ")}</span>}
        </summary>
        <div className="toJoints">
          {nodes.map(({ id, name }) => (
            <label key={id} title={`${name} · ${id}`}>
              <input type="checkbox" checked={selected.has(id)} onChange={(e) => {
                const next = new Set(selected);
                if (e.currentTarget.checked) next.add(id);
                else next.delete(id);
                apply(next);
              }} />
              {id}
            </label>
          ))}
        </div>
      </details>
      {count === 0 && <small role="alert">Select at least one source joint.</small>}
    </section>
  );
}
