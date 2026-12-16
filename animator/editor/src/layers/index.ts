// Pure, typed document operations for the schema v1 layer and mask arrays
// (`document.layers`, `document.masks`) and the mask slots they are assigned
// from. No UI, session, bridge, storage or renderer state is touched here: every
// successful operation returns a new AnimDocument that the caller applies as
// exactly one `{ type: "replace_document", document }` command against the
// current revision.
//
// Reference rules that this module preserves instead of re-implementing:
// - `document.layers` order is the primary draw sort key in the runtime sampler
//   (layer position, then slot draw_order, then slot position), so reordering
//   the array is a visible change and never a cosmetic one.
// - `Layer.visible` gates every slot of the layer; `Layer.locked` is
//   authoring-only and has no sampling effect.
// - A mask allows a node or slot when membership differs from `invert`
//   (`member !== invert`), for both layer and clip masks.
// - Full document validation (id grammar, uniqueness, reference resolution,
//   slot ownership) stays in the schema validator behind the session; these
//   operations only refuse the edits they can prove wrong before returning.

import type { ReplaceDocumentCommand } from "../session/commands";
import type {
  AnimDocument,
  Clip,
  ClipId,
  Layer,
  LayerId,
  Mask,
  MaskId,
  NodeId,
  SlotId,
} from "../session/types";

export type LayerOpsErrorCode =
  | "invalid_argument"
  | "invalid_id"
  | "invalid_name"
  | "invalid_index"
  | "unknown_layer"
  | "unknown_mask"
  | "unknown_clip"
  | "unknown_node"
  | "unknown_slot"
  | "duplicate_layer_id"
  | "duplicate_layer_name"
  | "duplicate_mask_id"
  | "duplicate_mask_name"
  | "duplicate_member"
  | "layer_locked"
  | "layer_in_use"
  | "mask_in_use";

export type LayerOpsErrorDetails = {
  layer?: LayerId;
  mask?: MaskId;
  clip?: ClipId;
  name?: string;
  node?: NodeId;
  slot?: SlotId;
  nodes?: NodeId[];
  slots?: SlotId[];
  index?: number;
  count?: number;
};

/** Failure raised before any document is returned; the input stays untouched. */
export class LayerOpsError extends Error {
  readonly code: LayerOpsErrorCode;
  readonly details: LayerOpsErrorDetails;

  constructor(
    code: LayerOpsErrorCode,
    message: string,
    details: LayerOpsErrorDetails = {},
  ) {
    super(message);
    this.name = "LayerOpsError";
    this.code = code;
    this.details = details;
  }
}

export type CreateLayerInput = {
  /** Display name; trimmed and required to be non-empty. */
  name: string;
  /** Explicit id. Derived from `name` when omitted. Must be unused. */
  id?: LayerId;
  /** Sampling visibility; defaults to true. */
  visible?: boolean;
  /** Authoring lock; defaults to false. */
  locked?: boolean;
  /** Existing mask to assign from the start; defaults to null. */
  mask?: MaskId | null;
};

export type RenameLayerInput = {
  layer: LayerId;
  name: string;
};

export type ReorderLayerInput = {
  layer: LayerId;
  /** Final zero-based position in `document.layers`; 0 draws first. */
  index: number;
};

export type SetLayerVisibleInput = {
  layer: LayerId;
  visible: boolean;
};

export type SetLayerLockedInput = {
  layer: LayerId;
  locked: boolean;
};

export type AssignLayerMaskInput = {
  layer: LayerId;
  /** Existing mask id, or null to clear the assignment. */
  mask: MaskId | null;
};

export type RemoveLayerInput = {
  layer: LayerId;
};

export type CreateMaskInput = {
  /** Display name; trimmed and required to be non-empty. */
  name: string;
  /** Explicit id. Derived from `name` when omitted. Must be unused. */
  id?: MaskId;
  /** Explicit node membership in caller order; defaults to empty. */
  nodes?: readonly NodeId[];
  /** Explicit slot membership in caller order; defaults to empty. */
  slots?: readonly SlotId[];
  /** Inverts the membership test; defaults to false. */
  invert?: boolean;
};

export type EditMaskInput = {
  mask: MaskId;
  /** Rename; omitted keeps the current name. */
  name?: string;
  /** Replace the whole node membership; omitted keeps the current list. */
  nodes?: readonly NodeId[];
  /** Replace the whole slot membership; omitted keeps the current list. */
  slots?: readonly SlotId[];
  /** Replace the inversion flag; omitted keeps the current value. */
  invert?: boolean;
};

export type AssignClipMaskInput = {
  clip: ClipId;
  /** Existing mask id, or null to clear the clip mask. */
  mask: MaskId | null;
};

export type RemoveMaskInput = {
  mask: MaskId;
};

const MAX_ID_LEN = 128;
const ID_PATTERN = /^[A-Za-z_][A-Za-z0-9_.:-]{0,127}$/;

function fail(
  code: LayerOpsErrorCode,
  message: string,
  details: LayerOpsErrorDetails = {},
): never {
  throw new LayerOpsError(code, message, details);
}

function assertId(id: string, what: string): void {
  if (typeof id !== "string" || !ID_PATTERN.test(id)) {
    fail("invalid_id", `${what} "${id}" is not a valid animator id (${ID_PATTERN}).`);
  }
}

function normalizedName(
  name: string,
  what: string,
  details: LayerOpsErrorDetails,
): string {
  if (typeof name !== "string") {
    fail("invalid_name", `${what} name must be a string.`, details);
  }
  const trimmed = name.trim();
  if (trimmed.length === 0) {
    fail("invalid_name", `${what} name must not be blank.`, details);
  }
  return trimmed;
}

function deriveId(
  prefix: string,
  name: string,
  used: Set<string>,
  code: "duplicate_layer_id" | "duplicate_mask_id",
): string {
  const normalized = name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9_.:-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.:]+|[-.:]+$/g, "");
  let base = normalized.length === 0 ? prefix : `${prefix}-${normalized}`;
  base = base.slice(0, MAX_ID_LEN);
  if (!ID_PATTERN.test(base)) {
    base = prefix;
  }
  if (!used.has(base)) return base;
  for (let suffix = 2; suffix < 10_000; suffix += 1) {
    const tail = `-${suffix}`;
    const candidate = base.slice(0, MAX_ID_LEN - tail.length) + tail;
    if (!used.has(candidate)) return candidate;
  }
  return fail(code, `Could not derive a unique ${prefix} id from "${name}".`, {
    name,
  });
}

function findLayer(document: AnimDocument, layerId: LayerId): Layer {
  const layer = document.layers.find((item) => item.id === layerId);
  if (!layer) {
    fail("unknown_layer", `Layer "${layerId}" does not exist.`, {
      layer: layerId,
    });
  }
  return layer;
}

function findMask(document: AnimDocument, maskId: MaskId): Mask {
  const mask = document.masks.find((item) => item.id === maskId);
  if (!mask) {
    fail("unknown_mask", `Mask "${maskId}" does not exist.`, {
      mask: maskId,
    });
  }
  return mask;
}

function findClip(document: AnimDocument, clipId: ClipId): Clip {
  const clip = document.clips.find((item) => item.id === clipId);
  if (!clip) {
    fail("unknown_clip", `Clip "${clipId}" does not exist.`, { clip: clipId });
  }
  return clip;
}

/** Reject any edit that would rewrite a locked layer's own properties. */
function assertUnlocked(layer: Layer, action: string): void {
  if (layer.locked) {
    fail("layer_locked", `Layer "${layer.id}" is locked; ${action} is refused.`, {
      layer: layer.id,
    });
  }
}

function lockedLayerOfSlot(
  document: AnimDocument,
  slotId: SlotId,
): Layer | null {
  const slot = document.slots.find((item) => item.id === slotId);
  if (!slot) return null;
  const layer = document.layers.find((item) => item.id === slot.layer);
  return layer && layer.locked ? layer : null;
}

function assertSlot(document: AnimDocument, slotId: SlotId): void {
  if (!document.slots.some((item) => item.id === slotId)) {
    fail("unknown_slot", `Slot "${slotId}" does not exist.`, { slot: slotId });
  }
}

function assertNode(document: AnimDocument, nodeId: NodeId): void {
  if (!document.skeleton.nodes.some((item) => item.id === nodeId)) {
    fail("unknown_node", `Node "${nodeId}" does not exist in the rig.`, {
      node: nodeId,
    });
  }
}

function uniqueNodes(
  document: AnimDocument,
  nodes: readonly NodeId[] | undefined,
): NodeId[] {
  if (nodes === undefined) return [];
  if (!Array.isArray(nodes)) {
    fail("invalid_argument", "Mask node membership must be an array.");
  }
  const result: NodeId[] = [];
  const seen = new Set<NodeId>();
  for (const node of nodes) {
    assertId(node, "Node id");
    assertNode(document, node);
    if (seen.has(node)) {
      fail("duplicate_member", `Node "${node}" is selected more than once.`, {
        node,
      });
    }
    seen.add(node);
    result.push(node);
  }
  return result;
}

function uniqueSlots(
  document: AnimDocument,
  slots: readonly SlotId[] | undefined,
): SlotId[] {
  if (slots === undefined) return [];
  if (!Array.isArray(slots)) {
    fail("invalid_argument", "Mask slot membership must be an array.");
  }
  const result: SlotId[] = [];
  const seen = new Set<SlotId>();
  for (const slot of slots) {
    assertId(slot, "Slot id");
    assertSlot(document, slot);
    if (seen.has(slot)) {
      fail("duplicate_member", `Slot "${slot}" is selected more than once.`, {
        slot,
      });
    }
    seen.add(slot);
    result.push(slot);
  }
  return result;
}

/**
 * A mask's slot membership decides which slots render on an assigned layer, so
 * changing membership of a locked layer's slots would edit that layer from
 * outside. Both the removed and the added membership are checked.
 */
function assertSlotMembershipUnlocked(
  document: AnimDocument,
  slots: readonly SlotId[],
): void {
  for (const slot of slots) {
    const locked = lockedLayerOfSlot(document, slot);
    if (locked) {
      fail(
        "layer_locked",
        `Slot "${slot}" belongs to locked layer "${locked.id}"; mask slot membership changes are refused.`,
        { layer: locked.id, slot },
      );
    }
  }
}

function assertMaskTarget(
  document: AnimDocument,
  mask: MaskId | null,
): MaskId | null {
  if (mask === null) return null;
  assertId(mask, "Mask id");
  findMask(document, mask);
  return mask;
}

/** Create a layer appended at the end of `document.layers`. */
export function createLayer(
  document: AnimDocument,
  input: CreateLayerInput,
): AnimDocument {
  const name = normalizedName(input.name, "Layer", {});
  const used = new Set(document.layers.map((layer) => layer.id));
  let id: LayerId;
  if (input.id !== undefined) {
    assertId(input.id, "Layer id");
    if (used.has(input.id)) {
      fail("duplicate_layer_id", `Layer id "${input.id}" is already used.`, {
        layer: input.id,
      });
    }
    id = input.id;
  } else {
    id = deriveId("layer", name, used, "duplicate_layer_id");
  }
  const mask = input.mask === undefined ? null : assertMaskTarget(document, input.mask);
  const layer: Layer = {
    id,
    name,
    visible: input.visible ?? true,
    locked: input.locked ?? false,
    mask,
  };
  return { ...document, layers: [...document.layers, layer] };
}

/** Rename a layer without changing its id, order or assignments. */
export function renameLayer(
  document: AnimDocument,
  input: RenameLayerInput,
): AnimDocument {
  const layer = findLayer(document, input.layer);
  const name = normalizedName(input.name, "Layer", { layer: input.layer });
  assertUnlocked(layer, "rename");
  const collision = document.layers.find(
    (item) => item.id !== layer.id && item.name === name,
  );
  if (collision) {
    fail(
      "duplicate_layer_name",
      `Layer name "${name}" is already used by layer "${collision.id}".`,
      { layer: input.layer, name },
    );
  }
  if (layer.name === name) return document;
  return {
    ...document,
    layers: document.layers.map((item) =>
      item.id === layer.id ? { ...item, name } : item,
    ),
  };
}

/**
 * Move a layer to a final position in `document.layers`. Order is the primary
 * draw sort key in the sampler, so this changes rendering, not only the list.
 */
export function reorderLayer(
  document: AnimDocument,
  input: ReorderLayerInput,
): AnimDocument {
  const layer = findLayer(document, input.layer);
  const count = document.layers.length;
  if (
    !Number.isInteger(input.index) ||
    input.index < 0 ||
    input.index > count - 1
  ) {
    fail(
      "invalid_index",
      `Layer position must be an integer in 0..${count - 1}.`,
      { layer: input.layer, index: input.index, count },
    );
  }
  assertUnlocked(layer, "reorder");
  const from = document.layers.findIndex((item) => item.id === layer.id);
  if (from === input.index) return document;
  const next = document.layers.filter((item) => item.id !== layer.id);
  next.splice(input.index, 0, layer);
  return { ...document, layers: next };
}

/** Set sampling visibility for every slot of the layer. */
export function setLayerVisible(
  document: AnimDocument,
  input: SetLayerVisibleInput,
): AnimDocument {
  const layer = findLayer(document, input.layer);
  if (typeof input.visible !== "boolean") {
    fail("invalid_argument", "Layer visibility must be a boolean.", {
      layer: input.layer,
    });
  }
  assertUnlocked(layer, "visibility changes");
  if (layer.visible === input.visible) return document;
  return {
    ...document,
    layers: document.layers.map((item) =>
      item.id === layer.id ? { ...item, visible: input.visible } : item,
    ),
  };
}

/**
 * Set the authoring lock. Unlocking is always allowed, otherwise a locked layer
 * could never be edited again. Locking has no sampling effect.
 */
export function setLayerLocked(
  document: AnimDocument,
  input: SetLayerLockedInput,
): AnimDocument {
  const layer = findLayer(document, input.layer);
  if (typeof input.locked !== "boolean") {
    fail("invalid_argument", "Layer lock must be a boolean.", {
      layer: input.layer,
    });
  }
  if (layer.locked === input.locked) return document;
  return {
    ...document,
    layers: document.layers.map((item) =>
      item.id === layer.id ? { ...item, locked: input.locked } : item,
    ),
  };
}

/** Assign or clear the layer mask that filters which slots render. */
export function assignLayerMask(
  document: AnimDocument,
  input: AssignLayerMaskInput,
): AnimDocument {
  const layer = findLayer(document, input.layer);
  assertUnlocked(layer, "mask assignment");
  const mask = assertMaskTarget(document, input.mask);
  if (layer.mask === mask) return document;
  return {
    ...document,
    layers: document.layers.map((item) =>
      item.id === layer.id ? { ...item, mask } : item,
    ),
  };
}

/**
 * Remove an empty, unreferenced layer. A layer is referenced by every slot that
 * names it as `slot.layer`; those slots must be moved or removed first, because
 * deleting the layer under them would leave a dangling slot layer.
 */
export function removeLayer(
  document: AnimDocument,
  input: RemoveLayerInput,
): AnimDocument {
  const layer = findLayer(document, input.layer);
  assertUnlocked(layer, "removal");
  const holders = document.slots
    .filter((slot) => slot.layer === layer.id)
    .map((slot) => slot.id);
  if (holders.length > 0) {
    fail(
      "layer_in_use",
      `Layer "${layer.id}" still owns ${holders.length} slot(s): ${holders.join(", ")}.`,
      { layer: layer.id, slots: holders, count: holders.length },
    );
  }
  return {
    ...document,
    layers: document.layers.filter((item) => item.id !== layer.id),
  };
}

/** Create a named mask with explicit node and slot membership. */
export function createMask(
  document: AnimDocument,
  input: CreateMaskInput,
): AnimDocument {
  const name = normalizedName(input.name, "Mask", {});
  const used = new Set(document.masks.map((mask) => mask.id));
  let id: MaskId;
  if (input.id !== undefined) {
    assertId(input.id, "Mask id");
    if (used.has(input.id)) {
      fail("duplicate_mask_id", `Mask id "${input.id}" is already used.`, {
        mask: input.id,
      });
    }
    id = input.id;
  } else {
    id = deriveId("mask", name, used, "duplicate_mask_id");
  }
  const nodes = uniqueNodes(document, input.nodes);
  const slots = uniqueSlots(document, input.slots);
  assertSlotMembershipUnlocked(document, slots);
  const mask: Mask = {
    id,
    name,
    nodes,
    slots,
    invert: input.invert ?? false,
  };
  return { ...document, masks: [...document.masks, mask] };
}

/** Edit a named mask's name, membership and inversion. */
export function editMask(
  document: AnimDocument,
  input: EditMaskInput,
): AnimDocument {
  const mask = findMask(document, input.mask);
  const next: Mask = { ...mask, nodes: [...mask.nodes], slots: [...mask.slots] };
  let changed = false;

  if (input.name !== undefined) {
    const name = normalizedName(input.name, "Mask", { mask: input.mask });
    const collision = document.masks.find(
      (item) => item.id !== mask.id && item.name === name,
    );
    if (collision) {
      fail(
        "duplicate_mask_name",
        `Mask name "${name}" is already used by mask "${collision.id}".`,
        { mask: input.mask, name },
      );
    }
    if (next.name !== name) {
      next.name = name;
      changed = true;
    }
  }

  if (input.nodes !== undefined) {
    const nodes = uniqueNodes(document, input.nodes);
    if (nodes.join(",") !== next.nodes.join(",")) {
      next.nodes = nodes;
      changed = true;
    }
  }

  if (input.slots !== undefined) {
    const slots = uniqueSlots(document, input.slots);
    assertSlotMembershipUnlocked(document, [...next.slots, ...slots]);
    if (slots.join(",") !== next.slots.join(",")) {
      next.slots = slots;
      changed = true;
    }
  }

  if (input.invert !== undefined) {
    if (typeof input.invert !== "boolean") {
      fail("invalid_argument", "Mask inversion must be a boolean.", {
        mask: input.mask,
      });
    }
    if (next.invert !== input.invert) {
      next.invert = input.invert;
      changed = true;
    }
  }

  if (!changed) return document;
  return {
    ...document,
    masks: document.masks.map((item) => (item.id === mask.id ? next : item)),
  };
}

/** Assign or clear the clip mask that filters a clip's node tracks. */
export function assignClipMask(
  document: AnimDocument,
  input: AssignClipMaskInput,
): AnimDocument {
  const clip = findClip(document, input.clip);
  const mask = assertMaskTarget(document, input.mask);
  if (clip.mask === mask) return document;
  return {
    ...document,
    clips: document.clips.map((item) =>
      item.id === clip.id ? { ...item, mask } : item,
    ),
  };
}

/**
 * Remove a mask that no layer and no clip references. The caller clears an
 * assignment with `assignLayerMask`/`assignClipMask` first; removing a
 * referenced mask is refused rather than silently clearing those references.
 */
export function removeMask(
  document: AnimDocument,
  input: RemoveMaskInput,
): AnimDocument {
  const mask = findMask(document, input.mask);
  const layer = document.layers.find((item) => item.mask === mask.id);
  if (layer) {
    fail(
      "mask_in_use",
      `Mask "${mask.id}" is assigned to layer "${layer.id}"; clear the assignment first.`,
      { mask: mask.id, layer: layer.id },
    );
  }
  const clip = document.clips.find((item) => item.mask === mask.id);
  if (clip) {
    fail(
      "mask_in_use",
      `Mask "${mask.id}" is assigned to clip "${clip.id}"; clear the assignment first.`,
      { mask: mask.id, clip: clip.id },
    );
  }
  return {
    ...document,
    masks: document.masks.filter((item) => item.id !== mask.id),
  };
}

/** Canonical single-edit command for any layer or mask operation result. */
export function layerDocumentCommand(document: AnimDocument): ReplaceDocumentCommand {
  return { type: "replace_document", document };
}
