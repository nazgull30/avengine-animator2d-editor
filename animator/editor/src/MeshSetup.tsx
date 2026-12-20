import { useEffect, useState, type PointerEvent } from "react";
import { X } from "lucide-react";
import { Correctives } from "./Correctives";
import { recordActivity } from "./activity/store";
import { meshNoticeCopy } from "./activity/messages";
import { useEditorLanguage } from "./editorLanguage";
import type { MeshCorrectiveCommand, MeshVertexCommand } from "./session/commands";
import type { Layer, MeshDraw, Vec2 } from "./session/types";
import type { MeshPairedSample } from "./sampleForStage";

export type MeshEditing = {
  sample: MeshPairedSample;
  layers: Layer[];
  revision: number;
  apply: (command: MeshVertexCommand | MeshCorrectiveCommand) => number;
  /** Mesh identity the influence overlay currently shows, if any. */
  preferred?: string;
};

type View = Vec2 & { scale: number };
type Drag = { pointer: number; vertex: number; start: Vec2; point: Vec2 };

export function MeshSetup(props: MeshEditing & {
  view: View;
  pan: boolean;
  /** Top offset that keeps the toolbar clear of the influence legend. */
  legendInset?: number;
  /** Whether the geometry editor currently owns stage selection. */
  onEditingChange?: (editing: boolean) => void;
  /** Opens Mesh weights without converting anything on the user's behalf. */
  onOpenWeights?: () => void;
}) {
  const top = Math.max(10, props.legendInset ?? 0);
  const language = useEditorLanguage();
  const copy = meshNoticeCopy(language);
  const [active, setActive] = useState(false);
  const [notice, setNotice] = useState<"" | "rigid" | "empty">("");
  const [choice, choose] = useState("");
  const meshes = props.sample.meshes ?? [];
  const id = (m: MeshDraw) => JSON.stringify([props.sample.skin, m.slot, m.attachment]);
  const mesh = meshes.find((m) => id(m) === choice)
    ?? meshes.find((m) => id(m) === props.preferred) ?? meshes[0];
  const hasArtwork = props.sample.drawables.length > 0;
  const drawable = mesh && props.sample.drawables.find((d) =>
    d.slot === mesh.slot && d.attachment_id === mesh.attachment);
  // Linked meshes and missing drawables cannot supply editable geometry. Keep
  // their toolbar open for an explanation without locking stage selection.
  const editing = active && drawable?.kind.kind === "mesh";
  const notify = props.onEditingChange;
  useEffect(() => {
    notify?.(editing);
  }, [editing, notify]);
  useEffect(() => () => notify?.(false), [notify]);
  if (!mesh || !active) return (
    <div className="meshTools" style={{ top }}>
      <button aria-disabled={!mesh || undefined}
        title={mesh ? "Edit rest mesh geometry" : hasArtwork ? "No mesh attachments in this skin" : "No visible artwork in this skin"}
        onClick={() => {
          if (!mesh) {
            const kind = hasArtwork ? "rigid" : "empty";
            setNotice(kind);
            recordActivity({
              key: hasArtwork ? "rigidSpritesWarning" : "noArtworkWarning",
              severity: "warning",
              dedupeKey: `mesh-unavailable:${kind}`,
              dedupeWindowMs: 8000,
            });
            return;
          }
          setNotice("");
          setActive(true);
        }}>Edit mesh</button>
      {notice && (
        <div className="meshNotice" role="status">
          <span>{notice === "rigid" ? copy.rigid : copy.empty}</span>
          {notice === "rigid" && props.onOpenWeights && (
            <button type="button" className="meshNoticeAction"
              aria-label={copy.shortcutAria}
              onClick={() => props.onOpenWeights!()}>
              {copy.shortcut}
            </button>
          )}
          <button type="button" className="meshNoticeDismiss"
            aria-label={copy.dismiss} title={copy.dismiss}
            onClick={() => setNotice("")}>
            <X size={12} aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
  return <Editor key={id(mesh)} {...props} top={top} mesh={mesh} picker={<>
    <select aria-label="Mesh attachment" value={id(mesh)} onChange={(e) => choose(e.target.value)}>
      {meshes.map((m) => <option key={id(m)} value={id(m)}>{m.slot} / {m.attachment}</option>)}
    </select>
    <button onClick={() => setActive(false)}>Done</button>
  </>} />;
}

function Editor({ sample, layers, revision, apply, mesh, view, pan, top, picker }: MeshEditing & {
  mesh: MeshDraw; view: View; pan: boolean; top: number; picker: React.ReactNode;
}) {
  const copy = meshNoticeCopy(useEditorLanguage());
  const [correcting, correct] = useState(false);
  const [adding, add] = useState(false);
  const [selection, select] = useState<{ revision: number } & ({ vertex: number } | { edge: string })>();
  const [drag, setDrag] = useState<Drag>();
  // Alt belongs to the stage: holding it turns any drag into a camera pan, so
  // the vertex layer must stop taking the pointer instead of swallowing the
  // gesture this layer deliberately refuses.
  const [alt, setAlt] = useState(false);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === "Alt") setAlt(event.type === "keydown");
    };
    const blur = () => setAlt(false);
    window.addEventListener("keydown", key);
    window.addEventListener("keyup", key);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("keyup", key);
      window.removeEventListener("blur", blur);
    };
  }, []);
  const [failure, setFailure] = useState<{ revision: number; message: string }>();
  const report = (message: string) => setFailure(message ? { revision, message } : undefined);
  const error = failure?.revision === revision ? failure.message : "";
  const current = selection?.revision === revision ? selection : undefined;
  const selected = current && "vertex" in current ? current.vertex : undefined;
  const { slot, attachment, positions } = mesh;
  const drawable = sample.drawables.find((d) => d.slot === slot && d.attachment_id === attachment);
  if (!drawable || drawable.kind.kind !== "mesh") return (
    <div className="meshTools" style={{ top }}>
      {picker}
      <span role="status">{drawable?.kind.kind === "linked_mesh"
        ? copy.linked(String(drawable.kind.source))
        : "Mesh geometry is not available in this pose."}</span>
    </div>
  );
  const { kind, attachment_world: w } = drawable;
  const edges = new Map<string, { pair: [number, number]; count: number }>();
  for (const triangle of kind.triangles) {
    triangle.forEach((a, i) => {
      const b = triangle[(i + 1) % 3];
      const pair: [number, number] = a < b ? [a, b] : [b, a];
      const key = pair.join("-");
      edges.set(key, { pair, count: (edges.get(key)?.count ?? 0) + 1 });
    });
  }
  const edge = current && "edge" in current ? edges.get(current.edge) : undefined;
  const det = w.m11 * w.m22 - w.m12 * w.m21;
  // Skinned positions can differ from the rigid attachment frame. Never invert
  // that frame for a deformed surface; it would commit a different local point.
  const deformed = (kind.bone_influences?.length || kind.corrective_shapes?.length) && kind.vertices.some(({ x, y }, i) =>
    Math.hypot(w.m11*x + w.m12*y + w.tx - positions[i].x,
      w.m21*x + w.m22*y + w.ty - positions[i].y) > 1e-5);
  const locked = layers.find((l) => l.id === mesh.layer)?.locked;
  const blocked = locked ? "Unlock this layer to edit."
    : !Number.isFinite(det) || det === 0 ? "Cannot edit a singular attachment transform."
    : deformed ? "Return bones to rest and neutralize correctives before editing geometry." : "";
  const pinned = selected !== undefined && kind.bone_weight_locks?.some((l) => l.vertices.includes(selected));
  const point = (e: PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - rect.left - rect.width / 2, y: e.clientY - rect.top - rect.height / 2 };
  };
  function local(p: Vec2) {
    const x = (p.x - view.x) / view.scale - w.tx;
    const y = (view.y - p.y) / view.scale - w.ty;
    return { x: (w.m22*x - w.m12*y) / det, y: (w.m11*y - w.m21*x) / det };
  }
  function commit(command: MeshVertexCommand, vertex?: number) {
    try {
      const next = apply(command);
      select(vertex === undefined ? undefined : { revision: next, vertex });
      report("");
      add(false);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      report(command.type === "flip_mesh_diagonal" ? `${message}. Choose another interior edge or move a vertex.` : message);
    }
  }
  const points = positions.map(({ x, y }, i) => ({
    x: view.x + x * view.scale + (drag?.vertex === i ? drag.point.x - drag.start.x : 0),
    y: view.y - y * view.scale + (drag?.vertex === i ? drag.point.y - drag.start.y : 0),
  }));
  return <>
    <div className={correcting ? "meshTools correcting" : "meshTools"} style={{ top }}>
      {picker}
      <button aria-pressed={correcting} onClick={() => { correct(!correcting); add(false); report(""); }}>
        Correctives ({kind.corrective_shapes?.length ?? 0})
      </button>
      {correcting ? <Correctives shapes={kind.corrective_shapes ?? []} nodes={sample.nodes}
        {...{ attachment, revision, selected, locked, apply }} /> : <>
      <button disabled={!!blocked} aria-pressed={adding} onClick={() => { add(!adding); report(""); }}>
        {adding ? "Cancel add" : "Add vertex"}
      </button>
      <button disabled={!!blocked || adding || selected === undefined || pinned}
        onClick={() => selected !== undefined && commit({ type: "remove_mesh_vertex", slot, attachment, vertex: selected })}>
        Remove vertex
      </button>
      <button disabled={!!blocked || adding || edge?.count !== 2}
        onClick={() => edge && commit({ type: "flip_mesh_diagonal", slot, attachment, edge: edge.pair })}>
        Flip diagonal
      </button>
      <span role="status">{blocked || error || (adding ? "Click inside a triangle."
        : edge ? edge.count === 2 ? `Diagonal ${edge.pair.join("–")}` : "Choose an interior edge shared by exactly two triangles."
        : selected === undefined ? "Select an edge or drag a vertex." : `Vertex ${selected}${pinned ? " · weight lock prevents removal" : ""}`)}</span>
      </>}
    </div>
    <svg aria-label="Mesh vertices" width="100%" height="100%"
      style={{ position: "absolute", inset: 0, zIndex: 2, pointerEvents: pan || alt || (!correcting && blocked) ? "none" : "auto", cursor: adding ? "crosshair" : "default" }}
      onPointerDown={(e) => {
        if (e.button !== 0 || e.altKey || drag) return;
        const target = e.target as SVGElement;
        const start = point(e);
        report("");
        if (adding) {
          if (!target.hasAttribute("data-triangle")) return report("Click strictly inside a triangle.");
          commit({ type: "insert_mesh_vertex", slot, attachment, triangle: Number(target.dataset.triangle), position: local(start) }, positions.length);
        } else if (target.dataset.edge) {
          select({ revision, edge: target.dataset.edge });
        } else if (target.hasAttribute("data-vertex")) {
          const vertex = Number(target.dataset.vertex);
          select({ revision, vertex });
          if (correcting) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          setDrag({ vertex, pointer: e.pointerId, start, point: start });
        } else select(undefined);
      }}
      onPointerMove={(e) => {
        if (drag?.pointer === e.pointerId) setDrag({ ...drag, point: point(e) });
      }}
      onPointerUp={(e) => {
        if (!drag || drag.pointer !== e.pointerId) return;
        setDrag(undefined);
        if (pan || blocked || selected !== drag.vertex) return;
        const end = point(e), dx = end.x - drag.start.x, dy = end.y - drag.start.y;
        if (Math.hypot(dx, dy) < 2) return;
        const p = positions[selected];
        const position = local({ x: view.x + p.x * view.scale + dx, y: view.y - p.y * view.scale + dy });
        commit({ type: "move_mesh_vertex", slot, attachment, vertex: selected, position }, selected);
      }}
      onLostPointerCapture={() => setDrag(undefined)}>
      <g style={{ transform: "translate(50%, 50%)" }}>
        {kind.triangles.map((indices, i) => <polygon key={i} data-triangle={i}
          points={indices.map((j) => `${points[j].x},${points[j].y}`).join(" ")}
          stroke="#73e5c4" fill="#73e5c420" />)}
        {!adding && !correcting && Array.from(edges, ([key, item]) => {
          const [a, b] = item.pair;
          return <line key={key} data-edge={key} x1={points[a].x} y1={points[a].y} x2={points[b].x} y2={points[b].y}
            stroke={item === edge ? "#ff9842" : "transparent"} strokeWidth={item === edge ? 4 : 10}
            style={{ cursor: "pointer" }} />;
        })}
        {points.map(({ x, y }, i) => <circle key={i} data-vertex={i} cx={x} cy={y} r={6}
          stroke="#192331" strokeWidth={2} fill={selected === i ? "#ff9842" : "#fff"}
          style={{ cursor: correcting ? "pointer" : "grab", pointerEvents: adding ? "none" : undefined }} />)}
      </g>
    </svg>
  </>;
}
