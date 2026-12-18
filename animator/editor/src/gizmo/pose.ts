import { authorInterpolation } from "../autoKey";
import type { StageSample } from "../sampleStage";
import { sampleForStage } from "../sampleForStage";
import type { Command } from "../session/commands";
import { createBackendAnimator } from "../session/runtime";
import { AnimatorSession } from "../session/session";
import type { BonePath, Clip, PathDeformKey, Snapshot, Vec2, WeightedPath } from "../session/types";

export type Posing = {
  session: AnimatorSession;
  snapshot: Snapshot;
  clip: Clip;
  skin: string;
  time_s: number;
  autoKey: boolean;
  mutate: (action: () => void) => void;
};

export type StagePosing = Posing | (Omit<Posing, "clip"> & {
  clip: Clip | null;
  pathId: string;
  constraint: BonePath | WeightedPath;
  /**
   * Keyed deformation authoring at one clip time. Present in Animate with a
   * clip: the stage then edits the sparse knots and handles of that key instead
   * of the shared rest curve. Absent keeps rest-curve editing in Setup.
   */
  deform?: { clip: string; time_s: number; keys: PathDeformKey[] };
});

export type Handle = {
  kind: "joint" | "target" | "aim" | "lock" | "pole" | "anchor" | "control" | "point";
  id: string;
  label: string;
  point: Vec2;
  link?: Vec2;
  blocked?: string;
  proposed?: boolean;
  /** Authored key time a direct path point edits, independent of the playhead. */
  time_s?: number;
  /** Keep the stage pose on the playhead while the point itself moves. */
  detached?: boolean;
  command: (point: Vec2) => Command;
};

export function handles(p: Posing, sample: StageSample, selected: string, scale: number) {
  const { clip, time_s, autoKey, snapshot: { document: doc } } = p;
  const worlds = new Map(sample.nodes.map(n => [n.id, n.world]));
  const nodes = new Map(doc.skeleton.nodes.map(n => [n.id, n]));
  const mask = doc.masks.find(m => m.id === clip.mask);
  const point = (id: string) => {
    const w = worlds.get(id)!;
    return { x: w.tx, y: w.ty };
  };
  function translation(id: string, target?: string): Handle {
    const node = nodes.get(id)!;
    const parent = node.parent === null ? undefined : worlds.get(node.parent);
    const { tx = 0, ty = 0 } = parent ?? {};
    let { m11: a = 1, m12: b = 0, m21: c = 0, m22: d = 1 } = parent ?? {};
    // Match runtime inherited_parent_frame: full inheritance keeps shear;
    // otherwise use the +X direction and signed scales of the solved parent.
    if (node.inherit_rotation === false || node.inherit_scale === false) {
      const sx = Math.hypot(a, c);
      const sy = sx ? (a*d - b*c) / sx : Math.hypot(b, d);
      const rotate = node.inherit_rotation !== false && sx > 0;
      const cos = rotate ? a / sx : 1;
      const sin = rotate ? c / sx : 0;
      const x = node.inherit_scale === false ? 1 : sx;
      const y = node.inherit_scale === false ? 1 : sy;
      a = cos * x;
      b = -sin * y;
      c = sin * x;
      d = cos * y;
    }
    const det = a * d - b * c;
    const keys = clip.transform_tracks.find(t => t.node === id)?.translation;
    const interpolation = authorInterpolation(autoKey, time_s, keys);
    const blocked = !Number.isFinite(det) || Math.abs(det) <= Number.EPSILON * Math.max(1, a*a+b*b+c*c+d*d)
      ? "Cannot move through a singular parent"
      : mask && mask.nodes.includes(id) === mask.invert ? "Joint excluded by clip mask"
      : !interpolation ? "Enable Auto Key or key Position first" : undefined;
    return {
      id, point: point(id), kind: target ? "target" : "joint", blocked,
      label: target ? `IK target · ${target}` : `Move ${node.name}`,
      command(world) {
        // Invert only the components that affect this joint's local offset.
        const x = world.x - tx, y = world.y - ty;
        return {
          type: "set_keyframe", clip: clip.id, node: id, channel: "translation", time_s,
          value: { x: (d*x - b*y) / det, y: (a*y - c*x) / det }, interpolation: interpolation!,
        };
      },
    };
  }
  const result: Handle[] = [];
  if (worlds.has(selected)) result.push(translation(selected));
  const targets = new Set<string>();
  for (const { id, kind, enabled, name } of doc.constraints) {
    if (!enabled) continue;
    if (kind.kind === "look_at" || kind.kind === "foot_lock") {
      const aim = kind.kind === "look_at";
      result.push({
        id, kind: aim ? "aim" : "lock", link: point(kind.node),
        point: aim ? kind.target : kind.anchor,
        label: `${aim ? "Look at target" : "Foot lock anchor"} · ${name || id} (all clips)`,
        command: point => ({ type: "update_constraint", id,
          kind: aim ? { ...kind, target: point } : { ...kind, anchor: point } }),
      });
      continue;
    }
    if (kind.kind !== "ik" && kind.kind !== "two_bone_ik") continue;
    const chain = kind.kind === "ik" ? kind.chain : [kind.root, kind.mid, kind.tip];
    if (!targets.has(kind.target)) {
      result.push({ ...translation(kind.target, name || id), link: point(chain[chain.length - 1]) });
      targets.add(kind.target);
    }
    const link = point(chain[1] ?? chain[0]);
    // Poles are static document-space parameters, never translation keys. A
    // hollow proposal for a missing pole is materialized only after a drag.
    result.push({
      id, kind: "pole", proposed: !kind.pole, label: `${kind.pole ? "Move" : "Add"} IK pole · ${name || id} (all clips)`,
      link, point: kind.pole ?? { x: link.x - 42 / scale, y: link.y + 42 / scale },
      command: pole => ({ type: "update_constraint", id, kind: { ...kind, pole } }),
    });
  }
  return result;
}

// Direct motion-path point editing: one handle per authored translation key of
// the selected joint outside the playhead. Each handle captures the parent
// frame and local offset at its own key time, so a drag writes that key
// without seeking the playhead or touching its neighbours.
export function keyedTranslationHandles(
  p: Posing,
  selected: string,
  sampleAt: (time_s: number) => StageSample,
): Handle[] {
  const keys = p.clip.transform_tracks.find(t => t.node === selected)?.translation ?? [];
  const times = [...new Set(keys.map(key => key.time_s))]
    .filter(time_s => time_s !== p.time_s)
    .sort((left, right) => left - right);
  return times.flatMap(time_s => {
    try {
      const sample = sampleAt(time_s);
      const handle = handles({ ...p, time_s }, sample, selected, 1)
        .find(candidate => candidate.kind === "joint");
      return handle
        ? [{ ...handle, kind: "point" as const, time_s, detached: true,
            label: `${handle.label} · path point at ${time_s}s` }]
        : [];
    } catch {
      // A key time the sampler cannot resolve stays undraggable, not broken.
      return [];
    }
  });
}

// The runtime is initialized by the live session. Sample each candidate from
// the same baseline, never by applying and undoing on the editor's store.
export function previewGesture(p: Pick<StagePosing, "snapshot" | "clip" | "skin" | "time_s">) {
  const baseline = JSON.stringify(p.snapshot.document);
  const scratch = new AnimatorSession(createBackendAnimator());
  const sample = () =>
    sampleForStage(scratch, {
      clip: p.clip?.id ?? null,
      skin: p.skin,
      pose: null,
      time_s: p.time_s,
    });
  return {
    sample(command: Command) {
      scratch.apply(scratch.loadJson(baseline), command);
      return sample();
    },
    /**
     * The live sample and the draft document it came from.
     *
     * A Rust stage renders the same draft while the pointer is down, so its
     * artwork and the overlay read one pose. The committed session keeps its
     * revision until the release commits that command once.
     */
    preview(command: Command) {
      scratch.apply(scratch.loadJson(baseline), command);
      return { sample: sample(), ron: scratch.exportRon().document };
    },
    dispose: () => scratch.dispose(),
  };
}
