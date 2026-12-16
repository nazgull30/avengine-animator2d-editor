import type { Constraint } from "../session/types";
import type { RigNode } from "./types";

export const presets = {
  Hair: { mass: "1", stiffness: "36", damping: "0.35", gravityX: "0", gravityY: "-9.8", offset: "0.35", falloff: "60" },
  Cape: { mass: "1", stiffness: "22", damping: "0.55", gravityX: "0", gravityY: "-15", offset: "0.8", falloff: "45" },
  Tail: { mass: "1", stiffness: "48", damping: "0.25", gravityX: "0", gravityY: "-4", offset: "0.6", falloff: "70" },
};
export type Preset = keyof typeof presets;

// Follow parent IDs, not display order. Stay inside the runtime's 64-track budget.
export function springPath(byId: Map<string, RigNode>, root: string, tip: string): RigNode[] {
  const path: RigNode[] = [];
  let node = byId.get(tip);
  while (node && path.length < 64) {
    path.push(node);
    if (node.id === root) return path.length > 1 ? path.reverse() : [];
    node = node.parent === null ? undefined : byId.get(node.parent);
  }
  return [];
}

export function springLinks(path: RigNode[], preset: Preset, fields: typeof presets[Preset],
  entries: readonly Constraint[]): Constraint[] {
  const ids = new Set(entries.map(c => c.id));
  let next = 1;
  return path.map((node, i) => {
    while (ids.has(`spring_bone_${next}`)) next++;
    const scale = 1 - Number(fields.falloff) / 100 * i / (path.length - 1);
    return {
      id: `spring_bone_${next++}`, name: `${preset} ${i + 1} · ${node.name || node.id}`, enabled: true, blend: 1,
      kind: { kind: "spring_bone", node: node.id, stiffness: Number(fields.stiffness) * scale,
        mass: Number(fields.mass), damping: Number(fields.damping), gravity: { x: Number(fields.gravityX), y: Number(fields.gravityY) },
        max_offset: Number(fields.offset), history: { capacity: 32, samples: [] } },
    };
  });
}
