// Pure geometry and command builders for the skeleton editing panel.
//
// The panel only builds the same canonical document commands the standalone
// server writes, so a placement, a chain change, a mirror or a pivot edit is
// one revision and one undo step. Keeping the math here lets the Chromium test
// and a Node-only check agree with the runtime instead of re-deriving a matrix
// from the DOM.

import type { Affine2, AnimDocument, Node, Transform2d, Vec2 } from "../session/types";
import type { SkeletonCommand } from "../session/commands";

/** Identity-scale local transform at one point, pointing along +X. */
export function localAt(point: Vec2, rotation_rad = 0): Transform2d {
  return {
    translation: { x: point.x, y: point.y },
    rotation_rad,
    scale: { x: 1, y: 1 },
  };
}

/** The affine inverse, or `undefined` when the frame is singular. */
export function invert(m: Affine2): Affine2 | undefined {
  const determinant = m.m11 * m.m22 - m.m12 * m.m21;
  if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-12) return undefined;
  return {
    m11: m.m22 / determinant,
    m12: -m.m12 / determinant,
    m21: -m.m21 / determinant,
    m22: m.m11 / determinant,
    tx: (m.m12 * m.ty - m.m22 * m.tx) / determinant,
    ty: (m.m21 * m.tx - m.m11 * m.ty) / determinant,
  };
}

/** Apply an affine to one point. */
export function applyAffine(m: Affine2, point: Vec2): Vec2 {
  return {
    x: m.m11 * point.x + m.m12 * point.y + m.tx,
    y: m.m21 * point.x + m.m22 * point.y + m.ty,
  };
}

/** World position of a node's tip, which is where a placed child sits. */
export function tipWorld(world: Affine2, length: number | null | undefined): Vec2 {
  return applyAffine(world, { x: length ?? 0, y: 0 });
}

/**
 * One joint placed under `parent` so its own draw handle lands on `world`.
 *
 * The point is expressed in the parent frame, which honours a mirrored,
 * rotated or sheared parent exactly like the runtime. The new joint points at
 * the placed point, so the drawn bone ends where the user clicked. `rest`
 * defaults to the same transform inside the command, which binds the joint
 * where it is drawn.
 */
export function placementLocal(
  parentWorld: Affine2,
  world: Vec2,
): { local: Transform2d; length: number } | undefined {
  const inverse = invert(parentWorld);
  if (!inverse) return undefined;
  const local = applyAffine(inverse, world);
  const length = Math.hypot(local.x, local.y);
  if (!Number.isFinite(length) || length < 1e-6) return undefined;
  return {
    local: localAt(local, Math.atan2(local.y, local.x)),
    length,
  };
}

/** Depth-first order of `id` and every joint below it. */
export function subtreeNodes(doc: AnimDocument, id: string): string[] {
  const children = new Map<string | null, Node[]>();
  for (const node of doc.skeleton.nodes) {
    const list = children.get(node.parent) ?? [];
    list.push(node);
    children.set(node.parent, list);
  }
  const out: string[] = [];
  const walk = (node: Node) => {
    out.push(node.id);
    for (const child of children.get(node.id) ?? []) walk(child);
  };
  const root = doc.skeleton.nodes.find((node) => node.id === id);
  if (root) walk(root);
  return out;
}

/** Why one joint cannot be deleted, or `undefined` when it is a safe leaf. */
export type DeletionRefusal =
  | "root"
  | "children"
  | "slot"
  | "track"
  | "pose"
  | "mask"
  | "constraint";

/**
 * The standalone server's `delete_node` rules, checked on the mounted document.
 *
 * A root, a joint with children, and every joint a slot, clip track, pose, mask
 * or constraint names is refused before the panel builds the command, so the
 * refusal list and the server cannot drift apart on what is safe to remove.
 */
export function deletionRefusal(
  doc: AnimDocument,
  node: Pick<Node, "id" | "parent">,
): DeletionRefusal | undefined {
  if (node.parent === null) return "root";
  if (doc.skeleton.nodes.some((entry) => entry.parent === node.id)) return "children";
  if (doc.slots.some((slot) => slot.bone === node.id)) return "slot";
  if (doc.clips.some((clip) => clip.transform_tracks.some((track) => track.node === node.id)))
    return "track";
  if (doc.poses.some((pose) => pose.nodes.some((entry) => entry.node === node.id)))
    return "pose";
  if (doc.masks.some((mask) => mask.nodes.includes(node.id))) return "mask";
  const used = doc.constraints.some(({ kind }) => {
    switch (kind.kind) {
      case "bone_path":
        return kind.chain.includes(node.id);
      case "ik":
        return kind.chain.includes(node.id) || kind.target === node.id;
      case "two_bone_ik":
        return [kind.root, kind.mid, kind.tip, kind.target].includes(node.id);
      case "parameter_driver":
        return kind.driver === node.id || kind.target === node.id;
      case "weighted_path":
        return (
          kind.chain.includes(node.id) ||
          kind.path.start.influences?.some((entry) => entry.node === node.id) === true ||
          kind.path.segments.some(
            (segment) =>
              (segment.kind === "cubic" &&
                [segment.control1, segment.control2, segment.to].some((point) =>
                  point.influences?.some((entry) => entry.node === node.id),
                )) ||
              segment.to.influences?.some((entry) => entry.node === node.id),
          )
        );
      case "copy_transform":
        return kind.source === node.id || kind.target === node.id;
      case "transform":
        return kind.node === node.id || kind.target === node.id;
      default:
        return kind.node === node.id;
    }
  });
  return used ? "constraint" : undefined;
}

/**
 * The atomic command that removes one safe leaf joint.
 *
 * The document store accepts a removal only as one whole-document revision, so
 * the delete is one undo step. Callers check `deletionRefusal` first, exactly
 * like the standalone server's `delete_node`, and keep the parent selected.
 */
export function deleteNodeCommand(doc: AnimDocument, id: string) {
  return {
    type: "replace_document" as const,
    document: {
      ...doc,
      skeleton: {
        ...doc.skeleton,
        nodes: doc.skeleton.nodes.filter((node) => node.id !== id),
      },
    },
  };
}


/** Chain depth of every node, parents before children. */
export function chainDepth(doc: AnimDocument): Map<string, number> {
  const byId = new Map(doc.skeleton.nodes.map((node) => [node.id, node]));
  const depth = new Map<string, number>();
  const resolve = (node: Node, seen: Set<string>): number => {
    const known = depth.get(node.id);
    if (known !== undefined) return known;
    if (node.parent === null || seen.has(node.id)) {
      depth.set(node.id, 0);
      return 0;
    }
    const parent = byId.get(node.parent);
    if (!parent) {
      depth.set(node.id, 0);
      return 0;
    }
    seen.add(node.id);
    const value = resolve(parent, seen) + 1;
    depth.set(node.id, value);
    return value;
  };
  for (const node of doc.skeleton.nodes) resolve(node, new Set());
  return depth;
}

/** A joint id no node uses yet, derived from the caller's counter. */
export function nextJointId(doc: AnimDocument, start: number): { id: string; next: number } {
  const taken = new Set(doc.skeleton.nodes.map((node) => node.id));
  let i = Math.max(1, Math.floor(start));
  while (taken.has(`joint_${i}`)) i += 1;
  return { id: `joint_${i}`, next: i + 1 };
}

/** Create one joint under `parent`, binding its rest pose where it is drawn. */
export function addNodeCommand(options: {
  id: string;
  name: string;
  parent: string | null;
  local: Transform2d;
  length: number;
  inherit_rotation?: boolean;
  inherit_scale?: boolean;
}): SkeletonCommand {
  return {
    type: "add_node",
    id: options.id,
    name: options.name,
    parent: options.parent,
    local: options.local,
    rest: options.local,
    length: options.length,
    inherit_rotation: options.inherit_rotation ?? true,
    inherit_scale: options.inherit_scale ?? true,
  };
}

/** One joint rewrite, leaving any omitted field untouched. */
export function setNodePoseCommand(options: {
  node: string;
  local?: Transform2d;
  rest?: Transform2d;
  length?: number | null;
  keep_world: boolean;
}): SkeletonCommand {
  const command: SkeletonCommand = {
    type: "set_node_pose",
    node: options.node,
    keep_world: options.keep_world,
  };
  if (options.local) command.local = options.local;
  if (options.rest) command.rest = options.rest;
  // An explicit null clears the length; only an omitted field keeps it.
  if (options.length !== undefined) command.length = options.length;
  return command;
}

/** Mirror scope choices the panel offers. */
export type MirrorScope = "joint" | "subtree" | "rig";

export function mirrorNodesCommand(
  doc: AnimDocument,
  options: { axis: "x" | "y"; scope: MirrorScope; joint: string; rest: "keep" | "local" },
): SkeletonCommand {
  const nodes =
    options.scope === "joint"
      ? [options.joint]
      : options.scope === "subtree"
        ? subtreeNodes(doc, options.joint)
        : [];
  return { type: "mirror_nodes", axis: options.axis, nodes, rest: options.rest };
}

/**
 * Read one transform field of the local transform, in the panel's units.
 *
 * Rotation is shown in degrees, the two shears fall back to zero when the
 * document omits the optional record, and every other channel is direct.
 */
export function fieldValue(local: Transform2d, field: TransformField): number {
  switch (field) {
    case "x":
      return local.translation.x;
    case "y":
      return local.translation.y;
    case "angle":
      return (local.rotation_rad * 180) / Math.PI;
    case "sx":
      return local.scale.x;
    case "sy":
      return local.scale.y;
    case "shx":
      return local.shear?.x ?? 0;
    case "shy":
      return local.shear?.y ?? 0;
  }
}

export type TransformField = "x" | "y" | "angle" | "sx" | "sy" | "shx" | "shy";

/** The editable local-transform fields in display order. */
export const transformFields: readonly TransformField[] = [
  "x",
  "y",
  "angle",
  "sx",
  "sy",
  "shx",
  "shy",
];

/** Rebuild a local transform from the panel's fields. */
export function transformFromFields(values: Record<TransformField, number>): Transform2d {
  return {
    translation: { x: values.x, y: values.y },
    rotation_rad: (values.angle * Math.PI) / 180,
    scale: { x: values.sx, y: values.sy },
    shear:
      values.shx === 0 && values.shy === 0
        ? undefined
        : { x: values.shx, y: values.shy },
  };
}

/** A slot of the selected joint with the parts the active skin places there. */
export function jointSlots(
  doc: AnimDocument,
  bone: string,
  skin: string,
): { slot: string; name: string; parts: { id: string; name: string }[]; current: string | null }[] {
  const group = doc.skins.find((entry) => entry.id === skin) ?? doc.skins[0];
  return doc.slots
    .filter((slot) => slot.bone === bone)
    .map((slot) => ({
      slot: slot.id,
      name: slot.name,
      current: slot.default_attachment,
      parts: (group?.slots.find((entry) => entry.slot === slot.id)?.attachments ?? []).map(
        (attachment) => ({ id: attachment.id, name: attachment.name }),
      ),
    }));
}
