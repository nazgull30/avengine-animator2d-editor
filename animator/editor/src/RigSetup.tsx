import { chainError } from "./ConstraintSetup";
import { Plus, Trash2 } from "lucide-react";
import type { AnimDocument, Node, NodeSample } from "./session/types";
import type { Camera } from "./editorCamera";

// Stage handles remain the hit targets; draw the local X axes and parent links
// in the same camera space, including reflected and non-uniform transforms.
export function SetupBones({
  doc,
  camera,
  nodes,
  selected,
}: {
  doc: AnimDocument;
  camera: Camera;
  nodes: readonly Pick<NodeSample, "id" | "world">[];
  selected: string;
}) {
  const scale = camera.zoom * doc.units.pixels_per_unit;
  const center = camera.center ?? { x: 0, y: -145 };
  const worlds = new Map(nodes.map((n) => [n.id, n.world]));
  return (
    <div className="setupBones" aria-hidden>
      <svg width="100%" height="100%">
        <g
          transform={`translate(${camera.x - center.x * scale},${camera.y - center.y * scale})`}
        >
          {doc.skeleton.nodes.map(({ id, parent, length }) => {
            const world = worlds.get(id);
            if (!world) return null;
            const p = parent === null ? undefined : worlds.get(parent);
            const dx = world.m11 * (length ?? 0) * scale,
              dy = -world.m21 * (length ?? 0) * scale;
            const size = Math.hypot(dx, dy);
            const w = Math.min(5, size / 8);
            return (
              <g
                key={id}
                data-bone={id}
                transform={`translate(${world.tx * scale},${-world.ty * scale})`}
              >
                {p && (
                  <line
                    x2={(p.tx - world.tx) * scale}
                    y2={(world.ty - p.ty) * scale}
                    stroke="#adbbcc"
                    strokeDasharray="3 4"
                  />
                )}
                {!!size && (
                  <path
                    transform={`rotate(${(Math.atan2(dy, dx) * 180) / Math.PI})`}
                    d={`M0 0 L${2 * w} ${-w} L${size} 0 L${2 * w} ${w} Z`}
                    color={selected === id ? "#73e5c4" : "#b0cfe6"}
                    fill="currentColor"
                    fillOpacity=".3"
                    stroke="currentColor"
                  />
                )}
              </g>
            );
          })}
        </g>
      </svg>
    </div>
  );
}

function joint(
  id: string,
  name: string,
  parent: Node | null,
  length: number,
): Node {
  const local = {
    translation: { x: parent ? parent.length || length : 0, y: 0 },
    rotation_rad: 0,
    scale: { x: 1, y: 1 },
  };
  return { id, name, parent: parent?.id ?? null, local, rest: local, length };
}

export function newRig(): AnimDocument {
  return {
    schema_version: 1,
    name: "Untitled",
    units: { pixels_per_unit: 1 },
    skeleton: { nodes: [joint("root", "Root", null, 80)] },
    slots: [],
    skins: [{ id: "default", name: "Default", slots: [] }],
    default_skin: "default",
    layers: [
      { id: "base", name: "Base", visible: true, locked: false, mask: null },
    ],
    masks: [],
    constraints: [],
    poses: [],
    clips: [],
  };
}

export function deletionBlock(doc: AnimDocument, { id, parent }: Node) {
  if (parent === null) return "Root joints cannot be deleted.";
  if (doc.skeleton.nodes.some((n) => n.parent === id))
    return "Move or delete child joints first.";
  if (doc.slots.some((s) => s.bone === id)) return "Used by a slot.";
  if (doc.clips.some((c) => c.transform_tracks.some((t) => t.node === id)))
    return "Used by a clip track.";
  if (doc.poses.some((p) => p.nodes.some((n) => n.node === id)))
    return "Used by a pose.";
  if (doc.masks.some((m) => m.nodes.includes(id))) return "Used by a mask.";
  if (
    doc.constraints.some(({ kind: k }) => {
      switch (k.kind) {
        case "bone_path": return k.chain.includes(id);
        case "ik": return k.chain.includes(id) || k.target === id;
        case "two_bone_ik": return [k.root, k.mid, k.tip, k.target].includes(id);
        case "parameter_driver": return k.driver === id || k.target === id;
        case "weighted_path":
          return k.chain.includes(id) ||
            k.path.start.influences?.some(i => i.node === id) === true ||
            k.path.segments.some(s =>
              (s.kind === "cubic" &&
                [s.control1, s.control2, s.to].some(p => p.influences?.some(i => i.node === id))) ||
              s.to.influences?.some(i => i.node === id));
        case "copy_transform": return k.source === id || k.target === id;
        case "transform": return k.node === id || k.target === id;
        default: return k.node === id;
      }
    })
  )
    return "Used by a constraint.";
}

// Runtime decomposition puts handedness on scale Y. After a world reflection,
// rotation-only frames need a local Y flip, scale-only frames already flip Y,
// and full inheritance carries the entire reflection (including shear).
function mirrorRig(nodes: Node[], pose: readonly Pick<NodeSample, "id" | "world">[], axis: "x" | "y") {
  const collapsed = new Set(pose.filter(({ world }) => world.m11 === 0 && world.m21 === 0).map(n => n.id));
  return nodes.map(node => {
    const { parent, local, inherit_rotation = true, inherit_scale = true } = node;
    if (parent !== null && inherit_rotation && inherit_scale) return node;
    let x = axis === "x" ? -1 : 1;
    let y = -x;
    // With no X basis the runtime uses zero rotation and unsigned Y length.
    if (parent !== null && !collapsed.has(parent)) {
      if (inherit_rotation) [x, y] = [1, -1];
      else if (inherit_scale) y = -y;
    }
    if (x === 1 && y === 1) return node;
    return { ...node, local: {
      translation: { x: x * local.translation.x, y: y * local.translation.y },
      rotation_rad: x * y * local.rotation_rad,
      scale: { x: x * local.scale.x, y: y * local.scale.y },
      shear: { x: x * y * (local.shear?.x ?? 0), y: x * y * (local.shear?.y ?? 0) },
    } };
  });
}

export function RigSetup({
  doc,
  pose,
  node,
  nextNumber,
  setInheritance,
  reparent,
  report,
  commit,
}: {
  doc: AnimDocument;
  node: Node;
  pose: readonly Pick<NodeSample, "id" | "world">[];
  nextNumber: () => number;
  setInheritance: (rotation: boolean, scale: boolean) => void;
  reparent: (parent: string) => void;
  report: (message: string) => void;
  commit: (nodes: Node[], selected: string) => void;
}) {
  const { nodes } = doc.skeleton;
  const { id, parent, local } = node;
  const { inherit_rotation: rotation = true, inherit_scale: scale = true } = node;
  const blocked = deletionBlock(doc, node);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  function validParent(candidate: Node) {
    for (
      let p: Node | undefined = candidate;
      p;
      p = p.parent === null ? undefined : byId.get(p.parent)
    )
      if (p.id === id) return false;
    if (candidate.id === parent) return true;
    const proposed = nodes.map((n) =>
      n.id === id ? { ...n, parent: candidate.id } : n,
    );
    return !doc.constraints.some(
      ({ kind }) =>
        kind.kind === "ik" &&
        !chainError(nodes, kind) &&
        chainError(proposed, kind),
    );
  }
  function add() {
    let i = nextNumber();
    while (byId.has(`joint_${i}`)) i = nextNumber();
    const child = joint(
      `joint_${i}`,
      `Joint ${i}`,
      node,
      80 / doc.units.pixels_per_unit,
    );
    commit([...nodes, child], child.id);
  }
  const degrees = Number(((local.rotation_rad * 180) / Math.PI).toFixed(4));
  return (
    <div className="properties rigSetup">
      <h3>
        Base pose{" "}
        <button onClick={add}>
          <Plus size={14} />
          Add child
        </button>
      </h3>
      <div className="inheritance">
        <button onClick={() => commit(mirrorRig(nodes, pose, "x"), id)}>Mirror rig X</button>
        <button onClick={() => commit(mirrorRig(nodes, pose, "y"), id)}>Mirror rig Y</button>
      </div>
      <small>Flip the entire base pose about the origin. Rest and keys stay unchanged.</small>
      <div className="inheritance">
        <label>
          <input type="checkbox" disabled={parent === null} checked={rotation}
            onChange={(e) => setInheritance(e.target.checked, scale)} />
          Inherit rotation
        </label>
        <label>
          <input type="checkbox" disabled={parent === null} checked={scale}
            onChange={(e) => setInheritance(rotation, e.target.checked)} />
          Inherit scale
        </label>
      </div>
      <form
        key={JSON.stringify([id, node.name, parent, local, node.rest, node.length])}
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const text = (key: string) => String(data.get(key));
          const number = (key: string) => Number(text(key));
          const nextParent = parent === null ? null : text("parent");
          if (nextParent !== null && nextParent !== parent) {
            const candidate = byId.get(nextParent);
            if (!candidate || !validParent(candidate))
              return report("Choose a parent outside this branch that keeps IK chains intact.");
            if (data.has("preserveWorld")) {
              const fields = event.currentTarget.querySelectorAll<HTMLInputElement>("input:not([type=checkbox])");
              if (data.has("rest") || Array.from(fields).some(field => field.value !== field.defaultValue))
                return report("Apply other joint edits with the original parent first, then change Parent.");
              return reparent(nextParent);
            }
          }
          const next = {
            translation: { x: number("x"), y: number("y") },
            rotation_rad:
              number("angle") === degrees
                ? local.rotation_rad
                : (number("angle") * Math.PI) / 180,
            scale: { x: number("sx"), y: number("sy") },
            shear: { x: number("shx"), y: number("shy") },
          };
          const updated = {
            ...node,
            name: text("name") === node.name ? node.name : text("name").trim(),
            parent: nextParent,
            local: next,
            rest: data.has("rest") ? next : node.rest,
            length: text("length") === "" ? null : number("length"),
          };
          commit(
            nodes.map((n) => (n.id === id ? updated : n)),
            id,
          );
        }}
      >
        <label>
          Label
          <input
            name="name"
            required
            pattern=".*\S.*"
            defaultValue={node.name}
          />
        </label>
        <label>
          Parent
          <select
            name="parent"
            disabled={parent === null}
            defaultValue={parent ?? ""}
          >
            {parent === null ? (
              <option value="">None · root</option>
            ) : (
              nodes.map((n) => (
                <option key={n.id} value={n.id} disabled={!validParent(n)}>
                  {n.name} · {n.id}
                </option>
              ))
            )}
          </select>
        </label>
        {(
          [
            ["X", "x", local.translation.x],
            ["Y", "y", local.translation.y],
            ["Rotation °", "angle", degrees],
            ["Length", "length", node.length],
            ["Scale X", "sx", local.scale.x],
            ["Scale Y", "sy", local.scale.y],
            ["Shear X", "shx", local.shear?.x ?? 0],
            ["Shear Y", "shy", local.shear?.y ?? 0],
          ] as const
        ).map(([label, key, value]) => (
          <label key={key}>
            {label}
            <input
              type="number"
              step="any"
              name={key}
              required={key !== "length"}
              min={key === "length" ? 0 : undefined}
              placeholder="None"
              defaultValue={value ?? ""}
            />
          </label>
        ))}
        <label>
          <input type="checkbox" name="rest" />
          Copy local to rest
        </label>
        {parent !== null && <>
          <label>
            <input type="checkbox" name="preserveWorld" defaultChecked />
            Keep world on reparent
          </label>
          <small>
            Change Parent separately. Cycle and IK conflicts are disabled.
            Keep world adjusts base, rest and keys at branch and ancestor key times.
            Interpolation, constraints, named poses and masked-out clips may differ.
            Uncheck to keep local values and keys.
          </small>
        </>}
        <button type="submit">Apply joint</button>
      </form>
      <button
        disabled={!!blocked}
        onClick={() => {
          if (!blocked && parent !== null)
            commit(
              nodes.filter((n) => n.id !== id),
              parent,
            );
        }}
      >
        <Trash2 size={13} />
        Delete joint
      </button>
      <small>{blocked}</small>
    </div>
  );
}
