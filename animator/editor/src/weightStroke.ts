import type { AttachmentKind, MeshDraw, Vec2 } from "./session/types";
import type { SetMeshVertexWeights } from "./session/commands";

export type Brush = {
  mesh: MeshDraw;
  kind: Extract<AttachmentKind, { kind: "mesh" }>;
  bone: string;
  radius: number;
  delta: number;
  commit: (command: SetMeshVertexWeights) => void;
};

// Sweep whole segments so fast drags don't skip vertices. Each vertex receives
// the strength once per stroke, independent of pointer event frequency.
export function weightStroke({ mesh, kind, bone, radius, delta }: Brush) {
  const source = [...kind.bone_influences];
  if (!source.some(row => row.bone === bone)) source.push({ bone, weights: [] });
  const target = source.findIndex(row => row.bone === bone);
  const locks = source.map(row => new Set(kind.bone_weight_locks?.find(l => l.bone === row.bone)?.vertices));
  const command: SetMeshVertexWeights = {
    type: "set_mesh_vertex_weights", slot: mesh.slot,
    // A linked mesh shares its source geometry and weights, and the weight
    // commands only accept concrete meshes, so a brush stroke on a link edits
    // the canonical source attachment in place.
    attachment: mesh.source_attachment ?? mesh.attachment,
    vertices: [], bone_influences: source.map(row => ({ bone: row.bone, weights: [] })),
  };
  const visited = new Set<number>();
  function paint(index: number) {
    visited.add(index);
    if (locks[target].has(index)) return;
    const values = source.map(row => row.weights[index] ?? 0);
    const others = values.map((_, i) => i).filter(i => i !== target && !locks[i].has(index));
    if (!others.length) return;
    const fixed = values.reduce((sum, w, i) => sum + (locks[i].has(index) ? w : 0), 0);
    const available = Math.max(0, 1 - fixed);
    const next = Math.max(0, Math.min(available, values[target] + delta));
    if (next === values[target]) return;
    const total = others.reduce((sum, i) => sum + values[i], 0);
    values[target] = next;
    for (const i of others) {
      values[i] = (available - next) * (total ? values[i] / total : 1 / others.length);
    }
    command.vertices.push(index);
    values.forEach((value, i) => command.bone_influences[i].weights.push(value));
  }
  let previous: Vec2 | undefined;
  function sweep(point: Vec2) {
    const start = previous ?? point;
    previous = point;
    const dx = point.x - start.x, dy = point.y - start.y;
    const length2 = dx * dx + dy * dy;
    mesh.positions.forEach(({ x, y }, i) => {
      if (visited.has(i)) return;
      const u = x - start.x, v = y - start.y;
      const t = length2 ? Math.min(1, Math.max(0, (u * dx + v * dy) / length2)) : 0;
      if (Math.hypot(u - t * dx, v - t * dy) <= radius) paint(i);
    });
  }
  return { command, sweep, weights: command.bone_influences[target].weights };
}
