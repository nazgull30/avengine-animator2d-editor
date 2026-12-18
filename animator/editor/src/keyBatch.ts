// Pure, typed multi-key editing model for the Animator studio timeline.
//
// Everything here is `document -> plan` (or `document -> clipboard`): no React,
// bridge, session or WASM state is read or written, so the model is testable
// with plain data. The one non-pure function is `applyKeyBatch`, which forwards
// one already-built plan to `AnimatorSession.batch`, so an edit is exactly one
// revision and one undo step.
//
// Command strategy: a rewrite is "remove every source key, then set every
// destination key" inside one batch. `move_keyframe` fails when the target time
// is occupied, so it cannot express a swap, a range shift over its own keys or a
// destination that another selected key vacates; an atomic remove-then-set can,
// and it keeps each key's exact `time_s`, value and interpolation (including
// custom cubic control points).
//
// Times are never rounded, snapped or clamped: a fractional source time stays
// bit-identical, and a destination that falls outside `0..=clip.duration_s` is
// reported (`out_of_bounds`) instead of being pulled onto the nearest key.

import type {
  Command,
  RemoveKeyframeCommand,
  SetKeyframeCommand,
  TransformChannel,
} from "./session/commands";
import type {
  AnimDocument,
  Clip,
  ClipId,
  Interpolation,
  LayerId,
  NodeId,
  NodeTransformTrack,
  ScalarKey,
  Vec2,
  Vec2Key,
} from "./session/types";

export type { TransformChannel } from "./session/commands";

/** A single transform key addressed by clip, joint, channel and exact time. */
export type TransformKeyRef = {
  clip: ClipId;
  node: NodeId;
  channel: TransformChannel;
  time_s: number;
};

/** Scalar for `rotation`, `{x, y}` for `translation`, `scale` and `shear`. */
export type KeyValue = number | Vec2;

/**
 * Stable selection id for one key. It survives re-sorting, re-rendering and
 * unrelated document edits; only the key's own clip/node/channel/time identity
 * changes it. Random or list-index ids are deliberately not used.
 */
export type KeyId = string;

export type KeyBatchErrorCode =
  | "invalid_argument"
  | "invalid_time"
  | "invalid_factor"
  | "invalid_value"
  | "invalid_interpolation"
  | "invalid_policy"
  | "invalid_key_id"
  | "invalid_revision"
  | "invalid_clipboard"
  | "unknown_clip"
  | "unknown_node"
  | "unknown_mask"
  | "empty_selection"
  | "empty_clipboard"
  | "stale_source"
  | "stale_revision"
  | "key_collision"
  | "duplicate_destination"
  | "out_of_bounds"
  | "masked_node"
  | "locked_node";

export type KeyBatchErrorDetails = {
  clip?: ClipId;
  node?: NodeId;
  nodes?: NodeId[];
  channel?: TransformChannel;
  time_s?: number;
  times?: number[];
  layer?: LayerId;
  layers?: LayerId[];
  mask?: string;
  key?: KeyId;
  keys?: KeyId[];
  revision?: number;
  expected?: number;
  factor?: number;
  field?: string;
};

/** Structured, non-reworded failure raised by every operation in this module. */
export class KeyBatchError extends Error {
  readonly code: KeyBatchErrorCode;
  readonly details: KeyBatchErrorDetails;

  constructor(
    code: KeyBatchErrorCode,
    message: string,
    details: KeyBatchErrorDetails = {},
  ) {
    super(message);
    this.name = "KeyBatchError";
    this.code = code;
    this.details = details;
  }
}

function fail(
  code: KeyBatchErrorCode,
  message: string,
  details: KeyBatchErrorDetails = {},
): never {
  throw new KeyBatchError(code, message, details);
}

const FIELD_SEP = "\u001f";
const CHANNELS: readonly TransformChannel[] = [
  "translation",
  "rotation",
  "scale",
  "shear",
];

// ---------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------

function assertFiniteTime(time_s: number, field = "time_s"): number {
  if (typeof time_s !== "number" || !Number.isFinite(time_s)) {
    fail("invalid_time", `${field} must be a finite number.`, {
      field,
      time_s,
    });
  }
  return time_s;
}

function isChannel(value: unknown): value is TransformChannel {
  return (
    value === "translation" ||
    value === "rotation" ||
    value === "scale" ||
    value === "shear"
  );
}

/**
 * Stable selection id. `String(time_s)` is the shortest representation that
 * round-trips through `Number`, so a fractional time such as `0.1 + 0.2` keeps
 * its exact value across a round trip.
 */
export function keyId(ref: TransformKeyRef): KeyId {
  assertFiniteTime(ref.time_s);
  if (!isChannel(ref.channel)) {
    fail("invalid_argument", `Unknown channel "${ref.channel}".`, {
      channel: ref.channel,
    });
  }
  return [ref.clip, ref.node, ref.channel, String(ref.time_s)].join(FIELD_SEP);
}

/** Inverse of `keyId`; returns null for an id this module did not produce. */
export function parseKeyId(id: KeyId): TransformKeyRef | null {
  if (typeof id !== "string") return null;
  const parts = id.split(FIELD_SEP);
  if (parts.length !== 4) return null;
  const [clip, node, channel, time] = parts;
  if (!clip || !node || !isChannel(channel)) return null;
  if (time.length === 0) return null;
  const time_s = Number(time);
  if (!Number.isFinite(time_s)) return null;
  return { clip, node, channel, time_s };
}

function refFromId(id: KeyId): TransformKeyRef {
  const ref = parseKeyId(id);
  if (!ref) {
    fail("invalid_key_id", `"${id}" is not a transform key id.`, { key: id });
  }
  return ref;
}

/** Canonical order: joint, then channel, then exact time. */
export function compareKeyRefs(a: TransformKeyRef, b: TransformKeyRef): number {
  if (a.node !== b.node) return a.node < b.node ? -1 : 1;
  if (a.channel !== b.channel) return a.channel < b.channel ? -1 : 1;
  if (a.time_s !== b.time_s) return a.time_s < b.time_s ? -1 : 1;
  return 0;
}

export function sameKeyRef(a: TransformKeyRef, b: TransformKeyRef): boolean {
  return (
    a.clip === b.clip &&
    a.node === b.node &&
    a.channel === b.channel &&
    a.time_s === b.time_s
  );
}

// ---------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------

/**
 * Ordered selection set plus the range anchor that `Shift`-click extends from.
 * Ids are canonical and deduped; `anchor` is always a member when non-null.
 */
export type KeySelection = {
  readonly ids: readonly KeyId[];
  readonly anchor: KeyId | null;
};

export const EMPTY_KEY_SELECTION: KeySelection = { ids: [], anchor: null };

/** Build a canonical selection from arbitrary ids; throws on a foreign id. */
export function keySelection(
  ids: readonly KeyId[],
  anchor: KeyId | null = null,
): KeySelection {
  const unique = new Map<string, TransformKeyRef>();
  for (const id of ids) {
    const ref = refFromId(id);
    unique.set(id, ref);
  }
  const sorted = [...unique.entries()]
    .sort((left, right) => compareKeyRefs(left[1], right[1]))
    .map(([id]) => id);
  const next = anchor !== null && unique.has(anchor) ? anchor : null;
  return { ids: sorted, anchor: next };
}

export function isKeySelected(selection: KeySelection, id: KeyId): boolean {
  return selection.ids.includes(id);
}

export function selectionIsEmpty(selection: KeySelection): boolean {
  return selection.ids.length === 0;
}

/**
 * Add or remove one key (a plain click or `Ctrl`/`Cmd`-click). A newly added
 * key becomes the range anchor; removing the anchor clears it.
 */
export function toggleKey(selection: KeySelection, id: KeyId): KeySelection {
  refFromId(id);
  if (selection.ids.includes(id)) {
    return keySelection(
      selection.ids.filter((item) => item !== id),
      selection.anchor === id ? null : selection.anchor,
    );
  }
  return keySelection([...selection.ids, id], id);
}

/** Add, remove or replace whole id lists (lane "select all", marquee result). */
export function selectKeys(
  selection: KeySelection,
  ids: readonly KeyId[],
  mode: "replace" | "add" | "remove" = "replace",
): KeySelection {
  for (const id of ids) refFromId(id);
  const current = new Set(selection.ids);
  if (mode === "replace") {
    return keySelection(ids, ids.length > 0 ? ids[ids.length - 1] : null);
  }
  if (mode === "add") {
    for (const id of ids) current.add(id);
    return keySelection([...current], selection.anchor);
  }
  for (const id of ids) current.delete(id);
  return keySelection(
    [...current],
    selection.anchor !== null && current.has(selection.anchor)
      ? selection.anchor
      : null,
  );
}

/**
 * Range selection over a visible order (one lane's keys or a lane list) from
 * the anchor to `target`, inclusive. `replace` rebuilds the set, `add` unions
 * with it. The anchor is kept so repeated `Shift`-clicks extend from the same
 * key, which is what the source timeline does.
 */
export function rangeKeys(
  selection: KeySelection,
  ordered: readonly KeyId[],
  target: KeyId,
  mode: "replace" | "add" = "replace",
): KeySelection {
  refFromId(target);
  const anchor = selection.anchor;
  if (anchor === null || !ordered.includes(anchor)) {
    if (!ordered.includes(target)) {
      fail("stale_source", `Key "${target}" is not in the visible order.`, {
        key: target,
      });
    }
    return selectKeys(selection, [target], mode);
  }
  const from = ordered.indexOf(anchor);
  const to = ordered.indexOf(target);
  if (from < 0 || to < 0) {
    return selectKeys(selection, [target], mode);
  }
  const start = Math.min(from, to);
  const end = Math.max(from, to);
  const spanned = ordered.slice(start, end + 1);
  const selected = mode === "replace"
    ? keySelection(spanned, anchor)
    : keySelection([...selection.ids, ...spanned], anchor);
  return selected;
}

// ---------------------------------------------------------------------------
// Document access
// ---------------------------------------------------------------------------

function findClip(document: AnimDocument, clip: ClipId): Clip {
  const found = document.clips.find((item) => item.id === clip);
  if (!found) {
    fail("unknown_clip", `Clip "${clip}" does not exist.`, { clip });
  }
  return found;
}

function trackOf(clip: Clip, node: NodeId): NodeTransformTrack | undefined {
  return clip.transform_tracks.find((item) => item.node === node);
}

/**
 * Authored keys of one transform channel. A stored track omits `shear` while
 * it is empty, so every reader goes through this accessor instead of indexing
 * the track directly.
 */
export function channelKeys(
  track: NodeTransformTrack | undefined,
  channel: "rotation",
): readonly ScalarKey[];
export function channelKeys(
  track: NodeTransformTrack | undefined,
  channel: Exclude<TransformChannel, "rotation">,
): readonly Vec2Key[];
export function channelKeys(
  track: NodeTransformTrack | undefined,
  channel: TransformChannel,
): readonly (ScalarKey | Vec2Key)[];
export function channelKeys(
  track: NodeTransformTrack | undefined,
  channel: TransformChannel,
): readonly (ScalarKey | Vec2Key)[] {
  if (!track) return [];
  if (channel === "rotation") return track.rotation;
  if (channel === "translation") return track.translation;
  if (channel === "shear") return track.shear ?? [];
  return track.scale;
}

function laneKeys(
  clip: Clip,
  node: NodeId,
  channel: TransformChannel,
): ScalarKey[] | Vec2Key[] | null {
  const track = trackOf(clip, node);
  if (!track) return null;
  return channelKeys(track, channel) as ScalarKey[] | Vec2Key[];
}

function keyValueOf(key: ScalarKey | Vec2Key, channel: TransformChannel) {
  if (channel === "rotation") return (key as ScalarKey).value;
  return cloneVec2((key as Vec2Key).value);
}

function findKey(
  document: AnimDocument,
  clip: ClipId,
  node: NodeId,
  channel: TransformChannel,
  time_s: number,
): ScalarKey | Vec2Key | null {
  const found = findClip(document, clip);
  const keys = laneKeys(found, node, channel);
  if (!keys) return null;
  for (const key of keys) {
    if (key.time_s === time_s) return key;
  }
  return null;
}

function hasNode(document: AnimDocument, node: NodeId): boolean {
  return document.skeleton.nodes.some((item) => item.id === node);
}

/**
 * Slots bound to the joint whose layer is locked, in document order. A joint
 * with no slot is a pure bone and is never locked by this rule.
 */
function lockedLayersOfNode(
  document: AnimDocument,
  node: NodeId,
): LayerId[] {
  const slots = document.slots.filter((slot) => slot.bone === node);
  if (slots.length === 0) return [];
  const layers: LayerId[] = [];
  for (const slot of slots) {
    const layer = document.layers.find((item) => item.id === slot.layer);
    if (layer) layers.push(layer.id);
  }
  const locked = layers.filter((id) => {
    const layer = document.layers.find((item) => item.id === id);
    return layer !== undefined && layer.locked;
  });
  // Locked only when every layer the joint draws into is locked; a joint that
  // still draws into one unlocked layer stays authorable.
  return locked.length === layers.length && layers.length > 0 ? locked : [];
}

/**
 * Whether a joint's authored keys are protected by the authoring lock, and
 * which layers hold it. Exported so the timeline can disable a locked lane
 * before an edit is attempted.
 */
export function nodeLock(
  document: AnimDocument,
  node: NodeId,
): { locked: boolean; layers: readonly LayerId[] } {
  const layers = lockedLayersOfNode(document, node);
  return { locked: layers.length > 0, layers };
}

/** Whether the clip mask admits this joint, mirroring `poses.maskAllowsNode`. */
export function nodeMaskedByClip(
  document: AnimDocument,
  clip: ClipId,
  node: NodeId,
): boolean {
  const found = findClip(document, clip);
  if (found.mask === null) return false;
  const mask = document.masks.find((item) => item.id === found.mask);
  if (!mask) {
    fail(
      "unknown_mask",
      `Clip "${found.id}" references missing mask "${found.mask}".`,
      { clip: found.id, mask: found.mask },
    );
  }
  return mask.nodes.includes(node) === mask.invert;
}

/** Exact, time-sorted ids of one lane, ready for `rangeKeys`. */
export function laneKeyIds(
  document: AnimDocument,
  input: { clip: ClipId; node: NodeId; channel: TransformChannel },
): KeyId[] {
  const clip = findClip(document, input.clip);
  const keys = laneKeys(clip, input.node, input.channel) ?? [];
  return keys
    .map((key) =>
      keyId({
        clip: clip.id,
        node: input.node,
        channel: input.channel,
        time_s: key.time_s,
      }),
    )
    .sort((left, right) =>
      compareKeyRefs(refFromId(left), refFromId(right)),
    );
}

/** Every transform key of a clip, in canonical order. */
export function clipKeyIds(document: AnimDocument, clip: ClipId): KeyId[] {
  const found = findClip(document, clip);
  const ids: KeyId[] = [];
  for (const track of found.transform_tracks) {
    for (const channel of CHANNELS) {
      for (const key of laneKeys(found, track.node, channel) ?? []) {
        ids.push(
          keyId({ clip: found.id, node: track.node, channel, time_s: key.time_s }),
        );
      }
    }
  }
  return ids.sort((left, right) =>
    compareKeyRefs(refFromId(left), refFromId(right)),
  );
}

/**
 * Resolve ids to live key references. A key that no longer exists in the clip
 * is a stale selection: the edit refuses instead of silently editing nothing.
 */
export function resolveKeyRefs(
  document: AnimDocument,
  input: { clip: ClipId; ids: readonly KeyId[] },
): TransformKeyRef[] {
  const clip = findClip(document, input.clip);
  const refs: TransformKeyRef[] = [];
  const seen = new Set<string>();
  for (const id of input.ids) {
    const ref = refFromId(id);
    if (ref.clip !== clip.id) {
      fail(
        "stale_source",
        `Key "${id}" belongs to clip "${ref.clip}", not "${clip.id}".`,
        { clip: clip.id, key: id },
      );
    }
    if (!hasNode(document, ref.node)) {
      fail("stale_source", `Node "${ref.node}" no longer exists.`, {
        clip: clip.id,
        node: ref.node,
        key: id,
      });
    }
    if (!findKey(document, clip.id, ref.node, ref.channel, ref.time_s)) {
      fail(
        "stale_source",
        `Key "${id}" no longer exists at ${ref.time_s}s.`,
        { clip: clip.id, node: ref.node, channel: ref.channel, time_s: ref.time_s, key: id },
      );
    }
    const stamp = keyId(ref);
    if (seen.has(stamp)) continue;
    seen.add(stamp);
    refs.push(ref);
  }
  refs.sort(compareKeyRefs);
  return refs;
}

// ---------------------------------------------------------------------------
// Values and interpolation
// ---------------------------------------------------------------------------

function cloneVec2(value: Vec2): Vec2 {
  return { x: value.x, y: value.y };
}

function cloneInterpolation(interpolation: Interpolation): Interpolation {
  if (interpolation.mode === "cubic_bezier") {
    return {
      mode: "cubic_bezier",
      control1: cloneVec2(interpolation.control1),
      control2: cloneVec2(interpolation.control2),
    };
  }
  return { mode: interpolation.mode };
}

function assertInterpolation(
  interpolation: Interpolation,
  where: string,
): Interpolation {
  if (!interpolation || typeof interpolation !== "object") {
    fail("invalid_interpolation", `${where} needs an interpolation.`, {
      field: "interpolation",
    });
  }
  if (interpolation.mode === "stepped" || interpolation.mode === "linear") {
    return { mode: interpolation.mode };
  }
  if (interpolation.mode !== "cubic_bezier") {
    fail(
      "invalid_interpolation",
      `${where} has unknown interpolation mode "${String(
        (interpolation as { mode?: unknown }).mode,
      )}".`,
      { field: "interpolation" },
    );
  }
  for (const [name, point] of [
    ["control1", interpolation.control1],
    ["control2", interpolation.control2],
  ] as const) {
    if (
      !point ||
      typeof point.x !== "number" ||
      typeof point.y !== "number" ||
      !Number.isFinite(point.x) ||
      !Number.isFinite(point.y)
    ) {
      fail(
        "invalid_interpolation",
        `${where} has a non-finite cubic ${name}.`,
        { field: "interpolation" },
      );
    }
  }
  return cloneInterpolation(interpolation);
}

function assertValue(
  value: KeyValue,
  channel: TransformChannel,
  where: string,
): KeyValue {
  if (channel === "rotation") {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      fail("invalid_value", `${where} needs a finite scalar rotation.`, {
        channel,
        field: "value",
      });
    }
    return value;
  }
  const vec = value as Vec2 | null;
  if (
    !vec ||
    typeof vec !== "object" ||
    typeof vec.x !== "number" ||
    typeof vec.y !== "number" ||
    !Number.isFinite(vec.x) ||
    !Number.isFinite(vec.y)
  ) {
    fail(
      "invalid_value",
      `${where} needs a finite {x, y} for ${channel}.`,
      { channel, field: "value" },
    );
  }
  return cloneVec2(vec);
}

// ---------------------------------------------------------------------------
// Clipboard
// ---------------------------------------------------------------------------

/**
 * One copied key. `offset_s` is relative to the earliest copied key, so pasting
 * aligns the earliest key with the playhead and keeps the copied spacing and
 * relative timing exactly.
 */
export type ClipboardKey = {
  node: NodeId;
  channel: TransformChannel;
  offset_s: number;
  value: KeyValue;
  interpolation: Interpolation;
};

/** Immutable snapshot: later document edits never change a stored clipboard. */
export type KeyClipboard = {
  readonly keys: readonly ClipboardKey[];
  /** Clip the keys were copied from; paste targets the clip the caller passes. */
  readonly source_clip: ClipId | null;
};

export const EMPTY_KEY_CLIPBOARD: KeyClipboard = {
  keys: [],
  source_clip: null,
};

export function clipboardIsEmpty(clipboard: KeyClipboard): boolean {
  return clipboard.keys.length === 0;
}

/**
 * Snapshot the selected keys (values, interpolation, exact relative times).
 * The result is a deep copy: mutating the document afterwards does not leak
 * into the clipboard, and pasting twice is identical.
 */
export function copyKeys(
  document: AnimDocument,
  input: { clip: ClipId; ids: readonly KeyId[] },
): KeyClipboard {
  const clip = findClip(document, input.clip);
  const refs = resolveKeyRefs(document, { clip: clip.id, ids: input.ids });
  if (refs.length === 0) {
    fail("empty_clipboard", "Copy needs at least one selected key.", {
      clip: clip.id,
    });
  }
  let earliest = refs[0].time_s;
  for (const ref of refs) {
    if (ref.time_s < earliest) earliest = ref.time_s;
  }
  const keys: ClipboardKey[] = refs.map((ref) => {
    const key = findKey(document, ref.clip, ref.node, ref.channel, ref.time_s);
    if (!key) {
      fail("stale_source", `Key at ${ref.time_s}s disappeared during copy.`, {
        clip: ref.clip,
        node: ref.node,
        channel: ref.channel,
        time_s: ref.time_s,
      });
    }
    return {
      node: ref.node,
      channel: ref.channel,
      offset_s: ref.time_s - earliest,
      value: keyValueOf(key as ScalarKey | Vec2Key, ref.channel),
      interpolation: cloneInterpolation(
        (key as ScalarKey | Vec2Key).interpolation,
      ),
    };
  });
  keys.sort((left, right) => {
    if (left.node !== right.node) return left.node < right.node ? -1 : 1;
    if (left.channel !== right.channel) {
      return left.channel < right.channel ? -1 : 1;
    }
    if (left.offset_s !== right.offset_s) {
      return left.offset_s < right.offset_s ? -1 : 1;
    }
    return 0;
  });
  return { keys, source_clip: clip.id };
}

// ---------------------------------------------------------------------------
// Plans
// ---------------------------------------------------------------------------

/**
 * How a rewrite treats keys it did not select.
 *
 * - `collision: "reject"` (default) refuses to overwrite an untouched key at a
 *   destination time; `"replace"` overwrites it on purpose.
 * - `maskedNodes` / `lockedNodes`: `"reject"` (default) or `"skip"` nodes the
 *   clip mask excludes or the authoring lock protects.
 *
 * Bounds and duplicate destinations are never policy: an edit that would leave
 * the clip or stack two keys on one time fails instead of clamping or dropping.
 */
export type KeyEditPolicy = {
  collision: "reject" | "replace";
  maskedNodes: "reject" | "skip";
  lockedNodes: "reject" | "skip";
};

export const DEFAULT_KEY_EDIT_POLICY: KeyEditPolicy = {
  collision: "reject",
  maskedNodes: "reject",
  lockedNodes: "reject",
};

export type KeyPlanKind = "paste" | "move" | "rescale" | "delete";

export type KeySkipReason = "masked_node" | "locked_node";

export type KeySkip = { ref: TransformKeyRef; reason: KeySkipReason };

/**
 * One atomic edit, ready for `AnimatorSession.batch`. `commands` holds every
 * remove followed by every set, so the caller applies it as one revision and
 * one undo step.
 */
export type KeyBatchPlan = {
  kind: KeyPlanKind;
  clip: ClipId;
  /** Revision the plan was built from; keep it and it cannot be stale. */
  source_revision: number;
  commands: Command[];
  removed: TransformKeyRef[];
  written: TransformKeyRef[];
  /** Sources and destinations an explicit skip policy left alone. */
  skipped: KeySkip[];
  /** Untouched keys a `collision: "replace"` destination overwrote. */
  replaced: TransformKeyRef[];
};

export function planIsEmpty(plan: KeyBatchPlan): boolean {
  return plan.commands.length === 0;
}

/** One key move: source removed, destination set with the same value. */
type KeyEdit = {
  source: TransformKeyRef | null;
  destination: TransformKeyRef | null;
  value: KeyValue | null;
  interpolation: Interpolation | null;
};

function assertRevision(revision: number): number {
  if (
    typeof revision !== "number" ||
    !Number.isFinite(revision) ||
    revision < 0 ||
    !Number.isInteger(revision)
  ) {
    fail("invalid_revision", `revision must be a non-negative integer.`, {
      revision,
      field: "revision",
    });
  }
  return revision;
}

function normalizePolicy(input?: Partial<KeyEditPolicy>): KeyEditPolicy {
  const policy: KeyEditPolicy = { ...DEFAULT_KEY_EDIT_POLICY, ...input };
  if (policy.collision !== "reject" && policy.collision !== "replace") {
    fail("invalid_policy", `Unknown collision policy "${policy.collision}".`, {
      field: "collision",
    });
  }
  for (const field of ["maskedNodes", "lockedNodes"] as const) {
    if (policy[field] !== "reject" && policy[field] !== "skip") {
      fail("invalid_policy", `Unknown ${field} policy "${policy[field]}".`, {
        field,
      });
    }
  }
  return policy;
}

function laneIdOf(node: NodeId, channel: TransformChannel): string {
  return `${node}${FIELD_SEP}${channel}`;
}

function removeCommand(ref: TransformKeyRef): RemoveKeyframeCommand {
  return {
    type: "remove_keyframe",
    clip: ref.clip,
    node: ref.node,
    channel: ref.channel,
    time_s: ref.time_s,
  };
}

function setCommand(
  ref: TransformKeyRef,
  value: KeyValue,
  interpolation: Interpolation,
): SetKeyframeCommand {
  if (ref.channel === "rotation") {
    return {
      type: "set_keyframe",
      clip: ref.clip,
      node: ref.node,
      channel: "rotation",
      time_s: ref.time_s,
      value: value as number,
      interpolation,
    };
  }
  const channel = ref.channel;
  return {
    type: "set_keyframe",
    clip: ref.clip,
    node: ref.node,
    channel,
    time_s: ref.time_s,
    value: value as Vec2,
    interpolation,
  };
}

/**
 * Shared plan builder: validates the clip, revision, every source and
 * destination, the locked/masked policy, bounds, duplicate destinations and
 * collisions with untouched keys, then emits removes-then-sets.
 */
function buildPlan(
  document: AnimDocument,
  options: {
    kind: KeyPlanKind;
    clip: ClipId;
    revision: number;
    policy: Partial<KeyEditPolicy> | undefined;
    edits: readonly KeyEdit[];
  },
): KeyBatchPlan {
  const clip = findClip(document, options.clip);
  const revision = assertRevision(options.revision);
  const policy = normalizePolicy(options.policy);
  const skipped: KeySkip[] = [];
  const kept: KeyEdit[] = [];

  for (const edit of options.edits) {
    if (edit.source !== null) {
      const source = edit.source;
      if (source.clip !== clip.id) {
        fail(
          "stale_source",
          `Key source clip "${source.clip}" is not "${clip.id}".`,
          { clip: clip.id, node: source.node, time_s: source.time_s },
        );
      }
      if (!findKey(document, clip.id, source.node, source.channel, source.time_s)) {
        fail(
          "stale_source",
          `Key ${source.node} ${source.channel} at ${source.time_s}s no longer exists.`,
          {
            clip: clip.id,
            node: source.node,
            channel: source.channel,
            time_s: source.time_s,
          },
        );
      }
    }
    if (edit.destination !== null) {
      const destination = edit.destination;
      if (destination.clip !== clip.id) {
        fail(
          "stale_source",
          `Key destination clip "${destination.clip}" is not "${clip.id}".`,
          { clip: clip.id, node: destination.node, time_s: destination.time_s },
        );
      }
      if (!hasNode(document, destination.node)) {
        fail("unknown_node", `Node "${destination.node}" does not exist.`, {
          clip: clip.id,
          node: destination.node,
        });
      }
      if (edit.value === null || edit.interpolation === null) {
        fail(
          "invalid_argument",
          "A destination key needs a value and an interpolation.",
          { clip: clip.id, node: destination.node },
        );
      }
    }

    const nodes = [
      edit.source?.node ?? null,
      edit.destination?.node ?? null,
    ].filter((node): node is NodeId => node !== null);
    const reference = (edit.source ?? edit.destination) as TransformKeyRef;

    const maskedNode = nodes.find((node) =>
      nodeMaskedByClip(document, clip.id, node),
    );
    if (maskedNode !== undefined) {
      if (policy.maskedNodes === "skip") {
        skipped.push({ ref: reference, reason: "masked_node" });
        continue;
      }
      fail(
        "masked_node",
        `Clip "${clip.id}" mask excludes node "${maskedNode}".`,
        {
          clip: clip.id,
          node: maskedNode,
          nodes: [...new Set(nodes)],
          mask: clip.mask ?? undefined,
        },
      );
    }

    const lockedNode = nodes.find(
      (node) => nodeLock(document, node).locked,
    );
    if (lockedNode !== undefined) {
      const { layers } = nodeLock(document, lockedNode);
      if (policy.lockedNodes === "skip") {
        skipped.push({ ref: reference, reason: "locked_node" });
        continue;
      }
      fail(
        "locked_node",
        `Node "${lockedNode}" draws only into locked layer(s): ${layers.join(", ")}.`,
        {
          clip: clip.id,
          node: lockedNode,
          nodes: [...new Set(nodes)],
          layers: [...layers],
        },
      );
    }

    // A destination equal to its own source would remove and re-set the same
    // key with the same value: leave it in place instead.
    if (
      edit.source !== null &&
      edit.destination !== null &&
      sameKeyRef(edit.source, edit.destination)
    ) {
      continue;
    }
    kept.push(edit);
  }

  if (kept.length === 0) {
    return {
      kind: options.kind,
      clip: clip.id,
      source_revision: revision,
      commands: [],
      removed: [],
      written: [],
      skipped,
      replaced: [],
    };
  }

  // Occupancy of every touched lane, minus the keys this plan removes.
  const lanes = new Map<
    string,
    { node: NodeId; channel: TransformChannel; times: Set<number> }
  >();
  const laneFor = (ref: TransformKeyRef) => {
    const id = laneIdOf(ref.node, ref.channel);
    const existing = lanes.get(id);
    if (existing) return existing;
    const times = new Set<number>(
      (laneKeys(clip, ref.node, ref.channel) ?? []).map((key) => key.time_s),
    );
    const lane = { node: ref.node, channel: ref.channel, times };
    lanes.set(id, lane);
    return lane;
  };

  for (const edit of kept) {
    if (edit.source) laneFor(edit.source);
    if (edit.destination) laneFor(edit.destination);
  }
  for (const edit of kept) {
    if (edit.source) laneFor(edit.source).times.delete(edit.source.time_s);
  }

  const destinations = new Set<string>();
  const replaced: TransformKeyRef[] = [];
  for (const edit of kept) {
    const destination = edit.destination;
    if (!destination) continue;
    assertFiniteTime(destination.time_s);
    if (destination.time_s < 0 || destination.time_s > clip.duration_s) {
      fail(
        "out_of_bounds",
        `Key ${destination.node} ${destination.channel} would land at ${destination.time_s}s, outside 0..=${clip.duration_s}.`,
        {
          clip: clip.id,
          node: destination.node,
          channel: destination.channel,
          time_s: destination.time_s,
        },
      );
    }
    const lane = laneFor(destination);
    const stamp = `${laneIdOf(lane.node, lane.channel)}${FIELD_SEP}${String(
      destination.time_s,
    )}`;
    if (destinations.has(stamp)) {
      fail(
        "duplicate_destination",
        `Two selected keys would land on ${lane.node} ${lane.channel} at ${destination.time_s}s.`,
        {
          clip: clip.id,
          node: lane.node,
          channel: lane.channel,
          time_s: destination.time_s,
        },
      );
    }
    destinations.add(stamp);
    if (lane.times.has(destination.time_s)) {
      if (policy.collision !== "replace") {
        fail(
          "key_collision",
          `An untouched key already occupies ${lane.node} ${lane.channel} at ${destination.time_s}s.`,
          {
            clip: clip.id,
            node: lane.node,
            channel: lane.channel,
            time_s: destination.time_s,
          },
        );
      }
      replaced.push({
        clip: clip.id,
        node: lane.node,
        channel: lane.channel,
        time_s: destination.time_s,
      });
    }
  }

  const removed = kept
    .map((edit) => edit.source)
    .filter((ref): ref is TransformKeyRef => ref !== null)
    .sort(compareKeyRefs);
  const writes = kept
    .filter(
      (edit): edit is KeyEdit & {
        destination: TransformKeyRef;
        value: KeyValue;
        interpolation: Interpolation;
      } => edit.destination !== null,
    )
    .sort((left, right) =>
      compareKeyRefs(left.destination, right.destination),
    );

  const commands: Command[] = [
    ...removed.map(removeCommand),
    ...writes.map((edit) =>
      setCommand(edit.destination, edit.value, edit.interpolation),
    ),
  ];

  return {
    kind: options.kind,
    clip: clip.id,
    source_revision: revision,
    commands,
    removed,
    written: writes.map((edit) => edit.destination),
    skipped,
    replaced,
  };
}

function assertClipHasRange(clip: Clip): number {
  if (!Number.isFinite(clip.duration_s) || clip.duration_s < 0) {
    fail(
      "invalid_argument",
      `Clip "${clip.id}" has an invalid duration ${clip.duration_s}.`,
      { clip: clip.id },
    );
  }
  return clip.duration_s;
}

function sortedRefs(refs: readonly TransformKeyRef[]): TransformKeyRef[] {
  return [...refs].sort(compareKeyRefs);
}

/** Minimum exact `time_s` over the refs; the caller guarantees a non-empty list. */
function earliestTimeOf(refs: readonly TransformKeyRef[]): number {
  let earliest = refs[0].time_s;
  for (const ref of refs) {
    if (ref.time_s < earliest) earliest = ref.time_s;
  }
  return earliest;
}

function assertIdsAreLive(
  document: AnimDocument,
  clip: ClipId,
  ids: readonly KeyId[],
): TransformKeyRef[] {
  if (ids.length === 0) {
    fail("empty_selection", "No keys are selected.", { clip });
  }
  return sortedRefs(resolveKeyRefs(document, { clip, ids }));
}

/** Delete the selected keys (removes only; nothing else is touched). */
export function planDeleteKeys(
  document: AnimDocument,
  input: {
    clip: ClipId;
    revision: number;
    ids: readonly KeyId[];
    policy?: Partial<KeyEditPolicy>;
  },
): KeyBatchPlan {
  const refs = assertIdsAreLive(document, input.clip, input.ids);
  return buildPlan(document, {
    kind: "delete",
    clip: input.clip,
    revision: input.revision,
    policy: input.policy,
    edits: refs.map((ref) => ({
      source: ref,
      destination: null,
      value: null,
      interpolation: null,
    })),
  });
}

/**
 * Move every selected key by the same offset (arrow drag, nudge, ripple-free
 * group shift). Values, interpolation and relative timing are preserved.
 * A zero offset is a no-op plan.
 */
export function planMoveKeys(
  document: AnimDocument,
  input: {
    clip: ClipId;
    revision: number;
    ids: readonly KeyId[];
    delta_s: number;
    policy?: Partial<KeyEditPolicy>;
  },
): KeyBatchPlan {
  const refs = assertIdsAreLive(document, input.clip, input.ids);
  const delta = assertFiniteTime(input.delta_s, "delta_s");
  if (delta === 0) {
    return buildPlan(document, {
      kind: "move",
      clip: input.clip,
      revision: input.revision,
      policy: input.policy,
      edits: [],
    });
  }
  return buildPlan(document, {
    kind: "move",
    clip: input.clip,
    revision: input.revision,
    policy: input.policy,
    edits: refs.map((ref) => ({
      source: ref,
      destination: {
        clip: ref.clip,
        node: ref.node,
        channel: ref.channel,
        time_s: ref.time_s + delta,
      },
      value: readValue(document, ref),
      interpolation: readInterpolation(document, ref),
    })),
  });
}

function readValue(document: AnimDocument, ref: TransformKeyRef): KeyValue {
  const key = findKey(document, ref.clip, ref.node, ref.channel, ref.time_s);
  if (!key) {
    fail("stale_source", `Key at ${ref.time_s}s disappeared.`, {
      clip: ref.clip,
      node: ref.node,
      channel: ref.channel,
      time_s: ref.time_s,
    });
  }
  return keyValueOf(key as ScalarKey | Vec2Key, ref.channel);
}

function readInterpolation(
  document: AnimDocument,
  ref: TransformKeyRef,
): Interpolation {
  const key = findKey(document, ref.clip, ref.node, ref.channel, ref.time_s);
  if (!key) {
    fail("stale_source", `Key at ${ref.time_s}s disappeared.`, {
      clip: ref.clip,
      node: ref.node,
      channel: ref.channel,
      time_s: ref.time_s,
    });
  }
  return cloneInterpolation((key as ScalarKey | Vec2Key).interpolation);
}

/**
 * Move the whole selection so its earliest key sits exactly on `to_s`, keeping
 * every other selected key at its own distance from that first key. Values and
 * interpolation stay as they were, and the plan is one batch, so a snap that
 * aligns a key with an audio marker is one undo step. A destination another key
 * claims, a locked key and a time outside the clip all reject the plan instead
 * of clamping it.
 */
export function planSnapKeys(
  document: AnimDocument,
  input: {
    clip: ClipId;
    revision: number;
    ids: readonly KeyId[];
    to_s: number;
    policy?: Partial<KeyEditPolicy>;
  },
): KeyBatchPlan {
  const refs = assertIdsAreLive(document, input.clip, input.ids);
  const to_s = assertFiniteTime(input.to_s, "to_s");
  const anchor = refs.reduce((earliest, ref) => Math.min(earliest, ref.time_s), Infinity);
  if (anchor === to_s) {
    return buildPlan(document, {
      kind: "move",
      clip: input.clip,
      revision: input.revision,
      policy: input.policy,
      edits: [],
    });
  }
  return buildPlan(document, {
    kind: "move",
    clip: input.clip,
    revision: input.revision,
    policy: input.policy,
    edits: refs.map((ref) => ({
      source: ref,
      destination: {
        clip: ref.clip,
        node: ref.node,
        channel: ref.channel,
        // The anchor lands on the exact target; the rest keep their spacing.
        time_s: ref.time_s === anchor ? to_s : to_s + (ref.time_s - anchor),
      },
      value: readValue(document, ref),
      interpolation: readInterpolation(document, ref),
    })),
  });
}

/**
 * Scale the selected keys' timing about the earliest selected time (or an
 * explicit anchor). The default anchor is the minimum `time_s` over the
 * selection, independent of joint and channel order. `factor` multiplies every
 * distance from the anchor, so the earliest key stays put and the group's inner
 * spacing changes proportionally.
 */
export function planRescaleKeys(
  document: AnimDocument,
  input: {
    clip: ClipId;
    revision: number;
    ids: readonly KeyId[];
    factor: number;
    anchor_s?: number;
    policy?: Partial<KeyEditPolicy>;
  },
): KeyBatchPlan {
  const refs = assertIdsAreLive(document, input.clip, input.ids);
  if (
    typeof input.factor !== "number" ||
    !Number.isFinite(input.factor) ||
    input.factor <= 0
  ) {
    fail("invalid_factor", "factor must be a finite number greater than 0.", {
      factor: input.factor,
      field: "factor",
    });
  }
  // `refs` is canonically ordered by joint, then channel, then time, so
  // `refs[0]` is not the earliest selected key unless the selection starts on
  // the first joint. The default anchor is the minimum time over the selection.
  const anchor =
    input.anchor_s === undefined
      ? earliestTimeOf(refs)
      : assertFiniteTime(input.anchor_s, "anchor_s");
  if (input.factor === 1) {
    return buildPlan(document, {
      kind: "rescale",
      clip: input.clip,
      revision: input.revision,
      policy: input.policy,
      edits: [],
    });
  }
  assertClipHasRange(findClip(document, input.clip));
  return buildPlan(document, {
    kind: "rescale",
    clip: input.clip,
    revision: input.revision,
    policy: input.policy,
    edits: refs.map((ref) => ({
      source: ref,
      destination: {
        clip: ref.clip,
        node: ref.node,
        channel: ref.channel,
        time_s: anchor + (ref.time_s - anchor) * input.factor,
      },
      value: readValue(document, ref),
      interpolation: readInterpolation(document, ref),
    })),
  });
}

/**
 * Paste a clipboard snapshot aligned to the playhead: the earliest copied key
 * lands exactly on `playhead_s` and every other key keeps its copied offset.
 * Pasting onto other joints/channels or another clip is allowed when the nodes
 * exist there.
 */
export function planPasteKeys(
  document: AnimDocument,
  input: {
    clip: ClipId;
    revision: number;
    clipboard: KeyClipboard;
    playhead_s: number;
    policy?: Partial<KeyEditPolicy>;
  },
): KeyBatchPlan {
  const clip = findClip(document, input.clip);
  assertClipHasRange(clip);
  const playhead = assertFiniteTime(input.playhead_s, "playhead_s");
  if (input.clipboard.keys.length === 0) {
    fail("empty_clipboard", "Clipboard is empty.", { clip: clip.id });
  }
  const edits: KeyEdit[] = input.clipboard.keys.map((key) => {
    if (!isChannel(key.channel)) {
      fail("invalid_clipboard", `Clipboard key has unknown channel.`, {
        clip: clip.id,
        field: "channel",
      });
    }
    assertFiniteTime(key.offset_s, "offset_s");
    return {
      source: null,
      destination: {
        clip: clip.id,
        node: key.node,
        channel: key.channel,
        time_s: playhead + key.offset_s,
      },
      value: assertValue(key.value, key.channel, "Clipboard key"),
      interpolation: assertInterpolation(
        key.interpolation,
        "Clipboard key",
      ),
    };
  });
  return buildPlan(document, {
    kind: "paste",
    clip: clip.id,
    revision: input.revision,
    policy: input.policy,
    edits,
  });
}

// ---------------------------------------------------------------------------
// Application
// ---------------------------------------------------------------------------

/**
 * The slice of `AnimatorSession` this module needs. `AnimatorSession` satisfies
 * it structurally, so no adapter is required in the editor.
 */
export type KeyBatchTarget = {
  batch(baseRevision: number, commands: Command[]): number;
};

/**
 * Apply one plan as exactly one revision and one undo step. An empty plan never
 * touches the store: it returns `baseRevision` unchanged instead of opening a
 * pointless revision. A base revision other than the plan's source revision is
 * refused before anything is applied, so a plan built from a stale snapshot can
 * not silently rewrite newer keys.
 */
export function applyKeyBatch(
  target: KeyBatchTarget,
  plan: KeyBatchPlan,
  baseRevision: number = plan.source_revision,
): number {
  assertRevision(baseRevision);
  if (baseRevision !== plan.source_revision) {
    fail(
      "stale_revision",
      `Plan was built from revision ${plan.source_revision}, not ${baseRevision}.`,
      {
        revision: baseRevision,
        expected: plan.source_revision,
        clip: plan.clip,
      },
    );
  }
  if (plan.commands.length === 0) return baseRevision;
  return target.batch(baseRevision, plan.commands);
}

/** Convenience: the ids a plan wrote, in canonical order (post-edit selection). */
export function writtenKeyIds(plan: KeyBatchPlan): KeyId[] {
  return plan.written.map((ref) => keyId(ref));
}
