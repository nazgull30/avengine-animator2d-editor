import type { Chain, ModifierKind, ModifierType, RigNode } from "./types";

export const modifierLabels: Record<ModifierType, string> = {
  look_at: "Look at", rotation_limit: "Rotation limit", spring_bone: "Spring bone",
  foot_lock: "Foot lock", two_bone_ik: "Two-bone IK", copy_transform: "Copy transform",
};

export function chains(nodes: readonly RigNode[]): Chain[] {
  const byId = new Map(nodes.map(n => [n.id, n]));
  return nodes.flatMap(({ id: tip, parent: mid }) => {
    const root = mid && byId.get(mid)?.parent;
    return root && mid && byId.has(root) ? [{ root, mid, tip }] : [];
  });
}

export function outside(chain: Chain, id: string) {
  return id !== chain.root && id !== chain.mid && id !== chain.tip;
}

/** Null means the rig or clips cannot support this kind. */
export function defaultModifier(type: ModifierType, nodes: readonly RigNode[], duration: number,
  selected?: string | null): ModifierKind | null {
  const node = nodes.find(n => n.id === selected)?.id ?? nodes[0]?.id;
  if (!node) return null;
  switch (type) {
    case "look_at":
      return { kind: type, node, target: { x: 1, y: 0 }, offset_rad: 0, max_angle_rad: null };
    case "rotation_limit":
      return { kind: type, node, min_rad: -Math.PI / 2, max_rad: Math.PI / 2 };
    case "spring_bone":
      return { kind: type, node, stiffness: 12, damping: 0.4, mass: 1, gravity: { x: 0, y: -9.8 },
        max_offset: 0.5, history: { capacity: 32, samples: [] } };
    case "foot_lock":
      return duration > 0 && Number.isFinite(duration) ? { kind: type, node, anchor: { x: 0, y: 0 },
        windows: [{ start_s: 0, end_s: Math.min(duration, 0.3) }] } : null;
    case "two_bone_ik": {
      const options = chains(nodes);
      const chain = options.find(c => c.root === node) ?? options.find(c => !outside(c, node)) ?? options[0];
      const candidates = chain ? nodes.filter(n => outside(chain, n.id)) : [];
      const parents = new Set(nodes.map(n => n.parent));
      const target = (candidates.find(n => !parents.has(n.id)) ?? candidates[0])?.id;
      return target ? { kind: type, ...chain, target, pole: null } : null;
    }
    case "copy_transform": {
      const target = nodes.find(n => n.id !== node)?.id;
      return target ? { kind: type, source: node, target,
        coefficients: { translation_x: 1, translation_y: 1, rotation: 1, scale_x: 1, scale_y: 1 } } : null;
    }
  }
}
