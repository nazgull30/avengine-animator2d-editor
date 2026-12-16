import { useState } from "react";
import type {
  Constraint,
  ConstraintKind,
  Node,
} from "./session/types";

type IK = Extract<ConstraintKind, { kind: "ik" }>;

// A tip identifies one unique path back to a chosen ancestor.
function chainTo(nodes: Node[], start: string, tip: string) {
  const parents = new Map(nodes.map((n) => [n.id, n.parent]));
  const path: string[] = [];
  for (let id: string | null = tip; id !== null; id = parents.get(id) ?? null) {
    path.push(id);
    if (id === start) return path.reverse();
  }
  return [];
}

export function chainError(
  nodes: Node[],
  { chain, target }: Pick<IK, "chain" | "target">,
) {
  if (
    !chain.length ||
    chain.some(
      (id, i) => i && nodes.find((n) => n.id === id)?.parent !== chain[i - 1],
    )
  )
    return "Choose a tip on the start joint or below it.";
  if (!target) return "Choose a target joint.";
  if (chainTo(nodes, chain[0], target).length)
    return "Target must be outside the start joint’s subtree.";
}

export function IKForm({
  nodes,
  selected,
  editing,
  apply,
  cancel,
}: {
  nodes: Node[];
  selected: string;
  editing: Constraint | null;
  apply: (name: string, blend: number, kind: IK) => void;
  cancel: () => void;
}) {
  const ik = editing?.kind.kind === "ik" ? editing.kind : undefined;
  const [start, setStart] = useState(ik?.chain[0] ?? selected);
  const [tip, setTip] = useState(ik?.chain.at(-1) ?? selected);
  const [target, setTarget] = useState(ik?.target ?? "");
  const [pole, setPole] = useState(!!ik?.pole);
  const chain = chainTo(nodes, start, tip);
  const error = chainError(nodes, { chain, target });
  const options = nodes.map((n) => (
    <option value={n.id} key={n.id}>
      {n.name} · {n.id}
    </option>
  ));
  return (
    <section className="properties ikSetup">
      <h3>
        {editing ? "Edit IK" : "New IK"}{" "}
        <button onClick={cancel}>Cancel</button>
      </h3>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (error) return;
          const data = new FormData(event.currentTarget);
          const number = (key: string) => Number(data.get(key));
          apply(String(data.get("name")).trim(), number("blend"), {
            kind: "ik",
            chain,
            target,
            iterations: number("iterations"),
            tolerance: number("tolerance"),
            pole: pole ? { x: number("px"), y: number("py") } : null,
          });
        }}
      >
        <label>
          Name
          <input
            name="name"
            required
            pattern=".*\S.*"
            defaultValue={editing?.name || editing?.id || "New IK"}
          />
        </label>
        <label>
          Start
          <select value={start} onChange={(e) => setStart(e.target.value)}>
            {options}
          </select>
        </label>
        <label>
          Tip
          <select value={tip} onChange={(e) => setTip(e.target.value)}>
            {options}
          </select>
        </label>
        {!!chain.length && <small>Chain · {chain.join(" → ")}</small>}
        <label>
          Target
          <select value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="">Select joint…</option>
            {options}
          </select>
        </label>
        {error && <small role="alert">{error}</small>}
        <label>
          Blend
          <input
            name="blend"
            type="number"
            min="0"
            max="1"
            step="any"
            required
            defaultValue={editing?.blend ?? 1}
          />
        </label>
        <label>
          Iterations
          <input
            name="iterations"
            type="number"
            min="1"
            max="1024"
            required
            defaultValue={ik?.iterations ?? 32}
          />
        </label>
        <label>
          Tolerance
          <input
            name="tolerance"
            type="number"
            min={Number.MIN_VALUE}
            step="any"
            required
            defaultValue={ik?.tolerance ?? 0.001}
          />
        </label>
        <label>
          <input
            type="checkbox"
            checked={pole}
            onChange={(e) => setPole(e.target.checked)}
          />
          Pole · world coordinates
        </label>
        {pole && (
          <div>
            <label>
              X
              <input
                type="number"
                name="px"
                step="any"
                required
                defaultValue={ik?.pole?.x ?? 0}
              />
            </label>
            <label>
              Y
              <input
                type="number"
                name="py"
                step="any"
                required
                defaultValue={ik?.pole?.y ?? 0}
              />
            </label>
          </div>
        )}
        <button disabled={!!error}>Apply IK</button>
      </form>
    </section>
  );
}
