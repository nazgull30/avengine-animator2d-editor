// Mesh weight authoring: the document commands the weights panel builds.
//
// Every function here is pure. It reads one attachment's authored geometry and
// persistent `bone_weight_locks`, and returns the exact command the editor
// applies, so a unit test can check redistribution, lock preservation and
// refusal messages without a document or a browser. Nothing here mutates the
// input: normalizing, painting and locking are the document's job.
//
// The document keeps every vertex at a total influence of 1 and quotes locked
// cells bit for bit, so the arithmetic below pins locked cells first and only
// splits the remaining mass.

import type { ImageRegion } from "./imageAssets";
import type {
  AnimDocument,
  AttachmentKind,
  MeshBoneInfluence,
  MeshBoneWeightLock,
  NodeId,
} from "./session/types";
import type {
  AssignAutomaticMeshWeights,
  NormalizeMeshWeights,
  SetMeshVertexWeights,
  SetMeshWeightLocks,
} from "./session/commands";

/** A concrete mesh attachment, addressed by the commands below. */
export type MeshKind = Extract<AttachmentKind, { kind: "mesh" }>;

/** One mesh the weight commands address. */
export type WeightTarget = {
  /** Drawn slot; the document commands address the slot that owns the mesh. */
  slot: string;
  /** Concrete attachment id the weight commands rewrite. */
  source: string;
  kind: MeshKind;
};

/** One attachment a part can be bound from or authored on. */
export type WeightPart = {
  /** Stable UI key: `slot/attachment`. */
  key: string;
  slot: string;
  attachment: string;
  name: string;
  bone: NodeId;
  layer: string;
  /** Concrete mesh source for a mesh or linked mesh; the own id otherwise. */
  source: string;
  kind: "image" | "mesh" | "linked_mesh";
  asset: string;
  /** Vertex count for a mesh; zero for an image part. */
  vertices: number;
};

/** Sum below which two vertex totals are the same influence. */
export const WEIGHT_SUM_EPSILON = 1e-9;

/** Rows of an unweighted mesh, whose `bone_influences` the schema omits. */
export function influenceRows(kind: MeshKind): MeshBoneInfluence[] {
  return kind.bone_influences ?? [];
}

/** Persistent locks keyed by bone, as the weight commands combine them. */
export function lockMap(kind: MeshKind): Map<NodeId, Set<number>> {
  const map = new Map<NodeId, Set<number>>();
  for (const { bone, vertices } of kind.bone_weight_locks ?? [])
    map.set(bone, new Set(vertices));
  return map;
}

/** Weight of one bone at one vertex; a missing cell counts as zero. */
export function weightOf(kind: MeshKind, bone: NodeId, vertex: number) {
  return influenceRows(kind).find((row) => row.bone === bone)?.weights[
    vertex
  ] ?? 0;
}

/** Whether `bone` is pinned at `vertex`. */
export function lockedAt(kind: MeshKind, bone: NodeId, vertex: number) {
  return lockMap(kind).get(bone)?.has(vertex) ?? false;
}

/** Total influence of one vertex, which the document keeps at 1. */
export function vertexTotal(kind: MeshKind, vertex: number) {
  return influenceRows(kind).reduce(
    (sum, row) => sum + (row.weights[vertex] ?? 0),
    0,
  );
}

/** Vertex indices in ascending order, for a whole-mesh command. */
export function allVertices(kind: MeshKind) {
  return kind.vertices.map((_, index) => index);
}

/** Influences listed by the panel: the mesh's bones in document order. */
export function influenceBones(kind: MeshKind) {
  return influenceRows(kind).map((row) => row.bone);
}

/** Ancestors of `tip` from the root down, inclusive. */
export function ancestorChain(
  nodes: readonly { id: NodeId; parent: NodeId | null }[],
  tip: NodeId,
): NodeId[] {
  const parent = new Map(nodes.map((node) => [node.id, node.parent]));
  const chain: NodeId[] = [];
  let current: NodeId | null | undefined = tip;
  const seen = new Set<NodeId>();
  while (current && parent.has(current) && !seen.has(current)) {
    seen.add(current);
    chain.unshift(current);
    current = parent.get(current) ?? null;
  }
  return chain;
}

/**
 * Bones from `from` down to `tip`, or `null` when `from` is not an ancestor.
 *
 * The order is the document's chain order, which the automatic weighting reads
 * as the influence order.
 */
export function chainTo(
  nodes: readonly { id: NodeId; parent: NodeId | null }[],
  from: NodeId,
  tip: NodeId,
): NodeId[] | null {
  const chain = ancestorChain(nodes, tip);
  const start = chain.indexOf(from);
  return start < 0 ? null : chain.slice(start);
}

/**
 * Every image, mesh and linked mesh attachment of one skin, in draw order.
 *
 * The panel lists these as the parts a selected bone can bind or weight, so the
 * key, kind and concrete source are resolved once here.
 */
export function weightParts(doc: AnimDocument, skin: string): WeightPart[] {
  const group = doc.skins.find((entry) => entry.id === skin);
  if (!group) return [];
  const concrete = new Map<string, MeshKind>();
  for (const { slots } of doc.skins)
    for (const { attachments } of slots)
      for (const { id, kind } of attachments)
        if (kind.kind === "mesh") concrete.set(id, kind);
  const slots = new Map(doc.slots.map((slot) => [slot.id, slot]));
  const parts: WeightPart[] = [];
  for (const { slot, attachments } of group.slots) {
    const owner = slots.get(slot);
    for (const attachment of attachments) {
      const base = {
        key: `${slot}/${attachment.id}`,
        slot,
        attachment: attachment.id,
        name: attachment.name,
        bone: owner?.bone ?? "",
        layer: owner?.layer ?? "",
      };
      const { kind } = attachment;
      if (kind.kind === "image")
        parts.push({
          ...base,
          source: attachment.id,
          kind: "image",
          asset: kind.asset,
          vertices: 0,
        });
      else if (kind.kind === "mesh")
        parts.push({
          ...base,
          source: attachment.id,
          kind: "mesh",
          asset: kind.asset,
          vertices: kind.vertices.length,
        });
      else if (kind.kind === "linked_mesh") {
        const source = concrete.get(kind.source);
        if (!source) continue;
        parts.push({
          ...base,
          source: kind.source,
          kind: "linked_mesh",
          asset: kind.asset,
          vertices: source.vertices.length,
        });
      }
    }
  }
  return parts;
}

/** One image part as the contour conversion addresses it. */
export type ImagePart = {
  slot: string;
  attachment: string;
  asset: string;
  /** Source pixel region the coverage must cover, or `null` for the image. */
  region: ImageRegion | null;
};

/** Resolve one panel key into the image part the conversion replaces. */
export function imagePart(
  doc: AnimDocument,
  skin: string,
  key: string,
): ImagePart | undefined {
  const part = weightParts(doc, skin).find((entry) => entry.key === key);
  if (!part || part.kind !== "image") return undefined;
  const attachment = doc.skins
    .flatMap((entry) => entry.slots)
    .filter((entry) => entry.slot === part.slot)
    .flatMap((entry) => entry.attachments)
    .find((entry) => entry.id === part.attachment);
  if (!attachment || attachment.kind.kind !== "image") return undefined;
  return {
    slot: part.slot,
    attachment: part.attachment,
    asset: attachment.kind.asset,
    region: attachment.kind.region,
  };
}

/** Resolve one panel key into the mesh the weight commands address. */
export function weightTarget(
  doc: AnimDocument,
  skin: string,
  key: string,
): WeightTarget | undefined {
  const part = weightParts(doc, skin).find((entry) => entry.key === key);
  if (!part || part.kind === "image") return undefined;
  for (const group of doc.skins)
    for (const { attachments } of group.slots)
      for (const attachment of attachments)
        if (attachment.id === part.source && attachment.kind.kind === "mesh")
          return {
            slot: part.slot,
            source: part.source,
            kind: attachment.kind,
          };
  return undefined;
}

function command(
  target: WeightTarget,
  vertices: number[],
  rows: MeshBoneInfluence[],
): SetMeshVertexWeights {
  return {
    type: "set_mesh_vertex_weights",
    slot: target.slot,
    attachment: target.source,
    vertices,
    bone_influences: rows,
  };
}

/** Close float drift so a group of shares totals `target` exactly. */
function settle(values: number[], target: number) {
  const total = values.reduce((sum, value) => sum + value, 0);
  if (values.length && Math.abs(total - target) > 1e-15) {
    const last = values.length - 1;
    values[last] = values[last] + (target - total);
  }
  return values;
}

/** One numeric edit of a single vertex's influence for one bone. */
export type VertexWeightEdit =
  | { command: SetMeshVertexWeights; effective: number; clamped: boolean }
  | { error: string };

/**
 * Set one bone's influence at one vertex and renormalize the free cells.
 *
 * `value` is the requested share in `0..1`. Locked cells keep their stored
 * value exactly, so a request above the free budget is clamped to that budget
 * and reported. The remaining free cells keep their proportions, or split the
 * budget equally when they are all zero. A vertex whose only other rows are
 * locked cannot be renormalized and is refused instead of being flattened.
 */
export function setVertexWeight(
  target: WeightTarget,
  vertex: number,
  bone: NodeId,
  value: number,
): VertexWeightEdit {
  const { kind } = target;
  const rows = influenceRows(kind);
  if (!Number.isInteger(vertex) || vertex < 0 || vertex >= kind.vertices.length)
    return { error: "Choose a mesh vertex first." };
  if (!Number.isFinite(value))
    return { error: "Weight must be a finite number." };
  const locks = lockMap(kind);
  if (locks.get(bone)?.has(vertex))
    return {
      error: `Vertex ${vertex} is locked for ${bone}. Unlock it to change it.`,
    };
  const values = rows.map((row) => row.weights[vertex] ?? 0);
  const pinned = rows.map((row) => locks.get(row.bone)?.has(vertex) ?? false);
  const fixed = values.reduce(
    (sum, cell, index) => sum + (pinned[index] ? cell : 0),
    0,
  );
  const budget = Math.max(0, 1 - fixed);
  const requested = Math.max(0, Math.min(1, value));
  const effective = Math.min(requested, budget);
  const clamped = effective !== requested;
  const index = rows.findIndex((row) => row.bone === bone);
  const free = rows
    .map((_, cell) => cell)
    .filter((cell) => cell !== index && !pinned[cell]);
  const freeTotal = free.reduce((sum, cell) => sum + values[cell], 0);
  const rest = budget - effective;
  if (!free.length && rest > WEIGHT_SUM_EPSILON) {
    const others = rows.filter((_, cell) => cell !== index);
    return {
      error: others.length
        ? `Every other influence on vertex ${vertex} is locked. Unlock one to share the weight.`
        : "Only one influence here. Paint or add another bone first.",
    };
  }
  const shares = free.map((cell) =>
    freeTotal > 0 ? rest * (values[cell] / freeTotal) : rest / free.length,
  );
  const settled = settle(shares, rest);
  const next = rows.map((row, cell) => {
    const weight = cell === index
      ? effective
      : pinned[cell]
        ? values[cell]
        : settled[free.indexOf(cell)];
    return { bone: row.bone, weights: [weight] };
  });
  if (index < 0) next.push({ bone, weights: [effective] });
  return { command: command(target, [vertex], next), effective, clamped };
}

/**
 * Bind every vertex of a mesh rigidly to one bone.
 *
 * Locked cells are authoritative, so a vertex that is pinned elsewhere keeps
 * that share and the bone receives the rest; `reduced` counts those vertices.
 * A vertex that is locked on this bone with a different value is refused
 * instead of silently rewriting a lock.
 */
export function rigidBind(
  target: WeightTarget,
  bone: NodeId,
):
  | { command: SetMeshVertexWeights; reduced: number[]; bones: NodeId[] }
  | { error: string } {
  const { kind } = target;
  const rows = influenceRows(kind);
  const vertices = allVertices(kind);
  if (!vertices.length) return { error: "This mesh has no vertices." };
  const locks = lockMap(kind);
  const reduced: number[] = [];
  const names = rows.map((row) => row.bone);
  if (!names.includes(bone)) names.push(bone);
  const weights = new Map<NodeId, number[]>(names.map((name) => [name, []]));
  for (const vertex of vertices) {
    let pinnedMass = 0;
    for (const row of rows) {
      if (row.bone !== bone && locks.get(row.bone)?.has(vertex)) {
        const stored = row.weights[vertex] ?? 0;
        pinnedMass += stored;
        if (stored > 0) reduced.push(vertex);
      }
    }
    const budget = Math.max(0, 1 - pinnedMass);
    if (locks.get(bone)?.has(vertex)) {
      const stored = weightOf(kind, bone, vertex);
      if (Math.abs(stored - budget) > WEIGHT_SUM_EPSILON)
        return {
          error: `Vertex ${vertex} is locked on ${bone}. Unlock it before binding rigidly.`,
        };
    }
    for (const name of names) {
      const stored = rows.find((row) => row.bone === name)?.weights[vertex] ?? 0;
      const value = locks.get(name)?.has(vertex)
        ? stored
        : name === bone
          ? budget
          : 0;
      weights.set(name, [...(weights.get(name) ?? []), value]);
    }
  }
  const next = [...weights].map(([name, values]) => ({ bone: name, weights: values }));
  return {
    command: command(target, vertices, next),
    reduced: [...new Set(reduced)],
    bones: next.map((row) => row.bone),
  };
}

/** Automatic, normalized weights over one bone chain on every vertex. */
export function automaticWeights(
  target: WeightTarget,
  chain: readonly NodeId[],
): { command: AssignAutomaticMeshWeights } | { error: string } {
  const vertices = allVertices(target.kind);
  if (!chain.length)
    return { error: "Choose the bone chain that should deform this mesh." };
  if (!vertices.length) return { error: "This mesh has no vertices." };
  return {
    command: {
      type: "assign_automatic_mesh_weights",
      slot: target.slot,
      attachment: target.source,
      chain: [...chain],
      vertices,
      locks: chain.map(() => vertices.map(() => null)),
    },
  };
}

/** Normalize every vertex around the persistent locks alone. */
export function normalizeWeights(
  target: WeightTarget,
): { command: NormalizeMeshWeights } | { error: string } {
  const vertices = allVertices(target.kind);
  if (!vertices.length) return { error: "This mesh has no vertices." };
  return {
    command: {
      type: "normalize_mesh_weights",
      slot: target.slot,
      attachment: target.source,
      vertices,
      locks: influenceRows(target.kind).map(() => vertices.map(() => false)),
    },
  };
}

/**
 * The complete persistent lock set with one cell stored or cleared.
 *
 * `set_mesh_weight_locks` replaces the whole list, so one toggle sends every
 * remaining row and a final empty list when the last lock is cleared.
 */
export function toggleLock(
  target: WeightTarget,
  bone: NodeId,
  vertex: number,
  locked: boolean,
): { command: SetMeshWeightLocks } | { error: string } {
  const { kind } = target;
  if (!influenceBones(kind).includes(bone))
    return { error: `${bone} does not influence this mesh.` };
  if (!Number.isInteger(vertex) || vertex < 0 || vertex >= kind.vertices.length)
    return { error: "Choose a mesh vertex first." };
  const map = lockMap(kind);
  const cells = map.get(bone) ?? new Set<number>();
  if (locked) cells.add(vertex);
  else cells.delete(vertex);
  map.set(bone, cells);
  const rows: MeshBoneWeightLock[] = influenceBones(kind).flatMap((name) => {
    const vertices = [...(map.get(name) ?? [])].sort((a, b) => a - b);
    return vertices.length ? [{ bone: name, vertices }] : [];
  });
  return {
    command: {
      type: "set_mesh_weight_locks",
      slot: target.slot,
      attachment: target.source,
      locks: rows,
    },
  };
}
