import { useState } from "react";
import type { MeshCorrectiveCommand } from "./session/commands";
import type { MeshCorrectiveShape, NodeSample } from "./session/types";

type Props = {
  attachment: string;
  shapes: MeshCorrectiveShape[];
  nodes: NodeSample[];
  revision: number;
  selected?: number;
  locked?: boolean;
  apply: (command: MeshCorrectiveCommand) => number;
};

export function Correctives(props: Props) {
  const { shapes, revision } = props;
  const [choice, choose] = useState(shapes[0]?.id ?? "");
  const shape = shapes.find((s) => s.id === choice);
  return <>
    <label>Shape <select value={shape?.id ?? ""} onChange={(e) => choose(e.target.value)}>
      <option value="">New shape</option>
      {shapes.map((s) => <option key={s.id} value={s.id}>{s.name || s.id}</option>)}
    </select></label>
    <ShapeForm key={JSON.stringify([revision, shape?.id])} {...props} shape={shape} choose={choose} />
  </>;
}

// A revision change (including undo or a bridge edit) invalidates all draft vertex indices.
function ShapeForm({ attachment, shapes, nodes, selected, locked, apply, shape, choose }: Props & {
  shape?: MeshCorrectiveShape;
  choose: (id: string) => void;
}) {
  const [vertices, setVertices] = useState(() => shape?.offsets.map((o) => o.vertex) ?? []);
  const [error, report] = useState("");
  const offsets = new Map(shape?.offsets.map(({ vertex, offset }) => [vertex, offset]));
  function commit(command: MeshCorrectiveCommand) {
    try {
      apply(command);
      choose(command.type === "set_mesh_corrective_shape" ? command.shape.id : shapes.find((s) => s !== shape)?.id ?? "");
    } catch (e) {
      report(e instanceof Error ? e.message : String(e));
    }
  }
  return <form onSubmit={(e) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const id = String(data.get("id")).trim();
    if (!shape && shapes.some((s) => s.id === id)) return report("ID already exists. Select that shape to edit it.");
    const from_deg = Number(data.get("from")), to_deg = Number(data.get("to"));
    if ((to_deg - from_deg) % 360 === 0) return report("Choose distinct start and full angles (−180° and 180° coincide).");
    commit({ type: "set_mesh_corrective_shape", attachment, shape: {
      id, name: String(data.get("name")), driver: String(data.get("driver")), from_deg, to_deg,
      offsets: vertices.map((vertex) => ({ vertex, offset: {
        x: Number(data.get(`x${vertex}`)), y: Number(data.get(`y${vertex}`)),
      } })),
    } });
  }}>
    <label>ID <input name="id" required readOnly={!!shape} defaultValue={shape?.id} /></label>
    <label>Name <input name="name" defaultValue={shape?.name} /></label>
    <label>Driver <select name="driver" defaultValue={shape?.driver}>
      {nodes.map((n) => <option key={n.id} value={n.id}>{n.id} · {(n.local.rotation_rad * 180 / Math.PI).toFixed(1)}°</option>)}
    </select></label>
    <div>Start ° → Full ° · increasing, wraps at 180°</div>
    <div>{["from", "to"].map((name, i) => <input key={name} name={name} type="number" required
      aria-label={i ? "Full angle" : "Start angle"} min={-180} max={180} step="any"
      defaultValue={i ? shape?.to_deg ?? 90 : shape?.from_deg ?? 0} />)}</div>
    <div>Vertex · local ΔX / ΔY</div>
    {vertices.map((v) => <div key={v}>#{v}
      {(["x", "y"] as const).map((axis) => <input key={axis} aria-label={`Vertex ${v} ${axis}`} name={`${axis}${v}`}
        type="number" required step="any" defaultValue={offsets.get(v)?.[axis] ?? 0} />)}
      <button type="button" aria-label={`Remove offset ${v}`} onClick={() => setVertices(vertices.filter((i) => i !== v))}>×</button>
    </div>)}
    <button type="button" disabled={selected === undefined || vertices.includes(selected)}
      onClick={() => selected !== undefined && setVertices([...vertices, selected].sort((a, b) => a - b))}>
      {selected === undefined ? "Select a vertex to add an offset" : `Add offset #${selected}`}
    </button>
    <div><button disabled={locked}>{shape ? "Apply shape" : "Create shape"}</button>
      {shape && <button type="button" disabled={locked} onClick={() => commit({ type: "remove_mesh_corrective_shape", attachment, shape: shape.id })}>Remove shape</button>}
    </div>
    {(locked || error) && <span role="alert">{locked ? "Unlock this layer to edit." : error}</span>}
  </form>;
}
