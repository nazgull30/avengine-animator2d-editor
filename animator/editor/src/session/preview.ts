// Propose a command batch against a throwaway copy of the live document.
//
// `animator_apply { preview: true }` answers with a bounded diff instead of a
// revision change. The proposal runs against a second WebAssembly store loaded
// from the live snapshot, so it passes through the same Rust deserializer,
// revision check and atomic batch commit as a real write: this module adds no
// second copy of the command rules. The live store is only read, so the
// document, its revision, the UI and both history stacks stay where they were.
//
// The diff itself is a pure function of two plain JSON values and is a port of
// `animator/mcp/preview.mjs`; the Node parity test keeps the two byte-identical.
//
// Alignment: an array of objects whose items all carry a unique scalar `id`,
// `node` or `time_s` is matched by that key, so a path stays stable while a
// track gains or loses an entry
// (`/clips/wave/transform_tracks/pelvis/rotation/0.25/value`). Every other
// array is compared positionally by index.
//
// Bounds: at most `max_changes` changes are collected, one rendered value is
// cut at `max_value_chars`, traversal stops after `max_nodes` visited pairs or
// at `max_depth`, and `change_count` keeps counting what was seen. `truncated`
// reports that a bound was hit.

import type { AnimDocument } from "./types";

/** Diff bounds applied when a caller does not override them. */
export const PREVIEW_LIMITS = Object.freeze({
  max_changes: 32,
  max_value_chars: 120,
  max_nodes: 20000,
  max_depth: 16,
});

export type PreviewLimits = {
  max_changes: number;
  max_value_chars: number;
  max_nodes: number;
  max_depth: number;
};

export type PreviewChange = {
  path: string;
  change: "added" | "removed" | "changed";
  before?: string;
  after?: string;
  detail?: "coarse";
};

export type PreviewDiff = {
  changes: PreviewChange[];
  change_count: number;
  truncated: boolean;
};

/** The subset of one WASM `Animator` a preview needs. */
export type PreviewBackend = {
  revision(): number;
  snapshot_json(): string;
  load_json(text: string): string;
  apply_command_json(text: string): string;
  sample_json(text: string): string;
  free(): void;
};

export type PreviewFailure = {
  ok: false;
  revision: number;
  error: { code: string; message: string; [key: string]: unknown };
};

export type PreviewSuccess = {
  ok: true;
  revision: number;
  next_revision: number;
  preview: true;
  change_count: number;
  truncated: boolean;
  changed_node_ids: string[];
  clips: CompareClip[];
  changes: PreviewChange[];
};

export type PreviewEnvelope = PreviewSuccess | PreviewFailure;

export type PreviewRequest = {
  /** Creates one throwaway store; only a preview ever uses it. */
  create: () => PreviewBackend;
  /** The live store. It is read, never written. */
  live: PreviewBackend;
  base_revision: number;
  command: unknown;
};

/** Document fields that give an array item a stable address, in priority order. */
const ALIGN_FIELDS = ["id", "node", "time_s"] as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Escape one JSON Pointer segment (RFC 6901). */
function pointerSegment(value: string): string {
  return value.replace(/~/g, "~0").replace(/\//g, "~1");
}

/** Render one changed value as bounded JSON text. */
function render(value: unknown, maxChars: number): string {
  const text = JSON.stringify(value);
  const json = typeof text === "string" ? text : String(value);
  const chars = [...json];
  if (chars.length <= maxChars) return json;
  return `${chars.slice(0, Math.max(0, maxChars - 3)).join("")}...`;
}

/**
 * Whether two values are equal by value, without walking a budget.
 *
 * Used when a diff bound stops the walk, so the remaining subtree is still
 * compared as one value instead of being skipped.
 */
function sameSubtree(first: unknown, second: unknown): boolean {
  if (Object.is(first, second)) return true;
  if (first === null || second === null) return false;
  if (typeof first !== "object" || typeof second !== "object") return false;
  if (Array.isArray(first) !== Array.isArray(second)) return false;
  if (Array.isArray(first)) {
    const other = second as unknown[];
    if (first.length !== other.length) return false;
    return first.every((entry, index) => sameSubtree(entry, other[index]));
  }
  const left = first as Record<string, unknown>;
  const right = second as Record<string, unknown>;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  return keys.every((key) => Object.hasOwn(right, key) && sameSubtree(left[key], right[key]));
}

/** The address value of one array item, or `null` when it is not addressable. */
function addressOf(item: unknown, field: string): string | null {
  if (!isPlainObject(item) || !Object.hasOwn(item, field)) return null;
  const value = item[field];
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return String(value);
  return null;
}

/** Every address of one side, or `null` when this field cannot address the array. */
function addressesOf(items: unknown[], field: string): string[] | null {
  const seen = new Set<string>();
  const order: string[] = [];
  for (const item of items) {
    const address = addressOf(item, field);
    if (address === null || seen.has(address)) return null;
    seen.add(address);
    order.push(address);
  }
  return order;
}

type Alignment =
  | { mode: "key"; field: string; before: string[]; after: string[] }
  | { mode: "index" };

/** Choose how two arrays are compared. */
function alignment(before: unknown[], after: unknown[]): Alignment {
  for (const field of ALIGN_FIELDS) {
    const beforeKeys = addressesOf(before, field);
    if (beforeKeys === null) continue;
    const afterKeys = addressesOf(after, field);
    if (afterKeys === null) continue;
    return { mode: "key", field, before: beforeKeys, after: afterKeys };
  }
  return { mode: "index" };
}

/** Describe the difference between two documents, bounded. */
export function diffDocuments(
  before: unknown,
  after: unknown,
  limits: Partial<PreviewLimits> = {},
): PreviewDiff {
  const options: PreviewLimits = { ...PREVIEW_LIMITS, ...limits };
  const changes: PreviewChange[] = [];
  let changeCount = 0;
  let visited = 0;
  let truncated = false;

  function record(
    path: string,
    change: PreviewChange["change"],
    beforeValue: unknown,
    afterValue: unknown,
  ): void {
    changeCount += 1;
    if (changes.length >= options.max_changes) {
      truncated = true;
      return;
    }
    const entry: PreviewChange = { path, change };
    if (change !== "added") entry.before = render(beforeValue, options.max_value_chars);
    if (change !== "removed") entry.after = render(afterValue, options.max_value_chars);
    changes.push(entry);
  }

  /** Record one difference whose inner detail a bound left unexamined. */
  function recordCoarse(path: string, beforeValue: unknown, afterValue: unknown): void {
    record(path, "changed", beforeValue, afterValue);
    const entry = changes[changes.length - 1];
    if (entry !== undefined && entry.path === path) entry.detail = "coarse";
  }

  /** Visit one pair; `path` is the JSON Pointer of the value being compared. */
  function visit(
    beforeValue: unknown,
    afterValue: unknown,
    path: string,
    depth: number,
  ): void {
    visited += 1;
    if (visited > options.max_nodes) {
      // A bound, not a difference. The remaining subtree is compared as one
      // value, so a large document still reports the difference a stopped scan
      // would otherwise hide, at coarse detail.
      truncated = true;
      if (!sameSubtree(beforeValue, afterValue)) {
        recordCoarse(path, beforeValue, afterValue);
      }
      return;
    }

    if (Object.is(beforeValue, afterValue)) return;
    if (beforeValue === null || afterValue === null) {
      record(path, "changed", beforeValue, afterValue);
      return;
    }
    const beforeKind = typeof beforeValue;
    const afterKind = typeof afterValue;
    if (beforeKind !== "object" || afterKind !== "object") {
      record(path, "changed", beforeValue, afterValue);
      return;
    }
    if (Array.isArray(beforeValue) !== Array.isArray(afterValue)) {
      record(path, "changed", beforeValue, afterValue);
      return;
    }
    if (depth >= options.max_depth) {
      // The same bound rule as the node budget: the subtree is left unexamined
      // at path detail but its equality is still checked and reported coarsely.
      truncated = true;
      if (beforeKind === "object" && !sameSubtree(beforeValue, afterValue)) {
        recordCoarse(path, beforeValue, afterValue);
      }
      return;
    }

    if (Array.isArray(beforeValue)) {
      visitArray(beforeValue, afterValue as unknown[], path, depth);
      return;
    }
    visitObject(
      beforeValue as Record<string, unknown>,
      afterValue as Record<string, unknown>,
      path,
      depth,
    );
  }

  function visitObject(
    beforeValue: Record<string, unknown>,
    afterValue: Record<string, unknown>,
    path: string,
    depth: number,
  ): void {
    for (const key of Object.keys(beforeValue)) {
      const childPath = `${path}/${pointerSegment(key)}`;
      if (!Object.hasOwn(afterValue, key)) {
        record(childPath, "removed", beforeValue[key], undefined);
        continue;
      }
      visit(beforeValue[key], afterValue[key], childPath, depth + 1);
    }
    for (const key of Object.keys(afterValue)) {
      if (Object.hasOwn(beforeValue, key)) continue;
      record(`${path}/${pointerSegment(key)}`, "added", undefined, afterValue[key]);
    }
  }

  function visitArray(
    beforeValue: unknown[],
    afterValue: unknown[],
    path: string,
    depth: number,
  ): void {
    const plan = alignment(beforeValue, afterValue);
    if (plan.mode === "index") {
      const shared = Math.min(beforeValue.length, afterValue.length);
      for (let index = 0; index < shared; index += 1) {
        visit(beforeValue[index], afterValue[index], `${path}/${index}`, depth + 1);
      }
      for (let index = shared; index < beforeValue.length; index += 1) {
        record(`${path}/${index}`, "removed", beforeValue[index], undefined);
      }
      for (let index = shared; index < afterValue.length; index += 1) {
        record(`${path}/${index}`, "added", undefined, afterValue[index]);
      }
      return;
    }
    const afterByKey = new Map<string, unknown>();
    afterValue.forEach((item, index) => afterByKey.set(plan.after[index], item));
    const beforeKeys = new Set(plan.before);
    for (let index = 0; index < beforeValue.length; index += 1) {
      const key = plan.before[index];
      const childPath = `${path}/${pointerSegment(key)}`;
      if (!afterByKey.has(key)) {
        record(childPath, "removed", beforeValue[index], undefined);
        continue;
      }
      visit(beforeValue[index], afterByKey.get(key), childPath, depth + 1);
    }
    for (let index = 0; index < afterValue.length; index += 1) {
      const key = plan.after[index];
      if (beforeKeys.has(key)) continue;
      record(`${path}/${pointerSegment(key)}`, "added", undefined, afterValue[index]);
    }
  }

  visit(before, after, "", 0);
  return { changes, change_count: changeCount, truncated };
}

/** Summary bounds applied when a caller does not override them. */
export const COMPARE_LIMITS = Object.freeze({
  max_node_ids: 32,
  max_clips: 16,
  max_clip_nodes: 32,
  max_clip_channels: 8,
  max_clip_details: 8,
});

export type CompareLimits = {
  max_node_ids: number;
  max_clips: number;
  max_clip_nodes: number;
  max_clip_channels: number;
  max_clip_details: number;
};

export type CompareClip = {
  clip: string;
  first_time_s: number | null;
  last_time_s: number | null;
  change_count: number;
  channels: string[];
  node_ids: string[];
  detail: number[];
};

export type CompareSummary = {
  changed_node_ids: string[];
  clips: CompareClip[];
  truncated: boolean;
};

/** Decode one JSON Pointer segment (RFC 6901). */
function pointerValue(segment: string): string {
  return segment.replace(/~1/g, "/").replace(/~0/g, "~");
}

/** One finite time from a pointer segment, or `null`. */
function timeValue(segment: string | undefined): number | null {
  if (segment === undefined || segment === "") return null;
  const value = Number(segment);
  return Number.isFinite(value) ? value : null;
}

/** Bounded channel label of one changed path inside a clip. */
function channelOf(segments: string[]): string {
  const kind = segments[2];
  if (kind === "transform_tracks") {
    const channel = segments[4];
    return ["translation", "rotation", "scale", "shear"].includes(channel)
      ? `transform:${channel}`
      : "transform";
  }
  if (kind === "attachment_tracks") return "attachment";
  if (kind === "draw_order_tracks") return "draw_order";
  if (kind === "influence_tracks") return "influence";
  if (kind === "mesh_deform_tracks") return "mesh_deform";
  if (kind === "events") return "events";
  return "clip";
}

/**
 * Summarise a bounded document diff by changed node ids and affected clip time
 * ranges. It is a port of `summarizeDocumentDiff` in `animator/mcp/preview.mjs`.
 * A clip that changed without a timestamped key reports `null` times.
 */
export function summarizeDocumentDiff(
  diff: PreviewDiff,
  limits: Partial<CompareLimits> = {},
): CompareSummary {
  const options: CompareLimits = { ...COMPARE_LIMITS, ...limits };
  const nodeIds: string[] = [];
  const nodeSeen = new Set<string>();
  const clips = new Map<string, {
    clip: string;
    first: number | null;
    last: number | null;
    count: number;
    nodes: string[];
    nodeSeen: Set<string>;
    channels: string[];
    channelSeen: Set<string>;
    detail: number[];
  }>();

  let truncated = diff.truncated === true;

  const addNode = (id: string): void => {
    if (nodeSeen.has(id)) return;
    if (nodeIds.length >= options.max_node_ids) {
      truncated = true;
      return;
    }
    nodeSeen.add(id);
    nodeIds.push(id);
  };

  const clipAt = (clip: string) => {
    const existing = clips.get(clip);
    if (existing !== undefined) return existing;
    if (clips.size >= options.max_clips) {
      truncated = true;
      return null;
    }
    const summary = {
      clip,
      first: null as number | null,
      last: null as number | null,
      count: 0,
      nodes: [] as string[],
      nodeSeen: new Set<string>(),
      channels: [] as string[],
      channelSeen: new Set<string>(),
      detail: [] as number[],
    };

    clips.set(clip, summary);
    return summary;
  };

  for (const [index, change] of diff.changes.entries()) {
    const segments = change.path.split("/").slice(1).map(pointerValue);
    if (segments[0] === "skeleton" && segments[1] === "nodes" && segments[2]) addNode(segments[2]);
    if (segments[0] === "poses" && segments[2] === "nodes" && segments[3]) addNode(segments[3]);
    if (segments[0] !== "clips" || !segments[1]) continue;
    const summary = clipAt(segments[1]);
    if (summary === null) continue;
    summary.count += 1;
    if (summary.detail.length < options.max_clip_details) {
      summary.detail.push(index);
    } else {
      truncated = true;
    }
    const channel = channelOf(segments);
    if (!summary.channelSeen.has(channel)) {
      if (summary.channels.length >= options.max_clip_channels) {
        truncated = true;
      } else {
        summary.channelSeen.add(channel);
        summary.channels.push(channel);
      }
    }

    let node: string | null = null;
    let time: number | null = null;
    if (segments[2] === "transform_tracks" && segments[3]) {
      node = segments[3];
      time = timeValue(segments[5]);
    } else if (segments[2] === "influence_tracks") {
      time = timeValue(segments[5]);
    } else if (segments[2] === "mesh_deform_tracks") {
      time = timeValue(segments[5]);
    } else if (segments[2] === "attachment_tracks" || segments[2] === "draw_order_tracks") {
      time = timeValue(segments[5]);
    } else if (segments[2] === "events") {
      time = timeValue(segments[3]);
    }

    if (node !== null) {
      addNode(node);
      if (!summary.nodeSeen.has(node)) {
        if (summary.nodes.length >= options.max_clip_nodes) {
          truncated = true;
        } else {
          summary.nodeSeen.add(node);
          summary.nodes.push(node);
        }
      }
    }
    if (time !== null) {
      if (summary.first === null || time < summary.first) summary.first = time;
      if (summary.last === null || time > summary.last) summary.last = time;
    }
  }

  return {
    changed_node_ids: nodeIds,
    clips: [...clips.values()].map((summary) => ({
      clip: summary.clip,
      first_time_s: summary.first,
      last_time_s: summary.last,
      change_count: summary.count,
      channels: summary.channels,
      node_ids: summary.nodes,
      detail: summary.detail,
    })),
    truncated,
  };
}

/** Recursively order object keys, so both sides of a diff render canonically. */
export function sortedValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => sortedValue(item));
  if (!isPlainObject(value)) return value;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(value).sort()) sorted[key] = sortedValue(value[key]);
  return sorted;
}

type ParsedEnvelope = {
  ok?: unknown;
  revision?: unknown;
  document?: unknown;
  sample?: unknown;
  error?: unknown;
};

function parseEnvelope(text: string): ParsedEnvelope | null {
  try {
    const value: unknown = JSON.parse(text);
    return isPlainObject(value) ? (value as ParsedEnvelope) : null;
  } catch {
    return null;
  }
}

function failure(revision: number, code: string, message: string): PreviewFailure {
  return { ok: false, revision, error: { code, message } };
}

/** One value a variant comparison can sample at a requested time. */
export type VariantSample = {
  time_s?: unknown;
  nodes?: unknown;
  slots?: unknown;
};

/** A two-proposal sampled comparison request. */
export type VariantRequest = {
  create: () => PreviewBackend;
  live: PreviewBackend;
  base_revision: number;
  variants: unknown[][];
  sample: {
    clip: string | null;
    pose: string | null;
    skin: string;
    times_s: number[];
    nodes: string[] | null;
  };
};

/** Bounds applied to a two-variant sampled comparison. */
export const VARIANT_LIMITS = Object.freeze({
  max_times: 16,
  max_nodes: 32,
  max_slots: 16,
  max_field_differences: 64,
});

export type VariantLimits = {
  max_times: number;
  max_nodes: number;
  max_slots: number;
  max_field_differences: number;
};

export type VariantField = {
  field: string;
  original: unknown;
  first: unknown;
  second: unknown;
};

export type VariantNodeDifference = {
  node: string;
  world_changed: boolean;
  fields: VariantField[];
};

export type VariantSlotDifference = {
  slot: string;
  fields: VariantField[];
};

export type VariantSampleComparison = {
  nodes: VariantNodeDifference[];
  slots: VariantSlotDifference[];
  difference_count: number;
  truncated: boolean;
};

export type VariantSampleTime = {
  time_s: number | null;
  difference_count: number;
  truncated: boolean;
  nodes: VariantNodeDifference[];
  slots: VariantSlotDifference[];
};

export type VariantSamples = {
  times: VariantSampleTime[];
  difference_count: number;
  truncated: boolean;
};

export type VariantComparison = {
  index: number;
  next_revision: number;
  change_count: number;
  truncated: boolean;
  changed_node_ids: string[];
  clips: CompareClip[];
};

export type VariantPreviewSuccess = {
  ok: true;
  revision: number;
  preview: true;
  variants: VariantComparison[];
  sample: {
    clip: string | null;
    pose: string | null;
    skin: string;
    times_s: number[];
    times: VariantSampleTime[];
    difference_count: number;
    truncated: boolean;
  };
};

export type VariantPreviewFailure = {
  ok: false;
  revision: number;
  variant?: number;
  error: PreviewFailure["error"];
};

export type VariantPreviewEnvelope = VariantPreviewSuccess | VariantPreviewFailure;

/** Local channel fields compared on every sampled node, in a fixed order. */
const NODE_FIELDS = [
  "rotation_rad",
  "scale.x",
  "scale.y",
  "shear.x",
  "shear.y",
  "translation.x",
  "translation.y",
] as const;

/** Effective slot state fields compared on every sampled slot. */
const SLOT_FIELDS = ["attachment_id", "blend_mode", "draw_order", "tint", "visible"] as const;

/** World matrix fields, compared as one flag rather than as six numbers. */
const WORLD_FIELDS = ["m11", "m12", "m21", "m22", "tx", "ty"] as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Local channel values of one sampled node, keyed like `NODE_FIELDS`. */
function nodeChannels(node: unknown): Record<(typeof NODE_FIELDS)[number], unknown> {
  const local = isRecord(node) && isRecord(node.local) ? node.local : {};
  const translation = isRecord(local.translation) ? local.translation : {};
  const scale = isRecord(local.scale) ? local.scale : {};
  const shear = isRecord(local.shear) ? local.shear : {};
  return {
    rotation_rad: local.rotation_rad,
    "scale.x": scale.x,
    "scale.y": scale.y,
    "shear.x": shear.x,
    "shear.y": shear.y,
    "translation.x": translation.x,
    "translation.y": translation.y,
  };
}

/** Effective state of one sampled slot, keyed like `SLOT_FIELDS`. */
function slotChannels(slot: unknown): Record<(typeof SLOT_FIELDS)[number], unknown> {
  const value = isRecord(slot) ? slot : {};
  return {
    attachment_id: value.attachment_id ?? null,
    blend_mode: value.blend_mode ?? "normal",
    draw_order: value.draw_order ?? null,
    tint: isRecord(value.tint) ? JSON.stringify(value.tint) : null,
    visible: value.visible ?? null,
  };
}

/** Whether two channel values are the same scalar, `null` included. */
const sameValue = (left: unknown, right: unknown): boolean =>
  Object.is(left ?? null, right ?? null);

/** Whether the two proposals' world matrices differ. */
function worldChanged(first: unknown, second: unknown): boolean {
  const world = (node: unknown): unknown[] => {
    const values = isRecord(node) && isRecord(node.world) ? node.world : {};
    return WORLD_FIELDS.map((name) => values[name] ?? null);
  };
  const left = world(first);
  const right = world(second);
  return WORLD_FIELDS.some((_, index) => !Object.is(left[index], right[index]));
}

/**
 * Compare one sampled time across the original document and two proposals.
 *
 * A port of `compareSample` in `animator/mcp/preview.mjs`: only channels where
 * the proposals disagree are listed, each carrying the original value, and a
 * child moved through an edited ancestor reports `world_changed` without
 * fields.
 */
export function compareSample(
  original: VariantSample | undefined,
  first: VariantSample | undefined,
  second: VariantSample | undefined,
  limits: Partial<VariantLimits> & { nodes?: string[] | null } = {},
): VariantSampleComparison {
  const options = { ...VARIANT_LIMITS, ...limits };
  const nodes: VariantNodeDifference[] = [];
  const slots: VariantSlotDifference[] = [];
  let differenceCount = 0;
  let listed = 0;
  let truncated = false;

  const recordField = (field: string, values: unknown[]): VariantField | null => {
    differenceCount += 1;
    if (listed >= options.max_field_differences) {
      truncated = true;
      return null;
    }
    listed += 1;
    return {
      field,
      original: values[0] ?? null,
      first: values[1] ?? null,
      second: values[2] ?? null,
    };
  };

  const byId = (sample: VariantSample | undefined, key: "nodes" | "slots"): Map<string, unknown> => {
    const map = new Map<string, unknown>();
    const items = Array.isArray(sample?.[key]) ? (sample[key] as unknown[]) : [];
    for (const item of items) {
      const id = isRecord(item) && typeof item.id === "string" ? item.id : null;
      if (id !== null) map.set(id, item);
    }
    return map;
  };
  const originalNodes = byId(original, "nodes");
  const firstNodes = byId(first, "nodes");
  const secondNodes = byId(second, "nodes");
  const nodeIds: string[] = [];
  const seenNodes = new Set<string>();
  for (const id of [...originalNodes.keys(), ...firstNodes.keys(), ...secondNodes.keys()]) {
    if (seenNodes.has(id)) continue;
    seenNodes.add(id);
    nodeIds.push(id);
  }
  const selected =
    Array.isArray(options.nodes) && options.nodes.length > 0
      ? nodeIds.filter((id) => options.nodes?.includes(id))
      : nodeIds;

  for (const id of selected.slice(0, options.max_nodes)) {
    const base = nodeChannels(originalNodes.get(id));
    const left = nodeChannels(firstNodes.get(id));
    const right = nodeChannels(secondNodes.get(id));
    const fields: VariantField[] = [];
    for (const field of NODE_FIELDS) {
      const values = [base[field], left[field], right[field]];
      if (sameValue(values[1], values[2])) continue;
      const entry = recordField(field, values);
      if (entry !== null) fields.push(entry);
    }
    const moved = worldChanged(firstNodes.get(id), secondNodes.get(id));
    if (fields.length > 0 || moved) nodes.push({ node: id, world_changed: moved, fields });
  }
  if (selected.length > options.max_nodes) truncated = true;

  const originalSlots = byId(original, "slots");
  const firstSlots = byId(first, "slots");
  const secondSlots = byId(second, "slots");
  const slotIds: string[] = [];
  const seenSlots = new Set<string>();
  for (const id of [...originalSlots.keys(), ...firstSlots.keys(), ...secondSlots.keys()]) {
    if (seenSlots.has(id)) continue;
    seenSlots.add(id);
    slotIds.push(id);
  }

  for (const id of slotIds.slice(0, options.max_slots)) {
    const base = slotChannels(originalSlots.get(id));
    const left = slotChannels(firstSlots.get(id));
    const right = slotChannels(secondSlots.get(id));
    const fields: VariantField[] = [];
    for (const field of SLOT_FIELDS) {
      const values = [base[field], left[field], right[field]];
      if (sameValue(values[1], values[2])) continue;
      const entry = recordField(field, values);
      if (entry !== null) fields.push(entry);
    }
    if (fields.length > 0) slots.push({ slot: id, fields });
  }
  if (slotIds.length > options.max_slots) truncated = true;

  return { nodes, slots, difference_count: differenceCount, truncated };
}

/**
 * Compare two proposals against one original animation at several sample times.
 *
 * A port of `compareVariantSamples` in `animator/mcp/preview.mjs`; the Node
 * parity test keeps both implementations byte-identical under every bound.
 */
export function compareVariantSamples(
  original: VariantSample[],
  first: VariantSample[],
  second: VariantSample[],
  limits: Partial<VariantLimits> & { requested?: number[]; nodes?: string[] | null } = {},
): VariantSamples {
  const options = { ...VARIANT_LIMITS, ...limits };
  const requested = options.requested ?? [];
  const times: VariantSampleTime[] = [];
  let differenceCount = 0;
  let truncated = false;
  const count = Math.min(original.length, first.length, second.length, options.max_times);
  if (original.length > count) truncated = true;
  for (let index = 0; index < count; index += 1) {
    const compared = compareSample(original[index], first[index], second[index], options);
    if (compared.truncated) truncated = true;
    differenceCount += compared.difference_count;
    const time = original[index]?.time_s;
    times.push({
      time_s: typeof time === "number" ? time : (requested[index] ?? null),
      difference_count: compared.difference_count,
      truncated: compared.truncated,
      nodes: compared.nodes,
      slots: compared.slots,
    });
  }
  return { times, difference_count: differenceCount, truncated };
}

const BOUNDED_MESSAGE_CHARS = 512;
const SHORT_TAG_CHARS = 32;

function shortTag(tag: string): string {
  const chars = [...tag];
  return chars.length > SHORT_TAG_CHARS ? `${chars.slice(0, SHORT_TAG_CHARS).join("")}...` : tag;
}

function boundedMessage(message: string): string {
  const chars = [...message];
  if (chars.length <= BOUNDED_MESSAGE_CHARS) return message;
  return `${chars.slice(0, BOUNDED_MESSAGE_CHARS).join("")}...`;
}

/** Re-derive the Rust server's context prefix for one failing command entry. */
function commandContext(label: string, command: unknown): { context: string; redactions: string[] } {
  let context = label;
  const redactions: string[] = [];
  const type = isRecord(command) && typeof command.type === "string" ? command.type : undefined;
  const kind =
    isRecord(command) && isRecord(command.kind) && typeof command.kind.kind === "string"
      ? command.kind.kind
      : undefined;
  for (const [name, tag] of [
    ["type", type],
    ["kind", kind],
  ] as const) {
    if (tag === undefined) continue;
    context += ` ${name} \`${shortTag(tag)}\``;
    if ([...tag].length > SHORT_TAG_CHARS) redactions.push(tag);
  }
  return { context: `${context}: `, redactions };
}

function storeError(
  raw: unknown,
  fallbackCode = "parse_error",
  fallbackMessage = "the proposed command was refused",
): PreviewFailure["error"] {
  if (!isRecord(raw)) return { code: fallbackCode, message: fallbackMessage };
  return {
    ...raw,
    code: typeof raw.code === "string" ? raw.code : fallbackCode,
    message: typeof raw.message === "string" ? raw.message : fallbackMessage,
  };
}

/** Sample one throwaway store at every requested time. */
function sampleStore(
  store: PreviewBackend,
  request: VariantRequest["sample"],
): { samples: VariantSample[] } | { error: PreviewFailure["error"] } {
  const samples: VariantSample[] = [];
  for (const time of request.times_s) {
    let envelope: ParsedEnvelope | null;
    try {
      envelope = parseEnvelope(
        store.sample_json(
          JSON.stringify({
            clip: request.clip,
            pose: request.pose,
            skin: request.skin,
            time_s: time,
          }),
        ),
      );
    } catch {
      envelope = null;
    }
    if (envelope === null || envelope.ok !== true) {
      return {
        error: storeError(
          envelope?.error,
          "invalid_argument",
          "the sample request was refused",
        ),
      };
    }
    samples.push(envelope.sample as VariantSample);
  }
  return { samples };
}

/** Probe one command's deserialization without writing the live store. */
function probeCommand(live: PreviewBackend, command: unknown): string | null {
  const probeBaseRevision = Math.trunc(live.revision()) + 1;
  let envelope: ParsedEnvelope | null;
  try {
    envelope = parseEnvelope(
      live.apply_command_json(
        JSON.stringify({ base_revision: probeBaseRevision, command }),
      ),
    );
  } catch {
    return "parse request: invalid command";
  }
  if (envelope === null) return "parse request: invalid command";
  const error = envelope.error;
  if (!isRecord(error)) return null;
  if (error.code === "stale_revision" && error.expected === probeBaseRevision) return null;
  return typeof error.message === "string" ? error.message : "parse request: invalid command";
}

/**
 * Apply two proposed batches to independent throwaway copies of the live
 * document and compare the poses both sample at the requested times.
 *
 * Three stores are loaded from one live snapshot: the baseline samples the
 * original and one copy per proposal runs the same Rust validation, revision
 * check and atomic batch commit as a real write. The live document, revision,
 * undo/redo stacks and staged entries stay untouched on success and every
 * refusal. A refused batch carries its own error body plus `variant` (0 or 1);
 * unparsable commands are refused with their `variants[i].commands[j]` place.
 */
export function previewVariants(request: VariantRequest): VariantPreviewEnvelope {
  const current = request.live.revision();
  const entries: Array<[string, unknown]> = request.variants.flatMap((batch, batchIndex) =>
    batch.map((command, index): [string, unknown] => [
      `variants[${batchIndex}].commands[${index}]`,
      command,
    ]),
  );
  for (const [label, command] of entries) {
    const parseMessage = probeCommand(request.live, command);
    if (parseMessage === null) continue;
    const { context, redactions } = commandContext(label, command);
    let detail = parseMessage.replace(/^parse request: /, "").replace(/ at line \d+ column \d+$/, "");
    for (const tag of redactions) detail = detail.split(tag).join(`${shortTag(tag)}...`);
    return failure(
      current,
      "parse_error",
      boundedMessage(`parse arguments: ${context}${detail}`),
    );
  }
  if (request.base_revision !== current) {
    return {
      ok: false,
      revision: current,
      error: {
        code: "stale_revision",
        message: `base_revision ${request.base_revision} does not match current revision ${current}`,
        expected: request.base_revision,
        actual: current,
      },
    };
  }
  const liveSnapshot = parseEnvelope(request.live.snapshot_json());
  if (liveSnapshot === null || liveSnapshot.ok !== true) {
    return failure(current, "invalid_document", "the live document could not be copied for preview");
  }
  const liveText = JSON.stringify(liveSnapshot.document);
  const stores: PreviewBackend[] = [];
  const open = (): PreviewBackend | null => {
    let store: PreviewBackend;
    try {
      store = request.create();
    } catch {
      return null;
    }
    stores.push(store);
    try {
      const loaded = parseEnvelope(store.load_json(liveText));
      return loaded !== null && loaded.ok === true ? store : null;
    } catch {
      return null;
    }
  };
  try {
    const baselineStore = open();
    if (baselineStore === null) {
      return failure(current, "invalid_document", "the live document could not be copied for preview");
    }
    const baselineSnapshot = parseEnvelope(baselineStore.snapshot_json());
    if (baselineSnapshot === null || baselineSnapshot.ok !== true) {
      return failure(current, "invalid_document", "the live document could not be copied for preview");
    }
    const original = sampleStore(baselineStore, request.sample);
    if ("error" in original) {
      return { ok: false, revision: current, error: original.error };
    }
    if (request.sample.nodes !== null) {
      const available = new Set(
        ((original.samples[0]?.nodes ?? []) as unknown[])
          .map((node) => (isRecord(node) && typeof node.id === "string" ? node.id : null))
          .filter((id): id is string => id !== null),
      );
      for (const node of request.sample.nodes) {
        if (available.has(node)) continue;
        return failure(current, "unknown_id", `unknown node ${node}`);
      }
    }

    const results: Array<{ index: number; nextRevision: number; diff: PreviewDiff; summary: CompareSummary }> = [];
    const sampled: VariantSample[][] = [];
    for (let index = 0; index < request.variants.length; index += 1) {
      const store = open();
      if (store === null) {
        return failure(current, "invalid_document", "the live document could not be copied for preview");
      }
      const shadowRevision = Math.trunc(store.revision());
      let applied: ParsedEnvelope | null;
      try {
        applied = parseEnvelope(
          store.apply_command_json(
            JSON.stringify({
              base_revision: shadowRevision,
              command: { type: "batch", commands: request.variants[index] },
            }),
          ),
        );
      } catch {
        applied = null;
      }
      if (applied === null || applied.ok !== true) {
        return {
          ok: false,
          revision: current,
          variant: index,
          error:
            applied === null
              ? { code: "parse_error", message: "the proposed command was refused" }
              : storeError(applied.error),
        };
      }
      const appliedRevision =
        typeof applied.revision === "number" && Number.isFinite(applied.revision)
          ? applied.revision
          : undefined;
      const nextRevision =
        appliedRevision === undefined ? current : current + (appliedRevision - shadowRevision);
      const afterSnapshot = parseEnvelope(store.snapshot_json());
      if (afterSnapshot === null || afterSnapshot.ok !== true) {
        return failure(current, "invalid_document", "the proposed document could not be read for preview");
      }
      const diff = diffDocuments(
        sortedValue(baselineSnapshot.document),
        sortedValue(afterSnapshot.document),
      );
      const samples = sampleStore(store, request.sample);
      if ("error" in samples) {
        return { ok: false, revision: current, variant: index, error: samples.error };
      }
      results.push({
        index,
        nextRevision,
        diff,
        summary: summarizeDocumentDiff(diff),
      });
      sampled.push(samples.samples);
    }

    const comparison = compareVariantSamples(original.samples, sampled[0] ?? [], sampled[1] ?? [], {
      requested: request.sample.times_s,
      nodes: request.sample.nodes,
    });
    return {
      ok: true,
      revision: current,
      preview: true,
      variants: results.map((result) => ({
        index: result.index,
        next_revision: result.nextRevision,
        change_count: result.diff.change_count,
        truncated: result.summary.truncated,
        changed_node_ids: result.summary.changed_node_ids,
        clips: result.summary.clips,
      })),
      sample: {
        clip: request.sample.clip,
        pose: request.sample.pose,
        skin: request.sample.skin,
        times_s: [...request.sample.times_s],
        times: comparison.times,
        difference_count: comparison.difference_count,
        truncated: comparison.truncated,
      },
    };
  } finally {
    for (const store of stores) store.free();
  }
}

/**
 * Apply one proposed command to a throwaway store and describe the difference.
 *
 * A refusal is the store's own failure body at the live revision, so a preview
 * of an invalid, stale or late payload reads exactly like the commit it stands
 * in for. The live store is never written.
 */
export function previewCommand(request: PreviewRequest): PreviewEnvelope {
  const revision = request.live.revision();
  if (request.base_revision !== revision) {
    return {
      ok: false,
      revision,
      error: {
        code: "stale_revision",
        message: `base_revision ${request.base_revision} does not match current revision ${revision}`,
        expected: request.base_revision,
        actual: revision,
      },
    };
  }
  const liveSnapshot = parseEnvelope(request.live.snapshot_json());
  if (liveSnapshot === null || liveSnapshot.ok !== true) {
    return failure(revision, "invalid_document", "the live document could not be copied for preview");
  }
  let shadow: PreviewBackend;
  try {
    shadow = request.create();
  } catch {
    return failure(revision, "invalid_document", "the live document could not be copied for preview");
  }
  try {
    const loaded = parseEnvelope(shadow.load_json(JSON.stringify(liveSnapshot.document)));
    if (loaded === null || loaded.ok !== true) {
      return failure(revision, "invalid_document", "the live document could not be copied for preview");
    }
    // Compare the copy with itself rather than with the live snapshot, so a
    // load-time normalisation is never reported as a proposed change. Both
    // sides are key-sorted first, matching the Node diff's canonical text.
    const baseline = parseEnvelope(shadow.snapshot_json());
    const shadowRevision = Math.trunc(shadow.revision());
    const applied = parseEnvelope(
      shadow.apply_command_json(
        JSON.stringify({ base_revision: shadowRevision, command: request.command }),
      ),
    );
    if (applied === null) {
      return failure(revision, "parse_error", "the proposed command was refused");
    }
    if (applied.ok !== true) {
      const error = isPlainObject(applied.error)
        ? (applied.error as PreviewFailure["error"])
        : { code: "parse_error", message: "the proposed command was refused" };
      // The store's own error body, so the refusal reads like the commit's.
      return { ok: false, revision, error };
    }
    const appliedRevision =
      typeof applied.revision === "number" && Number.isFinite(applied.revision)
        ? applied.revision
        : revision;
    const nextRevision = revision + (appliedRevision - shadowRevision);
    const after = parseEnvelope(shadow.snapshot_json());
    if (baseline === null || baseline.ok !== true || after === null || after.ok !== true) {
      return failure(revision, "invalid_document", "the proposed document could not be read for preview");
    }
    const diff = diffDocuments(sortedValue(baseline.document), sortedValue(after.document));
    const summary = summarizeDocumentDiff(diff);
    return {
      ok: true,
      revision,
      next_revision: nextRevision,
      preview: true,
      change_count: diff.change_count,
      truncated: summary.truncated,
      changed_node_ids: summary.changed_node_ids,
      clips: summary.clips,
      changes: diff.changes,
    };
  } finally {
    shadow.free();
  }
}

/**
 * Read the document a first command produces without writing the session.
 *
 * `plan` sees exactly the document the batch would commit, because the
 * command runs on a store loaded from the live snapshot; its answer completes
 * the transaction. A refusal from the store or from `plan` writes nothing, so a
 * conversion that cannot be weighted never leaves half of itself behind.
 */
export type StagedPlan =
  | { ok: true; commands: unknown[] }
  | {
      ok: false;
      error: { code: string; message: string; [key: string]: unknown };
    };

export type StagedRequest = {
  /** Creates one throwaway store; only a staged plan ever uses it. */
  create: () => PreviewBackend;
  /** The live store. It is read, never written. */
  live: PreviewBackend;
  base_revision: number;
  command: unknown;
  plan: (document: AnimDocument) => unknown[] | { error: string };
};

export function planStagedCommands(request: StagedRequest): StagedPlan {
  const revision = request.live.revision();
  if (request.base_revision !== revision) {
    return {
      ok: false,
      error: {
        code: "stale_revision",
        message: `base_revision ${request.base_revision} does not match current revision ${revision}`,
        expected: request.base_revision,
        actual: revision,
      },
    };
  }
  const liveSnapshot = parseEnvelope(request.live.snapshot_json());
  if (liveSnapshot === null || liveSnapshot.ok !== true)
    return {
      ok: false,
      error: {
        code: "invalid_document",
        message: "the live document could not be copied for staging",
      },
    };
  let shadow: PreviewBackend;
  try {
    shadow = request.create();
  } catch {
    return {
      ok: false,
      error: {
        code: "invalid_document",
        message: "the live document could not be copied for staging",
      },
    };
  }
  try {
    const loaded = parseEnvelope(shadow.load_json(JSON.stringify(liveSnapshot.document)));
    if (loaded === null || loaded.ok !== true)
      return {
        ok: false,
        error: {
          code: "invalid_document",
          message: "the live document could not be copied for staging",
        },
      };
    const shadowRevision = Math.trunc(shadow.revision());
    const applied = parseEnvelope(
      shadow.apply_command_json(
        JSON.stringify({ base_revision: shadowRevision, command: request.command }),
      ),
    );
    if (applied === null)
      return {
        ok: false,
        error: { code: "parse_error", message: "the proposed command was refused" },
      };
    if (applied.ok !== true)
      return {
        ok: false,
        error: isPlainObject(applied.error)
          ? (applied.error as { code: string; message: string })
          : { code: "parse_error", message: "the proposed command was refused" },
      };
    const staged = parseEnvelope(shadow.snapshot_json());
    if (staged === null || staged.ok !== true)
      return {
        ok: false,
        error: {
          code: "invalid_document",
          message: "the staged document could not be read",
        },
      };
    const planned = request.plan(staged.document as AnimDocument);
    if (!Array.isArray(planned))
      return {
        ok: false,
        error: { code: "plan_refused", message: planned.error },
      };
    return { ok: true, commands: [request.command, ...planned] };
  } finally {
    shadow.free();
  }
}
